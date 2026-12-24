import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeVietnameseSearchText } from "../shared/text-vector.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import { redactSensitiveText } from "../security/pii-redactor.js";

export interface IndexedGroupPhoto {
  id: string;
  telegramFileId: string;
  messageId?: number | undefined;
  senderUserId: number;
  senderName: string;
  caption: string;
  sceneSummary: string;
  detectedMemberIds: number[];
  detectedMemberTags: string[];
  faceCount: number;
  createdAt: string;
}

export interface PhotoSearchHit {
  photo: IndexedGroupPhoto;
  score: number;
  matchReason: string;
}

function buildFtsMatchQuery(text: string): string | null {
  const tokens = normalizeVietnameseSearchText(text)
    .split(/[^a-z0-9_]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 10);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}

/**
 * Multimodal Visual Memory Index (v9 Package 3):
 * Stores lightweight searchable metadata + `telegram_file_id` (zero raw image disk bloat)
 * + biometric `detected_member_ids` from `antelopev2` right inside each group's `memory.sqlite`.
 * Enables natural-language retrieval like "tìm lại ảnh có chủ tịt với anh mặc quân phục".
 */
export class MediaMemoryStore {
  private readonly memoryDb: GroupMemoryDb;
  private readonly initializedChats = new Set<number>();

  constructor(memoryDb: GroupMemoryDb) {
    this.memoryDb = memoryDb;
  }

  private getDb(chatId: number): DatabaseSync {
    const db = this.memoryDb.getGroupDatabase(chatId);
    if (!this.initializedChats.has(chatId)) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS group_media_index (
          id TEXT PRIMARY KEY,
          telegram_file_id TEXT NOT NULL UNIQUE,
          message_id INTEGER,
          sender_user_id INTEGER NOT NULL,
          sender_name TEXT NOT NULL,
          caption TEXT NOT NULL DEFAULT '',
          scene_summary TEXT NOT NULL DEFAULT '',
          detected_member_ids_json TEXT NOT NULL DEFAULT '[]',
          detected_member_tags TEXT NOT NULL DEFAULT '',
          face_count INTEGER NOT NULL DEFAULT 0,
          normalized_text TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_group_media_created ON group_media_index(created_at DESC);
        CREATE VIRTUAL TABLE IF NOT EXISTS group_media_fts USING fts5(
          id UNINDEXED,
          search_text
        );
      `);
      this.initializedChats.add(chatId);
    }
    return db;
  }

  public hasMessageId(chatId: number, messageId: number): boolean {
    const db = this.getDb(chatId);
    const row = db
      .prepare("SELECT 1 AS ok FROM group_media_index WHERE message_id = ? LIMIT 1")
      .get(messageId) as { ok?: number } | undefined;
    return row?.ok === 1;
  }

  public getPhotoById(chatId: number, id: string): IndexedGroupPhoto | null {
    const row = this.getDb(chatId).prepare(`SELECT id, telegram_file_id, message_id, sender_user_id, sender_name,
      caption, scene_summary, detected_member_ids_json, detected_member_tags, face_count, created_at
      FROM group_media_index WHERE id = ?`).get(id) as {
        id: string; telegram_file_id: string; message_id: number | null; sender_user_id: number; sender_name: string;
        caption: string; scene_summary: string; detected_member_ids_json: string; detected_member_tags: string; face_count: number; created_at: string;
      } | undefined;
    return row ? { id: row.id, telegramFileId: row.telegram_file_id, messageId: row.message_id ?? undefined,
      senderUserId: row.sender_user_id, senderName: row.sender_name, caption: row.caption, sceneSummary: row.scene_summary,
      detectedMemberIds: JSON.parse(row.detected_member_ids_json) as number[],
      detectedMemberTags: row.detected_member_tags.split(",").map(tag => tag.trim()).filter(Boolean), faceCount: row.face_count, createdAt: row.created_at } : null;
  }

  public recordPhoto(
    chatId: number,
    input: {
      telegramFileId: string;
      messageId?: number | undefined;
      senderUserId: number;
      senderName: string;
      caption?: string | undefined;
      sceneSummary?: string | undefined;
      detectedMemberIds?: number[] | undefined;
      detectedMemberTags?: string[] | undefined;
      faceCount?: number | undefined;
      createdAt?: string | undefined;
    },
  ): IndexedGroupPhoto {
    const db = this.getDb(chatId);
    const cleanCaption = redactSensitiveText((input.caption ?? "").trim().slice(0, 300)).text;
    const cleanSummary = redactSensitiveText((input.sceneSummary ?? "").trim().slice(0, 600)).text;
    const memberIds = Array.from(new Set((input.detectedMemberIds ?? []).filter((n) => Number.isSafeInteger(n) && n > 0)));
    const memberTags = Array.from(
      new Set((input.detectedMemberTags ?? []).map((t) => t.trim()).filter(Boolean)),
    );
    const tagsStr = memberTags.join(", ");
    const faceCount = Math.max(memberIds.length, input.faceCount ?? 0);
    const now = input.createdAt ?? new Date().toISOString();

    const searchRaw = [cleanCaption, cleanSummary, tagsStr, input.senderName, `${faceCount} nguoi`]
      .filter(Boolean)
      .join(" ");
    const normText = normalizeVietnameseSearchText(searchRaw);

    const existing = db
      .prepare("SELECT id, caption, scene_summary, detected_member_ids_json, detected_member_tags, face_count, created_at FROM group_media_index WHERE telegram_file_id = ?")
      .get(input.telegramFileId) as
      | {
          id: string;
          caption: string;
          scene_summary: string;
          detected_member_ids_json: string;
          detected_member_tags: string;
          face_count: number;
          created_at: string;
        }
      | undefined;

    if (existing) {
      const mergedIds = Array.from(
        new Set([
          ...((JSON.parse(existing.detected_member_ids_json || "[]") as number[]) ?? []),
          ...memberIds,
        ]),
      );
      const mergedTags = Array.from(
        new Set([
          ...existing.detected_member_tags.split(",").map((s) => s.trim()).filter(Boolean),
          ...memberTags,
        ]),
      );
      const mergedCaption = cleanCaption || existing.caption;
      const mergedSummary = cleanSummary.length >= existing.scene_summary.length ? cleanSummary : existing.scene_summary;
      const mergedFaces = Math.max(existing.face_count, faceCount);
      const mergedNorm = normalizeVietnameseSearchText(
        [mergedCaption, mergedSummary, mergedTags.join(", "), input.senderName, `${mergedFaces} nguoi`]
          .filter(Boolean)
          .join(" "),
      );

      db.prepare(
        `UPDATE group_media_index
         SET caption = ?, scene_summary = ?, detected_member_ids_json = ?, detected_member_tags = ?,
             face_count = ?, normalized_text = ?
         WHERE id = ?`,
      ).run(
        mergedCaption,
        mergedSummary,
        JSON.stringify(mergedIds),
        mergedTags.join(", "),
        mergedFaces,
        mergedNorm,
        existing.id,
      );
      db.prepare("DELETE FROM group_media_fts WHERE id = ?").run(existing.id);
      db.prepare("INSERT INTO group_media_fts (id, search_text) VALUES (?, ?)").run(existing.id, mergedNorm);

      return {
        id: existing.id,
        telegramFileId: input.telegramFileId,
        messageId: input.messageId,
        senderUserId: input.senderUserId,
        senderName: input.senderName,
        caption: mergedCaption,
        sceneSummary: mergedSummary,
        detectedMemberIds: mergedIds,
        detectedMemberTags: mergedTags,
        faceCount: mergedFaces,
        createdAt: existing.created_at,
      };
    }

    const id = `med_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    db.prepare(
      `INSERT INTO group_media_index
       (id, telegram_file_id, message_id, sender_user_id, sender_name, caption, scene_summary,
        detected_member_ids_json, detected_member_tags, face_count, normalized_text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.telegramFileId,
      input.messageId ?? null,
      input.senderUserId,
      input.senderName,
      cleanCaption,
      cleanSummary,
      JSON.stringify(memberIds),
      tagsStr,
      faceCount,
      normText,
      now,
    );
    db.prepare("INSERT INTO group_media_fts (id, search_text) VALUES (?, ?)").run(id, normText);

    return {
      id,
      telegramFileId: input.telegramFileId,
      messageId: input.messageId,
      senderUserId: input.senderUserId,
      senderName: input.senderName,
      caption: cleanCaption,
      sceneSummary: cleanSummary,
      detectedMemberIds: memberIds,
      detectedMemberTags: memberTags,
      faceCount,
      createdAt: now,
    };
  }

  /**
   * Required depicted members and sender predicates precede ranking and candidate limits.
   */
  public searchPhotos(
    chatId: number,
    options: {
      query?: string | undefined;
      memberUserIds?: number[] | undefined;
      senderUserId?: number | undefined;
      excludedSenderUserIds?: number[] | undefined;
      limit?: number | undefined;
    },
  ): PhotoSearchHit[] {
    const db = this.getDb(chatId);
    const limit = Math.max(1, Math.min(5, options.limit ?? 3));
    const targetIds = Array.from(new Set((options.memberUserIds ?? []).filter((n) => n > 0)));
    const ftsScores = new Map<string, number>();

    if (options.query?.trim()) {
      const ftsQ = buildFtsMatchQuery(options.query);
      if (ftsQ) {
        try {
          const rows = db
            .prepare("SELECT id, bm25(group_media_fts) AS rank FROM group_media_fts WHERE group_media_fts MATCH ? ORDER BY rank LIMIT 30")
            .all(ftsQ) as Array<{ id: string; rank: number }>;
          rows.forEach((r, idx) => {
            // Convert rank into normalized [0.25..1.0] text score
            ftsScores.set(r.id, 1 / (1 + idx * 0.25));
          });
        } catch {
          // Ignore FTS syntax edge cases
        }
      }
    }

    const constrained = targetIds.length > 0 || options.senderUserId !== undefined || (options.excludedSenderUserIds?.length ?? 0) > 0;
    const allRows = db
      .prepare(
        `SELECT id, telegram_file_id, message_id, sender_user_id, sender_name, caption, scene_summary,
                detected_member_ids_json, detected_member_tags, face_count, normalized_text, created_at
         FROM group_media_index
         WHERE NOT EXISTS (
           SELECT 1 FROM json_each(?) AS required
           WHERE required.value NOT IN (SELECT value FROM json_each(group_media_index.detected_member_ids_json))
         )
           AND (? IS NULL OR sender_user_id = ?)
           AND sender_user_id NOT IN (SELECT value FROM json_each(?))
           AND (? = 1 OR id IN (SELECT value FROM json_each(?))
             OR id IN (SELECT id FROM group_media_index ORDER BY created_at DESC LIMIT 200))
         ORDER BY CASE WHEN id IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END, created_at DESC
         LIMIT 230`,
      )
      .all(JSON.stringify(targetIds), options.senderUserId ?? null, options.senderUserId ?? null,
        JSON.stringify(options.excludedSenderUserIds ?? []), constrained ? 1 : 0, JSON.stringify([...ftsScores.keys()]), JSON.stringify([...ftsScores.keys()])) as Array<{
      id: string;
      telegram_file_id: string;
      message_id: number | null;
      sender_user_id: number;
      sender_name: string;
      caption: string;
      scene_summary: string;
      detected_member_ids_json: string;
      detected_member_tags: string;
      face_count: number;
      normalized_text: string;
      created_at: string;
    }>;

    const hits: PhotoSearchHit[] = [];
    for (const r of allRows) {
      const detectedIds = (JSON.parse(r.detected_member_ids_json || "[]") as number[]) ?? [];
      const detectedSet = new Set(detectedIds);
      const matchedMembers = targetIds.filter((uid) => detectedSet.has(uid));
      const fts = ftsScores.get(r.id) ?? 0;

      if (targetIds.length > 0 && matchedMembers.length !== targetIds.length) continue;
      if (!constrained && options.query?.trim() && fts === 0) continue;

      const memberCoverage = targetIds.length > 0 ? matchedMembers.length / targetIds.length : 0;
      // Strongly prefer photos matching ALL requested people simultaneously
      const score = memberCoverage * 2.2 + fts * 1.0 + (matchedMembers.length === targetIds.length && targetIds.length > 0 ? 0.8 : 0);
      const reasons: string[] = [];
      if (matchedMembers.length > 0) reasons.push(`khớp ${matchedMembers.length}/${targetIds.length} người`);
      if (fts > 0) reasons.push("khớp mô tả/chú thích");

      hits.push({
        score: Number(score.toFixed(3)),
        matchReason: reasons.join(" + ") || "ảnh gần nhất",
        photo: {
          id: r.id,
          telegramFileId: r.telegram_file_id,
          messageId: r.message_id ?? undefined,
          senderUserId: r.sender_user_id,
          senderName: r.sender_name,
          caption: r.caption,
          sceneSummary: r.scene_summary,
          detectedMemberIds: detectedIds,
          detectedMemberTags: r.detected_member_tags
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          faceCount: r.face_count,
          createdAt: r.created_at,
        },
      });
    }

    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  public countPhotos(chatId: number): number {
    const db = this.getDb(chatId);
    const row = db.prepare("SELECT COUNT(*) AS n FROM group_media_index").get() as { n: number } | undefined;
    return row?.n ?? 0;
  }
}
