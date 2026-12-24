import { Api, type TelegramClient } from "telegram";
import bigInt from "big-integer";
import { describe, expect, it, vi } from "vitest";
import { NewMessage } from "telegram/events/index.js";
import { EditedMessage } from "telegram/events/EditedMessage.js";
import { DeletedMessage } from "telegram/events/DeletedMessage.js";
import { TelegramAccountArchiveSource, archiveMessage } from "../src/telegram/account-archive-source.js";
import { MtprotoReadOnlyObserver } from "../src/telegram/mtproto-observer.js";
import { BotBridgeGuard } from "../src/security/bot-bridge-guard.js";
import { loadConfig } from "../src/config/env.js";
import { loadAccountArchiveConfig } from "../src/config/account-archive.js";
import type { ArchiveEvent } from "../src/storage/account-archive-types.js";

const group = { chatId: -100123, title: "supergroup", protected: false };
function telegramMessage() {
  return new Api.Message({ id: 10, peerId: new Api.PeerChannel({ channelId: bigInt(123) }),
    fromId: new Api.PeerUser({ userId: bigInt(44) }), date: 1797292800, out: true,
    message: "  nguyên văn\n", replyTo: new Api.MessageReplyHeader({ replyToMsgId: 5, replyToTopId: 2, forumTopic: true }) });
}
function clientFixture() {
  const handlers: { callback: (event: unknown) => void; builder: unknown }[] = [];
  const client = {
    getMe: vi.fn(async () => new Api.User({ id: bigInt(456) })),
    iterDialogs: async function* () {
      yield { id: bigInt(-100123), isGroup: true, title: "supergroup", entity: new Api.Channel({ id: bigInt(123), title: "supergroup", megagroup: true }) };
      yield { id: bigInt(-7), isGroup: true, entity: new Api.Chat({ id: bigInt(7), title: "basic" }) };
      yield { id: bigInt(-1009), isGroup: false, entity: new Api.Channel({ id: bigInt(9), title: "broadcast", broadcast: true }) };
      yield { id: bigInt(12), isGroup: false, entity: new Api.User({ id: bigInt(12) }) };
      yield { id: bigInt(-1008), isGroup: true, entity: new Api.Channel({ id: bigInt(8), title: "left", megagroup: true, left: true }) };
    },
    getMessages: vi.fn(async () => [telegramMessage()]),
    addEventHandler: (callback: (event: unknown) => void, builder: unknown) => { handlers.push({ callback, builder }); },
    removeEventHandler: vi.fn(),
  };
  return { client, handlers, source: new TelegramAccountArchiveSource(client as unknown as TelegramClient, id => id !== -7) };
}

describe("MTProto account archive adapter", () => {
  it("finishes an empty exclusive catch-up interval without invoking the broken GramJS iterator", async () => {
    const { source, client } = clientFixture(); await source.groups();
    client.getMessages.mockRejectedValue(new Error("Request not set yet"));
    for (const offsetId of [831, 832, 833]) {
      expect(await source.history(group.chatId, { offsetId, minId: 832, limit: 100 })).toEqual([]);
    }
    expect(client.getMessages).not.toHaveBeenCalled();
    client.getMessages.mockResolvedValue([telegramMessage()]);
    expect(await source.history(group.chatId, { offsetId: 0, minId: 832, limit: 100 })).toHaveLength(1);
    expect(await source.history(group.chatId, { offsetId: 834, minId: 832, limit: 100 })).toHaveLength(1);
    expect(client.getMessages).toHaveBeenCalledTimes(2);
    await expect(source.history(-7, { offsetId: 833, minId: 832, limit: 100 })).rejects.toThrow("ARCHIVE_GROUP_DENIED");
  });
  it("discovers joined groups independent of bot membership, excluding DMs, broadcasts, left and denied groups", async () => {
    const { source, client } = clientFixture();
    expect(await source.accountId()).toBe("456");
    expect(await source.groups()).toEqual([group]);
    await expect(source.history(-7, { offsetId: 0, minId: 0, limit: 10 })).rejects.toThrow("ARCHIVE_GROUP_DENIED");
    expect(client.getMessages).not.toHaveBeenCalled();
  });

  it("retains full protocol data and listens to own outgoing messages, edits and scoped deletions", async () => {
    const { source, handlers, client } = clientFixture(); await source.groups();
    const events: ArchiveEvent[] = [];
    const stop = source.subscribe(e => events.push(e));
    const incoming = handlers.find(h => h.builder instanceof NewMessage && !(h.builder instanceof EditedMessage))!;
    expect((incoming.builder as NewMessage).incoming).not.toBe(true);
    incoming.callback({ message: telegramMessage() });
    handlers.find(h => h.builder instanceof EditedMessage)!.callback({ message: telegramMessage() });
    const deletion = handlers.find(h => h.builder instanceof DeletedMessage)!;
    deletion.callback({ peer: new Api.PeerChannel({ channelId: bigInt(123) }), deletedIds: [10] });
    deletion.callback({ deletedIds: [11] });
    expect(events.map(e => e.kind)).toEqual(["message", "message", "delete", "unscoped-delete"]);
    expect(events[0]).toMatchObject({ message: { text: "  nguyên văn\n", outgoing: true, senderId: "44",
      topicId: 2, replyToMessageId: 5, raw: { className: "Message", message: "  nguyên văn\n" } } });
    stop(); expect(client.removeEventHandler).toHaveBeenCalledTimes(3);
  });

  it("preserves service events retrieved from history and does not serialize a client session", () => {
    const service = new Api.MessageService({ id: 12, peerId: new Api.PeerChat({ chatId: bigInt(5) }),
      date: 1797292800, action: new Api.MessageActionChatEditTitle({ title: "renamed" }) });
    const record = archiveMessage(service as unknown as Api.Message, { chatId: -5, title: "basic", protected: false });
    expect(record).toMatchObject({ messageId: 12, text: "", raw: { className: "MessageService", action: { title: "renamed" } } });
    expect(JSON.stringify(record)).not.toContain("session");
  });

  it("refuses replacement/protected media before opening a download iterator", async () => {
    const { source, client } = clientFixture(); await source.groups();
    const m = telegramMessage();
    m.media = new Api.MessageMediaDocument({ document: new Api.Document({ id: bigInt(900), accessHash: bigInt(1),
      fileReference: Buffer.from("ref"), date: 0, mimeType: "text/plain", size: bigInt(6), dcId: 1, attributes: [] }) });
    client.getMessages.mockResolvedValue([m]);
    const signal = new AbortController().signal;
    await expect(source.media(group.chatId, 10, "document:899", signal)[Symbol.asyncIterator]().next()).rejects.toThrow("ARCHIVE_MEDIA_CHANGED");
    m.noforwards = true;
    await expect(source.media(group.chatId, 10, "document:900", signal)[Symbol.asyncIterator]().next()).rejects.toThrow("ARCHIVE_MEDIA_PROTECTED");
  });

  it("closes the Telegram chunk iterator when a stream is cancelled", async () => {
    const { source, client } = clientFixture(); await source.groups();
    const m = telegramMessage();
    m.media = new Api.MessageMediaDocument({ document: new Api.Document({ id: bigInt(900), accessHash: bigInt(1),
      fileReference: Buffer.from("ref"), date: 0, mimeType: "text/plain", size: bigInt(6), dcId: 1, attributes: [] }) });
    client.getMessages.mockResolvedValue([m]);
    const close = vi.fn(async () => undefined);
    const chunks = { close, async *[Symbol.asyncIterator]() { yield Buffer.from("abc"); yield Buffer.from("def"); } };
    Object.assign(client, { iterDownload: vi.fn(() => chunks) });
    const abort = new AbortController();
    const iterator = source.media(group.chatId, 10, "document:900", abort.signal)[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({ value: Buffer.from("abc"), done: false });
    abort.abort();
    await expect(iterator.next()).rejects.toThrow();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("reports malformed live payloads and preserves unavailable photo metadata without crashing", async () => {
    const { source, handlers } = clientFixture(); await source.groups();
    const events: ArchiveEvent[] = []; source.subscribe(e => events.push(e));
    const m = telegramMessage();
    Object.assign(m, { toJSON: () => { throw new Error("fixture invalid TL"); } });
    handlers[0]!.callback({ message: m });
    expect(events).toEqual([{ kind: "source-error" }]);
    const photoMessage = telegramMessage();
    photoMessage.media = new Api.MessageMediaPhoto({ photo: new Api.Photo({ id: bigInt(900), accessHash: bigInt(1),
      fileReference: Buffer.from("ref"), date: 0, dcId: 1, sizes: [] }) });
    expect(archiveMessage(photoMessage, group).media).toMatchObject({ kind: "photo", downloadable: false });
  });
});

describe("legacy observer policy boundaries", () => {
  it("denies every direct history/media API before making Telegram calls", async () => {
    const observer = new MtprotoReadOnlyObserver({ apiId: 1, apiHash: "fixture", sessionString: "",
      guard: new BotBridgeGuard({ mode: "observe_only", watchedBotUsernames: new Set(), maxConsecutiveBotReplies: 0, botCooldownMs: 1000 }),
      isGroupAllowed: () => false, onExternalBotMessage: async () => undefined });
    for (const fetch of [() => observer.fetchRecentGroupPhotos(-1), () => observer.fetchRecentGroupMessages(-1),
      () => observer.fetchGroupHistoryPaginated(-1), () => observer.fetchGroupMediaPaginated(-1),
      () => observer.downloadGroupMessageMedia(-1, 1), () => observer.downloadGroupMessagePhoto(-1, 1)]) {
      await expect(fetch()).rejects.toThrow(/disabled/);
    }
  });

  it("rechecks policy when a previously returned media callback is invoked", async () => {
    let allowed = true;
    const observer = new MtprotoReadOnlyObserver({ apiId: 1, apiHash: "fixture", sessionString: "",
      guard: new BotBridgeGuard({ mode: "observe_only", watchedBotUsernames: new Set(), maxConsecutiveBotReplies: 0, botCooldownMs: 1000 }),
      isGroupAllowed: () => allowed, onExternalBotMessage: async () => undefined });
    const download = vi.fn();
    Object.assign(observer, { running: true, client: { getInputEntity: vi.fn(async () => "group"),
      getMessages: vi.fn(async () => [{ id: 1, photo: {}, date: 1, message: "x", getSender: async () => null }]), downloadMedia: download } });
    const photos = await observer.fetchRecentGroupPhotos(-1);
    allowed = false;
    await expect(photos[0]!.download()).rejects.toThrow(/disabled/);
    expect(download).not.toHaveBeenCalled();
  });
});

describe("archive activation configuration", () => {
  it("defaults off and refuses invalid budgets or activation without MTProto", () => {
    expect(loadAccountArchiveConfig({}).enabled).toBe(false);
    expect(() => loadAccountArchiveConfig({ ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE: "10" })).toThrow(/must be/);
    expect(() => loadAccountArchiveConfig({ ACCOUNT_ARCHIVE_PAGES_PER_GROUP: "1" })).toThrow();
    expect(() => loadConfig({ TELEGRAM_BOT_TOKEN: "fixture:token", ACCOUNT_ARCHIVE_ENABLED: "true" })).toThrow(/MTPROTO/);
    const config = loadConfig({ TELEGRAM_BOT_TOKEN: "fixture:token", ACCOUNT_ARCHIVE_ENABLED: "true", MTPROTO_ENABLED: "true",
      TELEGRAM_API_ID: "1", TELEGRAM_API_HASH: "fixture", TELEGRAM_SESSION_STRING: "fixture", DISABLED_GROUP_IDS: "-1005900104310" });
    expect(config.accountArchive?.enabled).toBe(true);
    expect(config.disabledGroupIds?.has(-1005900104310)).toBe(true);
  });
});
