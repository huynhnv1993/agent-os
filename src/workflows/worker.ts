import type { ActionOutcome, ActionRequestRecord, ActionResultRecord } from "../admin/action-worker.js";
import { parseScope, actionTypes, workflowCatalog } from "./definition.js";
import { runWorkflow, type WorkflowAdapters } from "./runner.js";
import { WorkflowStore, type WorkflowRun } from "./store.js";

export interface WorkflowWorkerAdapters extends WorkflowAdapters { authorize: (scope: string) => Promise<unknown> }
export class WorkflowWorker {
  constructor(private readonly store: WorkflowStore, private readonly instance: string,
    private readonly adapters: WorkflowWorkerAdapters,
    private readonly action: (req: ActionRequestRecord, previous?: ActionResultRecord) => Promise<ActionOutcome>) {}
  private finish(run: WorkflowRun) {
    delete run.query; delete run.previous; delete run.current; delete run.executing; delete run.owner; delete run.retryAt;
    for (const node of run.definition.nodes) if (!run.trace.some(step => step.id === node.id)) run.trace.push({ id: node.id, type: node.type,
      status: "skipped", count: 0, durationMs: 0, detail: "Không chạy trên đường xử lý đã hoàn tất hoặc dừng." });
  }
  async tick() {
    const candidates = (await this.store.runs()).filter(run => ["queued", "running"].includes(run.status) && ["data", "model"].includes(run.mode));
    let run: WorkflowRun | undefined;
    for (const candidate of candidates.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))) {
      if (await this.store.isCancelled(candidate.id) || !candidate.retryAt || candidate.retryAt <= Date.now()) { run = candidate; break; }
    }
    if (!run) return;
    if (run.executing) {
      run.status = "uncertain"; run.detail = "Lượt trước bị gián đoạn khi thực thi. Cần đối soát trước khi chạy lại; không tự gọi lặp.";
      const node = run.definition.nodes.find(item => item.id === run.current);
      if (node) run.trace = [...run.trace.filter(step => step.id !== node.id), { id: node.id, type: node.type, status: "blocked", count: 0, durationMs: 0, detail: run.detail }];
      this.finish(run); await this.store.saveRun(run); return;
    }
    if (await this.store.isCancelled(run.id)) { run.status = "cancelled"; run.detail = "Đã dừng trước bước tiếp theo; kết quả đã ghi được giữ nguyên."; this.finish(run); await this.store.saveRun(run); return; }
    try { await this.adapters.authorize(run.scope); }
    catch { run.status = "failed"; run.detail = "Nhóm không còn trong phạm vi được phép hoặc nguồn không còn khả dụng."; this.finish(run); await this.store.saveRun(run); return; }
    run.status = "running"; run.owner = this.instance; run.executing = true;
    await this.store.saveRun(run); // Persist intent BEFORE calling an adapter with effects.
    try {
      if (run.mode === "model") {
        const result = await runWorkflow(run.definition, { mode: "answer", query: run.query ?? "" }, this.adapters);
        run.status = result.status; run.trace = result.trace; run.answer = result.answer;
        run.detail = "Lượt thử model đã kết thúc; không gửi Telegram hoặc ghi tri thức.";
      } else {
        const node = run.definition.nodes.find(item => item.id === run.current);
        if (!node) throw new Error("Invalid current node");
        const started = performance.now();
        let outcome: ActionOutcome = { status: "completed", detail: node.type === "end" ? "Đã kết thúc quy trình." : "Đã bắt đầu." };
        if (actionTypes.includes(node.type as typeof actionTypes[number])) {
          const scope = parseScope(run.scope);
          outcome = await this.action({ id: `${run.id}-${node.id}`, group: run.scope, ...scope, action: node.type as typeof actionTypes[number],
            label: workflowCatalog.find(item => item.type === node.type)!.label, startedAt: run.at }, run.previous);
        } else if (!["start", "end"].includes(node.type)) throw new Error("Unsupported data step");
        const step = { id: node.id, type: node.type,
          status: outcome.status === "completed" ? "done" as const : outcome.status === "failed" ? "error" as const : "waiting" as const,
          count: outcome.progress?.messagesProcessed ?? 0, durationMs: Math.round(performance.now() - started), detail: outcome.detail.slice(0, 1000) };
        run.trace = [...run.trace.filter(item => item.id !== node.id), step];
        run.detail = step.detail;
        if (outcome.status === "running") {
          run.retryAt = Math.max(Date.now() + 1000, outcome.retryAt ?? Date.now() + 3000);
          run.previous = { ...outcome, id: `${run.id}-${node.id}`, version: 2, updatedAt: new Date().toISOString() };
        } else {
          delete run.previous; delete run.retryAt;
          if (outcome.status === "failed") run.status = "failed";
          else if (node.next) run.current = node.next;
          else run.status = "completed";
        }
      }
    } catch {
      run.status = "failed"; run.detail = "Bước xử lý thất bại; đã dừng và chưa gọi bước tiếp theo.";
      const node = run.definition.nodes.find(item => item.id === run.current);
      if (node) run.trace = [...run.trace.filter(step => step.id !== node.id), { id: node.id, type: node.type, status: "error", count: 0, durationMs: 0, detail: run.detail }];
    }
    if (await this.store.isCancelled(run.id)) { run.status = "cancelled"; run.detail = "Đã dừng sau pass hiện tại; các tác động đã hoàn tất được giữ nguyên."; delete run.answer; }
    run.executing = false;
    if (!["queued", "running"].includes(run.status)) this.finish(run);
    await this.store.saveRun(run);
  }
}
