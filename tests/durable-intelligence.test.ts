import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { CognitiveAssetStore } from "../src/storage/cognitive-asset-store.js";
import { initProvenance, readProvenance, writeProvenance } from "../src/storage/cognitive-provenance.js";
import { DeliveryReceiptStore } from "../src/storage/delivery-receipts.js";
import { GroupSyncService } from "../src/storage/group-sync-service.js";
import { readTranscriptEvidence, transcriptSourceRef } from "../src/storage/history-evidence.js";
import { GroupMemoryObserver } from "../src/storage/group-observer.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { Api } from "telegram";
import { mtprotoReplyMetadata } from "../src/telegram/mtproto-observer.js";

let root: string, sandbox: SandboxFs, db: GroupMemoryDb, assets: CognitiveAssetStore;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "durable-intelligence-"));
  sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  db = new GroupMemoryDb(sandbox); assets = new CognitiveAssetStore(sandbox, db);
});
afterEach(async () => { assets.closeVault(); db.closeAll(); vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });
const input = { assetType: "playbook" as const, title: "Đối soát tồn kho", problemArchetype: "Kiểm tra lượng tồn",
  coreMechanism: "Tồn cuối bằng tồn đầu cộng nhập trừ xuất với cùng kỳ và đơn vị.", createdBy: "Owner", lifecycle: "active" as const };

it("invalidates promoted and derived assets across reopen when a source version changes", () => {
  const source = assets.upsertAsset(-10, input).asset!;
  const vault = assets.promoteToGlobalVault(-10, source.id, "owner")!;
  const derived = assets.upsertAsset(-20, { ...input, title: "Kiểm kê chu kỳ", parentIds: [vault.id] }).asset!;
  expect(assets.findAssetAcrossScopes(-20, vault.id)?.id).toBe(vault.id);
  expect(assets.isAssetEligible(-20, derived.id)).toBe(true);
  assets.enrichAsset(-10, source.id, { addRules: ["Kiểm đếm độc lập trước khi chốt báo cáo."], source: "correction", note: "Revised" });
  assets.closeVault(); db.closeAll(); db = new GroupMemoryDb(sandbox); assets = new CognitiveAssetStore(sandbox, db);
  expect([assets.findAssetAcrossScopes(-20, vault.id), assets.findAssetAcrossScopes(-20, derived.id)]).toEqual([null, null]);
  expect(assets.searchHybrid(-20, "tồn kho")).toEqual([]);
  expect(assets.promoteToGlobalVault(-20, derived.id, "owner")).toBeNull();
});

it("keeps all source dependencies when promotion merges two similar assets", () => {
  const first = assets.upsertAsset(-10, input).asset!, second = assets.upsertAsset(-11, input).asset!;
  const vault = assets.promoteToGlobalVault(-10, first.id, "owner")!;
  expect(assets.promoteToGlobalVault(-11, second.id, "owner")?.id).toBe(vault.id);
  expect(assets.isAssetEligible("vault", vault.id)).toBe(true);
  assets.setLifecycle(-11, second.id, "extinct");
  expect(assets.findAssetAcrossScopes(-20, vault.id)).toBeNull();
});

it("blocks legacy vault origin, missing parent and cycles without erasing records", () => {
  const legacy = assets.upsertAsset("vault", input).asset!;
  expect(assets.findAssetAcrossScopes(-10, legacy.id)).toBeNull();
  const source = assets.upsertAsset(-10, input).asset!;
  expect(assets.promoteToGlobalVault(-10, source.id, "owner")).toBeNull();
  const missing = assets.upsertAsset(-30, { ...input, parentIds: ["cog_missing"] }).asset!;
  expect(assets.isAssetEligible(-30, missing.id)).toBe(false);
  writeProvenance(db.getGroupDatabase(-10), source, [{ target: -10, id: source.id, version: source.version }]);
  expect(assets.isAssetEligible(-10, source.id)).toBe(false);
  expect(assets.getAssetById("vault", legacy.id)).not.toBeNull();
});

it("migrates additively, rolls back interrupted DDL, and is idempotent", () => {
  const local = new DatabaseSync(":memory:");
  try {
    local.exec("CREATE TABLE legacy(value TEXT); INSERT INTO legacy VALUES ('retained')");
    const original = local.exec.bind(local);
    const spy = vi.spyOn(local, "exec").mockImplementation(sql => {
      if (sql.includes("CREATE TABLE IF NOT EXISTS cognitive_provenance_migrations")) {
        original("CREATE TABLE cognitive_provenance_migrations(version INTEGER PRIMARY KEY)");
        throw new Error("interrupted");
      }
      original(sql);
    });
    expect(() => initProvenance(local)).toThrow("interrupted"); spy.mockRestore();
    expect(local.prepare("SELECT name FROM sqlite_master WHERE name='cognitive_provenance_migrations'").get()).toBeUndefined();
    initProvenance(local); initProvenance(local);
    expect(local.prepare("SELECT * FROM legacy").all()).toEqual([{ value: "retained" }]);
    expect(readProvenance(local, { id: "legacy", version: 1 })).toEqual([]);
  } finally { local.close(); }
});

it("reserves once across connections, blocks pending/unknown reworded sends, separates scope/revision", async () => {
  const request = { chatId: -10, topicId: 7, userId: 11, messageId: 20 };
  const receipts = new DeliveryReceiptStore(sandbox);
  const reservations = await Promise.all([receipts.reserve(request, "send_text", "hello", {}),
    new DeliveryReceiptStore(sandbox).reserve(request, "send_text", "hello", {})]);
  expect(reservations.filter(Boolean)).toHaveLength(1);
  const reservation = reservations.find(Boolean)!;
  expect(await receipts.reserve(request, "send_text", "reworded", {})).toBeNull();
  await receipts.finish(reservation, "unknown", []);
  expect(await new DeliveryReceiptStore(sandbox).reserve(request, "send_text", "changed", {})).toBeNull();
  const revised = await receipts.reserve({ ...request, requestVersion: "explicit-edit-2" }, "send_text", "hello", {});
  expect(revised).not.toBeNull(); await receipts.finish(revised!, "delivered", [22]);
  expect(await receipts.reserve({ ...request, requestVersion: "explicit-edit-2" }, "send_text", "hello", {})).toBeNull();
  expect(await receipts.reserve({ ...request, topicId: 8 }, "send_text", "hello", {})).not.toBeNull();
});

it("preserves metadata and follows a bounded same-topic reply across dates with legacy ID support", async () => {
  const observer = new GroupMemoryObserver(sandbox, new KnowledgeStore(sandbox), { generate: vi.fn() },
    { enabled: true, minMessages: 100, intervalMs: 1000, compactMaxChars: 2000 });
  const raw = JSON.stringify({ timestamp: "2026-12-14T10:00:00Z", chatId: -10, userId: 1, speaker: "A", content: "Parent", tgMsgId: 10, topicId: 7 });
  await sandbox.writeTextFile(".bot/groups/m10/transcript-2026-12-14.jsonl", raw + "\n");
  await observer.observe({ timestamp: "2026-12-15T10:00:00Z", chatId: -10, userId: 1, speaker: "A", content: "Reply", kind: "photo",
    messageId: 11, topicId: 7, replyToMessageId: 10, origin: "bot-api", artifactRefs: ["telegram-media:-10:11"] });
  const line = (await sandbox.readTextFile(".bot/groups/m10/transcript-2026-12-15.jsonl")).trim();
  const result = await readTranscriptEvidence(sandbox, db, -10, "", 10, { sourceRef: transcriptSourceRef(-10, "2026-12-15", 1, line), contextRadius: 0 });
  expect(result.hits.map(hit => ({ text: hit.text, id: hit.messageId }))).toEqual([{ text: "Reply", id: 11 }, { text: "Parent", id: 10 }]);
  expect(result.coverage).toMatchObject({ complete: false, replyChain: "partial", artifacts: "references_only" });
  expect(mtprotoReplyMetadata({ replyTo: new Api.MessageReplyHeader({ forumTopic: true, replyToMsgId: 10, replyToTopId: 7 }) } as Api.Message))
    .toEqual({ replyToMessageId: 10, topicId: 7 });
  expect(mtprotoReplyMetadata({ replyTo: new Api.MessageReplyHeader({ replyToMsgId: 10 }) } as Api.Message)).toEqual({ replyToMessageId: 10 });
});

it("keeps pending consent across reopen and requires its exact reservation to authorize publication", async () => {
  const request = { chatId: -10, userId: 11, messageId: 23 };
  const store = new DeliveryReceiptStore(sandbox);
  const reservation = await store.reserve(request, "publish_media", "artifact", { sourceArtifactId: "fixture" }, "pending_consent");
  const reopened = new DeliveryReceiptStore(sandbox);
  expect(await reopened.reserve(request, "publish_media", "artifact", {})).toBeNull();
  await reopened.approveConsent(reservation!);
  await reopened.finish(reservation!, "delivered", [99], { sourceArtifactId: "fixture", outputSource: "fixture-crop" });
  await expect(reopened.approveConsent(reservation!)).rejects.toThrow("no longer pending");
});

it("repairs absent media files and does not advance the filter cursor over a failed download", async () => {
  const download = vi.fn().mockResolvedValue(Buffer.from("fixture"));
  const page = { items: [{ messageId: 20, senderUserId: 1, senderName: "A", mediaKind: "document", fileName: "data.txt",
    caption: "", createdAt: "2026-12-14T10:00:00Z", download }], pagesFetched: 1, rawScanned: 1, hasMore: false, nextOffsetId: 20 };
  const client = { isRunning: true, fetchGroupMediaPaginated: vi.fn().mockResolvedValue(page) };
  const service = new GroupSyncService({ sandbox, memoryDb: db, getMtproto: () => client as any });
  const first = await service.downloadGroupMediaBatch(-10, { mediaFilter: "doc" });
  expect(first.coverage?.status).toBe("exhausted");
  await fs.unlink(path.join(root, first.savedPaths[0]!));
  expect((await service.downloadGroupMediaBatch(-10, { mediaFilter: "doc" })).repairedMissing).toBe(1);
  page.items[0]!.messageId = 19; download.mockRejectedValue(new Error("network"));
  const failed = await service.downloadGroupMediaBatch(-10, { mediaFilter: "doc", resume: true });
  expect(failed).toMatchObject({ failed: 1, hasMore: true, nextOffsetId: 20, coverage: { status: "partial", reason: "download_incomplete" } });
});
