import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { AdminActionType } from "./console-data.js";
import { orderActionQueue } from "./action-queue.js";
import { WorkflowWorker, type WorkflowWorkerAdapters } from "../workflows/worker.js";
import { WorkflowStore } from "../workflows/store.js";
import { WORKFLOW_CAPABILITY } from "../workflows/definition.js";

export interface ActionRequestRecord {
  id: string; group: string; chatId: number; account: string;
  action: AdminActionType; label: string; startedAt: string;
  userId?: number;
}
export interface ActionProgress {
  sweepStarted: boolean; mediaPending: boolean; messagesProcessed: number; mediaSaved: number;
}
export interface ActionOutcome {
  status: "running" | "completed" | "failed";
  detail: string;
  retryAt?: number;
  progress?: ActionProgress;
  trace?: Array<{ id: string; status: "done" | "skipped" | "error"; count: number; detail: string }>;
}
export interface ActionResultRecord extends ActionOutcome {
  version: 2; id: string; updatedAt: string; finishedAt?: string;
}
export interface ActionWorkerHandlers {
  sandbox: SandboxFs;
  onAction: (req: ActionRequestRecord, previous?: ActionResultRecord) => Promise<ActionOutcome>;
  workflows?: WorkflowWorkerAdapters;
}

/** Complete JSONL records only: a concurrent append may leave an incomplete last line. */
export async function readActionLog<T>(sandbox: SandboxFs, name: "requests" | "results"): Promise<T[]> {
  try {
    const file = await sandbox.resolveSafePath(`.bot/maintenance/action-${name}.jsonl`);
    if ((await fs.stat(file)).size > 16 * 1048576) throw new Error("ACTION_LOG_LIMIT");
    const text = await fs.readFile(file, "utf8");
    return text.split("\n").slice(0, -1).flatMap(line => {
      try { return line.trim() ? [JSON.parse(line) as T] : []; } catch { return []; }
    });
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}

export function startAdminActionWorker(handlers: ActionWorkerHandlers, intervalMs = 3000) {
  let active: Promise<void> | undefined;
  let stopped = false;
  let lastError: string | null = null;
  let activeJob: string | null = null;
  const instance = randomUUID();
  const workflows = handlers.workflows ? new WorkflowWorker(new WorkflowStore(handlers.sandbox), instance, handlers.workflows, handlers.onAction) : null;
  const heartbeat = async () => {
    await handlers.sandbox.makeDir(".bot/maintenance");
    const file = await handlers.sandbox.resolveSafePath(".bot/maintenance/action-worker.json");
    const temporary = await handlers.sandbox.resolveSafePath(`.bot/maintenance/action-worker-${randomUUID()}.tmp`);
    await fs.writeFile(temporary, JSON.stringify({ version: 2, instance, at: new Date().toISOString(), stopped, activeJob, lastError,
      scheduling: "alternating-passes-v1",
      ...(workflows ? { workflows: { capability: WORKFLOW_CAPABILITY, model: Boolean(handlers.workflows?.generate) } } : {}),
      supportedActions: ["pull_all", "index_rag", "analyze_members", "extract_domains", "analyze_archive_member"] }));
    await fs.rename(temporary, file);
  };
  const append = async (result: ActionResultRecord) => {
    await fs.appendFile(await handlers.sandbox.resolveSafePath(".bot/maintenance/action-results.jsonl"), JSON.stringify(result) + "\n");
  };
  const tick = async () => {
    const results = new Map((await readActionLog<ActionResultRecord>(handlers.sandbox, "results")).map(r => [r.id, r]));
    const requests = orderActionQueue(await readActionLog<ActionRequestRecord>(handlers.sandbox, "requests"), results, { now: Date.now() });
    for (const req of requests) {
      if (stopped) break;
      const previous = results.get(req.id);
      if (!req.id || previous?.status === "completed" || previous?.status === "failed" || (previous?.retryAt ?? 0) > Date.now()) continue;
      activeJob = req.id;
      await heartbeat();
      const running: ActionResultRecord = { ...previous, version: 2, id: req.id, status: "running",
        updatedAt: new Date().toISOString(), detail: "Worker đã nhận tác vụ và đang xử lý." };
      await append(running);
      let outcome: ActionOutcome;
      try {
        const match = /^(bot|[1-9]\d{0,19}):(-[1-9]\d{0,15})$/.exec(req.group ?? "");
        if (!match || match[1] !== req.account || Number(match[2]) !== req.chatId || !Number.isSafeInteger(req.chatId)) throw new Error("Phạm vi tác vụ không hợp lệ.");
        outcome = await handlers.onAction(req, previous);
      } catch (error) {
        // Executor errors are controlled messages; never serialize provider/network error objects.
        const code = (error as { code?: unknown } | null)?.code;
        const safeCode = typeof code === "string" && /^(ENOENT|EACCES|EPERM|ENOSPC|ETIMEDOUT|ECONNRESET|EPIPE|EBUSY)$/.test(code) ? code
          : error instanceof Error && /timeout|timed out/i.test(error.message) ? "TIMEOUT" : "ACTION_EXECUTION_ERROR";
        outcome = stopped && error instanceof Error && (error.message === "ARCHIVE_INTERRUPTED" || error.name === "AbortError")
          ? { status: "running", ...(previous?.progress ? { progress: previous.progress } : {}),
            detail: "Worker tạm dừng khi khởi động lại; tác vụ sẽ tiếp tục từ checkpoint đã lưu." }
          : { status: "failed", detail: error instanceof Error && /^(ARCHIVE_[A-Z_]+|Nhóm |MTProto |Kho |Tác vụ |Phạm vi |Model )/.test(error.message)
          ? error.message : `Tác vụ thất bại (${safeCode}); kiểm tra trạng thái worker và thử lại.` };
      }
      const updatedAt = new Date().toISOString();
      const result: ActionResultRecord = { ...outcome, version: 2, id: req.id, updatedAt,
        ...(outcome.status === "running" ? {} : { finishedAt: updatedAt }) };
      await append(result);
      results.set(req.id, result);
      activeJob = null;
      // Re-read each pass and alternate collection/analysis so neither a bulk
      // pull nor a bulk analysis can starve the other lane.
      break;
    }
  };
  const runOnce = (): Promise<void> => {
    if (active) return active;
    if (stopped) return Promise.resolve();
    active = heartbeat().then(tick).then(() => stopped ? undefined : workflows?.tick()).then(() => { lastError = null; }).catch(() => { lastError = "ACTION_WORKER_IO_ERROR"; })
      .finally(async () => { activeJob = null; await heartbeat().catch(() => undefined); active = undefined; });
    return active;
  };
  const timer = setInterval(() => { void heartbeat().catch(() => undefined); void runOnce(); }, intervalMs);
  void runOnce();
  return { runOnce, stop: async () => { stopped = true; clearInterval(timer); await active; await heartbeat().catch(() => undefined); } };
}
