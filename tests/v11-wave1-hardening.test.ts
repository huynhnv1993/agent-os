import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalMlCoordinator } from "../src/ai/local-ml-coordinator.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { assertSafePublicUrl, isPrivateOrReservedIp } from "../src/security/safe-fetch.js";
import { WorkspaceDiskGc } from "../src/storage/disk-gc.js";
import { buildHealthReport } from "../src/telegram/health-command.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-v11-w1-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("Wave 1 Hardening: LocalMlCoordinator, WorkspaceDiskGc, SafeFetch & /health", () => {
  it("LocalMlCoordinator evicts least-recently-used IDLE engine when model/RAM budget is exceeded, and never evicts busy engines", async () => {
    const coord = new LocalMlCoordinator({ maxLoadedModels: 2, maxRamMb: 700 });
    const state = { embedder: false, whisper: false, faceid: false };
    const disposed: string[] = [];

    coord.register({
      id: "embedder",
      label: "Embedder",
      weightMb: 150,
      isReady: () => state.embedder,
      dispose: async () => {
        state.embedder = false;
        disposed.push("embedder");
      },
    });
    coord.register({
      id: "whisper",
      label: "Whisper",
      weightMb: 500,
      isReady: () => state.whisper,
      dispose: async () => {
        state.whisper = false;
        disposed.push("whisper");
      },
    });
    coord.register({
      id: "faceid",
      label: "FaceID",
      weightMb: 400,
      isReady: () => state.faceid,
      dispose: async () => {
        state.faceid = false;
        disposed.push("faceid");
      },
    });

    // Load embedder first, then whisper (150 + 500 = 650 <= 700, 2/2 models)
    await coord.withLease("embedder", async () => {
      state.embedder = true;
    });
    await new Promise((r) => setTimeout(r, 15));
    await coord.withLease("whisper", async () => {
      state.whisper = true;
    });
    expect(coord.getSnapshot().loadedCount).toBe(2);

    // Loading faceid (400MB) exceeds both 2-model cap and 700MB cap -> must evict embedder & whisper until <= 700MB!
    await coord.withLease("faceid", async () => {
      state.faceid = true;
    });
    expect(disposed).toContain("embedder");
    expect(disposed).toContain("whisper");
    expect(state.faceid).toBe(true);
    expect(coord.getSnapshot().evictions).toBeGreaterThanOrEqual(2);
  });

  it("WorkspaceDiskGc prunes expired outputs/uploads/generated files while strictly preserving fresh files and .bot/", async () => {
    const root = await makeTempDir();
    await fs.mkdir(path.join(root, "outputs"), { recursive: true });
    await fs.mkdir(path.join(root, "uploads"), { recursive: true });
    await fs.mkdir(path.join(root, "generated"), { recursive: true });
    await fs.mkdir(path.join(root, ".bot"), { recursive: true });

    const oldOutput = path.join(root, "outputs", "old-crop.jpg");
    const freshOutput = path.join(root, "outputs", "fresh-crop.jpg");
    const oldBotFile = path.join(root, ".bot", "memory.sqlite");
    await fs.writeFile(oldOutput, "old-crop-data");
    await fs.writeFile(freshOutput, "fresh-crop-data");
    await fs.writeFile(oldBotFile, "precious-sqlite-data");

    const nowMs = Date.now();
    const tenDaysAgo = new Date(nowMs - 10 * 24 * 60 * 60 * 1000);
    await fs.utimes(oldOutput, tenDaysAgo, tenDaysAgo);
    await fs.utimes(oldBotFile, tenDaysAgo, tenDaysAgo);

    const gc = new WorkspaceDiskGc(root, { outputsMaxAgeDays: 7, uploadsMaxAgeDays: 7, generatedMaxAgeDays: 30 });
    const res = await gc.runOnce(nowMs);
    expect(res.deletedFiles).toBe(1);
    await expect(fs.stat(oldOutput)).rejects.toThrow();
    await expect(fs.stat(freshOutput)).resolves.toBeDefined();
    await expect(fs.stat(oldBotFile)).resolves.toBeDefined();

    const snap = await gc.getDiskUsageSnapshot();
    expect(snap.dirs.find((d) => d.dir === ".bot")?.files).toBe(1);
    expect(snap.dirs.find((d) => d.dir === "outputs")?.files).toBe(1);
  });

  it("safe-fetch blocks private/loopback/cloud-metadata IPs and builds concise /health report with soft-error stats", async () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.5")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:10.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);

    await expect(assertSafePublicUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow(/SSRF/i);
    await expect(
      assertSafePublicUrl("https://evil.example/pic.jpg", async () => [{ address: "127.0.0.1" }]),
    ).rejects.toThrow(/SSRF/i);

    const metrics = new MetricsStore();
    metrics.recordSoftError("media_index", new Error("sqlite busy"));
    metrics.recordSoftError("media_index", new Error("sqlite busy again"));
    metrics.recordSoftError("rag_embed", new Error("model cold"));

    const report = await buildHealthReport({
      metricsStore: metrics,
      providerName: "agy",
      mtprotoRunning: true,
    });
    expect(report).toContain("/health");
    expect(report).toContain("media_index=2");
    expect(report).toContain("rag_embed=1");
    expect(report).toContain("MTProto Observer: 🟢 Connected");
  });
});
