import { z } from "zod";
import type { ConsoleData } from "./console-data.js";
import { defaultWorkflow, parseWorkflow, retrievalConfig, validateWorkflow, workflowCatalog, workflowKind, WORKFLOW_CAPABILITY, WorkflowError, type WorkflowKind } from "../workflows/definition.js";
import { WorkflowStore, type WorkflowRun } from "../workflows/store.js";
import { runWorkflow } from "../workflows/runner.js";
import type { WorkflowWorkerAdapters } from "../workflows/worker.js";
import { generateWorkflowAnswer, type WorkflowModel } from "../workflows/model.js";
import { EgressSanitizer } from "../security/egress-sanitizer.js";
import { workflowTemplates } from "../workflows/templates.js";
import { assessTurn } from "../ai/turn-assessment.js";
import { workflowRoute } from "../workflows/routing.js";
import { isRedrawRequest } from "../ai/image-review.js";
import { selectToolGroups } from "../ai/tool-router.js";
import { hasVisualAnaphoraCue } from "../telegram/photo-tools.js";
import { inspectSchema, retrieveWorkflowSources, workflowEvidence } from "./workflow-evidence.js";

export function createWorkflowAdapters(data: ConsoleData, model?: WorkflowModel, sanitizer = new EgressSanitizer()): WorkflowWorkerAdapters {
  return { authorize: scope => data.workflowScope(scope),
    retrieve: async (scope, query, config) => {
      const result = await retrieveWorkflowSources(data, scope, query, config);
      return { count: result.hits.length, context: result.contextPreview ?? "" };
    }, ...(model ? { generate: (query: string, context: string, instructions: string) => generateWorkflowAnswer(model, sanitizer, query, context, instructions) } : {}) };
}
const routeSchema = z.object({ op: z.literal("route"), group: z.string().max(80), goal: z.string().trim().min(1).max(100),
  query: z.string().trim().min(1).max(500) }).strict();
const requestSchema = z.object({ op: z.enum(["save", "test", "preview", "publish", "rollback", "run", "cancel", "example"]),
  hits: z.union([z.number().int().min(0).max(10), z.literal("error")]).optional(),
  group: z.string().max(80), kind: workflowKind, revision: z.number().int().min(0).optional(), definition: z.unknown().optional(),
  query: z.string().max(500).optional(), version: z.number().int().positive().nullable().optional(), runId: z.string().uuid().optional() }).strict();

export class WorkflowConsole {
  readonly store: WorkflowStore;
  constructor(private readonly data: ConsoleData, private readonly model?: WorkflowModel, private readonly sanitizer = new EgressSanitizer()) {
    this.store = new WorkflowStore(data.sandbox);
  }
  /** One scoped read, independent of drafts, AI and the worker. */
  async inspect(value: unknown, signal: AbortSignal) {
    const parsed = inspectSchema.safeParse(value);
    if (!parsed.success) throw new WorkflowError(400, "Nhập câu hỏi từ 1 đến 500 ký tự và chọn kho hợp lệ.");
    const { group, query, config } = parsed.data;
    const scope = await this.data.workflowScope(group);
    if (scope.startsWith("bot:") && config.sources.includes("archive")) {
      throw new WorkflowError(400, "Chọn tài khoản có kho tin của nhóm để tìm trong lịch sử.");
    }
    const result = await retrieveWorkflowSources(this.data, scope, query, config, signal);
    await this.data.workflowScope(scope);
    return { scope, evidence: workflowEvidence(result, config, this.sanitizer) };
  }
  /** Independent question. No retrieval, tool, run, publication or test receipt. */
  async route(value: unknown, signal: AbortSignal) {
    const parsed = routeSchema.safeParse(value);
    if (!parsed.success) throw new WorkflowError(400, "Nhập mục tiêu và một câu hỏi tối đa 500 ký tự.");
    const { group, goal, query } = parsed.data;
    await this.data.workflowScope(group);
    const model = this.model;
    if (!model) throw new WorkflowError(503, "Chưa cấu hình AI cho trang quản trị.");
    const request = this.sanitizer.sanitize(query), workflowGoal = this.sanitizer.sanitize(goal);
    const tools = selectToolGroups({ userPrompt: request, callerIsAdmin: false, hasAttachedImage: false, isScheduledJob: false });
    const imageContext = hasVisualAnaphoraCue(request) || isRedrawRequest(request);
    if (imageContext || tools.includes("image_gen")) return { route: "media" };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    if (deadline.aborted) throw new WorkflowError(504, "Đã dừng kiểm tra cách chọn quy trình.");
    const assessment = await assessTurn({
      ai: { generate: (prompt, { context }) => model.generate(prompt, { tier: "balanced", context }) },
      signal: deadline, request, workflowGoal, speaker: "Quản trị viên", recentTurns: [], assets: [], preconditions: [],
    });
    if (deadline.aborted) throw new WorkflowError(504, "Đã dừng kiểm tra cách chọn quy trình.");
    return { route: workflowRoute(assessment, imageContext, tools), count: assessment.recap?.count };
  }
  async worker(kind: WorkflowKind) {
    const heartbeat = await this.store.read<{ at?: string; stopped?: boolean; workflows?: { capability?: string; model?: boolean } }>(".bot/maintenance/action-worker.json");
    const age = Date.now() - Date.parse(heartbeat?.at ?? "");
    const ready = Number.isFinite(age) && age >= -5000 && age <= 30000 && !heartbeat?.stopped
      && heartbeat?.workflows?.capability === WORKFLOW_CAPABILITY && (kind !== "answer" || heartbeat.workflows.model === true);
    return { ready, detail: ready ? "Dịch vụ sẵn sàng" : "Dịch vụ xử lý chưa sẵn sàng hoặc cần cập nhật. Bạn vẫn có thể sửa và mô phỏng." };
  }
  private async requireWorker(kind: WorkflowKind) { const worker = await this.worker(kind); if (!worker.ready) throw new WorkflowError(503, worker.detail); }
  private publicRun(run: WorkflowRun) {
    const { definition: _definition, query: _query, previous: _previous, owner: _owner, executing: _executing, ...publicRun } = run;
    return publicRun;
  }
  async read(group: string, rawKind: string) {
    const kindResult = workflowKind.safeParse(rawKind); if (!kindResult.success) throw new WorkflowError(400, "Chọn loại quy trình hợp lệ.");
    const kind = kindResult.data, scope = await this.data.workflowScope(group);
    const [data, answer, history, archive, worker] = await Promise.all([
      this.store.document(scope, "data"), this.store.document(scope, "answer"), this.store.runs(scope),
      this.data.workflowArchive(scope), this.worker(kind),
    ]);
    const overview = async (type: WorkflowKind, doc: typeof data) => {
      const active = doc.activeVersion === null ? null : await this.store.version(scope, type, doc.activeVersion);
      const last = history.find(item => item.kind === type && item.mode === (type === "data" ? "data" : "live"));
      // Reproduce a single lookup without assuming a path through a custom graph.
      const lookups = active?.definition.nodes.filter(node => node.type === "retrieve") ?? [];
      const lookup = active?.definition.scope === scope && lookups.length === 1
        ? retrievalConfig.parse(lookups[0]!.config) : null;
      const summary = {
        version: doc.activeVersion, name: active?.definition.name, source: active?.definition.scope,
        lookup, lookupCount: lookups.length,
        draft: doc.revision ? doc.draft.name : null, draftSource: doc.draft.scope, revision: doc.revision,
        last: last ? { at: last.at, status: last.status, version: last.version } : null,
      };
      return { active, summary };
    };
    const [jobs, replies] = await Promise.all([overview("data", data), overview("answer", answer)]);
    const document = kind === "data" ? data : answer, active = kind === "data" ? jobs.active : replies.active;
    const runs = history.filter(item => item.kind === kind);
    const current = document.draft.scope === scope;
    const runErrors = kind === "data" && active ? validateWorkflow(active.definition) : [];
    const canRun = kind === "data" && worker.ready && active !== null && !runErrors.length
      && !runs.some(item => item.mode === "data" && ["queued", "running", "uncertain"].includes(item.status));
    const catalog = workflowCatalog.filter(item => item.kinds.includes(kind)).map(item => {
      if (archive) return item;
      if (item.type === "retrieve") return { ...item, defaults: { ...item.defaults, sources: ["bot"] } };
      return { ...item, unavailable: item.type === "pull_all" || item.type === "extract_domains" };
    });
    const lookupDefaults = workflowCatalog.find(item => item.type === "retrieve")!.defaults;
    return { scope, kind, capability: WORKFLOW_CAPABILITY, canRun, runErrors, catalog, lookupDefaults,
      overview: { data: jobs.summary, answer: replies.summary, archive }, templates: workflowTemplates(scope),
      templateLabels: Object.fromEntries(workflowCatalog.map(item => [item.type, item.label])),
      template: defaultWorkflow(scope, kind), document: current ? document : { ...document, test: null },
      active, errors: validateWorkflow(document.draft), worker,
      runs: runs.slice(0, 40).map(run => this.publicRun(run)), runCount: runs.length };
  }
  async mutate(value: unknown) {
    const parsed = requestSchema.safeParse(value); if (!parsed.success) throw new WorkflowError(400, "Yêu cầu quy trình không hợp lệ.");
    const input = parsed.data, scope = await this.data.workflowScope(input.group), kind = input.kind;
    const revision = input.revision ?? -1;
    if (input.op === "example") {
      const draft = parseWorkflow(input.definition);
      if (draft.kind !== "answer" || kind !== draft.kind || draft.scope !== scope || input.hits === undefined) {
        throw new WorkflowError(400, "Chọn đúng nhóm, bản trả lời và số kết quả ví dụ.");
      }
      const hits = input.hits;
      const result = await runWorkflow(draft, { mode: "simulate", query: "Minh họa" }, {
        retrieve: async (_scope, _query, config) => {
          if (hits === "error") throw new WorkflowError(409, "Ví dụ lỗi đọc nguồn. Quy trình dừng trước khi soạn hoặc gửi.");
          return { count: Math.min(hits, config.limit), context: hits ? "Trích đoạn minh họa" : "" };
        },
      });
      return { result, state: undefined };
    }
    let result: unknown;
    if (input.op === "save") result = await this.store.save(scope, kind, revision, input.definition);
    else if (input.op === "test" || input.op === "preview") {
      const doc = await this.store.document(scope, kind);
      if (doc.revision !== revision) throw new WorkflowError(409, "Bản nháp đã thay đổi. Lưu hoặc tải lại trước khi thử.");
      if (doc.draft.scope !== scope) throw new WorkflowError(409, "Bản nháp dùng nguồn khác. Hãy chuyển đúng tài khoản hoặc tạo bản nháp từ mẫu.");
      if (kind === "answer" && !input.query?.trim()) throw new WorkflowError(400, "Nhập câu hỏi để chạy thử.");
      if (input.op === "preview") {
        if (kind !== "answer") throw new WorkflowError(400, "Chọn quy trình trả lời để thử với AI.");
        await this.requireWorker(kind);
        result = this.publicRun(await this.store.createRun(doc.draft, "model", null, input.query));
      } else {
        const searches: ReturnType<typeof workflowEvidence>[] = [];
        const tested = await runWorkflow(doc.draft, { mode: "simulate", query: input.query ?? "" }, {
          retrieve: async (source, query, config) => {
            const lookup = await retrieveWorkflowSources(this.data, source, query, config);
            searches.push(workflowEvidence(lookup, config, this.sanitizer));
            return { count: lookup.hits.length, context: lookup.contextPreview ?? "" };
          },
        });
        const run = await this.store.createRun(doc.draft, "simulate", null);
        run.status = tested.status; run.trace = tested.trace; run.detail = "Mô phỏng: không gọi model hoặc ghi dữ liệu nghiệp vụ.";
        delete run.current; await this.store.saveRun(run);
        await this.store.recordTest(scope, kind, revision, tested);
        result = searches.length && tested.status === "completed" ? { ...tested, searches } : tested;
      }
    } else if (input.op === "publish") {
      await this.requireWorker(kind);
      if ((await this.store.document(scope, kind)).draft.scope !== scope) throw new WorkflowError(409, "Chọn đúng tài khoản của bản nháp trước khi áp dụng.");
      result = await this.store.publish(scope, kind, revision);
    } else if (input.op === "rollback") {
      if (input.version === undefined) throw new WorkflowError(400, "Cần chọn phiên bản.");
      if (input.version !== null) {
        await this.requireWorker(kind);
        if ((await this.store.version(scope, kind, input.version)).definition.scope !== scope) throw new WorkflowError(409, "Chuyển sang đúng tài khoản của phiên bản này.");
      }
      result = await this.store.rollback(scope, kind, revision, input.version);
    }
    else if (input.op === "run") {
      if (kind !== "data") throw new WorkflowError(400, "Luồng trả lời chạy khi bot nhận câu hỏi; dùng thử model để xem trước.");
      await this.requireWorker(kind);
      const active = await this.store.active(scope, kind);
      if (!active) throw new WorkflowError(409, "Chưa có phiên bản được áp dụng.");
      if (input.version !== undefined && input.version !== active.version) throw new WorkflowError(409, "Bản được chọn đã thay đổi. Tải lại trước khi chạy.");
      if ((await this.store.runs(scope, kind)).some(run => run.mode === "data" && ["queued", "running"].includes(run.status))) throw new WorkflowError(409, "Nhóm đã có quy trình đang chờ hoặc đang chạy.");
      result = this.publicRun(await this.store.createRun(active.definition, "data", active.version));
    } else {
      const run = await this.store.getRun(input.runId ?? "");
      if (run.kind !== kind || run.scope !== scope) throw new WorkflowError(403, "Lượt chạy thuộc phạm vi khác.");
      if (!["data", "model"].includes(run.mode)) throw new WorkflowError(400, "Chỉ có thể dừng tác vụ dữ liệu hoặc lượt thử trả lời.");
      if (!["queued", "running"].includes(run.status)) throw new WorkflowError(409, "Lượt đã kết thúc, không cần hủy.");
      await this.store.cancel(run); result = { id: run.id, detail: "Đã yêu cầu dừng sau pass hiện tại; thao tác đã hoàn tất được giữ nguyên." };
    }
    return { result, state: await this.read(input.group, kind) };
  }
}
