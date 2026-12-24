import { InputFile } from "grammy";
import type { ReactionType } from "grammy/types";
import type { MessageEntity } from "grammy/types";
import net from "node:net";
import type { AdminGuard, TelegramMembershipApi } from "../security/admin-guard.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { isPrivateOrReservedIp } from "../tools/web-fetcher.js";

export interface TelegramPublishApi extends TelegramMembershipApi {
  sendMessage(chatId: number | string, text: string, other?: Record<string, unknown>): Promise<unknown>;
  sendPhoto(
    chatId: number | string,
    photo: string | InputFile,
    other?: { caption?: string },
  ): Promise<unknown>;
  sendVideo(
    chatId: number | string,
    video: string | InputFile,
    other?: { caption?: string },
  ): Promise<unknown>;
  sendDocument(
    chatId: number | string,
    document: string | InputFile,
    other?: { caption?: string },
  ): Promise<unknown>;
  sendAnimation?(
    chatId: number | string,
    animation: string | InputFile,
    other?: Record<string, unknown>,
  ): Promise<unknown>;
  sendSticker?(
    chatId: number | string,
    sticker: string | InputFile,
    other?: Record<string, unknown>,
  ): Promise<unknown>;
  sendDice?(
    chatId: number | string,
    emoji: "🎲" | "🎯" | "🏀" | "⚽" | "🎳" | "🎰",
    other?: Record<string, unknown>,
  ): Promise<unknown>;
  sendPoll?(
    chatId: number | string,
    question: string,
    options: Array<{ text: string }>,
    other?: Record<string, unknown>,
  ): Promise<unknown>;
  setMessageReaction?(
    chatId: number | string,
    messageId: number,
    reaction: ReactionType[],
    other?: Record<string, unknown>,
  ): Promise<unknown>;
  getStickerSet?(
    name: string,
  ): Promise<{ stickers?: Array<{ file_id: string; emoji?: string | undefined }> }>;
}

export class PublishError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PublishError";
    this.code = code;
  }
}

export function validateHttpUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PublishError("INVALID_URL", `URL không hợp lệ: "${trimmed}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PublishError(
      "UNSUPPORTED_PROTOCOL",
      `Chỉ cho phép link http:// hoặc https:// (nhận được "${parsed.protocol}").`,
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    (net.isIP(host) && isPrivateOrReservedIp(host))
  ) {
    throw new PublishError("INTERNAL_URL_BLOCKED", "Từ chối sử dụng địa chỉ mạng nội bộ.");
  }

  return parsed;
}

export interface PublishMediaRequest {
  targetChatId: number | string;
  botId: number;
  source?: string | undefined;
  telegramFileId?: string | undefined;
  caption?: string | undefined;
  allowInternalDotBot?: boolean | undefined;
  approvedAvatar?: Buffer | undefined;
  topicId?: number | undefined;
  replyTo?: number | undefined;
  onReceipt?: (messageId: number) => void;
}

export class GroupPublisher {
  private readonly sandbox: SandboxFs;
  private readonly adminGuard: AdminGuard;

  constructor(sandbox: SandboxFs, adminGuard: AdminGuard) {
    this.sandbox = sandbox;
    this.adminGuard = adminGuard;
  }

  public async publishText(api: TelegramPublishApi, req: {
    targetChatId: number; botId: number; text: string; entities: MessageEntity[]; topicId?: number | undefined;
  }): Promise<number> {
    if (!this.adminGuard.isGroupAllowed(req.targetChatId)) throw new PublishError("GROUP_DISABLED", "Nhóm chưa được phép nhận tin.");
    const permission = await this.adminGuard.verifyBotCanPublish(api, req.targetChatId, req.botId, "text");
    if (!permission.allowed) throw new PublishError("BOT_NOT_ADMIN", permission.reason ?? "Bot chưa có quyền gửi.");
    const receipt = await api.sendMessage(req.targetChatId, req.text, { entities: req.entities,
      ...(req.topicId !== undefined ? { message_thread_id: req.topicId } : {}) });
    if (!receipt || typeof receipt !== "object" || !("message_id" in receipt) || typeof receipt.message_id !== "number") {
      throw new PublishError("UNKNOWN_DELIVERY", "Chưa xác minh được biên nhận gửi tin; không thử gửi lại tự động.");
    }
    return receipt.message_id;
  }

  public async publishLink(
    api: TelegramPublishApi,
    botId: number,
    targetChatId: number | string,
    rawUrl: string,
    caption?: string,
  ): Promise<string> {
    const validatedUrl = validateHttpUrl(rawUrl);

    const permission = await this.adminGuard.verifyBotCanPublish(
      api,
      targetChatId,
      botId,
      "link",
    );
    if (!permission.allowed) {
      throw new PublishError("BOT_NOT_ADMIN", permission.reason ?? "Bot không có quyền Admin.");
    }

    const cleanCaption = caption?.trim();
    const messageText = cleanCaption
      ? `${cleanCaption}\n\n🔗 ${validatedUrl.toString()}`
      : `🔗 ${validatedUrl.toString()}`;

    await api.sendMessage(targetChatId, messageText);
    return validatedUrl.toString();
  }

  public async publishPhoto(
    api: TelegramPublishApi,
    req: PublishMediaRequest,
  ): Promise<string> {
    const permission = await this.adminGuard.verifyBotCanPublish(
      api,
      req.targetChatId,
      req.botId,
      "photo",
    );
    if (!permission.allowed) {
      throw new PublishError("BOT_NOT_ADMIN", permission.reason ?? "Bot không có quyền Admin.");
    }

    const capture = (receipt: unknown) => {
      if (!req.onReceipt) return;
      if (!receipt || typeof receipt !== "object" || !("message_id" in receipt)
        || !Number.isSafeInteger(receipt.message_id) || (receipt.message_id as number) <= 0) {
        throw new PublishError("UNKNOWN_DELIVERY", "Thiếu biên nhận ảnh; không tự gửi lại.");
      }
      req.onReceipt(receipt.message_id as number);
    };
    const cleanCaption = req.caption?.trim();
    const captionOption = cleanCaption || req.topicId !== undefined || req.replyTo !== undefined ? {
      ...(cleanCaption ? { caption: cleanCaption.slice(0, 1024) } : {}),
      ...(req.topicId !== undefined ? { message_thread_id: req.topicId } : {}),
      ...(req.replyTo !== undefined ? { reply_parameters: { message_id: req.replyTo } } : {}),
    } : undefined;

    if (req.approvedAvatar) {
      const bytes = req.approvedAvatar;
      if (bytes.length > 512 * 1024 || !bytes.subarray(0,3).equals(Buffer.from([255,216,255]))) {
        throw new Error("Avatar không phải ảnh JPEG hợp lệ.");
      }
      capture(await api.sendPhoto(req.targetChatId, new InputFile(bytes, "avatar.jpg"), captionOption));
      return "Đã gửi ảnh đại diện.";
    }
    if (req.telegramFileId) {
      capture(await api.sendPhoto(req.targetChatId, req.telegramFileId, captionOption));
      return "telegram:photo";
    }

    const rawSource = req.source?.trim();
    if (!rawSource) {
      throw new PublishError("MISSING_MEDIA_SOURCE", "Thiếu đường dẫn ảnh trong sandbox hoặc URL ảnh.");
    }

    if (/^https?:\/\//i.test(rawSource)) {
      const url = validateHttpUrl(rawSource);
      capture(await api.sendPhoto(req.targetChatId, url.toString(), captionOption));
      return url.toString();
    }

    const localImage = await this.sandbox.resolveReadableImage(rawSource, undefined, {
      allowInternalDotBot: req.allowInternalDotBot ?? false,
    });
    capture(await api.sendPhoto(req.targetChatId, new InputFile(localImage.absolutePath), captionOption));
    return localImage.relativePath;
  }

  public async publishVideo(
    api: TelegramPublishApi,
    req: PublishMediaRequest,
  ): Promise<string> {
    const permission = await this.adminGuard.verifyBotCanPublish(
      api,
      req.targetChatId,
      req.botId,
      "video",
    );
    if (!permission.allowed) {
      throw new PublishError("BOT_NOT_ADMIN", permission.reason ?? "Bot không có quyền Admin.");
    }

    const cleanCaption = req.caption?.trim();
    const captionOption = cleanCaption ? { caption: cleanCaption.slice(0, 1024) } : undefined;

    if (req.telegramFileId) {
      await api.sendVideo(req.targetChatId, req.telegramFileId, captionOption);
      return "telegram:video";
    }

    const rawSource = req.source?.trim();
    if (!rawSource) {
      throw new PublishError("MISSING_MEDIA_SOURCE", "Thiếu đường dẫn video trong sandbox hoặc URL video.");
    }

    if (/^https?:\/\//i.test(rawSource)) {
      const url = validateHttpUrl(rawSource);
      await api.sendVideo(req.targetChatId, url.toString(), captionOption);
      return url.toString();
    }

    const localVideo = await this.sandbox.resolveReadableVideo(rawSource, undefined, {
      allowInternalDotBot: req.allowInternalDotBot ?? false,
    });
    await api.sendVideo(req.targetChatId, new InputFile(localVideo.absolutePath), captionOption);
    return localVideo.relativePath;
  }

  public async publishFile(
    api: TelegramPublishApi,
    req: PublishMediaRequest,
  ): Promise<string> {
    const permission = await this.adminGuard.verifyBotCanPublish(
      api,
      req.targetChatId,
      req.botId,
      "file",
    );
    if (!permission.allowed) {
      throw new PublishError("BOT_NOT_ADMIN", permission.reason ?? "Bot không có quyền Admin.");
    }

    const cleanCaption = req.caption?.trim();
    const captionOption = cleanCaption ? { caption: cleanCaption.slice(0, 1024) } : undefined;

    if (req.telegramFileId) {
      await api.sendDocument(req.targetChatId, req.telegramFileId, captionOption);
      return "telegram:document";
    }

    const rawSource = req.source?.trim();
    if (!rawSource) {
      throw new PublishError("MISSING_MEDIA_SOURCE", "Thiếu đường dẫn file trong sandbox hoặc URL file.");
    }

    if (/^https?:\/\//i.test(rawSource)) {
      const url = validateHttpUrl(rawSource);
      await api.sendDocument(req.targetChatId, url.toString(), captionOption);
      return url.toString();
    }

    const localFile = await this.sandbox.resolveReadableFile(rawSource, undefined, {
      allowInternalDotBot: req.allowInternalDotBot ?? false,
    });
    await api.sendDocument(req.targetChatId, new InputFile(localFile.absolutePath), captionOption);
    return localFile.relativePath;
  }
}
