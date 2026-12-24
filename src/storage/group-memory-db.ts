import { DecisionsRepository } from "./decisions-repo.js";
import { HybridRagIndex } from "./hybrid-rag-index.js";
import { readKnowledgeCorrections } from "./knowledge-corrections.js";
import { MemberInsightsRepository } from "./member-insights-repo.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { computeMessageSignalScore, redactSensitiveText } from "../security/pii-redactor.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import {
  blobToFloat32,
  computeRecencyMultiplier,
  computeTokenJaccard,
  cosineSimilarityNormalized,
  countMatchedTokens,
  extractMentionedUsernames,
  extractQueryTokens,
  extractRagQueryTokens,
  float32ToBlob,
  groupDirRel,
  memberInsightRel,
  normalizeVietnameseSearchText,
  splitIntoRagChunks,
  toFtsAndQuery,
  toFtsOrQuery,
  VIETNAMESE_RAG_STOPWORDS,
} from "../shared/text-vector.js";
import type {
  BehavioralProfile,
  DecisionKind,
  DecisionStatus,
  GroupDecision,
  HybridRagHit,
  InteractionAnalyticsEvent,
  InteractionKind,
  InteractionRecord,
  KnowledgeItem,
  MemberInsightProfile,
  MemorySearchHit,
  QaHighlight,
  RagChunkRecord,
  RagTargetType,
  StoredMemberInsightRow,
  TemporalFact,
} from "./memory-types.js";
import {
  detectMemoryPoisoning,
  type RagTrustTier,
} from "./rag-trust.js";

export {
  blobToFloat32,
  computeRecencyMultiplier,
  computeTokenJaccard,
  cosineSimilarityNormalized,
  countMatchedTokens,
  extractMentionedUsernames,
  extractQueryTokens,
  extractRagQueryTokens,
  float32ToBlob,
  groupDirRel,
  memberInsightRel,
  normalizeVietnameseSearchText,
  splitIntoRagChunks,
  toFtsAndQuery,
  toFtsOrQuery,
  VIETNAMESE_RAG_STOPWORDS,
};
export type {
  BehavioralProfile,
  DecisionKind,
  DecisionStatus,
  GroupDecision,
  HybridRagHit,
  InteractionAnalyticsEvent,
  InteractionKind,
  InteractionRecord,
  KnowledgeItem,
  MemberInsightProfile,
  MemorySearchHit,
  QaHighlight,
  RagChunkRecord,
  RagTargetType,
  StoredMemberInsightRow,
  TemporalFact,
};

interface InteractionInput {
  chatId: number;
  userId: number;
  speaker: string;
  kind: InteractionKind;
  question: string;
  answer?: string | undefined;
  tools?: string[] | undefined;
  replyToUserId?: number | undefined;
  mentionedUsers?: string[] | undefined;
  createdAt?: string | undefined;
  minSignalThreshold?: number | undefined;
}

/**
 * Per-group Hybrid Storage Engine:
 * - Append-only monthly JSONL (`interactions-YYYY-MM.jsonl`) as durable source of truth & exportable dataset
 * - Node 24 built-in `node:sqlite` (`memory.sqlite`, WAL mode + FTS5 + BM25) for <2ms multi-dimensional search
 * Physical isolation: every Telegram group gets its own SQLite DB file & folder.
 */
export class GroupMemoryDb {
  private readonly sandbox: SandboxFs;
  private readonly isGroupAllowed: (chatId: number) => boolean;
  private readonly dbs = new Map<number, DatabaseSync>();
  private writeChain: Promise<void> = Promise.resolve();
  private readonly decisionsRepo: DecisionsRepository;
  private readonly memberInsightsRepo: MemberInsightsRepository;
  private readonly hybridRagIndex: HybridRagIndex;

  constructor(sandbox: SandboxFs, options?: { isGroupAllowed?: (chatId: number) => boolean }) {
    this.sandbox = sandbox;
    this.isGroupAllowed = options?.isGroupAllowed ?? (() => true);
    const repoCtx = {
      sandbox,
      getDb: (cid: number) => this.getDb(cid),
      enqueue: <T>(t: () => Promise<T>) => this.enqueue(t),
      persistKnowledgeItems: (cid: number, items: Parameters<GroupMemoryDb["addKnowledgeItems"]>[1]) =>
        this.persistKnowledgeItems(cid, items),
    };
    this.decisionsRepo = new DecisionsRepository(repoCtx);
    this.memberInsightsRepo = new MemberInsightsRepository(repoCtx);
    this.hybridRagIndex = new HybridRagIndex(repoCtx);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private getDb(chatId: number): DatabaseSync {
    if (!this.isGroupAllowed(chatId)) throw new Error("Group processing is disabled by configuration.");
    const existing = this.dbs.get(chatId);
    if (existing) return existing;

    const absDir = path.join(this.sandbox.rootDir, groupDirRel(chatId));
    fs.mkdirSync(absDir, { recursive: true });
    const dbPath = path.join(absDir, "memory.sqlite");
    const db = new DatabaseSync(dbPath);

    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS interactions (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL,
        speaker TEXT NOT NULL,
        kind TEXT NOT NULL,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        tools_json TEXT NOT NULL,
        signal_score REAL NOT NULL,
        search_text TEXT NOT NULL,
        redacted INTEGER NOT NULL DEFAULT 0,
        reply_to_user_id INTEGER,
        mentioned_users_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_interactions_user_seq
        ON interactions(user_id, seq);

      CREATE INDEX IF NOT EXISTS idx_interactions_kind_created
        ON interactions(kind, created_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS interactions_fts USING fts5(
        id UNINDEXED,
        speaker,
        search_text,
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TABLE IF NOT EXISTS member_insights (
        user_id INTEGER PRIMARY KEY,
        display_name TEXT NOT NULL,
        opt_out INTEGER NOT NULL DEFAULT 0,
        profile_json TEXT,
        last_analyzed_id TEXT,
        last_analyzed_seq INTEGER NOT NULL DEFAULT 0,
        last_analyzed_at TEXT,
        total_analyzed INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS knowledge_items (
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL,
        question_pattern TEXT NOT NULL,
        distilled_answer TEXT NOT NULL,
        source_user_id INTEGER NOT NULL,
        confidence REAL NOT NULL,
        valid_from TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        search_text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
        id UNINDEXED,
        topic,
        search_text,
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TABLE IF NOT EXISTS group_decisions (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        normalized_summary TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        due_hint TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        confidence REAL NOT NULL DEFAULT 1.0,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_group_decisions_status_created
        ON group_decisions(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS rag_embeddings (
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        model TEXT NOT NULL,
        dims INTEGER NOT NULL,
        vec BLOB NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (target_type, target_id)
      );

      CREATE INDEX IF NOT EXISTS idx_rag_embeddings_type_model
        ON rag_embeddings(target_type, model);

      CREATE TABLE IF NOT EXISTS rag_chunks (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL,
        source_ref TEXT NOT NULL,
        title TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        search_text TEXT NOT NULL,
        uploaded_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rag_chunks_source
        ON rag_chunks(source_type, created_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS rag_chunks_fts USING fts5(
        id UNINDEXED,
        title,
        search_text,
        tokenize='unicode61 remove_diacritics 2'
      );
    `);

    this.ensureSchemaMigrations(db);

    this.dbs.set(chatId, db);
    return db;
  }

  private ensureSchemaMigrations(db: DatabaseSync): void {
    const cols = new Set(
      (db.prepare("PRAGMA table_info(interactions)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!cols.has("reply_to_user_id")) {
      db.exec("ALTER TABLE interactions ADD COLUMN reply_to_user_id INTEGER");
    }
    if (!cols.has("mentioned_users_json")) {
      db.exec("ALTER TABLE interactions ADD COLUMN mentioned_users_json TEXT NOT NULL DEFAULT '[]'");
    }
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_interactions_reply_pair ON interactions(user_id, reply_to_user_id)",
    );

    const kbCols = new Set(
      (db.prepare("PRAGMA table_info(knowledge_items)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!kbCols.has("keywords_json")) {
      db.exec("ALTER TABLE knowledge_items ADD COLUMN keywords_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!kbCols.has("trust_tier")) {
      db.exec("ALTER TABLE knowledge_items ADD COLUMN trust_tier TEXT NOT NULL DEFAULT 'inferred'");
    }
    if (!kbCols.has("valid_until")) {
      db.exec("ALTER TABLE knowledge_items ADD COLUMN valid_until TEXT");
    }
    if (!kbCols.has("supersedes_id")) {
      db.exec("ALTER TABLE knowledge_items ADD COLUMN supersedes_id TEXT");
    }
  }

  /**
   * Exposes the per-group WAL SQLite connection for cohesive v9 companion stores
   * (`EntityGraphStore`, `MediaMemoryStore`, `LessonQueueStore`) without extra file handles.
   */
  public getGroupDatabase(chatId: number): DatabaseSync {
    return this.getDb(chatId);
  }

  /**
   * Checkpoints WAL files across all currently open per-group SQLite databases
   * (prevents unbounded `memory.sqlite-wal` growth across long uptimes).
   */
  public checkpointAll(mode: "PASSIVE" | "TRUNCATE" = "PASSIVE"): number {
    let count = 0;
    for (const db of this.dbs.values()) {
      try {
        db.exec(`PRAGMA wal_checkpoint(${mode});`);
        count += 1;
      } catch {
        // Ignore transient busy checkpoint
      }
    }
    return count;
  }

  public closeAll(): void {
    for (const db of this.dbs.values()) {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        // Ignore busy checkpoint on shutdown
      }
      try {
        db.close();
      } catch {
        // Ignore already closed DBs
      }
    }
    this.dbs.clear();
  }

  /**
   * Dual-writes a redacted Q&A turn or high-signal group message to BOTH:
   * 1) `.bot/groups/<chatId>/interactions-YYYY-MM.jsonl` (source of truth)
   * 2) `.bot/groups/<chatId>/memory.sqlite` (indexed + FTS5)
   * Returns null if a passive message falls below signal threshold or user opted out.
   */
  public async recordInteraction(input: InteractionInput): Promise<InteractionRecord | null> {
    const record = this.prepareInteraction(input);
    if (!record) return null;
    const [saved] = await this.appendInteractions(input.chatId, [record]);
    return saved ?? null;
  }

  /**
   * MTProto pages arrive in chronological order. Keep each journal append within
   * one month and release the writer between chunks, even on large /sync runs.
   */
  public async recordHistorySignals(
    chatId: number,
    messages: readonly Pick<InteractionInput, "userId" | "speaker" | "question" | "createdAt">[],
  ): Promise<InteractionRecord[]> {
    const saved: InteractionRecord[] = [];
    let batch: InteractionRecord[] = [];
    for (const message of messages) {
      const record = this.prepareInteraction({ ...message, chatId, kind: "signal_msg", minSignalThreshold: 0.15 });
      if (!record) continue;
      if (batch.length >= 100 || (batch[0] && batch[0].createdAt.slice(0, 7) !== record.createdAt.slice(0, 7))) {
        saved.push(...await this.appendInteractions(chatId, batch));
        batch = [];
      }
      batch.push(record);
    }
    if (batch.length) saved.push(...await this.appendInteractions(chatId, batch));
    return saved;
  }

  private prepareInteraction(input: InteractionInput): InteractionRecord | null {
    if (!Number.isSafeInteger(input.userId) || input.userId <= 0) return null;

    const signalScore = computeMessageSignalScore(input.question, input.kind);
    const threshold = input.minSignalThreshold ?? 0.45;
    if (input.kind === "signal_msg" && signalScore < threshold) {
      return null;
    }

    const qRed = redactSensitiveText(input.question.trim().slice(0, 2000));
    const aRed = redactSensitiveText((input.answer ?? "").trim().slice(0, 3000));
    if (!qRed.text) return null;

    const cleanReplyTo =
      typeof input.replyToUserId === "number" &&
      Number.isSafeInteger(input.replyToUserId) &&
      input.replyToUserId > 0 &&
      input.replyToUserId !== input.userId
        ? input.replyToUserId
        : undefined;
    const cleanMentions = Array.from(
      new Set(
        (input.mentionedUsers ?? [])
          .map((u) => u.trim().replace(/^@/, "").toLowerCase())
          .filter((u) => u.length >= 2 && u.length <= 32),
      ),
    ).slice(0, 10);

    const createdAt = input.createdAt ?? new Date().toISOString();
    const record: InteractionRecord = {
      id: `int_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      chatId: input.chatId,
      userId: input.userId,
      speaker: input.speaker.trim() || String(input.userId),
      kind: input.kind,
      question: qRed.text,
      answer: aRed.text,
      tools: (input.tools ?? []).slice(0, 10),
      signalScore,
      redacted: qRed.redacted || aRed.redacted,
      ...(cleanReplyTo !== undefined ? { replyToUserId: cleanReplyTo } : {}),
      ...(cleanMentions.length > 0 ? { mentionedUsers: cleanMentions } : {}),
      createdAt,
    };

    return record;
  }

  private appendInteractions(chatId: number, records: InteractionRecord[]): Promise<InteractionRecord[]> {
    return this.enqueue(async () => {
      const db = this.getDb(chatId);
      const optOut = db.prepare("SELECT opt_out FROM member_insights WHERE user_id = ?");
      const allowed = records.filter(record => optOut.get(record.userId)?.opt_out !== 1);
      if (!allowed.length) return [];

      // The monthly journal remains the durable source for rebuildFromJsonl.
      const jsonlRel = `${groupDirRel(chatId)}/interactions-${allowed[0]!.createdAt.slice(0, 7)}.jsonl`;
      await this.sandbox.appendTextFile(jsonlRel, allowed.map(row => JSON.stringify(row)).join("\n") + "\n");

      // Never hold a SQLite transaction across async file I/O.
      db.exec("SAVEPOINT interaction_batch");
      try {
        for (const record of allowed) this.insertInteractionRow(db, record);
        db.exec("RELEASE interaction_batch");
      } catch (error) {
        db.exec("ROLLBACK TO interaction_batch; RELEASE interaction_batch");
        throw error;
      }
      return allowed;
    });
  }

  private insertInteractionRow(db: DatabaseSync, record: InteractionRecord): void {
    const searchText = normalizeVietnameseSearchText(
      `${record.speaker} ${record.question} ${record.answer} ${record.tools.join(" ")}`,
    );

    const replyToVal =
      typeof record.replyToUserId === "number" &&
      Number.isSafeInteger(record.replyToUserId) &&
      record.replyToUserId > 0
        ? record.replyToUserId
        : null;
    const mentionsJson = JSON.stringify(
      Array.isArray(record.mentionedUsers) ? record.mentionedUsers.slice(0, 10) : [],
    );

    const info = db
      .prepare(
        `INSERT OR IGNORE INTO interactions
         (id, user_id, speaker, kind, question, answer, tools_json, signal_score, search_text, redacted, reply_to_user_id, mentioned_users_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.userId,
        record.speaker,
        record.kind,
        record.question,
        record.answer,
        JSON.stringify(record.tools),
        record.signalScore,
        searchText,
        record.redacted ? 1 : 0,
        replyToVal,
        mentionsJson,
        record.createdAt,
      );

    if (Number(info.changes) > 0) {
      db.prepare("INSERT INTO interactions_fts (id, speaker, search_text) VALUES (?, ?, ?)").run(
        record.id,
        record.speaker,
        searchText,
      );
    }
  }

  /**
   * Reconstructs the SQLite FTS5 index from durable monthly `interactions-*.jsonl` files.
   */
  public async rebuildFromJsonl(chatId: number): Promise<number> {
    return this.enqueue(async () => {
      const dir = groupDirRel(chatId);
      if (!(await this.sandbox.exists(dir))) return 0;

      const db = this.getDb(chatId);
      db.exec("DELETE FROM interactions; DELETE FROM interactions_fts;");

      const entries = await this.sandbox.listDir(dir, { includeHidden: true });
      const jsonlFiles = entries
        .filter((e) => e.type === "file" && /^interactions-\d{4}-\d{2}\.jsonl$/.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name));

      let count = 0;
      for (const file of jsonlFiles) {
        const raw = await this.sandbox.readTextFile(file.relativePath);
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const rec = JSON.parse(line) as InteractionRecord;
            if (rec && rec.id && typeof rec.userId === "number") {
              this.insertInteractionRow(db, rec);
              count += 1;
            }
          } catch {
            // Skip corrupted JSONL line
          }
        }
      }
      return count;
    });
  }

  /**
   * Fast <2ms FTS5 + BM25 search across BOTH distilled knowledge_items AND raw interactions
   * strictly inside `chatId`.
   */
  public search(
    chatId: number,
    query: string,
    options?: { userId?: number | undefined; limit?: number | undefined },
  ): MemorySearchHit[] {
    const tokens = extractQueryTokens(query);
    if (tokens.length === 0) return [];

    const andQuery = toFtsAndQuery(tokens);
    const orQuery = tokens.length >= 3 ? toFtsOrQuery(tokens) : null;
    const minRelaxedMatches = Math.max(2, Math.ceil(tokens.length * 0.6));

    const limit = Math.max(1, Math.min(20, options?.limit ?? 8));
    const db = this.getDb(chatId);
    const hits: MemorySearchHit[] = [];
    const corrections = readKnowledgeCorrections(db);

    // 1. Search distilled Knowledge Base first (highest precision)
    if (options?.userId === undefined) {
      const kbSql = `SELECT k.id, k.topic, k.question_pattern, k.distilled_answer, k.valid_from, k.search_text, bm25(knowledge_fts) AS rank
             FROM knowledge_fts
             JOIN knowledge_items k ON k.id = knowledge_fts.id
             WHERE knowledge_fts MATCH ? AND k.status = 'active'
             ORDER BY rank ASC
             LIMIT ?`;
      type KbRow = {
        id: string;
        topic: string;
        question_pattern: string;
        distilled_answer: string;
        valid_from: string;
        search_text: string;
        rank: number;
      };
      try {
        let kbRows = db.prepare(kbSql).all(andQuery, Math.min(4, limit)) as KbRow[];
        if (kbRows.length === 0 && orQuery) {
          const candidates = db.prepare(kbSql).all(orQuery, Math.min(12, limit * 3)) as KbRow[];
          kbRows = candidates
            .filter((r) => countMatchedTokens(r.search_text, tokens) >= minRelaxedMatches)
            .slice(0, Math.min(4, limit));
        }

        for (const r of kbRows) {
          hits.push({
            source: "knowledge",
            id: r.id,
            timestamp: r.valid_from,
            speaker: `KB:${r.topic}`,
            text: `${r.question_pattern} → ${r.distilled_answer}`.slice(0, 320),
            score: Math.abs(Number(r.rank) || 0) + 10,
          });
        }
      } catch {
        // Ignore FTS syntax edge cases
      }
    }

    // 2. Search interactions (Q&A + high-signal group messages)
    try {
      const sql =
        options?.userId !== undefined
          ? `SELECT i.id, i.speaker, i.kind, i.question, i.answer, i.created_at, i.search_text, bm25(interactions_fts) AS rank
             FROM interactions_fts
             JOIN interactions i ON i.id = interactions_fts.id
             WHERE interactions_fts MATCH ? AND i.user_id = ?
             ORDER BY rank ASC, i.seq DESC
             LIMIT ?`
          : `SELECT i.id, i.speaker, i.kind, i.question, i.answer, i.created_at, i.search_text, bm25(interactions_fts) AS rank
             FROM interactions_fts
             JOIN interactions i ON i.id = interactions_fts.id
             WHERE interactions_fts MATCH ?
             ORDER BY rank ASC, i.seq DESC
             LIMIT ?`;

      type InteractionHitRow = {
        id: string;
        speaker: string;
        kind: string;
        question: string;
        answer: string;
        created_at: string;
        search_text: string;
        rank: number;
      };

      const runQuery = (q: string, lim: number): InteractionHitRow[] =>
        (options?.userId !== undefined
          ? db.prepare(sql).all(q, options.userId, lim)
          : db.prepare(sql).all(q, lim)) as InteractionHitRow[];

      let rows = runQuery(andQuery, limit);
      if (rows.length === 0 && orQuery) {
        const candidates = runQuery(orQuery, Math.min(30, limit * 4));
        rows = candidates
          .filter((r) => countMatchedTokens(r.search_text, tokens) >= minRelaxedMatches)
          .slice(0, limit);
      }

      for (const r of rows) {
        // Filter before excerpting, so a trailing condition cannot hide the old claim.
        const safeQuestion = corrections.filterText(r.question);
        const safeAnswer = corrections.filterText(r.answer);
        const combined =
          r.kind === "qa" && r.answer
            ? `Hỏi: ${safeQuestion.slice(0, 140)} | Đáp: ${safeAnswer.slice(0, 160)}`
            : safeQuestion.slice(0, 300);
        hits.push({
          source: "interaction",
          id: r.id,
          timestamp: r.created_at.replace("T", " ").slice(0, 16),
          speaker: r.speaker,
          text: combined,
          score: Math.abs(Number(r.rank) || 0),
        });
      }
    } catch {
      // Ignore FTS syntax edge cases
    }

    return hits.slice(0, limit);
  }

  public getMemberInsight(chatId: number, userId: number): StoredMemberInsightRow { return this.memberInsightsRepo.getMemberInsight(chatId, userId); }
  public getMemberStats(chatId: number, userId: number) { return this.memberInsightsRepo.getMemberStats(chatId, userId); }
  public getUnanalyzedInteractions(chatId: number, userId: number, limit = 60) { return this.memberInsightsRepo.getUnanalyzedInteractions(chatId, userId, limit); }
  public listUsersWithNewInteractions(chatId: number, minNewCount = 1): number[] { return this.memberInsightsRepo.listUsersWithNewInteractions(chatId, minNewCount); }
  public saveMemberInsight(chatId: number, userId: number, profile: MemberInsightProfile, watermark: Parameters<MemberInsightsRepository["saveMemberInsight"]>[3]) { return this.memberInsightsRepo.saveMemberInsight(chatId, userId, profile, watermark); }
  public setMemberOptOut(chatId: number, userId: number, displayName: string, optOut: boolean) { return this.memberInsightsRepo.setMemberOptOut(chatId, userId, displayName, optOut); }
  public clearMemberInsight(chatId: number, userId: number) { return this.memberInsightsRepo.clearMemberInsight(chatId, userId); }
  public async addKnowledgeItems(
    chatId: number,
    items: Array<{
      topic: string;
      questionPattern: string;
      distilledAnswer: string;
      keywords?: string[] | undefined;
      sourceUserId: number;
      confidence: number;
      trustTier?: RagTrustTier | undefined;
      supersedesId?: string | undefined;
    }>,
  ): Promise<KnowledgeItem[]> {
    if (items.length === 0) return [];
    return this.enqueue(async () => {
      const db = this.getDb(chatId);
      db.exec("SAVEPOINT knowledge_admission");
      try {
        const saved = this.persistKnowledgeItems(chatId, items);
        db.exec("RELEASE knowledge_admission");
        return saved;
      } catch (error) {
        db.exec("ROLLBACK TO knowledge_admission; RELEASE knowledge_admission");
        throw error;
      }
    });
  }

  /** Shared by ordinary admission and atomic correction; never enqueues recursively. */
  private persistKnowledgeItems(
    chatId: number,
    items: Parameters<GroupMemoryDb["addKnowledgeItems"]>[1],
  ): KnowledgeItem[] {
      const db = this.getDb(chatId);
      const corrections = readKnowledgeCorrections(db);
      const saved: KnowledgeItem[] = [];
      const today = new Date().toISOString().slice(0, 10);
      const now = new Date().toISOString();

      const existingActiveKb = db
        .prepare("SELECT search_text FROM knowledge_items WHERE status = 'active'")
        .all() as Array<{ search_text: string }>;
      const activeSearchTexts = existingActiveKb.map((r) => r.search_text);

      for (const raw of items) {
        if (raw.confidence < 0.7) continue;
        const trustTier: RagTrustTier = raw.trustTier ?? "inferred";
        // Hard Trust Firewall: external bots NEVER write persistent knowledge items
        if (trustTier === "external_bot") continue;

        const topic = raw.topic.trim().slice(0, 95);
        const qPat = redactSensitiveText(raw.questionPattern.trim().slice(0, 300)).text;
        const ans = redactSensitiveText(raw.distilledAnswer.trim().slice(0, 600)).text;
        // Background distillation must not restore an explicitly corrected claim.
        // A new explicit correction can restore a value through its predecessor link.
        if (!raw.supersedesId && corrections.containsRetiredClaim(redactSensitiveText(raw.distilledAnswer).text, raw.sourceUserId)) continue;
        if (detectMemoryPoisoning(`${topic} ${qPat} ${ans}`).poisoned) {
          continue;
        }
        const keywords = Array.from(
          new Set(
            (raw.keywords ?? [])
              .map((k) => redactSensitiveText(k.trim().slice(0, 60)).text)
              .filter(Boolean),
          ),
        ).slice(0, 8);
        if (!topic || !qPat || !ans) continue;

        const searchText = normalizeVietnameseSearchText(
          `${topic} ${qPat} ${ans} ${keywords.join(" ")}`,
        );

        // Semantic token-overlap deduplication against existing active KB items (skip for explicit corrections)
        if (!raw.supersedesId) {
          const isDupKb = activeSearchTexts.some(
            (prev) => prev === searchText || computeTokenJaccard(prev, searchText) >= 0.62,
          );
          if (isDupKb) continue;
        }

        const item: KnowledgeItem = {
          id: `kb_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
          topic,
          questionPattern: qPat,
          distilledAnswer: ans,
          ...(keywords.length > 0 ? { keywords } : {}),
          sourceUserId: raw.sourceUserId,
          confidence: Math.min(1, Math.max(0, Number(raw.confidence.toFixed(2)))),
          validFrom: today,
          status: "active",
          createdAt: now,
        };
        activeSearchTexts.push(searchText);
        db.prepare(
          `INSERT INTO knowledge_items
           (id, topic, question_pattern, distilled_answer, keywords_json, source_user_id, confidence, valid_from, status, search_text, created_at, trust_tier, valid_until, supersedes_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        ).run(
          item.id,
          item.topic,
          item.questionPattern,
          item.distilledAnswer,
          JSON.stringify(keywords),
          item.sourceUserId,
          item.confidence,
          item.validFrom,
          item.status,
          searchText,
          item.createdAt,
          trustTier,
          raw.supersedesId ?? null,
        );
        db.prepare("INSERT INTO knowledge_fts (id, topic, search_text) VALUES (?, ?, ?)").run(
          item.id,
          item.topic,
          searchText,
        );

        // ADR-11.6: SQLite `memory.sqlite` is the Single Source of Truth (no drift-prone append-only KNOWLEDGE_BASE.jsonl)
        saved.push(item);
      }

      return saved;
  }

  public listAllInteractions(chatId: number, limit = 5000): InteractionRecord[] {
    const db = this.getDb(chatId);
    const rows = db
      .prepare(
        `SELECT id, user_id, speaker, kind, question, answer, tools_json, signal_score, redacted, created_at
         FROM interactions ORDER BY seq ASC LIMIT ?`,
      )
      .all(limit) as Array<{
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

  public filterHistoricalEvidence(chatId: number, text: string): string {
    return readKnowledgeCorrections(this.getDb(chatId)).filterText(text);
  }

  public getHistoricalEvidenceFilter(chatId: number): (text: string, sourceUserId?: number) => string {
    return readKnowledgeCorrections(this.getDb(chatId)).filterText;
  }

  public listAllKnowledge(chatId: number): KnowledgeItem[] {
    const db = this.getDb(chatId);
    const rows = db
      .prepare(
        `SELECT id, topic, question_pattern, distilled_answer, source_user_id, confidence, valid_from, status, created_at
         FROM knowledge_items WHERE status = 'active' ORDER BY created_at DESC`,
      )
      .all() as Array<{
      id: string;
      topic: string;
      question_pattern: string;
      distilled_answer: string;
      source_user_id: number;
      confidence: number;
      valid_from: string;
      status: "active" | "superseded";
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      topic: r.topic,
      questionPattern: r.question_pattern,
      distilledAnswer: r.distilled_answer,
      sourceUserId: r.source_user_id,
      confidence: r.confidence,
      validFrom: r.valid_from,
      status: r.status,
      createdAt: r.created_at,
    }));
  }

  public listAllMemberInsights(chatId: number): MemberInsightProfile[] {
    const db = this.getDb(chatId);
    const rows = db
      .prepare("SELECT profile_json FROM member_insights WHERE opt_out = 0 AND profile_json IS NOT NULL")
      .all() as Array<{ profile_json: string }>;

    const result: MemberInsightProfile[] = [];
    for (const r of rows) {
      try {
        result.push(JSON.parse(r.profile_json) as MemberInsightProfile);
      } catch {
        // ignore invalid json
      }
    }
    return result;
  }

  /**
   * Returns the most recent redacted interactions (Q&A + high-signal group messages)
   * of a single member inside THIS group, ordered chronologically for inspection/analysis.
   */
  public getRecentMemberInteractions(
    chatId: number,
    userId: number,
    limit = 20,
  ): InteractionRecord[] {
    const db = this.getDb(chatId);
    const capped = Math.max(1, Math.min(50, limit));
    const rows = db
      .prepare(
        `SELECT id, user_id, speaker, kind, question, answer, tools_json, signal_score, redacted, created_at
         FROM interactions
         WHERE user_id = ?
         ORDER BY seq DESC
         LIMIT ?`,
      )
      .all(userId, capped) as Array<{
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

    return rows.reverse().map((r) => ({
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

  /**
   * Lists distinct speakers recorded inside THIS group's SQLite DB (useful when resolving targets from backfilled transcripts).
   */
  public listRecordedSpeakers(
    chatId: number,
  ): Array<{ userId: number; speaker: string; interactionCount: number }> {
    const db = this.getDb(chatId);
    const rows = db
      .prepare(
        `SELECT user_id, MAX(speaker) AS speaker, COUNT(*) AS cnt
         FROM interactions
         GROUP BY user_id
         ORDER BY cnt DESC
         LIMIT 200`,
      )
      .all() as Array<{ user_id: number; speaker: string; cnt: number }>;

    return rows.map((r) => ({
      userId: r.user_id,
      speaker: r.speaker,
      interactionCount: Number(r.cnt),
    }));
  }

  /**
   * Idempotently backfills historical `.bot/groups/<chatId>/transcript-YYYY-MM-DD.jsonl` files
   * into both `interactions-YYYY-MM.jsonl` and `memory.sqlite` (with PII redaction & signal filtering).
   * Safe to run multiple times: uses deterministic SHA-1 IDs to prevent any duplicates.
   */
  public async backfillFromTranscripts(chatId: number): Promise<{
    chatId: number;
    scanned: number;
    imported: number;
    skippedNoise: number;
    skippedDuplicate: number;
  }> {
    return this.enqueue(async () => {
      const dir = groupDirRel(chatId);
      const summary = {
        chatId,
        scanned: 0,
        imported: 0,
        skippedNoise: 0,
        skippedDuplicate: 0,
      };
      if (!(await this.sandbox.exists(dir))) return summary;

      const entries = await this.sandbox.listDir(dir, { includeHidden: true });
      const transcriptFiles = entries
        .filter((e) => e.type === "file" && /^transcript-\d{4}-\d{2}-\d{2}\.jsonl$/.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name));

      if (transcriptFiles.length === 0) return summary;

      const db = this.getDb(chatId);
      const existsStmt = db.prepare("SELECT 1 AS ok FROM interactions WHERE id = ?");
      const optOutStmt = db.prepare("SELECT opt_out FROM member_insights WHERE user_id = ?");

      for (const file of transcriptFiles) {
        const raw = await this.sandbox.readTextFile(file.relativePath);
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          let parsed: {
            timestamp?: string;
            userId?: number;
            speaker?: string;
            kind?: string;
            content?: string;
          };
          try {
            parsed = JSON.parse(line) as typeof parsed;
          } catch {
            continue;
          }
          summary.scanned += 1;

          const userId = parsed.userId;
          const content = (parsed.content ?? "").trim();
          const speaker = (parsed.speaker ?? "").trim();
          if (
            typeof userId !== "number" ||
            !Number.isSafeInteger(userId) ||
            userId <= 0 ||
            !content ||
            content.startsWith("/") ||
            parsed.kind !== "text" ||
            /\[BOT\]/i.test(speaker)
          ) {
            summary.skippedNoise += 1;
            continue;
          }

          const signalScore = computeMessageSignalScore(content, "signal_msg");
          if (signalScore < 0.45) {
            summary.skippedNoise += 1;
            continue;
          }

          const optRow = optOutStmt.get(userId) as { opt_out?: number } | undefined;
          if (optRow?.opt_out === 1) {
            summary.skippedNoise += 1;
            continue;
          }

          const red = redactSensitiveText(content.slice(0, 2000));
          if (!red.text) {
            summary.skippedNoise += 1;
            continue;
          }

          const createdAt =
            typeof parsed.timestamp === "string" && /^\d{4}-\d{2}-\d{2}T/.test(parsed.timestamp)
              ? parsed.timestamp
              : new Date().toISOString();

          const detHash = crypto
            .createHash("sha1")
            .update(`${chatId}|${createdAt}|${userId}|${red.text}`)
            .digest("hex")
            .slice(0, 16);
          const id = `tr_${detHash}`;

          const already = existsStmt.get(id) as { ok?: number } | undefined;
          if (already?.ok === 1) {
            summary.skippedDuplicate += 1;
            continue;
          }

          const record: InteractionRecord = {
            id,
            chatId,
            userId,
            speaker: speaker || String(userId),
            kind: "signal_msg",
            question: red.text,
            answer: "",
            tools: [],
            signalScore,
            redacted: red.redacted,
            createdAt,
          };

          const monthKey = createdAt.slice(0, 7);
          const jsonlRel = `${dir}/interactions-${monthKey}.jsonl`;
          await this.sandbox.appendTextFile(jsonlRel, `${JSON.stringify(record)}\n`);
          this.insertInteractionRow(db, record);
          summary.imported += 1;
        }
      }

      return summary;
    });
  }

  /**
   * Lists all known group chat IDs that have a per-group folder under `.bot/groups/`.
   */
  public async listKnownGroupIds(): Promise<number[]> {
    if (!(await this.sandbox.exists(".bot/groups"))) return [];
    const entries = await this.sandbox.listDir(".bot/groups", { includeHidden: true });
    const ids: number[] = [];
    for (const entry of entries) {
      if (entry.type !== "dir") continue;
      const numericStr = entry.name.startsWith("m") ? `-${entry.name.slice(1)}` : entry.name;
      const chatId = Number(numericStr);
      if (Number.isSafeInteger(chatId) && this.isGroupAllowed(chatId)) {
        ids.push(chatId);
      }
    }
    return ids;
  }

  /**
   * Discovers all per-group directories under `.bot/groups/` and backfills historical transcripts.
   */
  public async backfillAllGroups(): Promise<
    Array<{
      chatId: number;
      scanned: number;
      imported: number;
      skippedNoise: number;
      skippedDuplicate: number;
    }>
  > {
    const groupIds = await this.listKnownGroupIds();
    const results = [];
    for (const chatId of groupIds) {
      results.push(await this.backfillFromTranscripts(chatId));
    }
    return results;
  }

  /**
   * Formats a compact (~450 char max) prompt hint for a single member inside THIS group.
   * Only injects facts with confidence >= 0.7 and respects opt_out.
   */
  public formatMemberInsightForPrompt(chatId: number, userId: number): string | undefined {
    const stored = this.getMemberInsight(chatId, userId);
    if (stored.optOut || !stored.profile) return undefined;

    const p = stored.profile;
    const activeFacts = p.temporalFacts
      .filter((f) => f.status === "active" && f.confidence >= 0.7)
      .slice(-4)
      .map((f) => f.fact);

    const parts: string[] = [
      `Phong cách: ${p.communicationStyle.tone}; độ dài hợp gu: ${p.communicationStyle.preferredLength}; xưng hô: ${p.communicationStyle.addressing}.`,
    ];
    if (p.interests.length > 0) {
      parts.push(`Quan tâm: ${p.interests.slice(0, 5).join(", ")}.`);
    }
    if (activeFacts.length > 0) {
      parts.push(`Ghi nhận gần đây: ${activeFacts.join("; ")}.`);
    }
    const summary = parts.join(" ");
    return summary.slice(0, 480);
  }

  /**
   * Fast (<2ms, zero AI cost) pre-fetch from THIS group's distilled `knowledge_items` (FTS5 + BM25)
   * for step-1 prompt injection. Only returns high-confidence (>= 0.75) active items, capped <= 600 chars.
   */
  public searchKnowledgeForPrompt(chatId: number, query: string, limit = 2): string | undefined {
    const tokens = extractRagQueryTokens(query);
    if (tokens.length < 2) return undefined;

    const cappedLimit = Math.max(1, Math.min(4, limit));
    const andQuery = toFtsAndQuery(tokens);
    const orQuery = tokens.length >= 3 ? toFtsOrQuery(tokens) : null;
    const minRelaxedMatches = Math.max(2, Math.ceil(tokens.length * 0.65));

    const db = this.getDb(chatId);
    const sql = `SELECT k.topic, k.question_pattern, k.distilled_answer, k.valid_from, k.search_text, bm25(knowledge_fts) AS rank
       FROM knowledge_fts
       JOIN knowledge_items k ON k.id = knowledge_fts.id
       WHERE knowledge_fts MATCH ? AND k.status = 'active' AND k.confidence >= 0.75
       ORDER BY rank ASC
       LIMIT ?`;

    type KbPromptRow = {
      topic: string;
      question_pattern: string;
      distilled_answer: string;
      valid_from: string;
      search_text: string;
      rank: number;
    };

    try {
      let rows = db.prepare(sql).all(andQuery, cappedLimit) as KbPromptRow[];
      if (rows.length === 0 && orQuery) {
        const candidates = db.prepare(sql).all(orQuery, cappedLimit * 4) as KbPromptRow[];
        rows = candidates
          .filter((r) => countMatchedTokens(r.search_text, tokens) >= minRelaxedMatches)
          .slice(0, cappedLimit);
      }
      if (rows.length === 0) return undefined;

      const lines = rows.map(
        (r) =>
          `- [${r.topic} | ${r.valid_from}] ${r.question_pattern.slice(0, 110)} → ${r.distilled_answer.slice(0, 170)}`,
      );
      const joined = lines.join("\n");
      return joined.length > 600 ? `${joined.slice(0, 597)}...` : joined;
    } catch {
      return undefined;
    }
  }

  /**
   * Lists user IDs who opted out of profiling/analytics in THIS group.
   */
  public listOptedOutUserIds(chatId: number): Set<number> {
    const db = this.getDb(chatId);
    const rows = db
      .prepare("SELECT user_id FROM member_insights WHERE opt_out = 1")
      .all() as Array<{ user_id: number }>;
    return new Set(rows.map((r) => r.user_id));
  }

  /**
   * Returns lightweight interaction metadata (timestamps, reply targets, mentions)
   * for zero-AI Group Analytics & Social Graph inside THIS group.
   */
  public listInteractionEventsForAnalytics(
    chatId: number,
    sinceIso?: string,
    limit = 5000,
  ): InteractionAnalyticsEvent[] {
    const db = this.getDb(chatId);
    const rows = (
      sinceIso
        ? db
            .prepare(
              `SELECT user_id, speaker, kind, reply_to_user_id, mentioned_users_json, created_at
               FROM interactions
               WHERE created_at >= ?
               ORDER BY seq DESC
               LIMIT ?`,
            )
            .all(sinceIso, limit)
        : db
            .prepare(
              `SELECT user_id, speaker, kind, reply_to_user_id, mentioned_users_json, created_at
               FROM interactions
               ORDER BY seq DESC
               LIMIT ?`,
            )
            .all(limit)
    ) as Array<{
      user_id: number;
      speaker: string;
      kind: InteractionKind;
      reply_to_user_id: number | null;
      mentioned_users_json: string;
      created_at: string;
    }>;

    return rows.reverse().map((r) => {
      let mentionedUsers: string[] = [];
      try {
        const parsed = JSON.parse(r.mentioned_users_json) as unknown;
        if (Array.isArray(parsed)) {
          mentionedUsers = parsed.filter((x): x is string => typeof x === "string");
        }
      } catch {
        mentionedUsers = [];
      }
      return {
        userId: r.user_id,
        speaker: r.speaker,
        kind: r.kind,
        replyToUserId: r.reply_to_user_id ?? null,
        mentionedUsers,
        createdAt: r.created_at,
      };
    });
  }

  /**
   * Returns recent redacted group interactions (excluding opted-out users) for Group Pulse synthesis.
   */
  public getRecentGroupInteractions(
    chatId: number,
    sinceIso: string,
    limit = 120,
  ): InteractionRecord[] {
    const db = this.getDb(chatId);
    const capped = Math.max(1, Math.min(250, limit));
    const rows = db
      .prepare(
        `SELECT i.id, i.user_id, i.speaker, i.kind, i.question, i.answer, i.tools_json, i.signal_score, i.redacted, i.reply_to_user_id, i.mentioned_users_json, i.created_at
         FROM interactions i
         LEFT JOIN member_insights m ON m.user_id = i.user_id
         WHERE i.created_at >= ? AND COALESCE(m.opt_out, 0) = 0
         ORDER BY i.seq DESC
         LIMIT ?`,
      )
      .all(sinceIso, capped) as Array<{
      id: string;
      user_id: number;
      speaker: string;
      kind: InteractionKind;
      question: string;
      answer: string;
      tools_json: string;
      signal_score: number;
      redacted: number;
      reply_to_user_id: number | null;
      mentioned_users_json: string;
      created_at: string;
    }>;

    return rows.reverse().map((r) => {
      let mentionedUsers: string[] = [];
      try {
        const parsed = JSON.parse(r.mentioned_users_json) as unknown;
        if (Array.isArray(parsed)) {
          mentionedUsers = parsed.filter((x): x is string => typeof x === "string");
        }
      } catch {
        mentionedUsers = [];
      }
      return {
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
        ...(r.reply_to_user_id ? { replyToUserId: r.reply_to_user_id } : {}),
        ...(mentionedUsers.length > 0 ? { mentionedUsers } : {}),
        createdAt: r.created_at,
      };
    });
  }

  /**
   * Adds one or more decisions/commitments/events inside THIS group with PII redaction,
   * confidence threshold (>= 0.75), 7-day normalized deduplication, and DECISIONS.jsonl mirror.
   */
  public addDecisions(chatId: number, items: Parameters<DecisionsRepository["addDecisions"]>[1]) { return this.decisionsRepo.addDecisions(chatId, items); }
  public listDecisions(chatId: number, options?: Parameters<DecisionsRepository["listDecisions"]>[1]) { return this.decisionsRepo.listDecisions(chatId, options); }
  public updateDecisionStatus(chatId: number, idPrefix: string, status: DecisionStatus) { return this.decisionsRepo.updateDecisionStatus(chatId, idPrefix, status); }
  public async deduplicateKnowledgeItems(chatId: number): Promise<number> {
    return this.enqueue(async () => {
      const db = this.getDb(chatId);
      const rows = db
        .prepare(
          `SELECT id, topic, question_pattern, distilled_answer, confidence, created_at
           FROM knowledge_items
           WHERE status = 'active'
           ORDER BY confidence DESC, created_at DESC`,
        )
        .all() as Array<{
        id: string;
        topic: string;
        question_pattern: string;
        distilled_answer: string;
        confidence: number;
        created_at: string;
      }>;

      const seenQuestionKey = new Set<string>();
      const seenAnswerKey = new Set<string>();
      const toSupersede: string[] = [];

      for (const r of rows) {
        const qKey = `${normalizeVietnameseSearchText(r.topic)}::${normalizeVietnameseSearchText(r.question_pattern)}`;
        const aKey = normalizeVietnameseSearchText(r.distilled_answer);
        if (seenQuestionKey.has(qKey) || (aKey.length >= 24 && seenAnswerKey.has(aKey))) {
          toSupersede.push(r.id);
        } else {
          seenQuestionKey.add(qKey);
          if (aKey.length >= 24) seenAnswerKey.add(aKey);
        }
      }

      if (toSupersede.length > 0) {
        const updStmt = db.prepare("UPDATE knowledge_items SET status = 'superseded' WHERE id = ?");
        const delFtsStmt = db.prepare("DELETE FROM knowledge_fts WHERE id = ?");
        for (const id of toSupersede) {
          updStmt.run(id);
          delFtsStmt.run(id);
        }
      }

      return toSupersede.length;
    });
  }

  /**
   * Consolidates & prunes duplicate or stale `temporalFacts` inside every non-opted-out
   * member profile of THIS group and updates both SQLite and `INSIGHTS.json`.
   */
  public pruneAndConsolidateMemberInsights(chatId: number) { return this.memberInsightsRepo.pruneAndConsolidateMemberInsights(chatId); }
  public getGroupActivityCounts(
    chatId: number,
    sinceIso: string,
  ): { totalInteractions: number; qaCount: number; kbCount: number; openDecisions: number } {
    const db = this.getDb(chatId);
    const intRow = db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN kind = 'qa' THEN 1 ELSE 0 END) AS qa_cnt
         FROM interactions WHERE created_at >= ?`,
      )
      .get(sinceIso) as { total: number | null; qa_cnt: number | null } | undefined;
    const kbRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM knowledge_items WHERE status = 'active' AND created_at >= ?`,
      )
      .get(sinceIso) as { cnt: number | null } | undefined;
    const decRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM group_decisions WHERE status = 'open'")
      .get() as { cnt: number | null } | undefined;

    return {
      totalInteractions: Number(intRow?.total ?? 0),
      qaCount: Number(intRow?.qa_cnt ?? 0),
      kbCount: Number(kbRow?.cnt ?? 0),
      openDecisions: Number(decRow?.cnt ?? 0),
    };
  }

  /**
   * Stores or replaces an L2-normalized Float32 embedding vector in THIS group's SQLite DB.
   */
  public upsertEmbedding(chatId: number, entry: Parameters<HybridRagIndex["upsertEmbedding"]>[1]) { return this.hybridRagIndex.upsertEmbedding(chatId, entry); }
  public listUnembeddedItems(chatId: number, model: string, limit = 150) { return this.hybridRagIndex.listUnembeddedItems(chatId, model, limit); }
  public searchHybrid(chatId: number, query: string, options?: Parameters<HybridRagIndex["searchHybrid"]>[2]) { return this.hybridRagIndex.searchHybrid(chatId, query, options); }
  public formatHybridRagForPrompt(hits: HybridRagHit[], maxChars = 1050) { return this.hybridRagIndex.formatHybridRagForPrompt(hits, maxChars); }
  public ingestDocumentChunks(chatId: number, input: Parameters<HybridRagIndex["ingestDocumentChunks"]>[1]) { return this.hybridRagIndex.ingestDocumentChunks(chatId, input); }
  public getRagStats(chatId: number) { return this.hybridRagIndex.getRagStats(chatId); }
  public recordKnowledgeCorrection(chatId: number, input: Parameters<HybridRagIndex["recordKnowledgeCorrection"]>[1]) { return this.hybridRagIndex.recordKnowledgeCorrection(chatId, input); }
}
