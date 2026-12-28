import { randomUUID } from "node:crypto";
import { z } from "zod";
import { containsToolPayload } from "../ai/action-schema.js";
import { ANTHROPIC_API_BASE, ClaudeApiProvider } from "../ai/claude-api-provider.js";
import { CliModelProvider, DEFAULT_FAST_GEMINI_MODEL } from "../ai/cli-provider.js";
import type { LiveModelProvider } from "../ai/live-model-provider.js";
import { GEMINI_API_BASE, modelApiRoot, ModelHttpError, ModelResponseError, postConfiguredModel,
  requestConfiguredModel } from "../ai/model-http.js";
import type { AppConfig } from "../config/env.js";
import type { AuditLogger } from "../security/audit-logger.js";
import { ConsoleError } from "./console-data.js";
import { ModelSettingsStore } from "./model-settings-store.js";

const providerIds = ["agy-bridge", "claude-bridge", "codex-bridge", "gemini-api", "gemini-proxy", "claude-api", "openai-compatible"] as const;
const providerId = z.enum(providerIds);
type Provider = z.infer<typeof providerId>;
const key = z.string().trim().min(1).max(2048).regex(/^[!-~]+$/);
const model = z.string().trim().min(1).max(180).regex(/^[A-Za-z0-9][A-Za-z0-9_:.\/-]*$/)
  .refine(value => !value.includes("..") && !value.includes("//") && !value.endsWith("/"));
const endpoint = z.string().trim().max(512);
const connection = z.strictObject({ provider: providerId, baseUrl: endpoint, apiKey: key.optional() });
type Connection = z.infer<typeof connection>;
const profile = connection.extend({ model });
type Profile = z.infer<typeof profile>;
const record = z.strictObject({ version: z.literal(1), active: providerId, profiles: z.array(profile).min(1).max(providerIds.length) });
const revision = z.string().uuid();
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), revision, draft: connection }),
  z.strictObject({ action: z.literal("test"), revision, draft: profile }),
  z.strictObject({ action: z.literal("apply"), revision, receipt: z.string().uuid() }),
  z.strictObject({ action: z.literal("reset"), revision }),
]);

const testValidityMs = 5 * 60_000;
const testPrompt = "Reply with the word OK only.";
type Startup = Pick<AppConfig, "aiCliProvider" | "aiCliModel" | "geminiApiKey" | "openaiApiKey" | "openaiChatModel"
  | "openaiBaseUrl" | "aiCliTimeoutMs" | "imageGenProvider">;

function checkedRoot(input: Connection) {
  if (input.provider === "agy-bridge" || input.provider === "claude-bridge" || input.provider === "codex-bridge") {
    return input.baseUrl.trim() || "http://host.docker.internal:18923";
  }
  if (input.provider === "claude-api" && !input.baseUrl.trim()) {
    return ANTHROPIC_API_BASE;
  }
  const baseUrl = modelApiRoot(input.baseUrl);
  if (!baseUrl || (input.provider === "gemini-api" && baseUrl !== GEMINI_API_BASE)) {
    throw new ConsoleError(400, "Nhập URL gốc của API qua HTTPS. HTTP chỉ dùng cho proxy cục bộ. Bỏ thông tin đăng nhập, tham số và đường dẫn gọi model.");
  }
  return baseUrl;
}

function normalize(input: Profile): Profile {
  const baseUrl = checkedRoot(input);
  const name = input.provider === "openai-compatible" ? input.model : input.model.replace(/^models\//, "");
  if (!model.safeParse(name).success || (input.provider !== "openai-compatible" && name.includes("/"))) {
    throw new ConsoleError(400, "Hãy nhập đúng mã model của dịch vụ.");
  }
  return { ...input, baseUrl, model: name };
}

function probeFailure(error: unknown) {
  if (error instanceof ModelHttpError) {
    const status = error.status;
    const hint = status === 401 || status === 403 ? "Kiểm tra khóa và quyền dùng model."
      : status === 400 || status === 404 ? "Kiểm tra mã model, giao thức và URL gốc."
      : status === 429 ? "Kiểm tra hạn mức hoặc thử lại sau."
      : status >= 300 && status < 400 ? "Địa chỉ chuyển hướng. Hãy nhập URL đích trực tiếp."
      : "Kiểm tra dịch vụ rồi thử lại.";
    return new ConsoleError(502, `Nhà cung cấp trả về HTTP ${status}. ${hint}`);
  }
  if (error instanceof ModelResponseError) return new ConsoleError(502, "Không nhận được câu trả lời văn bản hợp lệ. Kiểm tra giao thức và model.");
  if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
    return new ConsoleError(504, "Đã hết thời gian kiểm tra. Hãy thử lại.");
  }
  return new ConsoleError(502, "Không kết nối được. Kiểm tra URL, mạng và chứng chỉ HTTPS.");
}

/** Only the embedded, single-writer console may mutate the live bot. */
export class ModelSettings {
  private readonly profiles = new Map<Provider, Profile>();
  private current: Provider | undefined;
  private unreadable = false;
  private revision: string = randomUUID();
  private busy = false;
  private tested: { profile: Profile; receipt: string; expires: number } | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly config: Startup, private readonly live: LiveModelProvider,
    private readonly store: ModelSettingsStore, private readonly audit: AuditLogger) {}

  async restore(): Promise<void> {
    try {
      const saved = await this.store.read();
      if (saved === undefined) return;
      const data = record.parse(saved);
      for (const item of data.profiles) this.profiles.set(item.provider, normalize(item));
      const selected = this.profiles.get(data.active);
      if (!selected || data.profiles.length !== this.profiles.size) throw new Error("Missing model profile");
      this.live.setRoute(this.createProvider(selected));
      this.current = selected.provider;
    } catch {
      this.profiles.clear();
      this.unreadable = true;
      this.live.setRoute(null);
      console.warn("[ModelSettings] Saved selection unavailable. Check the owner console.");
    }
  }

  /** An environment key is a reference bound to its own protocol AND exact API root. */
  private envKey(provider: Provider, baseUrl: string) {
    if (provider === "gemini-api" && baseUrl === GEMINI_API_BASE) return this.config.geminiApiKey;
    if (provider === "openai-compatible" && baseUrl && baseUrl === modelApiRoot(this.config.openaiBaseUrl)) return this.config.openaiApiKey;
    return undefined;
  }

  private defaults(provider: Provider) {
    const { aiCliProvider, aiCliModel, openaiBaseUrl, openaiChatModel } = this.config;
    const baseUrl = provider === "gemini-api" ? GEMINI_API_BASE
      : provider === "openai-compatible" ? modelApiRoot(openaiBaseUrl) ?? "" : "";
    const name = provider === "openai-compatible" ? (aiCliProvider === provider && aiCliModel || openaiChatModel)
      : provider === "gemini-api" && aiCliProvider === provider ? aiCliModel || DEFAULT_FAST_GEMINI_MODEL : "";
    return { provider, model: name, baseUrl };
  }

  view() {
    const profiles = providerIds.map(provider => {
      const saved = this.profiles.get(provider);
      const { baseUrl, model } = saved ?? this.defaults(provider);
      return { provider, baseUrl, model, keySource: saved?.apiKey ? "saved" : this.envKey(provider, baseUrl) ? "environment" : "none" };
    });
    const id = this.config.aiCliProvider;
    const startup = { provider: id, model: id === "gemini-api" || id === "openai-compatible"
      ? this.defaults(id).model : this.config.aiCliModel ?? "" };
    const selected = this.current && this.profiles.get(this.current);
    return {
      revision: this.revision, source: this.unreadable ? "error" : selected ? "admin" : "startup",
      active: this.unreadable ? null : selected ? { provider: selected.provider, model: selected.model } : startup,
      startup, profiles, imageProvider: this.config.imageGenProvider,
    };
  }

  get chatReady() { return this.live.hasReadOnlyModel; }
  runChat<T>(fn: () => T) { return this.live.withCurrentRoute(fn); }

  private credentials(input: Connection) {
    const baseUrl = checkedRoot(input);
    const saved = this.profiles.get(input.provider);
    const stored = saved?.baseUrl === baseUrl ? saved.apiKey : undefined;
    const apiKey = input.apiKey ?? stored ?? this.envKey(input.provider, baseUrl);
    if (!apiKey) throw new ConsoleError(400, "Nhập API key cho đúng nhà cung cấp và URL gốc này.");
    return { baseUrl, apiKey };
  }

  private async list(input: Connection, signal: AbortSignal) {
    if (input.provider === "agy-bridge") {
      return {
        models: [
          "gemini-4-hydrogen-low",
          "gemini-4-hydrogen-medium",
          "gemini-4-hydrogen-high",
          "gemini-4-hydrogen-xhigh",
        ],
      };
    }
    if (input.provider === "codex-bridge") {
      return {
        models: [
          "default",
          "gpt-6-astra",
          "gpt-5.4",
          "gpt-5-codex",
          "o4-mini",
        ],
      };
    }
    if (input.provider === "claude-api" || input.provider === "claude-bridge") {
      return {
        models: [
          "sonnet",
          "opus",
          "haiku",
          "claude-sonnet-4-5",
          "claude-opus-4-5",
        ],
      };
    }
    const { baseUrl, apiKey } = this.credentials(input);
    const openai = input.provider === "openai-compatible";
    const headers: Record<string, string> = openai ? { Authorization: `Bearer ${apiKey}` } : { "x-goog-api-key": apiKey };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    try {
      const result = await requestConfiguredModel(baseUrl + (openai ? "/models" : "/models?pageSize=1000"), headers, deadline);
      const rows = (result as { data?: unknown; models?: unknown } | null)?.[openai ? "data" : "models"];
      if (!Array.isArray(rows)) throw new ModelResponseError();
      const models = new Set<string>();
      for (const row of rows) {
        const name = openai ? row?.id : row?.name;
        if (typeof name !== "string" || !name.trim()) continue;
        const methods = row.supportedGenerationMethods;
        if (!openai && methods !== undefined && (!Array.isArray(methods) || !methods.includes("generateContent"))) continue;
        const id = openai ? name.trim() : name.trim().replace(/^models\//, "");
        if (id.includes(apiKey) || (!openai && id.includes("/")) || !model.safeParse(id).success) continue;
        models.add(id);
        if (models.size >= 1000) break;
      }
      if (!models.size) throw new ModelResponseError();
      return { models: [...models].sort() };
    } catch (error) {
      if (error instanceof ModelResponseError || (error instanceof ModelHttpError && [404, 405].includes(error.status))) {
        throw new ConsoleError(502, "Dịch vụ không cung cấp danh sách phù hợp. Bạn có thể nhập mã model thủ công.");
      }
      throw probeFailure(error);
    }
  }

  private createProvider(profile: Profile) {
    const { provider, model, baseUrl } = profile;
    if (provider === "agy-bridge") {
      return new CliModelProvider({
        provider: "agy-bridge",
        model,
        timeoutMs: this.config.aiCliTimeoutMs,
        workingDir: "",
        agyBridge: {
          baseUrl: baseUrl || "http://host.docker.internal:18923",
          token: process.env.AGY_BRIDGE_TOKEN,
        },
      });
    }
    if (provider === "claude-bridge" || provider === "codex-bridge") {
      const bridgeProvider = provider === "codex-bridge" ? "codex" : "claude";
      const bridgeLabel = provider === "codex-bridge" ? "Codex Bridge" : "Claude Bridge";
      const bridgeUrl = (baseUrl || "http://host.docker.internal:18923").replace(/\/+$/, "");
      const token = process.env.AGY_BRIDGE_TOKEN;
      const runGenerate = async (prompt: string) => {
        const res = await fetch(`${bridgeUrl}/v1/generate`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ prompt, provider: bridgeProvider, model }),
          signal: AbortSignal.timeout(this.config.aiCliTimeoutMs),
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new Error(`${bridgeLabel} lỗi HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : "."}`);
        }
        const data = (await res.json()) as { text?: string; durationMs?: number };
        return { text: data.text ?? "", provider: bridgeProvider as "claude" | "codex", durationMs: data.durationMs ?? 0 };
      };
      return {
        hasReadOnlyModel: true,
        generate: runGenerate,
        generateReadOnly: async (prompt: string) => ({ text: (await runGenerate(prompt)).text }),
      } as unknown as CliModelProvider;
    }
    const { apiKey } = this.credentials(profile);
    if (provider === "claude-api") {
      const claude = new ClaudeApiProvider({
        baseUrl,
        apiKey,
        model,
        timeoutMs: this.config.aiCliTimeoutMs,
      });
      return {
        hasReadOnlyModel: true,
        generate: async (prompt: string) => {
          const res = await claude.generate(prompt);
          return { text: res.text, provider: "claude" as const, durationMs: res.durationMs };
        },
        generateReadOnly: async (prompt: string) => ({ text: (await claude.generate(prompt)).text }),
      } as unknown as CliModelProvider;
    }
    const options = { model, timeoutMs: this.config.aiCliTimeoutMs, workingDir: "", post: postConfiguredModel };
    return new CliModelProvider(provider === "openai-compatible"
      ? { ...options, provider, primaryChat: { model, baseUrl, apiKey } }
      : { ...options, provider: "gemini-api", geminiApiKey: apiKey,
        ...(provider === "gemini-proxy" ? { geminiBaseUrl: baseUrl } : {}) });
  }

  private clearTest() {
    clearTimeout(this.expiry);
    this.tested = undefined;
  }

  private async test(draft: Profile, signal: AbortSignal) {
    this.clearTest();
    const candidate = normalize(draft);
    const saved = this.profiles.get(candidate.provider);
    if (!candidate.apiKey && saved?.baseUrl === candidate.baseUrl && saved.apiKey) candidate.apiKey = saved.apiKey;
    const provider = this.createProvider(candidate);
    const started = Date.now();
    const isBridge = candidate.provider === "agy-bridge" || candidate.provider === "claude-bridge" || candidate.provider === "codex-bridge";
    const testTimeoutMs = isBridge ? 60_000 : 15_000;
    try {
      const result = candidate.provider === "agy-bridge"
        ? await provider.generate(testPrompt, { tier: "fast", sessionKey: "admin:model-test" })
        : await provider.generateReadOnly(testPrompt, {
            phase: "final", messages: [{ role: "user", content: testPrompt }], allowedActions: [],
            signal: AbortSignal.any([signal, AbortSignal.timeout(testTimeoutMs)]),
          });
      signal.throwIfAborted();
      if (containsToolPayload(result.text)) throw new ModelResponseError();
    } catch (error) {
      if (isBridge && error instanceof Error && !/abort|timeout/i.test(error.name)) {
        throw new ConsoleError(502, error.message.slice(0, 260));
      }
      throw probeFailure(error);
    }
    const receipt = randomUUID();
    this.tested = { profile: candidate, receipt, expires: Date.now() + testValidityMs };
    this.expiry = setTimeout(() => this.clearTest(), testValidityMs);
    this.expiry.unref();
    return { receipt, durationMs: Date.now() - started, expires: this.tested.expires };
  }

  async mutate(input: unknown, signal: AbortSignal) {
    const parsed = request.safeParse(input);
    if (!parsed.success) throw new ConsoleError(400, "Cấu hình không hợp lệ. Kiểm tra mã model, địa chỉ API và khóa.");
    const change = parsed.data;
    if (change.revision !== this.revision) throw new ConsoleError(409, "Cấu hình đã thay đổi. Tải lại trang trước khi tiếp tục.");
    if (this.busy) throw new ConsoleError(409, "Đang xử lý một cấu hình khác. Vui lòng thử lại sau.");
    this.busy = true;
    const audit = { chatId: 0, userId: 0, role: "owner-console", action: `model:${change.action}`,
      target: "draft" in change ? change.draft.provider : change.action === "reset" ? "startup" : this.tested?.profile.provider ?? "unknown" };
    try {
      if (change.action === "test" || change.action === "list") {
        const result = change.action === "test" ? await this.test(change.draft, signal) : await this.list(change.draft, signal);
        await this.audit.log({ ...audit, status: "allowed" });
        return result;
      }
      if (change.action === "reset") {
        await this.store.reset();
        this.live.setRoute(undefined);
        this.profiles.clear();
        this.current = undefined;
      } else {
        if (!this.tested || this.tested.receipt !== change.receipt || this.tested.expires <= Date.now()) {
          throw new ConsoleError(409, "Kết quả kiểm tra đã hết hiệu lực. Hãy kiểm tra lại kết nối.");
        }
        const selected = this.tested.profile;
        const route = this.createProvider(selected);
        const updated = new Map(this.profiles).set(selected.provider, selected);
        await this.store.save({ version: 1, active: selected.provider, profiles: [...updated.values()] });
        this.live.setRoute(route);
        this.current = selected.provider;
        this.profiles.set(selected.provider, selected);
      }
      this.clearTest();
      this.unreadable = false;
      this.revision = randomUUID();
      await this.audit.log({ ...audit, status: "allowed" });
      return { settings: this.view() };
    } catch (error) {
      await this.audit.log({ ...audit, status: "error" });
      if (error instanceof ConsoleError) throw error;
      throw new ConsoleError(500, "Không lưu được cấu hình. Kiểm tra quyền ghi và dung lượng đĩa.");
    } finally { this.busy = false; }
  }
}
