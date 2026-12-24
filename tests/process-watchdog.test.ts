import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalMlCoordinator } from "../src/ai/local-ml-coordinator.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { ProcessWatchdog } from "../src/security/process-watchdog.js";
import { buildHealthReport } from "../src/telegram/health-command.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) {
      await fsp.rm(d, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe("ProcessWatchdog, WAL-Safe SQLite Backup & /health Telemetry (v16)", () => {
  it("writes atomic heartbeat.json and sheds idle ML models on RSS pressure", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-wd-"));
    tempDirs.push(root);

    let loaded = true;
    const disposeSpy = vi.fn(async () => {
      loaded = false;
    });
    const coordinator = new LocalMlCoordinator({ maxLoadedModels: 2, maxRamMb: 900 });
    coordinator.register({
      id: "whisper",
      label: "Whisper",
      weightMb: 450,
      isReady: () => loaded,
      dispose: disposeSpy,
    });

    const metrics = new MetricsStore();
    const alerts: string[] = [];

    const watchdog = new ProcessWatchdog({
      sandboxRoot: root,
      mlCoordinator: coordinator,
      metricsStore: metrics,
      getMtprotoRunning: () => true,
      getAcpWarm: () => true,
      getProxyCircuitState: () => "open",
      sendOwnerDm: async (_id, text) => {
        alerts.push(text);
      },
      ownerIds: [6155469621],
      maxRssMb: 1000,
      getMemoryUsage: () => ({
        rss: 1500 * 1024 * 1024, // 1500 MB > 1000 MB threshold -> triggers pressure eviction!
        heapUsed: 300 * 1024 * 1024,
      }),
    });

    const hb = await watchdog.tick(true);
    expect(hb.pid).toBe(process.pid);
    expect(hb.rssMb).toBe(1500);
    expect(hb.acpWarm).toBe(true);
    expect(hb.mtprotoOk).toBe(true);
    expect(hb.proxyCircuitState).toBe("open");
    expect(hb.pressureEvictions).toBe(1);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("whisper");

    // Verify heartbeat.json exists on disk and parses cleanly
    const hbPath = path.join(root, ".bot", "heartbeat.json");
    expect(fs.existsSync(hbPath)).toBe(true);
    const parsed = JSON.parse(await fsp.readFile(hbPath, "utf8")) as { pid: number; rssMb: number };
    expect(parsed.pid).toBe(process.pid);
    expect(parsed.rssMb).toBe(1500);

    // Verify /health report renders Watchdog, Circuit Breaker, and Stage Timings
    metrics.recordTurn({
      chatId: -100,
      provider: "agy",
      durationMs: 1200,
      reactSteps: 1,
      tools: ["search_history"],
      ok: true,
      stageTimings: { preFetchMs: 12, ragMs: 35, llmMs: 950, toolMs: 180, preFlightMs: 1 },
    });
    const healthText = await buildHealthReport({
      metricsStore: metrics,
      mlCoordinator: coordinator,
      processWatchdog: watchdog,
      proxyCircuit: { state: "open", consecutiveFailures: 2, openRemainingSec: 840 },
      mtprotoRunning: true,
      providerName: "agy",
    });
    expect(healthText).toContain("Proxy Circuit Breaker: 🔴 OPEN");
    expect(healthText).toContain("PreFetch 12ms | RAG 35ms | LLM 950ms");
    expect(healthText).toContain("Self-Recovery Watchdog:");
  });

  it("performs WAL-safe VACUUM INTO SQLite backups and prunes folders older than retentionDays", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-bkp-"));
    tempDirs.push(root);

    // Create live WAL-mode SQLite databases across nested .bot paths
    const groupDir = path.join(root, ".bot", "groups", "m100123");
    const domainDir = path.join(root, ".bot", "domains");
    await fsp.mkdir(groupDir, { recursive: true });
    await fsp.mkdir(domainDir, { recursive: true });

    const groupDb = new DatabaseSync(path.join(groupDir, "memory.sqlite"));
    groupDb.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT); INSERT INTO t VALUES (1, 'hello_wal');");

    const vaultDb = new DatabaseSync(path.join(root, ".bot", "knowledge_vault.sqlite"));
    vaultDb.exec("PRAGMA journal_mode = WAL; CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT); INSERT INTO kv VALUES ('a', 'b');");

    const regDb = new DatabaseSync(path.join(domainDir, "registry.sqlite"));
    regDb.exec("PRAGMA journal_mode = WAL; CREATE TABLE dom (id TEXT PRIMARY KEY); INSERT INTO dom VALUES ('xsmb');");

    // Seed 3 old backup directories to test retentionDays = 2
    for (const oldDate of ["2026-12-01", "2026-12-02", "2026-12-03"]) {
      await fsp.mkdir(path.join(root, ".bot", "backups", oldDate), { recursive: true });
    }

    try {
      const watchdog = new ProcessWatchdog({
        sandboxRoot: root,
        backupRetentionDays: 2,
      });

      const res = await watchdog.runSqliteBackupNow("2026-12-10");
      expect(res.failedFiles).toEqual([]);
      expect(res.backedUpFiles.sort()).toEqual([
        "domains_registry.sqlite",
        "groups_m100123_memory.sqlite",
        "knowledge_vault.sqlite",
      ]);
      expect(res.totalBytes).toBeGreaterThan(0);
      expect(res.prunedOldDirs).toBe(2); // 4 total -> keep 2 newest (2026-12-03 & 2026-12-10)

      // Verify the backed-up SQLite file is 100% readable & contains the WAL row!
      const restored = new DatabaseSync(path.join(res.backupDir, "groups_m100123_memory.sqlite"));
      const row = restored.prepare("SELECT val FROM t WHERE id = 1").get() as { val: string };
      restored.close();
      expect(row.val).toBe("hello_wal");

      // Verify pruned directories
      const remaining = (await fsp.readdir(path.join(root, ".bot", "backups"))).sort();
      expect(remaining).toEqual(["2026-12-03", "2026-12-10"]);
    } finally {
      groupDb.close();
      vaultDb.close();
      regDb.close();
    }
  });
});
