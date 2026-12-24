import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildAgentPrompt } from "../src/ai/prompt-builder.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import type { HybridRagHit } from "../src/storage/memory-types.js";

const environments: Array<{ dir: string; db: GroupMemoryDb }> = [];
async function makeDb(): Promise<GroupMemoryDb> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-evidence-"));
  const sandbox = new SandboxFs(dir, 500_000);
  await sandbox.ensureRoot();
  const db = new GroupMemoryDb(sandbox);
  environments.push({ dir, db });
  return db;
}
afterEach(async () => {
  for (const { dir, db } of environments.splice(0)) {
    db.closeAll();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const model = "synthetic-evidence-2d";
const vector = new Float32Array([1, 0]);
const query = "unmatchedsemanticquery";
const promptBase = {
  botWakeName: "Test", rulesMarkdown: "", memoryMarkdown: "", callerName: "Tester",
  callerIsAdmin: false, allowActions: false, userPrompt: "So sánh các phương án theo nguồn.",
};

describe("RAG evidence contract", () => {
  it("finds the eligible ninth decision after eight closed vector matches", async () => {
    const db = await makeDb();
    const chatId = -1001;
    const decisions = Array.from({ length: 9 }, (_, i) => ({ id: `decision-${i}` }));
    const insert = db.getGroupDatabase(chatId).prepare(`INSERT INTO group_decisions
      (id, kind, summary, normalized_summary, owner_name, status, confidence, created_by, created_at, updated_at)
      VALUES (?, 'decision', ?, ?, 'Reviewer', 'open', 0.95, 'fixture', ?, ?)`);
    for (const decision of decisions) insert.run(decision.id, decision.id, decision.id, "2026-12-15", "2026-12-15");
    for (const [i, decision] of decisions.entries()) {
      await db.upsertEmbedding(chatId, { targetType: "decision", targetId: decision.id, model,
        vector: i < 8 ? vector : new Float32Array([0.9, Math.sqrt(0.19)]) });
      if (i < 8) await db.updateDecisionStatus(chatId, decision.id, "done");
    }
    const hits = db.searchHybrid(chatId, query, { queryVector: vector, model });
    expect(hits.map(hit => ({ id: hit.id, rank: hit.vectorRank }))).toEqual([
      { id: decisions[8]!.id, rank: 1 },
    ]);
    expect(db.searchHybrid(-1002, query, { queryVector: vector, model })).toEqual([]);
  });

  it("filters stale, weak and opted-out sources before vector quota and tolerates missing vectors", async () => {
    const db = await makeDb();
    const chatId = -1003;
    // Seed exact records, bypassing ingestion near-duplicate merging so quota behavior is isolated.
    const items = Array.from({ length: 10 }, (_, i) => ({ id: `knowledge-${i}` }));
    const sql = db.getGroupDatabase(chatId);
    const insert = sql.prepare(`INSERT INTO knowledge_items
      (id, topic, question_pattern, distilled_answer, source_user_id, confidence, valid_from, status, search_text, created_at)
      VALUES (?, 'Staging', 'Cổng staging', 'Cổng staging dùng thử nghiệm.', 20, 0.95, ?, 'active', 'cong staging', ?)`);
    for (const item of items) {
      insert.run(item.id, "2026-12-15", "2026-12-15");
      sql.prepare("INSERT INTO knowledge_fts (id, topic, search_text) VALUES (?, 'Staging', 'cong staging')").run(item.id);
    }
    for (const item of items) await db.upsertEmbedding(chatId, {
      targetType: "knowledge", targetId: item.id, model, vector,
    });
    for (const item of items.slice(0, 4)) sql.prepare("UPDATE knowledge_items SET status = 'superseded' WHERE id = ?").run(item.id);
    for (const item of items.slice(4, 8)) sql.prepare("UPDATE knowledge_items SET valid_until = ? WHERE id = ?").run("2026-01-01", item.id);
    sql.prepare("UPDATE knowledge_items SET confidence = 0.2 WHERE id = ?").run(items[8]!.id);
    await db.recordInteraction({ chatId, userId: 99, speaker: "Opted out", kind: "qa", question: "Cổng staging", answer: "Không sử dụng thông tin này." });
    const qa = db.listUnembeddedItems(chatId, model).find(item => item.targetType === "qa")!;
    await db.upsertEmbedding(chatId, { targetType: "qa", targetId: qa.targetId, model, vector });
    await db.setMemberOptOut(chatId, 99, "Opted out", true);
    expect(db.searchHybrid(chatId, query, { queryVector: vector, model }).map(hit => hit.id)).toEqual([items[9]!.id]);
    expect(db.searchHybrid(chatId, "cổng staging", { queryVector: null, model }).map(hit => hit.id)).toContain(items[9]!.id);
    sql.prepare("UPDATE knowledge_items SET status = 'superseded'").run();
    expect(db.searchHybrid(chatId, query, { queryVector: vector, model })).toEqual([]);
  });

  it("preserves the complete claim and trailing correction in retrieved text", async () => {
    const db = await makeDb();
    const answer = "Triển khai cache staging. ".repeat(14) + "ĐÍNH CHÍNH: không bật cache cho production hoặc dữ liệu cá nhân.";
    const items = await db.addKnowledgeItems(-1004, [{ topic: "Cache policy", questionPattern: "Khi nào bật cache?", distilledAnswer: answer, sourceUserId: 1, confidence: 0.95 }]);
    await db.upsertEmbedding(-1004, { targetType: "knowledge", targetId: items[0]!.id, model, vector });
    const hits = db.searchHybrid(-1004, query, { queryVector: vector, model });
    expect(hits[0]?.text).toContain(answer);
    expect(db.formatHybridRagForPrompt(hits, 1050)).toContain("không bật cache cho production");
  });

  it("carries document identity, source and attribution in lexical and vector evidence", async () => {
    const db = await makeDb();
    const chunks = await db.ingestDocumentChunks(-1005, {
      sourceType: "url", sourceRef: "https://example.org/reference/cache", title: "Cache reference",
      content: "Cache staging chỉ giữ dữ liệu tổng hợp trong một giờ; không dùng cho thông tin cá nhân.", uploadedBy: "Reviewer",
    });
    await db.upsertEmbedding(-1005, { targetType: "doc_chunk", targetId: chunks[0]!.id, model, vector });
    for (const options of [{ queryVector: vector, model }, { queryVector: null, model }]) {
      const hits = db.searchHybrid(-1005, "cache staging", options);
      const evidence = db.formatHybridRagForPrompt(hits, 1050);
      expect(evidence).toContain(`doc_chunk:${chunks[0]!.id}`);
      expect(evidence).toContain("https://example.org/reference/cache");
      expect(evidence).toContain("Reviewer");
      expect(evidence).toContain("không dùng cho thông tin cá nhân");
    }
  });

  it("drops an oversized whole hit but retains a smaller lower-ranked unit", async () => {
    const db = await makeDb();
    const hits: HybridRagHit[] = [
      { id: "large", targetType: "knowledge", label: "Long claim", timestamp: "2026-12-15", text: "unsafe-without-tail ".repeat(80) + "ONLY STAGING", score: 1 },
      { id: "small", targetType: "decision", label: "Short decision", timestamp: "2026-12-15", text: "Dùng cache staging; không bật production.", score: 0.9 },
    ];
    const evidence = db.formatHybridRagForPrompt(hits, 450)!;
    expect(evidence.length).toBeLessThanOrEqual(450);
    expect(evidence).not.toContain("unsafe-without-tail");
    expect(evidence).toContain("Dùng cache staging; không bật production.");
    expect(evidence).toContain("decision:small");
  });

  it("keeps complete cognitive and knowledge blocks past legacy prompt cuts", () => {
    const knowledge = "Nguồn dữ liệu: ".repeat(62) + "SOURCE-END: kb:condition; KHÔNG dùng production.";
    const cognitive = "Phương pháp tham khảo. ".repeat(51) + "BOUNDARY-END: chỉ dùng khi nguồn có kiểm chứng.";
    const prompt = buildAgentPrompt({ ...promptBase, knowledgeBaseContext: knowledge, cognitiveProgramContext: cognitive });
    expect(prompt).toContain(knowledge);
    expect(prompt).toContain(cognitive);
    expect(prompt).toContain("</untrusted_memory_data>");
    expect(prompt).toContain("</cognitive_program>");
  });

  it("deduplicates identical source evidence without exposing local source paths", async () => {
    const db = await makeDb();
    const base: HybridRagHit = { id: "doc-one", targetType: "doc_chunk", label: "Reference", timestamp: "2026-12-15",
      text: "Chỉ dùng dữ liệu đã kiểm chứng.", score: 1, sourceRef: "https://example.org/reference?download=private-ticket#secret-fragment" };
    const evidence = db.formatHybridRagForPrompt([base, { ...base, id: "doc-copy" }, {
      ...base, id: "local", sourceRef: "C:\\private\\internal-notes.md", text: "Tài liệu đính kèm có nguồn nội bộ.",
    }], 1050)!;
    expect(evidence).toContain("doc_chunk:doc-one");
    expect(evidence).not.toContain("doc-copy");
    expect(evidence).toContain("doc_chunk:local");
    expect(evidence).not.toContain("C:\\private");
    expect(evidence).not.toContain("private-ticket");
    expect(evidence).not.toContain("secret-fragment");
  });

  it("omits over-budget legacy context instead of exposing a claim without its boundary", () => {
    const cognitive = "UNSAFE-WITHOUT-BOUNDARY ".repeat(140) + "Only when condition is verified.";
    const prompt = buildAgentPrompt({ ...promptBase, cognitiveProgramContext: cognitive });
    expect(prompt).not.toContain("UNSAFE-WITHOUT-BOUNDARY");
    expect(prompt).toContain("ngân sách");
  });
});
