import { Api, TelegramClient } from "telegram";
import { NewMessage, type NewMessageEvent } from "telegram/events/index.js";
import { LogLevel } from "telegram/extensions/Logger.js";
import { StringSession } from "telegram/sessions/index.js";
import type { BotBridgeGuard } from "../security/bot-bridge-guard.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { AccountArchiveConfig } from "../config/account-archive.js";
import { AccountArchiveService } from "../storage/account-archive-service.js";
import { TelegramAccountArchiveSource } from "./account-archive-source.js";
import { readTelegramMemberAvatar } from "./member-avatar.js";
import type { MemberAvatarScope } from "../admin/member-avatar.js";
import { readTelegramMemberIdentity } from "./member-identity.js";
import type { MemberIdentity, MemberIdentityScope } from "../admin/member-identity.js";

export interface ObservedExternalBotMessage {
  chatId: number;
  chatTitle: string | undefined;
  messageId: number;
  topicId?: number | undefined;
  replyToMessageId?: number | undefined;
  createdAt?: string | undefined;
  botUserId: number;
  botUsername: string;
  botDisplayName: string;
  text: string;
}

export interface HistoricalGroupPhotoItem {
  messageId: number;
  topicId?: number | undefined;
  replyToMessageId?: number | undefined;
  senderUserId: number;
  senderName: string;
  caption: string;
  createdAt: string;
  download: () => Promise<Buffer | null>;
}

export interface HistoricalGroupTextMessage {
  messageId: number;
  topicId?: number | undefined;
  replyToMessageId?: number | undefined;
  senderUserId: number;
  senderName: string;
  isBot: boolean;
  text: string;
  mediaKind?: "photo" | "video" | "document" | "voice" | "audio" | "gif" | "sticker" | undefined;
  createdAt: string;
}

export type MtprotoMediaFilterKind = "all" | "photo" | "video" | "doc" | "voice" | "gif";

export interface HistoricalGroupMediaItem {
  messageId: number;
  topicId?: number | undefined;
  replyToMessageId?: number | undefined;
  senderUserId: number;
  senderName: string;
  mediaKind: "photo" | "video" | "document" | "voice" | "audio" | "gif" | "sticker";
  fileName: string;
  mimeType?: string | undefined;
  sizeBytes?: number | undefined;
  caption: string;
  createdAt: string;
  download: () => Promise<Buffer | null>;
}

export interface PaginatedGroupHistoryResult {
  messages: HistoricalGroupTextMessage[];
  pagesFetched: number;
  rawScanned: number;
  nextOffsetId: number | undefined;
  hasMore: boolean;
  reachedCutoff: boolean;
}

export interface PaginatedGroupMediaResult {
  items: HistoricalGroupMediaItem[];
  pagesFetched: number;
  rawScanned: number;
  nextOffsetId: number | undefined;
  hasMore: boolean;
}

export interface ObservedGroupRawMessage {
  chatId: number;
  messageId: number;
  topicId?: number | undefined;
  replyToMessageId?: number | undefined;
  senderUserId: number;
  senderName: string;
  isBot: boolean;
  text: string;
  mediaKind?: "photo" | "video" | "document" | "voice" | "audio" | "gif" | "sticker" | undefined;
  createdAt: string;
}

export interface MtprotoObserverOptions {
  apiId: number;
  apiHash: string;
  sessionString: string;
  guard: BotBridgeGuard;
  isGroupAllowed: (chatId: number) => boolean;
  onExternalBotMessage: (msg: ObservedExternalBotMessage) => Promise<void>;
  onAnyGroupMessage?: ((msg: ObservedGroupRawMessage) => Promise<void>) | undefined;
  archive?: { sandbox: SandboxFs; config: AccountArchiveConfig } | undefined;
}

/** Only Telegram's explicit forum flag establishes a topic boundary. Cross-peer replies are excluded. */
export function mtprotoReplyMetadata(message: Api.Message): { topicId?: number; replyToMessageId?: number } {
  const reply = message.replyTo;
  if (!(reply instanceof Api.MessageReplyHeader) || reply.replyToPeerId) return {};
  return {
    ...(reply.replyToMsgId ? { replyToMessageId: reply.replyToMsgId } : {}),
    ...(reply.forumTopic && (reply.replyToTopId ?? reply.replyToMsgId)
      ? { topicId: (reply.replyToTopId ?? reply.replyToMsgId)! } : {}),
  };
}

function detectMtprotoMediaMeta(msg: Api.Message): {
  mediaKind?: "photo" | "video" | "document" | "voice" | "audio" | "gif" | "sticker" | undefined;
  fileName?: string | undefined;
  mimeType?: string | undefined;
  sizeBytes?: number | undefined;
} {
  if (msg.photo) {
    return {
      mediaKind: "photo",
      fileName: `photo_${msg.id}.jpg`,
      mimeType: "image/jpeg",
    };
  }
  const doc = msg.document;
  if (doc && doc instanceof Api.Document) {
    let mediaKind: "video" | "document" | "voice" | "audio" | "gif" | "sticker" = "document";
    let attrFileName: string | undefined;
    for (const attr of doc.attributes ?? []) {
      if (attr instanceof Api.DocumentAttributeFilename && attr.fileName) {
        attrFileName = attr.fileName;
      } else if (attr instanceof Api.DocumentAttributeSticker) {
        mediaKind = "sticker";
      } else if (attr instanceof Api.DocumentAttributeAnimated) {
        mediaKind = "gif";
      } else if (attr instanceof Api.DocumentAttributeAudio) {
        mediaKind = attr.voice ? "voice" : "audio";
      } else if (attr instanceof Api.DocumentAttributeVideo) {
        if (mediaKind !== "gif") mediaKind = "video";
      }
    }
    if (doc.mimeType === "image/gif") {
      mediaKind = "gif";
    }
    const ext =
      attrFileName && attrFileName.includes(".")
        ? ""
        : mediaKind === "voice"
          ? ".ogg"
          : mediaKind === "audio"
            ? ".mp3"
            : mediaKind === "video" || mediaKind === "gif"
              ? ".mp4"
              : mediaKind === "sticker"
                ? ".webp"
                : "";
    return {
      mediaKind,
      fileName: attrFileName ?? `${mediaKind}_${msg.id}${ext}`,
      mimeType: doc.mimeType,
      sizeBytes: Number(doc.size?.toString?.() ?? 0) || undefined,
    };
  }
  return {};
}

function extractFloodWaitSeconds(err: unknown): number | null {
  const rec = err as { seconds?: number; message?: string; errorMessage?: string } | undefined;
  if (typeof rec?.seconds === "number" && rec.seconds > 0) {
    return Math.min(300, Math.ceil(rec.seconds));
  }
  const msg = rec?.errorMessage ?? rec?.message ?? (err instanceof Error ? err.message : "");
  const m = msg.match(/FLOOD_WAIT_(\d+)/i);
  if (m?.[1]) {
    return Math.min(300, Math.max(1, Number(m[1])));
  }
  return null;
}

/**
 * Converts a Telegram MTProto Peer to a standard Telegram Bot API numeric chat ID.
 * - PeerChannel(id) -> -100<id> (supergroups / channels)
 * - PeerChat(id)    -> -<id>    (basic legacy groups)
 */
export function peerToBotApiChatId(peer: Api.TypePeer | undefined): number | null {
  if (!peer) return null;
  if (peer instanceof Api.PeerChannel) {
    return Number(`-100${peer.channelId.toString()}`);
  }
  if (peer instanceof Api.PeerChat) {
    return -Number(peer.chatId.toString());
  }
  return null;
}

/**
 * 100% READ-ONLY MTProto observer client (GramJS).
 * Listens strictly for group messages sent by whitelisted external bots (e.g. @dndvn_bot)
 * that Telegram Bot API hides from other bots. NEVER sends outbound messages from the
 * observer account.
 */
export class MtprotoReadOnlyObserver {
  private readonly options: MtprotoObserverOptions;
  private client: TelegramClient | null = null;
  private running = false;
  private connectionTimer?: NodeJS.Timeout;
  private connecting = false;
  private archive: AccountArchiveService | undefined;

  constructor(options: MtprotoObserverOptions) {
    this.options = options;
  }

  public get isRunning(): boolean {
    return this.running && this.client?.connected === true && !this.client._sender?.isReconnecting
      && !this.client._isSwitchingDc && !this.connecting;
  }

  // GramJS can exhaust connectionRetries while reconnecting. Its ping loop
  // cannot restart a disconnected sender. Resume the same client and archive.
  private async resumeConnection(client: TelegramClient): Promise<void> {
    if (!this.running || this.client !== client || client.connected || this.connecting
      || client._sender?.isConnecting || client._sender?.isReconnecting || client._isSwitchingDc) return;
    this.connecting = true;
    try {
      await client.connect();
      if (!this.running || this.client !== client) await client.disconnect();
    } catch {
      console.warn("[MtprotoObserver] Kết nối chưa phục hồi, sẽ thử lại.");
    } finally { this.connecting = false; }
  }

  public async readMemberAvatar(userId: number, scope: MemberAvatarScope & { resolveSender?: true }, signal: AbortSignal): Promise<Buffer | null> {
    if (!this.options.isGroupAllowed(scope.chatId)) return null;
    const client = this.client;
    if (!client || !this.isRunning) throw new Error("MTProto chưa kết nối.");
    const image = await readTelegramMemberAvatar(client, userId, scope, signal,
      scope.resolveSender ? this.options.archive?.sandbox : undefined);
    if (!this.isRunning || this.client !== client) throw new Error("MTProto đã ngắt kết nối.");
    return this.options.isGroupAllowed(scope.chatId) ? image : null;
  }

  public async readMemberIdentity(userId: number, scope: MemberIdentityScope, signal: AbortSignal): Promise<MemberIdentity | null> {
    if (!this.options.isGroupAllowed(scope.chatId)) return null;
    const client = this.client;
    if (!client || !this.isRunning) throw new Error("MTProto chưa kết nối.");
    const identity = await readTelegramMemberIdentity(client, userId, scope, signal);
    if (!this.isRunning || this.client !== client) throw new Error("MTProto đã ngắt kết nối.");
    return this.options.isGroupAllowed(scope.chatId) ? identity : null;
  }

  public async start(): Promise<void> {
    if (this.running) return;

    const session = new StringSession(this.options.sessionString);
    const client = new TelegramClient(session, this.options.apiId, this.options.apiHash, {
      connectionRetries: 10,
      reconnectRetries: Number.POSITIVE_INFINITY,
      autoReconnect: true,
      retryDelay: 2_000,
      ...(this.options.archive ? { floodSleepThreshold: 0 } : {}),
    });
    // Suppress GramJS's noisy TCP ping `Error: TIMEOUT` stack traces & reconnect banners;
    // real non-timeout errors are surfaced concisely via `_errorHandler` below.
    client.setLogLevel(LogLevel.NONE);
    client._errorHandler = async (err: Error) => {
      if (err?.message === "TIMEOUT") return;
      console.warn("[MtprotoObserver] Client warning:", err?.message ?? String(err));
    };

    await client.connect();
    if (!client.connected) {
      await client.destroy();
      throw new Error("MTProto chưa kết nối được với Telegram.");
    }
    const authorized = await client.checkAuthorization();
    if (!authorized) {
      await client.disconnect();
      throw new Error(
        "TELEGRAM_SESSION_STRING không hợp lệ hoặc đã hết hạn. Hãy chạy lại `npm run auth:observer`.",
      );
    }

    client.addEventHandler(
      (event: NewMessageEvent) => {
        void this.handleNewMessage(event).catch((err) => {
          console.error("[MtprotoObserver] Event handler error:", err);
        });
      },
      new NewMessage({ incoming: true }),
    );

    if (this.options.archive) {
      const { sandbox, config } = this.options.archive;
      const archive = new AccountArchiveService(new TelegramAccountArchiveSource(client, this.options.isGroupAllowed),
        sandbox, config, this.options.isGroupAllowed);
      try { await archive.start(); }
      catch (error) { await client.disconnect(); throw error; }
      this.archive = archive;
    }
    this.client = client;
    this.running = true;
    this.connectionTimer = setInterval(() => void this.resumeConnection(client), 30_000);
    this.connectionTimer.unref();
    console.log("👁️ MTProto Read-Only Observer is connected and watching external bot messages.");
  }

  public async stop(): Promise<void> {
    this.running = false;
    clearInterval(this.connectionTimer);
    this.archive?.requestStop();
    if (this.client) {
      try {
        await this.client.disconnect();
      } catch {
        // Ignore disconnect errors on shutdown
      }
      this.client = null;
    }
    await this.archive?.stop();
    this.archive = undefined;
  }

  public async pullArchiveGroup(chatId: number, account: string) {
    this.assertGroupAllowed(chatId);
    if (!this.running || !this.client?.connected) throw new Error("MTProto chưa kết nối; chưa thể tải tin và media.");
    if (!this.archive) throw new Error("Kho theo tài khoản chưa được bật.");
    return this.archive.pullGroup(chatId, account);
  }

  private assertGroupAllowed(chatId: number): void {
    if (!this.options.isGroupAllowed(chatId)) throw new Error("MTProto group disabled or not allowed.");
  }

  /**
   * 100% READ-ONLY: Lists recent historical photo messages from a group for `/face backfill`
   * without storing raw photos on disk (ADR-11.9).
   */
  public async fetchRecentGroupPhotos(
    chatId: number,
    limit = 40,
  ): Promise<HistoricalGroupPhotoItem[]> {
    this.assertGroupAllowed(chatId);
    if (!this.client || !this.running) {
      throw new Error("MTProto Read-Only Observer chưa kết nối.");
    }
    const safeLimit = Math.max(1, Math.min(100, limit));
    const entity = await this.client.getInputEntity(chatId);
    const messages = await this.client.getMessages(entity, {
      limit: safeLimit,
      filter: new Api.InputMessagesFilterPhotos(),
    });

    const items: HistoricalGroupPhotoItem[] = [];
    for (const msg of messages) {
      if (!msg || !msg.id || !msg.photo) continue;
      let senderUserId = 0;
      let senderName = "Member";
      try {
        const sender = await msg.getSender();
        if (sender instanceof Api.User) {
          senderUserId = Number(sender.id.toString());
          const fullName = [sender.firstName, sender.lastName].filter(Boolean).join(" ").trim();
          senderName = sender.username ? `@${sender.username}` : fullName || `user:${senderUserId}`;
        }
      } catch {
        // Keep fallback sender metadata
      }
      const createdAt = msg.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString();
      const clientRef = this.client;
      items.push({
        messageId: msg.id,
          ...mtprotoReplyMetadata(msg),
        senderUserId,
        senderName,
        caption: (msg.message ?? "").trim(),
        createdAt,
        download: async () => {
          this.assertGroupAllowed(chatId);
          try {
            const media = await clientRef.downloadMedia(msg, {});
            return Buffer.isBuffer(media) ? media : null;
          } catch {
            return null;
          }
        },
      });
    }
    return items;
  }

  /**
   * 100% READ-ONLY: Fetches recent historical text messages from Telegram group history
   * to recover messages missed while the bot was restarting/offline (ADR-12 MTProto Text Sync).
   */
  public async fetchRecentGroupMessages(
    chatId: number,
    options?: { hoursBack?: number | undefined; limit?: number | undefined },
  ): Promise<HistoricalGroupTextMessage[]> {
    this.assertGroupAllowed(chatId);
    if (!this.client || !this.running) {
      throw new Error("MTProto Read-Only Observer chưa kết nối.");
    }
    const safeLimit = Math.max(10, Math.min(200, options?.limit ?? 120));
    const hoursBack = Math.max(1, Math.min(168, options?.hoursBack ?? 48));
    const cutoffMs = Date.now() - hoursBack * 60 * 60 * 1000;

    const entity = await this.client.getInputEntity(chatId);
    const messages = await this.client.getMessages(entity, { limit: safeLimit });

    const out: HistoricalGroupTextMessage[] = [];
    for (const msg of messages) {
      if (!msg || !msg.id) continue;
      const text = (msg.message ?? "").trim();
      if (!text) continue;
      const msgMs = msg.date ? msg.date * 1000 : Date.now();
      if (msgMs < cutoffMs) continue;

      let senderUserId = 0;
      let senderName = "Member";
      let isBot = false;
      try {
        const sender = await msg.getSender();
        if (sender instanceof Api.User) {
          senderUserId = Number(sender.id.toString());
          isBot = Boolean(sender.bot);
          const fullName = [sender.firstName, sender.lastName].filter(Boolean).join(" ").trim();
          const handle = sender.username ? `@${sender.username}` : fullName || `user:${senderUserId}`;
          senderName = isBot ? `${fullName || handle} (${handle} [BOT])` : handle;
        }
      } catch {
        // Fallback metadata
      }

      out.push({
        messageId: msg.id,
          ...mtprotoReplyMetadata(msg),
        senderUserId,
        senderName,
        isBot,
        text,
        createdAt: new Date(msgMs).toISOString(),
      });
    }

    // Chronological ascending order
    return out.reverse();
  }

  /**
   * 100% READ-ONLY: Downloads media from ANY message ID (photo, video, document, voice, GIF, sticker).
   * Handles large files (>20 MB) that Telegram Bot API `getFile` rejects!
   */
  public async downloadGroupMessageMedia(
    chatId: number,
    messageId: number,
  ): Promise<{ buffer: Buffer; fileName?: string; mimeType?: string } | null> {
    this.assertGroupAllowed(chatId);
    if (!this.client || !this.running) return null;
    try {
      const entity = await this.client.getInputEntity(chatId);
      const msgs = await this.client.getMessages(entity, { ids: [messageId] });
      const msg = msgs[0];
      if (!msg || !msg.media) return null;
      const meta = detectMtprotoMediaMeta(msg);
      const downloaded = await this.client.downloadMedia(msg, {});
      if (!Buffer.isBuffer(downloaded)) return null;
      return {
        buffer: downloaded,
        ...(meta.fileName ? { fileName: meta.fileName } : {}),
        ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
      };
    } catch {
      return null;
    }
  }

  /**
   * 100% READ-ONLY: Paginated Telegram group history pull using `offsetId` cursor
   * with automatic `FLOOD_WAIT` backoff so `/sync all` can archive entire group history safely.
   */
  public async fetchGroupHistoryPaginated(
    chatId: number,
    options?: {
      offsetId?: number | undefined;
      hoursBack?: number | undefined;
      maxMessages?: number | undefined;
      pageDelayMs?: number | undefined;
    },
  ): Promise<PaginatedGroupHistoryResult> {
    this.assertGroupAllowed(chatId);
    if (!this.client || !this.running) {
      throw new Error("MTProto Read-Only Observer chưa kết nối.");
    }

    const maxMessages = Math.max(10, Math.min(10_000, Math.round(options?.maxMessages ?? 1_000)));
    const hoursBack = options?.hoursBack !== undefined && options.hoursBack > 0 ? options.hoursBack : undefined;
    const cutoffMs = hoursBack !== undefined ? Date.now() - hoursBack * 3_600_000 : 0;
    const pageDelayMs = Math.max(150, options?.pageDelayMs ?? 350);

    const entity = await this.client.getInputEntity(chatId);
    const collected: HistoricalGroupTextMessage[] = [];
    const senderCache = new Map<string, { userId: number; name: string; isBot: boolean }>();

    let cursorId = options?.offsetId && options.offsetId > 0 ? options.offsetId : 0;
    let pagesFetched = 0;
    let rawScanned = 0;
    let hasMore = false;
    let reachedCutoff = false;

    while (collected.length < maxMessages) {
      this.assertGroupAllowed(chatId);
      const batchLimit = Math.min(100, Math.max(20, maxMessages - collected.length));
      let pageMsgs: Api.Message[] = [];

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          pageMsgs = (await this.client.getMessages(entity, {
            limit: batchLimit,
            ...(cursorId > 0 ? { offsetId: cursorId } : {}),
          })) as Api.Message[];
          break;
        } catch (err) {
          const waitSec = extractFloodWaitSeconds(err);
          if (waitSec !== null && attempt < 3) {
            console.warn(`[MtprotoObserver] FLOOD_WAIT ${waitSec}s while fetching group history — sleeping...`);
            await new Promise((r) => setTimeout(r, (waitSec + 1) * 1000));
            continue;
          }
          throw err;
        }
      }

      pagesFetched += 1;
      if (pageMsgs.length === 0) {
        hasMore = false;
        break;
      }

      let oldestInPage = Number.MAX_SAFE_INTEGER;
      for (const msg of pageMsgs) {
        if (!msg || !msg.id) continue;
        rawScanned += 1;
        if (msg.id < oldestInPage) oldestInPage = msg.id;

        const msgMs = msg.date ? msg.date * 1000 : Date.now();
        if (cutoffMs > 0 && msgMs < cutoffMs) {
          reachedCutoff = true;
          hasMore = false;
          break;
        }

        const meta = detectMtprotoMediaMeta(msg);
        const rawText = (msg.message ?? "").trim();
        const effectiveText =
          rawText ||
          (meta.mediaKind
            ? `[${meta.mediaKind.toUpperCase()}${meta.fileName ? `: ${meta.fileName}` : ""}]`
            : "");
        if (!effectiveText) continue;

        let senderUserId = 0;
        let senderName = "Member";
        let isBot = false;

        const fromKey = msg.senderId?.toString?.() ?? "";
        const cachedSender = fromKey ? senderCache.get(fromKey) : undefined;
        if (cachedSender) {
          senderUserId = cachedSender.userId;
          senderName = cachedSender.name;
          isBot = cachedSender.isBot;
        } else {
          try {
            const sender = await msg.getSender();
            if (sender instanceof Api.User) {
              senderUserId = Number(sender.id.toString());
              isBot = Boolean(sender.bot);
              const fullName = [sender.firstName, sender.lastName].filter(Boolean).join(" ").trim();
              const handle = sender.username ? `@${sender.username}` : fullName || `user:${senderUserId}`;
              senderName = isBot ? `${fullName || handle} (${handle} [BOT])` : handle;
              if (fromKey) senderCache.set(fromKey, { userId: senderUserId, name: senderName, isBot });
            }
          } catch {
            // Keep fallback sender metadata
          }
        }

        collected.push({
          messageId: msg.id,
          ...mtprotoReplyMetadata(msg),
          senderUserId,
          senderName,
          isBot,
          text: meta.mediaKind && rawText ? `[${meta.mediaKind}] ${rawText}` : effectiveText,
          ...(meta.mediaKind ? { mediaKind: meta.mediaKind } : {}),
          createdAt: new Date(msgMs).toISOString(),
        });
      }

      if (reachedCutoff || pageMsgs.length < batchLimit || oldestInPage === Number.MAX_SAFE_INTEGER) {
        hasMore = !reachedCutoff && pageMsgs.length >= batchLimit;
        if (oldestInPage !== Number.MAX_SAFE_INTEGER) {
          cursorId = oldestInPage;
        }
        break;
      }

      cursorId = oldestInPage;
      hasMore = true;
      if (collected.length >= maxMessages) break;
      await new Promise((r) => setTimeout(r, pageDelayMs));
    }

    return {
      messages: collected.reverse(), // Chronological ascending
      pagesFetched,
      rawScanned,
      nextOffsetId: cursorId > 0 ? cursorId : undefined,
      hasMore,
      reachedCutoff,
    };
  }

  /**
   * 100% READ-ONLY: Paginated Telegram group media scanner & downloader using MTProto.
   * Supports photos, videos, documents, voice notes, GIFs, or all media types.
   */
  public async fetchGroupMediaPaginated(
    chatId: number,
    options?: {
      mediaFilter?: MtprotoMediaFilterKind | undefined;
      offsetId?: number | undefined;
      maxItems?: number | undefined;
      pageDelayMs?: number | undefined;
    },
  ): Promise<PaginatedGroupMediaResult> {
    this.assertGroupAllowed(chatId);
    if (!this.client || !this.running) {
      throw new Error("MTProto Read-Only Observer chưa kết nối.");
    }

    const filterKind: MtprotoMediaFilterKind = options?.mediaFilter ?? "all";
    const maxItems = Math.max(1, Math.min(2_000, Math.round(options?.maxItems ?? 100)));
    const pageDelayMs = Math.max(150, options?.pageDelayMs ?? 350);

    const apiFilter =
      filterKind === "photo"
        ? new Api.InputMessagesFilterPhotos()
        : filterKind === "video"
          ? new Api.InputMessagesFilterVideo()
          : filterKind === "doc"
            ? new Api.InputMessagesFilterDocument()
            : filterKind === "voice"
              ? new Api.InputMessagesFilterVoice()
              : filterKind === "gif"
                ? new Api.InputMessagesFilterGif()
                : undefined;

    const clientRef = this.client;
    const entity = await clientRef.getInputEntity(chatId);
    const items: HistoricalGroupMediaItem[] = [];
    const senderCache = new Map<string, { userId: number; name: string }>();

    let cursorId = options?.offsetId && options.offsetId > 0 ? options.offsetId : 0;
    let pagesFetched = 0;
    let rawScanned = 0;
    let hasMore = false;

    while (items.length < maxItems) {
      this.assertGroupAllowed(chatId);
      const batchLimit = Math.min(100, Math.max(20, maxItems - items.length));
      let pageMsgs: Api.Message[] = [];

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          pageMsgs = (await clientRef.getMessages(entity, {
            limit: batchLimit,
            ...(apiFilter ? { filter: apiFilter } : {}),
            ...(cursorId > 0 ? { offsetId: cursorId } : {}),
          })) as Api.Message[];
          break;
        } catch (err) {
          const waitSec = extractFloodWaitSeconds(err);
          if (waitSec !== null && attempt < 3) {
            await new Promise((r) => setTimeout(r, (waitSec + 1) * 1000));
            continue;
          }
          throw err;
        }
      }

      pagesFetched += 1;
      if (pageMsgs.length === 0) {
        hasMore = false;
        break;
      }

      let oldestInPage = Number.MAX_SAFE_INTEGER;
      for (const msg of pageMsgs) {
        if (!msg || !msg.id) continue;
        rawScanned += 1;
        if (msg.id < oldestInPage) oldestInPage = msg.id;

        if (!msg.media) continue;
        const meta = detectMtprotoMediaMeta(msg);
        if (!meta.mediaKind) continue;

        let senderUserId = 0;
        let senderName = "Member";
        const fromKey = msg.senderId?.toString?.() ?? "";
        const cachedSender = fromKey ? senderCache.get(fromKey) : undefined;
        if (cachedSender) {
          senderUserId = cachedSender.userId;
          senderName = cachedSender.name;
        } else {
          try {
            const sender = await msg.getSender();
            if (sender instanceof Api.User) {
              senderUserId = Number(sender.id.toString());
              const fullName = [sender.firstName, sender.lastName].filter(Boolean).join(" ").trim();
              senderName = sender.username ? `@${sender.username}` : fullName || `user:${senderUserId}`;
              if (fromKey) senderCache.set(fromKey, { userId: senderUserId, name: senderName });
            }
          } catch {
            // Keep fallback metadata
          }
        }

        const createdAt = msg.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString();
        items.push({
          messageId: msg.id,
          ...mtprotoReplyMetadata(msg),
          senderUserId,
          senderName,
          mediaKind: meta.mediaKind,
          fileName: meta.fileName ?? `${meta.mediaKind}_${msg.id}`,
          ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
          ...(meta.sizeBytes !== undefined ? { sizeBytes: meta.sizeBytes } : {}),
          caption: (msg.message ?? "").trim(),
          createdAt,
          download: async () => {
            this.assertGroupAllowed(chatId);
            try {
              const media = await clientRef.downloadMedia(msg, {});
              return Buffer.isBuffer(media) ? media : null;
            } catch {
              return null;
            }
          },
        });
        if (items.length >= maxItems) break;
      }

      if (pageMsgs.length < batchLimit || oldestInPage === Number.MAX_SAFE_INTEGER) {
        hasMore = false;
        if (oldestInPage !== Number.MAX_SAFE_INTEGER) cursorId = oldestInPage;
        break;
      }
      cursorId = oldestInPage;
      hasMore = true;
      await new Promise((r) => setTimeout(r, pageDelayMs));
    }

    return {
      items,
      pagesFetched,
      rawScanned,
      nextOffsetId: cursorId > 0 ? cursorId : undefined,
      hasMore,
    };
  }

  /**
   * 100% READ-ONLY: Downloads a single historical group photo on-demand for `search_photos`
   * when the indexed record points to `mtproto:<chatId>:<messageId>`.
   */
  public async downloadGroupMessagePhoto(chatId: number, messageId: number): Promise<Buffer | null> {
    this.assertGroupAllowed(chatId);
    if (!this.client || !this.running) return null;
    try {
      const entity = await this.client.getInputEntity(chatId);
      const msgs = await this.client.getMessages(entity, { ids: [messageId] });
      const msg = msgs[0];
      if (!msg || !msg.photo) return null;
      const media = await this.client.downloadMedia(msg, {});
      return Buffer.isBuffer(media) ? media : null;
    } catch {
      return null;
    }
  }

  private async handleNewMessage(event: NewMessageEvent): Promise<void> {
    const message = event.message;
    if (!message) return;

    const chatId = peerToBotApiChatId(message.peerId);
    if (chatId === null || !this.options.isGroupAllowed(chatId)) {
      return;
    }

    const sender = await message.getSender().catch(() => undefined);
    const meta = detectMtprotoMediaMeta(message);
    const rawText = message.message?.trim() ?? "";

    if (this.options.onAnyGroupMessage && (rawText || meta.mediaKind)) {
      let sUserId = 0;
      let sName = "Member";
      let isBot = false;
      if (sender instanceof Api.User) {
        sUserId = Number(sender.id.toString());
        isBot = Boolean(sender.bot);
        const fullName = [sender.firstName, sender.lastName].filter(Boolean).join(" ").trim();
        const handle = sender.username ? `@${sender.username}` : fullName || `user:${sUserId}`;
        sName = isBot ? `${fullName || handle} (${handle} [BOT])` : handle;
      }
      const createdAt = message.date
        ? new Date(message.date * 1000).toISOString()
        : new Date().toISOString();
      await this.options
        .onAnyGroupMessage({
          chatId,
          messageId: message.id,
          ...mtprotoReplyMetadata(message),
          senderUserId: sUserId,
          senderName: sName,
          isBot,
          text: rawText || `[${(meta.mediaKind ?? "media").toUpperCase()}${meta.fileName ? `: ${meta.fileName}` : ""}]`,
          ...(meta.mediaKind ? { mediaKind: meta.mediaKind } : {}),
          createdAt,
        })
        .catch(() => undefined);
    }

    if (!rawText) {
      return;
    }

    if (!(sender instanceof Api.User) || !sender.bot) {
      return;
    }

    const botUsername = sender.username?.trim();
    if (!botUsername || !this.options.guard.isWatchedBot(botUsername)) {
      return;
    }

    let chatTitle: string | undefined;
    try {
      const chatEntity = await message.getChat();
      if (chatEntity && "title" in chatEntity && typeof chatEntity.title === "string") {
        chatTitle = chatEntity.title;
      }
    } catch {
      // Optional metadata
    }

    const displayName =
      [sender.firstName, sender.lastName].filter(Boolean).join(" ").trim() || `@${botUsername}`;

    await this.options.onExternalBotMessage({
      chatId,
      chatTitle,
      messageId: message.id,
          ...mtprotoReplyMetadata(message),
      createdAt: new Date(message.date * 1000).toISOString(),
      botUserId: Number(sender.id.toString()),
      botUsername,
      botDisplayName: displayName,
      text: rawText,
    });
  }
}
