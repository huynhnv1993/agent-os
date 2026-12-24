import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { CognitiveAssetStore, embedCognitiveAssetAllAspects } from "../src/storage/cognitive-asset-store.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) await close(); });
const chatId = -12012;
async function fixture(target: number | "vault" = chatId) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-cognitive-write-"));
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const db = new GroupMemoryDb(sandbox);
  const store = new CognitiveAssetStore(sandbox, db);
  cleanup.push(async () => {
    store.closeVault(); db.closeAll();
    if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("cucsuc-cognitive-write-")) throw new Error("Unexpected cleanup path");
    await fs.rm(root, { recursive: true, force: true });
  });
  const asset = store.upsertAsset(target, { assetType: "wisdom", domain: "general", title: "Đối soát số liệu cùng kỳ",
    problemArchetype: "So sánh hai bảng thống kê theo cùng kỳ", coreMechanism: "Đối chiếu cùng đơn vị và kỳ quan sát trước khi tính chênh lệch.",
    lifecycle: "active", createdBy: "Synthetic fixture" }).asset!;
  expect(asset).toBeTruthy();
  return { store, asset, target };
}

describe("Cognitive writes after asynchronous work", () => {
  for (const target of [chatId, "vault"] as const) {
    it.each(["revised", "extinct", "mutated"] as const)(`discards stale embeddings in ${target} after %s`, async change => {
      const f = await fixture(target);
      const full = vi.spyOn(f.store, "saveEmbedding");
      const aspect = vi.spyOn(f.store, "saveAspectEmbedding");
      let first = true;
      const embedder = { modelId: "fixture", embed: vi.fn(async () => {
        if (first) {
          first = false;
          if (change === "revised") f.store.enrichAsset(target, f.asset.id, { addRules: ["Chỉ dùng số liệu đã đối soát."], note: "Source correction", source: "Fixture" });
          else f.store.setLifecycle(chatId, f.asset.id, change);
        }
        return new Float32Array([1, 0]);
      }) };
      expect(await embedCognitiveAssetAllAspects(f.store, embedder, target, f.asset)).toBe(false);
      expect(full).not.toHaveBeenCalled();
      expect(aspect).not.toHaveBeenCalled();
      if (change === "revised") {
        expect(f.store.listAssetsMissingEmbeddings(target, "fixture").map(asset => asset.id)).toContain(f.asset.id);
      }
    });

    it(`persists full and both aspect vectors for the current ${target} version`, async () => {
      const f = await fixture(target);
      const embedder = { modelId: "fixture", embed: vi.fn(async () => new Float32Array([1, 0])) };
      expect(await embedCognitiveAssetAllAspects(f.store, embedder, target, f.asset)).toBe(true);
      expect(f.store.listAssetsMissingEmbeddings(target, "fixture")).toEqual([]);
      expect(f.store.listAssetsMissingDualAspectEmbeddings(target, "fixture")).toEqual([]);
      expect(embedder.embed).toHaveBeenCalledTimes(3);
    });
  }

  it.each(["extinct", "mutated"] as const)("does not promote a %s group asset into the vault", async lifecycle => {
    const f = await fixture();
    f.store.setLifecycle(chatId, f.asset.id, lifecycle);
    expect(f.store.promoteToGlobalVault(chatId, f.asset.id, "Fixture owner")).toBeNull();
    expect(f.store.listAssets("vault", { limit: 10 })).toEqual([]);
    expect(f.store.getAssetById(chatId, f.asset.id)?.lifecycle).toBe(lifecycle);
  });

  it("preserves an explicit promotion of a current asset and its parent link", async () => {
    const f = await fixture();
    const promoted = f.store.promoteToGlobalVault(chatId, f.asset.id, "Fixture owner");
    expect(promoted).toMatchObject({ scope: "vault", lifecycle: "canonical", parentIds: [f.asset.id], coreMechanism: f.asset.coreMechanism });
    expect(f.store.getAssetById(chatId, f.asset.id)?.lifecycle).toBe("canonical");
  });
});
