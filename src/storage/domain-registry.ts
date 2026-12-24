import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { redactSensitiveText } from "../security/pii-redactor.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { DomainObservationRecord } from "./analytics-engine-db.js";
import {
  blobToFloat32,
  cosineSimilarityNormalized,
  float32ToBlob,
  normalizeVietnameseSearchText,
} from "../shared/text-vector.js";
import type { GroupMemoryDb } from "./group-memory-db.js";

export type DynamicDomainScope = "shared" | "group_private";
export type DynamicDomainClass = "iid_random" | "signal_driven" | "event_driven" | "categorical";
export type DynamicComputeMode =
  | "numeric_series"
  | "number_pool"
  | "weighted_decision_matrix"
  | "rule_decision_tree"
  | "custom_metrics";
export type DynamicEvaluatorMode =
  | "directional_numeric"
  | "numeric_error"
  | "set_match"
  | "exact_label";

export const metricSchemaSpecSchema = z.object({
  requiredFields: z.array(z.string().trim().min(1).max(48)).max(12).default([]),
  numericFields: z.array(z.string().trim().min(1).max(48)).max(12).default([]),
  positiveFields: z.array(z.string().trim().min(1).max(48)).max(12).default([]),
  arrayField: z.string().trim().min(1).max(48).optional(),
  arrayExactLength: z.number().int().min(1).max(100).optional(),
  primaryNumericField: z.string().trim().min(1).max(48).optional(),
});

export type MetricSchemaSpec = z.infer<typeof metricSchemaSpecSchema>;

export const domainManifestInputSchema = z.object({
  domainId: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,46}$/, "domainId phải là chữ thường, số, gạch ngang hoặc gạch dưới (2-47 ký tự)"),
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(6).max(400),
  keywords: z.array(z.string().trim().min(2).max(60)).max(24).default([]),
  scope: z.enum(["shared", "group_private"]).default("group_private"),
  domainClass: z.enum(["iid_random", "signal_driven", "event_driven", "categorical"]).default("signal_driven"),
  computeMode: z
    .enum(["numeric_series", "number_pool", "weighted_decision_matrix", "rule_decision_tree", "custom_metrics"])
    .default("numeric_series"),
  evaluatorMode: z
    .enum(["directional_numeric", "numeric_error", "set_match", "exact_label"])
    .default("directional_numeric"),
  metricSchema: metricSchemaSpecSchema.default({
    requiredFields: [],
    numericFields: ["value"],
    positiveFields: [],
    primaryNumericField: "value",
  }),
  collectorPlugin: z.string().trim().max(48).default("manual"),
  methodologyMd: z.string().trim().min(10).max(2000).default("Thu thập dữ liệu chuẩn, tính toán định lượng bằng code thật và kiểm tra giả định trước khi kết luận."),
  pitfalls: z.array(z.string().trim().min(4).max(220)).max(10).default([]),
  createdBy: z.string().trim().min(1).max(80).default("system"),
});

export type DomainManifestInput = z.infer<typeof domainManifestInputSchema>;

export interface DomainManifest extends DomainManifestInput {
  ownerChatId?: number | undefined; // Set when scope === "group_private"
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AnalysisReportRecord {
  id: string;
  domain: string;
  entityKey: string;
  reportDate: string;
  summary: string;
  metricsSnapshot: Record<string, unknown>;
  strategyId?: string | undefined;
  deltaFromPrev?: string | undefined;
  createdAt: string;
}

export interface DomainResolutionHit {
  manifest: DomainManifest;
  score: number;
  cosine?: number | undefined;
  bm25Rank?: number | undefined;
}

function buildFtsQuery(raw: string): string {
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

function initDomainDataTables(db: DatabaseSync): void {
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

    CREATE TABLE IF NOT EXISTS analysis_reports (
      id TEXT PRIMARY KEY,
      domain TEXT NOT NULL,
      entity_key TEXT NOT NULL,
      report_date TEXT NOT NULL,
      summary TEXT NOT NULL,
      metrics_snapshot_json TEXT NOT NULL DEFAULT '{}',
      strategy_id TEXT,
      delta_from_prev TEXT,
      search_text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_analysis_reports_lookup
      ON analysis_reports(domain, entity_key, report_date DESC, created_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS analysis_reports_fts USING fts5(
      id UNINDEXED,
      domain,
      search_text,
      tokenize='unicode61 remove_diacritics 2'
    );
  `);
}

interface ManifestDbRow {
  domain_id: string;
  owner_chat_id: number;
  title: string;
  description: string;
  keywords_json: string;
  scope: DynamicDomainScope;
  domain_class: DynamicDomainClass;
  compute_mode: DynamicComputeMode;
  evaluator_mode: DynamicEvaluatorMode;
  metric_schema_json: string;
  collector_plugin: string;
  methodology_md: string;
  pitfalls_json: string;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

function rowToManifest(r: ManifestDbRow): DomainManifest {
  return {
    domainId: r.domain_id,
    ownerChatId: r.owner_chat_id !== 0 ? r.owner_chat_id : undefined,
    title: r.title,
    description: r.description,
    keywords: JSON.parse(r.keywords_json || "[]") as string[],
    scope: r.scope,
    domainClass: r.domain_class,
    computeMode: r.compute_mode,
    evaluatorMode: r.evaluator_mode,
    metricSchema: JSON.parse(r.metric_schema_json || "{}") as MetricSchemaSpec,
    collectorPlugin: r.collector_plugin || "manual",
    methodologyMd: r.methodology_md,
    pitfalls: JSON.parse(r.pitfalls_json || "[]") as string[],
    version: r.version,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * Starter seed manifests — stored purely as dynamic data rows in `registry.sqlite`
 * (editable, extendable, or deletable at runtime; ZERO hardcoded domain branches in core logic!).
 */
const STARTER_DOMAIN_MANIFESTS: DomainManifestInput[] = [
  {
    domainId: "stock_vn",
    title: "Cổ phiếu & Thị trường Chứng khoán Việt Nam",
    description: "Phân tích xu hướng giá đóng cửa, thanh khoản, SMA, momentum và biến động cổ phiếu/chỉ số VN (FPT, VCB, VNM, HPG, VNINDEX...).",
    keywords: ["co phieu", "chung khoan", "vnindex", "fpt", "vcb", "vnm", "hpg", "mwg", "ma ck", "phien giao dich", "thanh khoan"],
    scope: "shared",
    domainClass: "signal_driven",
    computeMode: "numeric_series",
    evaluatorMode: "directional_numeric",
    metricSchema: {
      requiredFields: ["value"],
      numericFields: ["value", "close", "volume"],
      positiveFields: ["value"],
      primaryNumericField: "value",
    },
    collectorPlugin: "yahoo_finance",
    methodologyMd:
      "- Kết hợp đa lớp: (1) Xu hướng giá (SMA ngắn/dài, momentum), (2) Thanh khoản (volume), (3) Biến động & rủi ro (std, Z-score), (4) Tin tức doanh nghiệp.\n- Kiểm chứng mọi chiến lược mới bằng Walk-Forward Backtest (không look-ahead) so với Naive Baseline.",
    pitfalls: [
      "Không ngoại suy tuyến tính chỉ từ 1-2 phiên tăng mạnh.",
      "Luôn nêu giả định, rủi ro và mốc làm sai giả thuyết.",
    ],
    createdBy: "starter_seed",
  },
  {
    domainId: "gold_vn",
    title: "Giá Vàng (Thế giới & SJC/PNJ)",
    description: "Theo dõi và phân tích biến động giá vàng thế giới (GC=F), vàng SJC/nhẫn, chênh lệch mua-bán và tác động tỷ giá.",
    keywords: ["gia vang", "vang sjc", "vang nhan", "pnj", "doji", "xauusd", "gold", "chenh lech mua ban"],
    scope: "shared",
    domainClass: "signal_driven",
    computeMode: "numeric_series",
    evaluatorMode: "directional_numeric",
    metricSchema: {
      requiredFields: ["value"],
      numericFields: ["value", "buyPrice", "sellPrice"],
      positiveFields: ["value"],
      primaryNumericField: "value",
    },
    collectorPlugin: "yahoo_finance",
    methodologyMd:
      "- Phân tách rõ giá thế giới (GC=F) và giá SJC/nhẫn trong nước; luôn nêu chênh lệch mua-bán (spread) trước khi đánh giá ngắn hạn.",
    pitfalls: [
      "Không so trực tiếp giá thế giới và giá SJC khi chưa quy đổi tỷ giá & chênh lệch.",
    ],
    createdBy: "starter_seed",
  },
  {
    domainId: "xsmb",
    title: "Thống kê Kết quả XSMB (Miền ngẫu nhiên độc lập i.i.d.)",
    description: "Thống kê tần suất, chu kỳ gan, đối chiếu sổ kèo và Walk-Forward Backtest trên kết quả 27 giải XSMB.",
    keywords: ["xsmb", "xo so", "mien bac", "lo gan", "tan suat lo", "chot so", "giai dac biet", "de ve"],
    scope: "shared",
    domainClass: "iid_random",
    computeMode: "number_pool",
    evaluatorMode: "set_match",
    metricSchema: {
      requiredFields: ["lo27"],
      numericFields: [],
      positiveFields: [],
      arrayField: "lo27",
      arrayExactLength: 27,
    },
    collectorPlugin: "xsmb_vn",
    methodologyMd:
      "- Bản chất i.i.d.: mỗi kỳ quay độc lập (xác suất lý thuyết 1 số trong 27 giải ~23.77%).\n- Tách bạch rõ thống kê quá khứ (tần suất, lô gan) khỏi xác suất kỳ sau; luôn đối chiếu Random Baseline; tuyệt đối không cam kết chắc thắng.",
    pitfalls: [
      "Tránh ngụy biện con bạc (lô gan lâu không làm tăng xác suất thực ở kỳ sau).",
      "Không kết luận vượt trội khi cỡ mẫu backtest < 30 kỳ.",
    ],
    createdBy: "starter_seed",
  },
  {
    domainId: "general_analytics",
    title: "Phân tích Chỉ số & KPI Tổng quát",
    description: "Khung phân tích định lượng cho KPI, doanh thu tháng, ngân sách chi phí và hiệu năng hệ thống.",
    keywords: [
      "phan tich kpi",
      "chi so kpi",
      "doanh thu thang",
      "hieu nang he thong",
      "bao cao dinh luong",
      "bang thong ke",
    ],
    scope: "group_private",
    domainClass: "signal_driven",
    computeMode: "numeric_series",
    evaluatorMode: "numeric_error",
    metricSchema: {
      requiredFields: [],
      numericFields: ["value"],
      positiveFields: [],
      primaryNumericField: "value",
    },
    collectorPlugin: "manual",
    methodologyMd:
      "- Tách rõ sự kiện thực tế khỏi giả định; dùng công thức định lượng CPU khi có chuỗi dữ liệu; nêu rõ mốc kiểm chứng sai (falsifier).",
    pitfalls: [
      "Không bịa số liệu khi chưa có quan sát hợp lệ.",
    ],
    createdBy: "starter_seed",
  },
];

/**
 * Dynamic Domain Registry & Physical Isolated Domain Storage Engine (v14):
 * - Zero hardcoded domain names in core analytics logic!
 * - Shared public domains get their own dedicated SQLite file at `.bot/domains/<domainId>.sqlite`
 *   (shared cleanly across all groups without duplicate fetches).
 * - Group-private domains stay physically isolated inside `groups/<chatId>/memory.sqlite`.
 * - Semantic 384d Vector + FTS5 RAG resolves natural-language queries to the right domain dynamically!
 */
export class DynamicDomainRegistry {
  private readonly sandbox: SandboxFs;
  private readonly memoryDb: GroupMemoryDb;
  private registryDb: DatabaseSync | null = null;
  private readonly sharedDomainDbs = new Map<string, DatabaseSync>();
  private readonly initializedGroupDbs = new Set<number>();

  constructor(sandbox: SandboxFs, memoryDb: GroupMemoryDb) {
    this.sandbox = sandbox;
    this.memoryDb = memoryDb;
  }

  private getRegistryDb(): DatabaseSync {
    if (this.registryDb) return this.registryDb;
    const dir = path.join(this.sandbox.rootDir, ".bot", "domains");
    fs.mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(path.join(dir, "registry.sqlite"));
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS domain_manifests (
        domain_id TEXT NOT NULL,
        owner_chat_id INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        keywords_json TEXT NOT NULL DEFAULT '[]',
        scope TEXT NOT NULL DEFAULT 'group_private',
        domain_class TEXT NOT NULL DEFAULT 'signal_driven',
        compute_mode TEXT NOT NULL DEFAULT 'numeric_series',
        evaluator_mode TEXT NOT NULL DEFAULT 'directional_numeric',
        metric_schema_json TEXT NOT NULL DEFAULT '{}',
        collector_plugin TEXT NOT NULL DEFAULT 'manual',
        methodology_md TEXT NOT NULL,
        pitfalls_json TEXT NOT NULL DEFAULT '[]',
        version INTEGER NOT NULL DEFAULT 1,
        search_text TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (domain_id, owner_chat_id)
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS domain_manifests_fts USING fts5(
        domain_key UNINDEXED,
        search_text,
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TABLE IF NOT EXISTS domain_embeddings (
        domain_key TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        dim INTEGER NOT NULL,
        vec BLOB NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.registryDb = db;

    // Seed starter manifests purely as data rows if registry is brand new
    const countRow = db.prepare("SELECT COUNT(*) as c FROM domain_manifests").get() as { c: number };
    if (countRow.c === 0) {
      for (const seed of STARTER_DOMAIN_MANIFESTS) {
        this.registerDomain(0, seed);
      }
    } else {
      // v15.1 Fix [B-2]: Idempotently tighten overly broad v14 starter_seed keywords on `general_analytics`
      const genRow = db
        .prepare("SELECT keywords_json, created_by FROM domain_manifests WHERE domain_id = 'general_analytics' AND owner_chat_id = 0")
        .get() as { keywords_json: string; created_by: string } | undefined;
      if (genRow && genRow.created_by === "starter_seed" && genRow.keywords_json.includes('"du lieu"')) {
        const tightSeed = STARTER_DOMAIN_MANIFESTS.find((s) => s.domainId === "general_analytics");
        if (tightSeed) {
          this.registerDomain(0, tightSeed);
          db.prepare("DELETE FROM domain_embeddings WHERE domain_key = 'general_analytics::0'").run();
        }
      }
    }
    return db;
  }

  private manifestKey(domainId: string, ownerChatId: number): string {
    return `${domainId}::${ownerChatId}`;
  }

  /**
   * Opens the dedicated physical SQLite store for a domain:
   * - `shared` -> `.bot/domains/<domainId>.sqlite`
   * - `group_private` -> `groups/<chatId>/memory.sqlite`
   */
  public getDomainDataDb(manifest: DomainManifest, chatId: number): DatabaseSync {
    if (manifest.scope === "shared") {
      const slug = manifest.domainId.replace(/[^a-z0-9_-]/g, "");
      const existing = this.sharedDomainDbs.get(slug);
      if (existing) return existing;
      const dir = path.join(this.sandbox.rootDir, ".bot", "domains");
      fs.mkdirSync(dir, { recursive: true });
      const db = new DatabaseSync(path.join(dir, `${slug}.sqlite`));
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
      initDomainDataTables(db);
      this.sharedDomainDbs.set(slug, db);
      return db;
    }

    const grpDb = this.memoryDb.getGroupDatabase(chatId);
    if (!this.initializedGroupDbs.has(chatId)) {
      initDomainDataTables(grpDb);
      this.initializedGroupDbs.add(chatId);
    }
    return grpDb;
  }

  public closeAll(): void {
    if (this.registryDb) {
      try {
        this.registryDb.close();
      } catch {
        // Ignore
      }
      this.registryDb = null;
    }
    for (const db of this.sharedDomainDbs.values()) {
      try {
        db.close();
      } catch {
        // Ignore
      }
    }
    this.sharedDomainDbs.clear();
  }

  /**
   * Dynamically creates or updates a Domain Manifest (shared or group_private).
   */
  public registerDomain(chatId: number, rawInput: Partial<DomainManifestInput> & { domainId: string; title: string; description: string }): DomainManifest {
    const parsed = domainManifestInputSchema.parse(rawInput);
    const db = this.getRegistryDb();
    const ownerChatId = parsed.scope === "shared" ? 0 : chatId;
    const now = new Date().toISOString();
    const prev = db
      .prepare("SELECT version FROM domain_manifests WHERE domain_id = ? AND owner_chat_id = ?")
      .get(parsed.domainId, ownerChatId) as { version: number } | undefined;
    const version = (prev?.version ?? 0) + 1;

    const searchText = normalizeVietnameseSearchText(
      [
        parsed.domainId,
        parsed.title,
        parsed.description,
        ...parsed.keywords,
        parsed.methodologyMd,
      ].join(" "),
    );

    db.prepare(
      `INSERT INTO domain_manifests
       (domain_id, owner_chat_id, title, description, keywords_json, scope, domain_class,
        compute_mode, evaluator_mode, metric_schema_json, collector_plugin,
        methodology_md, pitfalls_json, version, search_text, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(domain_id, owner_chat_id) DO UPDATE SET
         title = excluded.title,
         description = excluded.description,
         keywords_json = excluded.keywords_json,
         scope = excluded.scope,
         domain_class = excluded.domain_class,
         compute_mode = excluded.compute_mode,
         evaluator_mode = excluded.evaluator_mode,
         metric_schema_json = excluded.metric_schema_json,
         collector_plugin = excluded.collector_plugin,
         methodology_md = excluded.methodology_md,
         pitfalls_json = excluded.pitfalls_json,
         version = excluded.version,
         search_text = excluded.search_text,
         updated_at = excluded.updated_at`,
    ).run(
      parsed.domainId,
      ownerChatId,
      parsed.title,
      parsed.description,
      JSON.stringify(parsed.keywords),
      parsed.scope,
      parsed.domainClass,
      parsed.computeMode,
      parsed.evaluatorMode,
      JSON.stringify(parsed.metricSchema),
      parsed.collectorPlugin,
      parsed.methodologyMd,
      JSON.stringify(parsed.pitfalls),
      version,
      searchText,
      parsed.createdBy,
      now,
      now,
    );

    const dKey = this.manifestKey(parsed.domainId, ownerChatId);
    db.prepare("DELETE FROM domain_manifests_fts WHERE domain_key = ?").run(dKey);
    db.prepare("INSERT INTO domain_manifests_fts (domain_key, search_text) VALUES (?, ?)").run(
      dKey,
      searchText,
    );

    return this.getDomain(chatId, parsed.domainId)!;
  }

  /**
   * Appends new keywords to a domain manifest (used by Causal Double-Loop Patcher on `MISROUTED_DOMAIN`!).
   */
  public addDomainKeywords(chatId: number, domainId: string, newKeywords: string[]): DomainManifest | null {
    const existing = this.getDomain(chatId, domainId);
    if (!existing) return null;
    const merged = Array.from(
      new Set([...existing.keywords, ...newKeywords.map((k) => k.trim().toLowerCase()).filter((k) => k.length >= 2)]),
    ).slice(0, 24);
    if (merged.length === existing.keywords.length) return existing;
    return this.registerDomain(existing.ownerChatId ?? chatId, {
      ...existing,
      keywords: merged,
    });
  }

  public getDomain(chatId: number, domainId: string): DomainManifest | null {
    const db = this.getRegistryDb();
    const norm = domainId.trim().toLowerCase();
    // Prefer group-private override first, then shared global manifest (`owner_chat_id = 0`)
    const row = db
      .prepare(
        `SELECT * FROM domain_manifests
         WHERE domain_id = ? AND owner_chat_id IN (?, 0)
         ORDER BY CASE WHEN owner_chat_id = ? THEN 0 ELSE 1 END
         LIMIT 1`,
      )
      .get(norm, chatId, chatId) as unknown as ManifestDbRow | undefined;
    return row ? rowToManifest(row) : null;
  }

  public listDomains(chatId: number): DomainManifest[] {
    const db = this.getRegistryDb();
    const rows = db
      .prepare(
        `SELECT * FROM domain_manifests
         WHERE owner_chat_id IN (?, 0)
         ORDER BY scope ASC, domain_id ASC`,
      )
      .all(chatId) as unknown as ManifestDbRow[];
    // Deduplicate if group overrides a shared domain
    const byId = new Map<string, DomainManifest>();
    for (const r of rows) {
      const m = rowToManifest(r);
      if (!byId.has(m.domainId) || m.ownerChatId === chatId) {
        byId.set(m.domainId, m);
      }
    }
    return [...byId.values()];
  }

  public deleteDomain(chatId: number, domainId: string, allowSharedDelete: boolean): boolean {
    const db = this.getRegistryDb();
    const norm = domainId.trim().toLowerCase();
    const target = this.getDomain(chatId, norm);
    if (!target) return false;
    const ownerChatId = target.ownerChatId ?? 0;
    if ((target.scope === "shared" || ownerChatId === 0) && !allowSharedDelete) return false;
    const dKey = this.manifestKey(norm, ownerChatId);
    const res = db
      .prepare("DELETE FROM domain_manifests WHERE domain_id = ? AND owner_chat_id = ?")
      .run(norm, ownerChatId);
    db.prepare("DELETE FROM domain_manifests_fts WHERE domain_key = ?").run(dKey);
    db.prepare("DELETE FROM domain_embeddings WHERE domain_key = ?").run(dKey);
    return Number(res.changes ?? 0) > 0;
  }

  public saveDomainEmbedding(manifest: DomainManifest, model: string, vec: Float32Array): void {
    const db = this.getRegistryDb();
    const dKey = this.manifestKey(manifest.domainId, manifest.ownerChatId ?? 0);
    db.prepare(
      `INSERT OR REPLACE INTO domain_embeddings (domain_key, model, dim, vec, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(dKey, model, vec.length, float32ToBlob(vec), new Date().toISOString());
  }

  public listDomainsMissingEmbeddings(model: string): DomainManifest[] {
    const db = this.getRegistryDb();
    const rows = db
      .prepare(
        `SELECT m.* FROM domain_manifests m
         LEFT JOIN domain_embeddings e
           ON e.domain_key = (m.domain_id || '::' || m.owner_chat_id) AND e.model = ?
         WHERE e.domain_key IS NULL`,
      )
      .all(model) as unknown as ManifestDbRow[];
    return rows.map(rowToManifest);
  }

  /**
   * Dynamic RAG Domain Resolution (Zero Hardcoded Regexes!):
   * Matches any natural-language user prompt to the best matching registered domain via
   * exact slug/keyword hit + FTS5 BM25 + 384d Vector Cosine!
   */
  public resolveDomainForQuery(
    chatId: number,
    query: string,
    queryVector?: Float32Array | null,
  ): DomainResolutionHit | null {
    const db = this.getRegistryDb();
    const visible = this.listDomains(chatId);
    if (visible.length === 0) return null;

    const normQ = normalizeVietnameseSearchText(query);
    const bm25Ranks = new Map<string, number>();
    const ftsQ = buildFtsQuery(query);
    if (ftsQ) {
      try {
        const hits = db
          .prepare("SELECT domain_key FROM domain_manifests_fts WHERE domain_manifests_fts MATCH ? ORDER BY bm25(domain_manifests_fts) LIMIT 10")
          .all(ftsQ) as Array<{ domain_key: string }>;
        hits.forEach((h, idx) => bm25Ranks.set(h.domain_key, idx + 1));
      } catch {
        // Ignore FTS edge cases
      }
    }

    const vecScores = new Map<string, number>();
    if (queryVector && queryVector.length > 0) {
      const embRows = db
        .prepare("SELECT domain_key, vec FROM domain_embeddings")
        .all() as Array<{ domain_key: string; vec: Uint8Array }>;
      for (const e of embRows) {
        const cos = cosineSimilarityNormalized(queryVector, blobToFloat32(e.vec));
        if (cos >= 0.42) vecScores.set(e.domain_key, cos);
      }
    }

    const hasBoundaryPhrase = (text: string, phrase: string): boolean => {
      const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, "i").test(text);
    };

    let best: DomainResolutionHit | null = null;
    for (const m of visible) {
      const dKey = this.manifestKey(m.domainId, m.ownerChatId ?? 0);
      let kwBoost = 0;
      const slugSpace = m.domainId.replace(/_/g, " ");
      if (hasBoundaryPhrase(normQ, slugSpace) || hasBoundaryPhrase(normQ, m.domainId)) {
        kwBoost += 0.38;
      }
      for (const kw of m.keywords) {
        const nKw = normalizeVietnameseSearchText(kw);
        if (nKw.length >= 2 && hasBoundaryPhrase(normQ, nKw)) {
          kwBoost += 0.24;
        }
      }
      kwBoost = Math.min(0.65, kwBoost);

      const rBm25 = bm25Ranks.get(dKey);
      const cos = vecScores.get(dKey);
      const score =
        kwBoost +
        (rBm25 ? 0.25 / (1 + (rBm25 - 1) * 0.4) : 0) +
        (cos !== undefined ? cos * 0.55 : 0);

      // v15.1 Fix [B-2]: Require stronger corroboration (>= 0.34; >= 0.45 for catch-all general_analytics)
      // to stop casual sentences from falsely triggering domain routing!
      const minThreshold = m.domainId === "general_analytics" ? 0.45 : 0.34;
      if (score < minThreshold) continue;
      if (!best || score > best.score) {
        best = {
          manifest: m,
          score: Number(score.toFixed(4)),
          cosine: cos !== undefined ? Number(cos.toFixed(4)) : undefined,
          bm25Rank: rBm25,
        };
      }
    }

    return best;
  }

  // === Per-Domain Observations (Routed Dynamically to `.bot/domains/<slug>.sqlite` OR `groups/<chatId>/memory.sqlite`) ===

  public upsertObservation(
    chatId: number,
    manifest: DomainManifest,
    input: {
      entityKey: string;
      obsDate: string;
      metrics: Record<string, unknown>;
      sourceUrl?: string | undefined;
      validated?: boolean | undefined;
    },
  ): DomainObservationRecord {
    const db = this.getDomainDataDb(manifest, chatId);
    const entityKey = input.entityKey.trim().toLowerCase().slice(0, 48) || "default";
    const obsDate = input.obsDate.trim().slice(0, 10);
    const now = new Date().toISOString();
    const id = `obs_${crypto.randomBytes(4).toString("hex")}`;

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
      manifest.domainId,
      entityKey,
      obsDate,
      JSON.stringify(input.metrics),
      input.sourceUrl ?? null,
      input.validated === false ? 0 : 1,
      now,
    );

    const row = db
      .prepare(
        `SELECT id, domain, entity_key, obs_date, metrics_json, source_url, validated, created_at
         FROM domain_observations WHERE domain = ? AND entity_key = ? AND obs_date = ?`,
      )
      .get(manifest.domainId, entityKey, obsDate) as {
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
    manifest: DomainManifest,
    entityKey = "default",
    limit = 90,
  ): DomainObservationRecord[] {
    const db = this.getDomainDataDb(manifest, chatId);
    const normEntity = entityKey.trim().toLowerCase() || "default";
    const rows = db
      .prepare(
        `SELECT id, domain, entity_key, obs_date, metrics_json, source_url, validated, created_at
         FROM domain_observations
         WHERE domain = ? AND entity_key = ? AND validated = 1
         ORDER BY obs_date DESC
         LIMIT ?`,
      )
      .all(manifest.domainId, normEntity, Math.max(1, Math.min(365, limit))) as Array<{
      id: string;
      domain: string;
      entity_key: string;
      obs_date: string;
      metrics_json: string;
      source_url: string | null;
      validated: number;
      created_at: string;
    }>;

    return rows.reverse().map((r) => ({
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

  // === Analysis Reports History + RAG Search (Compare Today vs Yesterday/Last Week!) ===

  public saveAnalysisReport(
    chatId: number,
    manifest: DomainManifest,
    input: {
      entityKey: string;
      reportDate: string;
      summary: string;
      metricsSnapshot: Record<string, unknown>;
      strategyId?: string | undefined;
    },
  ): AnalysisReportRecord {
    const db = this.getDomainDataDb(manifest, chatId);
    const entityKey = input.entityKey.trim().toLowerCase().slice(0, 48) || "default";
    const prev = this.getRecentReports(chatId, manifest, entityKey, 1)[0];

    let deltaFromPrev: string | undefined;
    if (prev) {
      const curVal = Number(input.metricsSnapshot.latestValue ?? NaN);
      const prevVal = Number(prev.metricsSnapshot.latestValue ?? NaN);
      if (Number.isFinite(curVal) && Number.isFinite(prevVal) && prevVal !== 0) {
        const diff = curVal - prevVal;
        const pct = ((diff / Math.abs(prevVal)) * 100).toFixed(2);
        deltaFromPrev = `So với báo cáo ngày ${prev.reportDate}: ${prevVal} → ${curVal} (${diff >= 0 ? "+" : ""}${pct}%).`;
      } else {
        deltaFromPrev = `Báo cáo trước đó: ngày ${prev.reportDate} (${prev.summary.slice(0, 120)}).`;
      }
    }

    const id = `rpt_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const cleanSummary = redactSensitiveText(input.summary.trim().slice(0, 1600)).text;
    const searchText = normalizeVietnameseSearchText(
      `${manifest.domainId} ${manifest.title} ${entityKey} ${input.reportDate} ${cleanSummary}`,
    );
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO analysis_reports
       (id, domain, entity_key, report_date, summary, metrics_snapshot_json, strategy_id, delta_from_prev, search_text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      manifest.domainId,
      entityKey,
      input.reportDate.slice(0, 10),
      cleanSummary,
      JSON.stringify(input.metricsSnapshot),
      input.strategyId ?? null,
      deltaFromPrev ?? null,
      searchText,
      now,
    );
    db.prepare("INSERT INTO analysis_reports_fts (id, domain, search_text) VALUES (?, ?, ?)").run(
      id,
      manifest.domainId,
      searchText,
    );

    return {
      id,
      domain: manifest.domainId,
      entityKey,
      reportDate: input.reportDate.slice(0, 10),
      summary: cleanSummary,
      metricsSnapshot: input.metricsSnapshot,
      strategyId: input.strategyId,
      deltaFromPrev,
      createdAt: now,
    };
  }

  public getRecentReports(
    chatId: number,
    manifest: DomainManifest,
    entityKey?: string,
    limit = 5,
  ): AnalysisReportRecord[] {
    const db = this.getDomainDataDb(manifest, chatId);
    const rows = (
      entityKey
        ? db
            .prepare(
              `SELECT * FROM analysis_reports
               WHERE domain = ? AND entity_key = ?
               ORDER BY report_date DESC, created_at DESC LIMIT ?`,
            )
            .all(manifest.domainId, entityKey.toLowerCase(), Math.max(1, Math.min(20, limit)))
        : db
            .prepare(
              `SELECT * FROM analysis_reports
               WHERE domain = ?
               ORDER BY report_date DESC, created_at DESC LIMIT ?`,
            )
            .all(manifest.domainId, Math.max(1, Math.min(20, limit)))
    ) as Array<{
      id: string;
      domain: string;
      entity_key: string;
      report_date: string;
      summary: string;
      metrics_snapshot_json: string;
      strategy_id: string | null;
      delta_from_prev: string | null;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      domain: r.domain,
      entityKey: r.entity_key,
      reportDate: r.report_date,
      summary: r.summary,
      metricsSnapshot: JSON.parse(r.metrics_snapshot_json || "{}") as Record<string, unknown>,
      strategyId: r.strategy_id ?? undefined,
      deltaFromPrev: r.delta_from_prev ?? undefined,
      createdAt: r.created_at,
    }));
  }
}
