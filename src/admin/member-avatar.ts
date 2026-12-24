import { MemberAccountReads } from "./member-account-read.js";

export interface MemberAvatar { body: Buffer; mime: string }
export interface MemberAvatarScope { account: string; chatId: number; messageId?: number }
export type MemberAvatarSource = (userId: number, scope: MemberAvatarScope, signal: AbortSignal) => Promise<Buffer | null>;
export class MemberAvatarUnavailableError extends Error {}

export function memberAvatarImage(body: Buffer): MemberAvatar | null {
  if (!body.length || body.length > 512 * 1024) return null;
  const mime = body.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? "image/jpeg"
    : body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png"
      : body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP" ? "image/webp" : null;
  return mime ? { body, mime } : null;
}

/** Owner-console reads only. Never return a Telegram token or remote file URL. */
export class MemberAvatarReader {
  private readonly accountReads = new MemberAccountReads();
  private readonly cache = new Map<string, { expires: number; value: MemberAvatar | null }>();
  private readonly pending = new Map<string, Promise<MemberAvatar | null>>();
  private readonly queue: Array<() => void> = [];
  private active = 0;
  private retryAt = 0;

  constructor(private readonly token: string, private readonly fetcher: typeof fetch = fetch,
    private readonly accountSource?: MemberAvatarSource) {}

  async read(userId: number, scope?: MemberAvatarScope): Promise<MemberAvatar | null> {
    if ((!this.token && !this.accountSource) || !Number.isSafeInteger(userId) || userId <= 0) return null;
    const key = `${scope?.account ?? "bot"}:${scope?.chatId ?? ""}:${userId}`;
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.queue.length >= 64) throw new MemberAvatarUnavailableError("Avatar queue is busy");
    const deadline = AbortSignal.timeout(45000);
    const work = this.enqueue(userId, scope, deadline).then(value => {
      this.cache.delete(key);
      if (this.cache.size >= 64) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { expires: Date.now() + (value ? 15 * 60000 : 10000), value });
      return value;
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, work);
    return work;
  }

  private enqueue(userId: number, scope: MemberAvatarScope | undefined, deadline: AbortSignal): Promise<MemberAvatar | null> {
    return new Promise((resolve, reject) => {
      const expired = () => reject(new MemberAvatarUnavailableError("Avatar request timed out"));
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

  private async loadSources(userId: number, scope: MemberAvatarScope | undefined, signal: AbortSignal): Promise<MemberAvatar | null> {
    let unavailable = false;
    const account = this.accountSource;
    if (account && scope) {
      try {
        const body = await this.accountReads.run(child => account(userId, scope, child), signal, !!this.token && Date.now() >= this.retryAt);
        signal.throwIfAborted();
        if (body) { const image = memberAvatarImage(body); if (image) return image; unavailable = true; }
      } catch { unavailable = true; }
    }
    if (this.token && Date.now() >= this.retryAt && !signal.aborted) {
      try { const image = await this.loadBot(userId, signal); if (image) return image; }
      catch { unavailable = true; }
    } else if (this.token) unavailable = true;
    if (unavailable || signal.aborted) throw new MemberAvatarUnavailableError("Avatar source is temporarily unavailable");
    return null;
  }

  private async loadBot(userId: number, signal: AbortSignal): Promise<MemberAvatar | null> {
    const read = async (response: Response, limit: number) => {
      if (!response.ok || !response.body) {
        await response.body?.cancel(); throw new Error("AVATAR_UNAVAILABLE");
      }
      if (Number(response.headers.get("content-length") ?? 0) > limit) {
        await response.body.cancel().catch(() => undefined);
        return null;
      }
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) {
          const next = await reader.read(); if (next.done) break;
          size += next.value.length;
          if (size > limit) return null;
          chunks.push(next.value);
        }
        return Buffer.concat(chunks);
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    };
    const call = async (method: string, body: Record<string, unknown>) => {
      const response = await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal, redirect: "error",
      });
      if (response.status === 429) this.retryAt = Date.now() + 60000;
      const payload = await read(response, 128 * 1024);
      if (!payload) throw new Error("AVATAR_UNAVAILABLE");
      const data = JSON.parse(payload.toString("utf8")) as {
        ok?: boolean; result?: { photos?: Array<Array<{ file_id?: string }>>; file_path?: string; file_size?: number };
      };
      if (!data.ok || !data.result) throw new Error("AVATAR_UNAVAILABLE");
      return data.result;
    };
    const photos = await call("getUserProfilePhotos", { user_id: userId, limit: 1 });
    const fileId = photos.photos?.[0]?.[0]?.file_id;
    if (typeof fileId !== "string") return null;
    const file = await call("getFile", { file_id: fileId });
    if (typeof file.file_path !== "string" || !/^[a-zA-Z0-9_/-]+\.(jpg|jpeg|png|webp)$/.test(file.file_path)
      || file.file_path.split("/").some(part => part === "..") || (file.file_size ?? 0) > 512 * 1024) return null;
    const response = await this.fetcher(`https://api.telegram.org/file/bot${this.token}/${file.file_path}`, { signal, redirect: "error" });
    const body = await read(response, 512 * 1024);
    return body ? memberAvatarImage(body) : null;
  }
}
