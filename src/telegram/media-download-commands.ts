import type { Bot, Context } from "grammy";
import type { Message } from "grammy/types";
import type { CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { GroupSyncService } from "../storage/group-sync-service.js";
import type { HistoricalGroupMediaItem, MtprotoMediaFilterKind } from "./mtproto-observer.js";

export interface MediaDownloadCommandsDeps {
  groupSyncService: GroupSyncService;
  telegramBotToken: string;
  maxMediaFileMb: number;
  downloadMtprotoMedia?:
    | ((
        chatId: number,
        messageId: number,
      ) => Promise<{ buffer: Buffer; fileName?: string; mimeType?: string } | null>)
    | undefined;
  audit: AuditLogger;
  resolveRoleOrNotify: (
    ctx: Context,
    requireAdmin: boolean,
    commandName: string,
  ) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string) => Promise<void>;
}

const BOT_API_SAFE_BYTES = 19 * 1024 * 1024;
const VALID_MEDIA_FILTERS = new Set<MtprotoMediaFilterKind>([
  "all",
  "photo",
  "video",
  "doc",
  "voice",
  "gif",
]);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function extractReplyMediaMeta(msg: Message): {
  fileId: string;
  fileSize?: number | undefined;
  mediaKind: HistoricalGroupMediaItem["mediaKind"];
  fileName: string;
  createdAt: string;
} | null {
  const createdAt = msg.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString();
  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1]!;
    return {
      fileId: largest.file_id,
      fileSize: largest.file_size,
      mediaKind: "photo",
      fileName: `photo_${msg.message_id}.jpg`,
      createdAt,
    };
  }
  if (msg.video) {
    return {
      fileId: msg.video.file_id,
      fileSize: msg.video.file_size,
      mediaKind: "video",
      fileName: msg.video.file_name ?? `video_${msg.message_id}.mp4`,
      createdAt,
    };
  }
  if (msg.document) {
    return {
      fileId: msg.document.file_id,
      fileSize: msg.document.file_size,
      mediaKind: "document",
      fileName: msg.document.file_name ?? `document_${msg.message_id}`,
      createdAt,
    };
  }
  if (msg.voice) {
    return {
      fileId: msg.voice.file_id,
      fileSize: msg.voice.file_size,
      mediaKind: "voice",
      fileName: `voice_${msg.message_id}.ogg`,
      createdAt,
    };
  }
  if (msg.audio) {
    return {
      fileId: msg.audio.file_id,
      fileSize: msg.audio.file_size,
      mediaKind: "audio",
      fileName: msg.audio.file_name ?? `audio_${msg.message_id}.mp3`,
      createdAt,
    };
  }
  if (msg.animation) {
    return {
      fileId: msg.animation.file_id,
      fileSize: msg.animation.file_size,
      mediaKind: "gif",
      fileName: msg.animation.file_name ?? `gif_${msg.message_id}.mp4`,
      createdAt,
    };
  }
  if (msg.sticker) {
    return {
      fileId: msg.sticker.file_id,
      fileSize: msg.sticker.file_size,
      mediaKind: "sticker",
      fileName: `sticker_${msg.message_id}.${msg.sticker.is_video ? "webm" : msg.sticker.is_animated ? "tgs" : "webp"}`,
      createdAt,
    };
  }
  return null;
}

async function fetchTelegramBotApiBuffer(
  ctx: Context,
  botToken: string,
  fileId: string,
  maxBytes: number,
): Promise<Buffer | null> {
  try {
    const file = await ctx.api.getFile(fileId);
    if (!file.file_path) return null;
    if (typeof file.file_size === "number" && file.file_size > maxBytes) return null;
    const url = `https://api.telegram.org/file/bot${botToken}/${file.file_path}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.byteLength > 0 && buf.byteLength <= maxBytes ? buf : null;
  } catch {
    return null;
  }
}

/**
 * Registers `/mediadl` and alias `/downloadmedia` for single-reply media download
 * (with automatic MTProto >20MB fallback) and batch MTProto group media archival into `workspace/downloads/`.
 */
export function registerMediaDownloadCommands(
  bot: Bot,
  deps: MediaDownloadCommandsDeps,
): void {
  let batchRunning = false;

  const handleCommand = async (ctx: Context): Promise<void> => {
    const chat = ctx.chat;
    const from = ctx.from;
    if (!chat || !from) return;

    const reply = ctx.msg?.reply_to_message;
    const raw = (typeof ctx.match === "string" ? ctx.match : "").trim();
    const tokens = raw.split(/\s+/).filter(Boolean);
    const firstLower = (tokens[0] ?? "").toLowerCase();

    // Case 1: Reply any media message -> allow any authorized group member / owner to download
    if (reply) {
      const role = await deps.resolveRoleOrNotify(ctx, false, "/mediadl");
      if (!role) return;

      const meta = extractReplyMediaMeta(reply);
      if (!meta) {
        await deps.sendLongReply(
          ctx,
          "⚠️ Tin nhắn bạn reply không chứa ảnh, video, file, voice, GIF hay sticker.",
        );
        return;
      }

      const maxBytes = deps.maxMediaFileMb * 1024 * 1024;
      let buffer: Buffer | null = null;
      let finalName = meta.fileName;

      if (meta.fileSize === undefined || meta.fileSize <= BOT_API_SAFE_BYTES) {
        buffer = await fetchTelegramBotApiBuffer(ctx, deps.telegramBotToken, meta.fileId, maxBytes);
      }

      if (!buffer && deps.downloadMtprotoMedia) {
        const mtp = await deps.downloadMtprotoMedia(chat.id, reply.message_id);
        if (mtp && mtp.buffer.byteLength <= maxBytes) {
          buffer = mtp.buffer;
          if (mtp.fileName) finalName = mtp.fileName;
        }
      }

      if (!buffer) {
        await deps.sendLongReply(
          ctx,
          `❌ Không tải được media (có thể file vượt trần ${deps.maxMediaFileMb} MB hoặc Bot API >20MB khi MTProto chưa bật).`,
        );
        return;
      }

      const subDir = tokens[0] && !VALID_MEDIA_FILTERS.has(tokens[0].toLowerCase() as MtprotoMediaFilterKind)
        ? tokens[0]
        : undefined;

      const saved = await deps.groupSyncService.saveSingleDownloadedMedia({
        chatId: chat.id,
        messageId: reply.message_id,
        mediaKind: meta.mediaKind,
        fileName: finalName,
        buffer,
        subDir,
        createdAt: meta.createdAt,
      });

      await deps.audit.log({
        chatId: chat.id,
        userId: from.id,
        ...(from.username ? { username: from.username } : {}),
        role,
        action: "cmd:mediadl:single",
        target: saved.relativePath,
        status: "allowed",
        detail: `${meta.mediaKind} ${saved.bytes} bytes`,
      });

      await deps.sendLongReply(
        ctx,
        `💾 Đã tải ${meta.mediaKind} (${formatBytes(saved.bytes)}) vào thư mục sandbox:\n• ${saved.relativePath}`,
      );
      return;
    }

    // Case 2: Group history batch / status / reset commands -> Admin/Owner required
    const role = await deps.resolveRoleOrNotify(ctx, true, "/mediadl");
    if (!role) return;

    if (!raw || firstLower === "help") {
      await deps.sendLongReply(
        ctx,
        [
          "📥 Tải Media Nhóm về Workspace (`workspace/downloads/`):",
          "• Reply 1 ảnh/video/file/voice/GIF gõ `/mediadl [tên_thư_mục]` — tải ngay file đó (tự dùng MTProto nếu >20MB).",
          "• `/mediadl all [số_lượng]` — [Admin] kéo hàng loạt media lịch sử nhóm (mặc định 100 file, tối đa 2000/đợt).",
          "• `/mediadl photo|video|doc|voice|gif [số_lượng|resume]` — [Admin] lọc theo loại & kéo tiếp từ điểm dừng.",
          "• `/mediadl status` — xem tổng số file đã tải & trạng thái cursor.",
          "• `/mediadl reset` — đặt lại cursor phân trang để quét lại từ tin mới nhất.",
        ].join("\n"),
      );
      return;
    }

    if (firstLower === "status") {
      const state = await deps.groupSyncService.getMediaDownloadState(chat.id);
      const cursors = Object.entries(state.cursorByFilter)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ");
      await deps.sendLongReply(
        ctx,
        [
          `📊 Thống kê tải Media nhóm (${chat.id}):`,
          `• Tổng file đã lưu: ${state.totalFilesSaved} (${formatBytes(state.totalBytes)})`,
          `• Số msgId đã chống trùng: ${state.downloadedMsgIds.length}`,
          `• Cursor phân trang: ${cursors || "(chưa có)"}`,
          `• Lần chạy cuối: ${state.lastRunAt || "chưa chạy"}`,
        ].join("\n"),
      );
      return;
    }

    if (firstLower === "reset") {
      await deps.groupSyncService.resetMediaDownloadState(chat.id);
      await deps.sendLongReply(
        ctx,
        "♻️ Đã đặt lại cursor phân trang `/mediadl` (danh sách msgId đã tải vẫn được giữ để không tải trùng).",
      );
      return;
    }

    if (batchRunning) {
      await deps.sendLongReply(ctx, "⏳ Đang có một tác vụ tải media hàng loạt khác đang chạy, vui lòng đợi xong nhé.");
      return;
    }

    const mediaFilter: MtprotoMediaFilterKind = VALID_MEDIA_FILTERS.has(firstLower as MtprotoMediaFilterKind)
      ? (firstLower as MtprotoMediaFilterKind)
      : "all";
    const secondArg = (tokens[1] ?? "").toLowerCase();
    const isResume = tokens.some((t) => t.toLowerCase() === "resume");
    const wantsAllLimit = secondArg === "all" || tokens.some((t) => t.toLowerCase() === "full");
    const parsedNum = tokens.map((t) => Number(t)).find((n) => Number.isFinite(n) && n > 0);
    const limit = wantsAllLimit ? 1_000 : parsedNum ? Math.min(2_000, Math.round(parsedNum)) : 100;

    batchRunning = true;
    await deps.sendLongReply(
      ctx,
      `⏳ Đang quét & tải tối đa ${limit} ${mediaFilter === "all" ? "media (ảnh/video/file/voice)" : mediaFilter} từ lịch sử nhóm${isResume ? " (tiếp tục từ cursor cũ)" : ""}...`,
    );

    try {
      const res = await deps.groupSyncService.downloadGroupMediaBatch(chat.id, {
        mediaFilter,
        limit,
        resume: isResume,
      });

      await deps.audit.log({
        chatId: chat.id,
        userId: from.id,
        ...(from.username ? { username: from.username } : {}),
        role,
        action: "cmd:mediadl:batch",
        target: `${mediaFilter}:${limit}`,
        status: "allowed",
        detail: `downloaded=${res.downloaded} bytes=${res.totalBytes} skippedDup=${res.skippedDuplicate}`,
      });

      const lines = [
        `📥 Hoàn tất tải Media nhóm (${res.mediaFilter}):`,
        `• Quét qua ${res.pagesFetched} trang: ${res.scanned} mục`,
        `• Đã lưu mới: ${res.downloaded} file (${formatBytes(res.totalBytes)})`,
        `• Bỏ qua trùng: ${res.skippedDuplicate} | Quá lớn (>${deps.maxMediaFileMb}MB): ${res.skippedTooLarge} | Lỗi: ${res.failed}`,
        `• Thư mục lưu trong sandbox: \`${res.folderRel}/\``,
      ];
      if (res.hasMore) {
        lines.push(`• Vẫn còn lịch sử cũ hơn — gõ \`/mediadl ${res.mediaFilter} resume\` để kéo tiếp.`);
      }
      if (res.savedPaths.length > 0) {
        lines.push("", "📂 Một vài file vừa lưu:", ...res.savedPaths.slice(0, 6).map((p) => `- ${p}`));
      }
      await deps.sendLongReply(ctx, lines.join("\n"));
    } catch (err) {
      await deps.sendLongReply(
        ctx,
        `❌ Lỗi khi tải media nhóm: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      batchRunning = false;
    }
  };

  bot.command("mediadl", handleCommand);
  bot.command("downloadmedia", handleCommand);
}
