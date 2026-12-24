import crypto from "node:crypto";
import type { SandboxFs } from "../security/sandbox-fs.js";

export type JobRepeatKind = "daily" | "weekdays" | "weekly" | "once";
export type JobRunMode = "ai" | "text" | "digest";

export interface ScheduledJob {
  id: string;
  chatId: number;
  /** "HH:MM" in 24h local time (Asia/Ho_Chi_Minh) */
  time: string;
  repeat: JobRepeatKind;
  /** Required when repeat === "weekly" (0 = Sun, 1 = Mon ... 6 = Sat) */
  dayOfWeek?: number | undefined;
  /** Optional "YYYY-MM-DD" in local timezone when repeat === "once" */
  runDate?: string | undefined;
  mode: JobRunMode;
  prompt: string;
  enabled: boolean;
  createdBy: string;
  createdAt: string;
  lastRunKey?: string | undefined;
  lastRunAt?: string | undefined;
  lastStatus?: "ok" | "error" | undefined;
  lastError?: string | undefined;
}

interface GroupJobsFile {
  chatId: number;
  jobs: ScheduledJob[];
  updatedAt: string;
}

export interface LocalTimeParts {
  dateKey: string; // YYYY-MM-DD
  timeKey: string; // HH:MM
  runKey: string; // YYYY-MM-DDTHH:MM
  dayOfWeek: number; // 0=Sun..6=Sat
}

export interface CreateJobInput {
  chatId: number;
  time: string;
  repeat: JobRepeatKind;
  dayOfWeek?: number | undefined;
  runDate?: string | undefined;
  mode?: JobRunMode | undefined;
  prompt: string;
  createdBy: string;
}

const MAX_JOBS_PER_GROUP = 10;
const TIME_REGEX = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_TIMEZONE = "Asia/Ho_Chi_Minh";

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function normalizeScheduleTime(raw: string): string {
  const cleaned = raw.trim().replace(/[hHgG]/g, ":");
  const match = cleaned.match(TIME_REGEX);
  if (!match) {
    throw new Error(`Giờ lịch không hợp lệ ("${raw}"). Hãy dùng định dạng HH:MM (vd: 08:15, 17:30).`);
  }
  const hh = match[1]!.padStart(2, "0");
  const mm = match[2]!.padStart(2, "0");
  return `${hh}:${mm}`;
}

export function getLocalTimeParts(now: Date = new Date(), timeZone: string = DEFAULT_TIMEZONE): LocalTimeParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(now);
  const map = new Map<string, string>();
  for (const p of parts) {
    map.set(p.type, p.value);
  }

  const year = map.get("year") ?? "1970";
  const month = map.get("month") ?? "01";
  const day = map.get("day") ?? "01";
  const rawHour = map.get("hour") ?? "00";
  const hour = rawHour === "24" ? "00" : rawHour.padStart(2, "0");
  const minute = (map.get("minute") ?? "00").padStart(2, "0");
  const weekdayStr = map.get("weekday") ?? "Mon";
  const dayOfWeek = WEEKDAY_MAP[weekdayStr] ?? 1;

  const dateKey = `${year}-${month}-${day}`;
  const timeKey = `${hour}:${minute}`;
  return {
    dateKey,
    timeKey,
    runKey: `${dateKey}T${timeKey}`,
    dayOfWeek,
  };
}

export function isJobDue(job: ScheduledJob, local: LocalTimeParts): boolean {
  if (!job.enabled) return false;
  if (job.time !== local.timeKey) return false;
  if (job.lastRunKey === local.runKey) return false;

  switch (job.repeat) {
    case "daily":
      return true;
    case "weekdays":
      return local.dayOfWeek >= 1 && local.dayOfWeek <= 5;
    case "weekly":
      return job.dayOfWeek !== undefined && job.dayOfWeek === local.dayOfWeek;
    case "once":
      return !job.runDate || job.runDate === local.dateKey;
    default:
      return false;
  }
}

export function describeJobSchedule(job: ScheduledJob): string {
  const dayNames = ["CN", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"];
  if (job.repeat === "daily") return `Hằng ngày lúc ${job.time}`;
  if (job.repeat === "weekdays") return `Thứ 2–Thứ 6 lúc ${job.time}`;
  if (job.repeat === "weekly") {
    const label = dayNames[job.dayOfWeek ?? 1] ?? "Thứ 2";
    return `Mỗi ${label} lúc ${job.time}`;
  }
  return `1 lần vào ${job.runDate ?? "hôm nay"} lúc ${job.time}`;
}

function jobsFilePath(chatId: number): string {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  const safeId = String(chatId).replace("-", "m");
  return `.bot/groups/${safeId}/JOBS.json`;
}

function parseChatIdFromFolderName(folderName: string): number | null {
  if (/^m\d+$/.test(folderName)) {
    return -Number(folderName.slice(1));
  }
  if (/^\d+$/.test(folderName)) {
    return Number(folderName);
  }
  return null;
}

export type JobExecutorFn = (job: ScheduledJob) => Promise<void>;

export interface JobSchedulerOptions {
  isChatEnabled?: (chatId: number) => boolean;
  timeZone?: string | undefined;
  tickIntervalMs?: number | undefined;
}

export class JobScheduler {
  private readonly sandbox: SandboxFs;
  private readonly isChatEnabled: (chatId: number) => boolean;
  private readonly timeZone: string;
  private readonly tickIntervalMs: number;
  private readonly jobsByChat = new Map<number, ScheduledJob[]>();
  private readonly runningKeys = new Set<string>();
  private writeChain: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private executor: JobExecutorFn | null = null;
  private loadedAll = false;

  constructor(sandbox: SandboxFs, options?: JobSchedulerOptions) {
    this.sandbox = sandbox;
    this.isChatEnabled = options?.isChatEnabled ?? (() => true);
    this.timeZone = options?.timeZone ?? DEFAULT_TIMEZONE;
    this.tickIntervalMs = options?.tickIntervalMs ?? 20_000;
  }

  public setExecutor(fn: JobExecutorFn): void {
    this.executor = fn;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async loadChatJobs(chatId: number): Promise<ScheduledJob[]> {
    const cached = this.jobsByChat.get(chatId);
    if (cached) return cached;

    const rel = jobsFilePath(chatId);
    if (!(await this.sandbox.exists(rel))) {
      this.jobsByChat.set(chatId, []);
      return [];
    }

    try {
      const raw = await this.sandbox.readTextFile(rel);
      const parsed = JSON.parse(raw) as Partial<GroupJobsFile>;
      const list = Array.isArray(parsed.jobs)
        ? parsed.jobs.filter(
            (j): j is ScheduledJob =>
              Boolean(j) &&
              typeof j.id === "string" &&
              typeof j.time === "string" &&
              typeof j.prompt === "string",
          )
        : [];
      this.jobsByChat.set(chatId, list);
      return list;
    } catch {
      this.jobsByChat.set(chatId, []);
      return [];
    }
  }

  private async saveChatJobs(chatId: number, jobs: ScheduledJob[]): Promise<void> {
    this.jobsByChat.set(chatId, jobs);
    const payload: GroupJobsFile = {
      chatId,
      jobs,
      updatedAt: new Date().toISOString(),
    };
    await this.sandbox.writeTextFile(jobsFilePath(chatId), `${JSON.stringify(payload, null, 2)}\n`);
  }

  public async loadAllExistingGroups(): Promise<void> {
    if (this.loadedAll) return;
    this.loadedAll = true;

    if (!(await this.sandbox.exists(".bot/groups"))) return;
    try {
      const entries = await this.sandbox.listDir(".bot/groups", { includeHidden: true });
      for (const entry of entries) {
        if (entry.type !== "dir") continue;
        const chatId = parseChatIdFromFolderName(entry.name);
        if (chatId !== null && this.isChatEnabled(chatId)) {
          await this.loadChatJobs(chatId);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  public async listJobs(chatId: number): Promise<ScheduledJob[]> {
    const jobs = await this.loadChatJobs(chatId);
    return [...jobs];
  }

  public async getTotalActiveJobs(): Promise<number> {
    await this.loadAllExistingGroups();
    let count = 0;
    for (const jobs of this.jobsByChat.values()) {
      count += jobs.filter((j) => j.enabled).length;
    }
    return count;
  }

  public async createJob(input: CreateJobInput, now: Date = new Date()): Promise<ScheduledJob> {
    const time = normalizeScheduleTime(input.time);
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error("Nội dung/nhiệm vụ của job không được để trống.");
    }
    if (input.repeat === "weekly") {
      if (
        input.dayOfWeek === undefined ||
        !Number.isInteger(input.dayOfWeek) ||
        input.dayOfWeek < 0 ||
        input.dayOfWeek > 6
      ) {
        throw new Error("Job hằng tuần (weekly) cần dayOfWeek từ 0 (Chủ nhật) đến 6 (Thứ 7).");
      }
    }

    let resolvedRunDate = input.runDate?.trim() || undefined;
    if (resolvedRunDate && !DATE_REGEX.test(resolvedRunDate)) {
      throw new Error(`Ngày chạy không hợp lệ ("${resolvedRunDate}"). Dùng định dạng YYYY-MM-DD.`);
    }
    if (input.repeat === "once" && !resolvedRunDate) {
      const localNow = getLocalTimeParts(now, this.timeZone);
      if (time > localNow.timeKey) {
        resolvedRunDate = localNow.dateKey;
      } else {
        const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        resolvedRunDate = getLocalTimeParts(tomorrow, this.timeZone).dateKey;
      }
    }

    return this.enqueue(async () => {
      const jobs = [...(await this.loadChatJobs(input.chatId))];
      const activeCount = jobs.filter((j) => j.enabled).length;
      if (activeCount >= MAX_JOBS_PER_GROUP) {
        throw new Error(
          `Nhóm đã đạt giới hạn tối đa ${MAX_JOBS_PER_GROUP} job đang bật. Hãy xóa bớt bằng /deljob <id>.`,
        );
      }

      const job: ScheduledJob = {
        id: crypto.randomBytes(3).toString("hex"),
        chatId: input.chatId,
        time,
        repeat: input.repeat,
        ...(input.repeat === "weekly" ? { dayOfWeek: input.dayOfWeek } : {}),
        ...(input.repeat === "once" && resolvedRunDate ? { runDate: resolvedRunDate } : {}),
        mode: input.mode ?? "ai",
        prompt: prompt.slice(0, 1200),
        enabled: true,
        createdBy: input.createdBy,
        createdAt: now.toISOString(),
      };

      jobs.push(job);
      await this.saveChatJobs(input.chatId, jobs);
      return job;
    });
  }

  public async deleteJob(chatId: number, jobId: string): Promise<ScheduledJob | null> {
    const cleanId = jobId.trim().toLowerCase();
    return this.enqueue(async () => {
      const jobs = [...(await this.loadChatJobs(chatId))];
      const idx = jobs.findIndex((j) => j.id.toLowerCase() === cleanId);
      if (idx === -1) return null;
      const [removed] = jobs.splice(idx, 1);
      await this.saveChatJobs(chatId, jobs);
      return removed ?? null;
    });
  }

  public async setJobEnabled(
    chatId: number,
    jobId: string,
    enabled: boolean,
  ): Promise<ScheduledJob | null> {
    const cleanId = jobId.trim().toLowerCase();
    return this.enqueue(async () => {
      const jobs = [...(await this.loadChatJobs(chatId))];
      const target = jobs.find((j) => j.id.toLowerCase() === cleanId);
      if (!target) return null;
      target.enabled = enabled;
      await this.saveChatJobs(chatId, jobs);
      return { ...target };
    });
  }

  public async runJobNow(chatId: number, jobId: string): Promise<ScheduledJob> {
    if (!this.isChatEnabled(chatId)) throw new Error("Group processing is disabled by configuration.");
    if (!this.executor) {
      throw new Error("JobScheduler chưa có executor.");
    }
    const cleanId = jobId.trim().toLowerCase();
    const jobs = await this.loadChatJobs(chatId);
    const target = jobs.find((j) => j.id.toLowerCase() === cleanId);
    if (!target) {
      throw new Error(`Không tìm thấy job ID "${jobId}" trong nhóm này.`);
    }

    await this.executeSingleJob(target, undefined);
    return { ...target };
  }

  public async tick(now: Date = new Date()): Promise<number> {
    if (!this.executor) return 0;
    await this.loadAllExistingGroups();

    const local = getLocalTimeParts(now, this.timeZone);
    const dueJobs: ScheduledJob[] = [];

    for (const [chatId, jobs] of this.jobsByChat) {
      if (!this.isChatEnabled(chatId)) continue;
      for (const job of jobs) {
        if (isJobDue(job, local)) {
          const lockKey = `${job.chatId}:${job.id}:${local.runKey}`;
          if (!this.runningKeys.has(lockKey)) {
            this.runningKeys.add(lockKey);
            dueJobs.push(job);
          }
        }
      }
    }

    for (const job of dueJobs) {
      const lockKey = `${job.chatId}:${job.id}:${local.runKey}`;
      // Mark lastRunKey immediately & persist BEFORE invoking slow AI task so restarts never double-fire
      await this.enqueue(async () => {
        const list = [...(await this.loadChatJobs(job.chatId))];
        const entry = list.find((j) => j.id === job.id);
        if (entry) {
          entry.lastRunKey = local.runKey;
          entry.lastRunAt = now.toISOString();
          if (entry.repeat === "once") {
            entry.enabled = false;
          }
          await this.saveChatJobs(job.chatId, list);
        }
      });

      void this.executeSingleJob(job, lockKey).catch((err) => {
        console.error(`[JobScheduler] Job ${job.id} failed in chat ${job.chatId}:`, err);
      });
    }

    return dueJobs.length;
  }

  private async executeSingleJob(job: ScheduledJob, lockKey?: string): Promise<void> {
    try {
      await this.executor!(job);
      await this.enqueue(async () => {
        const list = [...(await this.loadChatJobs(job.chatId))];
        const entry = list.find((j) => j.id === job.id);
        if (entry) {
          entry.lastRunAt = new Date().toISOString();
          entry.lastStatus = "ok";
          entry.lastError = undefined;
          await this.saveChatJobs(job.chatId, list);
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.enqueue(async () => {
        const list = [...(await this.loadChatJobs(job.chatId))];
        const entry = list.find((j) => j.id === job.id);
        if (entry) {
          entry.lastRunAt = new Date().toISOString();
          entry.lastStatus = "error";
          entry.lastError = msg.slice(0, 300);
          await this.saveChatJobs(job.chatId, list);
        }
      });
      throw err;
    } finally {
      if (lockKey) {
        this.runningKeys.delete(lockKey);
      }
    }
  }

  public start(): void {
    if (this.timer) return;
    void this.loadAllExistingGroups().catch(() => undefined);
    this.timer = setInterval(() => {
      void this.tick().catch((err) => {
        console.error("[JobScheduler] Tick error:", err);
      });
    }, this.tickIntervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async formatForPrompt(chatId: number): Promise<string | undefined> {
    const jobs = await this.listJobs(chatId);
    if (jobs.length === 0) return undefined;
    return jobs
      .map(
        (j) =>
          `- [${j.id}] (${j.enabled ? "BẬT" : "TẮT"}, ${describeJobSchedule(j)}, mode=${j.mode}): ${j.prompt.slice(0, 120)}`,
      )
      .join("\n");
  }
}
