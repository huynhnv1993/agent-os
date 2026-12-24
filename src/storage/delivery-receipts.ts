import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import path from "node:path";
import type { SandboxFs } from "../security/sandbox-fs.js";

export interface DeliveryRequest {
  chatId: number; topicId?: number | undefined; userId: number;
  messageId?: number | undefined; requestVersion?: string | undefined;
}
export interface DeliveryReservation { taskId: string; operationKey: string; attemptId: string }
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Each operation opens/closes its own connection; a process restart cannot clear reservations. */
export class DeliveryReceiptStore {
  constructor(private readonly sandbox: SandboxFs) {}

  private async open(): Promise<DatabaseSync> {
    const file = await this.sandbox.resolveSafePath(".bot/delivery_receipts.sqlite");
    await fs.mkdir(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; SAVEPOINT delivery_v1");
      db.exec(`CREATE TABLE IF NOT EXISTS delivery_migrations (version INTEGER PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS delivery_tasks (
          id TEXT PRIMARY KEY, chat_id INTEGER NOT NULL, topic_id INTEGER, actor_id INTEGER NOT NULL,
          request_message_id INTEGER NOT NULL, request_version TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS delivery_receipts (
          operation_key TEXT PRIMARY KEY, task_id TEXT NOT NULL, operation TEXT NOT NULL,
          attempt_id TEXT NOT NULL, lineage_json TEXT NOT NULL, outcome TEXT NOT NULL,
          message_ids_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL);
        INSERT OR IGNORE INTO delivery_migrations VALUES (1); RELEASE delivery_v1;`);
      return db;
    } catch (error) { db.close(); throw error; }
  }

  async reserve(request: DeliveryRequest, operation: string, identity: unknown, lineage: unknown,
    outcome: "pending" | "pending_consent" = "pending"): Promise<DeliveryReservation | null> {
    if (!Number.isSafeInteger(request.messageId) || request.messageId! <= 0) throw new Error("Thiếu message ID để bảo vệ gửi lặp sau restart.");
    const version = request.requestVersion ?? `telegram:${request.messageId}:original`;
    const taskId = digest([request.chatId, request.topicId ?? null, request.userId, request.messageId, version]);
    const operationKey = digest([taskId, operation, identity]);
    const db = await this.open();
    try {
      db.exec("BEGIN IMMEDIATE");
      // Any uncertain send blocks this request, including model-reworded retries.
      const uncertain = db.prepare("SELECT 1 FROM delivery_receipts WHERE task_id=? AND outcome IN ('pending','pending_consent','unknown') LIMIT 1").get(taskId);
      const previous = db.prepare("SELECT 1 FROM delivery_receipts WHERE operation_key=?").get(operationKey);
      if (uncertain || previous) { db.exec("ROLLBACK"); return null; }
      const now = new Date().toISOString(), attemptId = randomUUID();
      db.prepare("INSERT OR IGNORE INTO delivery_tasks VALUES (?,?,?,?,?,?,?)")
        .run(taskId, request.chatId, request.topicId ?? null, request.userId, request.messageId!, version, now);
      db.prepare("INSERT INTO delivery_receipts (operation_key,task_id,operation,attempt_id,lineage_json,outcome,updated_at) VALUES (?,?,?,?,?,?,?)")
        .run(operationKey, taskId, operation, attemptId, JSON.stringify(lineage), outcome, now);
      db.exec("COMMIT");
      return { taskId, operationKey, attemptId };
    } catch (error) { if (db.isTransaction) db.exec("ROLLBACK"); throw error; }
    finally { db.close(); }
  }

  async approveConsent(reservation: DeliveryReservation): Promise<void> {
    const db = await this.open();
    try {
      const result = db.prepare("UPDATE delivery_receipts SET outcome='pending',updated_at=? WHERE operation_key=? AND attempt_id=? AND outcome='pending_consent'")
        .run(new Date().toISOString(), reservation.operationKey, reservation.attemptId);
      if (!result.changes) throw new Error("Consent reservation no longer pending");
    } finally { db.close(); }
  }

  async finish(reservation: DeliveryReservation, outcome: "delivered" | "unknown", messageIds: number[], lineage?: unknown): Promise<void> {
    if (outcome === "delivered" && (!messageIds.length || messageIds.some(id => !Number.isSafeInteger(id) || id <= 0))) {
      throw new Error("Missing confirmed delivery receipt");
    }
    const db = await this.open();
    try {
      const result = db.prepare(`UPDATE delivery_receipts SET outcome=?, message_ids_json=?,
        lineage_json=COALESCE(?,lineage_json), updated_at=? WHERE operation_key=? AND attempt_id=? AND outcome='pending'`)
        .run(outcome, JSON.stringify(messageIds), lineage === undefined ? null : JSON.stringify(lineage), new Date().toISOString(), reservation.operationKey, reservation.attemptId);
      if (!result.changes) throw new Error("Receipt no longer pending");
    } finally { db.close(); }
  }
}
