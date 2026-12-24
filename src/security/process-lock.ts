import fs from "node:fs";
import path from "node:path";

export interface ProcessLockInfo {
  pid: number;
  startedAt: string;
  hostname?: string | undefined;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    // EPERM means process exists but owned by another user; ESRCH means it does not exist
    return code === "EPERM";
  }
}

/**
 * Single-Instance PID Lockfile Guard (v16.1):
 * Prevents accidentally launching two Telegram long-polling bot instances against
 * the same workspace (which causes endless `409 Conflict` loops).
 * Automatically recovers from stale lockfiles left behind by hard crashes.
 */
export class ProcessInstanceLock {
  private readonly lockPath: string;
  private acquired = false;

  constructor(sandboxRoot: string, lockFileName = "bot.lock") {
    this.lockPath = path.join(path.resolve(sandboxRoot), ".bot", lockFileName);
  }

  public get path(): string {
    return this.lockPath;
  }

  public acquire(): { ok: true } | { ok: false; existingPid: number; startedAt?: string } {
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true });

    if (fs.existsSync(this.lockPath)) {
      try {
        const raw = fs.readFileSync(this.lockPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<ProcessLockInfo>;
        const existingPid = Number(parsed.pid);
        if (existingPid && existingPid !== process.pid && isProcessAlive(existingPid)) {
          return {
            ok: false,
            existingPid,
            ...(typeof parsed.startedAt === "string" ? { startedAt: parsed.startedAt } : {}),
          };
        }
        // Stale lockfile from dead process -> remove cleanly
        fs.unlinkSync(this.lockPath);
      } catch {
        try {
          fs.unlinkSync(this.lockPath);
        } catch {
          // Ignore
        }
      }
    }

    const payload: ProcessLockInfo = {
      pid: process.pid,
      startedAt: new Date().toISOString(),
    };
    try {
      fs.writeFileSync(this.lockPath, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
      });
      this.acquired = true;
      return { ok: true };
    } catch {
      // Lost race against another starting instance
      try {
        const raw = fs.readFileSync(this.lockPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<ProcessLockInfo>;
        return {
          ok: false,
          existingPid: Number(parsed.pid) || -1,
          ...(typeof parsed.startedAt === "string" ? { startedAt: parsed.startedAt } : {}),
        };
      } catch {
        return { ok: false, existingPid: -1 };
      }
    }
  }

  public release(): void {
    if (!this.acquired) return;
    this.acquired = false;
    try {
      if (fs.existsSync(this.lockPath)) {
        const raw = fs.readFileSync(this.lockPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<ProcessLockInfo>;
        if (parsed.pid === process.pid) {
          fs.unlinkSync(this.lockPath);
        }
      }
    } catch {
      // Ignore release errors on shutdown
    }
  }
}
