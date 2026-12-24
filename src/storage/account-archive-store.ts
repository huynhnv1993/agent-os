import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { SandboxFs } from "../security/sandbox-fs.js";
import { analyzeArchivedMessage } from "./account-archive-analysis.js";
import type { ArchiveMediaJob, ArchiveMessage } from "./account-archive-types.js";

function validId(id: number): void {
  if (!Number.isSafeInteger(id) || id === 0) throw new Error("ARCHIVE_INVALID_ID");
}
export function archiveDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export interface ArchivedVersion {
  version: 1;
  observedAt: string;
  revision: string;
  message: ArchiveMessage;
  analysis: ReturnType<typeof analyzeArchivedMessage>;
}

/** Single writer, immutable source revisions, no connections to RAG or bot group storage. */
export class AccountArchiveStore {
  public readonly root: string;
  private lockToken: string | undefined;
  constructor(public readonly sandbox: SandboxFs, accountId: string, private readonly minFreeBytes: number) {
    if (!/^[1-9]\d{0,19}$/.test(accountId)) throw new Error("ARCHIVE_INVALID_ACCOUNT");
    this.root = `.bot/account-archive/${accountId}`;
  }

  public group(chatId: number): string {
    validId(chatId);
    if (chatId >= 0) throw new Error("ARCHIVE_GROUP_REQUIRED");
    return `${this.root}/groups/m${-chatId}`;
  }

  public async acquire(): Promise<void> {
    await this.sandbox.makeDir(this.root);
    const token = randomUUID();
    const file = await fs.open(await this.sandbox.resolveSafePath(`${this.root}/writer.lock`), "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify({ token, pid: process.pid, host: hostname(), startedAt: new Date().toISOString() }));
      await file.sync();
      this.lockToken = token;
    } finally { await file.close(); }
  }

  public async release(): Promise<void> {
    if (!this.lockToken) return;
    const rel = `${this.root}/writer.lock`;
    const lock = await this.read<{ token: string } | null>(rel, null);
    if (lock?.token === this.lockToken) await fs.unlink(await this.sandbox.resolveSafePath(rel));
    this.lockToken = undefined;
  }

  public async ensureSpace(additional = 0): Promise<void> {
    const stat = await fs.statfs(await this.sandbox.ensureRoot());
    if (stat.bavail * stat.bsize < this.minFreeBytes + additional) throw new Error("ARCHIVE_DISK_RESERVE");
  }

  public async read<T>(relative: string, fallback: T): Promise<T> {
    try {
      const target = await this.sandbox.resolveSafePath(relative);
      const stat = await fs.stat(target);
      if (stat.size > 8 * 1048576) throw new Error("ARCHIVE_RECORD_TOO_LARGE");
      return JSON.parse(await fs.readFile(target, "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
      throw error; // Corrupt state must not silently reset progress.
    }
  }

  public async write(relative: string, value: unknown): Promise<void> {
    const data = JSON.stringify(value, null, 2) + "\n";
    const bytes = Buffer.byteLength(data);
    if (bytes > 8 * 1048576) throw new Error("ARCHIVE_RECORD_TOO_LARGE");
    await this.ensureSpace(bytes);
    await this.sandbox.makeDir(path.posix.dirname(relative));
    const target = await this.sandbox.resolveSafePath(relative);
    const temp = await this.sandbox.resolveSafePath(`${relative}.${randomUUID()}.tmp`);
    const file = await fs.open(temp, "wx", 0o600);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally { await file.close(); }
    try { await fs.rename(temp, target); }
    catch (error) { await fs.unlink(temp).catch(() => undefined); throw error; }
  }

  public async saveMessage(message: ArchiveMessage): Promise<void> {
    validId(message.messageId);
    if (message.messageId < 0) throw new Error("ARCHIVE_INVALID_MESSAGE");
    const dir = `${this.group(message.chatId)}/messages/${message.messageId}`;
    const revision = archiveDigest(message);
    const source = `${dir}/versions/${revision}.json`;
    let record = await this.read<ArchivedVersion | null>(source, null);
    if (!record) {
      record = {
        version: 1, observedAt: new Date().toISOString(), revision, message,
        analysis: analyzeArchivedMessage(message, source),
      };
      await this.write(source, record);
    }
    const previous = await this.read<ArchivedVersion | null>(`${dir}/current.json`, null);
    const timestamp = message.editedAt ?? message.date;
    if (!previous || timestamp > (previous.message.editedAt ?? previous.message.date)
      || (timestamp === (previous.message.editedAt ?? previous.message.date) && record.observedAt >= previous.observedAt)) {
      if (previous?.revision !== revision) await this.write(`${dir}/current.json`, record);
    }
    if (message.media) {
      const id = `${message.messageId}-${archiveDigest(message.media.key).slice(0, 24)}`;
      const jobPath = `${this.group(message.chatId)}/media-jobs/${id}.json`;
      const existing = await this.read<ArchiveMediaJob | null>(jobPath, null);
      if (!existing) {
        const job: ArchiveMediaJob = {
          id, chatId: message.chatId, messageId: message.messageId, media: message.media,
          status: message.media.protected || !message.media.downloadable ? "unavailable" : "pending",
          attempts: 0, retryAt: 0,
          ...(message.media.protected ? { reason: "protected-content" }
            : !message.media.downloadable ? { reason: "metadata-only-media" } : {}),
        };
        await this.write(jobPath, job);
      }
    }
  }

  public async markDeleted(chatId: number, ids: number[]): Promise<void> {
    for (const id of ids) {
      validId(id);
      if (id < 0) throw new Error("ARCHIVE_INVALID_MESSAGE");
      const rel = `${this.group(chatId)}/messages/${id}/deleted.json`;
      if (!await this.read(rel, null)) {
        await this.write(rel, { messageId: id, chatId, observedAt: new Date().toISOString(), contentRetained: true });
      }
    }
  }

  /** Bounded output without sorting/loading an unbounded directory into memory. */
  public async jobs(chatId: number, after: string, limit: number): Promise<{ jobs: ArchiveMediaJob[]; next: string }> {
    const relative = `${this.group(chatId)}/media-jobs`;
    let directory;
    try { directory = await fs.opendir(await this.sandbox.resolveSafePath(relative)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { jobs: [], next: "" };
      throw error;
    }
    const names: string[] = [];
    for await (const entry of directory) {
      if (!entry.isFile() || !/^\d+-[a-f0-9]{24}\.json$/.test(entry.name) || entry.name <= after) continue;
      names.push(entry.name);
      names.sort();
      if (names.length > limit) names.pop();
    }
    const jobs: ArchiveMediaJob[] = [];
    for (const name of names) {
      const job = await this.read<ArchiveMediaJob | null>(`${relative}/${name}`, null);
      if (job) jobs.push(job);
    }
    return { jobs, next: names.length === limit ? names.at(-1)! : "" };
  }

  public async savedMediaExists(job: ArchiveMediaJob): Promise<boolean> {
    if (!job.path || job.bytes === undefined) return false;
    // Never follow a persisted pointer to another account/group.
    const expected = `${this.group(job.chatId)}/media/${job.id}.bin`;
    if (job.path !== expected) throw new Error("ARCHIVE_MEDIA_SCOPE_MISMATCH");
    try { return (await fs.stat(await this.sandbox.resolveSafePath(expected))).size === job.bytes; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  public async saveMedia(job: ArchiveMediaJob, chunks: AsyncIterable<Buffer>, maxBytes: number,
    signal: AbortSignal, stillAllowed: () => boolean): Promise<{ path: string; bytes: number; sha256: string }> {
    if (!/^\d+-[a-f0-9]{24}$/.test(job.id)) throw new Error("ARCHIVE_INVALID_MEDIA_JOB");
    const relative = `${this.group(job.chatId)}/media/${job.id}.bin`;
    await this.sandbox.makeDir(path.posix.dirname(relative));
    // The account writer lock makes this deterministic path exclusive. Restart truncates
    // an incomplete transfer instead of accumulating orphaned UUID files after crashes.
    const temp = await this.sandbox.resolveSafePath(`${relative}.part`);
    const file = await fs.open(temp, "w", 0o600);
    let bytes = 0;
    const hash = createHash("sha256");
    try {
      for await (const chunk of chunks) {
        signal.throwIfAborted();
        if (!stillAllowed()) throw new Error("ARCHIVE_GROUP_DENIED");
        if (bytes + chunk.length > maxBytes) throw new Error("ARCHIVE_MEDIA_BUDGET");
        await this.ensureSpace(chunk.length);
        await file.writeFile(chunk);
        hash.update(chunk);
        bytes += chunk.length;
      }
      signal.throwIfAborted();
      if (!stillAllowed()) throw new Error("ARCHIVE_GROUP_DENIED");
      if (!bytes || (job.media.sizeBytes !== undefined && bytes !== job.media.sizeBytes)) {
        throw new Error("ARCHIVE_MEDIA_INCOMPLETE");
      }
      await file.sync();
      await file.close();
      await fs.rename(temp, await this.sandbox.resolveSafePath(relative));
      return { path: relative, bytes, sha256: hash.digest("hex") };
    } catch (error) {
      await file.close().catch(() => undefined);
      await fs.unlink(temp).catch(() => undefined);
      throw error;
    }
  }
}
