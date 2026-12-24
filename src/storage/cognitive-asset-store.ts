import { readProvenance, writeProvenance, type ProvenanceSource } from "./cognitive-provenance.js";
import crypto from "node:crypto";
import { normalizeKnowledgeClaim } from "./knowledge-corrections.js";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KNOWN_AI_ACTION_TYPES } from "../ai/action-schema.js";
import { isBotSelfMetaKnowledge } from "../shared/hygiene.js";
import { runAlgorithmTestCases, universalAlgorithmSchema } from "../ai/universal-compute.js";
import { redactSensitiveText } from "../security/pii-redactor.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import {
  blobToFloat32,
  cosineSimilarityNormalized,
  float32ToBlob,
  normalizeVietnameseSearchText,
} from "../shared/text-vector.js";
import {
  buildCognitiveFtsQuery as buildFtsQuery,
  buildCognitiveSearchText as buildSearchText,
  cognitiveAssetInputSchema,
  cognitiveTokenJaccard as tokenJaccard,
  computeFitnessScore,
  computeTemporalFreshness,
  customizableParamSchema,
  deidentifyTextForVault,
  initCognitiveTables,
  isBotUsageManualText,
  rowToCognitiveAsset as rowToAsset,
  type AssetDbRow,
  type CognitiveAssetInput,
  type CognitiveAssetRecord,
  type CognitiveAssetSearchHit,
  type CognitiveAssetType,
  type CognitiveAssetVersionSnapshot,
  type CognitiveEmbeddingAspect,
  type CognitiveLifecycle,
  type CognitiveLinkRecord,
  type CognitiveLinkRelation,
  type CustomizableParam,
  type EnrichmentLogEntry,
  type SimpleTextEmbedder,
} from "./cognitive-schema.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import { detectMemoryPoisoning } from "./rag-trust.js";

export {
  cognitiveAssetInputSchema,
  computeFitnessScore,
  computeTemporalFreshness,
  customizableParamSchema,
  deidentifyTextForVault,
  isBotUsageManualText,
};
export type {
  CognitiveAssetInput,
  CognitiveAssetRecord,
  CognitiveAssetSearchHit,
  CognitiveAssetType,
  CognitiveAssetVersionSnapshot,
  CognitiveEmbeddingAspect,
  CognitiveLifecycle,
  CognitiveLinkRecord,
  CognitiveLinkRelation,
  CustomizableParam,
  EnrichmentLogEntry,
  SimpleTextEmbedder,
};

/**
 * v15.1 Fix [H-3]: Single source of truth for embedding ALL aspects (`full` + `trigger` + `mechanism`)
 * of a Cognitive Asset across AutoCompiler, CognitiveActions, and `/brain migrate` so dual-aspect vectors never go stale!
 */
export async function embedCognitiveAssetAllAspects(
  store: CognitiveAssetStore,
  embedder: SimpleTextEmbedder | undefined,
  target: number | "vault",
  asset: CognitiveAssetRecord,
): Promise<boolean> {
  if (!embedder) return false;
  const model = embedder.modelId;
  const fullText = `${asset.title} | ${asset.problemArchetype} | ${asset.coreMechanism} | ${asset.domainRules.join(" ")}`;
  const triggerText = `Bài toán triệu chứng: ${asset.problemArchetype} | ${asset.title}`;
  const mechToolTag = asset.requiredTools.length > 0 ? ` | Tools: ${asset.requiredTools.join(", ")}` : "";
  const mechText = `Cơ chế giải pháp quy tắc: ${asset.coreMechanism} | ${asset.domainRules.join(" ; ")}${mechToolTag}`;

  const [fullVec, trigVec, mechVec] = await Promise.all([
    embedder.embed(fullText).catch(() => null),
    embedder.embed(triggerText).catch(() => null),
    embedder.embed(mechText).catch(() => null),
  ]);
  const current = store.getAssetById(target, asset.id);
  if (!current || current.version !== asset.version || current.lifecycle === "extinct" || current.lifecycle === "mutated") return false;
  if (fullVec) store.saveEmbedding(target, asset.id, model, fullVec);
  if (trigVec) store.saveAspectEmbedding(target, asset.id, "trigger", model, trigVec);
  if (mechVec) store.saveAspectEmbedding(target, asset.id, "mechanism", model, mechVec);
  return Boolean(fullVec || trigVec || mechVec);
}

export class CognitiveAssetStore {
  private readonly sandbox: SandboxFs;
  private readonly memoryDb: GroupMemoryDb;
  private readonly initializedChats = new Set<number>();
  private vaultDb: DatabaseSync | null = null;

  constructor(sandbox: SandboxFs, memoryDb: GroupMemoryDb) {
    this.sandbox = sandbox;
    this.memoryDb = memoryDb;
  }

  private getGroupDb(chatId: number): DatabaseSync {
    const db = this.memoryDb.getGroupDatabase(chatId);
    if (!this.initializedChats.has(chatId)) {
      initCognitiveTables(db);
      this.initializedChats.add(chatId);
    }
    return db;
  }

  private getVaultDb(): DatabaseSync {
    if (this.vaultDb) return this.vaultDb;
    const vaultDir = path.join(this.sandbox.rootDir, ".bot");
    fs.mkdirSync(vaultDir, { recursive: true });
    const db = new DatabaseSync(path.join(vaultDir, "knowledge_vault.sqlite"));
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    initCognitiveTables(db);
    this.vaultDb = db;
    return db;
  }

  public closeVault(): void {
    if (this.vaultDb) {
      try {
        this.vaultDb.close();
      } catch {
        // Ignore already closed
      }
      this.vaultDb = null;
    }
  }

  private resolveDb(chatId: number | "vault"): { db: DatabaseSync; scope: "group" | "vault" } {
    if (chatId === "vault") {
      return { db: this.getVaultDb(), scope: "vault" };
    }
    return { db: this.getGroupDb(chatId), scope: "group" };
  }

  /**
   * Validates, safety-checks, deduplicates (or enriches if near-duplicate!), and persists a Cognitive Asset.
   */
  public upsertAsset(
    target: number | "vault",
    rawInput: Partial<CognitiveAssetInput> & {
      assetType: CognitiveAssetType;
      problemArchetype: string;
      title: string;
      coreMechanism: string;
    },
  ): { asset: CognitiveAssetRecord | null; action: "created" | "enriched" | "rejected"; reason?: string } {
    const parsed = cognitiveAssetInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      return { asset: null, action: "rejected", reason: parsed.error.issues[0]?.message ?? "Invalid schema" };
    }
    const input = parsed.data;

    // Validate executableDsl strictly via Zero-Eval Zod schema + attached unit test cases if provided
    let validatedDsl: Record<string, unknown> | undefined;
    if (input.executableDsl) {
      const dslCheck = universalAlgorithmSchema.safeParse(input.executableDsl);
      if (!dslCheck.success) {
        return {
          asset: null,
          action: "rejected",
          reason: `executableDsl không hợp lệ: ${dslCheck.error.issues[0]?.message ?? "schema error"}`,
        };
      }
      const tcRes = runAlgorithmTestCases(dslCheck.data as unknown as Record<string, unknown>);
      if (tcRes.failed > 0) {
        return {
          asset: null,
          action: "rejected",
          reason: `executableDsl thất bại ${tcRes.failed}/${tcRes.total} unit test case đính kèm.`,
        };
      }
      validatedDsl = dslCheck.data as unknown as Record<string, unknown>;
    }

    // Security & Hygiene Firewall (blocks prompt injection & bot self-limitation pollution)
    const combinedText = [
      input.title,
      input.coreMechanism,
      ...input.domainRules,
      ...input.thinkingSteps,
      ...input.failureBoundaries,
    ].join(" ");
    if (detectMemoryPoisoning(combinedText).poisoned) {
      return { asset: null, action: "rejected", reason: "Blocked by Memory Poisoning Firewall" };
    }
    if (isBotSelfMetaKnowledge(input.title, input.problemArchetype, input.coreMechanism)) {
      return { asset: null, action: "rejected", reason: "Blocked transient bot self-limitation claim" };
    }
    if (
      (input.createdBy.startsWith("Migration(") || input.createdBy.startsWith("AutoCompiler(")) &&
      isBotUsageManualText(input.title, `${input.problemArchetype} ${input.coreMechanism}`)
    ) {
      return { asset: null, action: "rejected", reason: "Skipped bot usage manual (kept in knowledge_items)" };
    }

    const { db, scope } = this.resolveDb(target);
    const cleanText = (s: string) => (scope === "vault" ? deidentifyTextForVault(s) : redactSensitiveText(s).text);
    const title = cleanText(input.title);
    const problemArchetype = cleanText(input.problemArchetype);
    const coreMechanism = cleanText(input.coreMechanism);
    const domainRules = input.domainRules.map(cleanText).filter((s) => s.length >= 5);
    const thinkingSteps = input.thinkingSteps.map(cleanText).filter((s) => s.length >= 4);
    const failureBoundaries = input.failureBoundaries.map(cleanText).filter((s) => s.length >= 5);
    const requiredTools = Array.from(
      new Set((input.requiredTools ?? []).filter((t) => KNOWN_AI_ACTION_TYPES.has(t))),
    ).slice(0, 6);
    const domain = input.domain.toLowerCase();
    const automated = input.createdBy.startsWith("AutoCompiler(") || input.createdBy.startsWith("SleepMiner(");
    if (automated) {
      const retired = db.prepare(`SELECT core_mechanism FROM cognitive_assets
        WHERE domain = ? AND lifecycle IN ('extinct', 'mutated') ORDER BY updated_at DESC LIMIT 2001`)
        .all(domain) as Array<{ core_mechanism: string }>;
      if (retired.length > 2000 || retired.some(row =>
        normalizeKnowledgeClaim(row.core_mechanism) === normalizeKnowledgeClaim(coreMechanism))) {
        return { asset: null, action: "rejected", reason: "retired_asset_requires_review" };
      }
    }

    // Near-duplicate check -> ENRICH existing asset instead of spawning a dead duplicate!
    const existingRows = db
      .prepare(
        `SELECT * FROM cognitive_assets
         WHERE domain = ? AND lifecycle NOT IN ('extinct', 'mutated')
         ORDER BY updated_at DESC LIMIT 25`,
      )
      .all(domain) as unknown as AssetDbRow[];

    for (const row of existingRows) {
      const titleSim = tokenJaccard(row.title, title);
      const mechSim = tokenJaccard(row.core_mechanism, coreMechanism);
      if (titleSim >= 0.72 || mechSim >= 0.75) {
        if (target === "vault" && !this.isAssetEligible(target, row.id, row.version)) {
          return { asset: null, action: "rejected", reason: "vault_lineage_requires_review" };
        }
        if (automated && row.lifecycle !== "candidate") {
          return { asset: null, action: "rejected", reason: "existing_asset_requires_review" };
        }
        const enriched = this.enrichAsset(target, row.id, {
          addRules: domainRules,
          addThinkingSteps: thinkingSteps,
          addParams: input.customizableParams,
          addFailureBoundaries: failureBoundaries,
          addRequiredTools: requiredTools,
          executableDsl: validatedDsl,
          note: `Tự hợp nhất tri thức gần trùng (${input.createdBy})`,
          source: input.createdBy,
        });
        if (enriched && input.parentIds.length) {
          const parents = [...new Set([...enriched.parentIds, ...input.parentIds])];
          db.prepare("UPDATE cognitive_assets SET parent_ids_json = ? WHERE id = ?").run(JSON.stringify(parents), enriched.id);
          enriched.parentIds = parents;
          this.captureParents(target, enriched);
        }
        return { asset: enriched, action: "enriched" };
      }
    }

    const id = `${scope === "vault" ? "vlt" : "cog"}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = new Date().toISOString();
    const lifecycle: CognitiveLifecycle = input.lifecycle ?? "candidate";
    const fitness = computeFitnessScore({ lifecycle, appliedCount: 0, helpedCount: 0, regressedCount: 0 });
    const searchText = buildSearchText({
      domain,
      problemArchetype,
      title,
      coreMechanism,
      domainRules,
      thinkingSteps,
      failureBoundaries,
      requiredTools,
    });
    const log: EnrichmentLogEntry[] = [
      { version: 1, date: now.slice(0, 10), note: "Khởi tạo tài sản tri thức", source: input.createdBy },
    ];

    db.prepare(
      `INSERT INTO cognitive_assets
       (id, asset_type, domain, problem_archetype, title, core_mechanism,
        domain_rules_json, thinking_steps_json, params_json, failure_boundaries_json,
        required_tools_json, executable_dsl_json, version, enrichment_log_json, parent_ids_json,
        lifecycle, retrieved_count, applied_count, helped_count, regressed_count,
        fitness_score, search_text, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.assetType,
      domain,
      problemArchetype,
      title,
      coreMechanism,
      JSON.stringify(domainRules),
      JSON.stringify(thinkingSteps),
      JSON.stringify(input.customizableParams),
      JSON.stringify(failureBoundaries),
      JSON.stringify(requiredTools),
      validatedDsl ? JSON.stringify(validatedDsl) : null,
      JSON.stringify(log),
      JSON.stringify(input.parentIds),
      lifecycle,
      fitness,
      searchText,
      input.createdBy.slice(0, 80),
      now,
      now,
    );
    db.prepare("INSERT INTO cognitive_assets_fts (id, domain, search_text) VALUES (?, ?, ?)").run(
      id,
      domain,
      searchText,
    );

    const created = this.getAssetById(target, id);
    if (created) {
      this.saveVersionSnapshot(db, created, "Khởi tạo tài sản tri thức", input.createdBy);
      this.captureParents(target, created);
    }
    return { asset: created, action: "created" };
  }

  private saveVersionSnapshot(
    db: DatabaseSync,
    asset: CognitiveAssetRecord,
    note: string,
    source: string,
  ): void {
    const snap: CognitiveAssetVersionSnapshot = {
      assetId: asset.id,
      version: asset.version,
      title: asset.title,
      coreMechanism: asset.coreMechanism,
      domainRules: asset.domainRules,
      thinkingSteps: asset.thinkingSteps,
      customizableParams: asset.customizableParams,
      failureBoundaries: asset.failureBoundaries,
      requiredTools: asset.requiredTools,
      executableDsl: asset.executableDsl,
      note: note.slice(0, 180),
      source: source.slice(0, 80),
      createdAt: new Date().toISOString(),
    };
    db.prepare(
      `INSERT OR REPLACE INTO cognitive_asset_versions
       (asset_id, version, snapshot_json, note, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(asset.id, asset.version, JSON.stringify(snap), snap.note, snap.source, snap.createdAt);
  }

  public listAssetVersions(
    target: number | "vault",
    assetId: string,
  ): CognitiveAssetVersionSnapshot[] {
    const { db } = this.resolveDb(target);
    const rows = db
      .prepare(
        "SELECT snapshot_json FROM cognitive_asset_versions WHERE asset_id = ? ORDER BY version DESC LIMIT 20",
      )
      .all(assetId) as Array<{ snapshot_json: string }>;
    return rows.map((r) => JSON.parse(r.snapshot_json) as CognitiveAssetVersionSnapshot);
  }

  /**
   * v15.1 Fix [M-3]: Idempotently backfills baseline version snapshots for any existing assets
   * created before v15 so `/brain versions` immediately works on all live assets!
   */
  public ensureBaselineSnapshots(target: number | "vault"): number {
    const { db, scope } = this.resolveDb(target);
    const rows = db
      .prepare(
        `SELECT a.* FROM cognitive_assets a
         LEFT JOIN cognitive_asset_versions v ON v.asset_id = a.id
         WHERE a.lifecycle NOT IN ('extinct', 'mutated') AND v.asset_id IS NULL
         LIMIT 100`,
      )
      .all() as unknown as AssetDbRow[];
    for (const r of rows) {
      const asset = rowToAsset(r, scope);
      this.saveVersionSnapshot(db, asset, "Baseline snapshot ban đầu", asset.createdBy);
    }
    return rows.length;
  }

  /**
   * Safe Non-Destructive Rollback (v15): restores a previous snapshot (`targetVersion`)
   * as a new monotonically increasing version so audit history is 100% preserved!
   */
  public rollbackAssetVersion(
    target: number | "vault",
    assetId: string,
    targetVersion: number,
    actor = "Admin",
  ): CognitiveAssetRecord | null {
    const existing = this.getAssetById(target, assetId);
    if (!existing) return null;
    const { db } = this.resolveDb(target);
    const row = db
      .prepare("SELECT snapshot_json FROM cognitive_asset_versions WHERE asset_id = ? AND version = ?")
      .get(assetId, targetVersion) as { snapshot_json: string } | undefined;
    if (!row) return null;

    const snap = JSON.parse(row.snapshot_json) as CognitiveAssetVersionSnapshot;
    const nextVersion = existing.version + 1;
    const now = new Date().toISOString();
    const note = `Khôi phục (rollback) về nội dung phiên bản v${targetVersion}`;
    const nextLog: EnrichmentLogEntry[] = [
      ...existing.enrichmentLog.slice(-14),
      { version: nextVersion, date: now.slice(0, 10), note, source: actor.slice(0, 60) },
    ];
    const searchText = buildSearchText({
      domain: existing.domain,
      problemArchetype: existing.problemArchetype,
      title: snap.title,
      coreMechanism: snap.coreMechanism,
      domainRules: snap.domainRules,
      thinkingSteps: snap.thinkingSteps,
      failureBoundaries: snap.failureBoundaries,
      requiredTools: snap.requiredTools ?? existing.requiredTools,
    });

    db.prepare(
      `UPDATE cognitive_assets
       SET title = ?, core_mechanism = ?, domain_rules_json = ?, thinking_steps_json = ?,
           params_json = ?, failure_boundaries_json = ?, required_tools_json = ?, executable_dsl_json = ?,
           version = ?, enrichment_log_json = ?, search_text = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      snap.title,
      snap.coreMechanism,
      JSON.stringify(snap.domainRules),
      JSON.stringify(snap.thinkingSteps),
      JSON.stringify(snap.customizableParams),
      JSON.stringify(snap.failureBoundaries),
      JSON.stringify(snap.requiredTools ?? existing.requiredTools),
      snap.executableDsl ? JSON.stringify(snap.executableDsl) : null,
      nextVersion,
      JSON.stringify(nextLog),
      searchText,
      now,
      assetId,
    );
    db.prepare("DELETE FROM cognitive_assets_fts WHERE id = ?").run(assetId);
    db.prepare("INSERT INTO cognitive_assets_fts (id, domain, search_text) VALUES (?, ?, ?)").run(
      assetId,
      existing.domain,
      searchText,
    );

    const restored = this.getAssetById(target, assetId);
    if (restored) {
      this.saveVersionSnapshot(db, restored, note, actor);
    }
    return restored;
  }

  public getAssetById(target: number | "vault", id: string): CognitiveAssetRecord | null {
    const { db, scope } = this.resolveDb(target);
    const row = db
      .prepare("SELECT * FROM cognitive_assets WHERE id = ?")
      .get(id) as unknown as AssetDbRow | undefined;
    return row ? rowToAsset(row, scope) : null;
  }

  /**
   * Resolves an asset from either the group DB or the Global Vault seamlessly.
   */
  public findAssetAcrossScopes(chatId: number, id: string): CognitiveAssetRecord | null {
    const target = this.getAssetById(chatId, id) ? chatId : "vault";
    return this.isAssetEligible(target, id) ? this.getAssetById(target, id) : null;
  }

  private captureParents(target: number | "vault", asset: CognitiveAssetRecord): void {
    const sources: ProvenanceSource[] = [];
    for (const id of asset.parentIds) {
      const parentTarget = this.getAssetById(target, id) ? target : "vault";
      const parent = this.getAssetById(parentTarget, id);
      if (parent && parent.id !== asset.id) sources.push({ target: parentTarget, id, version: parent.version });
    }
    writeProvenance(this.resolveDb(target).db, asset, sources);
  }

  /** Fresh recursive checks are intentionally uncached; correction in a source invalidates copies immediately. */
  public isAssetEligible(target: number | "vault", id: string, version?: number,
    visiting = new Set<string>(), budget = { remaining: 128 }): boolean {
    const key = `${target}:${id}`;
    if (--budget.remaining < 0 || visiting.size >= 32 || visiting.has(key)) return false;
    try {
      const asset = this.getAssetById(target, id);
      if (!asset || (version !== undefined && asset.version !== version)
        || asset.lifecycle === "extinct" || asset.lifecycle === "mutated") return false;
      const sources = readProvenance(this.resolveDb(target).db, asset);
      if (target === "vault" && !sources.length) return false; // Legacy origin needs owner review.
      if (asset.parentIds.some(parent => !sources.some(source => source.id === parent))) return false;
      const next = new Set(visiting).add(key);
      return sources.every(source => (source.target === "vault" || Number.isSafeInteger(source.target))
        && this.isAssetEligible(source.target, source.id, source.version, next, budget));
    } catch { return false; } // Missing/disabled source DB cannot authorize use.
  }

  public listAssets(
    target: number | "vault",
    options?: {
      assetType?: CognitiveAssetType | undefined;
      domain?: string | undefined;
      includeExtinct?: boolean | undefined;
      limit?: number | undefined;
    },
  ): CognitiveAssetRecord[] {
    const { db, scope } = this.resolveDb(target);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!options?.includeExtinct) {
      clauses.push("lifecycle NOT IN ('extinct', 'mutated')");
    }
    if (options?.assetType) {
      clauses.push("asset_type = ?");
      params.push(options.assetType);
    }
    if (options?.domain) {
      clauses.push("domain = ?");
      params.push(options.domain.toLowerCase());
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(50, options?.limit ?? 20));
    const rows = db
      .prepare(`SELECT * FROM cognitive_assets ${where} ORDER BY fitness_score DESC, updated_at DESC LIMIT ?`)
      .all(...params, limit) as unknown as AssetDbRow[];
    return rows.map((r) => rowToAsset(r, scope));
  }

  /**
   * Continuous Retroactive Enrichment (`v1 -> v2 -> v3`):
   * Merges new rules, thinking steps, customizable parameters, failure boundaries, or updated DSL
   * into an existing asset while keeping a full version changelog!
   */
  public enrichAsset(
    target: number | "vault",
    id: string,
    delta: {
      coreMechanismAppend?: string | undefined;
      addRules?: string[] | undefined;
      addThinkingSteps?: string[] | undefined;
      addParams?: CustomizableParam[] | undefined;
      addFailureBoundaries?: string[] | undefined;
      addRequiredTools?: string[] | undefined;
      executableDsl?: Record<string, unknown> | undefined;
      note: string;
      source: string;
    },
  ): CognitiveAssetRecord | null {
    const existing = this.getAssetById(target, id);
    if (!existing || existing.lifecycle === "extinct" || existing.lifecycle === "mutated") return null;

    const { db, scope } = this.resolveDb(target);
    const cleanText = (s: string) => (scope === "vault" ? deidentifyTextForVault(s) : redactSensitiveText(s).text);

    const mergeStrings = (cur: string[], add?: string[], maxLen = 10): string[] => {
      if (!add || add.length === 0) return cur;
      const out = [...cur];
      for (const raw of add) {
        const cleaned = cleanText(raw);
        if (cleaned.length < 4 || detectMemoryPoisoning(cleaned).poisoned) continue;
        if (out.some((o) => tokenJaccard(o, cleaned) >= 0.72)) continue;
        out.push(cleaned);
        if (out.length >= maxLen) break;
      }
      return out;
    };

    const nextRules = mergeStrings(existing.domainRules, delta.addRules, 12);
    const nextSteps = mergeStrings(existing.thinkingSteps, delta.addThinkingSteps, 10);
    const nextBoundaries = mergeStrings(existing.failureBoundaries, delta.addFailureBoundaries, 10);
    const nextRequiredTools = Array.from(
      new Set([
        ...existing.requiredTools,
        ...(delta.addRequiredTools ?? []).filter((t) => KNOWN_AI_ACTION_TYPES.has(t)),
      ]),
    ).slice(0, 6);

    const nextParams = [...existing.customizableParams];
    for (const p of delta.addParams ?? []) {
      if (!nextParams.some((ep) => ep.name.toLowerCase() === p.name.toLowerCase()) && nextParams.length < 10) {
        nextParams.push(p);
      }
    }

    let nextMech = existing.coreMechanism;
    if (delta.coreMechanismAppend && delta.coreMechanismAppend.trim().length >= 8) {
      const cleanedAppend = cleanText(delta.coreMechanismAppend);
      if (!detectMemoryPoisoning(cleanedAppend).poisoned && tokenJaccard(nextMech, cleanedAppend) < 0.7) {
        nextMech = `${nextMech} | Bổ sung: ${cleanedAppend}`.slice(0, 1100);
      }
    }

    let nextDsl = existing.executableDsl;
    if (delta.executableDsl) {
      const check = universalAlgorithmSchema.safeParse(delta.executableDsl);
      if (check.success) {
        const candidateDsl = check.data as unknown as Record<string, unknown>;
        const tcRes = runAlgorithmTestCases(candidateDsl);
        if (tcRes.failed === 0) {
          nextDsl = candidateDsl;
        }
      }
    }

    // No-op diff guard (Audit H-1): NEVER inflate version or changelog if nothing actually changed!
    const dslChanged = JSON.stringify(nextDsl ?? null) !== JSON.stringify(existing.executableDsl ?? null);
    const hasRealChange =
      nextMech !== existing.coreMechanism ||
      nextRules.length > existing.domainRules.length ||
      nextSteps.length > existing.thinkingSteps.length ||
      nextBoundaries.length > existing.failureBoundaries.length ||
      nextParams.length > existing.customizableParams.length ||
      nextRequiredTools.length > existing.requiredTools.length ||
      dslChanged;
    if (!hasRealChange) {
      return existing;
    }

    const nextVersion = existing.version + 1;
    const now = new Date().toISOString();
    const nextLog: EnrichmentLogEntry[] = [
      ...existing.enrichmentLog.slice(-14),
      {
        version: nextVersion,
        date: now.slice(0, 10),
        note: cleanText(delta.note).slice(0, 180),
        source: delta.source.slice(0, 60),
      },
    ];

    const searchText = buildSearchText({
      domain: existing.domain,
      problemArchetype: existing.problemArchetype,
      title: existing.title,
      coreMechanism: nextMech,
      domainRules: nextRules,
      thinkingSteps: nextSteps,
      failureBoundaries: nextBoundaries,
      requiredTools: nextRequiredTools,
    });

    db.prepare(
      `UPDATE cognitive_assets
       SET core_mechanism = ?, domain_rules_json = ?, thinking_steps_json = ?,
           params_json = ?, failure_boundaries_json = ?, required_tools_json = ?, executable_dsl_json = ?,
           version = ?, enrichment_log_json = ?, search_text = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextMech,
      JSON.stringify(nextRules),
      JSON.stringify(nextSteps),
      JSON.stringify(nextParams),
      JSON.stringify(nextBoundaries),
      JSON.stringify(nextRequiredTools),
      nextDsl ? JSON.stringify(nextDsl) : null,
      nextVersion,
      JSON.stringify(nextLog),
      searchText,
      now,
      id,
    );
    db.prepare("DELETE FROM cognitive_assets_fts WHERE id = ?").run(id);
    db.prepare("INSERT INTO cognitive_assets_fts (id, domain, search_text) VALUES (?, ?, ?)").run(
      id,
      existing.domain,
      searchText,
    );

    // Ensure v1 baseline snapshot exists before recording new version (backfills pre-v15 assets safely!)
    const hasPrevSnap = db
      .prepare("SELECT 1 FROM cognitive_asset_versions WHERE asset_id = ? AND version = ?")
      .get(id, existing.version);
    if (!hasPrevSnap) {
      this.saveVersionSnapshot(db, existing, "Baseline snapshot trước khi nâng cấp", "Migration");
    }

    const updated = this.getAssetById(target, id);
    if (updated) {
      this.saveVersionSnapshot(db, updated, delta.note, delta.source);
      writeProvenance(db, updated, readProvenance(db, existing));
    }
    return updated;
  }

  /**
   * Supersedes an outdated/conflicting asset cleanly: links `newAssetId --supersedes--> oldAssetId`
   * and transitions the old asset to `mutated` so it no longer competes in RAG!
   */
  public supersedeAsset(
    target: number | "vault",
    oldAssetId: string,
    newAssetId: string,
    rationale: string,
  ): void {
    if (!oldAssetId || !newAssetId || oldAssetId === newAssetId) return;
    const oldAsset = this.getAssetById(target, oldAssetId);
    const newAsset = this.getAssetById(target, newAssetId);
    if (!oldAsset || !newAsset || oldAsset.lifecycle === "canonical"
      || oldAsset.lifecycle === "extinct" || oldAsset.lifecycle === "mutated"
      || newAsset.lifecycle === "extinct" || newAsset.lifecycle === "mutated") return;
    const { db } = this.resolveDb(target);
    db.exec("SAVEPOINT cognitive_correction");
    try {
      this.addLink(target, newAssetId, oldAssetId, "supersedes", rationale);
      db.prepare(
        "UPDATE cognitive_assets SET lifecycle = 'mutated', fitness_score = 0, updated_at = ? WHERE id = ?",
      ).run(new Date().toISOString(), oldAssetId);
      db.exec("RELEASE cognitive_correction");
    } catch (error) {
      db.exec("ROLLBACK TO cognitive_correction; RELEASE cognitive_correction");
      throw error;
    }
  }

  /**
   * Adds a directed Zettelkasten relationship between two assets.
   */
  public addLink(
    target: number | "vault",
    fromId: string,
    toId: string,
    relation: CognitiveLinkRelation,
    rationale = "",
  ): void {
    if (!fromId || !toId || fromId === toId) return;
    const { db } = this.resolveDb(target);
    db.prepare(
      `INSERT OR REPLACE INTO cognitive_links (from_id, to_id, relation, rationale, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(fromId, toId, relation, rationale.slice(0, 180), new Date().toISOString());
  }

  public getLinksForAsset(target: number | "vault", assetId: string): CognitiveLinkRecord[] {
    const { db } = this.resolveDb(target);
    const rows = db
      .prepare("SELECT from_id, to_id, relation, rationale, created_at FROM cognitive_links WHERE from_id = ? OR to_id = ? LIMIT 12")
      .all(assetId, assetId) as Array<{
      from_id: string;
      to_id: string;
      relation: CognitiveLinkRelation;
      rationale: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      fromId: r.from_id,
      toId: r.to_id,
      relation: r.relation,
      rationale: r.rationale,
      createdAt: r.created_at,
    }));
  }

  public saveEmbedding(target: number | "vault", assetId: string, model: string, vec: Float32Array): void {
    const { db } = this.resolveDb(target);
    db.prepare(
      `INSERT OR REPLACE INTO cognitive_embeddings (asset_id, model, dim, vec, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(assetId, model, vec.length, float32ToBlob(vec), new Date().toISOString());
  }

  /**
   * Dual-Aspect Embedding storage (v15): stores separate `trigger` (problem/symptom)
   * and `mechanism` (solution/rules) vectors alongside legacy `full` vector.
   */
  public saveAspectEmbedding(
    target: number | "vault",
    assetId: string,
    aspect: CognitiveEmbeddingAspect,
    model: string,
    vec: Float32Array,
  ): void {
    if (aspect === "full") {
      this.saveEmbedding(target, assetId, model, vec);
      return;
    }
    const { db } = this.resolveDb(target);
    db.prepare(
      `INSERT OR REPLACE INTO cognitive_aspect_embeddings (asset_id, aspect, model, dim, vec, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(assetId, aspect, model, vec.length, float32ToBlob(vec), new Date().toISOString());
  }

  /**
   * Returns only active assets missing a vector embedding for `model` (Audit H-1: avoids redundant ONNX runs on restart).
   */
  public listAssetsMissingEmbeddings(
    target: number | "vault",
    model: string,
    limit = 40,
  ): CognitiveAssetRecord[] {
    const { db, scope } = this.resolveDb(target);
    const rows = db
      .prepare(
        `SELECT a.* FROM cognitive_assets a
         LEFT JOIN cognitive_embeddings e ON e.asset_id = a.id AND e.model = ?
         WHERE a.lifecycle NOT IN ('extinct', 'mutated') AND e.asset_id IS NULL
         ORDER BY a.updated_at DESC LIMIT ?`,
      )
      .all(model, Math.max(1, Math.min(100, limit))) as unknown as AssetDbRow[];
    return rows.map((r) => rowToAsset(r, scope));
  }

  /**
   * Returns active assets missing either `trigger` or `mechanism` dual-aspect vector for `model` (v15).
   */
  public listAssetsMissingDualAspectEmbeddings(
    target: number | "vault",
    model: string,
    limit = 40,
  ): CognitiveAssetRecord[] {
    const { db, scope } = this.resolveDb(target);
    const rows = db
      .prepare(
        `SELECT a.* FROM cognitive_assets a
         LEFT JOIN cognitive_aspect_embeddings et ON et.asset_id = a.id AND et.aspect = 'trigger' AND et.model = ?
         LEFT JOIN cognitive_aspect_embeddings em ON em.asset_id = a.id AND em.aspect = 'mechanism' AND em.model = ?
         WHERE a.lifecycle NOT IN ('extinct', 'mutated')
           AND (et.asset_id IS NULL OR em.asset_id IS NULL)
         ORDER BY a.updated_at DESC LIMIT ?`,
      )
      .all(model, model, Math.max(1, Math.min(100, limit))) as unknown as AssetDbRow[];
    return rows.map((r) => rowToAsset(r, scope));
  }

  /**
   * Hybrid BM25 + 384d Vector RRF + Darwinian Fitness Retrieval across Group DB and Global Vault.
   */
  public searchHybrid(
    chatId: number,
    query: string,
    options?: {
      queryVector?: Float32Array | null | undefined;
      assetTypes?: CognitiveAssetType[] | undefined;
      domain?: string | undefined;
      includeGlobalVault?: boolean | undefined;
      limit?: number | undefined;
    },
  ): CognitiveAssetSearchHit[] {
    const scopes: Array<number | "vault"> = [chatId];
    if (options?.includeGlobalVault !== false) {
      scopes.push("vault");
    }

    const combined: CognitiveAssetSearchHit[] = [];
    const seenTitleFingerprints = new Set<string>();
    const ftsQuery = buildFtsQuery(query);
    const allowedTypes = options?.assetTypes ? new Set(options.assetTypes) : null;

    for (const target of scopes) {
      const { db, scope } = this.resolveDb(target);
      const bm25Ranks = new Map<string, number>();
      if (ftsQuery) {
        try {
          const ftsRows = db
            .prepare("SELECT id FROM cognitive_assets_fts WHERE cognitive_assets_fts MATCH ? ORDER BY bm25(cognitive_assets_fts) LIMIT 20")
            .all(ftsQuery) as Array<{ id: string }>;
          ftsRows.forEach((r, idx) => bm25Ranks.set(r.id, idx + 1));
        } catch {
          // Ignore FTS edge cases
        }
      }

      const vecScores = new Map<string, number>();
      if (options?.queryVector && options.queryVector.length > 0) {
        const bestCosByAsset = new Map<string, number>();
        const embRows = db
          .prepare("SELECT asset_id, vec FROM cognitive_embeddings")
          .all() as Array<{ asset_id: string; vec: Uint8Array }>;
        for (const e of embRows) {
          const cos = cosineSimilarityNormalized(options.queryVector, blobToFloat32(e.vec));
          if (cos >= 0.48) {
            const prev = bestCosByAsset.get(e.asset_id) ?? -1;
            if (cos > prev) bestCosByAsset.set(e.asset_id, cos);
          }
        }
        // v15 Dual-Aspect Embeddings (`trigger` + `mechanism`): take max cosine per asset!
        const aspectRows = db
          .prepare("SELECT asset_id, vec FROM cognitive_aspect_embeddings")
          .all() as Array<{ asset_id: string; vec: Uint8Array }>;
        for (const e of aspectRows) {
          const cos = cosineSimilarityNormalized(options.queryVector, blobToFloat32(e.vec));
          if (cos >= 0.48) {
            const prev = bestCosByAsset.get(e.asset_id) ?? -1;
            if (cos > prev) bestCosByAsset.set(e.asset_id, cos);
          }
        }
        const scoredVecs = [...bestCosByAsset.entries()]
          .map(([id, cos]) => ({ id, cos }))
          .sort((a, b) => b.cos - a.cos);
        for (const sv of scoredVecs.slice(0, 20)) {
          vecScores.set(sv.id, sv.cos);
        }
      }

      // Only evaluate candidates with real lexical (BM25) or semantic (cosine >= 0.48) match!
      // Domain serves strictly as a ranking tie-breaker boost, NEVER an unconditional dump.
      const candidateIds = new Set<string>([...bm25Ranks.keys(), ...vecScores.keys()]);

      const vecRankList = [...vecScores.entries()].sort((a, b) => b[1] - a[1]);
      const vecRankMap = new Map<string, number>(vecRankList.map(([id], idx) => [id, idx + 1]));

      for (const id of candidateIds) {
        const asset = this.getAssetById(target, id);
        if (!asset || !this.isAssetEligible(target, id, asset.version)) continue;
        if (allowedTypes && !allowedTypes.has(asset.assetType)) continue;

        const fp = normalizeVietnameseSearchText(asset.title);
        if (seenTitleFingerprints.has(fp)) continue;
        seenTitleFingerprints.add(fp);

        const rBm25 = bm25Ranks.get(id);
        const rVec = vecRankMap.get(id);
        const cos = vecScores.get(id);
        const rrf =
          (rBm25 ? 1 / (40 + rBm25) : 0) +
          (rVec ? 1.25 / (40 + rVec) : 0) +
          (options?.domain && asset.domain === options.domain.toLowerCase() ? 0.015 : 0);
        const fitnessMult = 0.75 + asset.fitnessScore * 0.5;
        const freshness = computeTemporalFreshness(asset);
        const score = Number((rrf * fitnessMult * freshness.multiplier).toFixed(5));
        if (score <= 0) continue;

        combined.push({
          asset,
          score,
          cosine: cos !== undefined ? Number(cos.toFixed(4)) : undefined,
          bm25Rank: rBm25,
          neighbors: this.getLinksForAsset(scope === "vault" ? "vault" : chatId, id),
        });
      }
    }

    combined.sort((a, b) => b.score - a.score);
    return combined.slice(0, Math.max(1, options?.limit ?? 6));
  }

  /**
   * Darwinian Selection Engine:
   * Updates retrieval/application/helped/regressed counters, recomputes fitness score,
   * activates used candidates and auto-retires failing ones. Transfer validation is separate.
   */
  public recordOutcome(
    chatId: number,
    assetIds: string[],
    outcome: "retrieved" | "applied" | "helped" | "regressed",
  ): { verifiedIds: string[]; extinctIds: string[] } {
    const verifiedIds: string[] = [];
    const extinctIds: string[] = [];
    const now = new Date().toISOString();

    for (const id of assetIds) {
      const target: number | "vault" = id.startsWith("vlt_") ? "vault" : chatId;
      const asset = this.getAssetById(target, id);
      if (!asset || asset.lifecycle === "extinct" || asset.lifecycle === "mutated") continue;

      const retrieved = asset.retrievedCount + (outcome === "retrieved" ? 1 : 0);
      const applied = asset.appliedCount + (outcome === "applied" ? 1 : 0);
      const helped = asset.helpedCount + (outcome === "helped" ? 1 : 0);
      const regressed = asset.regressedCount + (outcome === "regressed" ? 1 : 0);

      let nextLife: CognitiveLifecycle = asset.lifecycle;
      if (outcome === "applied" && nextLife === "candidate") {
        nextLife = "active";
      }
      // Praise measures usefulness, not validation on independent transfer cases.
      // Verified/canonical transitions remain explicit through setLifecycle and review gates.
      if (outcome === "regressed" && regressed >= 2 && regressed >= helped && nextLife !== "canonical") {
        nextLife = "extinct";
        extinctIds.push(id);
      }

      const nextFitness = computeFitnessScore({
        lifecycle: nextLife,
        appliedCount: applied,
        helpedCount: helped,
        regressedCount: regressed,
      });

      const { db } = this.resolveDb(target);
      db.prepare(
        `UPDATE cognitive_assets
         SET retrieved_count = ?, applied_count = ?, helped_count = ?, regressed_count = ?,
             lifecycle = ?, fitness_score = ?, updated_at = ?
         WHERE id = ?`,
      ).run(retrieved, applied, helped, regressed, nextLife, nextFitness, now, id);
    }

    return { verifiedIds, extinctIds };
  }

  public setLifecycle(
    chatId: number,
    assetId: string,
    lifecycle: CognitiveLifecycle,
  ): CognitiveAssetRecord | null {
    const target: number | "vault" = assetId.startsWith("vlt_") ? "vault" : chatId;
    const asset = this.getAssetById(target, assetId);
    if (!asset) return null;
    const nextFitness = computeFitnessScore({
      lifecycle,
      appliedCount: asset.appliedCount,
      helpedCount: asset.helpedCount,
      regressedCount: asset.regressedCount,
    });
    const { db } = this.resolveDb(target);
    db.prepare(
      "UPDATE cognitive_assets SET lifecycle = ?, fitness_score = ?, updated_at = ? WHERE id = ?",
    ).run(lifecycle, nextFitness, new Date().toISOString(), assetId);
    return this.getAssetById(target, assetId);
  }

  /**
   * Privacy-Safe Promotion from Group DB -> Global Knowledge Vault (`.bot/knowledge_vault.sqlite`).
   * Strictly de-identifies `@usernames`, emails, phone numbers, secrets, AND group entity terms (v15)!
   */
  public promoteToGlobalVault(
    chatId: number,
    groupAssetId: string,
    approvedBy: string,
    extraEntityTerms?: readonly string[],
  ): CognitiveAssetRecord | null {
    const src = this.getAssetById(chatId, groupAssetId);
    if (!src || !this.isAssetEligible(chatId, groupAssetId, src.version)) return null;

    const clean = (s: string) => deidentifyTextForVault(s, extraEntityTerms);
    const promoted = this.upsertAsset("vault", {
      assetType: src.assetType,
      domain: src.domain,
      problemArchetype: clean(src.problemArchetype),
      title: clean(src.title),
      coreMechanism: clean(src.coreMechanism),
      domainRules: src.domainRules.map(clean),
      thinkingSteps: src.thinkingSteps.map(clean),
      customizableParams: src.customizableParams,
      failureBoundaries: src.failureBoundaries.map(clean),
      requiredTools: src.requiredTools,
      executableDsl: src.executableDsl,
      parentIds: [src.id],
      lifecycle: "canonical",
      createdBy: `Vault(${approvedBy})`,
    });

    if (promoted.asset) {
      const vaultDb = this.getVaultDb();
      // All prior dependencies survive a merge. Incomplete legacy lineage remains ineligible.
      const previous = readProvenance(vaultDb, { id: promoted.asset.id, version: promoted.asset.version - 1 });
      writeProvenance(vaultDb, promoted.asset, [...previous, { target: chatId, id: src.id, version: src.version }]);
      // Copy full + dual-aspect embedding vectors if available on group side
      const grpDb = this.getGroupDb(chatId);
      const emb = grpDb
        .prepare("SELECT model, vec FROM cognitive_embeddings WHERE asset_id = ?")
        .get(groupAssetId) as { model: string; vec: Uint8Array } | undefined;
      if (emb) {
        this.saveEmbedding("vault", promoted.asset.id, emb.model, blobToFloat32(emb.vec));
      }
      const aspectEmbs = grpDb
        .prepare("SELECT aspect, model, vec FROM cognitive_aspect_embeddings WHERE asset_id = ?")
        .all(groupAssetId) as Array<{ aspect: CognitiveEmbeddingAspect; model: string; vec: Uint8Array }>;
      for (const ae of aspectEmbs) {
        this.saveAspectEmbedding("vault", promoted.asset.id, ae.aspect, ae.model, blobToFloat32(ae.vec));
      }
      this.setLifecycle(chatId, groupAssetId, "canonical");
    }

    return promoted.asset;
  }

  /**
   * Lists proven group assets (`verified`, `helped >= 2`, `regressed === 0`) not yet in Global Vault,
   * ready for 1-click Owner approval in Weekly Digest or `/brain nominees` (v15).
   */
  public listVaultNominationCandidates(chatId: number, limit = 5): CognitiveAssetRecord[] {
    const grpDb = this.getGroupDb(chatId);
    const rows = grpDb
      .prepare(
        `SELECT * FROM cognitive_assets
         WHERE lifecycle IN ('verified', 'active')
           AND helped_count >= 2 AND regressed_count = 0
         ORDER BY fitness_score DESC, helped_count DESC LIMIT ?`,
      )
      .all(Math.max(1, Math.min(20, limit * 2))) as unknown as AssetDbRow[];

    const vaultTitles = new Set(
      this.listAssets("vault", { limit: 100 }).map((v) => normalizeVietnameseSearchText(v.title)),
    );
    const candidates: CognitiveAssetRecord[] = [];
    for (const r of rows) {
      const a = rowToAsset(r, "group");
      if (vaultTitles.has(normalizeVietnameseSearchText(deidentifyTextForVault(a.title)))) continue;
      candidates.push(a);
      if (candidates.length >= limit) break;
    }
    return candidates;
  }

  /**
   * Recombines 2–3 existing assets into a new derivative asset with full Zettelkasten lineage (`derived_from`, `combines_with`).
   */
  public recombineAssets(
    chatId: number,
    input: {
      parentIds: string[];
      title: string;
      assetType: CognitiveAssetType;
      domain: string;
      problemArchetype: string;
      coreMechanism: string;
      domainRules?: string[] | undefined;
      thinkingSteps?: string[] | undefined;
      customizableParams?: CustomizableParam[] | undefined;
      failureBoundaries?: string[] | undefined;
      executableDsl?: Record<string, unknown> | undefined;
      createdBy: string;
    },
  ): CognitiveAssetRecord | null {
    const parents = input.parentIds
      .map((pid) => this.findAssetAcrossScopes(chatId, pid))
      .filter((a): a is CognitiveAssetRecord => a !== null);
    if (parents.length < 2) return null;

    const mergedRules = Array.from(
      new Set([...(input.domainRules ?? []), ...parents.flatMap((p) => p.domainRules.slice(0, 3))]),
    ).slice(0, 10);
    const mergedSteps = Array.from(
      new Set([...(input.thinkingSteps ?? []), ...parents.flatMap((p) => p.thinkingSteps.slice(0, 3))]),
    ).slice(0, 10);
    const mergedBoundaries = Array.from(
      new Set([...(input.failureBoundaries ?? []), ...parents.flatMap((p) => p.failureBoundaries.slice(0, 3))]),
    ).slice(0, 8);
    const mergedParams = [
      ...(input.customizableParams ?? []),
      ...parents.flatMap((p) => p.customizableParams),
    ].filter((p, idx, arr) => arr.findIndex((x) => x.name === p.name) === idx).slice(0, 10);
    const mergedTools = Array.from(new Set(parents.flatMap((p) => p.requiredTools))).slice(0, 6);

    const res = this.upsertAsset(chatId, {
      assetType: input.assetType,
      domain: input.domain,
      problemArchetype: input.problemArchetype,
      title: input.title,
      coreMechanism: input.coreMechanism,
      domainRules: mergedRules,
      thinkingSteps: mergedSteps,
      customizableParams: mergedParams,
      failureBoundaries: mergedBoundaries,
      requiredTools: mergedTools,
      executableDsl: input.executableDsl ?? parents.find((p) => p.executableDsl)?.executableDsl,
      parentIds: parents.map((p) => p.id),
      lifecycle: "active",
      createdBy: input.createdBy,
    });

    if (res.asset) {
      for (const p of parents) {
        this.addLink(chatId, res.asset.id, p.id, "derived_from", `Lai ghép từ "${p.title}"`);
      }
      for (let i = 0; i < parents.length; i += 1) {
        for (let j = i + 1; j < parents.length; j += 1) {
          this.addLink(chatId, parents[i]!.id, parents[j]!.id, "combines_with", `Kết hợp tạo "${res.asset.title}"`);
        }
      }
    }
    return res.asset;
  }

  /**
   * Sleep-Time Darwinian Pruner: retires unused unverified candidates (>60d) and repeatedly failing assets.
   */
  public runEvolutionaryPrune(chatId: number, staleDays = 60): { prunedCount: number; prunedIds: string[] } {
    const db = this.getGroupDb(chatId);
    const cutoffIso = new Date(Date.now() - staleDays * 86_400_000).toISOString();
    const staleRows = db
      .prepare(
        `SELECT id FROM cognitive_assets
         WHERE (lifecycle = 'candidate' AND applied_count = 0 AND updated_at < ?)
            OR (lifecycle NOT IN ('canonical', 'extinct', 'mutated') AND regressed_count >= 2 AND regressed_count >= helped_count)`,
      )
      .all(cutoffIso) as Array<{ id: string }>;

    const now = new Date().toISOString();
    for (const r of staleRows) {
      db.prepare("UPDATE cognitive_assets SET lifecycle = 'extinct', fitness_score = 0, updated_at = ? WHERE id = ?").run(
        now,
        r.id,
      );
    }
    return { prunedCount: staleRows.length, prunedIds: staleRows.map((r) => r.id) };
  }

  /**
   * Idempotently upgrades existing active `knowledge_items` rows in a group into structured `cognitive_assets`
   * so existing live groups immediately get usable Living Knowledge Assets without touching old rows!
   */
  public migrateLegacyKnowledgeItems(chatId: number): { scanned: number; migrated: number; enriched: number } {
    const db = this.getGroupDb(chatId);
    const rows = db
      .prepare(
        `SELECT id, topic, question_pattern, distilled_answer, confidence
         FROM knowledge_items WHERE status = 'active' ORDER BY confidence DESC LIMIT 60`,
      )
      .all() as Array<{
      id: string;
      topic: string;
      question_pattern: string;
      distilled_answer: string;
      confidence: number;
    }>;

    let migrated = 0;
    let enriched = 0;

    // Skip KB IDs already migrated previously (Audit H-1: 100% idempotent across restarts)
    const alreadyMigrated = new Set(
      (
        db
          .prepare("SELECT created_by FROM cognitive_assets WHERE created_by LIKE 'Migration(%'")
          .all() as Array<{ created_by: string }>
      ).map((x) => x.created_by),
    );

    for (const r of rows) {
      const marker = `Migration(${r.id})`;
      if (alreadyMigrated.has(marker)) continue;
      if (isBotUsageManualText(r.topic, `${r.question_pattern} ${r.distilled_answer}`)) continue;

      const combined = `${r.topic} ${r.question_pattern} ${r.distilled_answer}`.toLowerCase();
      const assetType: CognitiveAssetType =
        /(?:quy trình|cách|bước|vào|chỉnh|xử lý|đàm phán|tách bạch)/i.test(combined)
          ? "playbook"
          : /(?:thuật toán|công thức|xác suất|tính|điểm|backtest)/i.test(combined)
            ? "algorithm"
            : /(?:chế độ|cơ chế|nguyên lý|bản chất)/i.test(combined)
              ? "mental_model"
              : "wisdom";
      const domain =
        /(?:sdk|change request|hợp đồng|spec|đối tác|api)/i.test(combined)
          ? "engineering_pm"
          : /(?:xsmb|xổ số|lô|vietlott)/i.test(combined)
            ? "xsmb"
            : /(?:google|farm|family)/i.test(combined)
              ? "tech_tips"
              : "general";

      const res = this.upsertAsset(chatId, {
        assetType,
        domain,
        problemArchetype: r.question_pattern.slice(0, 115),
        title: r.topic.slice(0, 130),
        coreMechanism: r.distilled_answer,
        domainRules: [`Áp dụng khi gặp bài toán: ${r.question_pattern.slice(0, 180)}`],
        thinkingSteps: [
          "1. Đối chiếu bối cảnh hiện tại với tình huống gốc",
          "2. Áp dụng cơ chế cốt lõi và kiểm tra điều kiện biên trước khi kết luận",
        ],
        customizableParams: [{ name: "context", description: "Bối cảnh/đối tượng áp dụng cụ thể" }],
        failureBoundaries: [
          "Không áp dụng máy móc nếu chính sách/spec hoặc điều kiện thực tế đã thay đổi so với nguồn gốc.",
        ],
        lifecycle: r.confidence >= 0.85 ? "verified" : "active",
        createdBy: `Migration(${r.id})`,
      });
      if (res.action === "created") migrated += 1;
      else if (res.action === "enriched") enriched += 1;
    }

    return { scanned: rows.length, migrated, enriched };
  }

  /**
   * Removes any bot-usage-manual entries from `cognitive_assets` (Audit M-1 hygiene cleanup),
   * keeping `knowledge_items` untouched.
   */
  public purgeBotManualAssets(chatId: number): { removedCount: number; removedTitles: string[] } {
    const db = this.getGroupDb(chatId);
    const rows = db
      .prepare("SELECT id, title, problem_archetype, core_mechanism FROM cognitive_assets")
      .all() as Array<{ id: string; title: string; problem_archetype: string; core_mechanism: string }>;
    const removedTitles: string[] = [];
    for (const r of rows) {
      if (isBotUsageManualText(r.title, `${r.problem_archetype} ${r.core_mechanism}`)) {
        db.prepare("DELETE FROM cognitive_assets WHERE id = ?").run(r.id);
        db.prepare("DELETE FROM cognitive_assets_fts WHERE id = ?").run(r.id);
        db.prepare("DELETE FROM cognitive_embeddings WHERE asset_id = ?").run(r.id);
        db.prepare("DELETE FROM cognitive_aspect_embeddings WHERE asset_id = ?").run(r.id);
        db.prepare("DELETE FROM cognitive_asset_versions WHERE asset_id = ?").run(r.id);
        db.prepare("DELETE FROM cognitive_links WHERE from_id = ? OR to_id = ?").run(r.id, r.id);
        removedTitles.push(r.title);
      }
    }
    return { removedCount: removedTitles.length, removedTitles };
  }

  public getStats(chatId: number): {
    groupTotal: number;
    groupByLifecycle: Record<string, number>;
    groupByType: Record<string, number>;
    vaultTotal: number;
    linksCount: number;
  } {
    const grpDb = this.getGroupDb(chatId);
    const lifeRows = grpDb
      .prepare("SELECT lifecycle, COUNT(*) as c FROM cognitive_assets GROUP BY lifecycle")
      .all() as Array<{ lifecycle: string; c: number }>;
    const typeRows = grpDb
      .prepare("SELECT asset_type, COUNT(*) as c FROM cognitive_assets WHERE lifecycle NOT IN ('extinct','mutated') GROUP BY asset_type")
      .all() as Array<{ asset_type: string; c: number }>;
    const linkRow = grpDb.prepare("SELECT COUNT(*) as c FROM cognitive_links").get() as { c: number };
    const vaultRow = this.getVaultDb()
      .prepare("SELECT COUNT(*) as c FROM cognitive_assets WHERE lifecycle NOT IN ('extinct','mutated')")
      .get() as { c: number };

    const groupByLifecycle: Record<string, number> = {};
    let groupTotal = 0;
    for (const r of lifeRows) {
      groupByLifecycle[r.lifecycle] = r.c;
      if (r.lifecycle !== "extinct" && r.lifecycle !== "mutated") groupTotal += r.c;
    }
    const groupByType: Record<string, number> = {};
    for (const r of typeRows) groupByType[r.asset_type] = r.c;

    return {
      groupTotal,
      groupByLifecycle,
      groupByType,
      vaultTotal: vaultRow.c,
      linksCount: linkRow.c,
    };
  }

  /**
   * Portable Export #1: Obsidian-compatible Markdown with `[[wikilinks]]` and YAML frontmatter.
   */
  public exportAssetsAsMarkdown(chatId: number, assets: CognitiveAssetRecord[]): string {
    const parts: string[] = [
      `# Living Knowledge Assets Export (${new Date().toISOString().slice(0, 10)})`,
      "",
      `Tổng số tài sản: ${assets.length}`,
      "",
    ];
    for (const a of assets) {
      const links = this.getLinksForAsset(a.scope === "vault" ? "vault" : chatId, a.id);
      parts.push(
        `---`,
        `## [${a.id}] ${a.title}`,
        `- **Loại:** \`${a.assetType}\` | **Lĩnh vực:** \`${a.domain}\` | **Vòng đời:** \`${a.lifecycle}\` | **Phiên bản:** v${a.version} | **Fitness:** ${a.fitnessScore} (+${a.helpedCount}/-${a.regressedCount}, dùng ${a.appliedCount} lần)`,
        `- **Dạng bài toán:** ${a.problemArchetype}`,
        "",
        `### Cơ chế cốt lõi`,
        a.coreMechanism,
        "",
        ...(a.domainRules.length > 0
          ? ["### Quy tắc miền (Domain Rules)", ...a.domainRules.map((r) => `- ${r}`), ""]
          : []),
        ...(a.thinkingSteps.length > 0
          ? ["### Khung tư duy (Thinking Steps)", ...a.thinkingSteps.map((s) => `- ${s}`), ""]
          : []),
        ...(a.customizableParams.length > 0
          ? [
              "### Tham số tùy biến",
              ...a.customizableParams.map(
                (p) => `- \`${p.name}\`: ${p.description}${p.defaultValue !== undefined ? ` (mặc định: \`${String(p.defaultValue)}\`)` : ""}`,
              ),
              "",
            ]
          : []),
        ...(a.failureBoundaries.length > 0
          ? ["### Biên thất bại (Khi KHÔNG nên dùng)", ...a.failureBoundaries.map((f) => `- ⚠️ ${f}`), ""]
          : []),
        ...(a.executableDsl
          ? ["### Giải thuật thực thi (Executable JSON DSL)", "```json", JSON.stringify(a.executableDsl, null, 2), "```", ""]
          : []),
        ...(links.length > 0
          ? [
              "### Liên kết Zettelkasten",
              ...links.map((l) => `- \`${l.relation}\` → [[${l.fromId === a.id ? l.toId : l.fromId}]] (${l.rationale})`),
              "",
            ]
          : []),
      );
    }
    return parts.join("\n");
  }

  /**
   * Portable Export #2: Ready-to-use Antigravity / Agent `SKILL.md` package!
   */
  public exportAssetAsSkillMd(asset: CognitiveAssetRecord): string {
    const slug = normalizeVietnameseSearchText(asset.title)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || asset.id;

    return [
      "---",
      `name: ${slug}`,
      `description: ${asset.problemArchetype.replace(/[\r\n:]+/g, " ").slice(0, 140)}`,
      `version: ${asset.version}`,
      `domain: ${asset.domain}`,
      `asset_type: ${asset.assetType}`,
      "---",
      "",
      `# ${asset.title}`,
      "",
      "## Core Mechanism",
      asset.coreMechanism,
      "",
      "## Domain Rules & Invariants",
      ...(asset.domainRules.length > 0 ? asset.domainRules.map((r) => `- ${r}`) : ["- Verify assumptions before applying."]),
      "",
      "## Workflow / Thinking Steps",
      ...(asset.thinkingSteps.length > 0
        ? asset.thinkingSteps.map((s, idx) => `${idx + 1}. ${s.replace(/^\d+\.\s*/, "")}`)
        : ["1. Gather structured inputs", "2. Apply core mechanism", "3. Check failure boundaries"]),
      "",
      "## Customizable Parameters",
      ...(asset.customizableParams.length > 0
        ? asset.customizableParams.map(
            (p) => `- \`${p.name}\`: ${p.description}${p.defaultValue !== undefined ? ` (default: \`${String(p.defaultValue)}\`)` : ""}`,
          )
        : ["- `context`: Target problem context"]),
      "",
      "## Failure Boundaries (When NOT to Use)",
      ...(asset.failureBoundaries.length > 0
        ? asset.failureBoundaries.map((f) => `- ${f}`)
        : ["- Do not apply blindly outside the validated domain."]),
      ...(asset.executableDsl
        ? ["", "## Executable Algorithm DSL (JSON)", "```json", JSON.stringify(asset.executableDsl, null, 2), "```"]
        : []),
      "",
    ].join("\n");
  }
}
