import { z } from "zod";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { readActionLog } from "./action-worker.js";
import { orderActionQueue } from "./action-queue.js";
import type { AdminActionType } from "./console-data.js";

const timestamp = z.string().max(64).refine(value => Number.isFinite(Date.parse(value)));
const requestSchema = z.object({
  id: z.string().regex(/^[\w-]{1,128}$/), group: z.string().max(64), account: z.string().max(20),
  chatId: z.number().int().safe().negative(), userId: z.number().int().safe().positive().optional(),
  action: z.enum(["pull_all", "index_rag", "analyze_members", "extract_domains", "analyze_archive_member"]),
  startedAt: timestamp,
});
const resultSchema = z.object({
  id: z.string().max(128), version: z.number().optional(),
  status: z.enum(["running", "completed", "failed"]), updatedAt: timestamp,
  finishedAt: timestamp.optional(), retryAt: z.number().finite().nonnegative().optional(),
  detail: z.string().max(4000),
  progress: z.object({ messagesProcessed: z.number().finite().nonnegative(), mediaSaved: z.number().finite().nonnegative(),
    sweepStarted: z.boolean(), mediaPending: z.boolean() }).optional(),
  trace: z.array(z.object({ id: z.string().max(80), status: z.enum(["done", "skipped", "error"]),
    count: z.number().finite().nonnegative(), detail: z.string().max(2000) })).max(64).optional(),
});
const workerSchema = z.object({ version: z.number(), at: timestamp, stopped: z.boolean().optional(),
  scheduling: z.string().max(80).optional(),
  activeJob: z.string().max(128).nullable().optional(), lastError: z.string().max(100).nullable().optional() });
export const TASK_PHASES = ["active", "queued", "waiting", "retrying", "worker_unavailable", "completed", "failed"] as const;
type TaskPhase = typeof TASK_PHASES[number];
export interface TaskMonitorQuery { group?: string; action?: string; phase?: string; q?: string; offset?: number }
export interface TaskMonitorContext {
  groups: Array<{ key: string; chatId: number; title: string }>;
  allowed: (chatId: number) => boolean;
  labels: Record<AdminActionType, string>;
}
type Input = { requests: unknown[]; results: unknown[]; worker: unknown; now: number };

/** Worker liveness, execution ownership and recorded progress are separate signals. */
export function buildTaskMonitor(input: Input, context: TaskMonitorContext, query: TaskMonitorQuery = {}) {
  const { now } = input;
  const age = (at: string | undefined) => at ? Math.max(0, now - Date.parse(at)) : null;
  const parsedWorker = workerSchema.safeParse(input.worker);
  const worker = parsedWorker.success ? parsedWorker.data : null;
  const heartbeatAgeMs = worker ? age(worker.at) : null;
  const fresh = Boolean(worker && worker.version === 2 && !worker.stopped && heartbeatAgeMs! <= 30000
    && Date.parse(worker.at) <= now + 5000);
  const workerState = !worker ? "unknown" : worker.stopped ? "stopped" : !fresh ? "unavailable" : worker.lastError ? "error" : "alive";
  const ready = fresh && !worker?.lastError;
  const requests = new Map<string, z.infer<typeof requestSchema>>();
  let invalidRecords = 0;
  for (const raw of input.requests) {
    const parsed = requestSchema.safeParse(raw);
    if (!parsed.success) { invalidRecords++; continue; }
    const req = parsed.data;
    if (!/^(bot|[1-9]\d{0,19})$/.test(req.account) || req.group !== `${req.account}:${req.chatId}`) { invalidRecords++; continue; }
    if (context.allowed(req.chatId) && !requests.has(req.id)) requests.set(req.id, req);
  }
  const results = new Map<string, z.infer<typeof resultSchema>>();
  const evidence = new Map<string, { firstStartedAt: string | null; lastProgressAt: string | null; receipts: number; signature: string }>();
  for (const raw of input.results) {
    // Early receipts only had finishedAt. Keep them terminal/unverified instead
    // of discarding them and displaying a phantom queued request.
    const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
    const normalized = value && value.version !== 2 && !value.updatedAt
      && ["completed", "failed"].includes(String(value.status)) ? { ...value, updatedAt: value.finishedAt } : raw;
    const parsed = resultSchema.safeParse(normalized);
    if (!parsed.success) { invalidRecords++; continue; }
    const result = parsed.data;
    if (!requests.has(result.id)) continue;
    const previous = results.get(result.id);
    const prior = evidence.get(result.id);
    const signature = JSON.stringify(result.trace ?? []);
    const advanced = result.version === 2 && (
      (result.progress?.messagesProcessed ?? 0) > (previous?.progress?.messagesProcessed ?? 0)
      || (result.progress?.mediaSaved ?? 0) > (previous?.progress?.mediaSaved ?? 0)
      || Boolean(result.trace?.length && signature !== prior?.signature));
    evidence.set(result.id, { firstStartedAt: prior?.firstStartedAt ?? (result.status === "running" ? result.updatedAt : null),
      lastProgressAt: advanced ? result.updatedAt : prior?.lastProgressAt ?? null,
      receipts: (prior?.receipts ?? 0) + 1, signature });
    results.set(result.id, result);
  }
  const titles = new Map(context.groups.map(g => [g.key, g.title]));
  const seen = new Set<string>();
  const jobs = [...requests.values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).map(req => {
    const result = results.get(req.id), trace = evidence.get(req.id);
    const legacy = Boolean(result && result.version !== 2);
    const status = legacy ? "failed" : result?.status ?? "queued";
    const terminal = status === "completed" || status === "failed";
    const key = `${req.group}:${req.action}:${req.userId ?? ""}`;
    const historical = terminal && seen.has(key); seen.add(key);
    const phase: TaskPhase = terminal ? status : !ready ? "worker_unavailable" : worker?.activeJob === req.id ? "active"
      : (result?.retryAt ?? 0) > now ? "retrying" : status === "queued" ? "queued" : "waiting";
    const receiptAgeMs = age(result?.updatedAt);
    const attention = !terminal && (phase === "worker_unavailable" || (phase === "active" && (receiptAgeMs ?? age(req.startedAt)!) > 120000));
    const title = titles.get(req.group) ?? (req.account === "bot" ? context.groups.find(g => g.chatId === req.chatId)?.title : undefined) ?? `Nhóm ${req.chatId}`;
    return { ...req, title, label: context.labels[req.action], status, phase, historical, attention,
      detail: legacy ? "Biên nhận worker cũ chưa chứng minh đã xử lý; cần kiểm tra trước khi chạy lại."
        : result?.detail ?? "Đang chờ worker nhận tác vụ; chưa bắt đầu xử lý.",
      updatedAt: result?.updatedAt ?? null, finishedAt: terminal ? result?.finishedAt ?? result?.updatedAt ?? null : null,
      firstStartedAt: trace?.firstStartedAt ?? null, lastProgressAt: legacy ? null : trace?.lastProgressAt ?? null,
      receiptAgeMs, queueAgeMs: age(req.startedAt), receipts: trace?.receipts ?? 0,
      elapsedMs: trace?.firstStartedAt ? Math.max(0, (terminal ? Date.parse(result!.finishedAt ?? result!.updatedAt) : now) - Date.parse(trace.firstStartedAt)) : null,
      progress: legacy ? null : result?.progress ?? null, trace: legacy ? [] : result?.trace ?? [],
      retryAt: !terminal ? result?.retryAt ?? null : null, queuePosition: null as number | null };
  });
  const alternating = worker?.scheduling === "alternating-passes-v1";
  const runnable = alternating ? orderActionQueue(jobs, results, { now, activeId: worker?.activeJob ?? null })
    : jobs.filter(j => ["queued", "waiting"].includes(j.phase)).sort((a, b) =>
      Number(a.action === "pull_all") - Number(b.action === "pull_all")
      || Date.parse(a.updatedAt ?? a.startedAt) - Date.parse(b.updatedAt ?? b.startedAt));
  const positions = new Map(runnable.map((job, index) => [job.id, index + 1]));
  jobs.forEach(job => { if (["queued", "waiting"].includes(job.phase)) job.queuePosition = positions.get(job.id) ?? null; });
  const counts = Object.fromEntries(TASK_PHASES.map(phase => [phase, jobs.filter(job => job.phase === phase).length])) as Record<TaskPhase, number>;
  const needle = (query.q ?? "").toLocaleLowerCase("vi");
  const filtered = jobs.filter(j => (!query.group || j.group === query.group) && (!query.action || j.action === query.action)
    && (!query.phase || (query.phase === "open" ? !["completed", "failed"].includes(j.phase) : query.phase === "pending" ? ["queued", "waiting", "retrying"].includes(j.phase) : query.phase === "attention" ? j.attention : j.phase === query.phase))
    && (!needle || `${j.id} ${j.title} ${j.label} ${j.userId ?? ""}`.toLocaleLowerCase("vi").includes(needle)));
  const priority = (j: typeof jobs[number]) => j.phase === "active" ? 0 : ["completed", "failed"].includes(j.phase) ? 2 : 1;
  filtered.sort((a, b) => priority(a) - priority(b) || Date.parse(b.startedAt) - Date.parse(a.startedAt) || a.id.localeCompare(b.id));
  const offset = query.offset ?? 0;
  return { observedAt: new Date(now).toISOString(), total: jobs.length, counts,
    attention: jobs.filter(j => j.attention).length, historical: jobs.filter(j => j.historical).length,
    worker: { state: workerState, heartbeatAt: worker?.at ?? null, heartbeatAgeMs,
      scheduling: alternating ? "alternating-passes-v1" : "analysis-first",
      error: worker?.lastError ? "Worker báo lỗi xử lý nhật ký." : null },
    active: jobs.find(j => j.phase === "active") ?? null,
    groups: [...new Map(jobs.map(j => [j.group, { key: j.group, title: j.title }])).values()].sort((a, b) => a.title.localeCompare(b.title, "vi")),
    actions: Object.entries(context.labels).map(([key, title]) => ({ key, title })),
    items: filtered.slice(offset, offset + 50), matched: filtered.length, offset,
    nextOffset: offset + 50 < filtered.length ? offset + 50 : null, invalidRecords,
    note: "Đếm yêu cầu quản trị có bản ghi hợp lệ trong phạm vi được phép, mỗi ID một lần. Tổng gồm lịch sử, không bị giới hạn bởi trang đang xem. Heartbeat chỉ chứng minh worker còn phản hồi; biên nhận/counter mới chứng minh các bước đã ghi nhận. Tác vụ nền không có nhật ký quản trị không nằm trong tổng này." };
}

export async function readTaskMonitor(sandbox: SandboxFs, worker: unknown, context: TaskMonitorContext, query: TaskMonitorQuery) {
  const [requests, results] = await Promise.all([readActionLog<unknown>(sandbox, "requests"), readActionLog<unknown>(sandbox, "results")]);
  return buildTaskMonitor({ requests, results, worker, now: Date.now() }, context, query);
}
