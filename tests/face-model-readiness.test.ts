import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LocalFaceIdService } from "../src/ai/local-face-id.js";

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
async function engine() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "face-ready-")); roots.push(root);
  return { root, service: new LocalFaceIdService({ cacheDir: root, idleDisposeMs: 0 }) };
}

it("fails immediately on missing models without starting any download in a chat operation", async () => {
  const { service } = await engine();
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network forbidden"));
  await expect(service.extractFaces("unused.jpg")).rejects.toMatchObject({ code: "FACE_MODEL_UNAVAILABLE" });
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(await service.getModelCacheStatus()).toMatchObject({ ready: false, missingFiles: expect.any(Array) });
});

it("prepares both cached assets outside inference and coalesces concurrent preparation", async () => {
  const { service } = await engine();
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(Buffer.alloc(100_001)));
  await Promise.all([service.prepareModelFiles(), service.prepareModelFiles()]);
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(await service.getModelCacheStatus()).toEqual({ ready: true, missingFiles: [] });
  await service.prepareModelFiles();
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it("rejects a truncated model and retains no partial final or temporary asset", async () => {
  const { root, service } = await engine();
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(Buffer.alloc(100)));
  await expect(service.prepareModelFiles()).rejects.toThrow("incomplete");
  expect((await service.getModelCacheStatus()).ready).toBe(false);
  expect(await fs.readdir(path.join(root, "antelopev2"))).toEqual([]);
});
