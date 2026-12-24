import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MetricsStore } from "./metrics-store.js";

/** Structural DIP interface so `src/security` never depends on `src/ai` */
export interface IdleEvictableCoordinator {
  evictAllIdle(): Promise<string[]>;
}

export interface WatchdogHeartbeat {
  pid: number;
  startedAt: string;
  updatedAt: string;
  uptimeSec: number;
  rssMb: number;
  heapUsedMb: number;
  eventLoopLagMs: number;
  walBytes: number;
  acpWarm: boolean;
  mtprotoOk: boolean;
  proxyCircuitState: "closed" | "open" | "half_open";
  lastBackupDate: string | null;
  pressureEvictions: number;
}

export interface SqliteBackupResult {
  dateKey: string;
  backupDir: string;
  backedUpFiles: string[];
  failedFiles: string[];
  prunedOldDirs: number;
  totalBytes: number;
  durationMs: number;
}

export interface ProcessWatchdogOptions {
  sandboxRoot: string;
  mlCoordinator?: IdleEvictableCoordinator | undefined;
  metricsStore?: MetricsStore | undefined;
  onBeforeBackup?: (() => void) | undefined;
  getMtprotoRunning?: (() => boolean) | undefined;
  getAcpWarm?: (() => boolean) | undefined;
  getProxyCircuitState?: (() => "closed" | "open" | "half_open") | undefined;
  sendOwnerDm?: ((ownerId: number, text: string) => Promise<void>) | undefined;
  ownerIds?: Iterable<number> | undefined;
  heartbeatIntervalMs?: number | undefined;
  maxRssMb?: number | undefined;
  maxEventLoopLagMs?: number | undefined;
  backupHourVn?: number | undefined;
  backupRetentionDays?: number | undefined;
  /** Override for deterministic unit tests */
  getMemoryUsage?: (() => { rss: number; heapUsed: number }) | undefined;
}

function getVnDateParts(now = new Date()): { dateKey: string; hour: number } {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  const hourRaw = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  return {
    dateKey: `${year}-${month}-${day}`,
    hour: Number.isFinite(hourRaw) ? hourRaw % 24 : 0,
  };
}

/**
 * In-Process Self-Recovery Watchdog & Daily WAL-Safe SQLite Backup Engine (v16):
 * 1) Writes atomic `workspace/.bot/heartbeat.json` every 30s so external Windows Supervisor can detect hangs.
 * 2) Monitors RSS & event-loop lag; sheds idle ONNX models via `LocalMlCoordinator.evictAllIdle()` on pressure.
 * 3) Performs daily WAL-safe atomic SQLite `VACUUM INTO` backups into `workspace/.bot/backups/YYYY-MM-DD/`
 *    with 7-day rolling retention (also triggerable on-demand via `/health backup`).
 */
export class ProcessWatchdog {
  private readonly sandboxRoot: string;
  private readonly heartbeatPath: string;
  private readonly backupsRoot: string;
  private readonly mlCoordinator: IdleEvictableCoordinator | undefined;
  private readonly metricsStore: MetricsStore | undefined;
  private readonly onBeforeBackup: (() => void) | undefined;
  private readonly getMtprotoRunning: (() => boolean) | undefined;
  private readonly getAcpWarm: (() => boolean) | undefined;
  private readonly getProxyCircuitState: (() => "closed" | "open" | "half_open") | undefined;
  private readonly sendOwnerDm: ((ownerId: number, text: string) => Promise<void>) | undefined;
  private readonly ownerIds: number[];
  private readonly heartbeatIntervalMs: number;
  private readonly maxRssMb: number;
  private readonly maxEventLoopLagMs: number;
  private readonly backupHourVn: number;
  private readonly backupRetentionDays: number;
  private readonly getMemoryUsage: () => { rss: number; heapUsed: number };

  private readonly startedAtMs = Date.now();
  private readonly startedAtIso = new Date(this.startedAtMs).toISOString();
  private timer: NodeJS.Timeout | null = null;
  private lastTickExpectedMs = 0;
  private lastEventLoopLagMs = 0;
  private consecutiveHighLagTicks = 0;
  private pressureEvictions = 0;
  private lastAlertSentMs = 0;
  private lastBackupDate: string | null = null;
  private lastBackupResult: SqliteBackupResult | null = null;
  private lastHeartbeat: WatchdogHeartbeat | null = null;
  private backupRunning = false;

  constructor(options: ProcessWatchdogOptions) {
    this.sandboxRoot = path.resolve(options.sandboxRoot);
    this.heartbeatPath = path.join(this.sandboxRoot, ".bot", "heartbeat.json");
    this.backupsRoot = path.join(this.sandboxRoot, ".bot", "backups");
    this.mlCoordinator = options.mlCoordinator;
    this.metricsStore = options.metricsStore;
    this.onBeforeBackup = options.onBeforeBackup;
    this.getMtprotoRunning = options.getMtprotoRunning;
    this.getAcpWarm = options.getAcpWarm;
    this.getProxyCircuitState = options.getProxyCircuitState;
    this.sendOwnerDm = options.sendOwnerDm;
    this.ownerIds = options.ownerIds ? Array.from(options.ownerIds) : [];
    this.heartbeatIntervalMs = Math.max(5_000, options.heartbeatIntervalMs ?? 30_000);
    this.maxRssMb = Math.max(256, options.maxRssMb ?? 1400);
    this.maxEventLoopLagMs = Math.max(500, options.maxEventLoopLagMs ?? 2000);
    this.backupHourVn = Math.max(0, Math.min(23, options.backupHourVn ?? 3));
    this.backupRetentionDays = Math.max(1, options.backupRetentionDays ?? 7);
    this.getMemoryUsage = options.getMemoryUsage ?? (() => process.memoryUsage());
  }

  public start(): void {
    if (this.timer) return;
    this.lastTickExpectedMs = Date.now() + this.heartbeatIntervalMs;
    void this.tick(true).catch(() => undefined);
    this.timer = setInterval(() => {
      void this.tick(false).catch(() => undefined);
    }, this.heartbeatIntervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public getSnapshot(): {
    heartbeat: WatchdogHeartbeat | null;
    lastBackup: SqliteBackupResult | null;
    maxRssMb: number;
    backupHourVn: number;
  } {
    return {
      heartbeat: this.lastHeartbeat,
      lastBackup: this.lastBackupResult,
      maxRssMb: this.maxRssMb,
      backupHourVn: this.backupHourVn,
    };
  }

  /**
   * Executes one watchdog cycle: measures RSS & lag, writes atomic heartbeat,
   * sheds idle ONNX RAM on pressure, and triggers daily 03:00 VN SQLite backup.
   */
  public async tick(isInitial = false): Promise<WatchdogHeartbeat> {
    const nowMs = Date.now();
    if (!isInitial && this.lastTickExpectedMs > 0) {
      this.lastEventLoopLagMs = Math.max(0, nowMs - this.lastTickExpectedMs);
    } else {
      this.lastEventLoopLagMs = 0;
    }
    this.lastTickExpectedMs = nowMs + this.heartbeatIntervalMs;

    const mem = this.getMemoryUsage();
    const rssMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
    const heapUsedMb = Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10;

    if (this.lastEventLoopLagMs >= this.maxEventLoopLagMs) {
      this.consecutiveHighLagTicks += 1;
    } else {
      this.consecutiveHighLagTicks = 0;
    }

    const rssPressure = rssMb >= this.maxRssMb;
    const lagPressure = this.consecutiveHighLagTicks >= 3;

    if (rssPressure || lagPressure) {
      const evicted = this.mlCoordinator ? await this.mlCoordinator.evictAllIdle() : [];
      if (evicted.length > 0) {
        this.pressureEvictions += evicted.length;
      }
      const reason = rssPressure
        ? `RSS=${rssMb}MB >= ${this.maxRssMb}MB`
        : `EventLoopLag=${this.lastEventLoopLagMs}ms (${this.consecutiveHighLagTicks} ticks)`;
      this.metricsStore?.recordSoftError(
        "watchdog_pressure",
        `${reason}; evicted=[${evicted.join(",") || "none"}]`,
      );
      await this.maybeAlertOwner(
        `🛡️ Watchdog cảnh báo tải hệ thống (${reason}). Đã tự giải phóng ML idle: ${evicted.join(", ") || "không có model idle"}.`,
      );
      this.consecutiveHighLagTicks = 0;
    }

    // Daily automatic backup at/after configured VN hour (default 03:00 UTC+7)
    const vn = getVnDateParts(new Date(nowMs));
    if (!isInitial && !this.backupRunning && vn.hour >= this.backupHourVn && this.lastBackupDate !== vn.dateKey) {
      const existingTodayDir = path.join(this.backupsRoot, vn.dateKey);
      if (fs.existsSync(existingTodayDir)) {
        this.lastBackupDate = vn.dateKey;
      } else {
        try {
          await this.runSqliteBackupNow(vn.dateKey);
        } catch (err) {
          this.metricsStore?.recordSoftError("watchdog_backup", err);
        }
      }
    }

    const walBytes = await this.measureWalBytes();
    const heartbeat: WatchdogHeartbeat = {
      pid: process.pid,
      startedAt: this.startedAtIso,
      updatedAt: new Date(nowMs).toISOString(),
      uptimeSec: Math.max(0, Math.floor((nowMs - this.startedAtMs) / 1000)),
      rssMb,
      heapUsedMb,
      eventLoopLagMs: this.lastEventLoopLagMs,
      walBytes,
      acpWarm: this.getAcpWarm ? this.getAcpWarm() : false,
      mtprotoOk: this.getMtprotoRunning ? this.getMtprotoRunning() : false,
      proxyCircuitState: this.getProxyCircuitState ? this.getProxyCircuitState() : "closed",
      lastBackupDate: this.lastBackupDate,
      pressureEvictions: this.pressureEvictions,
    };

    this.lastHeartbeat = heartbeat;
    await this.writeHeartbeatAtomic(heartbeat);
    return heartbeat;
  }

  private async writeHeartbeatAtomic(hb: WatchdogHeartbeat): Promise<void> {
    const dir = path.dirname(this.heartbeatPath);
    await fsp.mkdir(dir, { recursive: true });
    const tmpPath = `${this.heartbeatPath}.${process.pid}.tmp`;
    await fsp.writeFile(tmpPath, `${JSON.stringify(hb, null, 2)}\n`, "utf8");
    await fsp.rename(tmpPath, this.heartbeatPath);
  }

  private async maybeAlertOwner(text: string): Promise<void> {
    if (!this.sendOwnerDm || this.ownerIds.length === 0) return;
    const now = Date.now();
    if (now - this.lastAlertSentMs < 6 * 3_600_000) return;
    this.lastAlertSentMs = now;
    for (const ownerId of this.ownerIds) {
      await this.sendOwnerDm(ownerId, text).catch(() => undefined);
    }
  }

  /**
   * Discovers all SQLite DB files under `workspace/.bot/` (excluding `backups/`)
   * and creates WAL-safe consistent snapshots via `VACUUM INTO`, then prunes old backup folders.
   */
  public async runSqliteBackupNow(explicitDateKey?: string): Promise<SqliteBackupResult> {
    if (this.backupRunning) {
      return (
        this.lastBackupResult ?? {
          dateKey: explicitDateKey ?? getVnDateParts().dateKey,
          backupDir: this.backupsRoot,
          backedUpFiles: [],
          failedFiles: [],
          prunedOldDirs: 0,
          totalBytes: 0,
          durationMs: 0,
        }
      );
    }

    this.backupRunning = true;
    const startMs = Date.now();
    const dateKey = explicitDateKey ?? getVnDateParts().dateKey;
    const backupDir = path.join(this.backupsRoot, dateKey);
    const backedUpFiles: string[] = [];
    const failedFiles: string[] = [];
    let totalBytes = 0;

    try {
      try {
        this.onBeforeBackup?.();
      } catch {
        // Non-fatal pre-backup WAL checkpoint
      }
      await fsp.mkdir(backupDir, { recursive: true });
      const botDir = path.join(this.sandboxRoot, ".bot");
      const sqliteSources = await this.discoverSqliteFiles(botDir);

      for (const srcAbs of sqliteSources) {
        const rel = path.relative(botDir, srcAbs);
        const safeName = rel.replace(/[\\/]+/g, "_");
        const destAbs = path.join(backupDir, safeName);
        try {
          if (fs.existsSync(destAbs)) {
            await fsp.unlink(destAbs);
          }
          const db = new DatabaseSync(srcAbs);
          try {
            db.exec("PRAGMA busy_timeout = 5000;");
            db.exec("PRAGMA wal_checkpoint(PASSIVE);");
            const escapedDest = destAbs.replace(/'/g, "''");
            db.exec(`VACUUM INTO '${escapedDest}'`);
          } finally {
            db.close();
          }
          const stat = await fsp.stat(destAbs);
          totalBytes += stat.size;
          backedUpFiles.push(safeName);
        } catch (err) {
          failedFiles.push(`${safeName}: ${err instanceof Error ? err.message : String(err)}`);
          this.metricsStore?.recordSoftError("watchdog_backup", err);
        }
      }

      const prunedOldDirs = await this.pruneOldBackupDirs();
      this.lastBackupDate = dateKey;
      const result: SqliteBackupResult = {
        dateKey,
        backupDir,
        backedUpFiles,
        failedFiles,
        prunedOldDirs,
        totalBytes,
        durationMs: Date.now() - startMs,
      };
      this.lastBackupResult = result;
      return result;
    } finally {
      this.backupRunning = false;
    }
  }

  private async measureWalBytes(): Promise<number> {
    const botDir = path.join(this.sandboxRoot, ".bot");
    if (!fs.existsSync(botDir)) return 0;
    let total = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 3) return;
      const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.name === "backups" || entry.name === "logs" || entry.name === "tmp") continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(abs, depth + 1);
        } else if (entry.isFile() && entry.name.endsWith(".sqlite-wal")) {
          const st = await fsp.stat(abs).catch(() => null);
          if (st) total += st.size;
        }
      }
    };
    await walk(botDir, 0);
    return total;
  }

  private async discoverSqliteFiles(rootDir: string): Promise<string[]> {
    const found: string[] = [];
    if (!fs.existsSync(rootDir)) return found;

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 3) return;
      const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.name === "backups" || entry.name === "logs" || entry.name === "tmp") continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(abs, depth + 1);
        } else if (entry.isFile() && entry.name.endsWith(".sqlite")) {
          found.push(abs);
        }
      }
    };

    await walk(rootDir, 0);
    return found.sort();
  }

  private async pruneOldBackupDirs(): Promise<number> {
    if (!fs.existsSync(this.backupsRoot)) return 0;
    const entries = await fsp.readdir(this.backupsRoot, { withFileTypes: true }).catch(() => []);
    const dateDirs = entries
      .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
      .map((e) => e.name)
      .sort();

    let pruned = 0;
    while (dateDirs.length > this.backupRetentionDays) {
      const oldest = dateDirs.shift();
      if (!oldest) break;
      await fsp.rm(path.join(this.backupsRoot, oldest), { recursive: true, force: true }).catch(() => undefined);
      pruned += 1;
    }
    return pruned;
  }
}
