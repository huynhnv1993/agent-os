import fs from "node:fs/promises";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { ArchiveGroup } from "../storage/account-archive-types.js";
import type { ArchivedVersion } from "../storage/account-archive-store.js";

export interface ArchiveMemberRef { account: string; chatId: number; base: string }
export interface ArchiveMemberEvidence {
  count: number; firstAt: string; lastAt: string; messageId: number;
  daily?: Record<string, number>; undated?: number;
}

/** Read-only sender evidence. No inferred identity, persisted index or model calls. */
export class ArchiveMemberReader {
  private readonly proofs = new Map<string, number>();
  constructor(private readonly sandbox: SandboxFs) {}

  private async json<T>(relative: string): Promise<T | null> {
    try {
      const file = await this.sandbox.resolveSafePath(relative);
      if ((await fs.stat(file)).size > 8 * 1048576) throw new Error("ARCHIVE_MEMBER_RECORD_LIMIT");
      return JSON.parse(await fs.readFile(file, "utf8")) as T;
    } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  }
  public async group(ref: ArchiveMemberRef): Promise<ArchiveGroup | null> {
    if (ref.account === "bot") return null;
    const group = await this.json<ArchiveGroup>(`${ref.base}/group.json`);
    return group?.chatId === ref.chatId ? group : null;
  }
  private async message(ref: ArchiveMemberRef, id: number) {
    if (await this.sandbox.exists(`${ref.base}/messages/${id}/deleted.json`)) return null;
    const row = await this.json<ArchivedVersion>(`${ref.base}/messages/${id}/current.json`);
    if (!row || row.message?.chatId !== ref.chatId || row.message.messageId !== id || row.message.media?.protected
      || !/^[1-9]\d*$/.test(row.message.senderId ?? "") || !Number.isSafeInteger(Number(row.message.senderId))) return null;
    return row.message;
  }
  public async scan(ref: ArchiveMemberRef, budget = { remaining: 5000 }, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const group = await this.group(ref);
    const members = new Map<number, ArchiveMemberEvidence>();
    let scanned = 0, unreadable = 0;
    if (!group || group.protected) return { group, members, scanned, unreadable, limited: false };
    let names: string[];
    try { names = await fs.readdir(await this.sandbox.resolveSafePath(`${ref.base}/messages`)); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") names = []; else throw e; }
    const ids = names.filter(n => /^[1-9]\d*$/.test(n)).map(Number).filter(Number.isSafeInteger).sort((a,b)=>b-a);
    const selected = ids.slice(0, Math.min(5000, budget.remaining));
    budget.remaining -= selected.length;
    for (let offset = 0; offset < selected.length; offset += 16) {
      signal?.throwIfAborted();
      await Promise.all(selected.slice(offset, offset + 16).map(async id => {
        scanned++;
        try {
          const message = await this.message(ref, id); if (!message) return;
          const userId = Number(message.senderId);
          const at = Number.isFinite(Date.parse(message.date)) ? message.date : "";
          const previous = members.get(userId);
          const daily = previous?.daily ?? {};
          // Calendar dates use the admin's displayed timezone, UTC+07:00.
          if (at) { const day = new Date(Date.parse(at) + 7 * 3600000).toISOString().slice(0, 10); daily[day] = (daily[day] ?? 0) + 1; }
          members.set(userId, { count: (previous?.count ?? 0) + 1,
            daily, undated: (previous?.undated ?? 0) + (at ? 0 : 1),
            firstAt: previous?.firstAt && (!at || previous.firstAt < at) ? previous.firstAt : at,
            lastAt: previous?.lastAt && previous.lastAt > at ? previous.lastAt : at,
            messageId: Math.max(previous?.messageId ?? 0, id) });
        } catch { unreadable++; }
      }));
    }
    signal?.throwIfAborted();
    for (const [userId, evidence] of members) {
      const key = `${ref.account}:${ref.chatId}:${userId}`;
      this.proofs.delete(key);
      if (this.proofs.size >= 10000) this.proofs.delete(this.proofs.keys().next().value!);
      this.proofs.set(key, evidence.messageId);
    }
    return { group, members, scanned, unreadable, limited: selected.length < ids.length };
  }
  public async hasMember(ref: ArchiveMemberRef, userId: number, signal?: AbortSignal): Promise<boolean> {
    return await this.sourceMessageId(ref, userId, signal) !== null;
  }
  public async sourceMessageId(ref: ArchiveMemberRef, userId: number, signal?: AbortSignal): Promise<number | null> {
    signal?.throwIfAborted();
    const group = await this.group(ref);
    if (!group || group.protected) return null;
    const key = `${ref.account}:${ref.chatId}:${userId}`;
    const id = this.proofs.get(key);
    if (id && (await this.message(ref, id))?.senderId === String(userId)) return id;
    this.proofs.delete(key);
    return (await this.scan(ref, undefined, signal)).members.get(userId)?.messageId ?? null;
  }
}
