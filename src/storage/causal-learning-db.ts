import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { redactSensitiveText } from "../security/pii-redactor.js";
import { normalizeVietnameseSearchText } from "../shared/text-vector.js";
import type { GroupMemoryDb } from "./group-memory-db.js";

export type CausalFaultStage =
  | "MISROUTED_DOMAIN"
  | "RETRIEVAL_MISS_OR_NOISE"
  | "TOOL_OMISSION_OR_BAD_ARGS"
  | "DATA_OR_ALGORITHM_FLAW"
  | "REASONING_OR_BOUNDARY_ERROR"
  | "ALEATORIC_NOISE";

export interface TurnTraceRecord {
  id: string;
  userId: number;
  speaker: string;
  prompt: string;
  domain?: string | undefined;
  ragIds: string[];
  cognitiveAssetIds: string[];
  toolsRouted: string[];
  toolsExecuted: string[];
  replyExcerpt: string;
  latencyMs: number;
  createdAt: string;
}

export interface CausalDiagnosisRecord {
  id: string;
  traceId?: string | undefined;
  domain: string;
  faultStage: CausalFaultStage;
  epistemicType: "epistemic" | "aleatoric";
  observedAction: string;
  counterfactualFix: string;
  clusterKey: string;
  patchApplied: Record<string, unknown>;
  confidence: number;
  createdAt: string;
}

export interface ToolPreconditionRecord {
  id: string;
  domain: string;
  keywords: string[];
  requiredTool: string;
  rationale: string;
  status: "active" | "retired";
  triggeredCount: number;
  createdAt: string;
}

export interface RegressionCaseRecord {
  id: string;
  domain: string;
  faultStage: CausalFaultStage;
  samplePrompt: string;
  requiredTool?: string | undefined;
  forbiddenPattern?: string | undefined;
  expectedInvariant: string;
  lastPassed: boolean | null;
  passCount: number;
  failCount: number;
  createdAt: string;
}

/**
 * Per-Group Deep Causal Learning Database (v14):
 * Stores 4 structured tables inside `groups/<chatId>/memory.sqlite`:
 * 1) `turn_traces` (30-day execution black box)
 * 2) `causal_diagnoses` (6-class causal attribution + counterfactual contrastive pairs + failure clusters)
 * 3) `tool_preconditions` (deterministic Double-Loop rules preventing Tool Omission Bias)
 * 4) `regression_cases` (frozen real-world failure test bank for replay verification)
 */
export class CausalLearningDb {
  private readonly memoryDb: GroupMemoryDb;
  private readonly initializedChats = new Set<number>();

  constructor(memoryDb: GroupMemoryDb) {
    this.memoryDb = memoryDb;
  }

  private getDb(chatId: number): DatabaseSync {
    const db = this.memoryDb.getGroupDatabase(chatId);
    if (!this.initializedChats.has(chatId)) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS turn_traces (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL,
          speaker TEXT NOT NULL,
          prompt TEXT NOT NULL,
          domain TEXT,
          rag_ids_json TEXT NOT NULL DEFAULT '[]',
          cognitive_asset_ids_json TEXT NOT NULL DEFAULT '[]',
          tools_routed_json TEXT NOT NULL DEFAULT '[]',
          tools_executed_json TEXT NOT NULL DEFAULT '[]',
          reply_excerpt TEXT NOT NULL DEFAULT '',
          latency_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_turn_traces_user
          ON turn_traces(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS causal_diagnoses (
          id TEXT PRIMARY KEY,
          trace_id TEXT,
          domain TEXT NOT NULL,
          fault_stage TEXT NOT NULL,
          epistemic_type TEXT NOT NULL DEFAULT 'epistemic',
          observed_action TEXT NOT NULL,
          counterfactual_fix TEXT NOT NULL,
          cluster_key TEXT NOT NULL,
          patch_applied_json TEXT NOT NULL DEFAULT '{}',
          confidence REAL NOT NULL DEFAULT 0.78,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_causal_cluster
          ON causal_diagnoses(cluster_key, created_at DESC);

        CREATE TABLE IF NOT EXISTS tool_preconditions (
          id TEXT PRIMARY KEY,
          domain TEXT NOT NULL,
          keywords_json TEXT NOT NULL DEFAULT '[]',
          required_tool TEXT NOT NULL,
          rationale TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          triggered_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tool_precond_status
          ON tool_preconditions(status, domain);

        CREATE TABLE IF NOT EXISTS regression_cases (
          id TEXT PRIMARY KEY,
          domain TEXT NOT NULL,
          fault_stage TEXT NOT NULL,
          sample_prompt TEXT NOT NULL,
          required_tool TEXT,
          forbidden_pattern TEXT,
          expected_invariant TEXT NOT NULL,
          last_passed INTEGER,
          pass_count INTEGER NOT NULL DEFAULT 0,
          fail_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
      `);
      this.initializedChats.add(chatId);
    }
    return db;
  }

  // === 1. Execution Black Box (`turn_traces`) ===

  public recordTrace(
    chatId: number,
    input: {
      userId: number;
      speaker: string;
      prompt: string;
      domain?: string | undefined;
      ragIds?: string[] | undefined;
      cognitiveAssetIds?: string[] | undefined;
      toolsRouted?: string[] | undefined;
      toolsExecuted?: string[] | undefined;
      replyExcerpt: string;
      latencyMs: number;
    },
  ): TurnTraceRecord {
    const db = this.getDb(chatId);
    const id = `trc_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = new Date().toISOString();
    const cleanPrompt = redactSensitiveText(input.prompt.trim().slice(0, 600)).text;
    const cleanReply = redactSensitiveText(input.replyExcerpt.trim().slice(0, 450)).text;

    db.prepare(
      `INSERT INTO turn_traces
       (id, user_id, speaker, prompt, domain, rag_ids_json, cognitive_asset_ids_json,
        tools_routed_json, tools_executed_json, reply_excerpt, latency_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.userId,
      input.speaker.slice(0, 80),
      cleanPrompt,
      input.domain ?? null,
      JSON.stringify((input.ragIds ?? []).slice(0, 10)),
      JSON.stringify((input.cognitiveAssetIds ?? []).slice(0, 8)),
      JSON.stringify((input.toolsRouted ?? []).slice(0, 15)),
      JSON.stringify((input.toolsExecuted ?? []).slice(0, 15)),
      cleanReply,
      Math.max(0, Math.round(input.latencyMs)),
      now,
    );

    // Lightweight rolling 30-day retention cap (never lets trace table grow unbounded)
    const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
    db.prepare("DELETE FROM turn_traces WHERE created_at < ?").run(cutoff);

    return {
      id,
      userId: input.userId,
      speaker: input.speaker,
      prompt: cleanPrompt,
      domain: input.domain,
      ragIds: input.ragIds ?? [],
      cognitiveAssetIds: input.cognitiveAssetIds ?? [],
      toolsRouted: input.toolsRouted ?? [],
      toolsExecuted: input.toolsExecuted ?? [],
      replyExcerpt: cleanReply,
      latencyMs: Math.max(0, Math.round(input.latencyMs)),
      createdAt: now,
    };
  }

  public getTraceById(chatId: number, traceId: string): TurnTraceRecord | null {
    const db = this.getDb(chatId);
    const row = db
      .prepare("SELECT * FROM turn_traces WHERE id = ? LIMIT 1")
      .get(traceId) as
      | {
          id: string;
          user_id: number;
          speaker: string;
          prompt: string;
          domain: string | null;
          rag_ids_json: string;
          cognitive_asset_ids_json: string;
          tools_routed_json: string;
          tools_executed_json: string;
          reply_excerpt: string;
          latency_ms: number;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      speaker: row.speaker,
      prompt: row.prompt,
      domain: row.domain ?? undefined,
      ragIds: JSON.parse(row.rag_ids_json || "[]") as string[],
      cognitiveAssetIds: JSON.parse(row.cognitive_asset_ids_json || "[]") as string[],
      toolsRouted: JSON.parse(row.tools_routed_json || "[]") as string[],
      toolsExecuted: JSON.parse(row.tools_executed_json || "[]") as string[],
      replyExcerpt: row.reply_excerpt,
      latencyMs: row.latency_ms,
      createdAt: row.created_at,
    };
  }

  public getLatestTraceForUser(chatId: number, userId: number): TurnTraceRecord | null {
    const db = this.getDb(chatId);
    const row = db
      .prepare("SELECT * FROM turn_traces WHERE user_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(userId) as
      | {
          id: string;
          user_id: number;
          speaker: string;
          prompt: string;
          domain: string | null;
          rag_ids_json: string;
          cognitive_asset_ids_json: string;
          tools_routed_json: string;
          tools_executed_json: string;
          reply_excerpt: string;
          latency_ms: number;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      speaker: row.speaker,
      prompt: row.prompt,
      domain: row.domain ?? undefined,
      ragIds: JSON.parse(row.rag_ids_json || "[]") as string[],
      cognitiveAssetIds: JSON.parse(row.cognitive_asset_ids_json || "[]") as string[],
      toolsRouted: JSON.parse(row.tools_routed_json || "[]") as string[],
      toolsExecuted: JSON.parse(row.tools_executed_json || "[]") as string[],
      replyExcerpt: row.reply_excerpt,
      latencyMs: row.latency_ms,
      createdAt: row.created_at,
    };
  }

  /**
   * Resolves the most relevant recent trace at chat/thread scope (supports cross-user feedback
   * where Member A asks a question and Admin B critiques the bot's answer).
   */
  public getLatestTraceForChat(
    chatId: number,
    options?: { maxAgeMs?: number | undefined; replyTextHint?: string | undefined },
  ): TurnTraceRecord | null {
    const recent = this.listRecentTraces(chatId, 10);
    if (recent.length === 0) return null;
    const maxAgeMs = options?.maxAgeMs ?? 10 * 60_000;
    const nowMs = Date.now();
    const fresh = recent.filter((t) => {
      const ts = Date.parse(t.createdAt);
      return Number.isFinite(ts) && nowMs - ts <= maxAgeMs;
    });
    const pool = fresh.length > 0 ? fresh : recent;

    const hint = options?.replyTextHint?.trim();
    if (hint && hint.length >= 16) {
      const normHint = normalizeVietnameseSearchText(hint.slice(0, 180));
      const matched = pool.find((t) => {
        const normEx = normalizeVietnameseSearchText(t.replyExcerpt.slice(0, 180));
        return normEx.length >= 16 && (normHint.includes(normEx.slice(0, 48)) || normEx.includes(normHint.slice(0, 48)));
      });
      if (matched) return matched;
    }

    return fresh[0] ?? null;
  }

  public listRecentTraces(chatId: number, limit = 10): TurnTraceRecord[] {
    const db = this.getDb(chatId);
    const rows = db
      .prepare("SELECT * FROM turn_traces ORDER BY created_at DESC LIMIT ?")
      .all(Math.max(1, Math.min(30, limit))) as Array<{
      id: string;
      user_id: number;
      speaker: string;
      prompt: string;
      domain: string | null;
      rag_ids_json: string;
      cognitive_asset_ids_json: string;
      tools_routed_json: string;
      tools_executed_json: string;
      reply_excerpt: string;
      latency_ms: number;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      speaker: row.speaker,
      prompt: row.prompt,
      domain: row.domain ?? undefined,
      ragIds: JSON.parse(row.rag_ids_json || "[]") as string[],
      cognitiveAssetIds: JSON.parse(row.cognitive_asset_ids_json || "[]") as string[],
      toolsRouted: JSON.parse(row.tools_routed_json || "[]") as string[],
      toolsExecuted: JSON.parse(row.tools_executed_json || "[]") as string[],
      replyExcerpt: row.reply_excerpt,
      latencyMs: row.latency_ms,
      createdAt: row.created_at,
    }));
  }

  // === 2. Causal Root-Cause Diagnoses & Failure Clusters ===

  public recordDiagnosis(
    chatId: number,
    input: {
      traceId?: string | undefined;
      domain: string;
      faultStage: CausalFaultStage;
      epistemicType: "epistemic" | "aleatoric";
      observedAction: string;
      counterfactualFix: string;
      clusterKey: string;
      patchApplied?: Record<string, unknown> | undefined;
      confidence?: number | undefined;
    },
  ): CausalDiagnosisRecord {
    const db = this.getDb(chatId);
    const id = `dgn_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = new Date().toISOString();
    const obs = redactSensitiveText(input.observedAction.slice(0, 260)).text;
    const fix = redactSensitiveText(input.counterfactualFix.slice(0, 260)).text;

    db.prepare(
      `INSERT INTO causal_diagnoses
       (id, trace_id, domain, fault_stage, epistemic_type, observed_action,
        counterfactual_fix, cluster_key, patch_applied_json, confidence, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.traceId ?? null,
      input.domain.toLowerCase(),
      input.faultStage,
      input.epistemicType,
      obs,
      fix,
      input.clusterKey.toLowerCase().slice(0, 80),
      JSON.stringify(input.patchApplied ?? {}),
      Number((input.confidence ?? 0.78).toFixed(2)),
      now,
    );

    return {
      id,
      traceId: input.traceId,
      domain: input.domain.toLowerCase(),
      faultStage: input.faultStage,
      epistemicType: input.epistemicType,
      observedAction: obs,
      counterfactualFix: fix,
      clusterKey: input.clusterKey.toLowerCase(),
      patchApplied: input.patchApplied ?? {},
      confidence: Number((input.confidence ?? 0.78).toFixed(2)),
      createdAt: now,
    };
  }

  public getClusterCount(chatId: number, clusterKey: string): number {
    const db = this.getDb(chatId);
    const row = db
      .prepare("SELECT COUNT(*) as c FROM causal_diagnoses WHERE cluster_key = ?")
      .get(clusterKey.toLowerCase()) as { c: number };
    return row.c;
  }

  public listFailureClusters(
    chatId: number,
    limit = 10,
  ): Array<{
    clusterKey: string;
    domain: string;
    faultStage: CausalFaultStage;
    epistemicType: string;
    occurrences: number;
    latestFix: string;
  }> {
    const db = this.getDb(chatId);
    const rows = db
      .prepare(
        `SELECT cluster_key, domain, fault_stage, epistemic_type, COUNT(*) as cnt,
                MAX(counterfactual_fix) as latest_fix
         FROM causal_diagnoses
         GROUP BY cluster_key, domain, fault_stage, epistemic_type
         ORDER BY cnt DESC, MAX(created_at) DESC
         LIMIT ?`,
      )
      .all(Math.max(1, Math.min(25, limit))) as Array<{
      cluster_key: string;
      domain: string;
      fault_stage: CausalFaultStage;
      epistemic_type: string;
      cnt: number;
      latest_fix: string;
    }>;
    return rows.map((r) => ({
      clusterKey: r.cluster_key,
      domain: r.domain,
      faultStage: r.fault_stage,
      epistemicType: r.epistemic_type,
      occurrences: r.cnt,
      latestFix: r.latest_fix,
    }));
  }

  // === 3. Deterministic Tool Preconditions (Double-Loop Anti-Omission Rules) ===

  public upsertToolPrecondition(
    chatId: number,
    input: {
      domain: string;
      keywords: string[];
      requiredTool: string;
      rationale: string;
    },
  ): ToolPreconditionRecord {
    const db = this.getDb(chatId);
    const domain = input.domain.toLowerCase();
    const cleanKws = Array.from(
      new Set(input.keywords.map((k) => normalizeVietnameseSearchText(k)).filter((k) => k.length >= 2)),
    ).slice(0, 10);

    // Deduplicate identical (domain, required_tool) active precondition by merging keywords
    const existing = db
      .prepare("SELECT * FROM tool_preconditions WHERE domain = ? AND required_tool = ? AND status = 'active' LIMIT 1")
      .get(domain, input.requiredTool) as
      | {
          id: string;
          domain: string;
          keywords_json: string;
          required_tool: string;
          rationale: string;
          status: "active" | "retired";
          triggered_count: number;
          created_at: string;
        }
      | undefined;

    if (existing) {
      const merged = Array.from(
        new Set([...(JSON.parse(existing.keywords_json || "[]") as string[]), ...cleanKws]),
      ).slice(0, 14);
      db.prepare("UPDATE tool_preconditions SET keywords_json = ?, rationale = ? WHERE id = ?").run(
        JSON.stringify(merged),
        input.rationale.slice(0, 220),
        existing.id,
      );
      return {
        id: existing.id,
        domain: existing.domain,
        keywords: merged,
        requiredTool: existing.required_tool,
        rationale: input.rationale.slice(0, 220),
        status: existing.status,
        triggeredCount: existing.triggered_count,
        createdAt: existing.created_at,
      };
    }

    const id = `pre_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO tool_preconditions (id, domain, keywords_json, required_tool, rationale, status, triggered_count, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', 0, ?)`,
    ).run(id, domain, JSON.stringify(cleanKws), input.requiredTool, input.rationale.slice(0, 220), now);

    return {
      id,
      domain,
      keywords: cleanKws,
      requiredTool: input.requiredTool,
      rationale: input.rationale.slice(0, 220),
      status: "active",
      triggeredCount: 0,
      createdAt: now,
    };
  }

  public listActivePreconditions(chatId: number): ToolPreconditionRecord[] {
    const db = this.getDb(chatId);
    const rows = db
      .prepare("SELECT * FROM tool_preconditions WHERE status = 'active' ORDER BY triggered_count DESC, created_at DESC LIMIT 30")
      .all() as Array<{
      id: string;
      domain: string;
      keywords_json: string;
      required_tool: string;
      rationale: string;
      status: "active" | "retired";
      triggered_count: number;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      domain: r.domain,
      keywords: JSON.parse(r.keywords_json || "[]") as string[],
      requiredTool: r.required_tool,
      rationale: r.rationale,
      status: r.status,
      triggeredCount: r.triggered_count,
      createdAt: r.created_at,
    }));
  }

  public incrementPreconditionTrigger(chatId: number, id: string): void {
    const db = this.getDb(chatId);
    db.prepare("UPDATE tool_preconditions SET triggered_count = triggered_count + 1 WHERE id = ?").run(id);
  }

  public retirePrecondition(chatId: number, id: string): void {
    const db = this.getDb(chatId);
    db.prepare("UPDATE tool_preconditions SET status = 'retired' WHERE id = ?").run(id);
  }

  // === 4. Frozen Regression Test Bank (`regression_cases`) ===

  public addRegressionCase(
    chatId: number,
    input: {
      domain: string;
      faultStage: CausalFaultStage;
      samplePrompt: string;
      requiredTool?: string | undefined;
      forbiddenPattern?: string | undefined;
      expectedInvariant: string;
    },
  ): RegressionCaseRecord {
    const db = this.getDb(chatId);
    const id = `reg_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = new Date().toISOString();
    const cleanPrompt = redactSensitiveText(input.samplePrompt.trim().slice(0, 320)).text;

    db.prepare(
      `INSERT INTO regression_cases
       (id, domain, fault_stage, sample_prompt, required_tool, forbidden_pattern, expected_invariant, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.domain.toLowerCase(),
      input.faultStage,
      cleanPrompt,
      input.requiredTool ?? null,
      input.forbiddenPattern ?? null,
      input.expectedInvariant.slice(0, 260),
      now,
    );

    return {
      id,
      domain: input.domain.toLowerCase(),
      faultStage: input.faultStage,
      samplePrompt: cleanPrompt,
      requiredTool: input.requiredTool,
      forbiddenPattern: input.forbiddenPattern,
      expectedInvariant: input.expectedInvariant.slice(0, 260),
      lastPassed: null,
      passCount: 0,
      failCount: 0,
      createdAt: now,
    };
  }

  public listRegressionCases(chatId: number, limit = 30): RegressionCaseRecord[] {
    const db = this.getDb(chatId);
    const rows = db
      .prepare("SELECT * FROM regression_cases ORDER BY created_at DESC LIMIT ?")
      .all(Math.max(1, Math.min(50, limit))) as Array<{
      id: string;
      domain: string;
      fault_stage: CausalFaultStage;
      sample_prompt: string;
      required_tool: string | null;
      forbidden_pattern: string | null;
      expected_invariant: string;
      last_passed: number | null;
      pass_count: number;
      fail_count: number;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      domain: r.domain,
      faultStage: r.fault_stage,
      samplePrompt: r.sample_prompt,
      requiredTool: r.required_tool ?? undefined,
      forbiddenPattern: r.forbidden_pattern ?? undefined,
      expectedInvariant: r.expected_invariant,
      lastPassed: r.last_passed === null ? null : r.last_passed === 1,
      passCount: r.pass_count,
      failCount: r.fail_count,
      createdAt: r.created_at,
    }));
  }

  public recordRegressionResult(chatId: number, id: string, passed: boolean): void {
    const db = this.getDb(chatId);
    if (passed) {
      db.prepare("UPDATE regression_cases SET last_passed = 1, pass_count = pass_count + 1 WHERE id = ?").run(id);
    } else {
      db.prepare("UPDATE regression_cases SET last_passed = 0, fail_count = fail_count + 1 WHERE id = ?").run(id);
    }
  }
}
