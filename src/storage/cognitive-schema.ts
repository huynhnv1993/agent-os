import { initProvenance } from "./cognitive-provenance.js";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { redactSensitiveText } from "../security/pii-redactor.js";
import { normalizeVietnameseSearchText } from "../shared/text-vector.js";

export type CognitiveAssetType =
  | "data"
  | "algorithm"
  | "playbook"
  | "idea"
  | "mental_model"
  | "wisdom";

export type CognitiveLifecycle =
  | "candidate"
  | "active"
  | "verified"
  | "canonical"
  | "mutated"
  | "extinct";

export type CognitiveLinkRelation =
  | "extends"
  | "contradicts"
  | "supersedes"
  | "combines_with"
  | "derived_from"
  | "uses_data";

export type CognitiveEmbeddingAspect = "full" | "trigger" | "mechanism";

export interface CustomizableParam {
  name: string;
  description: string;
  defaultValue?: string | number | boolean | undefined;
}

export interface EnrichmentLogEntry {
  version: number;
  date: string;
  note: string;
  source: string;
}

export interface CognitiveAssetVersionSnapshot {
  assetId: string;
  version: number;
  title: string;
  coreMechanism: string;
  domainRules: string[];
  thinkingSteps: string[];
  customizableParams: CustomizableParam[];
  failureBoundaries: string[];
  requiredTools?: string[] | undefined;
  executableDsl?: Record<string, unknown> | undefined;
  note: string;
  source: string;
  createdAt: string;
}

export interface CognitiveAssetRecord {
  id: string;
  scope: "group" | "vault";
  assetType: CognitiveAssetType;
  domain: string;
  problemArchetype: string;
  title: string;
  coreMechanism: string;
  domainRules: string[];
  thinkingSteps: string[];
  customizableParams: CustomizableParam[];
  failureBoundaries: string[];
  requiredTools: string[];
  executableDsl?: Record<string, unknown> | undefined;
  version: number;
  enrichmentLog: EnrichmentLogEntry[];
  parentIds: string[];
  lifecycle: CognitiveLifecycle;
  retrievedCount: number;
  appliedCount: number;
  helpedCount: number;
  regressedCount: number;
  fitnessScore: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CognitiveLinkRecord {
  fromId: string;
  toId: string;
  relation: CognitiveLinkRelation;
  rationale: string;
  createdAt: string;
}

export interface CognitiveAssetSearchHit {
  asset: CognitiveAssetRecord;
  score: number;
  cosine?: number | undefined;
  bm25Rank?: number | undefined;
  neighbors: CognitiveLinkRecord[];
}

export interface SimpleTextEmbedder {
  readonly modelId: string;
  embed(text: string): Promise<Float32Array | null>;
}

export const customizableParamSchema = z.object({
  name: z.string().trim().min(1).max(48),
  description: z.string().trim().min(2).max(160),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

export const cognitiveAssetInputSchema = z.object({
  assetType: z.enum(["data", "algorithm", "playbook", "idea", "mental_model", "wisdom"]),
  domain: z.string().trim().min(2).max(48).default("general"),
  problemArchetype: z.string().trim().min(3).max(120),
  title: z.string().trim().min(4).max(140),
  coreMechanism: z.string().trim().min(12).max(900),
  domainRules: z.array(z.string().trim().min(5).max(260)).max(10).default([]),
  thinkingSteps: z.array(z.string().trim().min(4).max(220)).max(10).default([]),
  customizableParams: z.array(customizableParamSchema).max(10).default([]),
  failureBoundaries: z.array(z.string().trim().min(5).max(260)).max(8).default([]),
  requiredTools: z.array(z.string().trim().regex(/^[a-z][a-z0-9_]{1,40}$/)).max(6).default([]),
  executableDsl: z.record(z.string(), z.unknown()).optional(),
  parentIds: z.array(z.string().trim().min(3).max(64)).max(6).default([]),
  lifecycle: z.enum(["candidate", "active", "verified", "canonical"]).optional(),
  createdBy: z.string().trim().min(1).max(80).default("CognitiveCompiler"),
});

export type CognitiveAssetInput = z.infer<typeof cognitiveAssetInputSchema>;

export interface AssetDbRow {
  id: string;
  asset_type: CognitiveAssetType;
  domain: string;
  problem_archetype: string;
  title: string;
  core_mechanism: string;
  domain_rules_json: string;
  thinking_steps_json: string;
  params_json: string;
  failure_boundaries_json: string;
  required_tools_json?: string | null;
  executable_dsl_json: string | null;
  version: number;
  enrichment_log_json: string;
  parent_ids_json: string;
  lifecycle: CognitiveLifecycle;
  retrieved_count: number;
  applied_count: number;
  helped_count: number;
  regressed_count: number;
  fitness_score: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export function buildCognitiveFtsQuery(raw: string): string {
  const toks = Array.from(
    new Set(
      normalizeVietnameseSearchText(raw)
        .split(/[^a-z0-9_]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2),
    ),
  ).slice(0, 8);
  return toks.map((t) => `"${t}"*`).join(" OR ");
}

export function cognitiveTokenJaccard(a: string, b: string): number {
  const sa = new Set(normalizeVietnameseSearchText(a).split(/[^a-z0-9_]+/).filter((t) => t.length >= 2));
  const sb = new Set(normalizeVietnameseSearchText(b).split(/[^a-z0-9_]+/).filter((t) => t.length >= 2));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter += 1;
  return inter / (sa.size + sb.size - inter);
}

export function isBotUsageManualText(title: string, body: string): boolean {
  const norm = normalizeVietnameseSearchText(`${title} ${body}`);
  return (
    /(?:che do noi chuyen cua bot|quan ly biet danh va ho so bot|co che phan quyen dieu khien bot|co che telegram bot|kha nang nhan dien va luu ho so anh cua bot|quy trinh xin phep khi chinh sua anh co khuon mat thanh vien|luu va nhan dien khuon mat trong anh dong nguoi|bot telegram mac dinh bo qua tin nhan|goi @cuc_suc_local_bot|@cap_tan_bot)/i.test(
      norm,
    ) ||
    (/(?:cua bot|bot telegram|chinh sua anh|khuon mat thanh vien)/i.test(norm) &&
      /(?:strict|followup|lurker|social|party|the xin phep|ho so sinh trac hoc|biet danh chung)/i.test(norm))
  );
}

export function deidentifyTextForVault(
  raw: string,
  extraEntityTerms?: readonly string[],
): string {
  const redacted = redactSensitiveText(raw).text;
  let out = redacted
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]")
    .replace(/(^|[^a-zA-Z0-9._%+-])@[a-zA-Z0-9_]{3,32}\b/g, "$1[thành viên]")
    .replace(/\b0\d{9,10}\b/g, "[SĐT]");

  if (extraEntityTerms && extraEntityTerms.length > 0) {
    const sortedTerms = Array.from(
      new Set(
        extraEntityTerms
          .map((t) => t.trim())
          .filter((t) => t.length >= 3 && !/^(?:anh|chi|em|ban|team|nhom|bot|admin|owner)$/i.test(t)),
      ),
    ).sort((a, b) => b.length - a.length);

    for (const term of sortedTerms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "giu");
      out = out.replace(re, "[thực thể nội bộ]");
    }
  }

  return out.replace(/\s+/g, " ").trim();
}

export function computeTemporalFreshness(
  asset: Pick<CognitiveAssetRecord, "lifecycle" | "assetType" | "updatedAt">,
  nowMs: number = Date.now(),
  halfLifeDays = 90,
): { multiplier: number; ageDays: number; stale: boolean } {
  const updatedMs = Date.parse(asset.updatedAt);
  const ageDays = Number.isFinite(updatedMs)
    ? Math.max(0, (nowMs - updatedMs) / 86_400_000)
    : 0;
  const exempt =
    asset.lifecycle === "canonical" ||
    (asset.lifecycle === "verified" &&
      (asset.assetType === "algorithm" || asset.assetType === "mental_model"));
  if (exempt || ageDays <= 14) {
    return { multiplier: 1.0, ageDays: Math.round(ageDays), stale: false };
  }
  const decay = Math.pow(0.5, ageDays / Math.max(15, halfLifeDays));
  const multiplier = Number((0.62 + 0.38 * decay).toFixed(4));
  return {
    multiplier,
    ageDays: Math.round(ageDays),
    stale: ageDays >= halfLifeDays,
  };
}

export function computeFitnessScore(stats: {
  lifecycle: CognitiveLifecycle;
  appliedCount: number;
  helpedCount: number;
  regressedCount: number;
}): number {
  if (stats.lifecycle === "extinct" || stats.lifecycle === "mutated") return 0;
  const base =
    stats.lifecycle === "canonical"
      ? 0.85
      : stats.lifecycle === "verified"
        ? 0.72
        : stats.lifecycle === "active"
          ? 0.58
          : 0.45;
  const gain = Math.min(0.25, stats.helpedCount * 0.06 + Math.min(5, stats.appliedCount) * 0.01);
  const penalty = stats.regressedCount * 0.18;
  return Number(Math.max(0.05, Math.min(1.0, base + gain - penalty)).toFixed(3));
}

export function initCognitiveTables(db: DatabaseSync): void {
  initProvenance(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS cognitive_assets (
      id TEXT PRIMARY KEY,
      asset_type TEXT NOT NULL,
      domain TEXT NOT NULL,
      problem_archetype TEXT NOT NULL,
      title TEXT NOT NULL,
      core_mechanism TEXT NOT NULL,
      domain_rules_json TEXT NOT NULL DEFAULT '[]',
      thinking_steps_json TEXT NOT NULL DEFAULT '[]',
      params_json TEXT NOT NULL DEFAULT '[]',
      failure_boundaries_json TEXT NOT NULL DEFAULT '[]',
      required_tools_json TEXT NOT NULL DEFAULT '[]',
      executable_dsl_json TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      enrichment_log_json TEXT NOT NULL DEFAULT '[]',
      parent_ids_json TEXT NOT NULL DEFAULT '[]',
      lifecycle TEXT NOT NULL DEFAULT 'candidate',
      retrieved_count INTEGER NOT NULL DEFAULT 0,
      applied_count INTEGER NOT NULL DEFAULT 0,
      helped_count INTEGER NOT NULL DEFAULT 0,
      regressed_count INTEGER NOT NULL DEFAULT 0,
      fitness_score REAL NOT NULL DEFAULT 0.45,
      search_text TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cog_assets_life_dom
      ON cognitive_assets(lifecycle, domain, fitness_score DESC);
    CREATE INDEX IF NOT EXISTS idx_cog_assets_type
      ON cognitive_assets(asset_type, fitness_score DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS cognitive_assets_fts USING fts5(
      id UNINDEXED,
      domain,
      search_text,
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TABLE IF NOT EXISTS cognitive_links (
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      relation TEXT NOT NULL,
      rationale TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      PRIMARY KEY (from_id, to_id, relation)
    );
    CREATE INDEX IF NOT EXISTS idx_cog_links_to ON cognitive_links(to_id);

    CREATE TABLE IF NOT EXISTS cognitive_embeddings (
      asset_id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cognitive_aspect_embeddings (
      asset_id TEXT NOT NULL,
      aspect TEXT NOT NULL,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (asset_id, aspect)
    );
    CREATE INDEX IF NOT EXISTS idx_cog_aspect_emb_model
      ON cognitive_aspect_embeddings(model, aspect);

    CREATE TABLE IF NOT EXISTS cognitive_asset_versions (
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      PRIMARY KEY (asset_id, version)
    );
  `);

  // Safe migration for pre-v17 databases missing `required_tools_json`
  const cols = db.prepare("PRAGMA table_info(cognitive_assets)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "required_tools_json")) {
    db.exec("ALTER TABLE cognitive_assets ADD COLUMN required_tools_json TEXT NOT NULL DEFAULT '[]'");
  }
}

export function rowToCognitiveAsset(r: AssetDbRow, scope: "group" | "vault"): CognitiveAssetRecord {
  return {
    id: r.id,
    scope,
    assetType: r.asset_type,
    domain: r.domain,
    problemArchetype: r.problem_archetype,
    title: r.title,
    coreMechanism: r.core_mechanism,
    domainRules: JSON.parse(r.domain_rules_json || "[]") as string[],
    thinkingSteps: JSON.parse(r.thinking_steps_json || "[]") as string[],
    customizableParams: JSON.parse(r.params_json || "[]") as CustomizableParam[],
    failureBoundaries: JSON.parse(r.failure_boundaries_json || "[]") as string[],
    requiredTools: JSON.parse(r.required_tools_json || "[]") as string[],
    executableDsl: r.executable_dsl_json
      ? (JSON.parse(r.executable_dsl_json) as Record<string, unknown>)
      : undefined,
    version: r.version,
    enrichmentLog: JSON.parse(r.enrichment_log_json || "[]") as EnrichmentLogEntry[],
    parentIds: JSON.parse(r.parent_ids_json || "[]") as string[],
    lifecycle: r.lifecycle,
    retrievedCount: r.retrieved_count,
    appliedCount: r.applied_count,
    helpedCount: r.helped_count,
    regressedCount: r.regressed_count,
    fitnessScore: r.fitness_score,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function buildCognitiveSearchText(a: {
  domain: string;
  problemArchetype: string;
  title: string;
  coreMechanism: string;
  domainRules: string[];
  thinkingSteps: string[];
  failureBoundaries: string[];
  requiredTools?: string[];
}): string {
  return normalizeVietnameseSearchText(
    [
      a.domain,
      a.problemArchetype,
      a.title,
      a.coreMechanism,
      ...a.domainRules,
      ...a.thinkingSteps,
      ...a.failureBoundaries,
      ...(a.requiredTools ?? []),
    ].join(" "),
  );
}
