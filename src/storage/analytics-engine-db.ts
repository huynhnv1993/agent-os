import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isBotSelfMetaKnowledge } from "../shared/hygiene.js";
import { redactSensitiveText } from "../security/pii-redactor.js";
import { normalizeVietnameseSearchText } from "../shared/text-vector.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import { detectMemoryPoisoning } from "./rag-trust.js";

export type DomainClass = "signal_driven" | "iid_random";
export type StrategyRole = "champion" | "challenger" | "retired";
export type PredictionStatus = "pending" | "evaluated";
export type ExperienceScope = "analytical" | "behavioral";
export type ExperienceStatus = "active" | "promoted" | "retired";

export interface DomainObservationRecord {
  id: string;
  domain: string;
  entityKey: string;
  obsDate: string; // YYYY-MM-DD
  metrics: Record<string, unknown>;
  sourceUrl?: string | undefined;
  validated: boolean;
  createdAt: string;
}

export interface DomainPlaybookRecord {
  domain: string;
  title: string;
  domainClass: DomainClass;
  methodologyMd: string;
  pitfalls: string[];
  version: number;
  updatedAt: string;
}

export interface AnalysisStrategyRecord {
  id: string;
  domain: string;
  name: string;
  version: number;
  role: StrategyRole;
  dsl: Record<string, unknown>;
  parentId?: string | undefined;
  backtest?: Record<string, unknown> | undefined;
  createdBy: string;
  createdAt: string;
}

export interface PredictionLedgerRecord {
  id: string;
  domain: string;
  entityKey: string;
  targetDate: string;
  authorUserId: number;
  authorName: string;
  strategyId?: string | undefined;
  prediction: Record<string, unknown>;
  confidence: number;
  rationale: string;
  actualOutcome?: Record<string, unknown> | undefined;
  score?: Record<string, unknown> | undefined;
  status: PredictionStatus;
  createdAt: string;
  evaluatedAt?: string | undefined;
}

export interface ExperienceNoteRecord {
  id: string;
  scope: ExperienceScope;
  domain: string;
  triggerPattern: string;
  mistakeSummary: string;
  lessonText: string;
  evidenceIds: string[];
  status: ExperienceStatus;
  appliedCount: number;
  helpedCount: number;
  regressedCount: number;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

function tokenizeNorm(text: string): Set<string> {
  return new Set(
    normalizeVietnameseSearchText(text)
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 2),
  );
}

function tokenJaccard(a: string, b: string): number {
  const sa = tokenizeNorm(a);
  const sb = tokenizeNorm(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) {
    if (sb.has(t)) inter += 1;
  }
  return inter / (sa.size + sb.size - inter);
}

function buildFtsQuery(query: string): string | null {
  const toks = Array.from(tokenizeNorm(query)).slice(0, 10);
  if (toks.length === 0) return null;
  return toks.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}

/**
 * Structured Analytics, Prediction Ledger & Closed-Loop Experience Store (v12):
 * Adds 5 relational tables + FTS5 right inside each group's isolated `memory.sqlite`.
 */
export class AnalyticsEngineDb {
  private readonly memoryDb: GroupMemoryDb;
  private readonly initializedChats = new Set<number>();

  constructor(memoryDb: GroupMemoryDb) {
    this.memoryDb = memoryDb;
  }

  private getDb(chatId: number): DatabaseSync {
    const db = this.memoryDb.getGroupDatabase(chatId);
    if (!this.initializedChats.has(chatId)) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS domain_observations (
          id TEXT PRIMARY KEY,
          domain TEXT NOT NULL,
          entity_key TEXT NOT NULL,
          obs_date TEXT NOT NULL,
          metrics_json TEXT NOT NULL,
          source_url TEXT,
          validated INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          UNIQUE(domain, entity_key, obs_date)
        );
        CREATE INDEX IF NOT EXISTS idx_dom_obs_lookup
          ON domain_observations(domain, entity_key, obs_date DESC);

        CREATE TABLE IF NOT EXISTS domain_playbooks (
          domain TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          domain_class TEXT NOT NULL DEFAULT 'signal_driven',
          methodology_md TEXT NOT NULL,
          pitfalls_json TEXT NOT NULL DEFAULT '[]',
          version INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS analysis_strategies (
          id TEXT PRIMARY KEY,
          domain TEXT NOT NULL,
          name TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          role TEXT NOT NULL DEFAULT 'challenger',
          dsl_json TEXT NOT NULL,
          parent_id TEXT,
          backtest_json TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_strategies_domain
          ON analysis_strategies(domain, role, created_at DESC);

        CREATE TABLE IF NOT EXISTS prediction_ledger (
          id TEXT PRIMARY KEY,
          domain TEXT NOT NULL,
          entity_key TEXT NOT NULL DEFAULT 'default',
          target_date TEXT NOT NULL,
          author_user_id INTEGER NOT NULL,
          author_name TEXT NOT NULL,
          strategy_id TEXT,
          prediction_json TEXT NOT NULL,
          confidence REAL NOT NULL DEFAULT 0.5,
          rationale TEXT NOT NULL DEFAULT '',
          actual_outcome_json TEXT,
          score_json TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL,
          evaluated_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_pred_lookup
          ON prediction_ledger(domain, target_date DESC, status);

        CREATE TABLE IF NOT EXISTS experience_notes (
          id TEXT PRIMARY KEY,
          scope TEXT NOT NULL DEFAULT 'analytical',
          domain TEXT NOT NULL DEFAULT 'general',
          trigger_pattern TEXT NOT NULL,
          mistake_summary TEXT NOT NULL,
          lesson_text TEXT NOT NULL,
          evidence_ids_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'active',
          applied_count INTEGER NOT NULL DEFAULT 0,
          helped_count INTEGER NOT NULL DEFAULT 0,
          regressed_count INTEGER NOT NULL DEFAULT 0,
          confidence REAL NOT NULL DEFAULT 0.75,
          search_text TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_exp_status_domain
          ON experience_notes(status, domain, updated_at DESC);

        CREATE VIRTUAL TABLE IF NOT EXISTS experience_notes_fts USING fts5(
          id UNINDEXED,
          search_text
        );
      `);
      this.initializedChats.add(chatId);
    }
    return db;
  }

  // === 1. Domain Observations (Structured Time-Series) ===

  public upsertObservation(
    chatId: number,
    input: {
      domain: string;
      entityKey: string;
      obsDate: string;
      metrics: Record<string, unknown>;
      sourceUrl?: string | undefined;
      validated?: boolean | undefined;
    },
  ): DomainObservationRecord {
    const db = this.getDb(chatId);
    const domain = input.domain.trim().toLowerCase().slice(0, 48);
    const entityKey = input.entityKey.trim().toLowerCase().slice(0, 48) || "default";
    const obsDate = input.obsDate.trim().slice(0, 10);
    const now = new Date().toISOString();
    const id = `obs_${crypto.randomBytes(4).toString("hex")}`;
    const validated = input.validated ?? true;

    db.prepare(
      `INSERT INTO domain_observations
       (id, domain, entity_key, obs_date, metrics_json, source_url, validated, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(domain, entity_key, obs_date) DO UPDATE SET
         metrics_json = excluded.metrics_json,
         source_url = excluded.source_url,
         validated = excluded.validated,
         created_at = excluded.created_at`,
    ).run(
      id,
      domain,
      entityKey,
      obsDate,
      JSON.stringify(input.metrics),
      input.sourceUrl ?? null,
      validated ? 1 : 0,
      now,
    );

    const row = db
      .prepare(
        `SELECT id, domain, entity_key, obs_date, metrics_json, source_url, validated, created_at
         FROM domain_observations WHERE domain = ? AND entity_key = ? AND obs_date = ?`,
      )
      .get(domain, entityKey, obsDate) as {
      id: string;
      domain: string;
      entity_key: string;
      obs_date: string;
      metrics_json: string;
      source_url: string | null;
      validated: number;
      created_at: string;
    };

    return {
      id: row.id,
      domain: row.domain,
      entityKey: row.entity_key,
      obsDate: row.obs_date,
      metrics: JSON.parse(row.metrics_json) as Record<string, unknown>,
      sourceUrl: row.source_url ?? undefined,
      validated: row.validated === 1,
      createdAt: row.created_at,
    };
  }

  public getSeries(
    chatId: number,
    domain: string,
    entityKey = "default",
    limit = 90,
  ): DomainObservationRecord[] {
    const db = this.getDb(chatId);
    const rows = db
      .prepare(
        `SELECT id, domain, entity_key, obs_date, metrics_json, source_url, validated, created_at
         FROM domain_observations
         WHERE domain = ? AND entity_key = ? AND validated = 1
         ORDER BY obs_date DESC
         LIMIT ?`,
      )
      .all(domain.toLowerCase(), entityKey.toLowerCase(), Math.max(1, Math.min(365, limit))) as Array<{
      id: string;
      domain: string;
      entity_key: string;
      obs_date: string;
      metrics_json: string;
      source_url: string | null;
      validated: number;
      created_at: string;
    }>;

    // Return chronologically ascending (oldest -> newest) for walk-forward math
    return rows
      .reverse()
      .map((r) => ({
        id: r.id,
        domain: r.domain,
        entityKey: r.entity_key,
        obsDate: r.obs_date,
        metrics: JSON.parse(r.metrics_json) as Record<string, unknown>,
        sourceUrl: r.source_url ?? undefined,
        validated: r.validated === 1,
        createdAt: r.created_at,
      }));
  }

  // === 2. Domain Playbooks ===

  public upsertPlaybook(
    chatId: number,
    input: {
      domain: string;
      title: string;
      domainClass: DomainClass;
      methodologyMd: string;
      pitfalls: string[];
    },
  ): DomainPlaybookRecord {
    const db = this.getDb(chatId);
    const domain = input.domain.trim().toLowerCase().slice(0, 48);
    const now = new Date().toISOString();
    const prev = db
      .prepare("SELECT version FROM domain_playbooks WHERE domain = ?")
      .get(domain) as { version: number } | undefined;
    const version = (prev?.version ?? 0) + 1;

    db.prepare(
      `INSERT INTO domain_playbooks (domain, title, domain_class, methodology_md, pitfalls_json, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(domain) DO UPDATE SET
         title = excluded.title,
         domain_class = excluded.domain_class,
         methodology_md = excluded.methodology_md,
         pitfalls_json = excluded.pitfalls_json,
         version = excluded.version,
         updated_at = excluded.updated_at`,
    ).run(
      domain,
      input.title.trim().slice(0, 120),
      input.domainClass,
      input.methodologyMd.trim().slice(0, 2500),
      JSON.stringify(input.pitfalls.slice(0, 10)),
      version,
      now,
    );

    return {
      domain,
      title: input.title.trim().slice(0, 120),
      domainClass: input.domainClass,
      methodologyMd: input.methodologyMd.trim().slice(0, 2500),
      pitfalls: input.pitfalls.slice(0, 10),
      version,
      updatedAt: now,
    };
  }

  public getPlaybook(chatId: number, domain: string): DomainPlaybookRecord | null {
    const db = this.getDb(chatId);
    const row = db
      .prepare(
        `SELECT domain, title, domain_class, methodology_md, pitfalls_json, version, updated_at
         FROM domain_playbooks WHERE domain = ?`,
      )
      .get(domain.toLowerCase()) as
      | {
          domain: string;
          title: string;
          domain_class: DomainClass;
          methodology_md: string;
          pitfalls_json: string;
          version: number;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      domain: row.domain,
      title: row.title,
      domainClass: row.domain_class,
      methodologyMd: row.methodology_md,
      pitfalls: JSON.parse(row.pitfalls_json) as string[],
      version: row.version,
      updatedAt: row.updated_at,
    };
  }

  // === 3. Analysis Strategies (Champion / Challenger Versioning) ===

  public saveStrategy(
    chatId: number,
    input: {
      domain: string;
      name: string;
      role?: StrategyRole | undefined;
      dsl: Record<string, unknown>;
      parentId?: string | undefined;
      backtest?: Record<string, unknown> | undefined;
      createdBy: string;
    },
  ): AnalysisStrategyRecord {
    const db = this.getDb(chatId);
    const domain = input.domain.trim().toLowerCase().slice(0, 48);
    const name = input.name.trim().slice(0, 80);
    const role: StrategyRole = input.role ?? "challenger";
    const now = new Date().toISOString();
    const id = `str_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;

    const verRow = db
      .prepare("SELECT MAX(version) as v FROM analysis_strategies WHERE domain = ? AND name = ?")
      .get(domain, name) as { v: number | null } | undefined;
    const version = (verRow?.v ?? 0) + 1;

    if (role === "champion") {
      db.prepare("UPDATE analysis_strategies SET role = 'retired' WHERE domain = ? AND role = 'champion'").run(domain);
    }

    db.prepare(
      `INSERT INTO analysis_strategies
       (id, domain, name, version, role, dsl_json, parent_id, backtest_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      domain,
      name,
      version,
      role,
      JSON.stringify(input.dsl),
      input.parentId ?? null,
      input.backtest ? JSON.stringify(input.backtest) : null,
      input.createdBy.trim().slice(0, 80),
      now,
    );

    return {
      id,
      domain,
      name,
      version,
      role,
      dsl: input.dsl,
      parentId: input.parentId,
      backtest: input.backtest,
      createdBy: input.createdBy,
      createdAt: now,
    };
  }

  public listStrategies(chatId: number, domain?: string): AnalysisStrategyRecord[] {
    const db = this.getDb(chatId);
    const rows = (
      domain
        ? db
            .prepare(
              `SELECT * FROM analysis_strategies WHERE domain = ? ORDER BY CASE role WHEN 'champion' THEN 0 WHEN 'challenger' THEN 1 ELSE 2 END, created_at DESC LIMIT 15`,
            )
            .all(domain.toLowerCase())
        : db.prepare(`SELECT * FROM analysis_strategies ORDER BY created_at DESC LIMIT 20`).all()
    ) as Array<{
      id: string;
      domain: string;
      name: string;
      version: number;
      role: StrategyRole;
      dsl_json: string;
      parent_id: string | null;
      backtest_json: string | null;
      created_by: string;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      domain: r.domain,
      name: r.name,
      version: r.version,
      role: r.role,
      dsl: JSON.parse(r.dsl_json) as Record<string, unknown>,
      parentId: r.parent_id ?? undefined,
      backtest: r.backtest_json ? (JSON.parse(r.backtest_json) as Record<string, unknown>) : undefined,
      createdBy: r.created_by,
      createdAt: r.created_at,
    }));
  }

  public promoteStrategyToChampion(chatId: number, strategyId: string): AnalysisStrategyRecord | null {
    const db = this.getDb(chatId);
    const target = this.listStrategies(chatId).find((s) => s.id === strategyId);
    if (!target) return null;
    db.prepare("UPDATE analysis_strategies SET role = 'retired' WHERE domain = ? AND role = 'champion'").run(
      target.domain,
    );
    db.prepare("UPDATE analysis_strategies SET role = 'champion' WHERE id = ?").run(strategyId);
    return { ...target, role: "champion" };
  }

  public retireStrategy(chatId: number, strategyId: string): boolean {
    const db = this.getDb(chatId);
    const res = db
      .prepare("UPDATE analysis_strategies SET role = 'retired' WHERE id = ?")
      .run(strategyId);
    return Number(res.changes ?? 0) > 0;
  }

  // === 4. Prediction Ledger (Links Member <-> Strategy <-> Forecast <-> Outcome) ===

  public recordPrediction(
    chatId: number,
    input: {
      domain: string;
      entityKey?: string | undefined;
      targetDate: string;
      authorUserId: number;
      authorName: string;
      strategyId?: string | undefined;
      prediction: Record<string, unknown>;
      confidence?: number | undefined;
      rationale?: string | undefined;
    },
  ): PredictionLedgerRecord {
    const db = this.getDb(chatId);
    const id = `prd_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = new Date().toISOString();
    const domain = input.domain.trim().toLowerCase().slice(0, 48);
    const entityKey = (input.entityKey ?? "default").trim().toLowerCase().slice(0, 48) || "default";
    const targetDate = input.targetDate.trim().slice(0, 10);
    const conf = Math.max(0, Math.min(1, Number((input.confidence ?? 0.5).toFixed(2))));
    const cleanRationale = redactSensitiveText((input.rationale ?? "").trim().slice(0, 400)).text;

    db.prepare(
      `INSERT INTO prediction_ledger
       (id, domain, entity_key, target_date, author_user_id, author_name, strategy_id,
        prediction_json, confidence, rationale, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(
      id,
      domain,
      entityKey,
      targetDate,
      input.authorUserId,
      input.authorName.trim().slice(0, 80),
      input.strategyId ?? null,
      JSON.stringify(input.prediction),
      conf,
      cleanRationale,
      now,
    );

    return {
      id,
      domain,
      entityKey,
      targetDate,
      authorUserId: input.authorUserId,
      authorName: input.authorName,
      strategyId: input.strategyId,
      prediction: input.prediction,
      confidence: conf,
      rationale: cleanRationale,
      status: "pending",
      createdAt: now,
    };
  }

  public listPredictions(
    chatId: number,
    options?: {
      domain?: string | undefined;
      entityKey?: string | undefined;
      targetDate?: string | undefined;
      status?: PredictionStatus | "all" | undefined;
      authorUserId?: number | undefined;
      limit?: number | undefined;
    },
  ): PredictionLedgerRecord[] {
    const db = this.getDb(chatId);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.domain) {
      clauses.push("domain = ?");
      params.push(options.domain.toLowerCase());
    }
    if (options?.targetDate) {
      clauses.push("target_date = ?");
      params.push(options.targetDate.slice(0, 10));
    }
    if (options?.entityKey !== undefined) {
      clauses.push("entity_key = ?");
      params.push(options.entityKey.trim().toLowerCase().slice(0, 48) || "default");
    }
    if (options?.status && options.status !== "all") {
      clauses.push("status = ?");
      params.push(options.status);
    }
    if (options?.authorUserId !== undefined) {
      clauses.push("author_user_id = ?");
      params.push(options.authorUserId);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(100, options?.limit ?? 20));
    const rows = db
      .prepare(`SELECT * FROM prediction_ledger ${where} ORDER BY target_date DESC, created_at DESC LIMIT ?`)
      .all(...params, limit) as Array<{
      id: string;
      domain: string;
      entity_key: string;
      target_date: string;
      author_user_id: number;
      author_name: string;
      strategy_id: string | null;
      prediction_json: string;
      confidence: number;
      rationale: string;
      actual_outcome_json: string | null;
      score_json: string | null;
      status: PredictionStatus;
      created_at: string;
      evaluated_at: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      domain: r.domain,
      entityKey: r.entity_key,
      targetDate: r.target_date,
      authorUserId: r.author_user_id,
      authorName: r.author_name,
      strategyId: r.strategy_id ?? undefined,
      prediction: JSON.parse(r.prediction_json) as Record<string, unknown>,
      confidence: r.confidence,
      rationale: r.rationale,
      actualOutcome: r.actual_outcome_json
        ? (JSON.parse(r.actual_outcome_json) as Record<string, unknown>)
        : undefined,
      score: r.score_json ? (JSON.parse(r.score_json) as Record<string, unknown>) : undefined,
      status: r.status,
      createdAt: r.created_at,
      evaluatedAt: r.evaluated_at ?? undefined,
    }));
  }

  public markPredictionEvaluated(
    chatId: number,
    predictionId: string,
    actualOutcome: Record<string, unknown>,
    score: Record<string, unknown>,
  ): boolean {
    const db = this.getDb(chatId);
    const now = new Date().toISOString();
    const res = db
      .prepare(
        `UPDATE prediction_ledger
         SET actual_outcome_json = ?, score_json = ?, status = 'evaluated', evaluated_at = ?
         WHERE id = ?`,
      )
      .run(JSON.stringify(actualOutcome), JSON.stringify(score), now, predictionId);
    return Number(res.changes ?? 0) > 0;
  }

  // === 5. Closed-Loop Experience Notes (L2 Auto-Learned Self-Reflection Memory) ===

  public recordExperienceNote(
    chatId: number,
    input: {
      scope: ExperienceScope;
      domain: string;
      triggerPattern: string;
      mistakeSummary: string;
      lessonText: string;
      evidenceIds?: string[] | undefined;
      confidence?: number | undefined;
    },
  ): ExperienceNoteRecord | null {
    const cleanTrigger = redactSensitiveText(input.triggerPattern.trim().slice(0, 160)).text;
    const cleanMistake = redactSensitiveText(input.mistakeSummary.trim().slice(0, 220)).text;
    const cleanLesson = redactSensitiveText(input.lessonText.trim().slice(0, 260)).text;
    if (cleanLesson.length < 8) return null;

    // Security & Self-Limitation Firewalls
    if (detectMemoryPoisoning(`${cleanTrigger} ${cleanMistake} ${cleanLesson}`).poisoned) {
      return null;
    }
    if (isBotSelfMetaKnowledge(cleanTrigger, cleanMistake, cleanLesson)) {
      return null;
    }

    const db = this.getDb(chatId);
    const domain = input.domain.trim().toLowerCase().slice(0, 48) || "general";
    const now = new Date().toISOString();
    const combined = `${domain} ${cleanTrigger} ${cleanMistake} ${cleanLesson}`;
    const searchText = normalizeVietnameseSearchText(combined);

    // Semantic deduplication against active notes: reinforce existing lesson if >= 0.60 Jaccard
    const activeRows = db
      .prepare("SELECT id, lesson_text, evidence_ids_json, confidence, helped_count FROM experience_notes WHERE status = 'active' AND domain = ?")
      .all(domain) as Array<{
      id: string;
      lesson_text: string;
      evidence_ids_json: string;
      confidence: number;
      helped_count: number;
    }>;

    for (const prev of activeRows) {
      if (tokenJaccard(prev.lesson_text, cleanLesson) >= 0.6) {
        const mergedEvidence = Array.from(
          new Set([
            ...(JSON.parse(prev.evidence_ids_json || "[]") as string[]),
            ...(input.evidenceIds ?? []),
          ]),
        ).slice(-10);
        const nextConf = Math.min(0.99, Number((prev.confidence + 0.05).toFixed(2)));
        db.prepare(
          `UPDATE experience_notes
           SET evidence_ids_json = ?, confidence = ?, helped_count = helped_count + 1, updated_at = ?
           WHERE id = ?`,
        ).run(JSON.stringify(mergedEvidence), nextConf, now, prev.id);
        return this.getExperienceById(chatId, prev.id);
      }
    }

    const id = `exp_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const conf = Math.max(0.5, Math.min(0.99, Number((input.confidence ?? 0.78).toFixed(2))));
    const evidenceIds = Array.from(new Set(input.evidenceIds ?? [])).slice(0, 10);

    db.prepare(
      `INSERT INTO experience_notes
       (id, scope, domain, trigger_pattern, mistake_summary, lesson_text, evidence_ids_json,
        status, applied_count, helped_count, regressed_count, confidence, search_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0, 0, 0, ?, ?, ?, ?)`,
    ).run(
      id,
      input.scope,
      domain,
      cleanTrigger,
      cleanMistake,
      cleanLesson,
      JSON.stringify(evidenceIds),
      conf,
      searchText,
      now,
      now,
    );
    db.prepare("INSERT INTO experience_notes_fts (id, search_text) VALUES (?, ?)").run(id, searchText);

    return this.getExperienceById(chatId, id);
  }

  public getExperienceById(chatId: number, id: string): ExperienceNoteRecord | null {
    const db = this.getDb(chatId);
    const r = db.prepare("SELECT * FROM experience_notes WHERE id = ? LIMIT 1").get(id) as
      | {
          id: string;
          scope: ExperienceScope;
          domain: string;
          trigger_pattern: string;
          mistake_summary: string;
          lesson_text: string;
          evidence_ids_json: string;
          status: ExperienceStatus;
          applied_count: number;
          helped_count: number;
          regressed_count: number;
          confidence: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      scope: r.scope,
      domain: r.domain,
      triggerPattern: r.trigger_pattern,
      mistakeSummary: r.mistake_summary,
      lessonText: r.lesson_text,
      evidenceIds: JSON.parse(r.evidence_ids_json || "[]") as string[],
      status: r.status,
      appliedCount: r.applied_count,
      helpedCount: r.helped_count,
      regressedCount: r.regressed_count,
      confidence: r.confidence,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public listExperienceNotes(
    chatId: number,
    options?: { status?: ExperienceStatus | "all" | undefined; domain?: string | undefined; limit?: number | undefined },
  ): ExperienceNoteRecord[] {
    const db = this.getDb(chatId);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options?.status && options.status !== "all") {
      clauses.push("status = ?");
      params.push(options.status);
    }
    if (options?.domain) {
      clauses.push("domain = ?");
      params.push(options.domain.toLowerCase());
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(30, options?.limit ?? 15));
    const rows = db
      .prepare(`SELECT id FROM experience_notes ${where} ORDER BY confidence DESC, updated_at DESC LIMIT ?`)
      .all(...params, limit) as Array<{ id: string }>;
    return rows
      .map((r) => this.getExperienceById(chatId, r.id))
      .filter((x): x is ExperienceNoteRecord => x !== null);
  }

  /**
   * Retrieves top relevant active experience notes (<2ms FTS5 + domain boost) for prompt injection.
   */
  public searchRelevantExperiences(
    chatId: number,
    query: string,
    domainHint?: string,
    limit = 3,
  ): ExperienceNoteRecord[] {
    const db = this.getDb(chatId);
    const scored = new Map<string, number>();

    const ftsQ = buildFtsQuery(query);
    if (ftsQ) {
      try {
        const hits = db
          .prepare("SELECT id FROM experience_notes_fts WHERE experience_notes_fts MATCH ? ORDER BY bm25(experience_notes_fts) LIMIT 12")
          .all(ftsQ) as Array<{ id: string }>;
        hits.forEach((h, idx) => {
          scored.set(h.id, 1 / (1 + idx * 0.3));
        });
      } catch {
        // Ignore FTS edge cases
      }
    }

    if (domainHint) {
      const domRows = db
        .prepare("SELECT id FROM experience_notes WHERE status = 'active' AND domain = ? ORDER BY confidence DESC, updated_at DESC LIMIT 5")
        .all(domainHint.toLowerCase()) as Array<{ id: string }>;
      for (const r of domRows) {
        scored.set(r.id, (scored.get(r.id) ?? 0) + 0.8);
      }
    }

    const candidates: Array<{ note: ExperienceNoteRecord; score: number }> = [];
    for (const [id, score] of scored) {
      const note = this.getExperienceById(chatId, id);
      if (!note || note.status !== "active") continue;
      // Effectiveness weighting: boost notes that helped, penalize regressed notes
      const effBoost = (note.helpedCount - note.regressedCount) * 0.1;
      candidates.push({ note, score: score + note.confidence * 0.4 + effBoost });
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, Math.max(1, limit)).map((c) => c.note);
  }

  /**
   * Verification & Decay (ADR-12): Tracks whether an applied experience note helped or regressed.
   * Automatically retires notes with `regressed_count >= 2 && regressed_count >= helped_count`.
   */
  public recordExperienceOutcome(
    chatId: number,
    experienceIds: string[],
    outcome: "applied" | "helped" | "regressed",
  ): { retiredIds: string[] } {
    if (experienceIds.length === 0) return { retiredIds: [] };
    const db = this.getDb(chatId);
    const now = new Date().toISOString();
    const retiredIds: string[] = [];

    for (const id of experienceIds) {
      if (outcome === "applied") {
        db.prepare("UPDATE experience_notes SET applied_count = applied_count + 1, updated_at = ? WHERE id = ? AND status = 'active'").run(now, id);
      } else if (outcome === "helped") {
        db.prepare("UPDATE experience_notes SET helped_count = helped_count + 1, confidence = MIN(0.99, confidence + 0.03), updated_at = ? WHERE id = ? AND status = 'active'").run(now, id);
      } else {
        db.prepare("UPDATE experience_notes SET regressed_count = regressed_count + 1, confidence = MAX(0.2, confidence - 0.12), updated_at = ? WHERE id = ? AND status = 'active'").run(now, id);
        const cur = this.getExperienceById(chatId, id);
        if (cur && cur.status === "active" && cur.regressedCount >= 2 && cur.regressedCount >= cur.helpedCount) {
          db.prepare("UPDATE experience_notes SET status = 'retired', updated_at = ? WHERE id = ?").run(now, id);
          retiredIds.push(id);
        }
      }
    }

    return { retiredIds };
  }

  public retireExperience(chatId: number, id: string): boolean {
    const db = this.getDb(chatId);
    const res = db
      .prepare("UPDATE experience_notes SET status = 'retired', updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
    return Number(res.changes ?? 0) > 0;
  }

  public markExperiencePromoted(chatId: number, id: string): boolean {
    const db = this.getDb(chatId);
    const res = db
      .prepare("UPDATE experience_notes SET status = 'promoted', updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
    return Number(res.changes ?? 0) > 0;
  }
}
