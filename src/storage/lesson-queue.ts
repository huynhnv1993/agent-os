import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeVietnameseSearchText } from "../shared/text-vector.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import { detectMemoryPoisoning } from "./rag-trust.js";
import { redactSensitiveText } from "../security/pii-redactor.js";

export type LessonStatus = "pending" | "approved" | "rejected";

export interface LessonCandidateRecord {
  id: string;
  triggerUserId: number;
  triggerSpeaker: string;
  userFeedback: string;
  botPrevReply: string;
  proposedLesson: string;
  status: LessonStatus;
  createdAt: string;
  reviewedBy?: string | undefined;
  reviewedAt?: string | undefined;
}

const PROCEDURAL_FEEDBACK_PATTERN =
  /(?:lan\s+sau\s+(?:nho|dung|khong\s+duoc|phai)|dung\s+(?:chen|noi\s+doi|bia|tu\s+y|doan\s+bua|tag|noi\s+dai|nhay\s+vao)|khong\s+duoc\s+(?:chen|noi\s+doi|bia|tu\s+y|tra\s+loi\s+nham)|ai\s+(?:hoi|goi)\s+(?:may|em|bu)|sao\s+(?:lai\s+)?(?:noi\s+doi|bia|nham|chen|tra\s+loi\s+sai)|rut\s+kinh\s+nghiem)/i;

const IMPLICIT_CORRECTION_PATTERN =
  /(?:^(?:nham|sai)\s+roi\b|\b(?:nham\s+roi|sai\s+roi|nhan\s+nham|khong\s+phai\s+(?:cai\s+nay|nguoi\s+nay|vay|the)|hieu\s+sai\s+y|tra\s+loi\s+(?:lac\s+de|sai|nham)|mat\s+kem\s+the|dung\s+tra\s+loi\s+kieu\s+(?:nay|do)|chua\s+hop\s+ly)\b)/i;

const CONSTRUCTIVE_ACTION_PATTERN =
  /(?:\b(?:em|may|bu|bot)\s+(?:nen|can|hay|phai)\s+(?:khoanh|danh\s+dau|chu\s+thich|ve|tao|lap|gui|bo\s+sung|them|sua|truc\s+quan|kem|dung|tra|tim|kiem\s+tra|phan\s+tich|tom\s+tat|ghi|chot)\b|\b(?:nen|can)\s+(?:khoanh|danh\s+dau|chu\s+thich|ve\s+len|tao\s+poll|lap\s+bang|truc\s+quan|kem\s+anh)\b|\b(?:khoanh|danh\s+dau|chu\s+thich)\s+(?:len|vao|tren)\s+(?:anh|hinh|so\s+do|ban\s+ve)\b)/i;

/**
 * Deterministic 0ms detector for behavioral / procedural feedback from Admins/Owners
 * that should be queued as an L1 human-in-the-loop lesson candidate (never auto-mutating RULES.md).
 */
export function detectProceduralFeedbackCue(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 8 || clean.length > 400) return false;
  return PROCEDURAL_FEEDBACK_PATTERN.test(normalizeVietnameseSearchText(clean));
}

/**
 * Deterministic 0ms detector for natural implicit negative/correction feedback when an Admin/Owner
 * replies directly to a bot message (ADR-11.8). Queued strictly as L1 human-in-the-loop in `/lessons`.
 */
export function detectImplicitCorrectionCue(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 6 || clean.length > 350) return false;
  return IMPLICIT_CORRECTION_PATTERN.test(normalizeVietnameseSearchText(clean));
}

/**
 * Deterministic 0ms detector for constructive action feedback
 * (e.g. "Em nên khoanh, đánh dấu trực quan trên hình ảnh") so the bot both executes
 * immediately AND feeds the causal self-improvement loop instead of compiling a broken Q&A.
 */
export function detectConstructiveActionCue(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 8 || clean.length > 400) return false;
  return CONSTRUCTIVE_ACTION_PATTERN.test(normalizeVietnameseSearchText(clean));
}

/**
 * Procedural Mistake-to-Lesson Queue (v9 Package 4 — L1 Human-in-the-Loop):
 * Captures Admin/Owner behavioral corrections into `lesson_candidates` (`pending`),
 * preventing troll poisoning while letting Owner/Admin approve lessons into group RULES.md in 1 tap.
 */
export class LessonQueueStore {
  private readonly memoryDb: GroupMemoryDb;
  private readonly initializedChats = new Set<number>();

  constructor(memoryDb: GroupMemoryDb) {
    this.memoryDb = memoryDb;
  }

  private getDb(chatId: number): DatabaseSync {
    const db = this.memoryDb.getGroupDatabase(chatId);
    if (!this.initializedChats.has(chatId)) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS lesson_candidates (
          id TEXT PRIMARY KEY,
          trigger_user_id INTEGER NOT NULL,
          trigger_speaker TEXT NOT NULL,
          user_feedback TEXT NOT NULL,
          bot_prev_reply TEXT NOT NULL DEFAULT '',
          proposed_lesson TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL,
          reviewed_by TEXT,
          reviewed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_lesson_status ON lesson_candidates(status, created_at DESC);
      `);
      this.initializedChats.add(chatId);
    }
    return db;
  }

  public enqueueCandidate(
    chatId: number,
    input: {
      triggerUserId: number;
      triggerSpeaker: string;
      userFeedback: string;
      botPrevReply?: string | undefined;
      proposedLesson?: string | undefined;
    },
  ): LessonCandidateRecord | null {
    const cleanFeedback = redactSensitiveText(input.userFeedback.trim().slice(0, 320)).text;
    if (cleanFeedback.length < 6) return null;
    if (detectMemoryPoisoning(cleanFeedback).poisoned) return null;

    const proposed = redactSensitiveText(
      (input.proposedLesson?.trim() || `Rút kinh nghiệm từ góp ý của ${input.triggerSpeaker}: ${cleanFeedback}`).slice(
        0,
        260,
      ),
    ).text;
    if (detectMemoryPoisoning(proposed).poisoned) return null;

    const db = this.getDb(chatId);
    // Deduplicate identical recent pending feedback
    const normNew = normalizeVietnameseSearchText(cleanFeedback);
    const recentPending = db
      .prepare("SELECT id, user_feedback FROM lesson_candidates WHERE status = 'pending' ORDER BY created_at DESC LIMIT 10")
      .all() as Array<{ id: string; user_feedback: string }>;
    if (recentPending.some((r) => normalizeVietnameseSearchText(r.user_feedback) === normNew)) {
      return null;
    }

    const id = `ls_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = new Date().toISOString();
    const prevReply = redactSensitiveText((input.botPrevReply ?? "").trim().slice(0, 240)).text;

    db.prepare(
      `INSERT INTO lesson_candidates
       (id, trigger_user_id, trigger_speaker, user_feedback, bot_prev_reply, proposed_lesson, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(id, input.triggerUserId, input.triggerSpeaker, cleanFeedback, prevReply, proposed, now);

    return {
      id,
      triggerUserId: input.triggerUserId,
      triggerSpeaker: input.triggerSpeaker,
      userFeedback: cleanFeedback,
      botPrevReply: prevReply,
      proposedLesson: proposed,
      status: "pending",
      createdAt: now,
    };
  }

  public listPending(chatId: number, limit = 10): LessonCandidateRecord[] {
    const db = this.getDb(chatId);
    const rows = db
      .prepare(
        `SELECT id, trigger_user_id, trigger_speaker, user_feedback, bot_prev_reply,
                proposed_lesson, status, created_at, reviewed_by, reviewed_at
         FROM lesson_candidates
         WHERE status = 'pending'
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(Math.max(1, Math.min(25, limit))) as Array<{
      id: string;
      trigger_user_id: number;
      trigger_speaker: string;
      user_feedback: string;
      bot_prev_reply: string;
      proposed_lesson: string;
      status: LessonStatus;
      created_at: string;
      reviewed_by: string | null;
      reviewed_at: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      triggerUserId: r.trigger_user_id,
      triggerSpeaker: r.trigger_speaker,
      userFeedback: r.user_feedback,
      botPrevReply: r.bot_prev_reply,
      proposedLesson: r.proposed_lesson,
      status: r.status,
      createdAt: r.created_at,
      reviewedBy: r.reviewed_by ?? undefined,
      reviewedAt: r.reviewed_at ?? undefined,
    }));
  }

  public getById(chatId: number, id: string): LessonCandidateRecord | null {
    const db = this.getDb(chatId);
    const r = db
      .prepare(
        `SELECT id, trigger_user_id, trigger_speaker, user_feedback, bot_prev_reply,
                proposed_lesson, status, created_at, reviewed_by, reviewed_at
         FROM lesson_candidates
         WHERE id = ? LIMIT 1`,
      )
      .get(id) as
      | {
          id: string;
          trigger_user_id: number;
          trigger_speaker: string;
          user_feedback: string;
          bot_prev_reply: string;
          proposed_lesson: string;
          status: LessonStatus;
          created_at: string;
          reviewed_by: string | null;
          reviewed_at: string | null;
        }
      | undefined;

    if (!r) return null;
    return {
      id: r.id,
      triggerUserId: r.trigger_user_id,
      triggerSpeaker: r.trigger_speaker,
      userFeedback: r.user_feedback,
      botPrevReply: r.bot_prev_reply,
      proposedLesson: r.proposed_lesson,
      status: r.status,
      createdAt: r.created_at,
      reviewedBy: r.reviewed_by ?? undefined,
      reviewedAt: r.reviewed_at ?? undefined,
    };
  }

  public decide(
    chatId: number,
    id: string,
    decision: "approved" | "rejected",
    reviewerName: string,
  ): LessonCandidateRecord | null {
    const existing = this.getById(chatId, id);
    if (!existing || existing.status !== "pending") return null;

    const db = this.getDb(chatId);
    const now = new Date().toISOString();
    db.prepare(
      "UPDATE lesson_candidates SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?",
    ).run(decision, reviewerName, now, id);

    return {
      ...existing,
      status: decision,
      reviewedBy: reviewerName,
      reviewedAt: now,
    };
  }
}
