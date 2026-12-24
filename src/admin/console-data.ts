import fs from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { SandboxFs } from "../security/sandbox-fs.js";
import { HybridRagIndex, type RagSearchStep } from "../storage/hybrid-rag-index.js";
import type { ArchivedVersion } from "../storage/account-archive-store.js";
import type { ArchiveMediaJob, ArchiveCheckpoint, ArchiveGroup } from "../storage/account-archive-types.js";
import { randomUUID } from "node:crypto";
import { readActionLog, type ActionRequestRecord, type ActionResultRecord } from "./action-worker.js";
import { MemberAvatarReader, MemberAvatarUnavailableError } from "./member-avatar.js";
import { readMemberRegistrations } from "./member-registration.js";
import { ArchiveExtraction } from "./archive-extraction.js";
import { ArchiveRagIndex } from "./archive-rag.js";
import { readMemberEvidence } from "./member-tree.js";
import { ArchiveMemberReader, type ArchiveMemberEvidence } from "./archive-members.js";
import { MemberIdentityReader } from "./member-identity.js";
import { ArchiveMemberProfiles } from "./archive-member-profile.js";
import { readTaskMonitor, type TaskMonitorQuery } from "./task-monitor.js";
import type { RetrievalConfig } from "../workflows/definition.js";

export class ConsoleError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}
export type AdminActionType = "pull_all" | "index_rag" | "analyze_members" | "extract_domains" | "analyze_archive_member";
export interface AdminActionJob {
  id: string;
  group: string;
  action: AdminActionType;
  label: string;
  userId?: number;
  status: "queued" | "running" | "completed" | "failed";
  startedAt: string;
  finishedAt?: string;
  updatedAt?: string;
  retryAt?: number;
  phase?: "queued" | "active" | "waiting" | "retrying" | "worker_unavailable" | "completed" | "failed";
  historical?: boolean;
  progress?: ActionResultRecord["progress"];
  detail: string;
  trace?: ActionResultRecord["trace"];
}
const ACTION_LABELS: Record<AdminActionType, string> = {
  pull_all: "Pull tất cả tin nhắn & media",
  index_rag: "Lập chỉ mục RAG",
  analyze_members: "Phân tích profile thành viên",
  extract_domains: "Chắt lọc văn bản archive",
  analyze_archive_member: "Bổ sung hồ sơ từ archive",
};
interface GroupRef { account: string; chatId: number; base: string }
type BulkScope = { groups: Array<{ key: string; title: string; archived: boolean }>; issues: unknown[] };
const OVERVIEW_TTL_MS = 15000;

// Keep filesystem reads bounded on Docker bind mounts, preserving source order.
async function readBatches<T, R>(values: readonly T[], width: number, read: (item: T) => Promise<R>, signal?: AbortSignal) {
  const output: R[] = [];
  for (let i = 0; i < values.length; i += width) {
    signal?.throwIfAborted();
    output.push(...await Promise.all(values.slice(i, i + width).map(read)));
  }
  signal?.throwIfAborted();
  return output;
}
export class ConsoleData {
  private cache: { at: number; data: unknown } | undefined;
  private pending: Promise<unknown> | undefined;
  private actionQueue: Promise<void> = Promise.resolve();
  private readonly disabled: Set<number>;
  private readonly allowed: Set<number>;
  private readonly avatars: MemberAvatarReader;
  private readonly archiveMembers: ArchiveMemberReader;
  private readonly identities: MemberIdentityReader;
  constructor(public readonly sandbox: SandboxFs, private readonly config: Record<string, string>, avatars?: MemberAvatarReader, identities?: MemberIdentityReader) {
    const ids = (value: string | undefined) => new Set((value ?? "").split(",").filter(Boolean).map(Number));
    this.disabled = ids(config.DISABLED_GROUP_IDS); this.allowed = ids(config.ALLOWED_GROUP_IDS);
    this.avatars = avatars ?? new MemberAvatarReader(config.TELEGRAM_BOT_TOKEN ?? "");
    this.archiveMembers = new ArchiveMemberReader(sandbox);
    this.identities = identities ?? new MemberIdentityReader(config.TELEGRAM_BOT_TOKEN ?? "");
  }
  private permitted(id: number): boolean { return !this.disabled.has(id) && (!this.allowed.size || this.allowed.has(id)); }
  public async workflowScope(key: string) {
    const ref = await this.chatScope(key);
    return `${ref.account}:${ref.chatId}`;
  }
  /** Bounded status only. Finishing a collection pass does not imply a change in the index. */
  public async workflowArchive(scope: string) {
    const { account, chatId, base } = await this.chatScope(scope);
    if (account === "bot") return null;
    const [coverage, index, directory] = await Promise.all([
      this.json<{ at?: string } | null>(`${base}/coverage.json`, null).catch(() => null),
      new ArchiveRagIndex(this.sandbox, id => this.permitted(id)).stats(chatId, account).catch(() => null),
      this.sandbox.resolveSafePath(`${base}/messages`).then(file => fs.stat(file)).catch(() => null),
    ]);
    const collectedAt = coverage?.at && Number.isFinite(Date.parse(coverage.at)) ? coverage.at : null;
    const changedAt = directory?.isDirectory() ? directory.mtime.toISOString() : null;
    const indexedAt = index?.at && Number.isFinite(Date.parse(index.at)) ? index.at : null;
    const status = !index ? "unknown" : !index.available ? "missing" : !index.complete ? "partial"
      : !indexedAt || !changedAt ? "unknown" : Date.parse(changedAt) > Date.parse(indexedAt) ? "changed" : "scanned";
    return { status, collectedAt, changedAt, indexedAt, sources: index?.sources ?? null };
  }
  public async chatScope(key: string) {
    const ref = await this.ref(key);
    if (key !== ref.account + ":" + ref.chatId) throw new ConsoleError(409, "Hãy chọn đúng tài khoản của nhóm.");
    const meta = await this.json<ArchiveGroup | null>(`${ref.base}/group.json`, null);
    if (meta?.protected) throw new ConsoleError(403, "Nhóm có nội dung được bảo vệ.");
    if (ref.account !== "bot" && (!meta || meta.chatId !== ref.chatId)) throw new ConsoleError(404, "Thiếu thông tin nguồn nhóm.");
    const profile = meta?.title ? {} : await this.json<{ title?: string; groupTitle?: string }>(`.bot/groups/m${-ref.chatId}/PROFILE.json`, {});
    return { ...ref, title: String(meta?.title || profile.title || profile.groupTitle || `Nhóm ${ref.chatId}`).slice(0, 160) };
  }
  /** Lightweight picker: no message counts, media scans or overview dependency. */
  public async chatGroups() {
    const groups: Array<{ key: string; title: string }> = [];
    const known = new Set<number>(); let omitted = 0;
    const accounts = (await this.names(".bot/account-archive", true)).filter(s => /^[1-9]\d{0,19}$/.test(s)).sort();
    for (const account of [...accounts, "bot"]) {
      const base = account === "bot" ? ".bot/groups" : `.bot/account-archive/${account}/groups`;
      for (const name of (await this.names(base, true)).sort()) {
        if (!/^m[1-9]\d*$/.test(name)) continue;
        const id = -Number(name.slice(1));
        if (!Number.isSafeInteger(id) || !this.permitted(id) || (account === "bot" && known.has(id))) continue;
        known.add(id);
        if (groups.length >= 100) { omitted++; continue; }
        const key = `${account}:${id}`;
        try {
          const ref = await this.chatScope(key);
          groups.push({ key, title: ref.title });
        } catch { omitted++; }
      }
    }
    return { groups, omitted };
  }
  private async names(relative: string, directories: boolean): Promise<string[]> {
    try {
      const entries = await fs.readdir(await this.sandbox.resolveSafePath(relative), { withFileTypes: true });
      return entries.filter(e => directories ? e.isDirectory() : e.isFile()).map(e => e.name);
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  private async json<T>(relative: string, fallback: T): Promise<T> {
    try {
      const target = await this.sandbox.resolveSafePath(relative);
      if ((await fs.stat(target)).size > 8 * 1048576) throw new ConsoleError(413, "Bản ghi vượt giới hạn xem.");
      return JSON.parse(await fs.readFile(target, "utf8")) as T;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw error; }
  }
  private async ref(key: string): Promise<GroupRef> {
    const match = /^(bot|[1-9]\d{0,19}):(-[1-9]\d{0,15})$/.exec(key);
    if (!match || !Number.isSafeInteger(Number(match[2]))) throw new ConsoleError(400, "Phạm vi nhóm không hợp lệ.");
    let account = match[1]!; const chatId = Number(match[2]);
    if (!this.permitted(chatId)) throw new ConsoleError(403, "Nhóm bị chặn bởi chính sách dữ liệu.");
    if (account === "bot") {
      const matches = [];
      for (const candidate of await this.names(".bot/account-archive", true)) {
        if (/^[1-9]\d*$/.test(candidate) && await this.sandbox.exists(`.bot/account-archive/${candidate}/groups/m${-chatId}`)) matches.push(candidate);
      }
      if (matches.length === 1) account = matches[0]!;
    }
    const base = account === "bot" ? `.bot/groups/m${-chatId}` : `.bot/account-archive/${account}/groups/m${-chatId}`;
    if (!await this.sandbox.exists(base)) throw new ConsoleError(404, "Chưa có dữ liệu nhóm.");
    return { account, chatId, base };
  }
  private async database(chatId: number): Promise<DatabaseSync | null> {
    if (!this.permitted(chatId)) throw new ConsoleError(403, "Nhóm bị chặn.");
    const relative = `.bot/groups/m${-chatId}/memory.sqlite`;
    if (!await this.sandbox.exists(relative)) return null;
    const db = new DatabaseSync(await this.sandbox.resolveSafePath(relative), { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=1000");
    return db;
  }
  private rag(db: DatabaseSync, chatId: number): HybridRagIndex {
    return new HybridRagIndex({ sandbox: this.sandbox,
      getDb: id => { if (id !== chatId) throw new ConsoleError(403, "Sai phạm vi."); return db; },
      enqueue: async () => { throw new ConsoleError(405, "Giao diện chỉ đọc."); },
    });
  }
  public async overview(): Promise<unknown> {
    if (this.cache && Date.now() - this.cache.at < OVERVIEW_TTL_MS) return this.cache.data;
    if (this.pending) return this.pending;
    this.pending = this.snapshot().then(data => {
      if (!data.issues.length) this.cache = { at: Date.now(), data };
      return data;
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }
  private async discoverGroups(signal?: AbortSignal) {
    const groups: Array<{ key: string; account: string; chatId: number; archived: boolean; title: string }> = [];
    const issues: Array<{ key: string; message: string }> = [];
    const known = new Set<number>();
    const accounts = (await this.names(".bot/account-archive", true)).filter(s => /^[1-9]\d{0,19}$/.test(s));
    for (const account of [...accounts, "bot"]) {
      signal?.throwIfAborted();
      const archived = account !== "bot";
      const root = archived ? `.bot/account-archive/${account}/groups` : ".bot/groups";
      const names = (await this.names(root, true)).filter(name => /^m[1-9]\d*$/.test(name));
      const entries = await readBatches(names, 6, async name => {
        const chatId = -Number(name.slice(1));
        if (!Number.isSafeInteger(chatId) || !this.permitted(chatId) || (!archived && known.has(chatId))) return null;
        known.add(chatId);
        const key = `${account}:${chatId}`;
        try {
          const meta = await this.json<ArchiveGroup | null>(`${root}/${name}/group.json`, null);
          const title = meta?.title || await this.botGroupTitle(chatId);
          return { key, account, chatId, archived, title: String(title) };
        } catch {
          return { key, message: "Chưa đọc được tên nhóm. Kiểm tra kho dữ liệu và thử lại." };
        }
      }, signal);
      for (const entry of entries) {
        if (!entry) continue;
        if (entry.title !== undefined) groups.push(entry);
        else issues.push(entry);
      }
    }
    return { groups, issues, accounts };
  }

  private async botGroupTitle(chatId: number) {
    const base = `.bot/groups/m${-chatId}`;
    const profile = await this.json<{ title?: string; groupTitle?: string; name?: string }>(`${base}/PROFILE.json`, {});
    const title = profile.title || profile.groupTitle || profile.name;
    if (title) return title;
    try {
      const rules = await fs.readFile(await this.sandbox.resolveSafePath(`${base}/RULES.md`), "utf8");
      const match = /\(Nhóm\s+([^)]+)\)/.exec(rules.split("\n")[0] ?? "");
      if (match?.[1]?.trim()) return match[1].trim();
    } catch { /* A group may have neither a profile nor rules. */ }
    return `Nhóm ${chatId}`;
  }

  private async consoleStatus() {
    const heartbeat = await this.json<Record<string, unknown> | null>(".bot/heartbeat.json", null).catch(() => null);
    return {
      runtime: heartbeat ? { updatedAt: heartbeat.updatedAt, mtprotoOk: heartbeat.mtprotoOk, uptimeSec: heartbeat.uptimeSec,
        rssMb: heartbeat.rssMb, eventLoopLagMs: heartbeat.eventLoopLagMs } : null,
      excluded: [...this.disabled].map(chatId => ({ chatId, title: chatId === -1005900104310 ? "AI khắp mọi nơi" : `Nhóm ${chatId}` })),
    };
  }

  /** All owner-visible scopes. Chat has separate limits and protected-content checks. */
  public async groupDirectory() {
    const { groups, issues } = await this.discoverGroups();
    return { at: new Date().toISOString(), groups, issues, ...await this.consoleStatus() };
  }

  private async messageDirectories(base: string) {
    return (await this.names(`${base}/messages`, true)).filter(s => /^\d+$/.test(s));
  }

  // Use the same discovery and stable ranking as overview, without its media and index reads.
  private async rankedGroups(signal?: AbortSignal) {
    const { groups: directory, issues } = await this.discoverGroups(signal);
    const groups = [];
    for (const group of directory) {
      signal?.throwIfAborted();
      const base = group.archived ? `.bot/account-archive/${group.account}/groups/m${-group.chatId}` : `.bot/groups/m${-group.chatId}`;
      try {
        const messages = (await this.messageDirectories(base)).length;
        groups.push({ ...group, messages });
      } catch {
        issues.push({ key: group.key, message: "Chưa đếm được tin nhắn của nhóm." });
      }
    }
    return { groups: groups.sort((a, b) => b.messages - a.messages), issues };
  }

  private async snapshot() {
    const { groups: directory, issues, accounts: ids } = await this.discoverGroups();
    const accounts = [];
    for (const id of ids) accounts.push({ id, status: await this.json(`.bot/account-archive/${id}/status.json`, null) });
    const snapshots = await readBatches(directory, 3, async group => {
      const { chatId, archived, account } = group;
      const base = archived ? `.bot/account-archive/${account}/groups/m${-chatId}` : `.bot/groups/m${-chatId}`;
      try {
        const [messages, mediaFiles] = await Promise.all([this.messageDirectories(base), this.names(`${base}/media-jobs`, false)]);
        const lastId = messages.reduce((max, id) => Math.max(max, Number(id)), 0);
        const latest = lastId ? await this.json<ArchivedVersion | null>(`${base}/messages/${lastId}/current.json`, null) : null;
        const mediaNames = mediaFiles.filter(n => /^\d+-[a-f0-9]{24}\.json$/.test(n));
        const media: Record<string, number> = { saved: 0, pending: 0, deferred: 0, unavailable: 0 };
        let bytes = 0;
        // Small batches overlap bind-mount I/O without opening the entire archive at once.
        const files = mediaNames.slice(0, 2000);
        const batchSize = 4;
        for (let start = 0; start < files.length; start += batchSize) {
          const batch = await Promise.allSettled(files.slice(start, start + batchSize).map(file =>
            this.json<ArchiveMediaJob | null>(`${base}/media-jobs/${file}`, null)));
          for (const result of batch) {
            if (result.status === "rejected") throw result.reason;
            const job = result.value;
            if (!job) continue;
            media[job.status] = (media[job.status] ?? 0) + 1;
            if (job.status === "saved") bytes += job.bytes ?? 0;
          }
        }
        let rag: unknown = null;
        const db = await this.database(chatId);
        if (db) { try { rag = this.rag(db, chatId).getRagStats(chatId); } catch { rag = { unavailable: true }; } finally { db.close(); } }
        return { ...group, messages: messages.length,
          latestAt: latest?.message.date ?? null, media, mediaBytes: bytes, mediaLimited: mediaNames.length > 2000,
          checkpoint: await this.json<ArchiveCheckpoint | null>(`${base}/checkpoint.json`, null),
          coverage: await this.json(`${base}/coverage.json`, null), rag,
          archiveRag: archived ? await new ArchiveRagIndex(this.sandbox, id => this.permitted(id))
            .stats(chatId, account).catch(() => ({ available: false, sources: 0, blocked: true })) : null };
      } catch {
        return { key: group.key, message: "Chưa đọc được dữ liệu nhóm. Kiểm tra trạng thái kho và thử lại." };
      }
    });
    const groups = [];
    for (const snapshot of snapshots) {
      if ("messages" in snapshot) groups.push(snapshot);
      else issues.push(snapshot);
    }
    return { at: new Date().toISOString(), groups: groups.sort((a, b) => b.messages - a.messages), issues, accounts,
      worker: await this.json(".bot/maintenance/action-worker.json", null), ...await this.consoleStatus() };
  }
  public async messages(key: string, before: number, query: string) {
    const ref = await this.ref(key);
    if (ref.account === "bot") return { items: [], next: null, scanned: 0, note: "Nhóm này chưa có kho bản gốc theo tài khoản." };
    const candidates = (await this.names(`${ref.base}/messages`, true)).filter(s => /^\d+$/.test(s)).map(Number)
      .filter(id => id < before).sort((a, b) => b - a);
    const items = []; let scanned = 0; let last: number | null = null;
    const term = query.toLocaleLowerCase("vi");
    const read = async (id: number) => {
      const dir = `${ref.base}/messages/${id}`;
      const record = await this.json<ArchivedVersion | null>(`${dir}/current.json`, null);
      if (!record || (term && !record.message.text.toLocaleLowerCase("vi").includes(term))) return null;
      const [deleted, versions] = await Promise.all([this.json(`${dir}/deleted.json`, null), this.names(`${dir}/versions`, false)]);
      return { id, text: record.message.text, date: record.message.date, editedAt: record.message.editedAt,
        outgoing: record.message.outgoing, senderId: record.message.senderId, media: record.message.media,
        topicId: record.message.topicId, replyToMessageId: record.message.replyToMessageId, analysis: record.analysis,
        deleted: Boolean(deleted), revisions: versions.filter(n => /^[a-f0-9]{64}\.json$/.test(n)).length };
    };
    while (scanned < Math.min(candidates.length, 200) && items.length < 25) {
      const end = Math.min(scanned + Math.min(8, 25 - items.length), 200);
      const batch = candidates.slice(scanned, end);
      const found = await Promise.all(batch.map(read));
      for (const item of found) if (item) items.push(item);
      scanned += batch.length;
      last = batch.at(-1)!;
    }
    return { items, next: candidates.length > scanned ? last : null, scanned, bounded: scanned === 200 };
  }
  public async media(key: string, before: string) {
    const ref = await this.ref(key);
    const names = (await this.names(`${ref.base}/media-jobs`, false)).filter(n => /^\d+-[a-f0-9]{24}\.json$/.test(n))
      .sort().filter(n => !before || n > before);
    const items = [];
    const jobs = await readBatches(names.slice(0, 30), 8, name =>
      this.json<ArchiveMediaJob | null>(`${ref.base}/media-jobs/${name}`, null));
    for (const job of jobs) {
      if (job && job.chatId === ref.chatId) items.push({ id: job.id, messageId: job.messageId, media: job.media,
        status: job.status, bytes: job.bytes, reason: job.reason, attempts: job.attempts, retryAt: job.retryAt,
        preview: job.status === "saved" && (job.media.mimeType === "image/jpeg" || job.media.mimeType === "image/png" || job.media.mimeType === "image/webp") });
    }
    return { items, next: names.length > 30 ? names[29] : null };
  }
  public async preview(key: string, id: string): Promise<{ path: string; mime: string; bytes: number }> {
    const ref = await this.ref(key);
    if (!/^\d+-[a-f0-9]{24}$/.test(id)) throw new ConsoleError(400, "ID media không hợp lệ.");
    const job = await this.json<ArchiveMediaJob | null>(`${ref.base}/media-jobs/${id}.json`, null);
    if (!job || job.chatId !== ref.chatId || job.status !== "saved") throw new ConsoleError(404, "Media chưa sẵn sàng.");
    const file = await this.sandbox.resolveSafePath(`${ref.base}/media/${id}.bin`);
    const stat = await fs.stat(file);
    if (stat.size > 20 * 1048576) throw new ConsoleError(413, "Ảnh vượt giới hạn preview.");
    const handle = await fs.open(file, "r"); const header = Buffer.alloc(12);
    try { await handle.read(header, 0, 12, 0); } finally { await handle.close(); }
    const mime = header.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? "image/jpeg"
      : header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png"
        : header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP" ? "image/webp" : null;
    if (!mime) throw new ConsoleError(415, "Định dạng này chưa có preview an toàn.");
    return { path: file, mime, bytes: stat.size };
  }
  public async retrieval(key: string, query: string, options?: RetrievalConfig, archiveOptions?: { chat?: boolean; signal?: AbortSignal }) {
    const ref = await this.ref(key);
    const trace: RagSearchStep[] = [];
    const runId = randomUUID(); const observedAt = new Date().toISOString();
    const sources = options?.sources ?? ["bot", "archive"];
    const archive = sources.includes("archive") && ref.account !== "bot" ? await new ArchiveRagIndex(this.sandbox, id => this.permitted(id))
      .search(ref.chatId, ref.account, query, archiveOptions) : null;
    const db = sources.includes("bot") ? await this.database(ref.chatId) : null;
    try {
      const index = db ? this.rag(db, ref.chatId) : null;
      const botHits = query.trim() && index ? index.searchHybrid(ref.chatId, query, { limit: 10, diagnostics: trace }) : [];
      if (!index && sources.includes("bot")) trace.push({ id: "database", status: "skipped", durationMs: 0, count: 0, detail: "Chưa có kho hội thoại bot; kiểm tra chỉ mục archive riêng." });
      if (archive) trace.push(...archive.trace);
      const hits = [botHits, archive?.hits ?? []].flatMap(list => list.map((hit, i) => ({ ...hit, excerptChars: 0, score: 1 / (60 + i + 1) })))
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, options?.limit ?? 10);
      let contextPreview: string | undefined;
      if (query.trim()) {
        if (!trace.some(s => s.id === "normalize")) trace.unshift({ id: "normalize", status: "done", durationMs: 0, count: 1, detail: "Chuẩn hoá từ khoá tiếng Việt để truy hồi archive." });
        if (!trace.some(s => s.id === "vector")) trace.push({ id: "vector", status: "skipped", durationMs: 0, count: 0, detail: "Lượt này dùng chỉ mục văn bản; không gọi model embedding." });
        const rankStep = trace.findIndex(s => s.id === "rank");
        const ranked: RagSearchStep = { id: "rank", status: hits.length ? "done" : "skipped", count: hits.length, durationMs: 0,
          detail: "Hợp nhất thứ hạng nguồn bot và archive bằng reciprocal-rank; mỗi nguồn giữ dẫn chứng riêng." };
        if (rankStep >= 0) trace.splice(rankStep, 1);
        trace.push(ranked);
        const started = performance.now();
        // Include only complete citations and excerpts that fit the evidence budget.
        const blocks: string[] = []; let remaining = options?.maxChars ?? 4000;
        for (const hit of hits) {
          const citation = `[${"type" in hit ? hit.type : hit.targetType}] ${hit.label} | ${hit.sourceRef ?? hit.id}`;
          if (remaining <= citation.length + 80) continue;
          const excerpt = hit.text.slice(0, Math.min(1200, remaining - citation.length - 4));
          hit.excerptChars = excerpt.length;
          const block = `${citation}\n${excerpt}`;
          blocks.push(block); remaining -= block.length + 2;
        }
        contextPreview = blocks.join("\n\n") || undefined;
        trace.push({ id: "context", status: hits.length ? "done" : "skipped", count: contextPreview?.length ?? 0,
          durationMs: Math.round((performance.now() - started) * 100) / 100,
          detail: `Đóng gói bằng chứng theo giới hạn ${options?.maxChars ?? 4000} ký tự; chỉ xem thử, chưa gửi tới model.` });
        for (const id of ["generation", "publication", "learning"]) trace.push({ id, status: "skipped", durationMs: 0, count: 0,
          detail: "Chế độ kiểm thử chỉ đọc: không gọi model, không gửi Telegram, không ghi học hỏi." });
      }
      return { available: Boolean(index) || Boolean(archive?.available), stats: index?.getRagStats(ref.chatId),
        archiveStats: archive?.stats, limited: archive?.limited ?? false, runId, observedAt, trace, contextPreview,
        mode: "lexical", hits,
        note: "Archive dùng chỉ mục riêng theo tài khoản/nhóm; chắt lọc được kiểm tra nguồn hiện tại. Không tạo embedding, gọi model hoặc ghi nhận lượt học."
          + (archive?.limited ? " Kết quả có giới hạn phạm vi; xem dấu vết thực thi." : "") };
    }
    finally { db?.close(); }
  }
  public async knowledge(key: string) {
    const ref = await this.ref(key); const db = await this.database(ref.chatId);
    if (!db) return { items: [], links: [], counts: { assets: 0, links: 0 } };
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cognitive_assets'").get()) return { items: [], links: [], counts: { assets: 0, links: 0 } };
      const items = db.prepare(`SELECT id, title, asset_type, domain, lifecycle, version, core_mechanism,
        retrieved_count, applied_count, helped_count, regressed_count, fitness_score, updated_at
        FROM cognitive_assets ORDER BY updated_at DESC LIMIT 100`).all();
      const assets = Number(db.prepare("SELECT COUNT(*) AS n FROM cognitive_assets").get()?.n ?? 0);
      const hasLinks = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cognitive_links'").get());
      const links = hasLinks ? db.prepare(`WITH visible AS (SELECT id FROM cognitive_assets ORDER BY updated_at DESC LIMIT 100)
        SELECT l.from_id, l.to_id, l.relation, l.rationale FROM cognitive_links l
        JOIN visible a ON a.id=l.from_id JOIN visible b ON b.id=l.to_id LIMIT 300`).all() : [];
      const totalLinks = hasLinks ? Number(db.prepare("SELECT COUNT(*) AS n FROM cognitive_links").get()?.n ?? 0) : 0;
      return { items, links, counts: { assets, links: totalLinks }, limited: assets > items.length || totalLinks > links.length };
    } finally { db.close(); }
  }

  private async ownerGroup(ref: GroupRef, userId: number): Promise<ArchiveGroup | null> {
    if (ref.account !== String(userId)) return null;
    return this.archiveMembers.group(ref);
  }
  private async visibleMember(ref: GroupRef, userId: number, sourceMessageId?: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const owner = Boolean(await this.ownerGroup(ref, userId));
    const db = await this.database(ref.chatId);
    try {
      if (db?.prepare("SELECT 1 FROM member_insights WHERE user_id=? AND opt_out=1").get(userId)) return null;
      if (sourceMessageId !== undefined) {
        if (!Number.isSafeInteger(sourceMessageId) || sourceMessageId <= 0) throw new ConsoleError(400, "Tin nguồn không hợp lệ.");
        const group = await this.archiveMembers.group(ref);
        if (!group || group.protected || await this.sandbox.exists(`${ref.base}/messages/${sourceMessageId}/deleted.json`)) return null;
        const source = await this.json<ArchivedVersion | null>(`${ref.base}/messages/${sourceMessageId}/current.json`, null);
        if (!source || source.message.chatId !== ref.chatId || source.message.messageId !== sourceMessageId
          || source.message.senderId !== String(userId) || source.message.media?.protected) return null;
        return readMemberEvidence(db, userId, owner, true);
      }
      return readMemberEvidence(db, userId, owner) ?? readMemberEvidence(db, userId, owner,
        await this.archiveMembers.hasMember(ref, userId, signal));
    } finally { db?.close(); }
  }
  public async members(key: string, after = 0, options: { preview?: boolean; signal?: AbortSignal } = {}) {
    const { signal } = options;
    signal?.throwIfAborted();
    const ref = await this.ref(key);
    const archive = await this.archiveMembers.scan(ref, options.preview ? { remaining: 64 } : undefined, signal);
    const preview = options.preview && archive.limited;
    signal?.throwIfAborted();
    const db = await this.database(ref.chatId);
    try {
      const excluded = new Set(db?.prepare("SELECT user_id FROM member_insights WHERE opt_out=1").all().map(r => Number(r.user_id)) ?? []);
      // A partial page needs a recent sender proof for every name and image lookup.
      const rows = preview ? [] : db?.prepare(`WITH people AS (
        SELECT user_id FROM member_insights UNION SELECT DISTINCT user_id FROM interactions WHERE user_id > 0)
        SELECT p.user_id, COALESCE(m.display_name,(SELECT speaker FROM interactions WHERE user_id=p.user_id ORDER BY seq DESC LIMIT 1),'') AS display_name,
          m.profile_json, m.last_analyzed_at, COALESCE(m.total_analyzed,0) AS total_analyzed,
          (SELECT COUNT(*) FROM interactions WHERE user_id=p.user_id) AS interactions
        FROM people p LEFT JOIN member_insights m ON m.user_id=p.user_id
        WHERE COALESCE(m.opt_out,0)=0 AND p.user_id > ? ORDER BY p.user_id LIMIT 51`).all(after) ?? [];
      const ownerId = Number(ref.account);
      const hasOwner = Number.isSafeInteger(ownerId) && ownerId > 0 && Boolean(await this.ownerGroup(ref, ownerId));
      const items = rows.map(row => {
        let profile: Record<string, unknown> | null = null;
        try { profile = row.profile_json ? JSON.parse(String(row.profile_json)) as Record<string, unknown> : null; } catch { /* Report unavailable, never run analysis during a read. */ }
        return { userId: row.user_id, displayName: row.display_name, lastAnalyzedAt: row.last_analyzed_at,
          accountOwner: hasOwner && Number(row.user_id) === ownerId, archive: archive.members.get(Number(row.user_id)) ?? null,
          totalAnalyzed: row.total_analyzed, interactions: row.interactions, profile: profile ? {
            communicationStyle: profile.communicationStyle, interests: profile.interests, stats: profile.stats,
          } : null };
      });
      const owner = !preview && hasOwner && ownerId > after ? readMemberEvidence(db, ownerId, true) : null;
      if (owner && !items.some(item => Number(item.userId) === ownerId)) items.push({
        userId: owner.userId, displayName: owner.displayName, lastAnalyzedAt: owner.lastAnalyzedAt ?? null,
        totalAnalyzed: owner.analyzed, interactions: owner.interactions, profile: owner.profile, accountOwner: true,
        archive: archive.members.get(owner.userId) ?? null,
      });
      const known = new Set(items.map(item => Number(item.userId)));
      for (const [userId, evidence] of archive.members) {
        if (userId <= after || excluded.has(userId) || known.has(userId)) continue;
        const member = readMemberEvidence(db, userId, hasOwner && userId === ownerId, true);
        if (!member) continue;
        items.push({ userId, displayName: member.displayName, lastAnalyzedAt: member.lastAnalyzedAt ?? null,
          totalAnalyzed: member.analyzed, interactions: member.interactions, profile: member.profile,
          accountOwner: member.accountOwner, archive: evidence });
      }
      items.sort((a, b) => Number(a.userId) - Number(b.userId));
      const page = items.slice(0, 50);
      // The partial list needs sender evidence only. Enrich the authoritative
      // list after checking each saved observation against its current sources.
      if (!preview && ref.account !== "bot" && archive.group && !archive.group.protected) {
        const profiles = new ArchiveMemberProfiles(this.sandbox, id => this.permitted(id));
        await readBatches(page.filter(item => !item.profile), 3, async item => {
          const saved = await profiles.get(ref.chatId, ref.account, Number(item.userId), signal);
          if (saved?.profile) { item.profile = saved.profile; item.totalAnalyzed = saved.analyzed; item.lastAnalyzedAt = saved.at; }
        }, signal);
      }
      signal?.throwIfAborted();
      const registrations = await readMemberRegistrations(this.sandbox, page.map(item => Number(item.userId)));
      return { items: page.map(item => ({ ...item, faceRegistration: registrations.get(Number(item.userId)) })),
        ...(preview ? { preview: true } : {}), next: !preview && items.length > 50 ? Number(page.at(-1)!.userId) : null,
        scanned: archive.scanned, limited: archive.limited, unreadable: archive.unreadable,
        note: "Nối người gửi từ archive, hội thoại bot và tài khoản thu thập bằng Telegram ID. Có tin nhắn không đồng nghĩa đã phân tích hồ sơ hoặc còn tham gia hiện tại. Thành viên từ chối phân tích được ẩn. Mỗi lượt xét tối đa 5.000 tin archive mới nhất của nhóm." };
    } finally { db?.close(); }
  }
  public async avatar(key: string, userId: number, sourceMessageId?: number, signal?: AbortSignal) {
    const ref = await this.ref(key);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new ConsoleError(400, "Thành viên không hợp lệ.");
    const member = await this.visibleMember(ref, userId, sourceMessageId, signal);
    if (!member) throw new ConsoleError(404, "Thành viên không thuộc phạm vi hồ sơ.");
    const custom = await this.json<{ mediaId?: string; confirmedByOwner?: boolean } | null>(
      `.bot/maintenance/member-avatars/${ref.account}/m${-ref.chatId}/${userId}.json`, null);
    if (custom?.confirmedByOwner && custom.mediaId) {
      let selected;
      try {
        const media = await this.preview(key, custom.mediaId);
        const messageId = custom.mediaId.split("-")[0];
        if (!await this.sandbox.exists(`${ref.base}/messages/${messageId}/deleted.json`) && media.bytes <= 8 * 1048576) {
          selected = { body: await fs.readFile(media.path), mime: media.mime, source: "owner-confirmed" };
        }
      } catch { /* Missing custom media can fall back to Telegram while membership remains valid. */ }
      if (!await this.visibleMember(ref, userId, sourceMessageId, signal)) throw new ConsoleError(404, "Thành viên không thuộc phạm vi hồ sơ.");
      if (selected) return selected;
    }
    // The collecting account has independent group evidence, even if it never sent a message.
    const messageId = sourceMessageId ?? (member.accountOwner ? null : await this.archiveMembers.sourceMessageId(ref, userId, signal));
    signal?.throwIfAborted();
    let image;
    try {
      image = await this.avatars.read(userId, { account: ref.account, chatId: ref.chatId,
        ...(messageId !== null ? { messageId } : {}) });
    } catch (error) {
      if (error instanceof MemberAvatarUnavailableError) throw new ConsoleError(503, "Chưa tải được ảnh Telegram. Hãy thử lại sau.");
      throw error;
    }
    if (!this.permitted(ref.chatId) || !await this.visibleMember(ref, userId, messageId ?? undefined, signal)) {
      throw new ConsoleError(404, "Thành viên không thuộc phạm vi hồ sơ.");
    }
    if (!image) throw new ConsoleError(404, "Ảnh Telegram chưa khả dụng hoặc không được phép xem.");
    return image;
  }

  public async memberName(key: string, userId: number, sourceMessageId?: number, signal?: AbortSignal) {
    const ref = await this.ref(key);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new ConsoleError(400, "Thành viên không hợp lệ.");
    const member = await this.visibleMember(ref, userId, sourceMessageId, signal);
    if (!member) throw new ConsoleError(404, "Thành viên không thuộc phạm vi hồ sơ.");
    const messageId = sourceMessageId ?? (member.accountOwner ? null : await this.archiveMembers.sourceMessageId(ref, userId, signal));
    signal?.throwIfAborted();
    const identity = await this.identities.read(userId, { account: ref.account, chatId: ref.chatId,
      ...(messageId !== null ? { messageId } : {}) });
    if (!this.permitted(ref.chatId) || !await this.visibleMember(ref, userId, messageId ?? undefined, signal)) {
      throw new ConsoleError(404, "Thành viên hoặc tin nguồn không còn khả dụng.");
    }
    return identity ? { ...identity, source: identity.stale ? "stored" : "telegram" } : { userId, displayName: member.displayName,
      username: null, source: "stored" };
  }

  public async setMemberAvatar(key: string, userId: number, mediaId: string) {
    const ref = await this.ref(key);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new ConsoleError(400, "Thành viên không hợp lệ.");
    if (!await this.visibleMember(ref, userId)) throw new ConsoleError(404, "Thành viên không thuộc phạm vi hồ sơ.");
    const image = await this.preview(key, mediaId);
    if (image.bytes > 8 * 1048576) throw new ConsoleError(413, "Ảnh đại diện vượt 8 MiB.");
    if (await this.sandbox.exists(`${ref.base}/messages/${mediaId.split("-")[0]}/deleted.json`)) throw new ConsoleError(409, "Nguồn ảnh đã bị xóa.");
    const base = `.bot/maintenance/member-avatars/${ref.account}/m${-ref.chatId}`;
    await this.sandbox.makeDir(base);
    const file = await this.sandbox.resolveSafePath(`${base}/${userId}.json`);
    const temp = await this.sandbox.resolveSafePath(`${base}/${userId}-${randomUUID()}.tmp`);
    await fs.writeFile(temp, JSON.stringify({ mediaId, confirmedByOwner: true, at: new Date().toISOString() }), { mode: 0o600 });
    await fs.rename(temp, file);
    return { source: "owner-confirmed", userId };
  }

  public async memberTree(key: string, userId: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const ref = await this.ref(key);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new ConsoleError(400, "Thành viên không hợp lệ.");
    const member = await this.visibleMember(ref, userId, undefined, signal);
    signal?.throwIfAborted();
    if (!member) throw new ConsoleError(404, "Thành viên không thuộc phạm vi hồ sơ.");
    const archives = new Map<number, GroupRef[]>();
    const accounts = (await this.names(".bot/account-archive", true)).filter(n => /^[1-9]\d{0,19}$/.test(n))
      .sort((a,b) => Number(b === String(userId)) - Number(a === String(userId)) || Number(b === ref.account) - Number(a === ref.account));
    for (const account of accounts.slice(0, 100)) {
      signal?.throwIfAborted();
      const base = `.bot/account-archive/${account}/groups`;
      for (const name of await this.names(base, true)) {
        if (!/^m[1-9]\d*$/.test(name)) continue;
        const chatId = -Number(name.slice(1));
        if (!Number.isSafeInteger(chatId) || !this.permitted(chatId)) continue;
        archives.set(chatId, [...archives.get(chatId) ?? [], { account, chatId, base: `${base}/${name}` }]);
      }
    }
    const botIds = (await this.names(".bot/groups", true)).filter(n => /^m[1-9]\d*$/.test(n))
      .map(n => -Number(n.slice(1))).filter(id => Number.isSafeInteger(id) && this.permitted(id));
    const candidates = [...new Set([...archives.keys(), ...botIds])];
    const allIds = [ref.chatId, ...candidates.filter(id => id !== ref.chatId)];
    const ids = allIds.slice(0, 1000);
    const branches = [];
    let unreadable = 0;
    let limited = allIds.length > ids.length || accounts.length > 100;
    const budget = { remaining: 20000 };
    const observedAt = new Date().toISOString();
    for (const chatId of ids) {
      signal?.throwIfAborted();
      let db: DatabaseSync | null = null;
      try {
        db = await this.database(chatId);
        if (db?.prepare("SELECT 1 FROM member_insights WHERE user_id=? AND opt_out=1").get(userId)) continue;
        let archive: ArchiveMemberEvidence | null = null;
        let source: GroupRef | null = null;
        let title = "";
        let accountOwner = false;
        for (const archiveRef of archives.get(chatId) ?? []) {
          try {
            const scan = await this.archiveMembers.scan(archiveRef, budget, signal);
            unreadable += scan.unreadable; limited ||= scan.limited;
            if (!scan.group) continue;
            accountOwner ||= archiveRef.account === String(userId);
            const evidence = scan.members.get(userId);
            if (evidence || (!source && accountOwner)) { source = archiveRef; title = scan.group.title; }
            if (evidence) { archive = evidence; break; }
          } catch { signal?.throwIfAborted(); unreadable++; }
        }
        signal?.throwIfAborted();
        const branch = readMemberEvidence(db, userId, accountOwner, Boolean(archive)); if (!branch) continue;
        const saved = !branch.profile && source && archive
          ? await new ArchiveMemberProfiles(this.sandbox, id=>this.permitted(id)).get(chatId, source.account, userId) : null;
        if (saved?.profile) { branch.profile = saved.profile; branch.analyzed = saved.analyzed; branch.lastAnalyzedAt = saved.at; }
        const meta = await this.json<{ title?: string; groupTitle?: string; name?: string }>(`.bot/groups/m${-chatId}/PROFILE.json`, {});
        branches.push({ ...branch, archive, profileStatus: saved?.status ?? (branch.profile ? "ready" : "missing"),
          profileSource: saved?.profile ? "archive" : branch.profile ? "bot" : null,
          profileEvidence: saved?.observations ?? [], key: `${source?.account ?? "bot"}:${chatId}`, chatId,
          title: title || meta.title || meta.groupTitle || meta.name || `Nhóm ${chatId}` });
      } catch { signal?.throwIfAborted(); unreadable++; } finally { db?.close(); }
    }
    signal?.throwIfAborted();
    const registrations = await readMemberRegistrations(this.sandbox, [userId]);
    return { member: { ...member, faceRegistration: registrations.get(userId) }, branches, scanned: ids.length, messagesScanned: 20000 - budget.remaining, observedAt, unreadable, limited,
      note: "Nối cùng Telegram user ID từ người gửi tin archive, hội thoại bot và tài khoản thu thập. Không nối từ nội dung nhắc tên, username, ảnh hoặc người gửi gốc của tin chuyển tiếp. Đây là quan hệ đã lưu, chưa xác nhận còn tham gia hiện tại. Tối đa 5.000 tin mỗi kho và 20.000 tin mỗi lượt xem cây; phần chưa thu thập chưa thể xuất hiện." };
  }
  public async extracted(key: string, query = "") {
    const ref = await this.ref(key);
    try { return await new ArchiveExtraction(this.sandbox, id => this.permitted(id)).list(ref.chatId, ref.account, query); }
    catch (e) {
      if (e instanceof Error && /^(Kho archive|Nhóm có nội dung)/.test(e.message)) return { items: [], runs: [], limited: false, note: e.message };
      throw e;
    }
  }

  public async bulkStatus(signal?: AbortSignal, mode: "full" | "compact" = "full") {
    signal?.throwIfAborted();
    const snapshot = mode === "compact" ? await this.rankedGroups(signal) :
      await this.overview() as { groups: Array<{ key: string; chatId: number; title: string }>; issues: unknown[] };
    signal?.throwIfAborted();
    const extra = mode === "compact" ? { issues: snapshot.issues } : {};
    if (!snapshot.groups.length) return { groups: [], limited: false, ...extra };
    const groups = [];
    const state = await this.readActionState();
    for (const group of snapshot.groups.slice(0, 100)) {
      signal?.throwIfAborted();
      const ref = await this.ref(group.key);
      const jobs = this.actionJobs(group.key, ref, state);
      groups.push({ ...group, jobs: jobs.filter(j => !j.historical), history: jobs.filter(j => j.historical) });
    }
    return { groups, limited: snapshot.groups.length > 100, ...extra };
  }
  public async taskMonitor(query: TaskMonitorQuery) {
    const snapshot = await this.overview() as { at: string; groups: Array<{ key: string; chatId: number; title: string;
      media: Record<string, number>; mediaLimited: boolean }>; runtime: { updatedAt?: string; mtprotoOk?: boolean } | null };
    const worker = await this.json<unknown>(".bot/maintenance/action-worker.json", null);
    const monitor = await readTaskMonitor(this.sandbox, worker, { groups: snapshot.groups,
      allowed: id => this.permitted(id), labels: ACTION_LABELS }, query);
    return { ...monitor, collection: { observedAt: snapshot.at, heartbeatAt: snapshot.runtime?.updatedAt ?? null,
      connected: Boolean(snapshot.runtime?.mtprotoOk && snapshot.runtime.updatedAt
        && Date.now() - Date.parse(snapshot.runtime.updatedAt) < 180000),
      mediaPending: snapshot.groups.reduce((sum, g) => sum + (g.media.pending ?? 0), 0),
      mediaDeferred: snapshot.groups.reduce((sum, g) => sum + (g.media.deferred ?? 0), 0),
      limited: snapshot.groups.some(g => g.mediaLimited) } };
  }
  public async triggerMissingMemberProfiles(key: string, userId: number) {
    const tree = await this.memberTree(key, userId);
    const results = [];
    for (const branch of tree.branches) {
      if (branch.profile || !branch.archive) {
        results.push({ group: branch.key, title: branch.title, status: "skipped", detail: branch.profile ? "Đã có hồ sơ." : "Chưa có tin archive của thành viên." });
        continue;
      }
      try { const job = await this.triggerAction(branch.key, "analyze_archive_member", userId);
        results.push({ group: branch.key, title: branch.title, status: job.status, id: job.id }); }
      catch (e) { results.push({ group: branch.key, title: branch.title, status: "failed", detail: e instanceof ConsoleError ? e.message : "Chưa thể xếp hàng." }); }
    }
    return { userId, results, limited: tree.limited, unreadable: tree.unreadable };
  }
  public async triggerBulk(action: AdminActionType, expectedTargets?: unknown) {
    if (action === "analyze_archive_member") throw new ConsoleError(400, "Cần chọn thành viên trong cây hồ sơ.");
    if (!Object.hasOwn(ACTION_LABELS, action)) throw new ConsoleError(400, "Tác vụ không hợp lệ.");
    const snapshot = expectedTargets === undefined ? await this.overview() as BulkScope : await this.confirmBulkScope(expectedTargets);
    const results = [];
    for (const group of snapshot.groups.slice(0, 100)) {
      if (["pull_all", "extract_domains"].includes(action) && !group.archived) {
        results.push({ group: group.key, title: group.title, status: "skipped", detail: "Chưa có kho archive theo tài khoản." }); continue;
      }
      try { const job = await this.triggerAction(group.key, action); results.push({ group: group.key, title: group.title, status: job.status, id: job.id }); }
      catch (e) { results.push({ group: group.key, title: group.title, status: "failed",
        detail: e instanceof ConsoleError ? e.message : "Không thể xếp hàng nhóm này." }); }
    }
    return { results, limited: snapshot.groups.length > 100 };
  }

  private async confirmBulkScope(expected: unknown) {
    const conflict = () => new ConsoleError(409, "Danh sách nhóm đã thay đổi hoặc thiếu dữ liệu. Hãy làm mới và kiểm tra lại trước khi chạy.");
    if (!Array.isArray(expected) || !expected.length || expected.length > 100 || !expected.every(key => typeof key === "string")) throw conflict();
    const keys = new Set(expected);
    if (keys.size !== expected.length) throw conflict();
    const matches = (scope: BulkScope) => !scope.issues.length && keys.size === Math.min(100, scope.groups.length)
      && scope.groups.slice(0, 100).every(group => keys.has(group.key));
    // Reject stale requests before starting a potentially long media scan.
    if ((!this.cache || Date.now() - this.cache.at >= OVERVIEW_TTL_MS) && !matches(await this.rankedGroups())) throw conflict();
    const totals = await this.overview() as BulkScope;
    // Media errors must still block confirmation. A group can arrive during the scan or cache window.
    const current = await this.rankedGroups();
    if (!matches(totals) || !matches(current) || current.groups.length !== totals.groups.length) {
      this.cache = undefined;
      throw conflict();
    }
    return current;
  }

  public async diagnostics(key: string) {
    const started = performance.now(); const ref = await this.ref(key);
    const checks: Array<{ id: string; status: string; detail: string }> = [];
    const heartbeat = await this.json<{ mtprotoOk?: boolean; updatedAt?: string } | null>(".bot/heartbeat.json", null);
    const fresh = heartbeat?.updatedAt && Date.now() - Date.parse(heartbeat.updatedAt) < 180000;
    checks.push({ id: "connection", status: fresh && heartbeat?.mtprotoOk ? "available" : "blocked",
      detail: `MTProto ${fresh && heartbeat?.mtprotoOk ? "đang kết nối" : "chưa sẵn sàng"}. Heartbeat: ${heartbeat?.updatedAt ?? "chưa có"}.` });
    const checkpoint = await this.json<ArchiveCheckpoint | null>(`${ref.base}/checkpoint.json`, null);
    checks.push({ id: "archive", status: checkpoint ? "observed" : "missing", detail: checkpoint
      ? `Có checkpoint lịch sử ${checkpoint.historyOffset}; mốc bắt kịp ${checkpoint.caughtUpThrough}. Có dữ liệu không chứng minh đang tiếp tục thu thập.` : "Chưa có checkpoint archive của nhóm." });
    const archiveRag = ref.account !== "bot" ? await new ArchiveRagIndex(this.sandbox, id => this.permitted(id))
      .stats(ref.chatId, ref.account).catch(() => null) : null;
    checks.push({ id: "archive-analysis", status: archiveRag?.sources ? "observed" : "limited",
      detail: `${archiveRag?.sources ?? 0} nguồn văn bản trong chỉ mục archive riêng; ${archiveRag?.complete ? "đã hết lượt nguồn tại thời điểm lập chỉ mục" : "chưa có hoặc lượt nhập chưa hoàn tất"}. Chưa phân tích nội dung tệp media.` });
    const worker = await this.json<{ version?: number; at?: string; stopped?: boolean } | null>(".bot/maintenance/action-worker.json", null);
    const workerReady = worker?.version === 2 && !worker.stopped && worker.at && Date.now() - Date.parse(worker.at) < 30000;
    checks.push({ id: "worker", status: workerReady ? "available" : "blocked", detail: workerReady ? "Worker v2 có heartbeat mới; xem kết quả từng tác vụ để xác nhận xử lý." : "Worker v2 chưa sẵn sàng. Nút tác vụ không thể xác nhận xử lý thật." });
    const db = await this.database(ref.chatId);
    try {
      for (const [id, sql, label] of [
        ["profiles", "SELECT COUNT(*) AS n FROM member_insights WHERE opt_out=0 AND profile_json IS NOT NULL", "hồ sơ đã lưu"],
        ["extraction", "SELECT COUNT(*) AS n FROM knowledge_items WHERE status='active'", "mục kiến thức đang active"],
        ["decisions", "SELECT COUNT(*) AS n FROM group_decisions WHERE status='open'", "quyết định đang mở"],
        ["index", "SELECT COUNT(*) AS n FROM rag_embeddings", "embedding đã lưu; chưa kiểm tra model đang nạp"],
        ["graph", "SELECT COUNT(*) AS n FROM cognitive_links", "quan hệ tri thức đã lưu"],
      ]) {
        try {
          if (!db) { checks.push({ id: id!, status: "missing", detail: "Chưa có cơ sở dữ liệu hội thoại bot." }); continue; }
          const n = Number(db.prepare(sql!).get()?.n ?? 0);
          checks.push({ id: id!, status: n ? "observed" : "empty", detail: `${n} ${label}. Đây là bằng chứng lưu trữ, không phải kết quả chạy mới.` });
        } catch { checks.push({ id: id!, status: "error", detail: "Không đọc được bảng hoặc schema chưa tương thích." }); }
      }
    } finally { db?.close(); }
    const consolidation = await this.json<{ lastRunAt?: string } | null>(".bot/consolidation-state.json", null);
    checks.push({ id: "automation", status: consolidation?.lastRunAt ? "observed" : "unverified",
      detail: `Lần hợp nhất tuần ghi nhận: ${consolidation?.lastRunAt ?? "chưa có"}. Trạng thái này dùng chung hệ thống, không chứng nhận riêng nhóm đã xử lý.` });
    const extractionReady = workerReady && (worker as { supportedActions?: string[] })?.supportedActions?.includes("extract_domains");
    checks.push({ id: "domain-action", status: extractionReady ? "available" : "blocked",
      detail: extractionReady ? "Worker có bộ chắt lọc văn bản archive; xem kết quả và bằng chứng trong Kho tri thức. Chưa phân tích media." : "Worker chưa công bố năng lực chắt lọc archive." });
    checks.push({ id: "generation", status: "unverified", detail: "Bài kiểm tra này không gọi model, không gửi tin và không chạy học tự động. Chưa kiểm chứng toàn bộ vòng trả lời." });
    return { runId: randomUUID(), observedAt: new Date().toISOString(), durationMs: Math.round(performance.now() - started), checks };
  }

  public configuration() {
    const keys = ["ACCOUNT_ARCHIVE_ENABLED", "ACCOUNT_ARCHIVE_INTERVAL_SECONDS", "ACCOUNT_ARCHIVE_CYCLE_SECONDS",
      "ACCOUNT_ARCHIVE_PAGE_SIZE", "ACCOUNT_ARCHIVE_PAGES_PER_GROUP", "ACCOUNT_ARCHIVE_GROUPS_PER_CYCLE",
      "ACCOUNT_ARCHIVE_MAX_FILE_MB", "ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE", "ACCOUNT_ARCHIVE_MEDIA_FILES_PER_CYCLE",
      "ACCOUNT_ARCHIVE_MIN_FREE_MB", "MTPROTO_ENABLED", "AI_CLI_PROVIDER"];
    return { source: "Cấu hình khi khởi động", readOnly: true,
      values: Object.fromEntries(keys.map(k => [k, this.config[k] ?? "Mặc định ứng dụng"])),
      disabled: [...this.disabled], allowlist: [...this.allowed], credentialsVisible: false };
  }
  public async actionStatus(key: string): Promise<{ jobs: AdminActionJob[] }> {
    const ref = await this.ref(key);
    return { jobs: this.actionJobs(key, ref, await this.readActionState()) };
  }
  /** Only share a snapshot within a single read. Queue deduplication must always see earlier writes. */
  private async readActionState() {
    const results = new Map((await readActionLog<ActionResultRecord>(this.sandbox, "results")).map(r => [r.id, r]));
    const requests = new Map<number, ActionRequestRecord[]>();
    for (const row of (await readActionLog<ActionRequestRecord>(this.sandbox, "requests")).reverse()) {
      const items = requests.get(row.chatId);
      if (items) items.push(row);
      else requests.set(row.chatId, [row]);
    }
    const worker = await this.json<{ version?: number; at?: string; stopped?: boolean; activeJob?: string } | null>(".bot/maintenance/action-worker.json", null);
    const now = Date.now();
    const workerReady = worker?.version === 2 && !worker.stopped && Boolean(worker.at)
      && Number.isFinite(Date.parse(worker.at!)) && now - Date.parse(worker.at!) <= 30000;
    return { results, requests, worker, now, workerReady };
  }
  private actionJobs(key: string, ref: GroupRef, state: Awaited<ReturnType<ConsoleData["readActionState"]>>): AdminActionJob[] {
    const { results, requests, worker, now, workerReady } = state;
    const seen = new Set<string>();
    const recent = (requests.get(ref.chatId) ?? []).filter(r => r.account === ref.account || r.account === "bot").slice(0, 20);
    return recent.map(req => {
      const result = results.get(req.id);
      const legacy = result && result.version !== 2;
      const status = legacy ? "failed" : result?.status ?? "queued";
      const terminal = status === "completed" || status === "failed";
      const workKey = `${req.action}:${req.userId ?? ""}`;
      const historical = terminal && seen.has(workKey);
      seen.add(workKey);
      const phase = terminal ? status : !workerReady ? "worker_unavailable"
        : worker?.activeJob === req.id ? "active" : (result?.retryAt ?? 0) > now ? "retrying"
          : status === "queued" ? "queued" : "waiting";
      return { id: req.id, group: key, action: req.action, label: ACTION_LABELS[req.action] ?? "Tác vụ",
        ...(req.userId ? { userId: req.userId } : {}),
        status, phase, historical, startedAt: req.startedAt,
        ...(result?.updatedAt ? { updatedAt: result.updatedAt } : {}),
        ...(!legacy && result?.progress ? { progress: result.progress } : {}),
        ...(!terminal && result?.retryAt ? { retryAt: result.retryAt } : {}),
        ...(result?.finishedAt ? { finishedAt: result.finishedAt } : {}),
        ...(result?.trace && !legacy ? { trace: result.trace } : {}),
        detail: legacy ? "Biên nhận từ worker cũ chưa chứng minh đã xử lý. Hãy chạy lại sau khi worker được nâng cấp."
          : result?.detail ?? "Đang chờ worker nhận tác vụ; chưa bắt đầu xử lý." };
    });
  }
  public async triggerAction(key: string, action: AdminActionType, userId?: number): Promise<AdminActionJob> {
    const operation = this.actionQueue.then(() => this.queueAction(key, action, userId));
    this.actionQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }
  private async queueAction(key: string, action: AdminActionType, userId?: number): Promise<AdminActionJob> {
    if (!Object.hasOwn(ACTION_LABELS, action)) throw new ConsoleError(400, "Tác vụ không hợp lệ.");
    const ref = await this.ref(key);
    if (action === "analyze_archive_member") {
      if (!Number.isSafeInteger(userId) || userId! <= 0) throw new ConsoleError(400, "Cần chọn thành viên hợp lệ.");
      if (!await this.visibleMember(ref, userId!) || !await this.archiveMembers.group(ref)) throw new ConsoleError(404, "Chưa có nguồn hồ sơ của thành viên trong nhóm.");
    }
    const worker = await this.json<{ version?: number; at?: string; stopped?: boolean } | null>(".bot/maintenance/action-worker.json", null);
    if (action === "extract_domains" && !(worker as { supportedActions?: string[] } | null)?.supportedActions?.includes(action)) {
      throw new ConsoleError(503, "Worker chưa hỗ trợ chắt lọc archive; cần khởi chạy bản mới.");
    }
    if (action === "analyze_archive_member" && !(worker as { supportedActions?: string[] } | null)?.supportedActions?.includes(action)) {
      throw new ConsoleError(503, "Worker chưa hỗ trợ hồ sơ archive; cần khởi chạy bản mới.");
    }
    if (worker?.version !== 2 || worker.stopped || !worker.at || !Number.isFinite(Date.parse(worker.at)) || Date.now() - Date.parse(worker.at) > 30000) {
      throw new ConsoleError(503, "Worker chưa sẵn sàng hoặc đang chạy bản cũ; tác vụ chưa được xếp hàng.");
    }
    if (action === "pull_all") {
      const heartbeat = await this.json<{ updatedAt?: string; mtprotoOk?: boolean } | null>(".bot/heartbeat.json", null);
      if (!heartbeat?.mtprotoOk || !heartbeat.updatedAt || !Number.isFinite(Date.parse(heartbeat.updatedAt)) || Date.now() - Date.parse(heartbeat.updatedAt) > 180000) {
        throw new ConsoleError(503, "MTProto chưa kết nối; không thể tải tin và media.");
      }
      if (this.config.ACCOUNT_ARCHIVE_ENABLED !== "true") throw new ConsoleError(409, "Kho theo tài khoản chưa được bật.");
    }
    const list = (await this.actionStatus(key)).jobs;
    const existing = list.find(j => j.action === action && (action !== "analyze_archive_member" || j.userId === userId)
      && (j.status === "queued" || j.status === "running"));
    if (existing) return existing;
    const job: AdminActionJob = {
      id: randomUUID(),
      group: key,
      action,
      label: ACTION_LABELS[action],
      ...(action === "analyze_archive_member" ? { userId: userId! } : {}),
      status: "queued",
      startedAt: new Date().toISOString(),
      detail: `Đã xếp hàng tác vụ cho nhóm ${ref.chatId}.`,
    };
    await this.sandbox.makeDir(".bot/maintenance");
    const queueFile = await this.sandbox.resolveSafePath(".bot/maintenance/action-requests.jsonl");
    await fs.appendFile(queueFile, `${JSON.stringify({ ...job, chatId: ref.chatId, account: key.split(":")[0] })}\n`, "utf8");
    return job;
  }
}
