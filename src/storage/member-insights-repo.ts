import {
  memberInsightRel,
  normalizeVietnameseSearchText,
} from "../shared/text-vector.js";
import type {
  InteractionKind,
  InteractionRecord,
  MemberInsightProfile,
  MemoryRepoContext,
  StoredMemberInsightRow,
  TemporalFact,
} from "./memory-types.js";

/**
 * Extracted Member Insights Repository (v16 Strangler Refactor):
 * Manages per-group `member_insights` profiles, opt-out flags, watermarks & pruning.
 */
export class MemberInsightsRepository {
  constructor(private readonly ctx: MemoryRepoContext) {}

  public getMemberInsight(chatId: number, userId: number): StoredMemberInsightRow {
    const db = this.ctx.getDb(chatId);
    const row = db
      .prepare(
        `SELECT user_id, display_name, opt_out, profile_json, last_analyzed_id, last_analyzed_at, total_analyzed
         FROM member_insights WHERE user_id = ?`,
      )
      .get(userId) as
      | {
          user_id: number;
          display_name: string;
          opt_out: number;
          profile_json: string | null;
          last_analyzed_id: string | null;
          last_analyzed_at: string | null;
          total_analyzed: number;
        }
      | undefined;

    if (!row) {
      return {
        userId,
        displayName: String(userId),
        optOut: false,
        profile: null,
        lastAnalyzedId: null,
        lastAnalyzedAt: null,
        totalAnalyzed: 0,
      };
    }

    let profile: MemberInsightProfile | null = null;
    if (row.profile_json) {
      try {
        profile = JSON.parse(row.profile_json) as MemberInsightProfile;
      } catch {
        profile = null;
      }
    }

    return {
      userId: row.user_id,
      displayName: row.display_name,
      optOut: row.opt_out === 1,
      profile,
      lastAnalyzedId: row.last_analyzed_id,
      lastAnalyzedAt: row.last_analyzed_at,
      totalAnalyzed: row.total_analyzed,
    };
  }

  public getMemberStats(
    chatId: number,
    userId: number,
  ): { totalQa: number; totalSignals: number; newSinceWatermark: number; topTools: string[] } {
    const db = this.ctx.getDb(chatId);
    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN kind = 'qa' THEN 1 ELSE 0 END) AS qa_cnt,
           SUM(CASE WHEN kind = 'signal_msg' THEN 1 ELSE 0 END) AS sig_cnt
         FROM interactions WHERE user_id = ?`,
      )
      .get(userId) as { qa_cnt: number | null; sig_cnt: number | null } | undefined;

    const wmRow = db
      .prepare("SELECT last_analyzed_seq FROM member_insights WHERE user_id = ?")
      .get(userId) as { last_analyzed_seq: number } | undefined;
    const lastSeq = wmRow?.last_analyzed_seq ?? 0;

    const newRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM interactions WHERE user_id = ? AND seq > ?")
      .get(userId, lastSeq) as { cnt: number } | undefined;

    const toolRows = db
      .prepare("SELECT tools_json FROM interactions WHERE user_id = ? AND tools_json != '[]' ORDER BY seq DESC LIMIT 100")
      .all(userId) as Array<{ tools_json: string }>;

    const toolFreq = new Map<string, number>();
    for (const r of toolRows) {
      try {
        const list = JSON.parse(r.tools_json) as string[];
        for (const t of list) {
          toolFreq.set(t, (toolFreq.get(t) ?? 0) + 1);
        }
      } catch {
        // ignore
      }
    }
    const topTools = [...toolFreq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name]) => name);

    return {
      totalQa: Number(counts?.qa_cnt ?? 0),
      totalSignals: Number(counts?.sig_cnt ?? 0),
      newSinceWatermark: Number(newRow?.cnt ?? 0),
      topTools,
    };
  }

  public getUnanalyzedInteractions(
    chatId: number,
    userId: number,
    limit = 30,
  ): Array<InteractionRecord & { seq: number }> {
    const db = this.ctx.getDb(chatId);
    const wmRow = db
      .prepare("SELECT last_analyzed_seq FROM member_insights WHERE user_id = ?")
      .get(userId) as { last_analyzed_seq: number } | undefined;
    const lastSeq = wmRow?.last_analyzed_seq ?? 0;

    const rows = db
      .prepare(
        `SELECT seq, id, user_id, speaker, kind, question, answer, tools_json, signal_score, redacted, created_at
         FROM interactions
         WHERE user_id = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT ?`,
      )
      .all(userId, lastSeq, limit) as Array<{
      seq: number;
      id: string;
      user_id: number;
      speaker: string;
      kind: InteractionKind;
      question: string;
      answer: string;
      tools_json: string;
      signal_score: number;
      redacted: number;
      created_at: string;
    }>;

    return rows.map((r) => ({
      seq: r.seq,
      id: r.id,
      chatId,
      userId: r.user_id,
      speaker: r.speaker,
      kind: r.kind,
      question: r.question,
      answer: r.answer,
      tools: JSON.parse(r.tools_json) as string[],
      signalScore: r.signal_score,
      redacted: r.redacted === 1,
      createdAt: r.created_at,
    }));
  }

  public listUsersWithNewInteractions(chatId: number, minNewCount = 1): number[] {
    const db = this.ctx.getDb(chatId);
    const rows = db
      .prepare(
        `SELECT i.user_id, MAX(i.speaker) AS speaker, COUNT(*) AS new_cnt
         FROM interactions i
         LEFT JOIN member_insights m ON m.user_id = i.user_id
         WHERE COALESCE(m.opt_out, 0) = 0
           AND i.seq > COALESCE(m.last_analyzed_seq, 0)
         GROUP BY i.user_id
         HAVING COUNT(*) >= ?`,
      )
      .all(minNewCount) as Array<{ user_id: number; speaker: string; new_cnt: number }>;

    // Never waste LLM profiling calls on external bot accounts recorded by MTProto observer
    return rows
      .filter((r) => !/(?:\[BOT\]|@[a-z0-9_]+bot\b)/i.test(r.speaker))
      .map((r) => r.user_id);
  }

  public async saveMemberInsight(
    chatId: number,
    userId: number,
    profile: MemberInsightProfile,
    watermark: { lastAnalyzedId: string; lastAnalyzedSeq: number; newlyAnalyzedCount: number },
  ): Promise<void> {
    await this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      const now = new Date().toISOString();
      const prev = db
        .prepare("SELECT total_analyzed, opt_out FROM member_insights WHERE user_id = ?")
        .get(userId) as { total_analyzed: number; opt_out: number } | undefined;

      if (prev?.opt_out === 1) return;

      const totalAnalyzed = Number(prev?.total_analyzed ?? 0) + watermark.newlyAnalyzedCount;
      db.prepare(
        `INSERT INTO member_insights
         (user_id, display_name, opt_out, profile_json, last_analyzed_id, last_analyzed_seq, last_analyzed_at, total_analyzed, updated_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           display_name = excluded.display_name,
           profile_json = excluded.profile_json,
           last_analyzed_id = excluded.last_analyzed_id,
           last_analyzed_seq = excluded.last_analyzed_seq,
           last_analyzed_at = excluded.last_analyzed_at,
           total_analyzed = excluded.total_analyzed,
           updated_at = excluded.updated_at`,
      ).run(
        userId,
        profile.displayName,
        JSON.stringify(profile),
        watermark.lastAnalyzedId,
        watermark.lastAnalyzedSeq,
        now,
        totalAnalyzed,
        now,
      );

      // Human-readable mirror inside sandbox
      await this.ctx.sandbox.writeTextFile(
        memberInsightRel(chatId, userId),
        `${JSON.stringify(profile, null, 2)}\n`,
      );
    });
  }

  public async setMemberOptOut(
    chatId: number,
    userId: number,
    displayName: string,
    optOut: boolean,
  ): Promise<void> {
    await this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO member_insights (user_id, display_name, opt_out, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET opt_out = excluded.opt_out, display_name = excluded.display_name, updated_at = excluded.updated_at`,
      ).run(userId, displayName, optOut ? 1 : 0, now);
    });
  }

  public async clearMemberInsight(chatId: number, userId: number): Promise<void> {
    await this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      db.prepare(
        `UPDATE member_insights
         SET profile_json = NULL, last_analyzed_id = NULL, last_analyzed_seq = 0, total_analyzed = 0, updated_at = ?
         WHERE user_id = ?`,
      ).run(new Date().toISOString(), userId);

      const rel = memberInsightRel(chatId, userId);
      if (await this.ctx.sandbox.exists(rel)) {
        await this.ctx.sandbox.writeTextFile(rel, "{}\n");
      }
    });
  }


  public async pruneAndConsolidateMemberInsights(
    chatId: number,
  ): Promise<{ profilesConsolidated: number; factsPruned: number }> {
    return this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      const rows = db
        .prepare(
          `SELECT user_id, profile_json
           FROM member_insights
           WHERE opt_out = 0 AND profile_json IS NOT NULL`,
        )
        .all() as Array<{ user_id: number; profile_json: string }>;

      let profilesConsolidated = 0;
      let factsPruned = 0;
      const now = new Date().toISOString();

      for (const row of rows) {
        let profile: MemberInsightProfile;
        try {
          profile = JSON.parse(row.profile_json) as MemberInsightProfile;
        } catch {
          continue;
        }
        if (!Array.isArray(profile.temporalFacts) || profile.temporalFacts.length === 0) continue;

        const originalCount = profile.temporalFacts.length;
        // Deduplicate by normalized fact text, keeping highest confidence / latest validFrom
        const byNorm = new Map<string, TemporalFact>();
        for (const f of profile.temporalFacts) {
          const norm = normalizeVietnameseSearchText(f.fact);
          if (!norm) continue;
          const prev = byNorm.get(norm);
          if (!prev) {
            byNorm.set(norm, f);
          } else {
            const preferNew =
              (f.status === "active" && prev.status !== "active") ||
              (f.status === prev.status &&
                (f.validFrom > prev.validFrom ||
                  (f.validFrom === prev.validFrom && f.confidence > prev.confidence)));
            if (preferNew) byNorm.set(norm, f);
          }
        }

        const deduped = [...byNorm.values()];
        const active = deduped
          .filter((f) => f.status === "active")
          .sort((a, b) => b.validFrom.localeCompare(a.validFrom) || b.confidence - a.confidence)
          .slice(0, 10);
        const superseded = deduped
          .filter((f) => f.status === "superseded")
          .sort((a, b) => b.validFrom.localeCompare(a.validFrom))
          .slice(0, 5);
        const nextFacts = [...active, ...superseded];

        // Deduplicate interests & qaHighlights cleanly
        const uniqueInterests = Array.from(
          new Map(profile.interests.map((i) => [normalizeVietnameseSearchText(i), i])).values(),
        ).slice(0, 10);
        const uniqueHighlights = Array.from(
          new Map(
            profile.qaHighlights.map((h) => [
              `${normalizeVietnameseSearchText(h.topic)}::${normalizeVietnameseSearchText(h.insight)}`,
              h,
            ]),
          ).values(),
        ).slice(-10);

        const removedHere = originalCount - nextFacts.length;
        const changed =
          removedHere > 0 ||
          uniqueInterests.length !== profile.interests.length ||
          uniqueHighlights.length !== profile.qaHighlights.length;

        if (!changed) continue;

        const updatedProfile: MemberInsightProfile = {
          ...profile,
          interests: uniqueInterests,
          temporalFacts: nextFacts,
          qaHighlights: uniqueHighlights,
          updatedAt: now,
        };

        db.prepare("UPDATE member_insights SET profile_json = ?, updated_at = ? WHERE user_id = ?").run(
          JSON.stringify(updatedProfile),
          now,
          row.user_id,
        );
        await this.ctx.sandbox.writeTextFile(
          memberInsightRel(chatId, row.user_id),
          `${JSON.stringify(updatedProfile, null, 2)}\n`,
        );

        profilesConsolidated += 1;
        factsPruned += Math.max(0, removedHere);
      }

      return { profilesConsolidated, factsPruned };
    });
  }

  /**
   * Fast zero-AI summary counts for Weekly Owner Digest inside THIS group.
   */
}
