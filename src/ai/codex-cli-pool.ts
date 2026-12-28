import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildSafeChildEnv } from "../security/egress-sanitizer.js";

export interface CodexCliResult {
  text: string;
  durationMs: number;
}

export interface CodexCliPoolOptions {
  bin?: string;
  /** Arguments placed before the Codex flags (tests run a fake CLI through node). */
  binArgs?: string[];
  timeoutMs?: number;
  maxConcurrent?: number;
}

/**
 * Flags that keep `codex exec` clean, fast, and isolated:
 * - `--ignore-user-config`: skips personal `~/.codex/config.toml` (avoids unsupported default models & slow hooks) while keeping `CODEX_HOME` auth.
 * - `--ignore-rules`: skips personal execpolicy rules.
 * - `--ephemeral`: never writes session files to disk.
 * - `--skip-git-repo-check`: runs cleanly in an empty temp working directory.
 * - `--sandbox read-only`: prevents file/command side effects.
 * - `--color never`: plain output.
 */
const LEAN_ARGS = [
  "exec",
  "--ignore-user-config",
  "--ignore-rules",
  "--ephemeral",
  "--skip-git-repo-check",
  "--sandbox", "read-only",
  "--color", "never",
];

function childEnv(): NodeJS.ProcessEnv {
  const env = buildSafeChildEnv();
  delete env.AGY_BRIDGE_TOKEN;
  return env;
}

export class CodexCliPool {
  private readonly bin: string;
  private readonly binArgs: string[];
  private readonly timeoutMs: number;
  private readonly maxConcurrent: number;
  private active = 0;
  private closed = false;
  private readonly queue: Array<() => void> = [];
  private readonly children = new Set<ChildProcessWithoutNullStreams>();

  constructor(options: CodexCliPoolOptions = {}) {
    this.bin = options.bin ?? (process.platform === "win32" ? "codex.exe" : "codex");
    this.binArgs = options.binArgs ?? [];
    this.timeoutMs = options.timeoutMs ?? 90_000;
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 2);
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Codex pool is closed."));
    if (signal?.aborted) return Promise.reject(new Error("Request aborted."));
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const onWake = () => {
        signal?.removeEventListener("abort", onAbort);
        if (this.closed) {
          reject(new Error("Codex pool is closed."));
          return;
        }
        this.active += 1;
        resolve();
      };
      const onAbort = () => {
        const idx = this.queue.indexOf(onWake);
        if (idx >= 0) this.queue.splice(idx, 1);
        reject(new Error("Request aborted."));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(onWake);
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  async generate(prompt: string, model?: string, signal?: AbortSignal): Promise<CodexCliResult> {
    await this.acquire(signal);
    const started = Date.now();
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "agent-os-codex-"));
    const outFile = path.join(tmpDir, "last-message.txt");
    try {
      const args = [...this.binArgs, ...LEAN_ARGS, "-o", outFile];
      if (model && model.trim() && model.trim() !== "default") {
        args.push("-m", model.trim());
      }
      args.push("-");

      const text = await new Promise<string>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("Request aborted."));
          return;
        }
        const child = spawn(this.bin, args, {
          cwd: tmpDir,
          env: childEnv(),
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        this.children.add(child);
        let settled = false;
        let stdout = "";
        let stderr = "";

        const finish = (err?: Error, value?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          this.children.delete(child);
          if (err) reject(err);
          else resolve(value ?? "");
        };

        const killChild = () => {
          try {
            if (child.exitCode === null && !child.killed) child.kill();
          } catch { /* ignore */ }
        };

        const timer = setTimeout(() => {
          killChild();
          finish(new Error(`Codex CLI timed out after ${this.timeoutMs}ms.`));
        }, this.timeoutMs);

        const onAbort = () => {
          killChild();
          finish(new Error("Request aborted."));
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => { stdout += chunk; });
        child.stderr.on("data", (chunk: string) => { stderr += chunk; });
        child.once("error", (err) => finish(err));
        child.once("close", (code) => {
          if (settled) return;
          let lastMessage = "";
          try {
            if (fs.existsSync(outFile)) lastMessage = fs.readFileSync(outFile, "utf8").trim();
          } catch { /* ignore */ }
          if (code === 0 && lastMessage) {
            finish(undefined, lastMessage);
            return;
          }
          if (code === 0 && stdout.trim()) {
            finish(undefined, stdout.trim());
            return;
          }
          const errMatch = stderr.match(/ERROR:\s*(\{[^\n]+\})/) ?? stdout.match(/ERROR:\s*(\{[^\n]+\})/);
          const detail = errMatch?.[1] || stderr.trim().slice(-400) || stdout.trim().slice(-400);
          finish(new Error(`Codex CLI exited with code ${code}${detail ? `: ${detail}` : "."}`));
        });

        child.stdin.on("error", () => { /* child may exit early */ });
        child.stdin.end(prompt, "utf8");
      });

      return { text, durationMs: Date.now() - started };
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      this.release();
    }
  }

  close(): void {
    this.closed = true;
    while (this.queue.length > 0) {
      this.queue.shift()?.();
    }
    for (const child of this.children) {
      try {
        if (child.exitCode === null && !child.killed) child.kill();
      } catch { /* ignore */ }
    }
    this.children.clear();
  }
}
