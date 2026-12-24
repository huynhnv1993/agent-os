import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  executeUniversalAlgorithm,
  runAlgorithmTestCases,
  universalAlgorithmSchema,
  type AlgorithmTestSuiteResult,
} from "../ai/universal-compute.js";
import { runInSandbox, runSandboxTestCases, type SandboxBundle } from "./sandbox-runner.js";

export type ForgeTier = "dsl" | "sandbox" | "code_patch";
export type ForgeScope = "global" | "group" | "member";
export type ForgeStatus = "draft" | "tested" | "active" | "disabled" | "rejected";

export interface ForgeToolRecord {
  id: string;
  version: number;
  name: string;
  description: string;
  tier: ForgeTier;
  scope: ForgeScope;
  scopeId: string;
  status: ForgeStatus;
  reasoningMd: string;
  inputSchemaJson: string;
  payloadJson: string;
  testCasesJson: string;
  lastTestReport: AlgorithmTestSuiteResult | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ForgeToolVersionRecord {
  toolId: string;
  version: number;
  payloadJson: string;
  reasoningMd: string;
  testCasesJson: string;
  savedAt: string;
}

export interface SaveForgeToolInput {
  id: string;
  name: string;
  description: string;
  tier?: ForgeTier | undefined;
  scope?: ForgeScope | undefined;
  scopeId?: string | undefined;
  reasoningMd?: string | undefined;
  inputSchemaJson?: string | undefined;
  payloadJson: string;
  testCasesJson?: string | undefined;
  createdBy?: string | undefined;
}

export interface ForgeDomainSummary {
  domainId: string;
  title: string;
  scope: string;
  computeMode: string;
  collectorPlugin: string;
  keywords: string[];
  updatedAt: string;
}

export interface ForgeCognitiveSummary {
  id: string;
  title: string;
  kind: string;
  domain: string;
  status: string;
}

export interface UnifiedForgeOverview {
  tools: ForgeToolRecord[];
  domains: ForgeDomainSummary[];
  cognitiveAssets: ForgeCognitiveSummary[];
  counts: {
    tools: number;
    activeTools: number;
    domains: number;
    cognitiveAssets: number;
  };
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/i;

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToRecord(row: Record<string, unknown>): ForgeToolRecord {
  return {
    id: String(row.id),
    version: Number(row.version) || 1,
    name: String(row.name),
    description: String(row.description ?? ""),
    tier: (String(row.tier) as ForgeTier) || "dsl",
    scope: (String(row.scope) as ForgeScope) || "global",
    scopeId: String(row.scope_id ?? "0"),
    status: (String(row.status) as ForgeStatus) || "draft",
    reasoningMd: String(row.reasoning_md ?? ""),
    inputSchemaJson: String(row.input_schema_json ?? "{}"),
    payloadJson: String(row.payload_json ?? "{}"),
    testCasesJson: String(row.test_cases_json ?? "[]"),
    lastTestReport: safeJsonParse<AlgorithmTestSuiteResult | null>(
      row.last_test_report_json as string | null,
      null,
    ),
    createdBy: String(row.created_by ?? "owner"),
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

export class ForgeToolStore {
  private readonly dbPath: string;
  private db: DatabaseSync | null = null;

  constructor(private readonly sandboxRoot: string) {
    this.dbPath = path.join(sandboxRoot, ".bot", "forge", "tool_forge.sqlite");
  }

  private getDb(): DatabaseSync {
    if (this.db) return this.db;
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const db = new DatabaseSync(this.dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS forge_tools (
        id TEXT PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 1,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        tier TEXT NOT NULL CHECK (tier IN ('dsl', 'sandbox', 'code_patch')),
        scope TEXT NOT NULL CHECK (scope IN ('global', 'group', 'member')),
        scope_id TEXT NOT NULL DEFAULT '0',
        status TEXT NOT NULL CHECK (status IN ('draft', 'tested', 'active', 'disabled', 'rejected')),
        reasoning_md TEXT NOT NULL DEFAULT '',
        input_schema_json TEXT NOT NULL DEFAULT '{}',
        payload_json TEXT NOT NULL,
        test_cases_json TEXT NOT NULL DEFAULT '[]',
        last_test_report_json TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS forge_tool_versions (
        tool_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        reasoning_md TEXT NOT NULL,
        test_cases_json TEXT NOT NULL,
        saved_at TEXT NOT NULL,
        PRIMARY KEY (tool_id, version)
      );
    `);
    this.db = db;
    return db;
  }

  public close(): void {
    this.db?.close();
    this.db = null;
  }

  public listTools(): ForgeToolRecord[] {
    const rows = this.getDb()
      .prepare(`SELECT * FROM forge_tools ORDER BY updated_at DESC, id ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToRecord);
  }

  public getTool(id: string): ForgeToolRecord | null {
    const row = this.getDb()
      .prepare(`SELECT * FROM forge_tools WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? rowToRecord(row) : null;
  }

  public listVersions(toolId: string): ForgeToolVersionRecord[] {
    const rows = this.getDb()
      .prepare(
        `SELECT tool_id, version, payload_json, reasoning_md, test_cases_json, saved_at
         FROM forge_tool_versions WHERE tool_id = ? ORDER BY version DESC`,
      )
      .all(toolId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      toolId: String(r.tool_id),
      version: Number(r.version),
      payloadJson: String(r.payload_json),
      reasoningMd: String(r.reasoning_md),
      testCasesJson: String(r.test_cases_json),
      savedAt: String(r.saved_at),
    }));
  }

  public saveTool(input: SaveForgeToolInput): ForgeToolRecord {
    const id = input.id.trim().toLowerCase();
    if (!SLUG_RE.test(id)) {
      throw new Error("Mã tool chỉ gồm chữ thường, số, dấu - hoặc _ (2–64 ký tự).");
    }
    const name = input.name.trim();
    if (!name) throw new Error("Tên tool không được để trống.");
    const parsedPayload = safeJsonParse<Record<string, unknown> | null>(input.payloadJson, null);
    if (!parsedPayload || typeof parsedPayload !== "object") {
      throw new Error("payloadJson phải là JSON object hợp lệ.");
    }
    const tier: ForgeTier = input.tier ?? "dsl";
    if (tier === "dsl") {
      const check = universalAlgorithmSchema.safeParse(parsedPayload);
      if (!check.success) {
        const msg = check.error.issues[0]?.message ?? "DSL schema không hợp lệ.";
        throw new Error(`DSL không hợp lệ: ${msg}`);
      }
    }

    const db = this.getDb();
    const existing = this.getTool(id);
    const now = new Date().toISOString();
    const nextVersion = existing ? existing.version + 1 : 1;
    const scope: ForgeScope = input.scope ?? existing?.scope ?? "global";
    const scopeId = String(input.scopeId ?? existing?.scopeId ?? "0").trim() || "0";
    const reasoningMd = String(input.reasoningMd ?? "");
    const inputSchemaJson = String(input.inputSchemaJson ?? "{}");
    const testCasesJson = String(input.testCasesJson ?? "[]");
    const normalizedPayload = JSON.stringify(parsedPayload, null, 2);

    db.prepare(
      `INSERT INTO forge_tools (
        id, version, name, description, tier, scope, scope_id, status,
        reasoning_md, input_schema_json, payload_json, test_cases_json,
        last_test_report_json, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, NULL, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        version = excluded.version,
        name = excluded.name,
        description = excluded.description,
        tier = excluded.tier,
        scope = excluded.scope,
        scope_id = excluded.scope_id,
        status = 'draft',
        reasoning_md = excluded.reasoning_md,
        input_schema_json = excluded.input_schema_json,
        payload_json = excluded.payload_json,
        test_cases_json = excluded.test_cases_json,
        last_test_report_json = NULL,
        updated_at = excluded.updated_at`,
    ).run(
      id,
      nextVersion,
      name,
      input.description.trim(),
      tier,
      scope,
      scopeId,
      reasoningMd,
      inputSchemaJson,
      normalizedPayload,
      testCasesJson,
      input.createdBy ?? existing?.createdBy ?? "owner",
      existing?.createdAt ?? now,
      now,
    );

    db.prepare(
      `INSERT OR REPLACE INTO forge_tool_versions (tool_id, version, payload_json, reasoning_md, test_cases_json, saved_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, nextVersion, normalizedPayload, reasoningMd, testCasesJson, now);

    return this.getTool(id)!;
  }

  public runTests(toolId: string, sampleInput?: Record<string, unknown>): {
    tool: ForgeToolRecord;
    report: AlgorithmTestSuiteResult;
    sampleOutput?: unknown;
  } {
    const tool = this.getTool(toolId);
    if (!tool) throw new Error(`Không tìm thấy tool "${toolId}".`);
    if (tool.tier !== "dsl") {
      throw new Error(`Chạy test tự động Pha 1 hiện áp dụng cho tầng DSL (tier="${tool.tier}").`);
    }
    const payload = safeJsonParse<Record<string, unknown>>(tool.payloadJson, {});
    const extraTests = safeJsonParse<Array<Record<string, unknown>>>(tool.testCasesJson, []);
    const mergedPayload =
      Array.isArray(extraTests) && extraTests.length > 0 && !("testCases" in payload)
        ? { ...payload, testCases: extraTests }
        : payload;

    const report = runAlgorithmTestCases(mergedPayload);
    const nextStatus: ForgeStatus =
      report.total > 0 && report.passed === report.total
        ? tool.status === "active"
          ? "active"
          : "tested"
        : tool.status === "active"
          ? "disabled"
          : "draft";

    this.getDb()
      .prepare(`UPDATE forge_tools SET status = ?, last_test_report_json = ?, updated_at = ? WHERE id = ?`)
      .run(nextStatus, JSON.stringify(report), new Date().toISOString(), toolId);

    let sampleOutput: unknown;
    if (sampleInput && typeof sampleInput === "object") {
      sampleOutput = executeUniversalAlgorithm(mergedPayload, {
        facts: sampleInput,
      });
    }

    return {
      tool: this.getTool(toolId)!,
      report,
      ...(sampleOutput !== undefined ? { sampleOutput } : {}),
    };
  }

  public async runTestsAsync(toolId: string, sampleInput?: Record<string, unknown>): Promise<{
    tool: ForgeToolRecord;
    report: AlgorithmTestSuiteResult;
    sampleOutput?: unknown;
  }> {
    const tool = this.getTool(toolId);
    if (!tool) throw new Error(`Không tìm thấy tool "${toolId}".`);
    if (tool.tier === "dsl") {
      return this.runTests(toolId, sampleInput);
    }
    if (tool.tier !== "sandbox") {
      throw new Error(`Chạy test tự động hiện áp dụng cho tầng DSL và Sandbox (tier="${tool.tier}").`);
    }
    const payload = safeJsonParse<SandboxBundle>(tool.payloadJson, { code: "" });
    const extraTests = safeJsonParse<NonNullable<SandboxBundle["testCases"]>>(tool.testCasesJson, []);
    const bundle: SandboxBundle = {
      code: String(payload.code ?? ""),
      testCases: Array.isArray(payload.testCases) && payload.testCases.length > 0 ? payload.testCases : extraTests,
    };
    const rawReport = await runSandboxTestCases(bundle);
    const report: AlgorithmTestSuiteResult = {
      total: rawReport.total,
      passed: rawReport.passed,
      failed: rawReport.failed,
      details: rawReport.details.map((d) => ({
        name: d.name,
        passed: d.passed,
        expected: typeof d.expected === "number" ? d.expected : 0,
        ...(typeof d.actual === "number" ? { actual: d.actual } : {}),
        ...(d.error ? { error: d.error } : {}),
      })),
    };
    const nextStatus: ForgeStatus =
      report.total > 0 && report.passed === report.total
        ? tool.status === "active"
          ? "active"
          : "tested"
        : tool.status === "active"
          ? "disabled"
          : "draft";

    this.getDb()
      .prepare(`UPDATE forge_tools SET status = ?, last_test_report_json = ?, updated_at = ? WHERE id = ?`)
      .run(nextStatus, JSON.stringify(report), new Date().toISOString(), toolId);

    let sampleOutput: unknown;
    if (sampleInput && typeof sampleInput === "object") {
      const exec = await runInSandbox(bundle.code, sampleInput);
      sampleOutput = exec.ok ? exec.output : { error: exec.error };
    }

    return {
      tool: this.getTool(toolId)!,
      report,
      ...(sampleOutput !== undefined ? { sampleOutput } : {}),
    };
  }

  public async executeTool(toolId: string, input: Record<string, unknown>): Promise<{
    tool: ForgeToolRecord;
    output: unknown;
    durationMs: number;
  }> {
    const tool = this.getTool(toolId);
    if (!tool) throw new Error(`Không tìm thấy tool "${toolId}".`);
    if (tool.status !== "active") {
      throw new Error(`Tool "${toolId}" chưa được kích hoạt (status=${tool.status}).`);
    }
    const started = Date.now();
    if (tool.tier === "dsl") {
      const payload = safeJsonParse<Record<string, unknown>>(tool.payloadJson, {});
      const out = executeUniversalAlgorithm(payload, { facts: input });
      return { tool, output: out, durationMs: Date.now() - started };
    }
    if (tool.tier === "sandbox") {
      const payload = safeJsonParse<SandboxBundle>(tool.payloadJson, { code: "" });
      const res = await runInSandbox(String(payload.code ?? ""), input);
      if (!res.ok) throw new Error(res.error || "Sandbox thực thi thất bại.");
      return { tool, output: res.output, durationMs: res.durationMs };
    }
    throw new Error(`Không thể thực thi trực tiếp tool tier="${tool.tier}".`);
  }

  public async approveToolByOwner(toolId: string, isOwner: boolean): Promise<{
    tool: ForgeToolRecord;
    report: AlgorithmTestSuiteResult | null;
  }> {
    if (!isOwner) {
      throw new Error("Chỉ Bot Owner mới có quyền duyệt kích hoạt tool.");
    }
    const tool = this.getTool(toolId);
    if (!tool) throw new Error(`Không tìm thấy tool "${toolId}".`);
    let report = tool.lastTestReport;
    if (!report || report.total === 0) {
      const tested = await this.runTestsAsync(toolId);
      report = tested.report;
    }
    if (!report || report.total < 1 || report.passed !== report.total) {
      throw new Error(`Không thể kích hoạt "${toolId}": kết quả test mới đạt ${report?.passed ?? 0}/${report?.total ?? 0} PASS.`);
    }
    return { tool: this.setStatus(toolId, "active"), report };
  }

  public listActiveToolsSummary(scopeFilter?: { chatId?: number; userId?: number }): Array<{
    id: string;
    name: string;
    description: string;
    tier: ForgeTier;
    scope: ForgeScope;
  }> {
    return this.listTools()
      .filter((t) => {
        if (t.status !== "active") return false;
        if (t.scope === "global") return true;
        if (t.scope === "group" && scopeFilter?.chatId !== undefined) {
          return t.scopeId === String(scopeFilter.chatId);
        }
        if (t.scope === "member" && scopeFilter?.userId !== undefined) {
          return t.scopeId === String(scopeFilter.userId);
        }
        return false;
      })
      .map((t) => ({ id: t.id, name: t.name, description: t.description, tier: t.tier, scope: t.scope }));
  }

  public setStatus(toolId: string, target: "active" | "disabled"): ForgeToolRecord {
    const tool = this.getTool(toolId);
    if (!tool) throw new Error(`Không tìm thấy tool "${toolId}".`);
    if (target === "active") {
      const report = tool.lastTestReport;
      if (!report || report.total < 1 || report.passed !== report.total) {
        throw new Error("Cần chạy Test Case đạt 100% PASS (tối thiểu 1 test case) trước khi kích hoạt tool.");
      }
    }
    this.getDb()
      .prepare(`UPDATE forge_tools SET status = ?, updated_at = ? WHERE id = ?`)
      .run(target, new Date().toISOString(), toolId);
    return this.getTool(toolId)!;
  }

  public rollback(toolId: string, version: number): ForgeToolRecord {
    const tool = this.getTool(toolId);
    if (!tool) throw new Error(`Không tìm thấy tool "${toolId}".`);
    const ver = this.getDb()
      .prepare(
        `SELECT payload_json, reasoning_md, test_cases_json FROM forge_tool_versions WHERE tool_id = ? AND version = ?`,
      )
      .get(toolId, version) as Record<string, unknown> | undefined;
    if (!ver) throw new Error(`Không tìm thấy phiên bản v${version} của "${toolId}".`);

    return this.saveTool({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      tier: tool.tier,
      scope: tool.scope,
      scopeId: tool.scopeId,
      reasoningMd: String(ver.reasoning_md ?? ""),
      inputSchemaJson: tool.inputSchemaJson,
      payloadJson: String(ver.payload_json),
      testCasesJson: String(ver.test_cases_json ?? "[]"),
      createdBy: "rollback",
    });
  }

  public getUnifiedOverview(): UnifiedForgeOverview {
    const tools = this.listTools();
    const domains: ForgeDomainSummary[] = [];
    const regPath = path.join(this.sandboxRoot, ".bot", "domains", "registry.sqlite");
    if (fs.existsSync(regPath)) {
      const regDb = new DatabaseSync(regPath, { readOnly: true });
      try {
        const rows = regDb
          .prepare(
            `SELECT domain_id, title, scope, compute_mode, collector_plugin, keywords_json, updated_at
             FROM domain_manifests ORDER BY domain_id ASC`,
          )
          .all() as Array<Record<string, unknown>>;
        for (const r of rows) {
          domains.push({
            domainId: String(r.domain_id),
            title: String(r.title),
            scope: String(r.scope),
            computeMode: String(r.compute_mode),
            collectorPlugin: String(r.collector_plugin ?? "manual"),
            keywords: safeJsonParse<string[]>(r.keywords_json as string, []),
            updatedAt: String(r.updated_at ?? ""),
          });
        }
      } catch {
        /* ignore unreadable registry */
      } finally {
        regDb.close();
      }
    }

    const cognitiveAssets: ForgeCognitiveSummary[] = [];
    const vaultPath = path.join(this.sandboxRoot, ".bot", "knowledge_vault.sqlite");
    if (fs.existsSync(vaultPath)) {
      const vDb = new DatabaseSync(vaultPath, { readOnly: true });
      try {
        const rows = vDb
          .prepare(
            `SELECT id, title, kind, domain, status FROM cognitive_assets ORDER BY updated_at DESC LIMIT 60`,
          )
          .all() as Array<Record<string, unknown>>;
        for (const r of rows) {
          cognitiveAssets.push({
            id: String(r.id),
            title: String(r.title ?? r.id),
            kind: String(r.kind ?? "asset"),
            domain: String(r.domain ?? "general"),
            status: String(r.status ?? "active"),
          });
        }
      } catch {
        /* table schema may vary */
      } finally {
        vDb.close();
      }
    }

    return {
      tools,
      domains,
      cognitiveAssets,
      counts: {
        tools: tools.length,
        activeTools: tools.filter((t) => t.status === "active").length,
        domains: domains.length,
        cognitiveAssets: cognitiveAssets.length,
      },
    };
  }
}
