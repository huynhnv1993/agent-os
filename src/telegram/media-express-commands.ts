import fsPromises from "node:fs/promises";
import { InputFile, type Bot, type Context } from "grammy";
import type { CliModelProvider } from "../ai/cli-provider.js";
import type { PollinationsImageGenerator } from "../ai/image-generator.js";
import type { FaceIdEngine } from "../ai/local-face-id.js";
import type { AdminGuard, CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { EgressSanitizer } from "../security/egress-sanitizer.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { GlobalFaceStore } from "../storage/face-store.js";
import type { KnowledgeStore } from "../storage/knowledge-store.js";
import type { ExpressionService } from "./expression-service.js";
import type { FaceConsentManager } from "./face-consent.js";
import type { MediaLibraryStore } from "./media-library.js";
import type { GroupPublisher } from "./publisher.js";

export interface MediaExpressCommandsDeps {
  sandbox: SandboxFs;
  adminGuard: AdminGuard;
  egressSanitizer: EgressSanitizer;
  audit: AuditLogger;
  store: KnowledgeStore;
  aiProvider: CliModelProvider;
  imageGenerator: PollinationsImageGenerator;
  mediaLibrary: MediaLibraryStore;
  expressionService: ExpressionService;
  publisher: GroupPublisher;
  localFaceId?: FaceIdEngine | undefined;
  faceStore?: GlobalFaceStore | undefined;
  faceConsent?: FaceConsentManager | undefined;
  isGroupChat: (chatType: string | undefined) => boolean;
  isAdminOrOwner: (role: CallerRole) => boolean;
  getDisplayName: (ctx: Context) => string;
  parseOptionalTargetChatId: (
    firstToken: string | undefined,
    currentChatId: number,
    inGroup: boolean,
  ) => { targetChatId: string | number; consumed: boolean };
  resolveRoleOrNotify: (ctx: Context, requireAdmin: boolean, actionName: string) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string, opts?: { allowLocalPaths?: boolean }) => Promise<number | undefined>;
  enqueueMediaTask: (chatId: number, task: () => Promise<void>) => boolean;
  downloadTelegramFileToSandbox: (
    ctx: Context,
    fileId: string,
    relPath: string,
    maxBytes: number,
  ) => Promise<{ savedPath: string; bytes: number }>;
}

export type ExecutePhotoEditFn = (
  ctx: Context,
  role: CallerRole,
  fileId: string,
  editRequest: string,
) => Promise<void>;

export function registerMediaExpressCommands(
  bot: Bot,
  deps: MediaExpressCommandsDeps,
): { executePhotoEdit: ExecutePhotoEditFn } {
  const {
    sandbox,
    adminGuard,
    egressSanitizer,
    audit,
    store,
    aiProvider,
    imageGenerator,
    mediaLibrary,
    expressionService,
    publisher,
    isGroupChat,
    isAdminOrOwner,
    getDisplayName,
    parseOptionalTargetChatId,
    resolveRoleOrNotify,
    sendLongReply,
    enqueueMediaTask,
    downloadTelegramFileToSandbox,
  } = deps;

  // === Publishing Commands (Allowed for ALL group members & Admins; Bot MUST be Group Admin) ===
  bot.command("postlink", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/postlink");
    if (!role || !ctx.chat || !ctx.from) return;

    const raw = ctx.match.trim();
    if (!raw) {
      await sendLongReply(
        ctx,
        "Cách dùng:\n• Trong nhóm: /postlink <https://url> [mô tả]\n• Từ DM Owner: /postlink <group_chat_id> <https://url> [mô tả]",
      );
      return;
    }

    const inGroup = isGroupChat(ctx.chat.type);
    const tokens = raw.split(/\s+/);
    const targetInfo = parseOptionalTargetChatId(tokens[0], ctx.chat.id, inGroup);
    if (!inGroup && !targetInfo.consumed) {
      await sendLongReply(ctx, "❌ Khi dùng từ DM, vui lòng cung cấp <group_chat_id> (vd: -1001234567890).");
      return;
    }

    const remaining = targetInfo.consumed ? raw.slice(tokens[0]!.length).trim() : raw;
    const spaceIdx = remaining.search(/\s/);
    const url = spaceIdx === -1 ? remaining : remaining.slice(0, spaceIdx);
    const caption = spaceIdx === -1 ? undefined : remaining.slice(spaceIdx + 1).trim();

    try {
      const published = await publisher.publishLink(
        ctx.api,
        ctx.me.id,
        targetInfo.targetChatId,
        url,
        caption,
      );
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:postlink",
        target: `${targetInfo.targetChatId}:${published}`,
        status: "allowed",
      });
      if (!inGroup) {
        await sendLongReply(ctx, `✅ Đã đăng link vào nhóm ${targetInfo.targetChatId}.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:postlink",
        target: String(targetInfo.targetChatId),
        status: "denied",
        detail: msg,
      });
      await sendLongReply(ctx, `❌ Không thể đăng link: ${msg}`);
    }
  });

  const createMediaPostHandler = (kind: "photo" | "video" | "file") => {
    const cmdName = kind === "photo" ? "/postphoto" : kind === "video" ? "/postvideo" : "/postfile";
    const label = kind === "photo" ? "ảnh" : kind === "video" ? "video" : "file";

    return async (ctx: Context): Promise<void> => {
      const role = await resolveRoleOrNotify(ctx, false, cmdName);
      if (!role || !ctx.chat || !ctx.from) return;

      const inGroup = isGroupChat(ctx.chat.type);
      const replyMsg = ctx.msg?.reply_to_message;
      const repliedFileId =
        kind === "photo"
          ? replyMsg?.photo?.[replyMsg.photo.length - 1]?.file_id
          : kind === "video"
            ? replyMsg?.video?.file_id
            : replyMsg?.document?.file_id;

      const raw = typeof ctx.match === "string" ? ctx.match.trim() : "";

      try {
        const invokePublish = (req: {
          targetChatId: number | string;
          botId: number;
          source?: string | undefined;
          telegramFileId?: string | undefined;
          caption?: string | undefined;
        }) => {
          if (kind === "photo") return publisher.publishPhoto(ctx.api, req);
          if (kind === "video") return publisher.publishVideo(ctx.api, req);
          return publisher.publishFile(ctx.api, req);
        };

        if (repliedFileId && inGroup) {
          await invokePublish({
            targetChatId: ctx.chat.id,
            botId: ctx.me.id,
            telegramFileId: repliedFileId,
            caption: raw || undefined,
          });
          await audit.log({
            chatId: ctx.chat.id,
            userId: ctx.from.id,
            ...(ctx.from.username ? { username: ctx.from.username } : {}),
            role,
            action: `cmd:post${kind}_reply`,
            target: String(ctx.chat.id),
            status: "allowed",
          });
          return;
        }

        if (!raw) {
          await sendLongReply(
            ctx,
            `Cách dùng ${cmdName}:\n• Trong nhóm: ${cmdName} <đường_dẫn_sandbox | https://url> [chú thích]\n• Hoặc reply 1 ${label} có sẵn rồi gõ: ${cmdName} [chú thích]\n• Hoặc gửi trực tiếp ${label} kèm caption: ${cmdName} [chú thích]`,
          );
          return;
        }

        const tokens = raw.split(/\s+/);
        const targetInfo = parseOptionalTargetChatId(tokens[0], ctx.chat.id, inGroup);
        if (!inGroup && !targetInfo.consumed) {
          await sendLongReply(ctx, "❌ Khi dùng từ DM, vui lòng cung cấp <group_chat_id>.");
          return;
        }

        const remaining = targetInfo.consumed ? raw.slice(tokens[0]!.length).trim() : raw;
        const spaceIdx = remaining.search(/\s/);
        const source = spaceIdx === -1 ? remaining : remaining.slice(0, spaceIdx);
        const caption = spaceIdx === -1 ? undefined : remaining.slice(spaceIdx + 1).trim();

        const published = await invokePublish({
          targetChatId: targetInfo.targetChatId,
          botId: ctx.me.id,
          source,
          caption,
        });

        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: `cmd:post${kind}`,
          target: `${targetInfo.targetChatId}:${published}`,
          status: "allowed",
        });

        if (!inGroup) {
          await sendLongReply(ctx, `✅ Đã đăng ${label} (${published}) vào nhóm ${targetInfo.targetChatId}.`);
        }
      } catch (err) {
        const msg = egressSanitizer.sanitizeError(err);
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: `cmd:post${kind}`,
          target: String(ctx.chat.id),
          status: "denied",
          detail: msg,
        });
        await sendLongReply(ctx, `❌ Không thể đăng ${label}: ${msg}`);
      }
    };
  };

  bot.command("postphoto", createMediaPostHandler("photo"));
  bot.command("postvideo", createMediaPostHandler("video"));
  bot.command("postfile", createMediaPostHandler("file"));

  // === /draw <prompt> — AI Image Generation (Photorealistic FLUX via Pollinations) ===
  bot.command("draw", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/draw");
    if (!role || !ctx.chat || !ctx.from) return;

    const rawInput = ctx.match.trim();
    if (!rawInput) {
      await sendLongReply(
        ctx,
        "Cách dùng:\n• `/draw <mô tả ảnh>` — Vẽ phong cách ảnh chụp tự nhiên như người thật\n• `/draw --raw <prompt>` — Vẽ nguyên văn không thêm hiệu ứng ảnh chụp thật",
      );
      return;
    }

    const isRawMode = /^--raw\b/i.test(rawInput);
    const userDescription = isRawMode ? rawInput.replace(/^--raw\s*/i, "").trim() : rawInput;
    if (!userDescription) {
      await sendLongReply(ctx, "❌ Thiếu mô tả ảnh sau `--raw`.");
      return;
    }

    if (!isAdminOrOwner(role)) {
      const remainingMs = adminGuard.checkMemberCooldown(ctx.chat.id, ctx.from.id);
      if (remainingMs > 0) {
        await sendLongReply(ctx, `⏳ Chờ ${Math.ceil(remainingMs / 1000)}s nữa rồi vẽ tiếp nhé.`);
        return;
      }
    }

    const chatId = ctx.chat.id;
    const chatType = ctx.chat.type;
    const fromId = ctx.from.id;
    const fromUsername = ctx.from.username;

    const acceptedDraw = enqueueMediaTask(chatId, async () => {
      const sendUpload = (): void => {
        void ctx.api.sendChatAction(chatId, "upload_photo").catch(() => undefined);
      };
      sendUpload();
      const timer = setInterval(sendUpload, 4_000);

      try {
        let promptForFlux = userDescription;
        // If Vietnamese text & not --raw, rewrite into a crisp candid English photo prompt
        // so FLUX renders authentic real-life photography instead of glossy AI look
        const hasVietnameseChars = /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/i.test(
          userDescription,
        );
        if (!isRawMode && hasVietnameseChars) {
          try {
            const rewrite = await aiProvider.generate(
              [
                "Translate and refine the following Vietnamese image request into ONE concise English image prompt (max 45 words) for a candid, natural, real-life photograph.",
                "Focus on concrete real-world details: subject, clothing, realistic lighting, natural candid expression, everyday background, authentic camera feel.",
                "DO NOT use AI buzzwords (no 8k, no masterpiece, no ultra detailed, no cinematic glow, no flawless skin).",
                "Output ONLY the single English prompt sentence, no quotes, no explanation.",
                `Request: ${userDescription}`,
              ].join("\n"),
            );
            const candidate = rewrite.text.trim().replace(/^["']|["']$/g, "");
            if (candidate.length >= 8 && candidate.length <= 500) {
              promptForFlux = candidate;
            }
          } catch {
            // Non-fatal: fall back directly to original prompt
          }
        }

        const generated = await imageGenerator.generateAndSave({
          prompt: promptForFlux,
          request: { current: userDescription },
          style: isRawMode ? "raw" : "photo",
        });
        const caption = `📸 ${userDescription.slice(0, 900)}`;
        if (isGroupChat(chatType)) {
          await publisher.publishPhoto(ctx.api, {
            targetChatId: chatId,
            botId: ctx.me.id,
            source: generated.relativePath,
            caption,
            allowInternalDotBot: false,
          });
        } else {
          const img = await sandbox.resolveReadableImage(generated.relativePath);
          await ctx.api.sendPhoto(chatId, new InputFile(img.absolutePath), { caption });
        }
        await audit.log({
          chatId,
          userId: fromId,
          ...(fromUsername ? { username: fromUsername } : {}),
          role,
          action: "cmd:draw",
          target: generated.relativePath,
          status: "allowed",
          detail: `${generated.bytes}B in ${generated.durationMs}ms`,
        });
      } catch (err) {
        await sendLongReply(ctx, `❌ Không thể tạo ảnh: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        clearInterval(timer);
      }
    });
    if (!acceptedDraw) {
      await sendLongReply(ctx, "⏳ Hàng đợi vẽ ảnh của nhóm đang đầy (tối đa 4 yêu cầu chờ), thử lại sau vài giây nhé!");
    }
  });

  // === /edit <instructions> — Image-to-Image Editing (reply to photo or send photo with caption) ===
  const executePhotoEdit = async (
    ctx: Context,
    role: CallerRole,
    fileId: string,
    editRequest: string,
  ): Promise<void> => {
    if (!ctx.chat || !ctx.from) return;

    if (!isAdminOrOwner(role)) {
      const remainingMs = adminGuard.checkMemberCooldown(ctx.chat.id, ctx.from.id);
      if (remainingMs > 0) {
        await sendLongReply(ctx, `⏳ Chờ ${Math.ceil(remainingMs / 1000)}s nữa rồi sửa ảnh tiếp nhé.`);
        return;
      }
    }

    const chatId = ctx.chat.id;
    const chatType = ctx.chat.type;
    const fromId = ctx.from.id;
    const fromUsername = ctx.from.username;

    const acceptedEdit = enqueueMediaTask(chatId, async () => {
      const sendUpload = (): void => {
        void ctx.api.sendChatAction(chatId, "upload_photo").catch(() => undefined);
      };
      sendUpload();
      const timer = setInterval(sendUpload, 4_000);

      try {
        const downloaded = await downloadTelegramFileToSandbox(
          ctx,
          fileId,
          `uploads/ref-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.jpg`,
          10 * 1024 * 1024,
        );

        const runDeferredEdit = async (): Promise<void> => {
          const edited = await imageGenerator.editAndSave({
            sourceRelativePath: downloaded.savedPath,
            prompt: editRequest,
          });

          const caption = `🪄 ${editRequest.slice(0, 900)}`;
          if (isGroupChat(chatType)) {
            await publisher.publishPhoto(ctx.api, {
              targetChatId: chatId,
              botId: ctx.me.id,
              source: edited.relativePath,
              caption,
              allowInternalDotBot: false,
            });
          } else {
            const img = await sandbox.resolveReadableImage(edited.relativePath);
            await ctx.api.sendPhoto(chatId, new InputFile(img.absolutePath), { caption });
          }

          await audit.log({
            chatId,
            userId: fromId,
            ...(fromUsername ? { username: fromUsername } : {}),
            role,
            action: "cmd:edit_photo",
            target: `${downloaded.savedPath} -> ${edited.relativePath}`,
            status: "allowed",
            detail: `${edited.bytes}B in ${edited.durationMs}ms`,
          });
        };

        // Hard Consent Gate for /edit in groups when photo contains another registered member's face
        if (
          isGroupChat(chatType) &&
          deps.localFaceId &&
          deps.faceStore?.hasAnyTemplates() &&
          deps.faceConsent
        ) {
          const guardMode = await store.getGroupFaceGuardMode(chatId);
          if (guardMode !== "off") {
            const resolvedSrc = await sandbox.resolveReadableImage(downloaded.savedPath);
            const detected = await deps.localFaceId.extractFaces(resolvedSrc.absolutePath).catch(() => []);
            const matches = deps.faceStore.identifyFaces(detected);
            const matchedOthers = matches.filter((m) => m.userId !== fromId);
            if (matchedOthers.length > 0) {
              const { promptText, keyboard } = deps.faceConsent.createPendingRequest({
                chatId,
                requesterUserId: fromId,
                requesterName: getDisplayName(ctx),
                actionKind: "edit",
                requestSummary: editRequest,
                matchedOthers,
                onApproved: async () => {
                  enqueueMediaTask(chatId, async () => {
                    try {
                      await runDeferredEdit();
                    } catch (deferErr) {
                      await sendLongReply(
                        ctx,
                        `❌ Không thể chỉnh sửa ảnh sau khi được duyệt: ${deferErr instanceof Error ? deferErr.message : String(deferErr)}`,
                      );
                    }
                  });
                },
                onCleanup: async () => {
                  await fsPromises.unlink(resolvedSrc.absolutePath).catch(() => undefined);
                },
              });
              await ctx.reply(promptText, {
                reply_markup: keyboard,
                ...(ctx.msg ? { reply_parameters: { message_id: ctx.msg.message_id } } : {}),
              });
              await audit.log({
                chatId,
                userId: fromId,
                ...(fromUsername ? { username: fromUsername } : {}),
                role,
                action: "cmd:edit_photo_consent_hold",
                target: matchedOthers.map((m) => `user:${m.userId}`).join(","),
                status: "allowed",
              });
              return;
            }
          }
        }

        await runDeferredEdit();
      } catch (err) {
        await sendLongReply(ctx, `❌ Không thể chỉnh sửa ảnh: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        clearInterval(timer);
      }
    });
    if (!acceptedEdit) {
      await sendLongReply(ctx, "⏳ Hàng đợi xử lý ảnh của nhóm đang đầy (tối đa 4 yêu cầu chờ), thử lại sau vài giây nhé!");
    }
  };

  bot.command("edit", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/edit");
    if (!role || !ctx.chat || !ctx.from) return;

    const editRequest = ctx.match.trim();
    const repliedPhotos = ctx.msg?.reply_to_message?.photo;
    const largestReplied = repliedPhotos?.[repliedPhotos.length - 1];

    if (!largestReplied || !editRequest) {
      await sendLongReply(
        ctx,
        "Cách dùng /edit:\n• Bấm Reply vào 1 ảnh rồi gõ: `/edit <yêu cầu chỉnh sửa>`\n• Hoặc gửi ảnh kèm caption: `/edit <yêu cầu chỉnh sửa>`",
      );
      return;
    }

    await executePhotoEdit(ctx, role, largestReplied.file_id, editRequest);
  });

  // === /meme [topic] — Send saved meme, public meme, or generate custom AI meme ===
  bot.command("meme", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/meme");
    if (!role || !ctx.chat || !ctx.from) return;

    const topic = ctx.match.trim();
    if (topic && !isAdminOrOwner(role)) {
      const remainingMs = adminGuard.checkMemberCooldown(ctx.chat.id, ctx.from.id);
      if (remainingMs > 0) {
        await sendLongReply(ctx, `⏳ Chờ ${Math.ceil(remainingMs / 1000)}s nữa rồi xin meme tiếp nhé.`);
        return;
      }
    }

    const chatId = ctx.chat.id;
    const fromId = ctx.from.id;
    const fromUsername = ctx.from.username;
    const msgId = ctx.msg?.message_id;

    const acceptedMeme = enqueueMediaTask(chatId, async () => {
      const sendUpload = (): void => {
        void ctx.api.sendChatAction(chatId, "upload_photo").catch(() => undefined);
      };
      sendUpload();
      const timer = setInterval(sendUpload, 4_000);

      try {
        const sent = await expressionService.sendMeme(ctx.api, chatId, {
          topic: topic || undefined,
          caption: topic ? `😂 ${topic.slice(0, 300)}` : undefined,
          replyToMessageId: msgId,
        });
        await audit.log({
          chatId,
          userId: fromId,
          ...(fromUsername ? { username: fromUsername } : {}),
          role,
          action: "cmd:meme",
          target: sent?.source ?? "none",
          status: sent ? "allowed" : "error",
          detail: topic || "random",
        });
        if (!sent) {
          await sendLongReply(ctx, "😅 Hiện chưa tìm thấy meme phù hợp. Thử `/meme <chủ đề hài>` để tôi tự chế meme mới nhé!");
        }
      } catch (err) {
        await sendLongReply(ctx, `❌ Lỗi /meme: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        clearInterval(timer);
      }
    });
    if (!acceptedMeme) {
      await sendLongReply(ctx, "⏳ Hàng đợi meme/ảnh của nhóm đang bận, thử lại sau vài giây nhé!");
    }
  });

  // === /gif [query] — Send GIF from group library / sandbox / online, or animated sticker fallback ===
  bot.command("gif", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/gif");
    if (!role || !ctx.chat || !ctx.from) return;

    const query = ctx.match.trim();
    try {
      const sent = await expressionService.sendGif(
        ctx.api,
        ctx.chat.id,
        query || undefined,
        undefined,
        ctx.msg?.message_id,
      );
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:gif",
        target: sent?.source ?? "none",
        status: sent ? "allowed" : "error",
        detail: query || "random",
      });
      if (!sent) {
        await sendLongReply(
          ctx,
          "🎞️ Kho GIF nhóm hiện chưa có gì. Anh em cứ thả vài ảnh GIF vào nhóm (tôi sẽ tự học!) hoặc reply GIF rồi gõ `/savememe <từ khóa>` nhé!",
        );
      }
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /gif: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // === /savememe <tags> — Save replied photo / GIF / sticker into group's meme library ===
  bot.command("savememe", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/savememe");
    if (!role || !ctx.chat || !ctx.from) return;

    const reply = ctx.msg?.reply_to_message;
    const rawTags = ctx.match.trim();
    const tags = rawTags
      .split(/[,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    if (!reply) {
      await sendLongReply(
        ctx,
        "Cách dùng `/savememe`: Bấm **Reply** vào 1 ảnh, GIF hoặc sticker rồi gõ `/savememe <từ khóa, vd: cười đểu, toang>`.",
      );
      return;
    }

    const speaker = getDisplayName(ctx);
    try {
      if (reply.animation) {
        const saved = await mediaLibrary.saveMedia(ctx.chat.id, {
          id: reply.animation.file_unique_id,
          kind: "gif",
          mediaType: "animation",
          telegramFileId: reply.animation.file_id,
          tags: tags.length > 0 ? tags : ["gif"],
          addedBy: speaker,
          explicit: true,
        });
        await sendLongReply(ctx, `🎞️ Đã lưu ảnh GIF vào kho nhóm (tags: ${saved.tags.join(", ")}).`);
        return;
      }

      if (reply.sticker) {
        const saved = await mediaLibrary.saveMedia(ctx.chat.id, {
          id: reply.sticker.file_unique_id,
          kind: "sticker",
          mediaType: "sticker",
          telegramFileId: reply.sticker.file_id,
          emoji: reply.sticker.emoji,
          setName: reply.sticker.set_name,
          tags: tags.length > 0 ? tags : [reply.sticker.emoji ?? "sticker"],
          addedBy: speaker,
          explicit: true,
        });
        await sendLongReply(ctx, `🏷️ Đã lưu sticker vào kho nhóm (tags: ${saved.tags.join(", ")}).`);
        return;
      }

      if (reply.photo && reply.photo.length > 0) {
        const largest = reply.photo[reply.photo.length - 1]!;
        const doSavePhotoMeme = async (): Promise<void> => {
          const saved = await mediaLibrary.saveMedia(ctx.chat!.id, {
            id: largest.file_unique_id,
            kind: "meme",
            mediaType: "photo",
            telegramFileId: largest.file_id,
            tags: tags.length > 0 ? tags : ["meme"],
            addedBy: speaker,
            explicit: true,
          });
          await sendLongReply(ctx, `🖼️ Đã lưu ảnh meme vào kho nhóm (tags: ${saved.tags.join(", ")}).`);
        };

        if (
          isGroupChat(ctx.chat.type) &&
          deps.localFaceId &&
          deps.faceStore?.hasAnyTemplates() &&
          deps.faceConsent
        ) {
          const guardMode = await store.getGroupFaceGuardMode(ctx.chat.id);
          if (guardMode !== "off") {
            let tmpAbs: string | null = null;
            try {
              const dl = await downloadTelegramFileToSandbox(
                ctx,
                largest.file_id,
                `uploads/face-meme-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.jpg`,
                10 * 1024 * 1024,
              );
              tmpAbs = (await sandbox.resolveReadableImage(dl.savedPath)).absolutePath;
              const detected = await deps.localFaceId.extractFaces(tmpAbs);
              const matchedOthers = deps.faceStore
                .identifyFaces(detected)
                .filter((m) => m.userId !== ctx.from!.id);
              if (matchedOthers.length > 0) {
                const { promptText, keyboard } = deps.faceConsent.createPendingRequest({
                  chatId: ctx.chat.id,
                  requesterUserId: ctx.from.id,
                  requesterName: speaker,
                  actionKind: "savememe",
                  requestSummary: tags.length > 0 ? `tags: ${tags.join(", ")}` : "lưu ảnh làm meme nhóm",
                  matchedOthers,
                  onApproved: doSavePhotoMeme,
                });
                await ctx.reply(promptText, {
                  reply_markup: keyboard,
                  ...(ctx.msg ? { reply_parameters: { message_id: ctx.msg.message_id } } : {}),
                });
                return;
              }
            } catch {
              // Non-fatal
            } finally {
              if (tmpAbs) await fsPromises.unlink(tmpAbs).catch(() => undefined);
            }
          }
        }

        await doSavePhotoMeme();
        return;
      }

      await sendLongReply(ctx, "⚠️ Tin nhắn bạn reply không chứa ảnh, GIF hay sticker để lưu.");
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /savememe: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // === /addpack <pack_name|link> — Add a Telegram sticker pack to this group's expression library ===
  bot.command("addpack", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/addpack");
    if (!role || !ctx.chat || !ctx.from) return;

    const packArg = ctx.match.trim() || ctx.msg?.reply_to_message?.sticker?.set_name || "";
    if (!packArg) {
      await sendLongReply(
        ctx,
        "Cách dùng `/addpack`:\n• `/addpack <tên_bộ_sticker>` hoặc `/addpack https://t.me/addstickers/<tên>`\n• Hoặc bấm **Reply** vào 1 sticker bất kỳ rồi gõ `/addpack`.",
      );
      return;
    }

    try {
      const packs = await mediaLibrary.addStickerPack(ctx.chat.id, packArg);
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:addpack",
        target: packArg,
        status: "allowed",
      });
      await sendLongReply(
        ctx,
        `📦 Đã thêm bộ sticker **${packs[0]}** vào kho biểu cảm của nhóm! (Hiện có: ${packs.join(", ")})`,
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /addpack: ${err instanceof Error ? err.message : String(err)}`);
    }
  });


  return { executePhotoEdit };
}
