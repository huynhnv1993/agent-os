import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { horizontalFlipAlignedTensor112, l2Normalize } from "../src/ai/local-face-id.js";
import {
  isBotSelfMetaKnowledge,
  isBotSpeakerName,
  isTransientBotOperationDecision,
  trimAtWordBoundary,
} from "../src/ai/member-profiler.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { EntityGraphStore } from "../src/storage/entity-graph.js";
import { calibrateFaceConfidencePct, GlobalFaceStore } from "../src/storage/face-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";

const tempDirs: string[] = [];

async function makeTempSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-v10-"));
  tempDirs.push(dir);
  return new SandboxFs(dir);
}

function makeUnitVec(dim: number, weights: Record<number, number>): Float32Array {
  const v = new Float32Array(dim);
  for (const [idxStr, val] of Object.entries(weights)) {
    v[Number(idxStr)] = val;
  }
  return l2Normalize(v);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("v10 Face ID accuracy, calibration & anti-duplicate guard", () => {
  it("horizontalFlipAlignedTensor112 mirrors pixels cleanly and is an involution", () => {
    const plane = 112 * 112;
    const tensor = new Float32Array(3 * plane);
    // Set distinct values at (c=0, y=5, x=2) and (c=2, y=10, x=100)
    tensor[5 * 112 + 2] = 0.75;
    tensor[2 * plane + 10 * 112 + 100] = -0.5;

    const flipped = horizontalFlipAlignedTensor112(tensor);
    expect(flipped[5 * 112 + (111 - 2)]).toBe(0.75);
    expect(flipped[5 * 112 + 2]).toBe(0);
    expect(flipped[2 * plane + 10 * 112 + (111 - 100)]).toBe(-0.5);

    const restored = horizontalFlipAlignedTensor112(flipped);
    expect(restored[5 * 112 + 2]).toBe(0.75);
    expect(restored[2 * plane + 10 * 112 + 100]).toBe(-0.5);
  });

  it("calibrateFaceConfidencePct maps ArcFace cosine similarities monotonically", () => {
    expect(calibrateFaceConfidencePct(0.1)).toBeLessThanOrEqual(25);
    expect(calibrateFaceConfidencePct(0.34)).toBe(68);
    expect(calibrateFaceConfidencePct(0.46)).toBeGreaterThanOrEqual(85);
    expect(calibrateFaceConfidencePct(0.46)).toBeLessThanOrEqual(89);
    expect(calibrateFaceConfidencePct(0.58)).toBeGreaterThanOrEqual(94);
    expect(calibrateFaceConfidencePct(0.7)).toBeGreaterThanOrEqual(98);
    expect(calibrateFaceConfidencePct(0.95)).toBe(100);
  });

  it("promotes margin-dominant match (0.45 with >=0.18 margin) to high, blocks duplicate angles, and uses centroid", async () => {
    const sandbox = await makeTempSandbox();
    const store = new GlobalFaceStore(sandbox);

    const sangVec = makeUnitVec(16, { 0: 1 });
    const otherVec = makeUnitVec(16, { 1: 1 });

    const r1 = store.registerTemplate({
      userId: 101,
      username: "SangLe82",
      displayName: "Sang Le",
      embedding: sangVec,
      registeredById: 1,
      registeredByName: "Owner",
    });
    expect(r1.status).toBe("registered");

    // Duplicate angle (>= 0.95) for same user should be rejected without burning a slot
    const nearDupVec = makeUnitVec(16, { 0: 0.99, 2: 0.1 });
    const rDup = store.registerTemplate({
      userId: 101,
      username: "SangLe82",
      displayName: "Sang Le",
      embedding: nearDupVec,
      registeredById: 1,
      registeredByName: "Owner",
    });
    expect(rDup.status).toBe("duplicate_angle");
    expect(rDup.totalSamplesForUser).toBe(1);

    // Register second distinct user
    store.registerTemplate({
      userId: 202,
      username: "hungnq1108",
      displayName: "Quang Hưng",
      embedding: otherVec,
      registeredById: 1,
      registeredByName: "Owner",
    });

    // Query vector with cosine ~0.46 to SangLe82 and ~0.00 to Quang Hưng (margin = 0.46 >= 0.18)
    const distantQuery = makeUnitVec(16, { 0: 0.46, 3: Math.sqrt(1 - 0.46 * 0.46) });
    const slots = store.analyzeDetectedFaces(
      [{ bbox: { x1: 10, y1: 10, x2: 50, y2: 50 }, embedding: distantQuery }],
      { includeBorderline: true, includeCandidate: true },
    );
    expect(slots).toHaveLength(1);
    expect(slots[0]!.match?.userId).toBe(101);
    expect(slots[0]!.match?.confidence).toBe("high");

    // Ambiguous query (0.45 to user 101, 0.35 to user 202 -> margin 0.10 < 0.18) must NOT promote to high!
    const ambiguousQuery = makeUnitVec(16, { 0: 0.45, 1: 0.35, 4: Math.sqrt(1 - 0.45 * 0.45 - 0.35 * 0.35) });
    const ambSlots = store.analyzeDetectedFaces(
      [{ bbox: { x1: 10, y1: 10, x2: 50, y2: 50 }, embedding: ambiguousQuery }],
      { includeBorderline: true, includeCandidate: true },
    );
    expect(ambSlots[0]!.match?.confidence).toBe("borderline");

    store.close();
  });
});

describe("v10 Data Hygiene, Distillation Guards & Entity Sanitizer", () => {
  it("blocks bot self-limitation KBs, transient bot decisions, bot accounts, and mid-word truncation", () => {
    expect(trimAtWordBoundary("Nội dung giải trí do bot tạo ra trong nhóm", 26)).toBe("Nội dung giải trí do bot");
    expect(isBotSpeakerName("Cáp Tần (@Cap_Tan_Bot [BOT])")).toBe(true);
    expect(isBotSpeakerName("@dndvn_bot")).toBe(true);
    expect(isBotSpeakerName("@huynhnv135")).toBe(false);

    // Self-limitation KB pollution must be blocked
    expect(
      isBotSelfMetaKnowledge(
        "Giới hạn tìm kiếm ảnh cũ trong kho media",
        "Bot có thể tự tìm ảnh cũ trong kho media của nhóm không?",
        "Bot không có công cụ quét kho media hay tìm lại ảnh cũ trong nhóm.",
      ),
    ).toBe(true);
    expect(
      isBotSelfMetaKnowledge(
        "Giới hạn công cụ crop ảnh của bot",
        "Bot có thể tìm người trong ảnh và crop trực tiếp không?",
        "Bot hiện chưa có công cụ crop hay chỉnh sửa ảnh để cắt hình trực tiếp.",
      ),
    ).toBe(true);

    // Real group domain knowledge must PASS
    expect(
      isBotSelfMetaKnowledge(
        "Quản lý phạm vi và Change Request với đối tác khi làm SDK",
        "Làm sao xử lý khi đối tác chê SDK và thay đổi yêu cầu liên tục?",
        "Rà soát lại hợp đồng và spec ban đầu để tách bạch lỗi SDK và Change Request.",
      ),
    ).toBe(false);
    expect(
      isBotSelfMetaKnowledge(
        "Vượt giới hạn join farm 12 tháng của Google",
        "Cách bẻ giới hạn join family/farm 12 tháng trên tài khoản Google?",
        "Chỉnh năm sinh về độ tuổi cần giám sát rồi thêm email trưởng nhóm xác nhận.",
      ),
    ).toBe(false);

    // Transient operational bot decisions must be blocked; human commitments must PASS
    expect(
      isTransientBotOperationDecision("Bật chế độ im lặng cứng cho bot bé bự để đi cập nhật não"),
    ).toBe(true);
    expect(
      isTransientBotOperationDecision("Thêm rule vào RULES.md để bot không quan tâm Nhật"),
    ).toBe(true);
    expect(
      isTransientBotOperationDecision("@vuta19 xác nhận đứng ra chịu trách nhiệm xử lý vụ SDK Daifuku"),
    ).toBe(false);
  });

  it("deduplicates near-identical KB items & decisions and strips emoji-only entity aliases", async () => {
    const sandbox = await makeTempSandbox();
    const memoryDb = new GroupMemoryDb(sandbox);
    const entityGraph = new EntityGraphStore(memoryDb);
    const chatId = -100999888;

    // 1. Decision Jaccard dedup (catches the exact Daifuku duplicate pattern)
    const d1 = await memoryDb.addDecisions(chatId, [
      {
        kind: "commitment",
        summary: "@vuta19 xác nhận đứng ra chịu trách nhiệm tự xử lý vụ SDK Daifuku",
        ownerName: "@vuta19",
        confidence: 0.85,
      },
    ]);
    const d2 = await memoryDb.addDecisions(chatId, [
      {
        kind: "decision",
        summary: "@vuta19 tự đứng ra chịu trách nhiệm xử lý tiếp vụ SDK Daifuku",
        ownerName: "@vuta19",
        confidence: 0.85,
      },
    ]);
    expect(d1).toHaveLength(1);
    expect(d2).toHaveLength(0);

    // 2. KB Jaccard dedup
    const k1 = await memoryDb.addKnowledgeItems(chatId, [
      {
        topic: "Telegram Bot",
        questionPattern: "Tại sao các bot Telegram trong cùng nhóm không tương tác được với nhau?",
        distilledAnswer: "Bot Telegram mặc định bỏ qua tin nhắn đến từ các bot khác nên không thể tự nhận tin của nhau.",
        sourceUserId: 1,
        confidence: 0.9,
      },
    ]);
    const k2 = await memoryDb.addKnowledgeItems(chatId, [
      {
        topic: "Cơ chế Telegram Bot",
        questionPattern: "Tại sao các bot Telegram không nhận được tin nhắn của nhau trong nhóm?",
        distilledAnswer: "Bot Telegram mặc định bỏ qua tin nhắn được gửi từ các bot khác nên không thể tự nhận tin nhắn của nhau.",
        sourceUserId: 1,
        confidence: 0.9,
      },
    ]);
    expect(k1).toHaveLength(1);
    expect(k2).toHaveLength(0);

    // 3. Entity alias sanitizer blocks emoji-only tokens like "⚡️" and "💎"
    entityGraph.upsertPersonEntity(chatId, {
      userId: 621659577,
      username: "acongpham",
      displayName: "Công Phạm ⚡️ 💎",
    });
    const entities = entityGraph.listEntities(chatId);
    expect(entities).toHaveLength(1);
    expect(entities[0]!.aliases).not.toContain("⚡️");
    expect(entities[0]!.aliases).not.toContain("💎");
    expect(entities[0]!.aliases.map((a) => a.toLowerCase())).toContain("cong");

    memoryDb.closeAll();
  });
});
