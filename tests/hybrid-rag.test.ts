import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  backfillGroupEmbeddings,
  type TextEmbedder,
} from "../src/ai/local-embedder.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import {
  cosineSimilarityNormalized,
  GroupMemoryDb,
} from "../src/storage/group-memory-db.js";
import { GroupHistorySearch } from "../src/storage/history-search.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";

const tempDirs: string[] = [];

async function makeTempEnv(): Promise<{
  dir: string;
  sandbox: SandboxFs;
  memoryDb: GroupMemoryDb;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-hybrid-rag-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir, 500_000);
  await sandbox.ensureRoot();
  const memoryDb = new GroupMemoryDb(sandbox);
  return { dir, sandbox, memoryDb };
}

/**
 * Deterministic semantic mock embedder for fast unit testing (zero network / zero model download):
 * maps distinct Vietnamese concept clusters to orthogonal L2-normalized unit vectors.
 */
function createSemanticMockEmbedder(): TextEmbedder {
  const embedText = (text: string): Float32Array => {
    const t = text.toLowerCase();
    const vec = new Float32Array(4);
    // Dim 0: bot-to-bot / telegram / AI chatting concept
    if (/(?:bot|telegram|mtproto|ai\s+nói|tám với nhau|không thấy nhau|trò chuyện)/i.test(t)) {
      vec[0] = 1;
    }
    // Dim 1: food / lunch / hotpot / restaurant concept
    if (/(?:ăn|lẩu|phở|bún|trưa|nhậu|quán)/i.test(t)) {
      vec[1] = 1;
    }
    // Dim 2: server / deploy / nginx / restart concept
    if (/(?:server|deploy|nginx|restart|systemd|prod)/i.test(t)) {
      vec[2] = 1;
    }
    // Dim 3: fallback noise dimension
    vec[3] = 0.05;

    let norm = 0;
    for (let i = 0; i < vec.length; i += 1) norm += vec[i]! * vec[i]!;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < vec.length; i += 1) vec[i] = vec[i]! / norm;
    return vec;
  };

  return {
    modelId: "mock-multilingual-4d",
    isReady: true,
    warmup: async () => true,
    embed: async (text: string) => embedText(text),
    dispose: async () => undefined,
  };
}

afterEach(async () => {
  for (const d of tempDirs.splice(0, tempDirs.length)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("Hybrid RAG v3 (Multi-Source BM25 + Local Vector Cosine RRF + Recency)", () => {
  it("retrieves multi-source hits (KB + Q&A + open Decisions) with synonym keywords and recency boost", async () => {
    const { memoryDb } = await makeTempEnv();
    const chatId = -1009101;
    const nowMs = Date.parse("2026-12-10T12:00:00.000Z");

    await memoryDb.addKnowledgeItems(chatId, [
      {
        topic: "Bot-to-Bot",
        questionPattern: "Tại sao các bot Telegram không thấy tin nhắn của nhau?",
        distilledAnswer: "Do giới hạn Bot API của Telegram, cần dùng MTProto Observer để lắng nghe bot khác.",
        keywords: ["bot nói chuyện nhau", "hai con AI tám chuyện", "mtproto observer"],
        sourceUserId: 101,
        confidence: 0.92,
      },
    ]);

    // Older Q&A vs fresher Q&A on same topic
    await memoryDb.recordInteraction({
      chatId,
      userId: 101,
      speaker: "@huynh",
      kind: "qa",
      question: "Cấu hình nginx staging timeout bao nhiêu giây?",
      answer: "Bản cũ để 30 giây.",
      createdAt: "2026-10-01T08:00:00.000Z",
    });
    await memoryDb.recordInteraction({
      chatId,
      userId: 101,
      speaker: "@huynh",
      kind: "qa",
      question: "Cấu hình nginx staging timeout bao nhiêu giây?",
      answer: "Bản mới đã nâng lên 120 giây cho streaming.",
      createdAt: "2026-12-10T08:00:00.000Z",
    });

    await memoryDb.addDecisions(chatId, [
      {
        kind: "event",
        summary: "Chốt kèo ăn lẩu dê tối thứ 6 lúc 19h ở Cầu Giấy",
        ownerName: "@huynh",
        dueHint: "19:00 T6",
        confidence: 0.95,
      },
    ]);

    // 1. Synonym tag match even without exact words from original questionPattern
    const synHits = memoryDb.searchHybrid(chatId, "làm sao cho hai con AI tám chuyện", { nowMs });
    expect(synHits.some((h) => h.targetType === "knowledge" && h.text.includes("MTProto"))).toBe(true);

    // 2. Recency decay ranks today's Q&A above 2-month-old Q&A
    const recencyHits = memoryDb.searchHybrid(chatId, "nginx staging timeout", { nowMs });
    expect(recencyHits.length).toBeGreaterThanOrEqual(2);
    expect(recencyHits[0]?.text).toContain("120 giây");

    // 3. Open decision appears automatically in Auto-RAG
    const decHits = memoryDb.searchHybrid(chatId, "tối thứ 6 ăn lẩu dê ở đâu", { nowMs });
    expect(decHits.some((h) => h.targetType === "decision" && h.text.includes("Cầu Giấy"))).toBe(true);

    memoryDb.closeAll();
  });

  it("retrieves zero-keyword-overlap Vietnamese synonyms via Local Vector Cosine + RRF with strict group isolation", async () => {
    const { sandbox, memoryDb } = await makeTempEnv();
    const embedder = createSemanticMockEmbedder();
    const groupA = -1009201;
    const groupB = -1009202;

    await memoryDb.addKnowledgeItems(groupA, [
      {
        topic: "Telegram",
        questionPattern: "Tại sao bot không nhận được tin từ bot khác?",
        distilledAnswer: "Phải bật MTProto Observer chế độ đọc.",
        sourceUserId: 10,
        confidence: 0.9,
      },
    ]);
    await memoryDb.recordInteraction({
      chatId: groupA,
      userId: 10,
      speaker: "@huynh",
      kind: "qa",
      question: "Trưa nay cả nhóm ăn phở bò ở đâu ngon?",
      answer: "Quán Phở Thìn ngay góc đường.",
    });

    const bf = await backfillGroupEmbeddings(memoryDb, embedder);
    expect(bf.itemsEmbedded).toBe(2);

    // Zero overlapping lexical tokens with "Tại sao bot không nhận được tin từ bot khác?",
    // yet vector cosine pulls it straight to #1!
    const qVec = await embedder.embed("làm thế nào để 2 con AI tám với nhau");
    expect(qVec).not.toBeNull();
    expect(cosineSimilarityNormalized(qVec!, qVec!)).toBeCloseTo(1, 3);

    const hitsA = memoryDb.searchHybrid(groupA, "làm thế nào để 2 con AI tám với nhau", {
      queryVector: qVec,
      model: embedder.modelId,
      limit: 3,
    });
    expect(hitsA[0]?.targetType).toBe("knowledge");
    expect(hitsA[0]?.text).toContain("MTProto");
    expect(hitsA[0]?.vectorRank).toBe(1);

    // Group B MUST remain completely isolated
    const hitsB = memoryDb.searchHybrid(groupB, "làm thế nào để 2 con AI tám với nhau", {
      queryVector: qVec,
      model: embedder.modelId,
      limit: 3,
    });
    expect(hitsB).toHaveLength(0);

    // GroupHistorySearch also surfaces semantic vector hits
    const historySearch = new GroupHistorySearch(sandbox, memoryDb, embedder);
    const histHits = await historySearch.search(groupA, "hai con AI tám với nhau", 5);
    expect(histHits.some((h) => h.text.includes("MTProto"))).toBe(true);

    // Graceful fallback when queryVector is null (BM25 still works with zero errors)
    const fallbackHits = memoryDb.searchHybrid(groupA, "phở bò góc đường", {
      queryVector: null,
      model: embedder.modelId,
    });
    expect(fallbackHits.some((h) => h.text.includes("Phở Thìn"))).toBe(true);

    memoryDb.closeAll();
  });

  it("drops minHumanMessagesBetween to 1 when social mode has unlimited limit override", async () => {
    const engine = new EngagementEngine(
      {
        generate: async () => ({
          text: '{"score":9,"action":"CHIME_IN","reply":"Nghe hợp lý đấy sếp!"}',
        }),
      },
      { jitterMinMs: 0, jitterMaxMs: 0, minTier2CooldownMs: 0 },
    );

    const chatId = -1009301;
    // Only 1 human message recorded (below default social minHumanMessagesBetween=3)
    engine.recordHumanMessage(chatId);

    const blockedDefault = await engine.evaluateTier2({
      chatId,
      mode: "social",
      botWakeName: "Cục Súc",
      speakerName: "@huynh",
      text: "Nay trời mát mẻ quá anh em ơi đi cafe không?",
      recentTurns: [],
    });
    expect(blockedDefault.action).toBe("SILENT");
    expect(blockedDefault.reason).toBe("min_human_msgs_not_met");

    const allowedUnlimited = await engine.evaluateTier2({
      chatId,
      mode: "social",
      limitPer30MinOverride: "unlimited",
      botWakeName: "Cục Súc",
      speakerName: "@huynh",
      text: "Nay trời mát mẻ quá anh em ơi đi cafe không?",
      recentTurns: [],
    });
    expect(allowedUnlimited.action).toBe("CHIME_IN");
    expect(engine.getBudgetStatus(chatId, "social", "unlimited").minHumanMsgs).toBe(1);
  });
});
