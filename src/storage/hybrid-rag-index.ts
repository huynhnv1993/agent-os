import crypto from "node:crypto";
import { normalizeKnowledgeClaim, readKnowledgeCorrections } from "./knowledge-corrections.js";
import { packEvidenceBlocks } from "../shared/evidence-packing.js";
import { redactSensitiveText } from "../security/pii-redactor.js";
import {
  blobToFloat32,
  computeRecencyMultiplier,
  cosineSimilarityNormalized,
  countMatchedTokens,
  extractRagQueryTokens,
  float32ToBlob,
  normalizeVietnameseSearchText,
  splitIntoRagChunks,
  toFtsAndQuery,
  toFtsOrQuery,
} from "../shared/text-vector.js";
import type {
  HybridRagHit,
  KnowledgeItem,
  MemoryRepoContext,
  RagChunkRecord,
  RagTargetType,
} from "./memory-types.js";
import { getTrustMultiplier, sanitizeRagSnippetForPrompt } from "./rag-trust.js";

export interface RagSearchStep {
  id: string;
  status: "done" | "skipped" | "error";
  durationMs: number;
  count: number;
  detail: string;
}

/**
 * Extracted Hybrid BM25 + 384d Vector RRF Index (v16 Strangler Refactor):
 * Manages `rag_embeddings`, `rag_chunks`, Bi-Temporal corrections & Hybrid RRF ranking.
 */
export class HybridRagIndex {
  constructor(private readonly ctx: MemoryRepoContext) {}

  public async upsertEmbedding(
    chatId: number,
    entry: {
      targetType: RagTargetType;
      targetId: string;
      model: string;
      vector: Float32Array;
    },
  ): Promise<void> {
    if (entry.vector.length === 0) return;
    await this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      const blob = float32ToBlob(entry.vector);
      db.prepare(
        `INSERT INTO rag_embeddings (target_type, target_id, model, dims, vec, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(target_type, target_id) DO UPDATE SET
           model = excluded.model,
           dims = excluded.dims,
           vec = excluded.vec,
           created_at = excluded.created_at`,
      ).run(
        entry.targetType,
        entry.targetId,
        entry.model,
        entry.vector.length,
        blob,
        new Date().toISOString(),
      );
    });
  }

  /**
   * Lists active knowledge_items, Q&A interactions (non-opted-out), and open decisions
   * inside THIS group that do not yet have an embedding for `model`.
   */
  public listUnembeddedItems(
    chatId: number,
    model: string,
    limit = 150,
  ): Array<{ targetType: RagTargetType; targetId: string; text: string }> {
    const db = this.ctx.getDb(chatId);
    const out: Array<{ targetType: RagTargetType; targetId: string; text: string }> = [];

    const kbRows = db
      .prepare(
        `SELECT k.id, k.topic, k.question_pattern, k.distilled_answer, k.keywords_json
         FROM knowledge_items k
         LEFT JOIN rag_embeddings e ON e.target_type = 'knowledge' AND e.target_id = k.id AND e.model = ?
         WHERE k.status = 'active' AND e.target_id IS NULL
         ORDER BY k.created_at DESC
         LIMIT ?`,
      )
      .all(model, limit) as Array<{
      id: string;
      topic: string;
      question_pattern: string;
      distilled_answer: string;
      keywords_json: string;
    }>;
    for (const r of kbRows) {
      let kw = "";
      try {
        const arr = JSON.parse(r.keywords_json) as string[];
        if (Array.isArray(arr) && arr.length > 0) kw = ` (${arr.join(", ")})`;
      } catch {
        kw = "";
      }
      out.push({
        targetType: "knowledge",
        targetId: r.id,
        text: `${r.topic}: ${r.question_pattern} -> ${r.distilled_answer}${kw}`.slice(0, 700),
      });
    }

    const remainingAfterKb = Math.max(0, limit - out.length);
    if (remainingAfterKb > 0) {
      const decRows = db
        .prepare(
          `SELECT d.id, d.kind, d.summary, d.owner_name, d.due_hint
           FROM group_decisions d
           LEFT JOIN rag_embeddings e ON e.target_type = 'decision' AND e.target_id = d.id AND e.model = ?
           WHERE d.status = 'open' AND e.target_id IS NULL
           ORDER BY d.created_at DESC
           LIMIT ?`,
        )
        .all(model, remainingAfterKb) as Array<{
        id: string;
        kind: string;
        summary: string;
        owner_name: string;
        due_hint: string | null;
      }>;
      for (const d of decRows) {
        out.push({
          targetType: "decision",
          targetId: d.id,
          text: `${d.kind} (${d.owner_name}${d.due_hint ? `, ${d.due_hint}` : ""}): ${d.summary}`.slice(0, 400),
        });
      }
    }

    const remainingAfterDec = Math.max(0, limit - out.length);
    if (remainingAfterDec > 0) {
      const chunkRows = db
        .prepare(
          `SELECT c.id, c.source_type, c.title, c.content
           FROM rag_chunks c
           LEFT JOIN rag_embeddings e
             ON e.target_type = CASE WHEN c.source_type = 'image_note' THEN 'image_note' ELSE 'doc_chunk' END
            AND e.target_id = c.id
            AND e.model = ?
           WHERE e.target_id IS NULL
           ORDER BY c.created_at DESC
           LIMIT ?`,
        )
        .all(model, remainingAfterDec) as Array<{
        id: string;
        source_type: "url" | "file" | "image_note";
        title: string;
        content: string;
      }>;
      for (const c of chunkRows) {
        out.push({
          targetType: c.source_type === "image_note" ? "image_note" : "doc_chunk",
          targetId: c.id,
          text: `${c.title}: ${c.content}`.slice(0, 650),
        });
      }
    }

    const remainingAfterChunks = Math.max(0, limit - out.length);
    if (remainingAfterChunks > 0) {
      const qaRows = db
        .prepare(
          `SELECT i.id, i.speaker, i.question, i.answer
           FROM interactions i
           LEFT JOIN member_insights m ON m.user_id = i.user_id
           LEFT JOIN rag_embeddings e ON e.target_type = 'qa' AND e.target_id = i.id AND e.model = ?
           WHERE i.kind = 'qa' AND COALESCE(m.opt_out, 0) = 0 AND e.target_id IS NULL
           ORDER BY i.seq DESC
           LIMIT ?`,
        )
        .all(model, remainingAfterChunks) as Array<{
        id: string;
        speaker: string;
        question: string;
        answer: string;
      }>;
      for (const q of qaRows) {
        out.push({
          targetType: "qa",
          targetId: q.id,
          text: `Hỏi (${q.speaker}): ${q.question.slice(0, 260)} | Đáp: ${q.answer.slice(0, 320)}`,
        });
      }
    }

    return out;
  }

  /**
   * Hybrid Multi-Source RAG (RRF = FTS5 BM25 + Local Vector Cosine + Recency Decay)
   * across THIS group's:
   * 1) active `knowledge_items` (confidence >= 0.75)
   * 2) recent `interactions` (`kind = 'qa'`, non-opted-out)
   * 3) open `group_decisions`
   * Works seamlessly with or without `queryVector` (graceful BM25 fallback).
   */
  public searchHybrid(
    chatId: number,
    query: string,
    options?: {
      queryVector?: Float32Array | null | undefined;
      model?: string | undefined;
      limit?: number | undefined;
      minCosine?: number | undefined;
      minScore?: number | undefined;
      nowMs?: number | undefined;
      diagnostics?: RagSearchStep[];
    },
  ): HybridRagHit[] {
    const db = this.ctx.getDb(chatId);
    let stageStarted = performance.now();
    const record = (id: string, status: RagSearchStep["status"], count: number, detail: string) => {
      options?.diagnostics?.push({ id, status, count, detail, durationMs: Math.round((performance.now() - stageStarted) * 100) / 100 });
      stageStarted = performance.now();
    };
    const limit = Math.max(1, Math.min(10, options?.limit ?? 4));
    const minCosine = options?.minCosine ?? 0.36;
    const minScore = options?.minScore ?? 0;
    const nowMs = options?.nowMs ?? Date.now();
    const tokens = extractRagQueryTokens(query);
    const corrections = readKnowledgeCorrections(db);
    record("normalize", "done", tokens.length, "Chuẩn hóa từ khóa và đọc các hiệu chỉnh kiến thức.");

    type CandidateMeta = {
      targetType: RagTargetType;
      id: string;
      timestamp: string;
      label: string;
      text: string;
      trustTier?: string | undefined;
      sourceRef?: string | undefined;
      attribution?: string | undefined;
      evidenceStatus?: string | undefined;
      bm25Rank?: number;
      vectorRank?: number;
      cosine?: number;
    };

    const byKey = new Map<string, CandidateMeta>();
    const upsertMeta = (
      meta: Omit<CandidateMeta, "bm25Rank" | "vectorRank" | "cosine">,
      patch: { bm25Rank?: number; vectorRank?: number; cosine?: number },
    ): void => {
      const key = `${meta.targetType}:${meta.id}`;
      const existing = byKey.get(key) ?? { ...meta };
      if (patch.bm25Rank !== undefined) {
        existing.bm25Rank =
          existing.bm25Rank !== undefined
            ? Math.min(existing.bm25Rank, patch.bm25Rank)
            : patch.bm25Rank;
      }
      if (patch.vectorRank !== undefined) {
        existing.vectorRank =
          existing.vectorRank !== undefined
            ? Math.min(existing.vectorRank, patch.vectorRank)
            : patch.vectorRank;
      }
      if (patch.cosine !== undefined) {
        existing.cosine = patch.cosine;
      }
      byKey.set(key, existing);
    };

    // === 1. Lexical FTS5 + BM25 candidates across all 3 sources ===
    if (tokens.length >= 2) {
      const andQuery = toFtsAndQuery(tokens);
      const orQuery = tokens.length >= 3 ? toFtsOrQuery(tokens) : null;
      const minRelaxed = Math.max(2, Math.ceil(tokens.length * 0.6));

      // 1a. Knowledge Base (high precision + Bi-Temporal active filter + trust tier)
      try {
        const kbSql = `SELECT k.id, k.topic, k.question_pattern, k.distilled_answer, k.valid_from, k.created_at, k.search_text, k.source_user_id, k.trust_tier, bm25(knowledge_fts) AS rank
          FROM knowledge_fts
          JOIN knowledge_items k ON k.id = knowledge_fts.id
          WHERE knowledge_fts MATCH ? AND k.status = 'active' AND k.valid_until IS NULL AND k.confidence >= 0.75
          ORDER BY rank ASC
          LIMIT ?`;
        type KbRow = {
          id: string;
          topic: string;
          question_pattern: string;
          distilled_answer: string;
          valid_from: string;
          created_at: string;
          search_text: string;
          trust_tier: string | null;
          source_user_id: number;
          rank: number;
        };
        let kbRows = db.prepare(kbSql).all(andQuery, 5) as KbRow[];
        if (kbRows.length === 0 && orQuery) {
          const cands = db.prepare(kbSql).all(orQuery, 15) as KbRow[];
          kbRows = cands
            .filter((r) => countMatchedTokens(r.search_text, tokens) >= minRelaxed)
            .slice(0, 5);
        }
        kbRows.forEach((r, idx) => {
          upsertMeta(
            {
              targetType: "knowledge",
              id: r.id,
              timestamp: r.created_at || r.valid_from,
              label: `KB:${r.topic}`,
              text: `${r.question_pattern} → ${r.distilled_answer}`,
              trustTier: r.trust_tier ?? "inferred",
              attribution: "user:" + r.source_user_id,
              evidenceStatus: "active; source truth unverified",
            },
            { bm25Rank: idx + 1 },
          );
        });
        record("knowledge", "done", kbRows.length, "Đã tìm KB đang hiệu lực, confidence >= 0.75.");
      } catch {
        record("knowledge", "error", 0, "Không đọc được nguồn KB hoặc chỉ mục FTS.");
      }

      // 1b. Q&A interactions (non-opted-out)
      try {
        const qaSql = `SELECT i.id, i.speaker, i.question, i.answer, i.created_at, i.search_text, bm25(interactions_fts) AS rank
          FROM interactions_fts
          JOIN interactions i ON i.id = interactions_fts.id
          LEFT JOIN member_insights m ON m.user_id = i.user_id
          WHERE interactions_fts MATCH ? AND i.kind = 'qa' AND COALESCE(m.opt_out, 0) = 0
          ORDER BY rank ASC, i.seq DESC
          LIMIT ?`;
        type QaRow = {
          id: string;
          speaker: string;
          question: string;
          answer: string;
          created_at: string;
          search_text: string;
          rank: number;
        };
        let qaRows = db.prepare(qaSql).all(andQuery, 5) as QaRow[];
        if (qaRows.length === 0 && orQuery) {
          const cands = db.prepare(qaSql).all(orQuery, 15) as QaRow[];
          qaRows = cands
            .filter((r) => countMatchedTokens(r.search_text, tokens) >= minRelaxed)
            .slice(0, 5);
        }
        qaRows.forEach((r, idx) => {
          upsertMeta(
            {
              targetType: "qa",
              id: r.id,
              timestamp: r.created_at,
              label: `Q&A:${r.speaker}`,
              attribution: r.speaker,
              evidenceStatus: "historical statement; unverified",
              text: `Hỏi: ${r.question} → Đáp: ${r.answer}`,
            },
            { bm25Rank: idx + 1 },
          );
        });
        record("qa", "done", qaRows.length, "Đã tìm Q&A, loại thành viên từ chối phân tích.");
      } catch {
        record("qa", "error", 0, "Không đọc được Q&A hoặc chỉ mục FTS.");
      }

      // 1c. Open group decisions
      try {
        const decRows = db
          .prepare(
            `SELECT id, kind, summary, normalized_summary, owner_name, due_hint, created_at
             FROM group_decisions
             WHERE status = 'open'
             ORDER BY created_at DESC
             LIMIT 40`,
          )
          .all() as Array<{
          id: string;
          kind: string;
          summary: string;
          normalized_summary: string;
          owner_name: string;
          due_hint: string | null;
          created_at: string;
        }>;
        const matchedDecs = decRows
          .map((d) => ({
            d,
            hits: countMatchedTokens(
              `${d.normalized_summary} ${normalizeVietnameseSearchText(d.owner_name)}`,
              tokens,
            ),
          }))
          .filter((x) => x.hits >= minRelaxed)
          .sort((a, b) => b.hits - a.hits)
          .slice(0, 3);
        matchedDecs.forEach(({ d }, idx) => {
          upsertMeta(
            {
              targetType: "decision",
              id: d.id,
              timestamp: d.created_at,
              label: `Kèo/Quyết định:${d.id}`,
              attribution: d.owner_name,
              evidenceStatus: "open",
              text: `${d.summary} (Phụ trách: ${d.owner_name}${d.due_hint ? `, hạn: ${d.due_hint}` : ""})`,
            },
            { bm25Rank: idx + 1 },
          );
        });
        record("decisions", "done", matchedDecs.length, "Đã lọc quyết định còn mở theo từ khóa.");
      } catch {
        record("decisions", "error", 0, "Không đọc được nguồn quyết định.");
      }

      // 1d. Document/Link chunks & Image notes
      try {
        const chunkSql = `SELECT c.id, c.source_type, c.title, c.source_ref, c.content, c.uploaded_by, c.created_at, c.search_text, bm25(rag_chunks_fts) AS rank
          FROM rag_chunks_fts
          JOIN rag_chunks c ON c.id = rag_chunks_fts.id
          WHERE rag_chunks_fts MATCH ?
          ORDER BY rank ASC, c.created_at DESC
          LIMIT ?`;
        type ChunkRow = {
          id: string;
          source_type: "url" | "file" | "image_note";
          title: string;
          source_ref: string;
          content: string;
          uploaded_by: string;
          created_at: string;
          search_text: string;
          rank: number;
        };
        let chunkRows = db.prepare(chunkSql).all(andQuery, 5) as ChunkRow[];
        if (chunkRows.length === 0 && orQuery) {
          const cands = db.prepare(chunkSql).all(orQuery, 15) as ChunkRow[];
          chunkRows = cands
            .filter((r) => countMatchedTokens(r.search_text, tokens) >= minRelaxed)
            .slice(0, 5);
        }
        chunkRows.forEach((r, idx) => {
          const tType: RagTargetType = r.source_type === "image_note" ? "image_note" : "doc_chunk";
          const prefix =
            r.source_type === "image_note"
              ? `Ảnh:${r.uploaded_by}`
              : r.source_type === "url"
                ? `Link:${r.title.slice(0, 40)}`
                : `File:${r.title.slice(0, 40)}`;
          upsertMeta(
            {
              targetType: tType,
              id: r.id,
              timestamp: r.created_at,
              label: prefix,
              text: r.content,
              sourceRef: r.source_ref,
              attribution: r.uploaded_by,
              evidenceStatus: "excerpt; unverified",
            },
            { bm25Rank: idx + 1 },
          );
        });
        record("documents", "done", chunkRows.length, "Đã tìm đoạn tài liệu, link và ghi chú ảnh.");
      } catch {
        record("documents", "error", 0, "Không đọc được tài liệu hoặc chỉ mục FTS.");
      }
    } else {
      for (const id of ["knowledge", "qa", "decisions", "documents"]) {
        record(id, "skipped", 0, "Cần ít nhất hai từ khóa sau chuẩn hóa để chạy tìm kiếm từ khóa.");
      }
    }

    // === 2. Local Semantic Vector Search (Cosine Similarity over SQLite BLOBs) ===
    const queryVector = options?.queryVector;
    const model = options?.model;
    if (queryVector && queryVector.length > 0 && model) {
      const embRows = db
        .prepare(
          `SELECT e.target_type, e.target_id, e.vec
           FROM rag_embeddings e
           WHERE e.model = ? AND e.dims = ? AND (
             (e.target_type = 'knowledge' AND EXISTS (
               SELECT 1 FROM knowledge_items k WHERE k.id = e.target_id
               AND k.status = 'active' AND k.valid_until IS NULL AND k.confidence >= 0.75
             )) OR
             (e.target_type = 'decision' AND EXISTS (
               SELECT 1 FROM group_decisions d WHERE d.id = e.target_id AND d.status = 'open'
             )) OR
             (e.target_type = 'qa' AND EXISTS (
               SELECT 1 FROM interactions i LEFT JOIN member_insights m ON m.user_id = i.user_id
               WHERE i.id = e.target_id AND i.kind = 'qa' AND COALESCE(m.opt_out, 0) = 0
             )) OR
             (e.target_type IN ('doc_chunk', 'image_note') AND EXISTS (
               SELECT 1 FROM rag_chunks c WHERE c.id = e.target_id
               AND e.target_type = CASE WHEN c.source_type = 'image_note' THEN 'image_note' ELSE 'doc_chunk' END
             ))
           )`,
        )
        .all(model, queryVector.length) as Array<{
        target_type: RagTargetType;
        target_id: string;
        vec: Uint8Array;
      }>;

      const scoredVecs: Array<{ targetType: RagTargetType; targetId: string; cosine: number }> = [];
      for (const row of embRows) {
        const cosine = cosineSimilarityNormalized(queryVector, blobToFloat32(row.vec));
        if (cosine >= minCosine) {
          scoredVecs.push({ targetType: row.target_type, targetId: row.target_id, cosine });
        }
      }
      scoredVecs.sort((a, b) => b.cosine - a.cosine);

      const topVecs = scoredVecs.slice(0, 8);
      let vecRank = 0;
      for (const item of topVecs) {
        const key = `${item.targetType}:${item.targetId}`;
        if (byKey.has(key)) {
          vecRank += 1;
          const existing = byKey.get(key)!;
          existing.vectorRank = vecRank;
          existing.cosine = Number(item.cosine.toFixed(3));
          continue;
        }

        if (item.targetType === "knowledge") {
          const row = db
            .prepare(
              `SELECT id, topic, question_pattern, distilled_answer, valid_from, created_at, source_user_id, trust_tier
               FROM knowledge_items
               WHERE id = ? AND status = 'active' AND valid_until IS NULL AND confidence >= 0.75`,
            )
            .get(item.targetId) as
            | {
                id: string;
                topic: string;
                question_pattern: string;
                distilled_answer: string;
                valid_from: string;
                created_at: string;
                trust_tier: string | null;
                source_user_id: number;
              }
            | undefined;
          if (row) {
            vecRank += 1;
            upsertMeta(
              {
                targetType: "knowledge",
                id: row.id,
                timestamp: row.created_at || row.valid_from,
                label: `KB:${row.topic}`,
                text: `${row.question_pattern} → ${row.distilled_answer}`,
                trustTier: row.trust_tier ?? "inferred",
                attribution: "user:" + row.source_user_id,
                evidenceStatus: "active; source truth unverified",
              },
              { vectorRank: vecRank, cosine: Number(item.cosine.toFixed(3)) },
            );
          }
        } else if (item.targetType === "qa") {
          const row = db
            .prepare(
              `SELECT i.id, i.speaker, i.question, i.answer, i.created_at
               FROM interactions i
               LEFT JOIN member_insights m ON m.user_id = i.user_id
               WHERE i.id = ? AND i.kind = 'qa' AND COALESCE(m.opt_out, 0) = 0`,
            )
            .get(item.targetId) as
            | { id: string; speaker: string; question: string; answer: string; created_at: string }
            | undefined;
          if (row) {
            vecRank += 1;
            upsertMeta(
              {
                targetType: "qa",
                id: row.id,
                timestamp: row.created_at,
                label: `Q&A:${row.speaker}`,
                attribution: row.speaker,
                evidenceStatus: "historical statement; unverified",
                text: `Hỏi: ${row.question} → Đáp: ${row.answer}`,
              },
              { vectorRank: vecRank, cosine: Number(item.cosine.toFixed(3)) },
            );
          }
        } else if (item.targetType === "decision") {
          const row = db
            .prepare(
              `SELECT id, summary, owner_name, due_hint, created_at
               FROM group_decisions
               WHERE id = ? AND status = 'open'`,
            )
            .get(item.targetId) as
            | { id: string; summary: string; owner_name: string; due_hint: string | null; created_at: string }
            | undefined;
          if (row) {
            vecRank += 1;
            upsertMeta(
              {
                targetType: "decision",
                id: row.id,
                timestamp: row.created_at,
                label: `Kèo/Quyết định:${row.id}`,
                attribution: row.owner_name,
                evidenceStatus: "open",
                text: `${row.summary} (Phụ trách: ${row.owner_name}${row.due_hint ? `, hạn: ${row.due_hint}` : ""})`,
              },
              { vectorRank: vecRank, cosine: Number(item.cosine.toFixed(3)) },
            );
          }
        } else if (item.targetType === "doc_chunk" || item.targetType === "image_note") {
          const row = db
            .prepare(
              `SELECT id, source_type, source_ref, title, content, uploaded_by, created_at
               FROM rag_chunks
               WHERE id = ?`,
            )
            .get(item.targetId) as
            | {
                id: string;
                source_type: "url" | "file" | "image_note";
                source_ref: string;
                title: string;
                content: string;
                uploaded_by: string;
                created_at: string;
              }
            | undefined;
          if (row) {
            vecRank += 1;
            const prefix =
              row.source_type === "image_note"
                ? `Ảnh:${row.uploaded_by}`
                : row.source_type === "url"
                  ? `Link:${row.title.slice(0, 40)}`
                  : `File:${row.title.slice(0, 40)}`;
            upsertMeta(
              {
                targetType: row.source_type === "image_note" ? "image_note" : "doc_chunk",
                id: row.id,
                timestamp: row.created_at,
                label: prefix,
                text: row.content,
                sourceRef: row.source_ref,
                attribution: row.uploaded_by,
                evidenceStatus: "excerpt; unverified",
              },
              { vectorRank: vecRank, cosine: Number(item.cosine.toFixed(3)) },
            );
          }
        }
      }
    }

    record("vector", queryVector && queryVector.length > 0 && model ? "done" : "skipped",
      [...byKey.values()].filter(c => c.vectorRank !== undefined).length,
      queryVector && queryVector.length > 0 && model ? "Đã so cosine với vector cùng model và số chiều." : "Lượt này không cung cấp vector câu hỏi; không chạy tìm kiếm ngữ nghĩa.");

    // === 3. Reciprocal Rank Fusion (RRF) + Source Weight + Recency Decay ===
    const RRF_K = 60;
    const sourceWeights: Record<RagTargetType, number> = {
      knowledge: 1.3,
      decision: 1.15,
      image_note: 1.1,
      doc_chunk: 1.05,
      qa: 1.0,
    };

    const hits: HybridRagHit[] = [...byKey.values()].map((c) => {
      const bm25Part = c.bm25Rank !== undefined ? 1 / (RRF_K + c.bm25Rank) : 0;
      const vecPart = c.vectorRank !== undefined ? 1.15 / (RRF_K + c.vectorRank) : 0;
      const recency = computeRecencyMultiplier(c.timestamp, nowMs);
      const trustMult = c.targetType === "knowledge" ? getTrustMultiplier(c.trustTier) : 1.0;
      const score = Number(((bm25Part + vecPart) * sourceWeights[c.targetType] * recency * trustMult).toFixed(6));
      return {
        targetType: c.targetType,
        id: c.id,
        timestamp: c.timestamp.slice(0, 10),
        label: c.label,
        text: c.targetType === "knowledge" ? c.text : corrections.filterText(c.text),
        sourceRef: c.sourceRef,
        attribution: c.attribution,
        evidenceStatus: c.evidenceStatus,
        score,
        ...(c.bm25Rank !== undefined ? { bm25Rank: c.bm25Rank } : {}),
        ...(c.vectorRank !== undefined ? { vectorRank: c.vectorRank } : {}),
        ...(c.cosine !== undefined ? { cosine: c.cosine } : {}),
      };
    });

    const filtered = minScore > 0 ? hits.filter((h) => h.score >= minScore) : hits;
    filtered.sort((a, b) => b.score - a.score);
    record("rank", "done", Math.min(filtered.length, limit), `Xếp hạng ${byKey.size} ứng viên theo RRF, trọng số nguồn, độ mới và độ tin cậy.`);
    return filtered.slice(0, limit);
  }

  public formatHybridRagForPrompt(hits: HybridRagHit[], maxChars = 1050): string | undefined {
    if (hits.length === 0) return undefined;
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const hit of hits) {
      const identity = `${hit.targetType}:${hit.id}`;
      // Source refs from file ingestion may contain private absolute paths. Keep an opaque ID instead.
      let source = identity;
      if (hit.sourceRef) {
        try {
          const url = new URL(hit.sourceRef);
          if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
            // Query strings/fragments may contain signed access tokens; the hit ID retains exact lookup identity.
            source = redactSensitiveText(`${url.origin}${url.pathname}`).text;
          }
        } catch { /* A local/opaque source is reopened by its scoped hit ID. */ }
      }
      // Only deduplicate known identical evidence; different chunks of one source may be complementary.
      const key = `${hit.sourceRef ?? identity}\n${hit.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const metadata = `${identity} | ${hit.label} | ${hit.timestamp} | source=${source} | by=${hit.attribution ?? "unknown"} | status=${hit.evidenceStatus ?? "unknown"}`;
      lines.push(sanitizeRagSnippetForPrompt(`- [${metadata}] ${hit.text}`));
    }
    return packEvidenceBlocks(lines, { maxChars }).text || undefined;
  }

  /**
   * Chunks, redacts, deduplicates, and stores a webpage, uploaded file, or image memory note
   * strictly inside THIS group's SQLite FTS5 store.
   */
  public async ingestDocumentChunks(
    chatId: number,
    input: {
      sourceType: "url" | "file" | "image_note";
      sourceRef: string;
      title: string;
      content: string;
      uploadedBy: string;
      maxChunks?: number | undefined;
    },
  ): Promise<RagChunkRecord[]> {
    const cleanTitle = redactSensitiveText(input.title.trim().slice(0, 140)).text || "Tài liệu";
    const cleanRef = redactSensitiveText(input.sourceRef.trim().slice(0, 300)).text || "unknown";
    const cleanBy = redactSensitiveText(input.uploadedBy.trim().slice(0, 80)).text || "Member";
    const cleanContent = redactSensitiveText(input.content.trim().slice(0, 30_000)).text;
    if (cleanContent.length < 15) return [];

    const chunks =
      input.sourceType === "image_note"
        ? [cleanContent.slice(0, 800)]
        : splitIntoRagChunks(cleanContent, 500, 80, Math.min(40, input.maxChunks ?? 40));
    if (chunks.length === 0) return [];

    return this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      const now = new Date().toISOString();
      const saved: RagChunkRecord[] = [];
      const insertChunk = db.prepare(
        `INSERT OR IGNORE INTO rag_chunks
         (id, source_type, source_ref, title, chunk_index, content, search_text, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertFts = db.prepare(
        "INSERT INTO rag_chunks_fts (id, title, search_text) VALUES (?, ?, ?)",
      );

      for (let idx = 0; idx < chunks.length; idx += 1) {
        const piece = chunks[idx]!;
        const hash = crypto
          .createHash("sha1")
          .update(`${chatId}|${input.sourceType}|${cleanRef}|${piece}`)
          .digest("hex")
          .slice(0, 16);
        const id = `chk_${hash}`;
        const searchText = normalizeVietnameseSearchText(`${cleanTitle} ${cleanBy} ${piece}`);
        const res = insertChunk.run(
          id,
          input.sourceType,
          cleanRef,
          cleanTitle,
          idx,
          piece,
          searchText,
          cleanBy,
          now,
        );
        if (Number(res.changes) > 0) {
          insertFts.run(id, cleanTitle, searchText);
          saved.push({
            id,
            chatId,
            sourceType: input.sourceType,
            sourceRef: cleanRef,
            title: cleanTitle,
            chunkIndex: idx,
            content: piece,
            uploadedBy: cleanBy,
            createdAt: now,
          });
        }
      }

      return saved;
    });
  }

  /**
   * Returns per-group RAG index counts for `/metrics` and `/ragdebug`.
   */
  public getRagStats(chatId: number): {
    totalEmbeddings: number;
    kbCount: number;
    qaCount: number;
    decisionCount: number;
    docChunkCount: number;
    imageNoteCount: number;
  } {
    const db = this.ctx.getDb(chatId);
    const emb = db.prepare("SELECT COUNT(*) AS c FROM rag_embeddings").get() as { c: number } | undefined;
    const kb = db.prepare("SELECT COUNT(*) AS c FROM knowledge_items WHERE status = 'active'").get() as { c: number } | undefined;
    const qa = db.prepare("SELECT COUNT(*) AS c FROM interactions WHERE kind = 'qa'").get() as { c: number } | undefined;
    const dec = db.prepare("SELECT COUNT(*) AS c FROM group_decisions WHERE status = 'open'").get() as { c: number } | undefined;
    const doc = db.prepare("SELECT COUNT(*) AS c FROM rag_chunks WHERE source_type != 'image_note'").get() as { c: number } | undefined;
    const img = db.prepare("SELECT COUNT(*) AS c FROM rag_chunks WHERE source_type = 'image_note'").get() as { c: number } | undefined;
    return {
      totalEmbeddings: Number(emb?.c ?? 0),
      kbCount: Number(kb?.c ?? 0),
      qaCount: Number(qa?.c ?? 0),
      decisionCount: Number(dec?.c ?? 0),
      docChunkCount: Number(doc?.c ?? 0),
      imageNoteCount: Number(img?.c ?? 0),
    };
  }

  /**
   * Self-Correction Feedback Loop:
   * - Admin/Owner: supersedes conflicting active KB entries (removes from FTS & embeddings) and records authoritative correction (confidence=0.98).
   * - Member: only supersedes KB entries authored by the same userId (protects Admin KB) and records clarification (confidence=0.85).
   */
  public async recordKnowledgeCorrection(
    chatId: number,
    input: {
      topic: string;
      wrongClaim: string;
      correctFact: string;
      keywords?: string[] | undefined;
      correctedBy: string;
      userId: number;
      isAdmin: boolean;
      queryVector?: Float32Array | null | undefined;
      model?: string | undefined;
    },
  ): Promise<{
    supersededCount: number;
    memberProtectedCount: number;
    savedItem: KnowledgeItem | null;
  }> {
    const cleanTopic = redactSensitiveText(input.topic.trim().slice(0, 80)).text || "Đính chính";
    // Reject overlong claims rather than truncate a negation or applicability condition.
    const cleanWrong = redactSensitiveText(input.wrongClaim.trim()).text;
    const cleanCorrect = redactSensitiveText(input.correctFact.trim()).text;
    const empty = { supersededCount: 0, memberProtectedCount: 0, savedItem: null };
    if (!cleanWrong || cleanWrong.length > 600 || cleanCorrect.length < 4 || cleanCorrect.length > 560) return empty;
    const wrong = normalizeKnowledgeClaim(cleanWrong);
    if (wrong === normalizeKnowledgeClaim(cleanCorrect)) return empty;

    return this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      if (!this.ctx.persistKnowledgeItems) return empty;
      db.exec("SAVEPOINT knowledge_correction");
      try {
      // Similarity supplies candidates only. Match the complete stored claim,
      // preserving numbers, accents, negations and qualifiers before any retirement.
      const candidates = this.searchHybrid(chatId, `${cleanTopic} ${cleanWrong}`, {
        queryVector: input.queryVector, model: input.model, limit: 6, minCosine: 0.48,
      }).filter(hit => hit.targetType === "knowledge");
      const lookup = db.prepare("SELECT id, topic, source_user_id, distilled_answer FROM knowledge_items WHERE id = ? AND status = 'active' AND valid_until IS NULL");
      const confirmed = candidates.flatMap(hit => {
        const row = lookup.get(hit.id) as { id: string; topic: string; source_user_id: number; distilled_answer: string } | undefined;
        return row && normalizeKnowledgeClaim(row.topic) === normalizeKnowledgeClaim(cleanTopic)
          && normalizeKnowledgeClaim(row.distilled_answer) === wrong ? [row] : [];
      });
      const allowed = confirmed.filter(row => input.isAdmin || row.source_user_id === input.userId);
      const memberProtectedCount = confirmed.length - allowed.length;
      // Keep an explicit existing supersedes_id relation for every retired record.
      const predecessors = allowed.length ? allowed.map(row => row.id) : [undefined];
      const nowIso = new Date().toISOString();
        const saved: KnowledgeItem[] = [];
        for (const predecessor of predecessors) {
          const items = this.ctx.persistKnowledgeItems(chatId, [{
            topic: cleanTopic,
            questionPattern: `Cập nhật chuẩn (${cleanTopic})`,
            distilledAnswer: cleanCorrect,
            keywords: input.keywords,
            sourceUserId: input.userId,
            confidence: input.isAdmin ? 0.98 : 0.85,
            trustTier: input.isAdmin ? "admin" : "member",
            ...(predecessor ? { supersedesId: predecessor } : {}),
          }]);
          if (!items[0]) {
            db.exec("ROLLBACK TO knowledge_correction; RELEASE knowledge_correction");
            return { ...empty, memberProtectedCount };
          }
          saved.push(items[0]);
          if (predecessor) {
            db.prepare("UPDATE knowledge_items SET status = 'superseded', valid_until = ? WHERE id = ?").run(nowIso, predecessor);
            db.prepare("DELETE FROM knowledge_fts WHERE id = ?").run(predecessor);
            db.prepare("DELETE FROM rag_embeddings WHERE target_type = 'knowledge' AND target_id = ?").run(predecessor);
          }
        }
        db.exec("RELEASE knowledge_correction");
        return { supersededCount: allowed.length, memberProtectedCount, savedItem: saved[0] ?? null };
      } catch (error) {
        db.exec("ROLLBACK TO knowledge_correction; RELEASE knowledge_correction");
        throw error;
      }
    });
  }
}
