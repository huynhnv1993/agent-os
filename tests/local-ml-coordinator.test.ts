import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalMlCoordinator, MlCapacityError } from "../src/ai/local-ml-coordinator.js";
import { LocalEmbeddingService } from "../src/ai/local-embedder.js";
import { LocalFaceIdService } from "../src/ai/local-face-id.js";

const fakeTransformers = vi.hoisted(() => ({ pipeline: vi.fn() }));
const fakeOrt = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@huggingface/transformers", () => ({ env: {}, pipeline: fakeTransformers.pipeline }));
vi.mock("onnxruntime-node", () => ({ InferenceSession: { create: fakeOrt.create } }));
afterEach(() => vi.restoreAllMocks());

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function register(coord: LocalMlCoordinator, id: string, weightMb = 400) {
  const state = { loaded: false, partial: false };
  const dispose = vi.fn(async () => { state.loaded = false; state.partial = false; });
  coord.register({ id, label: id, weightMb, isReady: () => state.loaded, dispose });
  return { state, dispose };
}

describe("ML admission and loading reservations", () => {
  it("releases the successful native session when the other half of a face model fails loading", async () => {
    const coord = new LocalMlCoordinator({ maxRamMb: 600 });
    const service = new LocalFaceIdService({ coordinator: coord });
    vi.spyOn(service, "getModelCacheStatus").mockResolvedValue({ ready: true, missingFiles: [] });
    const release = vi.fn(async () => undefined);
    fakeOrt.create.mockResolvedValueOnce({ release }).mockRejectedValueOnce(new Error("recognizer load failed"));
    await expect(service.extractFaces("unused-fixture.jpg")).rejects.toThrow("recognizer load failed");
    expect(release).toHaveBeenCalledOnce();
    expect(coord.getSnapshot()).toMatchObject({ loadedCount: 0, reservedCount: 0, estimatedRamMb: 0 });
  });

  it("reserves a cold 400 MB load and rejects a concurrent 400 MB load under a 600 MB cap", async () => {
    const coord = new LocalMlCoordinator({ maxRamMb: 600 });
    const a = register(coord, "a"), b = register(coord, "b");
    const entered = deferred(), finish = deferred();
    const first = coord.withLease("a", async () => {
      entered.resolve(); await finish.promise; a.state.loaded = true;
    });
    await entered.promise;
    expect(coord.getSnapshot()).toMatchObject({ loadedCount: 0, reservedCount: 1, reservedRamMb: 400 });
    const secondLoad = vi.fn(async () => { b.state.loaded = true; });
    await expect(coord.withLease("b", secondLoad)).rejects.toBeInstanceOf(MlCapacityError);
    expect(secondLoad).not.toHaveBeenCalled();
    expect(a.dispose).not.toHaveBeenCalled();
    finish.resolve(); await first;
    await coord.withLease("b", secondLoad);
    expect(a.dispose).toHaveBeenCalledOnce();
    expect(coord.getSnapshot()).toMatchObject({ loadedCount: 1, estimatedRamMb: 400, reservedCount: 0, reservedRamMb: 0 });
  });

  it("cleans partial load failures and admits later work without leaking reservations", async () => {
    const coord = new LocalMlCoordinator({ maxRamMb: 600 });
    const a = register(coord, "a"), b = register(coord, "b");
    await expect(coord.withLease("a", async () => { a.state.partial = true; throw new Error("load failed"); })).rejects.toThrow("load failed");
    expect(a.state.partial).toBe(false);
    await coord.withLease("b", async () => { b.state.loaded = true; });
    expect(coord.getSnapshot()).toMatchObject({ reservedCount: 0, estimatedRamMb: 400 });
    expect(coord.getSnapshot().engines.map(e => e.activeOps)).toEqual([0, 0]);
  });

  it("protects busy models from watchdog and idle timers and reconciles an external load on release", async () => {
    const coord = new LocalMlCoordinator({ maxRamMb: 600 });
    const a = register(coord, "a"), b = register(coord, "b");
    await coord.withLease("a", async () => {
      a.state.loaded = true;
      expect(await coord.evictAllIdle()).toEqual([]);
      expect(await coord.disposeIfIdle("a")).toBe(false);
      b.state.loaded = true; // Legacy loading outside the lease is repaired at the next boundary.
    });
    expect(coord.getSnapshot().estimatedRamMb).toBeLessThanOrEqual(600);
    expect(coord.getSnapshot().engines.every(e => e.activeOps === 0)).toBe(true);
  });

  it("serializes eviction and acquisition of the same model", async () => {
    const coord = new LocalMlCoordinator({ maxRamMb: 600 });
    const a = register(coord, "a"), b = register(coord, "b");
    a.state.loaded = true;
    const disposing = deferred(), finish = deferred();
    a.dispose.mockImplementationOnce(async () => { disposing.resolve(); await finish.promise; a.state.loaded = false; });
    const secondEntered = deferred(), secondFinish = deferred();
    const second = coord.withLease("b", async () => {
      b.state.loaded = true; secondEntered.resolve(); await secondFinish.promise;
    });
    await disposing.promise;
    const reacquire = coord.withLease("a", async () => { a.state.loaded = true; });
    const denied = expect(reacquire).rejects.toBeInstanceOf(MlCapacityError);
    finish.resolve(); await secondEntered.promise; await denied;
    secondFinish.resolve(); await second;
    expect(coord.getSnapshot().estimatedRamMb).toBe(400);
  });

  it("cancels admission after an awaited eviction without running the load", async () => {
    const coord = new LocalMlCoordinator({ maxRamMb: 600 });
    const a = register(coord, "a"), b = register(coord, "b");
    a.state.loaded = true;
    const controller = new AbortController();
    a.dispose.mockImplementationOnce(async () => { a.state.loaded = false; controller.abort(); });
    const work = vi.fn(async () => { b.state.loaded = true; });
    await expect(coord.withLease("b", work, controller.signal)).rejects.toThrow();
    expect(work).not.toHaveBeenCalled();
    expect(coord.getSnapshot()).toMatchObject({ loadedCount: 0, reservedCount: 0 });
  });

  it("does not admit a new load when eviction fails or leaves the victim resident", async () => {
    const coord = new LocalMlCoordinator({ maxRamMb: 600 });
    const a = register(coord, "a"); register(coord, "b"); a.state.loaded = true;
    a.dispose.mockResolvedValue(undefined);
    await expect(coord.acquire("b")).rejects.toBeInstanceOf(MlCapacityError);
    a.dispose.mockRejectedValue(new Error("native release failed"));
    await expect(coord.acquire("b")).rejects.toBeInstanceOf(MlCapacityError);
    expect(coord.getSnapshot().reservedCount).toBe(0);
  });

  it("reserves direct and background embedding warmup without downloading a model", async () => {
    const coord = new LocalMlCoordinator({ maxRamMb: 600 });
    const other = register(coord, "other", 500);
    const entered = deferred(), finish = deferred();
    const extractor = Object.assign(vi.fn(async () => ({ data: new Float32Array([1, 0]) })), { dispose: vi.fn(async () => undefined) });
    fakeTransformers.pipeline.mockImplementationOnce(async () => { entered.resolve(); await finish.promise; return extractor; });
    const embedder = new LocalEmbeddingService({ coordinator: coord });
    const warmup = embedder.warmup();
    await entered.promise;
    expect(coord.getSnapshot().reservedRamMb).toBe(150);
    expect(await embedder.embed("test during load")).toBeNull();
    await expect(coord.withLease("other", async () => { other.state.loaded = true; })).rejects.toBeInstanceOf(MlCapacityError);
    finish.resolve(); expect(await warmup).toBe(true);
    expect(await embedder.embed("test after load")).toEqual(new Float32Array([1, 0]));
    expect(coord.getSnapshot()).toMatchObject({ reservedCount: 0, estimatedRamMb: 150 });
    await coord.evictAllIdle();
    expect(extractor.dispose).toHaveBeenCalledOnce();
  });
});
