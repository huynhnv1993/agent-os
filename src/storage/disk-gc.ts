import fs from "node:fs/promises";
import path from "node:path";

export interface DiskGcPolicy {
  outputsMaxAgeDays?: number | undefined;
  uploadsMaxAgeDays?: number | undefined;
  generatedMaxAgeDays?: number | undefined;
  intervalMs?: number | undefined;
  initialDelayMs?: number | undefined;
}

export interface DiskGcRunResult {
  ranAt: string;
  scannedFiles: number;
  deletedFiles: number;
  freedBytes: number;
}

export interface DirDiskStats {
  dir: string;
  files: number;
  bytes: number;
}

export interface DiskUsageSnapshot {
  dirs: DirDiskStats[];
  totalBytes: number;
  lastGcRun: DiskGcRunResult | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const DEFAULT_INITIAL_DELAY_MS = 60_000;

async function walkFilesSafe(absDir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(absDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      const sub = await walkFilesSafe(full);
      out.push(...sub);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Workspace Disk TTL Garbage Collector (ADR-11.2):
 * Periodically prunes expired temporary/media artifacts in `outputs/`, `uploads/`, and `generated/`.
 * Strictly NEVER touches `.bot/` persistent state (SQLite DBs, rules, memory, faces, transcripts).
 */
export class WorkspaceDiskGc {
  private readonly rootDir: string;
  private readonly rules: ReadonlyArray<{ relDir: string; maxAgeMs: number }>;
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private initTimer: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastRun: DiskGcRunResult | null = null;

  constructor(sandboxRootDir: string, policy?: DiskGcPolicy) {
    this.rootDir = path.resolve(sandboxRootDir);
    const outputsDays = Math.max(1, policy?.outputsMaxAgeDays ?? 7);
    const uploadsDays = Math.max(1, policy?.uploadsMaxAgeDays ?? 7);
    const generatedDays = Math.max(1, policy?.generatedMaxAgeDays ?? 30);
    this.rules = [
      { relDir: "outputs", maxAgeMs: outputsDays * DAY_MS },
      { relDir: "uploads", maxAgeMs: uploadsDays * DAY_MS },
      { relDir: "generated", maxAgeMs: generatedDays * DAY_MS },
    ];
    this.intervalMs = policy?.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.initialDelayMs = policy?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  }

  public start(): void {
    if (this.timer || this.initTimer) return;
    this.initTimer = setTimeout(() => {
      this.initTimer = null;
      void this.runOnce().catch(() => undefined);
    }, this.initialDelayMs);
    this.initTimer.unref();

    this.timer = setInterval(() => {
      void this.runOnce().catch(() => undefined);
    }, this.intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.initTimer) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async runOnce(nowMs = Date.now()): Promise<DiskGcRunResult> {
    let scannedFiles = 0;
    let deletedFiles = 0;
    let freedBytes = 0;

    for (const rule of this.rules) {
      const targetDir = path.resolve(this.rootDir, rule.relDir);
      // Safety invariant: never escape rootDir or touch .bot
      if (!targetDir.startsWith(this.rootDir) || rule.relDir.startsWith(".bot")) {
        continue;
      }
      const files = await walkFilesSafe(targetDir);
      for (const f of files) {
        scannedFiles += 1;
        try {
          const stat = await fs.stat(f);
          if (nowMs - stat.mtimeMs >= rule.maxAgeMs) {
            await fs.unlink(f);
            deletedFiles += 1;
            freedBytes += stat.size;
          }
        } catch {
          // File may already have been deleted concurrently
        }
      }
    }

    this.lastRun = {
      ranAt: new Date(nowMs).toISOString(),
      scannedFiles,
      deletedFiles,
      freedBytes,
    };
    return this.lastRun;
  }

  public async getDiskUsageSnapshot(): Promise<DiskUsageSnapshot> {
    const inspectedDirs = [".bot", "outputs", "uploads", "generated"];
    const dirs: DirDiskStats[] = [];
    let totalBytes = 0;

    for (const rel of inspectedDirs) {
      const files = await walkFilesSafe(path.resolve(this.rootDir, rel));
      let bytes = 0;
      for (const f of files) {
        try {
          const st = await fs.stat(f);
          bytes += st.size;
        } catch {
          // Ignore transient race
        }
      }
      dirs.push({ dir: rel, files: files.length, bytes });
      totalBytes += bytes;
    }

    return {
      dirs,
      totalBytes,
      lastGcRun: this.lastRun,
    };
  }
}
