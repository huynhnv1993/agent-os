import type { Bot, Context } from "grammy";
import type { LocalMlCoordinator } from "../ai/local-ml-coordinator.js";
import type { CallerRole } from "../security/admin-guard.js";
import type { MetricsStore } from "../security/metrics-store.js";
import type { ProcessWatchdog } from "../security/process-watchdog.js";
import type { WorkspaceDiskGc } from "../storage/disk-gc.js";

export interface HealthCommandDeps {
  metricsStore: MetricsStore;
  mlCoordinator?: LocalMlCoordinator | undefined;
  diskGc?: WorkspaceDiskGc | undefined;
  processWatchdog?: ProcessWatchdog | undefined;
  getProxyCircuitStatus?:
    | (() => { state: "closed" | "open" | "half_open"; consecutiveFailures: number; openRemainingSec: number })
    | undefined;
  getMtprotoRunning?: (() => boolean) | undefined;
  providerName: string;
  resolveRoleOrNotify: (ctx: Context, requireAdmin: boolean, commandName: string) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string) => Promise<void>;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/**
 * Formats a concise, sanitized `/health` diagnostic report covering process memory,
 * workspace disk usage & GC, local ML LRU budget, MTProto status, and soft-error telemetry.
 */
export async function buildHealthReport(deps: {
  metricsStore: MetricsStore;
  mlCoordinator?: LocalMlCoordinator | undefined;
  diskGc?: WorkspaceDiskGc | undefined;
  processWatchdog?: ProcessWatchdog | undefined;
  proxyCircuit?:
    | { state: "closed" | "open" | "half_open"; consecutiveFailures: number; openRemainingSec: number }
    | undefined;
  mtprotoRunning?: boolean | undefined;
  providerName: string;
}): Promise<string> {
  const mem = process.memoryUsage();
  const stats = deps.metricsStore.getStats();
  const softErrors = deps.metricsStore.getSoftErrorStats();
  const stageAvg = deps.metricsStore.getAverageStageTimings();
  const lines: string[] = [
    "🩺 BÁO CÁO SỨC KHỎE HỆ THỐNG (/health)",
    `• Uptime: ${formatUptime(stats.uptimeSec)} | Provider: ${deps.providerName}`,
    `• RAM tiến trình: RSS ${formatMb(mem.rss)} | Heap ${formatMb(mem.heapUsed)} / ${formatMb(mem.heapTotal)}`,
    `• Lượt xử lý: ${stats.turns} turns | Lỗi cứng: ${stats.errors} | P95: ${stats.p95Ms}ms | Failover: ${stats.failovers}`,
  ];

  if (stageAvg) {
    lines.push(
      `• Độ trễ trung bình theo tầng (${stageAvg.samples} mẫu): PreFetch ${stageAvg.preFetchMs}ms | RAG ${stageAvg.ragMs}ms | LLM ${stageAvg.llmMs}ms | Tool ${stageAvg.toolMs}ms | PreFlight ${stageAvg.preFlightMs}ms`,
    );
  }

  if (deps.proxyCircuit) {
    const cb = deps.proxyCircuit;
    const cbText =
      cb.state === "open"
        ? `🔴 OPEN (bypass 0ms, mở lại sau ${cb.openRemainingSec}s, lỗi liên tiếp=${cb.consecutiveFailures})`
        : cb.state === "half_open"
          ? `🟡 HALF-OPEN (lỗi trước=${cb.consecutiveFailures})`
          : `🟢 CLOSED`;
    lines.push(`• Proxy Circuit Breaker: ${cbText}`);
  }

  if (deps.processWatchdog) {
    const wd = deps.processWatchdog.getSnapshot();
    const hb = wd.heartbeat;
    const backupInfo = wd.lastBackup
      ? `${wd.lastBackup.dateKey} (${wd.lastBackup.backedUpFiles.length} DB, ${formatMb(wd.lastBackup.totalBytes)}, ${wd.lastBackup.durationMs}ms)`
      : `chưa chạy (lịch tự động ${String(wd.backupHourVn).padStart(2, "0")}:00 VN — hoặc gõ /health backup)`;
    lines.push(
      `• Self-Recovery Watchdog: ${hb ? `🟢 PID=${hb.pid} | Lag=${hb.eventLoopLagMs}ms | WAL=${formatMb(hb.walBytes)} | Evictions=${hb.pressureEvictions} (RSS cap ${wd.maxRssMb}MB)` : "🟡 đang khởi động"}`,
      `  SQLite Backup: ${backupInfo}`,
    );
  }

  if (deps.mtprotoRunning !== undefined) {
    lines.push(`• MTProto Observer: ${deps.mtprotoRunning ? "🟢 Connected (Read-Only)" : "⚪ Off / Disconnected"}`);
  }

  if (deps.mlCoordinator) {
    const ml = deps.mlCoordinator.getSnapshot();
    const engineSummary = ml.engines
      .map((e) => `${e.loaded ? "🟢" : "⚪"} ${e.id}(${e.weightMb}MB${e.activeOps > 0 ? `,busy=${e.activeOps}` : ""})`)
      .join(" | ");
    lines.push(
      `• Local ML LRU: ${ml.loadedCount}/${ml.maxLoadedModels} nạp (${ml.estimatedRamMb}/${ml.maxRamMb} MB, evictions=${ml.evictions})`,
      `  ${engineSummary || "(chưa đăng ký engine)"}`,
    );
  }

  if (deps.diskGc) {
    const disk = await deps.diskGc.getDiskUsageSnapshot();
    const dirSummary = disk.dirs.map((d) => `${d.dir}: ${d.files} file (${formatMb(d.bytes)})`).join(" | ");
    const gcInfo = disk.lastGcRun
      ? `lần gần nhất xóa ${disk.lastGcRun.deletedFiles} file (${formatMb(disk.lastGcRun.freedBytes)})`
      : "chưa chạy đợt đầu";
    lines.push(`• Ổ đĩa workspace (${formatMb(disk.totalBytes)}): ${dirSummary}`, `  Disk GC: ${gcInfo}`);
  }

  if (softErrors.total === 0) {
    lines.push("• Lỗi nền (Soft Errors): ✅ 0 lỗi");
  } else {
    const topSubs = softErrors.bySubsystem.map(([sub, cnt]) => `${sub}=${cnt}`).join(", ");
    lines.push(`• Lỗi nền (Soft Errors): ⚠️ ${softErrors.total} (${topSubs})`);
    const latest = softErrors.recent[softErrors.recent.length - 1];
    if (latest) {
      lines.push(`  Gần nhất [${latest.subsystem}]: ${latest.message}`);
    }
  }

  return lines.join("\n");
}

export function registerHealthCommand(bot: Bot, deps: HealthCommandDeps): void {
  bot.command("health", async (ctx) => {
    const role = await deps.resolveRoleOrNotify(ctx, true, "/health");
    if (!role) return;

    const arg = ctx.match.trim().toLowerCase();
    if (arg === "gc" && deps.diskGc) {
      const gcRes = await deps.diskGc.runOnce();
      await deps.sendLongReply(
        ctx,
        `🧹 Disk GC hoàn tất: quét ${gcRes.scannedFiles} file, dọn ${gcRes.deletedFiles} file quá hạn (giải phóng ${formatMb(gcRes.freedBytes)}).`,
      );
      return;
    }

    if (arg === "backup" && deps.processWatchdog) {
      if (role !== "owner") {
        await deps.sendLongReply(ctx, "⛔ Chỉ Owner bot mới có quyền chạy `/health backup` thủ công.");
        return;
      }
      const res = await deps.processWatchdog.runSqliteBackupNow();
      const errNote = res.failedFiles.length > 0 ? `\n⚠️ Lỗi (${res.failedFiles.length}): ${res.failedFiles.join("; ")}` : "";
      await deps.sendLongReply(
        ctx,
        `💾 SQLite Backup (${res.dateKey}) hoàn tất trong ${res.durationMs}ms: đã sao lưu an toàn ${res.backedUpFiles.length} DB (${formatMb(res.totalBytes)}), dọn ${res.prunedOldDirs} bản cũ quá 7 ngày.${errNote}`,
      );
      return;
    }

    const report = await buildHealthReport({
      metricsStore: deps.metricsStore,
      mlCoordinator: deps.mlCoordinator,
      diskGc: deps.diskGc,
      processWatchdog: deps.processWatchdog,
      proxyCircuit: deps.getProxyCircuitStatus?.(),
      mtprotoRunning: deps.getMtprotoRunning?.(),
      providerName: deps.providerName,
    });
    await deps.sendLongReply(ctx, report);
  });
}
