import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { redactSensitiveText } from "../security/pii-redactor.js";
import {
  computeTokenJaccard,
  groupDirRel,
  normalizeVietnameseSearchText,
} from "../shared/text-vector.js";
import type {
  DecisionKind,
  DecisionStatus,
  GroupDecision,
  MemoryRepoContext,
} from "./memory-types.js";

export type { MemoryRepoContext };

/**
 * Extracted Decisions Repository (v16 Strangler Refactor):
 * Manages per-group `group_decisions` table & `DECISIONS.jsonl` mirror.
 */
export class DecisionsRepository {
  constructor(private readonly ctx: MemoryRepoContext) {}

  public async addDecisions(
    chatId: number,
    items: Array<{
      kind?: DecisionKind | undefined;
      summary: string;
      ownerName?: string | undefined;
      dueHint?: string | undefined;
      confidence?: number | undefined;
      createdBy?: string | undefined;
    }>,
  ): Promise<GroupDecision[]> {
    if (items.length === 0) return [];
    return this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      const now = new Date().toISOString();
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const recentExisting = db
        .prepare(
          `SELECT normalized_summary FROM group_decisions
           WHERE created_at >= ? AND status != 'cancelled'`,
        )
        .all(sevenDaysAgo) as Array<{ normalized_summary: string }>;
      const seenNorms = new Set(recentExisting.map((r) => r.normalized_summary));

      const saved: GroupDecision[] = [];
      for (const raw of items) {
        const confidence = raw.confidence ?? 1.0;
        if (confidence < 0.75) continue;

        const cleanSummary = redactSensitiveText(raw.summary.trim().slice(0, 260)).text;
        if (cleanSummary.length < 3) continue;

        const norm = normalizeVietnameseSearchText(cleanSummary);
        if (!norm || seenNorms.has(norm)) continue;
        // Skip exact, substring, or high token-overlap (>= 0.60 Jaccard) duplicates from the last 7 days
        let isNearDup = false;
        for (const existing of seenNorms) {
          if (
            (existing.length >= 12 &&
              norm.length >= 12 &&
              (existing.includes(norm) || norm.includes(existing))) ||
            computeTokenJaccard(existing, norm) >= 0.6
          ) {
            isNearDup = true;
            break;
          }
        }
        if (isNearDup) continue;

        const cleanOwner = redactSensitiveText((raw.ownerName ?? "Cả nhóm").trim().slice(0, 80)).text || "Cả nhóm";
        const cleanDue = raw.dueHint
          ? redactSensitiveText(raw.dueHint.trim().slice(0, 80)).text || undefined
          : undefined;
        const cleanBy = redactSensitiveText((raw.createdBy ?? "AutoProfiler").trim().slice(0, 80)).text || "AutoProfiler";
        const kind: DecisionKind =
          raw.kind === "commitment" || raw.kind === "event" ? raw.kind : "decision";

        const decision: GroupDecision = {
          id: `dec_${crypto.randomBytes(3).toString("hex")}`,
          chatId,
          kind,
          summary: cleanSummary,
          ownerName: cleanOwner,
          ...(cleanDue ? { dueHint: cleanDue } : {}),
          status: "open",
          confidence: Math.min(1, Math.max(0, Number(confidence.toFixed(2)))),
          createdBy: cleanBy,
          createdAt: now,
          updatedAt: now,
        };

        db.prepare(
          `INSERT INTO group_decisions
           (id, kind, summary, normalized_summary, owner_name, due_hint, status, confidence, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          decision.id,
          decision.kind,
          decision.summary,
          norm,
          decision.ownerName,
          decision.dueHint ?? null,
          decision.status,
          decision.confidence,
          decision.createdBy,
          decision.createdAt,
          decision.updatedAt,
        );

        seenNorms.add(norm);
        saved.push(decision);
      }

      if (saved.length > 0) {
        await this.syncDecisionsJsonl(chatId, db);
      }

      return saved;
    });
  }

  public listDecisions(
    chatId: number,
    options?: { status?: DecisionStatus | "all" | undefined; limit?: number | undefined },
  ): GroupDecision[] {
    const db = this.ctx.getDb(chatId);
    const limit = Math.max(1, Math.min(100, options?.limit ?? 30));
    const status = options?.status ?? "open";
    const rows = (
      status === "all"
        ? db
            .prepare(
              `SELECT id, kind, summary, owner_name, due_hint, status, confidence, created_by, created_at, updated_at
               FROM group_decisions
               ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END, created_at DESC
               LIMIT ?`,
            )
            .all(limit)
        : db
            .prepare(
              `SELECT id, kind, summary, owner_name, due_hint, status, confidence, created_by, created_at, updated_at
               FROM group_decisions
               WHERE status = ?
               ORDER BY created_at DESC
               LIMIT ?`,
            )
            .all(status, limit)
    ) as Array<{
      id: string;
      kind: DecisionKind;
      summary: string;
      owner_name: string;
      due_hint: string | null;
      status: DecisionStatus;
      confidence: number;
      created_by: string;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      chatId,
      kind: r.kind,
      summary: r.summary,
      ownerName: r.owner_name,
      ...(r.due_hint ? { dueHint: r.due_hint } : {}),
      status: r.status,
      confidence: r.confidence,
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public async updateDecisionStatus(
    chatId: number,
    decisionId: string,
    status: DecisionStatus,
  ): Promise<GroupDecision | null> {
    const queryId = decisionId.trim().toLowerCase();
    if (!queryId) return null;

    return this.ctx.enqueue(async () => {
      const db = this.ctx.getDb(chatId);
      const allRows = db
        .prepare(
          `SELECT id, kind, summary, owner_name, due_hint, status, confidence, created_by, created_at, updated_at
           FROM group_decisions`,
        )
        .all() as Array<{
        id: string;
        kind: DecisionKind;
        summary: string;
        owner_name: string;
        due_hint: string | null;
        status: DecisionStatus;
        confidence: number;
        created_by: string;
        created_at: string;
        updated_at: string;
      }>;

      const exact = allRows.find((r) => r.id.toLowerCase() === queryId);
      const prefixMatches = exact
        ? [exact]
        : allRows.filter((r) => r.id.toLowerCase().startsWith(queryId));
      if (prefixMatches.length !== 1) return null;

      const target = prefixMatches[0]!;
      const now = new Date().toISOString();
      db.prepare("UPDATE group_decisions SET status = ?, updated_at = ? WHERE id = ?").run(
        status,
        now,
        target.id,
      );
      await this.syncDecisionsJsonl(chatId, db);

      return {
        id: target.id,
        chatId,
        kind: target.kind,
        summary: target.summary,
        ownerName: target.owner_name,
        ...(target.due_hint ? { dueHint: target.due_hint } : {}),
        status,
        confidence: target.confidence,
        createdBy: target.created_by,
        createdAt: target.created_at,
        updatedAt: now,
      };
    });
  }

  private async syncDecisionsJsonl(chatId: number, db: DatabaseSync): Promise<void> {
    const rows = db
      .prepare(
        `SELECT id, kind, summary, owner_name, due_hint, status, confidence, created_by, created_at, updated_at
         FROM group_decisions
         ORDER BY created_at ASC`,
      )
      .all() as Array<{
      id: string;
      kind: DecisionKind;
      summary: string;
      owner_name: string;
      due_hint: string | null;
      status: DecisionStatus;
      confidence: number;
      created_by: string;
      created_at: string;
      updated_at: string;
    }>;

    const lines = rows.map((r) =>
      JSON.stringify({
        id: r.id,
        chatId,
        kind: r.kind,
        summary: r.summary,
        ownerName: r.owner_name,
        ...(r.due_hint ? { dueHint: r.due_hint } : {}),
        status: r.status,
        confidence: r.confidence,
        createdBy: r.created_by,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }),
    );
    await this.ctx.sandbox.writeTextFile(
      `${groupDirRel(chatId)}/DECISIONS.jsonl`,
      lines.length > 0 ? `${lines.join("\n")}\n` : "",
    );
  }

  /**
   * Deduplicates active `knowledge_items` inside THIS group (keeping highest-confidence / newest),
   * marks duplicates as `superseded`, and prunes them from `knowledge_fts`.
   */
}
