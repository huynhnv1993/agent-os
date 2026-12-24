import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import { buildSafeChildEnv } from "../security/egress-sanitizer.js";

export interface GeminiAcpWorkerOptions {
  binOverride?: string | undefined;
  model?: string | undefined;
  timeoutMs: number;
  workingDir: string;
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface AcpJsonRpcMessage {
  jsonrpc?: string;
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function killTree(pid: number | undefined): void {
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
    // Ignore already exited processes
  }
}

interface ChatSessionState {
  sessionId: string;
  turns: number;
}

const MAX_TURNS_PER_ACP_SESSION = 20;

/**
 * Maintains a single warm `gemini --acp` subprocess over stdio JSON-RPC 2.0
 * with persistent per-chat conversation sessions.
 * Eliminates ~25-35s per-message CLI cold-boot overhead on Windows while keeping
 * Gemini in strict read-only `--approval-mode plan` mode.
 */
export class GeminiAcpWorker {
  private readonly options: GeminiAcpWorkerOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private readyPromise: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private readonly sessions = new Map<string, ChatSessionState>();
  private requestQueue: Promise<void> = Promise.resolve();
  private activeSessionId: string | null = null;
  private activeChunks: string[] = [];
  private closed = false;

  constructor(options: GeminiAcpWorkerOptions) {
    this.options = options;
  }

  public async warmup(): Promise<void> {
    if (this.closed) return;
    await this.ensureReady();
  }

  public close(): void {
    this.closed = true;
    this.teardownProcess(new Error("GeminiAcpWorker closed"));
  }

  public generate(prompt: string, sessionKey?: string): Promise<string> {
    if (this.closed) {
      return Promise.reject(new Error("GeminiAcpWorker đã đóng."));
    }

    const run = async (): Promise<string> => {
      await this.ensureReady();

      let sessionId: string;
      const existing = sessionKey ? this.sessions.get(sessionKey) : undefined;
      if (existing && existing.turns < MAX_TURNS_PER_ACP_SESSION) {
        sessionId = existing.sessionId;
      } else {
        const sessionRes = (await this.sendRpc(
          "session/new",
          { cwd: this.options.workingDir, mcpServers: [] },
          Math.min(this.options.timeoutMs, 30_000),
        )) as { sessionId?: string };

        if (!sessionRes?.sessionId) {
          throw new Error("Gemini ACP không trả về sessionId.");
        }
        sessionId = sessionRes.sessionId;
        if (sessionKey) {
          this.sessions.set(sessionKey, { sessionId, turns: 0 });
        }
      }

      this.activeSessionId = sessionId;
      this.activeChunks = [];

      try {
        await this.sendRpc(
          "session/prompt",
          {
            sessionId,
            prompt: [{ type: "text", text: prompt }],
          },
          this.options.timeoutMs,
        );
        if (sessionKey) {
          const state = this.sessions.get(sessionKey);
          if (state && state.sessionId === sessionId) {
            state.turns += 1;
          }
        }
        const combined = this.activeChunks.join("").trim();
        return combined || "(Gemini ACP không trả về nội dung.)";
      } catch (err) {
        if (sessionKey) {
          this.sessions.delete(sessionKey);
        }
        // On timeout or protocol desync, restart the worker cleanly for the next call
        this.teardownProcess(err instanceof Error ? err : new Error(String(err)));
        throw err;
      } finally {
        this.activeSessionId = null;
        this.activeChunks = [];
      }
    };

    const next = this.requestQueue.then(run, run);
    this.requestQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async ensureReady(): Promise<void> {
    if (this.readyPromise && this.child && this.child.exitCode === null) {
      return this.readyPromise;
    }

    this.teardownProcess(new Error("Restarting Gemini ACP worker"));
    this.readyPromise = this.spawnAndInitialize().catch((err) => {
      this.teardownProcess(err instanceof Error ? err : new Error(String(err)));
      throw err;
    });
    return this.readyPromise;
  }

  private async spawnAndInitialize(): Promise<void> {
    const isWin = process.platform === "win32";
    const bin = this.options.binOverride ?? (isWin ? "gemini.cmd" : "gemini");
    const cliArgs = [
      "--acp",
      "--skip-trust",
      "--approval-mode",
      "plan",
      "-e",
      "none",
      "--allowed-mcp-server-names",
      "__none__",
    ];
    if (this.options.model) {
      cliArgs.push("-m", this.options.model);
    }

    const command =
      isWin && (bin.toLowerCase().endsWith(".cmd") || bin.toLowerCase().endsWith(".bat"))
        ? process.env.ComSpec || "cmd.exe"
        : bin;
    const args = command === bin ? cliArgs : ["/d", "/c", bin, ...cliArgs];

    const child = spawn(command, args, {
      cwd: this.options.workingDir,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildSafeChildEnv(),
    });

    this.child = child;
    this.rl = readline.createInterface({ input: child.stdout });
    this.rl.on("line", (line) => this.handleStdoutLine(line));

    child.stderr.on("data", () => {
      // Drain stderr so the subprocess pipe never blocks
    });

    child.on("error", (err) => {
      this.teardownProcess(new Error(`Lỗi khởi chạy Gemini ACP: ${err.message}`));
    });

    child.on("exit", (code, signal) => {
      if (this.child === child) {
        this.teardownProcess(
          new Error(`Tiến trình Gemini ACP đã dừng (code=${code ?? "null"}, signal=${signal ?? "none"}).`),
        );
      }
    });

    child.stdin.on("error", () => {
      // Handled by exit/error listeners
    });

    await this.sendRpc(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
      },
      Math.min(this.options.timeoutMs, 45_000),
    );
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
      return;
    }

    let msg: AcpJsonRpcMessage;
    try {
      msg = JSON.parse(trimmed) as AcpJsonRpcMessage;
    } catch {
      return;
    }

    // 1. Streaming content updates for active session
    if (msg.method === "session/update" && msg.params) {
      const sessionId = typeof msg.params.sessionId === "string" ? msg.params.sessionId : null;
      if (this.activeSessionId && (!sessionId || sessionId === this.activeSessionId)) {
        const update = msg.params.update as
          | { sessionUpdate?: string; content?: { type?: string; text?: string } }
          | undefined;
        if (update?.sessionUpdate === "agent_message_chunk" && typeof update.content?.text === "string") {
          this.activeChunks.push(update.content.text);
        }
      }
      return;
    }

    // 2. Fail-closed defense if ACP ever asks the client for tool permission
    if (msg.method === "session/request_permission" && typeof msg.id === "number") {
      this.writeJsonLine({
        jsonrpc: "2.0",
        id: msg.id,
        result: { outcome: { outcome: "cancelled" } },
      });
      return;
    }

    // 3. Response to one of our outgoing RPC calls
    if (typeof msg.id === "number" && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);

      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  private sendRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    if (!this.child || this.child.exitCode !== null) {
      return Promise.reject(new Error("Tiến trình Gemini ACP chưa sẵn sàng."));
    }

    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Gemini ACP quá thời gian chờ (${Math.round(timeoutMs / 1000)}s) cho lệnh ${method}.`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.writeJsonLine({ jsonrpc: "2.0", id, method, params });
    });
  }

  private writeJsonLine(payload: Record<string, unknown>): void {
    if (!this.child || this.child.stdin.destroyed) return;
    this.child.stdin.write(`${JSON.stringify(payload)}\n`, "utf8");
  }

  private teardownProcess(reason: Error): void {
    const prevChild = this.child;
    this.child = null;
    this.readyPromise = null;
    this.sessions.clear();

    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }

    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
      this.pending.delete(id);
    }

    if (prevChild && prevChild.exitCode === null) {
      killTree(prevChild.pid);
    }
  }
}
