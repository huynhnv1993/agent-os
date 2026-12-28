import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildSafeChildEnv } from "../security/egress-sanitizer.js";

export interface ClaudeCliResult {
  text: string;
  durationMs: number;
}

export interface ClaudeCliPoolOptions {
  bin?: string;
  /** Arguments placed before the Claude flags (tests run a fake CLI through node). */
  binArgs?: string[];
  timeoutMs?: number;
  maxConcurrent?: number;
}

/**
 * Personal hooks, MCP servers and tools are switched off: they cost tens of seconds per call, and
 * chat text coming from the bot must not be able to reach tools on the host. Removing the tools is
 * not enough: the CLI itself expands "@path" in a prompt into that file's content, so reads are also
 * denied here and attachments are disabled in `childEnv`.
 */
const LEAN_ARGS = [
  "-p",
  "--input-format", "stream-json",
  "--output-format", "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--setting-sources", "",
  "--strict-mcp-config",
  "--tools", "",
  "--settings", JSON.stringify({ permissions: { deny: ["Read"] } }),
  "--disable-slash-commands",
  "--system-prompt", "You are a helpful assistant. Follow the instructions in the user message.",
];

function childEnv(): NodeJS.ProcessEnv {
  const env = buildSafeChildEnv();
  delete env.AGY_BRIDGE_TOKEN;
  env.CLAUDE_CODE_DISABLE_ATTACHMENTS = "1";
  return env;
}

/** An empty directory, so relative paths in a prompt do not point into the project. */
function neutralCwd(): string {
  const dir = path.join(os.tmpdir(), "agent-os-claude-cli");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** One `claude` process that answers exactly one prompt, so no conversation outlives its request. */
class OneShotClaude {
  private readonly child: ChildProcessWithoutNullStreams;
  private buf = "";
  private stderrTail = "";
  private failure: Error | null = null;
  private settle: ((outcome: string | Error) => void) | null = null;

  constructor(bin: string, args: string[], readonly model: string | undefined) {
    this.child = spawn(bin, args, {
      cwd: neutralCwd(),
      env: childEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-1000);
    });
    // A write to a process that just died must not crash the bridge; "close" reports the failure.
    this.child.stdin.on("error", () => undefined);
    this.child.on("error", (err) => this.finish(err));
    this.child.on("close", (code) =>
      this.finish(new Error(this.stderrTail.trim() || `claude exited with code ${code} before returning a result.`)),
    );
  }

  get usable(): boolean {
    return this.failure === null && this.child.exitCode === null && this.child.signalCode === null;
  }

  ask(prompt: string, timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (this.failure) {
        reject(this.failure);
        return;
      }
      const timer = setTimeout(
        () => this.finish(new Error(`Claude CLI timed out after ${timeoutMs}ms.`)),
        timeoutMs,
      );
      this.settle = (outcome) => {
        clearTimeout(timer);
        if (outcome instanceof Error) reject(outcome);
        else resolve(outcome);
      };
      this.child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: prompt } })}\n`);
    });
  }

  dispose(): void {
    this.finish(new Error("Claude CLI process was stopped."));
  }

  private finish(outcome: string | Error): void {
    if (this.failure) return;
    this.failure = outcome instanceof Error ? outcome : new Error("Claude CLI process was already used.");
    this.settle?.(outcome);
    this.settle = null;
    this.child.kill();
  }

  private onStdout(chunk: string): void {
    this.buf += chunk;
    let idx = this.buf.indexOf("\n");
    while (idx !== -1) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      idx = this.buf.indexOf("\n");
      if (!line.startsWith("{")) continue;
      let msg: { type?: string; subtype?: string; result?: unknown; is_error?: boolean };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        continue;
      }
      if (msg.type !== "result") continue;
      const text = typeof msg.result === "string" ? msg.result.trim() : "";
      const failed = msg.is_error === true || (msg.subtype !== undefined && msg.subtype !== "success");
      this.finish(
        failed
          ? new Error(text || this.stderrTail.trim() || `Claude returned error (${msg.subtype ?? "unknown"}).`)
          : text || "(Claude CLI không trả về nội dung.)",
      );
    }
  }
}

/** Keeps one started, unused process ready so a request skips CLI startup. */
export class ClaudeCliPool {
  private readonly bin: string;
  private readonly binArgs: string[];
  private readonly timeoutMs: number;
  private readonly maxConcurrent: number;
  private readonly running = new Set<OneShotClaude>();
  private readonly waiters: Array<() => void> = [];
  private active = 0;
  private spare: OneShotClaude | null = null;
  private closed = false;

  constructor(options: ClaudeCliPoolOptions = {}) {
    this.bin = options.bin ?? (process.platform === "win32" ? "claude.exe" : "claude");
    this.binArgs = options.binArgs ?? [];
    this.timeoutMs = options.timeoutMs ?? 90_000;
    this.maxConcurrent = options.maxConcurrent ?? 3;
  }

  /** Aborting `signal` drops a queued request or stops its running process. */
  async generate(prompt: string, model?: string, signal?: AbortSignal): Promise<ClaudeCliResult> {
    const started = Date.now();
    await this.acquire(signal);
    try {
      if (this.closed) throw new Error("Claude CLI pool is closed.");
      signal?.throwIfAborted();
      const worker = this.take(model);
      const onAbort = () => worker.dispose();
      signal?.addEventListener("abort", onAbort, { once: true });
      this.running.add(worker);
      try {
        const text = await worker.ask(prompt, this.timeoutMs);
        // Only after a success: a broken install or login must not respawn in the background.
        this.prepareSpare(model);
        return { text, durationMs: Date.now() - started };
      } finally {
        signal?.removeEventListener("abort", onAbort);
        this.running.delete(worker);
      }
    } finally {
      this.release();
    }
  }

  close(): void {
    this.closed = true;
    this.spare?.dispose();
    this.spare = null;
    for (const worker of this.running) worker.dispose();
  }

  private start(model: string | undefined): OneShotClaude {
    const args = [...this.binArgs, ...LEAN_ARGS, ...(model ? ["--model", model] : [])];
    return new OneShotClaude(this.bin, args, model);
  }

  private take(model: string | undefined): OneShotClaude {
    const spare = this.spare;
    if (spare?.usable && spare.model === model) {
      this.spare = null;
      return spare;
    }
    return this.start(model);
  }

  private prepareSpare(model: string | undefined): void {
    if (this.closed || (this.spare?.usable && this.spare.model === model)) return;
    this.spare?.dispose();
    this.spare = null;
    try {
      this.spare = this.start(model);
    } catch {
      // The answer is already in hand; the next request will start its own process and report this.
    }
  }

  private async acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return;
    }
    // release() hands its slot over directly, so `active` stays unchanged here.
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        this.waiters.splice(this.waiters.indexOf(grant), 1);
        reject(signal?.reason);
      };
      const grant = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      this.waiters.push(grant);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.active -= 1;
  }
}
