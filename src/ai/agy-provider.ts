import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { buildSafeChildEnv } from "../security/egress-sanitizer.js";

export interface AgyProviderOptions {
  binOverride?: string | undefined;
  spawnArgsOverride?: string[] | undefined;
  model?: string | undefined;
  timeoutMs: number;
  workingDir: string;
  sessionStorePath?: string | undefined;
  maxConcurrentWorkers?: number | undefined;
  maxWorkerIdleMs?: number | undefined;
}

export interface AgyTurnResult {
  text: string;
  conversationId: string | undefined;
  durationMs: number;
}

interface StoredSession {
  conversationId: string;
  title?: string | undefined;
  turns: number;
  updatedAt: string;
}

export interface AgySessionInfo {
  conversationId: string;
  title: string | undefined;
  turns: number;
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

export interface ParsedAgyJson {
  response: string;
  conversationId: string | undefined;
}

const MAX_TURNS_PER_CONVERSATION = 30;
const DEFAULT_MAX_CONCURRENT_WORKERS = 6;
const DEFAULT_MAX_WORKER_IDLE_MS = 25 * 60 * 1000; // 25 minutes: recycle stale workers after sleep/idle
const CHAT_TURN_ATTEMPT_CAP_MS = 45_000;
const UTILITY_LANE = "__utility__";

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

/**
 * Parses `agy --output-format json` stdout safely even if CLI warnings appear before/after JSON.
 */
export function parseAgyJsonStdout(stdout: string): ParsedAgyJson {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { response: "", conversationId: undefined };
  }

  const tryExtract = (raw: string): ParsedAgyJson | null => {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed.response === "string") {
        return {
          response: parsed.response.trim(),
          conversationId:
            typeof parsed.conversation_id === "string" ? parsed.conversation_id : undefined,
        };
      }
      return null;
    } catch {
      return null;
    }
  };

  const direct = tryExtract(trimmed);
  if (direct) return direct;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let startIdx = -1;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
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
          const extracted = tryExtract(trimmed.slice(startIdx, i + 1));
          if (extracted) return extracted;
          startIdx = -1;
        }
      }
    }
  }

  return { response: trimmed, conversationId: undefined };
}

interface WorkerTurnInput {
  prompt: string;
  existingConversationId?: string | undefined;
  canReuse: boolean;
  conversationTitle?: string | undefined;
  turnTimeoutMs?: number | undefined;
}

/**
 * A single persistent warm `agy acp --stdio` child process handling requests for one lane
 * (typically one Telegram group/DM) so multiple groups never block each other.
 */
class AgyAcpWorker {
  private readonly options: AgyProviderOptions;
  private readonly liveAcpSessions = new Set<string>();
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private readyPromise: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private requestQueue: Promise<void> = Promise.resolve();
  private activeSessionId: string | null = null;
  private activeChunks: string[] = [];
  private inFlight = 0;
  private lastUsedAt = Date.now();
  private lastActivityAt = Date.now();
  private closed = false;

  constructor(options: AgyProviderOptions) {
    this.options = options;
  }

  public get busyCount(): number {
    return this.inFlight;
  }

  public get lastActiveAt(): number {
    return this.lastUsedAt;
  }

  public isStale(now: number = Date.now()): boolean {
    const maxIdle = this.options.maxWorkerIdleMs ?? DEFAULT_MAX_WORKER_IDLE_MS;
    return this.child !== null && this.inFlight === 0 && now - this.lastActivityAt > maxIdle;
  }

  public forgetLiveSession(conversationId: string): void {
    this.liveAcpSessions.delete(conversationId);
  }

  public async warmup(): Promise<void> {
    if (this.closed) return;
    await this.ensureReady();
    this.lastActivityAt = Date.now();
  }

  public close(): void {
    this.closed = true;
    this.teardownProcess(new Error("AgyAcpWorker closed"));
  }

  public runTurn(input: WorkerTurnInput): Promise<AgyTurnResult> {
    if (this.closed) {
      return Promise.reject(new Error("AgyAcpWorker đã đóng."));
    }

    const maxIdle = this.options.maxWorkerIdleMs ?? DEFAULT_MAX_WORKER_IDLE_MS;
    const staleBeforeEnqueue =
      this.child !== null && this.inFlight === 0 && Date.now() - this.lastActivityAt > maxIdle;

    this.inFlight += 1;
    this.lastUsedAt = Date.now();

    const execute = async (): Promise<AgyTurnResult> => {
      try {
        if (staleBeforeEnqueue) {
          this.teardownProcess(new Error("Recycling stale idle Antigravity ACP worker"));
        }
        await this.ensureReady();
        const start = Date.now();

        let sessionId: string | undefined;
        let isNewSession = false;

        if (input.canReuse && input.existingConversationId) {
          if (this.liveAcpSessions.has(input.existingConversationId)) {
            sessionId = input.existingConversationId;
          } else {
            try {
              await this.sendRpc(
                "session/load",
                {
                  sessionId: input.existingConversationId,
                  cwd: this.options.workingDir,
                  mcpServers: [],
                },
                20_000,
              );
              sessionId = input.existingConversationId;
              this.liveAcpSessions.add(sessionId);
              await this.applyModelIfConfigured(sessionId);
            } catch {
              sessionId = undefined;
            }
          }
        }

        if (!sessionId) {
          const created = (await this.sendRpc(
            "session/new",
            {
              cwd: this.options.workingDir,
              mcpServers: [],
            },
            30_000,
          )) as { sessionId?: string };

          if (!created?.sessionId) {
            throw new Error("Antigravity ACP không trả về sessionId.");
          }
          sessionId = created.sessionId;
          isNewSession = true;
          this.liveAcpSessions.add(sessionId);
          await this.applyModelIfConfigured(sessionId);
        }

        const finalPrompt =
          isNewSession && input.conversationTitle
            ? `${input.conversationTitle}\n\n${input.prompt}`
            : input.prompt;

        this.activeSessionId = sessionId;
        this.activeChunks = [];

        const promptTimeoutMs = input.turnTimeoutMs ?? this.options.timeoutMs;
        try {
          await this.sendRpc(
            "session/prompt",
            {
              sessionId,
              prompt: [{ type: "text", text: finalPrompt }],
            },
            promptTimeoutMs,
          );

          const text =
            this.activeChunks.join("").trim() || "(Antigravity ACP không trả về nội dung.)";

          return {
            text,
            conversationId: sessionId,
            durationMs: Date.now() - start,
          };
        } catch (err) {
          this.teardownProcess(err instanceof Error ? err : new Error(String(err)));
          throw err;
        } finally {
          this.activeSessionId = null;
          this.activeChunks = [];
        }
      } finally {
        this.inFlight = Math.max(0, this.inFlight - 1);
        const now = Date.now();
        this.lastUsedAt = now;
        this.lastActivityAt = now;
      }
    };

    const next = this.requestQueue.then(execute, execute);
    this.requestQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async applyModelIfConfigured(sessionId: string): Promise<void> {
    if (!this.options.model) return;
    await this.sendRpc(
      "session/set_model",
      {
        sessionId,
        modelId: this.options.model,
      },
      15_000,
    );
  }

  private async ensureReady(): Promise<void> {
    if (this.readyPromise && this.child && this.child.exitCode === null) {
      return this.readyPromise;
    }

    this.teardownProcess(new Error("Restarting Antigravity ACP worker"));
    this.readyPromise = this.spawnAndInitialize().catch((err) => {
      this.teardownProcess(err instanceof Error ? err : new Error(String(err)));
      throw err;
    });
    return this.readyPromise;
  }

  private async spawnAndInitialize(): Promise<void> {
    const isWin = process.platform === "win32";
    const bin = this.options.binOverride ?? (isWin ? "agy.exe" : "agy");

    const child = spawn(bin, this.options.spawnArgsOverride ?? ["acp", "--stdio"], {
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
      // Drain stderr to prevent buffer blocking
    });

    child.on("error", (err) => {
      this.teardownProcess(new Error(`Không thể khởi chạy Antigravity ACP (${bin}): ${err.message}`));
    });

    child.on("exit", (code, signal) => {
      if (this.child === child) {
        this.teardownProcess(
          new Error(
            `Tiến trình Antigravity ACP đã dừng (code=${code ?? "null"}, signal=${signal ?? "none"}).`,
          ),
        );
      }
    });

    child.stdin.on("error", () => {
      // Handled by exit/error handlers
    });

    await this.sendRpc(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
      },
      30_000,
    );
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;

    let msg: AcpJsonRpcMessage;
    try {
      msg = JSON.parse(trimmed) as AcpJsonRpcMessage;
    } catch {
      return;
    }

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

    // Fail-closed: never allow ACP subprocess to run arbitrary OS/write tools directly;
    // all file/rule/memory/publish mutations must pass through the bot's Sandbox + AdminGuard.
    if (msg.method === "session/request_permission" && typeof msg.id === "number") {
      this.writeJsonLine({
        jsonrpc: "2.0",
        id: msg.id,
        result: { outcome: { outcome: "cancelled" } },
      });
      return;
    }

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
      return Promise.reject(new Error("Tiến trình Antigravity ACP chưa sẵn sàng."));
    }

    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `Antigravity ACP quá thời gian chờ (${Math.round(timeoutMs / 1000)}s) cho lệnh ${method}.`,
          ),
        );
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
    this.liveAcpSessions.clear();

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

/**
 * Uses the official Antigravity CLI in persistent warm ACP mode (`agy acp --stdio`)
 * with a per-group worker pool so multiple Telegram groups and background tasks
 * (image generation / auto-summary) execute concurrently without blocking each other.
 */
export class AgyCliProvider {
  private readonly options: AgyProviderOptions;
  private readonly maxWorkers: number;
  private readonly sessions = new Map<string, StoredSession>();
  private readonly workers = new Map<string, AgyAcpWorker>();
  private standbyWorker: AgyAcpWorker | null = null;
  private loadPromise: Promise<void> | null = null;
  private saveChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: AgyProviderOptions) {
    this.options = options;
    this.maxWorkers = Math.max(1, options.maxConcurrentWorkers ?? DEFAULT_MAX_CONCURRENT_WORKERS);
  }

  public getActiveWorkerCount(): number {
    return this.workers.size + (this.standbyWorker ? 1 : 0);
  }

  public getConversationId(sessionKey: string): string | undefined {
    return this.sessions.get(sessionKey)?.conversationId;
  }

  public getSessionInfo(sessionKey: string): AgySessionInfo | undefined {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return undefined;
    return {
      conversationId: entry.conversationId,
      title: entry.title,
      turns: entry.turns,
    };
  }

  public async warmup(): Promise<void> {
    if (this.closed) return;
    await this.loadSessionsOnce();
    if (!this.standbyWorker && this.workers.size === 0) {
      this.standbyWorker = new AgyAcpWorker(this.options);
      await this.standbyWorker.warmup();
    }
  }

  public close(): void {
    this.closed = true;
    this.standbyWorker?.close();
    this.standbyWorker = null;
    for (const worker of this.workers.values()) {
      worker.close();
    }
    this.workers.clear();
  }

  public async resetSession(sessionKey: string): Promise<void> {
    await this.loadSessionsOnce();
    const prev = this.sessions.get(sessionKey);
    if (prev) {
      this.workers.get(sessionKey)?.forgetLiveSession(prev.conversationId);
    }
    this.sessions.delete(sessionKey);
    await this.saveSessions();
  }

  private async loadSessionsOnce(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const storePath = this.options.sessionStorePath;
        if (!storePath) return;

        try {
          const raw = await fs.readFile(storePath, "utf8");
          const parsed = JSON.parse(raw) as Record<string, StoredSession>;
          for (const [k, v] of Object.entries(parsed)) {
            if (v && typeof v.conversationId === "string" && typeof v.turns === "number") {
              this.sessions.set(k, v);
            }
          }
        } catch {
          // File may not exist yet
        }
      })();
    }
    return this.loadPromise;
  }

  private saveSessions(): Promise<void> {
    const storePath = this.options.sessionStorePath;
    if (!storePath) return Promise.resolve();

    const write = async (): Promise<void> => {
      try {
        await fs.mkdir(path.dirname(storePath), { recursive: true });
        const obj = Object.fromEntries(this.sessions.entries());
        await fs.writeFile(storePath, JSON.stringify(obj, null, 2), "utf8");
      } catch {
        // Non-fatal persistence failure
      }
    };

    const next = this.saveChain.then(write, write);
    this.saveChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private acquireWorker(lane: string): AgyAcpWorker {
    const existing = this.workers.get(lane);
    if (existing) {
      return existing;
    }

    if (this.workers.size >= this.maxWorkers) {
      // Evict the least-recently-used IDLE worker to keep RAM bounded
      let lruKey: string | null = null;
      let lruAt = Number.POSITIVE_INFINITY;
      for (const [key, worker] of this.workers.entries()) {
        if (worker.busyCount === 0 && worker.lastActiveAt < lruAt) {
          lruAt = worker.lastActiveAt;
          lruKey = key;
        }
      }

      if (lruKey) {
        const evicted = this.workers.get(lruKey);
        this.workers.delete(lruKey);
        evicted?.close();
      } else {
        // Every worker is simultaneously busy -> share the least-loaded lane safely
        let leastLoaded: AgyAcpWorker | null = null;
        for (const worker of this.workers.values()) {
          if (!leastLoaded || worker.busyCount < leastLoaded.busyCount) {
            leastLoaded = worker;
          }
        }
        if (leastLoaded) {
          return leastLoaded;
        }
      }
    }

    if (this.standbyWorker?.isStale()) {
      this.standbyWorker.close();
      this.standbyWorker = null;
    }

    const worker = this.standbyWorker ?? new AgyAcpWorker(this.options);
    this.standbyWorker = null;
    this.workers.set(lane, worker);
    return worker;
  }

  private isRecoverableWorkerError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /(?:quá thời gian chờ|đã dừng|chưa sẵn sàng|EPIPE|EOF|socket|connection)/i.test(msg);
  }

  public async generate(
    prompt: string,
    sessionKey?: string,
    conversationTitle?: string,
  ): Promise<AgyTurnResult> {
    if (this.closed) {
      throw new Error("AgyCliProvider đã đóng.");
    }

    await this.loadSessionsOnce();

    const lane = sessionKey ?? UTILITY_LANE;
    const isLongImageTask = Boolean(sessionKey && sessionKey.startsWith("internal:image-"));
    const firstAttemptTimeoutMs = isLongImageTask
      ? this.options.timeoutMs
      : Math.min(this.options.timeoutMs, CHAT_TURN_ATTEMPT_CAP_MS);

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const worker = this.acquireWorker(lane);
      const existing = attempt === 1 && sessionKey ? this.sessions.get(sessionKey) : undefined;
      const canReuse =
        attempt === 1 && existing !== undefined && existing.turns < MAX_TURNS_PER_CONVERSATION;

      try {
        const result = await worker.runTurn({
          prompt,
          existingConversationId: existing?.conversationId,
          canReuse,
          conversationTitle,
          turnTimeoutMs: attempt === 1 ? firstAttemptTimeoutMs : this.options.timeoutMs,
        });

        if (sessionKey && result.conversationId) {
          const prevTurns =
            existing && existing.conversationId === result.conversationId ? existing.turns : 0;
          this.sessions.set(sessionKey, {
            conversationId: result.conversationId,
            title: conversationTitle ?? existing?.title,
            turns: prevTurns + 1,
            updatedAt: new Date().toISOString(),
          });
          await this.saveSessions();
        }

        return result;
      } catch (err) {
        if (sessionKey) {
          this.sessions.delete(sessionKey);
        }

        if (attempt === 1 && !this.closed && this.isRecoverableWorkerError(err)) {
          // Drop stale worker for this lane and transparently retry once on a fresh ACP process
          const failedWorker = this.workers.get(lane);
          if (failedWorker === worker) {
            this.workers.delete(lane);
            failedWorker.close();
          }
          continue;
        }
        throw err;
      }
    }

    throw new Error("Antigravity ACP không thể hoàn thành yêu cầu sau khi tự khởi động lại.");
  }
}
