import { afterEach, describe, expect, it, vi } from "vitest";
import { MemberAvatarReader, MemberAvatarUnavailableError } from "../src/admin/member-avatar.js";
import { MemberIdentityReader } from "../src/admin/member-identity.js";
import { MtprotoReadOnlyObserver } from "../src/telegram/mtproto-observer.js";
import { TelegramClient } from "telegram";
import { BotBridgeGuard } from "../src/security/bot-bridge-guard.js";

const scope = { account: "91", chatId: -1001, messageId: 10 };
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const latePhoto = Buffer.concat([png, Buffer.from("late")]);

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("member lookups during a connection failure", () => {
  it("keeps real account calls bounded, frees the admin queue for Bot API and ignores late photos", async () => {
    vi.useFakeTimers();
    let finish!: (value: Buffer) => void;
    const stalled = new Promise<Buffer>(resolve => { finish = resolve; });
    const source = vi.fn(async (_id: number, _scope: unknown, _signal: AbortSignal) => stalled);
    const bot = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("getUserProfilePhotos")) return Response.json({ ok: true, result: { photos: [[{ file_id: "fixture" }]] } });
      if (String(url).endsWith("getFile")) return Response.json({ ok: true, result: { file_path: "photos/fixture.png" } });
      return new Response(png);
    });
    const reader = new MemberAvatarReader("fixture", bot, source);
    const reads = Array.from({ length: 10 }, (_, i) => reader.read(i + 1, scope));
    await vi.advanceTimersByTimeAsync(4500);
    expect(bot).toHaveBeenCalledTimes(30);
    expect(source).toHaveBeenCalledTimes(4);
    expect(source.mock.calls.every(([, , signal]) => signal.aborted)).toBe(true);
    expect(await Promise.all(reads)).toEqual(Array(10).fill({ body: png, mime: "image/png" }));
    finish(latePhoto);
    await vi.advanceTimersByTimeAsync(0);
    expect(await reader.read(1, scope)).toEqual({ body: png, mime: "image/png" });
    expect(await reader.read(11, scope)).toEqual({ body: latePhoto, mime: "image/png" });
  });

  it("distinguishes a stalled account without a fallback from an absent photo and can retry", async () => {
    vi.useFakeTimers();
    const source = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(png);
    const reader = new MemberAvatarReader("", undefined, source);
    const result = vi.fn();
    void reader.read(7, scope).catch(result);
    await vi.advanceTimersByTimeAsync(12000);
    expect(result).toHaveBeenCalledWith(expect.any(MemberAvatarUnavailableError));
    expect(await reader.read(7, scope)).toEqual({ body: png, mime: "image/png" });
  });

  it("still resolves names with an independent fallback budget", async () => {
    vi.useFakeTimers();
    const source = vi.fn(() => new Promise<never>(() => {}));
    const bot = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const id = JSON.parse(String(init?.body)).chat_id;
      return Response.json({ ok: true, result: { id, type: "private", first_name: "Member " + id } });
    });
    const reader = new MemberIdentityReader("fixture", bot, source);
    const reads = Array.from({ length: 8 }, (_, i) => reader.read(i + 1, scope));
    await vi.advanceTimersByTimeAsync(4500);
    expect(bot).toHaveBeenCalledTimes(8);
    expect(source).toHaveBeenCalledTimes(4);
    expect(bot.mock.calls.every(([, init]) => !init?.signal?.aborted)).toBe(true);
    expect(await Promise.all(reads)).toEqual(reads.map((_, i) => ({ userId: i + 1, displayName: "Member " + (i + 1), username: null })));
  });

  it("reuses the observer after library retries stop, never races a reconnect and stops the timer", async () => {
    vi.useFakeTimers();
    const observer = new MtprotoReadOnlyObserver({ apiId: 1, apiHash: "fixture", sessionString: "",
      guard: new BotBridgeGuard({ mode: "observe_only", watchedBotUsernames: new Set(), maxConsecutiveBotReplies: 0, botCooldownMs: 1000 }),
      isGroupAllowed: () => true, onExternalBotMessage: async () => undefined });
    const sender = { isConnecting: false, isReconnecting: false };
    let connected = true;
    const resume = Promise.withResolvers<boolean>();
    const connect = vi.spyOn(TelegramClient.prototype, "connect").mockImplementationOnce(async function(this: TelegramClient) {
      Object.defineProperty(this, "connected", { get: () => connected });
      Object.assign(this, { _sender: sender });
      return true;
    }).mockImplementation(() => resume.promise);
    const handler = vi.spyOn(TelegramClient.prototype, "addEventHandler").mockImplementation(() => undefined);
    vi.spyOn(TelegramClient.prototype, "checkAuthorization").mockResolvedValue(true);
    vi.spyOn(TelegramClient.prototype, "disconnect").mockResolvedValue(undefined);
    await observer.start();
    connected = false;
    sender.isReconnecting = true;
    await vi.advanceTimersByTimeAsync(31000);
    expect(connect).toHaveBeenCalledTimes(1);
    sender.isReconnecting = false;
    await vi.advanceTimersByTimeAsync(92000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.contexts[0]).toBe(connect.mock.contexts[1]);
    expect(handler).toHaveBeenCalledTimes(1);
    connected = true;
    resume.resolve(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(observer.isRunning).toBe(true);
    await observer.stop();
    connected = false;
    await vi.advanceTimersByTimeAsync(60000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(observer.isRunning).toBe(false);
  });

  it("reports disconnection and skips the disconnected account before making RPC calls", async () => {
    const observer = new MtprotoReadOnlyObserver({ apiId: 1, apiHash: "fixture", sessionString: "",
      guard: new BotBridgeGuard({ mode: "observe_only", watchedBotUsernames: new Set(), maxConsecutiveBotReplies: 0, botCooldownMs: 1000 }),
      isGroupAllowed: () => true, onExternalBotMessage: async () => undefined });
    const client = { connected: false, getMe: vi.fn() };
    Object.assign(observer, { running: true, client });
    expect(observer.isRunning).toBe(false);
    const signal = new AbortController().signal;
    await expect(observer.readMemberAvatar(7, scope, signal)).rejects.toThrow();
    await expect(observer.readMemberIdentity(7, scope, signal)).rejects.toThrow();
    expect(client.getMe).not.toHaveBeenCalled();
    client.connected = true;
    expect(observer.isRunning).toBe(true);
  });
});
