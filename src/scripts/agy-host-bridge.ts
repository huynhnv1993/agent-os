import "dotenv/config";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { z } from "zod";
import { AgyBridgeClient } from "../ai/agy-bridge-client.js";
import { AgyCliProvider } from "../ai/agy-provider.js";
import { ImageGeneratorService } from "../ai/image-generator.js";
import { loadConfig } from "../config/env.js";
import { SandboxFs } from "../security/sandbox-fs.js";

export interface AgyHostBridgeServerHandle {
  url: string;
  close: () => Promise<void>;
}

const generateReqSchema = z.object({
  prompt: z.string().min(1).max(200_000),
  provider: z.enum(["agy", "claude"]).default("agy"),
  model: z.string().trim().max(120).optional(),
  sessionKey: z.string().trim().max(120).optional(),
  conversationTitle: z.string().trim().max(200).optional(),
});

class PersistentClaudeWorker {
  private child: ReturnType<typeof spawn> | null = null;
  private currentModel: string | undefined;
  private buf = "";
  private stderrTail = "";
  private pending: {
    resolve: (v: { text: string; durationMs: number }) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    started: number;
  } | null = null;
  private queue: Promise<void> = Promise.resolve();

  private stop(): void {
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error(this.stderrTail || "Claude worker stopped unexpectedly."));
      this.pending = null;
    }
    if (this.child) {
      try {
        this.child.stdin?.end();
        this.child.kill();
      } catch { /* ignore */ }
      this.child = null;
    }
    this.buf = "";
    this.stderrTail = "";
  }

  private ensureStarted(model?: string): ReturnType<typeof spawn> {
    if (this.child && !this.child.killed && this.child.exitCode === null && this.currentModel === model) {
      return this.child;
    }
    this.stop();
    const bin = process.platform === "win32" ? "claude.exe" : "claude";
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--no-session-persistence",
      "--setting-sources",
      "",
    ];
    if (model) args.push("--model", model);
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    this.currentModel = model;

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      this.buf += chunk;
      let idx = this.buf.indexOf("\n");
      while (idx !== -1) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        idx = this.buf.indexOf("\n");
        if (!line || !line.startsWith("{")) continue;
        try {
          const msg = JSON.parse(line) as { type?: string; result?: unknown; is_error?: boolean; subtype?: string };
          if (msg.type === "result" && this.pending) {
            const p = this.pending;
            this.pending = null;
            clearTimeout(p.timer);
            const text = typeof msg.result === "string" ? msg.result.trim() : "";
            if (msg.is_error) {
              p.reject(new Error(text || this.stderrTail || `Claude returned error (${msg.subtype ?? "unknown"})`));
            } else {
              p.resolve({
                text: text || "(Claude CLI không trả về nội dung.)",
                durationMs: Date.now() - p.started,
              });
            }
          }
        } catch { /* ignore non-JSON lines */ }
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-1000).trim();
    });

    child.on("close", () => {
      if (this.child === child) this.child = null;
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        clearTimeout(p.timer);
        p.reject(new Error(this.stderrTail || "Claude worker exited before returning result."));
      }
    });

    child.on("error", (err) => {
      if (this.child === child) this.child = null;
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        clearTimeout(p.timer);
        p.reject(err);
      }
    });

    return child;
  }

  public generate(prompt: string, model?: string, timeoutMs = 90_000): Promise<{ text: string; durationMs: number }> {
    const task = this.queue.then(
      () =>
        new Promise<{ text: string; durationMs: number }>((resolve, reject) => {
          const started = Date.now();
          let child: ReturnType<typeof spawn>;
          try {
            child = this.ensureStarted(model);
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
            return;
          }
          const timer = setTimeout(() => {
            if (this.pending) {
              this.pending = null;
              this.stop();
              reject(new Error(`Claude worker timed out after ${timeoutMs}ms.`));
            }
          }, timeoutMs);
          this.pending = { resolve, reject, timer, started };
          const payload = JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n";
          child.stdin?.write(payload);
        }),
    );
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }
}

const claudeWorker = new PersistentClaudeWorker();

function runHostClaudeCli(prompt: string, model?: string): Promise<{ text: string; durationMs: number }> {
  return claudeWorker.generate(prompt, model);
}

const resetReqSchema = z.object({
  sessionKey: z.string().trim().min(1).max(120),
});

const imageGenReqSchema = z.object({
  prompt: z.string().trim().min(1).max(8_000),
  style: z.enum(["photo", "raw"]).default("photo"),
});

const imageEditReqSchema = z.object({
  imageBase64: z.string().min(16).max(20 * 1024 * 1024),
  ext: z.string().regex(/^\.(?:jpg|jpeg|png|webp)$/i).default(".jpg"),
  prompt: z.string().trim().min(1).max(8_000),
});

function readJsonBody(req: IncomingMessage, maxBytes = 20 * 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Starts the host-side HTTP bridge exposing local Antigravity CLI (`agy acp`) +
 * built-in `image-generator` so a Docker container can use them via `AI_CLI_PROVIDER=agy-bridge`.
 */
export async function startAgyHostBridgeServer(options: {
  port: number;
  host?: string | undefined;
  token?: string | undefined;
  sandboxRoot: string;
  agyProvider: Pick<
    AgyCliProvider,
    "generate" | "resetSession" | "getActiveWorkerCount" | "close"
  >;
  imageGenerator: Pick<ImageGeneratorService, "generateAndSave" | "editAndSave">;
}): Promise<AgyHostBridgeServerHandle> {
  const host = options.host ?? "0.0.0.0";
  const token = options.token?.trim() || undefined;
  const sandboxAbs = path.resolve(options.sandboxRoot);

  const isAuthorized = (req: IncomingMessage): boolean => {
    if (!token) return true;
    const header = req.headers.authorization ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!provided) return false;
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(token, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://localhost");
    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    try {
      if (req.method === "GET" && reqUrl.pathname === "/health") {
        sendJson(res, 200, {
          ok: true,
          workers: options.agyProvider.getActiveWorkerCount(),
        });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/v1/generate") {
        const parsed = generateReqSchema.safeParse(await readJsonBody(req));
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid request" });
          return;
        }
        const out =
          parsed.data.provider === "claude"
            ? await runHostClaudeCli(parsed.data.prompt, parsed.data.model)
            : await options.agyProvider.generate(
                parsed.data.prompt,
                parsed.data.sessionKey,
                parsed.data.conversationTitle,
              );
        sendJson(res, 200, { text: out.text, durationMs: out.durationMs });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/v1/session/reset") {
        const parsed = resetReqSchema.safeParse(await readJsonBody(req));
        if (!parsed.success) {
          sendJson(res, 400, { error: "Invalid sessionKey" });
          return;
        }
        await options.agyProvider.resetSession(parsed.data.sessionKey);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/v1/image/generate") {
        const parsed = imageGenReqSchema.safeParse(await readJsonBody(req));
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid request" });
          return;
        }
        const img = await options.imageGenerator.generateAndSave({
          prompt: parsed.data.prompt,
          style: parsed.data.style,
        });
        const buf = await fs.readFile(path.join(sandboxAbs, img.relativePath));
        sendJson(res, 200, {
          imageBase64: buf.toString("base64"),
          mimeType: img.mimeType,
          durationMs: img.durationMs,
        });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/v1/image/edit") {
        const parsed = imageEditReqSchema.safeParse(await readJsonBody(req));
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid request" });
          return;
        }
        const relTmp = `uploads/bridge-edit-${Date.now()}-${crypto.randomBytes(3).toString("hex")}${parsed.data.ext.toLowerCase()}`;
        const absTmp = path.join(sandboxAbs, relTmp);
        await fs.mkdir(path.dirname(absTmp), { recursive: true });
        await fs.writeFile(absTmp, Buffer.from(parsed.data.imageBase64, "base64"));
        try {
          const edited = await options.imageGenerator.editAndSave({
            sourceRelativePath: relTmp,
            prompt: parsed.data.prompt,
          });
          const outBuf = await fs.readFile(path.join(sandboxAbs, edited.relativePath));
          sendJson(res, 200, {
            imageBase64: outBuf.toString("base64"),
            mimeType: edited.mimeType,
            durationMs: edited.durationMs,
          });
        } finally {
          await fs.unlink(absTmp).catch(() => undefined);
        }
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : options.port;

  return {
    url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}`,
    close: async () => {
      options.agyProvider.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// Keep unused type check reference clean for consumers
export { AgyBridgeClient };

async function runCli(): Promise<void> {
  const config = loadConfig();
  const sandbox = new SandboxFs(config.sandboxRoot, config.maxTextFileBytes);
  await sandbox.ensureRoot();

  const agyProvider = new AgyCliProvider({
    model: config.aiCliModel,
    binOverride: config.aiCliBin,
    timeoutMs: config.aiCliTimeoutMs,
    workingDir: sandbox.rootDir,
    sessionStorePath: path.join(sandbox.rootDir, ".bot", "bridge-agy-sessions.json"),
  });

  console.log("🔥 Warming up host Antigravity ACP worker for Docker Bridge...");
  await agyProvider.warmup().catch((err) => {
    console.warn("⚠️ Warmup warning (will retry on first bridge call):", err);
  });

  const imageGenerator = new ImageGeneratorService(sandbox, {
    provider: "agy",
    agyRunner: {
      generate: (prompt, opts) => agyProvider.generate(prompt, opts?.sessionKey),
    },
  });

  const token = config.agyBridgeToken ?? crypto.randomBytes(16).toString("hex");
  if (!config.agyBridgeToken) {
    console.warn("⚠️ AGY_BRIDGE_TOKEN chưa đặt; token tạm thời không được ghi log. Cấu hình token dùng chung trước khi kết nối bridge.");
  }

  const handle = await startAgyHostBridgeServer({
    port: config.agyBridgePort,
    token,
    sandboxRoot: sandbox.rootDir,
    agyProvider,
    imageGenerator,
  });

  console.log(`🌉 AGY Host Bridge đang chạy tại ${handle.url} (Docker dùng: http://host.docker.internal:${config.agyBridgePort})`);

  const stop = async () => {
    await handle.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  path.basename(process.argv[1]).startsWith("agy-host-bridge");

if (isDirectEntry) {
  void runCli();
}
