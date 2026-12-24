import { afterEach, expect, it, vi } from "vitest";
import { TurnTiming, timingPercentiles } from "../src/security/turn-timing.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { LocalMlCoordinator } from "../src/ai/local-ml-coordinator.js";
import type { SandboxFs } from "../src/security/sandbox-fs.js";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("accounts for queue wait and a failing phase with one stable final snapshot", async () => {
  let now = 100;
  const timing = new TurnTiming(() => now);
  now = 110; timing.setPhase("queue");
  now = 160; timing.setPhase("prepare");
  await expect(timing.measure("prefetch", async () => { now = 185; throw new Error("disk failed"); })).rejects.toThrow("disk failed");
  now = 190;
  const expected = { totalMs: 90, phaseMs: { admission: 10, queue: 50, prepare: 5, prefetch: 25 } };
  expect(timing.finish()).toEqual(expected);
  now = 500; timing.setPhase("finalize");
  const snapshot = timing.finish(); snapshot.phaseMs.queue = 999;
  expect(timing.finish()).toEqual(expected);
});

it("attributes a nested assessment exclusively and counts failed synchronous validation", async () => {
  let now = 0;
  const timing = new TurnTiming(() => now);
  timing.setPhase("prepare");
  await timing.measure("retrieval", async () => {
    now = 20;
    await timing.measure("assessment", async () => { now = 50; });
    now = 60;
  });
  expect(() => timing.measureSync("validation", () => { now = 75; throw new Error("invalid"); })).toThrow("invalid");
  const result = timing.finish();
  expect(result).toEqual({ totalMs: 75, phaseMs: { admission: 0, prepare: 0, retrieval: 30, assessment: 30, validation: 15 } });
  expect(Object.values(result.phaseMs).reduce((sum, value) => sum + value, 0)).toBe(result.totalMs);
});

it("uses no fabricated zero for absent stage samples and includes failed turns in percentiles", () => {
  const metrics = new MetricsStore();
  metrics.recordTurnTiming({ chatId: 1, ok: true, totalMs: 100, phaseMs: { queue: 10, generation: 80 } });
  metrics.recordTurnTiming({ chatId: 1, ok: false, totalMs: 900, phaseMs: { queue: 100, prefetch: 800 } });
  metrics.recordTurnTiming({ chatId: 2, ok: true, totalMs: 5000, phaseMs: { queue: 2000 } });
  expect(metrics.getTurnTimingStats(1)).toEqual({ window: "process_local_last_100", failures: 1,
    total: { samples: 2, p50Ms: 100, p95Ms: 900 }, phases: {
      queue: { samples: 2, p50Ms: 10, p95Ms: 100 }, generation: { samples: 1, p50Ms: 80, p95Ms: 80 },
      prefetch: { samples: 1, p50Ms: 800, p95Ms: 800 },
    } });
  expect(metrics.getTurnTimingStats(3).total).toEqual({ samples: 0, p50Ms: null, p95Ms: null });
  expect(timingPercentiles([NaN, Infinity, -1])).toEqual({ samples: 0, p50Ms: null, p95Ms: null });
});

it("bounds the live window without mutating or persisting the supplied timing objects", async () => {
  vi.useFakeTimers();
  const writeTextFile = vi.fn().mockResolvedValue(".bot/metrics.json");
  const metrics = new MetricsStore({ writeTextFile } as unknown as SandboxFs);
  const sample = { chatId: 1, ok: true, totalMs: 5000, phaseMs: { queue: 4000 } };
  metrics.recordTurnTiming(sample); sample.phaseMs.queue = 9;
  expect(metrics.getTurnTimingStats().phases.queue!.p95Ms).toBe(4000);
  for (let i = 0; i < 100; i++) metrics.recordTurnTiming({ chatId: 1, ok: true, totalMs: 100, phaseMs: { queue: 10 } });
  expect(metrics.getTurnTimingStats().total).toEqual({ samples: 100, p50Ms: 100, p95Ms: 100 });
  metrics.recordTurn({ chatId: 1, provider: "fixture", durationMs: 80, ok: true, reactSteps: 1, tools: [] });
  await vi.advanceTimersByTimeAsync(5000);
  const persisted = JSON.parse(writeTextFile.mock.calls[0]![1]);
  expect(Object.keys(persisted).sort()).toEqual(["global", "recentTraces", "updatedAt", "uptimeSec"]);
  expect(persisted.recentTraces[0]).not.toHaveProperty("phaseMs");
  expect(persisted).not.toHaveProperty("turnTimings");
  expect(new MetricsStore().getTurnTimingStats().total.samples).toBe(0);
});

it("measures serialized ML admission wait without granting a cancelled lease", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let finishDispose!: () => void;
  let disposeStarted!: () => void;
  const entered = new Promise<void>(resolve => { disposeStarted = resolve; });
  const gate = new Promise<void>(resolve => { finishDispose = resolve; });
  let ready = true;
  const coordinator = new LocalMlCoordinator({ maxLoadedModels: 1, maxRamMb: 600 });
  coordinator.register({ id: "old", label: "old", weightMb: 400, isReady: () => ready,
    dispose: async () => { disposeStarted(); await gate; ready = false; } });
  for (const id of ["one", "two"]) coordinator.register({ id, label: id, weightMb: 400, isReady: () => false, dispose: async () => {} });
  const first = coordinator.acquire("one");
  await entered;
  const controller = new AbortController();
  const second = coordinator.acquire("two", controller.signal);
  const rejected = expect(second).rejects.toThrow();
  expect(coordinator.getAdmissionTimingStats().pending).toBe(1);
  now = 120; controller.abort(); finishDispose();
  await first; await rejected;
  expect(coordinator.getAdmissionTimingStats()).toEqual({ pending: 0, samples: 2, p50Ms: 0, p95Ms: 120, window: "process_local_last_100" });
  expect(coordinator.getSnapshot().engines.find(engine => engine.id === "two")!.activeOps).toBe(0);
  await coordinator.release("one");
});
