import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { CognitiveRagEngine } from "../src/ai/cognitive-rag.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { CognitiveAssetStore } from "../src/storage/cognitive-asset-store.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cognitive-use-"));
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const db = new GroupMemoryDb(sandbox), store = new CognitiveAssetStore(sandbox, db);
  const rag = new CognitiveRagEngine(store), chatId = -101, userId = 7;
  cleanups.push(async () => { store.closeVault(); db.closeAll(); await fs.rm(root, { recursive: true, force: true }); });
  const asset = store.upsertAsset(chatId, {
    assetType: "playbook", domain: "engineering", title: "Migration PostgreSQL",
    problemArchetype: "Migration PostgreSQL bảng lớn",
    coreMechanism: "CREATE INDEX CONCURRENTLY giảm thời gian chặn ghi PostgreSQL khi migration.",
    failureBoundaries: ["Không chạy CONCURRENTLY bên trong transaction."], lifecycle: "candidate",
  }).asset!;
  const assemble = () => rag.assembleCognitiveProgram(chatId, "Migration PostgreSQL bảng lớn", { userId, maxChars: 2000 });
  const reply = `[${asset.id}] ${asset.coreMechanism}`;
  return { store, rag, chatId, userId, asset, assemble, reply };
}

it("retrieval and prompt inclusion do not activate or credit a candidate", async () => {
  const f = await fixture();
  const assembled = await f.assemble();
  expect(assembled.appliedAssetIds).toContain(f.asset.id);
  expect(f.store.getAssetById(f.chatId, f.asset.id)).toMatchObject({ lifecycle: "candidate", appliedCount: 0, helpedCount: 0 });
  f.rag.recordTurnFeedback(f.chatId, "helped", f.userId, { explicitPositive: true, nextPrompt: "Migration PostgreSQL đã đúng" });
  expect(f.store.getAssetById(f.chatId, f.asset.id)?.helpedCount).toBe(0);
});

it.each(["missing_receipt", "uncited_overlap", "unrelated_tool_asset"])("does not credit %s as actual use", async mode => {
  const f = await fixture(); await f.assemble();
  const ids = f.rag.recordAppliedReply(f.chatId, f.userId,
    mode === "missing_receipt" ? f.reply : f.asset.coreMechanism,
    ["adapt_and_apply_asset"], mode === "missing_receipt" ? undefined : { messageId: 12, appliedAssetIds: ["another_asset"] });
  expect(ids).toEqual([]);
  expect(f.store.getAssetById(f.chatId, f.asset.id)?.appliedCount).toBe(0);
});

it("credits only a delivered cited asset once and requires semantic, anchored positive feedback", async () => {
  const f = await fixture();
  for (let i = 0; i < 2; i++) {
    await f.assemble();
    expect(f.rag.recordAppliedReply(f.chatId, f.userId, f.reply, [], { messageId: 12 + i })).toEqual([f.asset.id]);
    f.rag.recordAppliedReply(f.chatId, f.userId, f.reply, [], { messageId: 12 + i });
    f.rag.recordTurnFeedback(f.chatId, "helped", f.userId, { explicitPositive: true, replyToMessageId: 12 + i, nextPrompt: "Đúng rồi, cảm ơn" });
    f.rag.recordTurnFeedback(f.chatId, "helped", f.userId, { explicitPositive: true, replyToMessageId: 12 + i, nextPrompt: "Đúng rồi" });
  }
  expect(f.store.getAssetById(f.chatId, f.asset.id)).toMatchObject({ appliedCount: 2, helpedCount: 2, lifecycle: "active" });
});

it.each(["sarcastic", "unrelated_praise", "wrong_reply"])("withholds positive learning for %s", async mode => {
  const f = await fixture(); await f.assemble();
  f.rag.recordAppliedReply(f.chatId, f.userId, f.reply, [], { messageId: 12 });
  const result = f.rag.recordTurnFeedback(f.chatId, "helped", mode === "wrong_reply" ? 9 : f.userId, {
    explicitPositive: mode !== "sarcastic", nextPrompt: mode === "sarcastic" ? "Migration PostgreSQL hay quá, lại chết rồi" : "Bữa trưa ngon quá",
    replyToMessageId: mode === "wrong_reply" ? 999 : undefined, allowCrossUserFallback: mode === "wrong_reply",
  });
  expect(result.verifiedIds).toEqual([]);
  expect(f.store.getAssetById(f.chatId, f.asset.id)?.helpedCount).toBe(0);
});

it("records exact successful tool use without crediting every retrieved asset", async () => {
  const f = await fixture(); await f.assemble();
  f.store.recordOutcome(f.chatId, [f.asset.id], "applied"); // Handler-side confirmed execution.
  expect(f.rag.recordAppliedReply(f.chatId, f.userId, "Kết quả đã tính xong", ["adapt_and_apply_asset"], {
    messageId: 15, appliedAssetIds: [f.asset.id],
  })).toEqual([f.asset.id]);
  expect(f.store.getAssetById(f.chatId, f.asset.id)?.appliedCount).toBe(1);
});
