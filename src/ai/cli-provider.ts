import { spawn } from "node:child_process";
import path from "node:path";
import type { AiCliProviderName, AiTierProviderRoute } from "../config/env.js";
import { buildSafeChildEnv } from "../security/egress-sanitizer.js";
import { AgyBridgeClient } from "./agy-bridge-client.js";
import { AgyCliProvider } from "./agy-provider.js";
import type { AiGenerationContext } from "./generation-context.js";
import { GeminiAcpWorker } from "./gemini-acp-worker.js";
import { OpenAiCompatibleChatProvider } from "./openai-chat-provider.js";
import { extractTextFromImages } from "./local-ocr.js";
import { dispatchViaStageRouter } from "./stage-router.js";
import { generateGeminiContent } from "./gemini-api.js";
import { GEMINI_API_BASE, type ModelPost } from "./model-http.js";

export type AiCapabilityTier = "fast" | "balanced" | "reasoning";

export interface AiTierRoutingConfig {
  fast?: AiTierProviderRoute | undefined;
  balanced?: AiTierProviderRoute | undefined;
  reasoning?: AiTierProviderRoute | undefined;
}

export interface AiCliResult {
  text: string;
  provider: AiCliProviderName | "proxy";
  durationMs: number;
  usedFailover?: boolean | undefined;
}

export interface AiCliProviderOptions {
  provider: AiCliProviderName;
  model?: string | undefined;
  geminiApiKey?: string | undefined;
  geminiBaseUrl?: string;
  post?: ModelPost;
  binOverride?: string | undefined;
  timeoutMs: number;
  workingDir: string;
  tierRouting?: AiTierRoutingConfig | undefined;
  primaryChat?: {
    baseUrl: string;
    apiKey: string;
    model: string;
  } | undefined;
  agyBridge?: {
    baseUrl: string;
    token?: string | undefined;
  } | undefined;
  failoverChat?: {
    enabled: boolean;
    baseUrl: string;
    apiKey: string;
    model: string;
  } | undefined;
}

/**
 * Pure model-agnostic capability tier resolver:
 * Maps an abstract workload tier (`fast` | `balanced` | `reasoning`) + optional per-group
 * override to either `"proxy"` or `"primary"` without hardcoding any vendor/model name.
 */
export function resolveTierRoute(input: {
  tier?: AiCapabilityTier | undefined;
  preferProvider?: "agy" | "proxy" | undefined;
  tierRouting?: AiTierRoutingConfig | undefined;
  hasProxy: boolean;
}): "primary" | "proxy" {
  if (!input.hasProxy) return "primary";
  if (input.preferProvider === "proxy") return "proxy";

  const tier = input.tier ?? "balanced";
  const configured = input.tierRouting?.[tier] ?? "auto";
  if (configured === "proxy") return "proxy";
  if (configured === "primary") return "primary";

  // "auto" defaults: fast utility tasks use low-latency proxy when available;
  // balanced & reasoning respect primary (or per-group /model preference handled above).
  return tier === "fast" ? "proxy" : "primary";
}

export const DEFAULT_FAST_GEMINI_MODEL = "gemini-2.5-flash";

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024; // 2 MB cap

interface CommandSpec {
  command: string;
  args: string[];
}

function buildCommandSpec(options: AiCliProviderOptions): CommandSpec {
  const isWin = process.platform === "win32";
  const model = options.model;

  if (options.provider === "gemini") {
    const bin = options.binOverride ?? (isWin ? "gemini.cmd" : "gemini");
    const effectiveModel = model ?? DEFAULT_FAST_GEMINI_MODEL;
    const cliArgs = [
      "-p",
      "Follow the instructions provided on stdin.",
      "--skip-trust",
      "--approval-mode",
      "plan",
      "-e",
      "none",
      "--allowed-mcp-server-names",
      "__none__",
      "-m",
      effectiveModel,
      "-o",
      "json",
    ];
    if (isWin && (bin.toLowerCase().endsWith(".cmd") || bin.toLowerCase().endsWith(".bat"))) {
      return {
        command: process.env.ComSpec || "cmd.exe",
        args: ["/d", "/c", bin, ...cliArgs],
      };
    }
    return { command: bin, args: cliArgs };
  }

  if (options.provider === "codex") {
    const bin = options.binOverride ?? (isWin ? "codex.exe" : "codex");
    const cliArgs = ["exec", "--skip-git-repo-check", "--sandbox", "read-only"];
    if (model) {
      cliArgs.push("-m", model);
    }
    cliArgs.push("-");
    return { command: bin, args: cliArgs };
  }

  // claude
  const bin = options.binOverride ?? (isWin ? "claude.exe" : "claude");
  const cliArgs = ["-p", "-", "--output-format", "text"];
  if (model) {
    cliArgs.push("--model", model);
  }
  return { command: bin, args: cliArgs };
}

/**
 * Extracts text from `gemini -o json` output, tolerating both leading AND trailing
 * warning/hook lines emitted to stdout around the JSON payload.
 */
export function parseGeminiJsonStdout(stdout: string): string {
  const trimmed = stdout.trim();
  if (!trimmed) return "";

  const tryExtract = (raw: string): string | null => {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed.response === "string") {
        return parsed.response.trim();
      }
      if (typeof parsed.text === "string") {
        return parsed.text.trim();
      }
      return null;
    } catch {
      return null;
    }
  };

  const direct = tryExtract(trimmed);
  if (direct !== null) return direct;

  // Scan top-level balanced JSON objects in stdout (handles hooks printing before/after JSON)
  let depth = 0;
  let inString = false;
  let escaped = false;
  let startIdx = -1;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) startIdx = i;
      depth += 1;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && startIdx !== -1) {
          const candidate = trimmed.slice(startIdx, i + 1);
          const extracted = tryExtract(candidate);
          if (extracted !== null) {
            return extracted;
          }
          startIdx = -1;
        }
      }
    }
  }

  return trimmed;
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    // Ignore already-exited processes
  }
}

export class CliModelProvider {
  private readonly options: AiCliProviderOptions;
  private readonly acpWorker: GeminiAcpWorker | null;
  private readonly agyProvider: AgyCliProvider | null;
  private readonly bridgeClient: AgyBridgeClient | null;
  private readonly primaryChatProvider: OpenAiCompatibleChatProvider | null;
  private readonly failoverProvider: OpenAiCompatibleChatProvider | null;
  // v16 [L-4]: Health-Aware Proxy Circuit Breaker (opens for 15m after 2 consecutive failures -> 0ms bypass!)
  private proxyConsecutiveFailures = 0;
  private proxyCircuitOpenUntilMs = 0;
  private readonly circuitFailureThreshold = 2;
  private readonly circuitOpenDurationMs = 15 * 60_000;

  public getCircuitBreakerStatus(): {
    state: "closed" | "open" | "half_open";
    consecutiveFailures: number;
    openRemainingSec: number;
  } {
    const now = Date.now();
    if (this.proxyCircuitOpenUntilMs > now) {
      return {
        state: "open",
        consecutiveFailures: this.proxyConsecutiveFailures,
        openRemainingSec: Math.ceil((this.proxyCircuitOpenUntilMs - now) / 1000),
      };
    }
    if (this.proxyConsecutiveFailures >= this.circuitFailureThreshold) {
      return {
        state: "half_open",
        consecutiveFailures: this.proxyConsecutiveFailures,
        openRemainingSec: 0,
      };
    }
    return { state: "closed", consecutiveFailures: this.proxyConsecutiveFailures, openRemainingSec: 0 };
  }

  private recordProxySuccess(): void {
    this.proxyConsecutiveFailures = 0;
    this.proxyCircuitOpenUntilMs = 0;
  }

  private recordProxyFailure(): void {
    this.proxyConsecutiveFailures += 1;
    if (this.proxyConsecutiveFailures >= this.circuitFailureThreshold) {
      this.proxyCircuitOpenUntilMs = Date.now() + this.circuitOpenDurationMs;
      console.warn(
        `[CliModelProvider] Proxy circuit breaker OPEN for ${Math.round(this.circuitOpenDurationMs / 60_000)}m after ${this.proxyConsecutiveFailures} consecutive failure(s) — bypassing directly to primary (0ms).`,
      );
    }
  }

  constructor(options: AiCliProviderOptions) {
    this.options = options;
    this.acpWorker =
      options.provider === "gemini"
        ? new GeminiAcpWorker({
            binOverride: options.binOverride,
            model: options.model,
            timeoutMs: options.timeoutMs,
            workingDir: options.workingDir,
          })
        : null;
    this.agyProvider =
      options.provider === "agy"
        ? new AgyCliProvider({
            binOverride: options.binOverride,
            model: options.model,
            timeoutMs: options.timeoutMs,
            workingDir: options.workingDir,
            sessionStorePath: path.join(options.workingDir, ".bot", "agy-sessions.json"),
          })
        : null;
    this.bridgeClient =
      options.provider === "agy-bridge" && options.agyBridge?.baseUrl
        ? new AgyBridgeClient({
            baseUrl: options.agyBridge.baseUrl,
            token: options.agyBridge.token,
            timeoutMs: options.timeoutMs,
          })
        : null;
    this.primaryChatProvider =
      options.provider === "openai-compatible" && options.primaryChat?.apiKey
        ? new OpenAiCompatibleChatProvider({
            baseUrl: options.primaryChat.baseUrl,
            apiKey: options.primaryChat.apiKey,
            model: options.model ?? options.primaryChat.model,
            post: options.post,
            timeoutMs: options.timeoutMs,
          })
        : null;
    this.failoverProvider =
      options.failoverChat?.enabled && options.failoverChat.apiKey
        ? new OpenAiCompatibleChatProvider({
            baseUrl: options.failoverChat.baseUrl,
            apiKey: options.failoverChat.apiKey,
            model: options.failoverChat.model,
            timeoutMs: Math.min(options.timeoutMs, 45_000),
          })
        : null;
  }

  public get providerName(): AiCliProviderName {
    return this.options.provider;
  }

  /** Display the configured destination, separately from the protocol used for inference. */
  public get primaryModel(): { provider: AiCliProviderName | "gemini-proxy"; model: string } | null {
    const { provider, geminiBaseUrl, model } = this.options;
    return {
      provider: provider === "gemini-api" && geminiBaseUrl ? "gemini-proxy" : provider,
      model: this.primaryChatProvider?.modelName ?? model ?? (provider === "gemini-api" ? DEFAULT_FAST_GEMINI_MODEL : ""),
    };
  }

  public get hasFailoverProvider(): boolean {
    return this.failoverProvider !== null;
  }

  public get failoverModelName(): string | undefined {
    return this.failoverProvider?.modelName;
  }

  public getActiveWorkerCount(): number {
    return this.agyProvider?.getActiveWorkerCount() ?? 0;
  }

  public getBridgeClient(): AgyBridgeClient | null {
    return this.bridgeClient;
  }

  public async warmup(): Promise<void> {
    if (this.agyProvider) {
      await this.agyProvider.warmup();
    }
    if (this.acpWorker) {
      await this.acpWorker.warmup();
    }
    if (this.bridgeClient) {
      const h = await this.bridgeClient.health().catch(() => ({ ok: false }));
      if (!h.ok) {
        console.warn("[CliModelProvider] AGY Host Bridge is not yet reachable (will retry on first message).");
      }
    }
  }

  public close(): void {
    this.agyProvider?.close();
    this.acpWorker?.close();
  }

  public async resetSession(sessionKey: string): Promise<void> {
    if (this.agyProvider) {
      await this.agyProvider.resetSession(sessionKey);
    }
    if (this.bridgeClient) {
      await this.bridgeClient.resetSession(sessionKey);
    }
  }

  public getActiveConversationId(sessionKey: string): string | undefined {
    return this.agyProvider?.getConversationId(sessionKey);
  }

  public getActiveSessionTitle(sessionKey: string): string | undefined {
    return this.agyProvider?.getSessionInfo(sessionKey)?.title;
  }

  public get hasReadOnlyModel(): boolean {
    return Boolean(this.primaryChatProvider || this.failoverProvider || this.options.provider === "gemini-api");
  }

  /** Text-only admin inference must never fall through to an agent CLI or host bridge. */
  public async generateReadOnly(prompt: string, context: AiGenerationContext): Promise<{ text: string }> {
    const finalContext: AiGenerationContext = { phase: "final", allowedActions: [], messages: context.messages,
      ...(context.signal ? { signal: context.signal } : {}) };
    if (this.options.provider === "gemini-api") return this.generateViaGeminiRestApi(prompt, finalContext);
    const provider = this.primaryChatProvider ?? this.failoverProvider;
    if (provider) return provider.generate(prompt, finalContext);
    throw new Error("Admin chat requires a configured text API provider; agent CLI fallback is disabled.");
  }

  public async generate(
    prompt: string,
    options?: {
      sessionKey?: string;
      conversationTitle?: string;
      preferProvider?: "agy" | "proxy";
      tier?: AiCapabilityTier;
      context?: AiGenerationContext;
    },
  ): Promise<AiCliResult> {
    const isInternalImage = Boolean(options?.sessionKey?.startsWith("internal:image-"));
    if (!isInternalImage) {
      const routed = await dispatchViaStageRouter(prompt, {
        sessionKey: options?.sessionKey,
        conversationTitle: options?.conversationTitle,
        tier: options?.tier,
        timeoutMs: this.options.timeoutMs,
      });
      if (routed) {
        return {
          text: routed.text,
          provider: routed.providerLabel as AiCliProviderName,
          durationMs: routed.durationMs,
          usedFailover: routed.usedFallback,
        };
      }
    }
    const targetRoute = isInternalImage
      ? "primary"
      : resolveTierRoute({
          tier: options?.tier,
          preferProvider: options?.preferProvider,
          tierRouting: this.options.tierRouting,
          hasProxy: Boolean(this.failoverProvider),
        });

    const proxyCircuitOpen =
      options?.preferProvider !== "proxy" && Date.now() < this.proxyCircuitOpenUntilMs;

    if (targetRoute === "proxy" && this.failoverProvider && !proxyCircuitOpen) {
      try {
        const res = await this.failoverProvider.generate(prompt, options?.context);
        this.recordProxySuccess();
        return {
          text: res.text,
          provider: "proxy",
          durationMs: res.durationMs,
        };
      } catch (proxyErr) {
        this.recordProxyFailure();
        // Bidirectional failover: if proxy fails on fast/balanced/reasoning tier, fall back to primary cleanly
        if (options?.preferProvider !== "proxy") {
          console.warn(
            `[CliModelProvider] Proxy tier (${options?.tier ?? "balanced"}) failed, falling back to primary:`,
            proxyErr instanceof Error ? proxyErr.message : proxyErr,
          );
        } else {
          throw proxyErr;
        }
      }
    }

    if (this.options.provider === "openai-compatible") {
      if (!this.primaryChatProvider) {
        throw new Error("Thiếu cấu hình OPENAI_BASE_URL / OPENAI_API_KEY cho AI_CLI_PROVIDER=openai-compatible.");
      }
      const res = await this.primaryChatProvider.generate(prompt, options?.context);
      return {
        text: res.text,
        provider: "openai-compatible",
        durationMs: res.durationMs,
      };
    }
    if (this.options.provider === "gemini-api") {
      return this.generateViaGeminiRestApi(prompt, options?.context);
    }
    if (options?.context?.images?.length) {
      if (this.failoverProvider) {
        const fallback = await this.failoverProvider.generate(prompt, options.context);
        return { text: fallback.text, provider: "proxy", durationMs: fallback.durationMs, usedFailover: true };
      }
      if (!this.bridgeClient) {
        throw new Error("Adapter hiện tại chưa hỗ trợ ảnh thật và chưa cấu hình provider dự phòng hỗ trợ ảnh.");
      }
      const ocrText = await extractTextFromImages(
        options.context.images.map((img) => ({
          data: img.base64,
          mimeType: img.mimeType,
        })),
      );
      prompt = ocrText
        ? `${prompt}\n\n[TEXT TRONG ẢNH (OCR)]:\n${ocrText}\n\n[LƯU Ý HỆ THỐNG]: Đã trích xuất chữ trong ảnh bằng OCR local. Hãy kết hợp text OCR này với caption, ngữ cảnh và kết quả Face ID để trả lời tự nhiên; không bịa chi tiết hình ảnh không có trong OCR.`
        : `${prompt}\n\n[LƯU Ý HỆ THỐNG]: Lượt này có ${options.context.images.length} ảnh đính kèm (OCR không đọc được chữ rõ). Hãy trả lời tự nhiên dựa trên caption, ngữ cảnh và kết quả Face ID (nếu có); không bịa chi tiết chưa thấy trong ảnh.`;
    }
    if (this.bridgeClient) {
      try {
        const res = await this.bridgeClient.generate(prompt, {
          sessionKey: options?.sessionKey,
          conversationTitle: options?.conversationTitle,
        });
        return {
          text: res.text,
          provider: "agy-bridge",
          durationMs: res.durationMs,
        };
      } catch (bridgeErr) {
        if (!isInternalImage && this.failoverProvider) {
          console.warn(
            `[CliModelProvider] AGY Host Bridge failed, failing over to proxy (${this.failoverProvider.modelName}):`,
            bridgeErr instanceof Error ? bridgeErr.message : bridgeErr,
          );
          const fallback = await this.failoverProvider.generate(prompt, options?.context);
          return {
            text: fallback.text,
            provider: "proxy",
            durationMs: fallback.durationMs,
            usedFailover: true,
          };
        }
        throw bridgeErr;
      }
    }
    if (this.agyProvider) {
      try {
        const res = await this.agyProvider.generate(
          prompt,
          options?.sessionKey,
          options?.conversationTitle,
        );
        return {
          text: res.text,
          provider: "agy",
          durationMs: res.durationMs,
        };
      } catch (primaryErr) {
        if (!isInternalImage && this.failoverProvider) {
          console.warn(
            `[CliModelProvider] Primary agy failed, failing over to proxy (${this.failoverProvider.modelName}):`,
            primaryErr instanceof Error ? primaryErr.message : primaryErr,
          );
          const fallback = await this.failoverProvider.generate(prompt, options?.context);
          return {
            text: fallback.text,
            provider: "proxy",
            durationMs: fallback.durationMs,
            usedFailover: true,
          };
        }
        throw primaryErr;
      }
    }
    if (this.acpWorker) {
      const start = Date.now();
      const text = await this.acpWorker.generate(prompt, options?.sessionKey);
      return {
        text,
        provider: "gemini",
        durationMs: Date.now() - start,
      };
    }
    return this.generateViaCliSubprocess(prompt);
  }

  private async generateViaGeminiRestApi(prompt: string, context?: AiGenerationContext): Promise<AiCliResult> {
    const start = Date.now();
    if (!this.options.geminiApiKey) throw new Error("Thiếu GEMINI_API_KEY.");
    const text = await generateGeminiContent({
      baseUrl: this.options.geminiBaseUrl ?? GEMINI_API_BASE,
      model: this.options.model ?? DEFAULT_FAST_GEMINI_MODEL,
      apiKey: this.options.geminiApiKey,
      timeoutMs: this.options.timeoutMs,
    }, prompt, context, this.options.post);
    return { text, provider: "gemini-api", durationMs: Date.now() - start };
  }

  private async generateViaCliSubprocess(prompt: string): Promise<AiCliResult> {
    const start = Date.now();
    const spec = buildCommandSpec(this.options);

    return new Promise<AiCliResult>((resolve, reject) => {
      const child = spawn(spec.command, spec.args, {
        cwd: this.options.workingDir,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: buildSafeChildEnv(),
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutSize = 0;
      let stderrSize = 0;
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child.pid);
      }, this.options.timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        if (stdoutSize < MAX_OUTPUT_BYTES) {
          stdoutChunks.push(chunk);
          stdoutSize += chunk.byteLength;
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        if (stderrSize < MAX_OUTPUT_BYTES) {
          stderrChunks.push(chunk);
          stderrSize += chunk.byteLength;
        }
      });

      child.on("error", (err) => {
        clearTimeout(timer);
        console.warn(`[CliModelProvider] Spawn failed for ${this.options.provider}:`, err.message);
        reject(new Error(`Không thể khởi chạy tiến trình AI "${this.options.provider}".`));
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        const durationMs = Date.now() - start;
        const rawStdout = Buffer.concat(stdoutChunks).toString("utf8");
        const rawStderr = Buffer.concat(stderrChunks).toString("utf8").trim();

        if (timedOut) {
          reject(
            new Error(
              `CLI "${this.options.provider}" quá thời gian chờ (${Math.round(this.options.timeoutMs / 1000)}s).`,
            ),
          );
          return;
        }

        if (code !== 0) {
          const detail = rawStderr || rawStdout.trim() || `exit code ${code}`;
          console.warn(`[CliModelProvider] ${this.options.provider} exit=${code}:`, detail.slice(0, 400));
          reject(new Error(`Tiến trình AI "${this.options.provider}" gặp lỗi (code=${code}).`));
          return;
        }

        const text =
          this.options.provider === "gemini"
            ? parseGeminiJsonStdout(rawStdout)
            : rawStdout.trim();

        resolve({
          text: text || "(CLI không trả về phản hồi.)",
          provider: this.options.provider,
          durationMs,
        });
      });

      child.stdin.on("error", () => {
        // Ignore EPIPE if process exits early
      });
      child.stdin.end(prompt, "utf8");
    });
  }
}
