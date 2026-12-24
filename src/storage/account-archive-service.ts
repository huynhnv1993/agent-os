import { randomUUID } from "node:crypto";
import type { AccountArchiveConfig } from "../config/account-archive.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { AccountArchiveStore } from "./account-archive-store.js";
import { newArchiveCheckpoint, type ArchiveCheckpoint, type ArchiveEvent, type ArchiveGroup,
  type ArchiveMediaJob, type ArchiveMessage, type ArchiveSource } from "./account-archive-types.js";

function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/^ARCHIVE_[A-Z_]+$/.test(message)) return message;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z_]+$/.test(code) ? code : "ARCHIVE_SOURCE_OR_IO_ERROR";
}
function floodWait(error: unknown): number {
  const err = error as { seconds?: number; errorMessage?: string; message?: string } | null;
  const seconds = err?.seconds ?? Number((err?.errorMessage ?? err?.message ?? "").match(/FLOOD_WAIT_(\d+)/)?.[1]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}
function authorizationLost(error: unknown): boolean {
  const err = error as { errorMessage?: string; message?: string } | null;
  return /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED/.test(err?.errorMessage ?? err?.message ?? "");
}

export interface ArchivePullPass {
  historyComplete: boolean;
  messagesProcessed: number;
  mediaSaved: number;
  mediaPending: number;
  mediaUnavailable: number;
  scanStart: string;
  scanEnd: string;
  retryAt: number;
}

export class ArchiveDeferredError extends Error {
  constructor(public readonly retryAt: number, public readonly reason: "rate_limit" | "collector_busy" = "rate_limit") {
    super("ARCHIVE_RETRY_LATER");
  }
}

export class AccountArchiveService {
  public store: AccountArchiveStore | undefined;
  private readonly abort = new AbortController();
  private unsubscribe: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | undefined;
  private writes: Promise<void> = Promise.resolve();
  private queueSize = 0;
  private allowedGroups = new Set<number>();
  private nextGroup = 0;
  private retryAt = 0;
  private liveFailures = 0;
  private unscopedDeletes = 0;
  private lastError: string | null = null;

  constructor(private readonly source: ArchiveSource, private readonly sandbox: SandboxFs,
    private readonly config: AccountArchiveConfig, private readonly allowed: (id: number) => boolean) {}

  public async start(schedule = true): Promise<void> {
    if (this.store) throw new Error("ARCHIVE_ALREADY_STARTED");
    const store = new AccountArchiveStore(this.sandbox, await this.source.accountId(), this.config.minFreeBytes);
    await store.acquire();
    this.store = store;
    try {
      const state = await store.read<{ nextGroup?: number; retryAt?: number; liveFailures?: number; unscopedDeletes?: number }>(`${store.root}/status.json`, {});
      this.nextGroup = state.nextGroup ?? 0;
      this.retryAt = state.retryAt ?? 0;
      this.liveFailures = state.liveFailures ?? 0;
      this.unscopedDeletes = state.unscopedDeletes ?? 0;
      this.unsubscribe = this.source.subscribe(event => this.accept(event));
      if (schedule) this.schedule(0);
    } catch (error) { await store.release(); this.store = undefined; throw error; }
  }

  private schedule(delay: number): void {
    if (this.abort.signal.aborted) return;
    this.timer = setTimeout(() => {
      void this.runCycle().finally(() => this.schedule(Math.max(this.config.intervalMs, this.retryAt - Date.now())));
    }, delay);
  }

  private permitted(chatId: number): boolean { return this.allowedGroups.has(chatId) && this.allowed(chatId); }

  private persist(work: () => Promise<void>): Promise<void> {
    this.queueSize++;
    const next = this.writes.then(work).finally(() => { this.queueSize--; });
    this.writes = next.catch(() => undefined);
    return next;
  }

  private accept(event: ArchiveEvent): void {
    if (this.abort.signal.aborted) return;
    if (event.kind === "unscoped-delete") { this.unscopedDeletes++; return; }
    if (event.kind === "source-error") { this.liveFailures++; this.lastError = "ARCHIVE_NORMALIZATION_FAILED"; return; }
    const chatId = event.kind === "message" ? event.message.chatId : event.chatId;
    if (!this.permitted(chatId)) return;
    if (this.queueSize >= 512) { this.liveFailures++; this.lastError = "ARCHIVE_LIVE_QUEUE_FULL"; return; }
    void this.persist(async () => {
      if (!this.permitted(chatId)) return;
      if (event.kind === "message") await this.store!.saveMessage(event.message);
      else await this.store!.markDeleted(chatId, event.messageIds);
    }).catch(error => { this.liveFailures++; this.lastError = errorCode(error); });
  }

  public async drain(): Promise<void> { await this.writes; }

  public runCycle(): Promise<void> {
    if (!this.store) return Promise.reject(new Error("ARCHIVE_NOT_STARTED"));
    if (this.active) return this.active;
    this.active = this.cycle().finally(() => { this.active = undefined; });
    return this.active;
  }

  /** Runs one quota-limited pass on the selected group, sharing the existing writer. */
  public async pullGroup(chatId: number, account: string): Promise<ArchivePullPass> {
    if (!Number.isSafeInteger(chatId) || chatId >= 0 || !this.allowed(chatId)) throw new Error("ARCHIVE_GROUP_DENIED");
    if (!this.store || this.abort.signal.aborted) throw new Error("ARCHIVE_NOT_RUNNING");
    if (account !== "bot" && this.store.root !== `.bot/account-archive/${account}`) throw new Error("ARCHIVE_ACCOUNT_MISMATCH");
    // Yield the admin worker while the shared collector owns this pass. The
    // durable request retries later without holding up unrelated admin work.
    if (this.active) throw new ArchiveDeferredError(Math.max(this.retryAt, Date.now() + 15000), "collector_busy");
    if (this.abort.signal.aborted) throw new Error("ARCHIVE_NOT_RUNNING");
    if (Date.now() < this.retryAt) throw new ArchiveDeferredError(this.retryAt);
    const operation = (async () => {
      const groups = (await this.source.groups()).filter(g => this.allowed(g.chatId));
      this.allowedGroups = new Set(groups.map(g => g.chatId));
      const group = groups.find(g => g.chatId === chatId);
      if (!group) throw new Error("ARCHIVE_GROUP_NOT_JOINED");
      await this.store!.ensureSpace();
      const progress = await this.syncGroup(group, { bytes: this.config.mediaBytesPerCycle,
        files: this.config.mediaFilesPerCycle, deadline: Date.now() + this.config.cycleMs });
      if (!progress || this.abort.signal.aborted) throw new Error("ARCHIVE_INTERRUPTED");
      return progress;
    })();
    this.active = operation.then(() => undefined, () => undefined).finally(() => { this.active = undefined; });
    try { return await operation; }
    catch (error) {
      if (authorizationLost(error)) this.requestStop();
      const wait = floodWait(error);
      this.retryAt = Math.max(this.retryAt, Date.now() + wait);
      if (wait) throw new ArchiveDeferredError(this.retryAt);
      throw error;
    }
  }

  private async cycle(): Promise<void> {
    if (this.abort.signal.aborted || Date.now() < this.retryAt) return;
    const store = this.store!;
    let groupsVisited = 0;
    let groupErrors = 0;
    const budget = { bytes: this.config.mediaBytesPerCycle, files: this.config.mediaFilesPerCycle, deadline: Date.now() + this.config.cycleMs };
    try {
      await store.ensureSpace();
      const groups = (await this.source.groups()).filter(g => this.allowed(g.chatId));
      this.allowedGroups = new Set(groups.map(g => g.chatId));
      const count = Math.min(groups.length, this.config.groupsPerCycle);
      for (let index = 0; index < count && !this.abort.signal.aborted && Date.now() < budget.deadline; index++) {
        const group = groups[(this.nextGroup + index) % groups.length]!;
        if (!this.permitted(group.chatId)) continue;
        try { await this.syncGroup(group, budget); }
        catch (error) {
          if (this.abort.signal.aborted) break;
          if (authorizationLost(error)) throw error;
          const wait = floodWait(error);
          if (wait) { this.retryAt = Date.now() + wait; throw error; }
          this.lastError = errorCode(error);
          groupErrors++;
          if (this.permitted(group.chatId)) await store.write(`${store.group(group.chatId)}/error.json`, {
            at: new Date().toISOString(), code: this.lastError,
          });
          if (this.lastError === "ARCHIVE_DISK_RESERVE" || this.lastError === "ENOSPC") break;
        }
        groupsVisited++;
      }
      this.nextGroup = groups.length ? (this.nextGroup + Math.max(1, groupsVisited === groups.length ? 1 : groupsVisited)) % groups.length : 0;
    } catch (error) {
      this.lastError = authorizationLost(error) ? "ARCHIVE_AUTHORIZATION_LOST" : errorCode(error);
      if (authorizationLost(error)) this.requestStop();
      this.retryAt = Math.max(this.retryAt, Date.now() + Math.max(this.config.intervalMs, floodWait(error)));
    } finally {
      await this.drain();
      const status = {
        version: 1, at: new Date().toISOString(), analysis: "local-statistics", nextGroup: this.nextGroup,
        stopped: this.abort.signal.aborted, cycleBudgetMs: this.config.cycleMs,
        joinedAllowedGroups: this.allowedGroups.size, groupsVisited, groupErrors,
        mediaBytesThisCycle: this.config.mediaBytesPerCycle - budget.bytes,
        retryAt: this.retryAt, lastError: this.lastError, liveFailures: this.liveFailures,
        unscopedDeletes: this.unscopedDeletes,
        limitations: ["Telegram-visible history only", "offline edits/deletes may be missed",
          "liveFailures require reconciliation; deleted/edited events may not be recoverable", "media content is not semantically analyzed"],
      };
      await store.write(`${store.root}/runs/${Date.now()}-${randomUUID()}.json`, status).then(() =>
        store.write(`${store.root}/status.json`, status)).catch(error => {
        console.error("[AccountArchive] Status unavailable:", errorCode(error));
      });
    }
  }

  private async syncGroup(group: ArchiveGroup, budget: { bytes: number; files: number; deadline: number }): Promise<ArchivePullPass | undefined> {
    const store = this.store!;
    const base = store.group(group.chatId);
    await store.write(`${base}/group.json`, group);
    const cp = await store.read<ArchiveCheckpoint>(`${base}/checkpoint.json`, newArchiveCheckpoint());
    let messagesProcessed = 0;
    if (![cp.historyOffset, cp.caughtUpThrough, cp.catchupOffset, cp.catchupHead].every(n => Number.isSafeInteger(n) && n >= 0)
      || typeof cp.historyComplete !== "boolean" || !["history", "catchup"].includes(cp.nextPage)
      || typeof cp.mediaScanAfter !== "string" || (cp.mediaScanAfter !== "" && !/^\d+-[a-f0-9]{24}\.json$/.test(cp.mediaScanAfter))) {
      throw new Error("ARCHIVE_INVALID_CHECKPOINT");
    }
    // Resume queued media before fetching more history so slow history writes cannot starve downloads.
    let mediaProgress: ArchivePullPass | undefined;
    let mediaAddedAfterScan = 0;
    if (cp.historyOffset > 0 || cp.historyComplete) mediaProgress = await this.syncMedia(group, cp, budget);
    for (let page = 0; page < this.config.pagesPerGroup && !this.abort.signal.aborted && Date.now() < budget.deadline; page++) {
      if (!this.permitted(group.chatId)) return;
      const initial = !cp.historyComplete && cp.historyOffset === 0 && cp.caughtUpThrough === 0;
      const history = initial || (!cp.historyComplete && cp.nextPage === "history");
      const offsetId = history ? cp.historyOffset : cp.catchupOffset;
      const minId = history ? 0 : cp.caughtUpThrough;
      const messages = await this.source.history(group.chatId, { offsetId, minId, limit: this.config.pageSize });
      if (!this.permitted(group.chatId) || this.abort.signal.aborted) return;
      this.validatePage(messages, group.chatId, offsetId, minId);
      for (const message of messages) {
        await this.persist(async () => {
          if (!this.permitted(group.chatId)) throw new Error("ARCHIVE_GROUP_DENIED");
          await store.saveMessage(message);
        });
      }
      messagesProcessed += messages.length;
      if (mediaProgress) mediaAddedAfterScan += messages.filter(message => message.media).length;
      if (messages.length) {
        const low = Math.min(...messages.map(m => m.messageId));
        const high = Math.max(...messages.map(m => m.messageId));
        if (history) { cp.historyOffset = low; if (initial) cp.caughtUpThrough = high; }
        else { cp.catchupOffset = low; cp.catchupHead = Math.max(cp.catchupHead, high); }
      } else if (history) cp.historyComplete = true;
      else {
        cp.caughtUpThrough = Math.max(cp.caughtUpThrough, cp.catchupHead);
        cp.catchupOffset = 0;
        cp.catchupHead = 0;
      }
      cp.nextPage = initial || !history ? "history" : "catchup";
      await store.write(`${base}/checkpoint.json`, cp);
    }
    if (!this.permitted(group.chatId) || this.abort.signal.aborted) return;
    if (!mediaProgress) mediaProgress = await this.syncMedia(group, cp, budget);
    if (!mediaProgress) return;
    return { ...mediaProgress, historyComplete: cp.historyComplete, messagesProcessed,
      mediaPending: mediaProgress.mediaPending + mediaAddedAfterScan };
  }

  private async syncMedia(group: ArchiveGroup, cp: ArchiveCheckpoint,
    budget: { bytes: number; files: number; deadline: number }): Promise<ArchivePullPass | undefined> {
    const store = this.store!;
    const base = store.group(group.chatId);
    const scan = await store.jobs(group.chatId, cp.mediaScanAfter, 100);
    const scanStart = cp.mediaScanAfter;
    const counts: Record<string, number> = {};
    let scanned = 0;
    let mediaSaved = 0;
    let retryAt = Date.now() + this.config.intervalMs;
    for (const job of scan.jobs) {
      if (!this.permitted(group.chatId) || this.abort.signal.aborted || Date.now() >= budget.deadline) break;
      if (job.chatId !== group.chatId) throw new Error("ARCHIVE_MEDIA_SCOPE_MISMATCH");
      const wasSaved = job.status === "saved";
      await this.download(job, budget);
      if (!wasSaved && job.status === "saved") mediaSaved++;
      if (job.status === "deferred") retryAt = Math.max(retryAt, job.retryAt);
      counts[job.status] = (counts[job.status] ?? 0) + 1;
      scanned++;
    }
    if (!this.permitted(group.chatId) || this.abort.signal.aborted) return;
    cp.mediaScanAfter = scanned < scan.jobs.length
      ? (scanned ? `${scan.jobs[scanned - 1]!.id}.json` : cp.mediaScanAfter) : scan.next;
    await store.write(`${base}/checkpoint.json`, cp);
    await store.write(`${base}/coverage.json`, {
      at: new Date().toISOString(), ...cp, mediaJobsInspectedThisCycle: scanned, mediaStatusesThisCycle: counts,
      scope: "media counts cover this bounded scan, not the entire group", analysis: "local-statistics-per-revision",
      historyMeaning: "historyComplete means an empty Telegram history page was reached; it does not prove all historical data exists",
    });
    return { historyComplete: cp.historyComplete, messagesProcessed: 0, mediaSaved,
      mediaPending: (counts.pending ?? 0) + (counts.deferred ?? 0) + (scan.jobs.length - scanned),
      mediaUnavailable: counts.unavailable ?? 0, scanStart, scanEnd: cp.mediaScanAfter, retryAt };
  }

  private validatePage(messages: ArchiveMessage[], chatId: number, offsetId: number, minId: number): void {
    if (messages.length > this.config.pageSize || messages.some(m => m.chatId !== chatId
      || !Number.isSafeInteger(m.messageId) || m.messageId <= minId || (offsetId > 0 && m.messageId >= offsetId))) {
      throw new Error("ARCHIVE_INVALID_HISTORY_PAGE");
    }
  }

  private async download(job: ArchiveMediaJob, budget: { bytes: number; files: number }): Promise<void> {
    const store = this.store!;
    const rel = `${store.group(job.chatId)}/media-jobs/${job.id}.json`;
    if (job.status === "saved" && await store.savedMediaExists(job)) return;
    if (job.status === "unavailable" || Date.now() < job.retryAt || budget.files <= 0 || budget.bytes <= 0) return;
    if ((job.media.sizeBytes ?? 0) > this.config.maxFileBytes) {
      Object.assign(job, { status: "deferred", reason: "file-limit", retryAt: Date.now() + 3600000 });
      await store.write(rel, job);
      return;
    }
    if ((job.media.sizeBytes ?? 0) > budget.bytes) return;
    budget.files--;
    job.attempts++;
    try {
      const source = this.source.media(job.chatId, job.messageId, job.media.key, this.abort.signal);
      async function* counted(): AsyncIterable<Buffer> {
        for await (const chunk of source) { budget.bytes -= chunk.length; yield chunk; }
      }
      const result = await store.saveMedia(job, counted(), Math.min(this.config.maxFileBytes, budget.bytes),
        this.abort.signal, () => this.permitted(job.chatId));
      Object.assign(job, result, { status: "saved", retryAt: 0 });
      delete job.reason;
    } catch (error) {
      if (this.abort.signal.aborted || !this.permitted(job.chatId)) throw error;
      const wait = floodWait(error);
      if (authorizationLost(error)) throw error;
      Object.assign(job, { status: "deferred", reason: errorCode(error),
        retryAt: Date.now() + Math.max(wait, Math.min(3600000, 60000 * 2 ** Math.min(job.attempts, 6))) });
      await store.write(rel, job);
      if (wait || errorCode(error) === "ARCHIVE_DISK_RESERVE") throw error;
      return;
    }
    if (this.permitted(job.chatId)) await store.write(rel, job);
  }

  public requestStop(): void {
    this.abort.abort();
    if (this.timer) clearTimeout(this.timer);
    this.unsubscribe?.();
  }

  public async stop(): Promise<void> {
    this.requestStop();
    await this.active;
    await this.drain();
    await this.store?.release();
  }
}
