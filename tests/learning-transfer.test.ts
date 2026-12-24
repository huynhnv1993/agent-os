import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CognitiveRagEngine } from "../src/ai/cognitive-rag.js";
import { CognitiveAutoCompiler } from "../src/ai/cognitive-compiler.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { CognitiveAssetStore } from "../src/storage/cognitive-asset-store.js";
import { handleCognitiveAction } from "../src/telegram/actions/cognitive-actions.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "../src/telegram/actions/types.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) await close(); });
const chatId = -120100, userId = 12;
const query = "Phân tích quy trình đối soát tồn kho";
const mechanism = "Đối soát tồn kho bằng tồn đầu cộng nhập trừ xuất. Giữ cùng kỳ và cùng đơn vị trước khi so sánh với số kiểm đếm.";
async function fixture(target: number | "vault" = chatId) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "learning-transfer-"));
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const db = new GroupMemoryDb(sandbox);
  const store = new CognitiveAssetStore(sandbox, db);
  cleanup.push(async () => { store.closeVault(); db.closeAll(); await fs.rm(root, { recursive: true, force: true }); });
  const asset = store.upsertAsset(target, { assetType: "algorithm", domain: "general", title: "Đối soát tồn kho theo kỳ",
    problemArchetype: query, coreMechanism: mechanism, failureBoundaries: ["Không dùng khi khác kỳ hoặc đơn vị chưa quy đổi."],
    executableDsl: { mode: "formula_pipeline", steps: [{ output: "closing", expr: "opening + incoming - outgoing" }], primaryOutput: "closing" },
    lifecycle: "candidate", createdBy: "Synthetic support" }).asset!;
  expect(asset).toBeTruthy();
  const rag = new CognitiveRagEngine(store);
  const assemble = (selectRelevant?: (assets: typeof asset[]) => Promise<readonly string[]>) => rag.assembleCognitiveProgram(chatId, query,
    { userId, domain: "general", maxChars: 2200, selectRelevant });
  const revise = () => store.enrichAsset(target, asset.id, { addRules: ["Chỉ so sánh số đã được người kiểm đếm xác nhận."], note: "Source correction", source: "Fixture reviewer" });
  const reply = `[${asset.id}] ${mechanism}`;
  const audit = { log: vi.fn(async () => undefined) };
  const deps = { cognitiveStore: store, audit } as unknown as ActionHandlerDeps;
  const context = { chatId, userId, displayName: "Fixture", role: "admin", isGroupChat: true, botId: 1, api: {} } as ActionExecutionContext;
  const apply = async (id = asset.id) => {
    const state: ActionMutableState = { lines: [], observations: [], isAdmin: true };
    await handleCognitiveAction({ type: "adapt_and_apply_asset", assetId: id,
      newContext: "Đối chiếu sổ ghi nhận của đợt kiểm đếm mới", facts: { opening: 23, incoming: 11, outgoing: 7 } }, context, deps, state);
    return state;
  };
  return { store, rag, asset, assemble, revise, reply, apply, audit, target };
}

describe("lesson validity across reuse boundaries", () => {
  it.each(["extinct", "mutated"] as const)("does not execute or return a %s lesson through a direct ID", async lifecycle => {
    const f = await fixture();
    f.store.setLifecycle(chatId, f.asset.id, lifecycle);
    const result = await f.apply();
    expect(result.observations).toEqual([expect.objectContaining({ tool: "adapt_and_apply_asset", status: "failed", appliedCognitiveAssetIds: [] })]);
    expect(result.observations[0]!.output).not.toContain(mechanism);
    expect(result.observations[0]!.output).not.toContain("KẾT QUẢ CHẠY");
    expect(f.store.getAssetById(chatId, f.asset.id)?.appliedCount).toBe(0);
    expect(f.audit.log).toHaveBeenCalledWith(expect.objectContaining({ status: "denied" }));
  });

  it.each(["retired", "revised"])("drops a %s snapshot after awaiting semantic selection", async change => {
    const f = await fixture();
    const result = await f.assemble(async candidates => {
      expect(candidates.map(asset => asset.id)).toContain(f.asset.id);
      if (change === "retired") f.store.setLifecycle(chatId, f.asset.id, "extinct"); else f.revise();
      return [f.asset.id];
    });
    expect(result.appliedAssetIds).toEqual([]);
    expect(result.programBlock).toBeUndefined();
    expect(f.store.getAssetById(chatId, f.asset.id)?.retrievedCount).toBe(0);
  });

  it("requires a new selection before crediting a revised lesson in a delivered reply", async () => {
    const f = await fixture(); await f.assemble(); f.revise();
    expect(f.rag.recordAppliedReply(chatId, userId, f.reply, [], { messageId: 101 })).toEqual([]);
    expect(f.store.getAssetById(chatId, f.asset.id)?.appliedCount).toBe(0);
    const fresh = await f.assemble();
    expect(fresh.programBlock).toContain("người kiểm đếm xác nhận");
    expect(f.rag.recordAppliedReply(chatId, userId, f.reply, [], { messageId: 102 })).toEqual([f.asset.id]);
  });

  it.each(["helped", "regressed"] as const)("does not move %s feedback for the old version onto a revised lesson", async outcome => {
    const f = await fixture(); await f.assemble();
    f.rag.recordAppliedReply(chatId, userId, f.reply, [], { messageId: 101 }); f.revise();
    const result = f.rag.recordTurnFeedback(chatId, outcome, userId, { explicitPositive: true, replyToMessageId: 101, nextPrompt: "Đúng rồi, cảm ơn" });
    expect(result).toMatchObject({ verifiedIds: [], extinctIds: [], skippedReason: "asset_changed_since_use" });
    expect(f.store.getAssetById(chatId, f.asset.id)).toMatchObject({ helpedCount: 0, regressedCount: 0 });
  });

  it("expires a delayed reply instead of activating an old working-memory entry", async () => {
    const f = await fixture(); await f.assemble();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);
    expect(f.rag.recordAppliedReply(chatId, userId, f.reply, [], { messageId: 101 })).toEqual([]);
    expect(f.store.getAssetById(chatId, f.asset.id)).toMatchObject({ lifecycle: "candidate", appliedCount: 0 });
  });

  it("does not return cached utilization after its lesson has been revised", async () => {
    const f = await fixture(); await f.assemble();
    f.rag.recordAppliedReply(chatId, userId, f.reply, [], { messageId: 101 }); f.revise();
    expect(f.rag.recordAppliedReply(chatId, userId, f.reply, [], { messageId: 101 })).toEqual([]);
  });

  it("applies the same revision guard to a vault lesson", async () => {
    const f = await fixture("vault"); await f.assemble(); f.revise();
    expect(f.rag.recordAppliedReply(chatId, userId, f.reply, [], { messageId: 101 })).toEqual([]);
    f.store.setLifecycle("vault", f.asset.id, "extinct");
    expect((await f.apply()).observations[0]).toMatchObject({ status: "failed" });
  });

  it("retains valid application and anchored feedback without promoting to verified", async () => {
    const f = await fixture(); const assembled = await f.assemble();
    expect(assembled.appliedAssetIds).toEqual([f.asset.id]);
    const result = await f.apply();
    expect(result.observations[0]).toMatchObject({ status: "success", appliedCognitiveAssetIds: [f.asset.id] });
    expect(result.observations[0]!.output).toContain("27");
    f.rag.recordAppliedReply(chatId, userId, "Kết quả đối soát là 27", ["adapt_and_apply_asset"], { messageId: 101, appliedAssetIds: [f.asset.id] });
    f.rag.recordTurnFeedback(chatId, "helped", userId, { explicitPositive: true, replyToMessageId: 101, nextPrompt: "Đúng rồi, cảm ơn" });
    expect(f.store.getAssetById(chatId, f.asset.id)).toMatchObject({ lifecycle: "active", appliedCount: 1, helpedCount: 1 });
  });

  it("learns a sourced candidate that can be retrieved on a later turn, but not from a failed source", async () => {
    const f = await fixture();
    const compiler = new CognitiveAutoCompiler(f.store);
    const input = { chatId: -120200, speaker: "Fixture", question: query, answer: "UNSUPPORTED_GENERATED_TEXT ".repeat(10),
      outcome: { generation: "completed", delivery: "delivered", validation: "passed" } as const,
      sources: [{ chatId: -120200, kind: "document" as const, sourceRef: "doc_chunk:inventory_support", content: mechanism, status: "success" as const }] };
    const compiled = await compiler.compileTurn(input);
    expect(compiled.asset).toMatchObject({ lifecycle: "candidate", coreMechanism: mechanism });
    expect((await f.rag.assembleCognitiveProgram(-120200, "Đối soát tồn kho kỳ kế tiếp", { domain: compiled.asset!.domain, maxChars: 2500 })).appliedAssetIds).toContain(compiled.asset!.id);
    expect((await f.rag.assembleCognitiveProgram(-120300, "Đối soát tồn kho kỳ kế tiếp", { domain: compiled.asset!.domain, maxChars: 2500 })).appliedAssetIds).toEqual([]);
    const failed = await compiler.compileTurn({ ...input, chatId: -120400, sources: [{ ...input.sources[0]!, chatId: -120400, status: "failed" }] });
    expect(failed.status).toBe("skipped");
    expect(f.store.listAssets(-120400)).toEqual([]);
  });
});
