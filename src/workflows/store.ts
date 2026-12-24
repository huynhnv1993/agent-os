import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { defaultWorkflow, parseScope, parseWorkflow, validateWorkflow, workflowDigest, WorkflowError, WORKFLOW_CAPABILITY,
  type WorkflowDefinition, type WorkflowKind } from "./definition.js";
import type { WorkflowResult, WorkflowTrace } from "./runner.js";
import type { ActionResultRecord } from "../admin/action-worker.js";

export interface PublishedWorkflow { version: number; digest: string; at: string; definition: WorkflowDefinition }
export interface WorkflowDocument {
  revision: number; draft: WorkflowDefinition; activeVersion: number | null;
  versions: Array<{ version: number; digest: string; at: string; name: string }>;
  test: { digest: string; capability: string; status: "completed" | "failed"; at: string; trace: WorkflowTrace[] } | null;
}
export interface WorkflowRun {
  id: string; scope: string; kind: WorkflowKind; version: number | null; digest: string; definition: WorkflowDefinition;
  mode: "data" | "model" | "simulate" | "live";
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "uncertain";
  at: string; updatedAt: string; current?: string; owner?: string; executing?: boolean; retryAt?: number;
  previous?: ActionResultRecord; trace: WorkflowTrace[]; query?: string; answer?: string; detail: string;
}
const safeId = (id: string) => /^[a-f0-9-]{36}$/.test(id);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/** Definitions use complete immutable revisions and exclusive commits; runs have one worker writer. */
export class WorkflowStore {
  constructor(public readonly sandbox: SandboxFs) {}
  private base(scope: string, kind: WorkflowKind) {
    const { chatId } = parseScope(scope);
    if (!["data", "answer"].includes(kind)) throw new WorkflowError(400, "Loại quy trình không hợp lệ.");
    // A Telegram group has one answering policy even when multiple archive accounts can see it.
    return `.bot/workflows/definitions/${kind}-${hash(kind === "answer" ? String(chatId) : scope)}`;
  }
  async names(relative: string): Promise<string[]> {
    try { return await fs.readdir(await this.sandbox.resolveSafePath(relative)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  async read<T>(relative: string): Promise<T | null> {
    try {
      const file = await this.sandbox.resolveSafePath(relative);
      if ((await fs.stat(file)).size > 512 * 1024) throw new WorkflowError(413, "Bản ghi quy trình vượt giới hạn.");
      return JSON.parse(await fs.readFile(file, "utf8")) as T;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  async write(relative: string, value: unknown, exclusive = false) {
    const body = JSON.stringify(value);
    if (Buffer.byteLength(body) > 512 * 1024) throw new WorkflowError(413, "Bản ghi quy trình vượt giới hạn.");
    await this.sandbox.makeDir(relative.slice(0, relative.lastIndexOf("/")));
    const target = await this.sandbox.resolveSafePath(relative), temporary = await this.sandbox.resolveSafePath(`${relative}.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, body, { mode: 0o600 });
      if (exclusive) await fs.link(temporary, target); else await fs.rename(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new WorkflowError(409, "Bản đã thay đổi ở cửa sổ khác. Tải bản mới trước khi lưu tiếp.");
      throw error;
    } finally { await fs.unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
  }
  async document(scope: string, kind: WorkflowKind): Promise<WorkflowDocument> {
    const base = this.base(scope, kind);
    const revisions = (await this.names(base)).filter(name => /^state-\d+\.json$/.test(name)).map(name => Number(name.slice(6, -5))).sort((a, b) => b - a);
    if (!revisions.length) return { revision: 0, draft: defaultWorkflow(scope, kind), activeVersion: null, versions: [], test: null };
    const doc = await this.read<WorkflowDocument>(`${base}/state-${revisions[0]}.json`);
    if (!doc || doc.revision !== revisions[0] || !Array.isArray(doc.versions) || doc.versions.length > 30
      || this.base(parseWorkflow(doc.draft).scope, doc.draft.kind) !== base) throw new WorkflowError(409, "Bản lưu quy trình không hợp lệ; cần kiểm tra dữ liệu.");
    return doc;
  }
  private async expected(scope: string, kind: WorkflowKind, revision: number) {
    const doc = await this.document(scope, kind);
    if (!Number.isSafeInteger(revision) || revision !== doc.revision) throw new WorkflowError(409, "Bản nháp đã thay đổi. Tải bản mới để so sánh; nội dung đang sửa được giữ lại.");
    if (revision >= 400) throw new WorkflowError(409, "Đã đạt 400 lần lưu; cần lưu trữ lịch sử trước khi tạo thêm phiên bản.");
    return doc;
  }
  private async commit(scope: string, kind: WorkflowKind, doc: WorkflowDocument) {
    const next = { ...doc, revision: doc.revision + 1 };
    await this.write(`${this.base(scope, kind)}/state-${next.revision}.json`, next, true); return next;
  }
  async save(scope: string, kind: WorkflowKind, revision: number, value: unknown) {
    const doc = await this.expected(scope, kind, revision), draft = parseWorkflow(value);
    if (draft.scope !== scope || draft.kind !== kind) throw new WorkflowError(400, "Bản nháp không khớp phạm vi hoặc loại quy trình.");
    return this.commit(scope, kind, { ...doc, draft, test: null });
  }
  async recordTest(scope: string, kind: WorkflowKind, revision: number, result: WorkflowResult) {
    const doc = await this.expected(scope, kind, revision);
    if (result.digest !== workflowDigest(doc.draft)) throw new WorkflowError(409, "Lượt thử thuộc bản nháp khác.");
    return this.commit(scope, kind, { ...doc, test: { digest: result.digest, capability: WORKFLOW_CAPABILITY, status: result.status, at: result.at, trace: result.trace } });
  }
  async publish(scope: string, kind: WorkflowKind, revision: number) {
    const doc = await this.expected(scope, kind, revision), errors = validateWorkflow(doc.draft);
    if (errors.length) throw new WorkflowError(400, errors.join(" "));
    const digest = workflowDigest(doc.draft);
    if (doc.test?.status !== "completed" || doc.test.digest !== digest || doc.test.capability !== WORKFLOW_CAPABILITY) throw new WorkflowError(409, "Cần chạy thử thành công đúng bản nháp trước khi áp dụng.");
    if (doc.versions.length >= 30) throw new WorkflowError(409, "Đã đạt giới hạn 30 phiên bản; cần lưu trữ lịch sử trước khi áp dụng thêm.");
    const existing = doc.versions.find(item => item.digest === digest);
    if (existing) return this.commit(scope, kind, { ...doc, activeVersion: existing.version });
    const published: PublishedWorkflow = { version: doc.versions.length + 1, digest, at: new Date().toISOString(), definition: doc.draft };
    const file = `${this.base(scope, kind)}/version-${digest}.json`;
    // Content-addressed definitions may be shared by racing equivalent publishers.
    if (!await this.read(file)) { try { await this.write(file, published, true); } catch (error) { if (!(error instanceof WorkflowError && error.status === 409)) throw error; } }
    return this.commit(scope, kind, { ...doc, activeVersion: published.version,
      versions: [...doc.versions, { version: published.version, digest, at: published.at, name: doc.draft.name }] });
  }
  async version(scope: string, kind: WorkflowKind, version: number): Promise<PublishedWorkflow> {
    const doc = await this.document(scope, kind), meta = doc.versions.find(item => item.version === version);
    if (!meta) throw new WorkflowError(404, "Không có phiên bản đã chọn.");
    const stored = await this.read<PublishedWorkflow>(`${this.base(scope, kind)}/version-${meta.digest}.json`);
    if (!stored || workflowDigest(stored.definition) !== meta.digest || validateWorkflow(stored.definition, "read").length
      || stored.definition.kind !== kind || this.base(stored.definition.scope, kind) !== this.base(scope, kind)) throw new WorkflowError(409, "Phiên bản lưu không hợp lệ.");
    return { ...stored, version: meta.version, at: meta.at };
  }
  async active(scope: string, kind: WorkflowKind): Promise<PublishedWorkflow | null> {
    const doc = await this.document(scope, kind); return doc.activeVersion === null ? null : this.version(scope, kind, doc.activeVersion);
  }
  async rollback(scope: string, kind: WorkflowKind, revision: number, version: number | null) {
    const doc = await this.expected(scope, kind, revision);
    if (version !== null) {
      const saved = await this.version(scope, kind, version);
      const errors = validateWorkflow(saved.definition);
      if (errors.length) throw new WorkflowError(400, errors.join(" "));
    }
    return this.commit(scope, kind, { ...doc, activeVersion: version });
  }
  async createRun(definition: WorkflowDefinition, mode: WorkflowRun["mode"], version: number | null, query?: string) {
    const errors = validateWorkflow(definition); if (errors.length) throw new WorkflowError(400, errors.join(" "));
    if ((await this.names(".bot/workflows/runs")).filter(name => name.endsWith(".json")).length >= 500) throw new WorkflowError(409, "Lịch sử đã đạt 500 lượt; cần lưu trữ trước khi chạy thêm.");
    const now = new Date().toISOString();
    const run: WorkflowRun = { id: randomUUID(), scope: definition.scope, kind: definition.kind, definition, digest: workflowDigest(definition),
      version, mode, status: "queued", at: now, updatedAt: now, current: definition.entry, trace: [], detail: "Đã xếp hàng; chưa thực thi.", ...(query ? { query } : {}) };
    if (mode === "data") {
      const lane = `.bot/workflows/queues/${hash(definition.scope)}`;
      const revisions = (await this.names(lane)).filter(name => /^claim-\d+\.json$/.test(name)).map(name => Number(name.slice(6, -5)));
      const revision = Math.max(0, ...revisions);
      if (revision) {
        const claim = await this.read<{ id: string }>(`${lane}/claim-${revision}.json`);
        const previous = claim && safeId(claim.id) ? await this.read<WorkflowRun>(`.bot/workflows/runs/${claim.id}.json`) : null;
        if (!previous || !["completed", "failed", "cancelled"].includes(previous.status)) {
          throw new WorkflowError(409, "Nhóm đã có lượt đang chạy hoặc cần đối soát; chưa thể xếp thêm lượt.");
        }
      }
      // Reserve before exposing a runnable file. A crash here blocks the lane for reconciliation.
      await this.write(`${lane}/claim-${revision + 1}.json`, { id: run.id, at: now }, true);
    }
    await this.write(`.bot/workflows/runs/${run.id}.json`, run, true); return run;
  }
  async getRun(id: string) {
    if (!safeId(id)) throw new WorkflowError(400, "Mã lượt chạy không hợp lệ.");
    const run = await this.read<WorkflowRun>(`.bot/workflows/runs/${id}.json`);
    if (!run || run.id !== id || validateWorkflow(run.definition, "read").length || workflowDigest(run.definition) !== run.digest
      || run.scope !== run.definition.scope || run.kind !== run.definition.kind
      || !["queued", "running", "completed", "failed", "cancelled", "uncertain"].includes(run.status)
      || !["data", "model", "simulate", "live"].includes(run.mode)
      || (run.mode === "data" && run.kind !== "data") || (["model", "live"].includes(run.mode) && run.kind !== "answer")
      || !Array.isArray(run.trace) || run.trace.length > 24 || !Number.isFinite(Date.parse(run.at)) || !Number.isFinite(Date.parse(run.updatedAt))) {
      throw new WorkflowError(404, "Không đọc được lượt chạy hợp lệ.");
    }
    return run;
  }
  async saveRun(run: WorkflowRun) { if (!safeId(run.id)) throw new WorkflowError(400, "Mã lượt không hợp lệ."); run.updatedAt = new Date().toISOString(); await this.write(`.bot/workflows/runs/${run.id}.json`, run); }
  async runs(scope?: string, kind?: WorkflowKind) {
    const all: WorkflowRun[] = [];
    const names = (await this.names(".bot/workflows/runs")).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).slice(0, 500);
    for (let i = 0; i < names.length; i += 8) {
      const batch = await Promise.all(names.slice(i, i + 8).map(name => this.getRun(name.slice(0, -5))));
      for (const run of batch) {
        if (kind && run.kind !== kind) continue;
        if (!scope || run.scope === scope) all.push(run);
      }
    }
    return all.sort((a, b) => b.at.localeCompare(a.at));
  }
  async cancel(run: WorkflowRun) { await this.write(`.bot/workflows/cancel/${run.id}.json`, { at: new Date().toISOString() }); }
  async isCancelled(id: string) { if (!safeId(id)) throw new WorkflowError(400, "Mã lượt không hợp lệ."); return Boolean(await this.read(`.bot/workflows/cancel/${id}.json`)); }
}
