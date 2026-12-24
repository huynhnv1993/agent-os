import { MemberAccountReads } from "./member-account-read.js";

export interface MemberIdentity { userId: number; displayName: string; username: string | null; deleted?: true; stale?: true }
export interface MemberIdentityScope { account: string; chatId: number; messageId?: number }
export type MemberIdentitySource = (userId: number, scope: MemberIdentityScope, signal: AbortSignal) => Promise<MemberIdentity | null>;

/** Telegram metadata only; callers must establish scoped sender evidence first. */
export class MemberIdentityReader {
  private readonly accountReads = new MemberAccountReads();
  private readonly cache = new Map<string, { until: number; value: MemberIdentity }>();
  private readonly pending = new Map<string, Promise<MemberIdentity | null>>();
  private readonly queue: Array<() => void> = [];
  private active = 0;
  private retryAt = 0;
  constructor(private readonly token: string, private readonly fetcher: typeof fetch = fetch,
    private readonly accountSource?: MemberIdentitySource) {}
  public async read(userId: number, scope?: MemberIdentityScope): Promise<MemberIdentity | null> {
    if ((!this.token && !this.accountSource) || !Number.isSafeInteger(userId) || userId <= 0) return null;
    const key = `${scope?.account ?? "bot"}:${scope?.chatId ?? ""}:${userId}`;
    const cached = this.cache.get(key);
    if (cached && cached.until > Date.now()) return cached.value;
    const pending = this.pending.get(key); if (pending) return pending;
    const stale = cached ? { ...cached.value, stale: true as const } : null;
    if (this.queue.length >= 64) return stale;
    const work = this.enqueue(userId, scope).catch(() => null).then(value => {
      if (!value) return stale;
      this.cache.delete(key);
      if (this.cache.size >= 512) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { until: Date.now() + 10 * 60000, value });
      return value;
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, work); return work;
  }
  private enqueue(userId: number, scope: MemberIdentityScope | undefined): Promise<MemberIdentity | null> {
    const deadline = AbortSignal.timeout(45000);
    return new Promise((resolve, reject) => {
      const expired = () => resolve(null);
      deadline.addEventListener("abort", expired, { once: true });
      const start = () => {
        if (deadline.aborted) { deadline.removeEventListener("abort", expired); this.queue.shift()?.(); return; }
        this.active++;
        const signal = AbortSignal.any([deadline, AbortSignal.timeout(12000)]);
        void this.loadSources(userId, scope, signal).then(resolve, reject).finally(() => {
          deadline.removeEventListener("abort", expired);
          this.active--; this.queue.shift()?.();
        });
      };
      if (this.active < 4) start(); else this.queue.push(start);
    });
  }
  private async loadSources(userId: number, scope: MemberIdentityScope | undefined, signal: AbortSignal): Promise<MemberIdentity | null> {
    const account = this.accountSource;
    if (account && scope) {
      try {
        const value = await this.accountReads.run(child => account(userId, scope, child), signal, !!this.token && Date.now() >= this.retryAt);
        signal.throwIfAborted();
        if (value?.userId === userId && value.displayName) return value;
      } catch { /* The bot or a previously known name may still be available. */ }
    }
    signal.throwIfAborted();
    if (!this.token || Date.now() < this.retryAt) return null;
    return this.loadBot(userId, signal);
  }
  private async loadBot(userId: number, signal: AbortSignal): Promise<MemberIdentity | null> {
    const response = await this.fetcher(`https://api.telegram.org/bot${this.token}/getChat`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: userId }),
      redirect: "error", signal,
    });
    if (response.status === 429) this.retryAt = Date.now() + 60000;
    if (!response.ok || !response.body || Number(response.headers.get("content-length") ?? 0) > 65536) {
      await response.body?.cancel(); return null;
    }
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    try {
      while (true) {
        const next = await reader.read(); if (next.done) break;
        size += next.value.length; if (size > 65536) return null;
        chunks.push(next.value);
      }
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      ok?: boolean; result?: { id?: number; type?: string; first_name?: string; last_name?: string; username?: string };
    };
    const user = data.result;
    if (!data.ok || user?.id !== userId || user.type !== "private") return null;
    const clean = (value: unknown) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 128) : "";
    const username = clean(user.username) || null;
    const name = [clean(user.first_name), clean(user.last_name)].filter(Boolean).join(" ");
    return name || username ? { userId, displayName: name || `@${username}`, username } : null;
  }
}
