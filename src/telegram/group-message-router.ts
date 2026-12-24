import fsPromises from "node:fs/promises";
import type { Bot, Context, Filter } from "grammy";
import { parseAiEnvelope } from "../ai/action-schema.js";
import type { CliModelProvider } from "../ai/cli-provider.js";
import type { TextEmbedder } from "../ai/local-embedder.js";
import type { FaceIdEngine } from "../ai/local-face-id.js";
import { buildAgentPrompt, type ChatTurn } from "../ai/prompt-builder.js";
import type { GroupThreadTracker } from "../ai/thread-tracker.js";
import { clusterMessagesIntoThreads, formatThreadsForPrompt } from "../ai/topic-clusterer.js";
import type { AppConfig } from "../config/env.js";
import type { AdminGuard, CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { BotBridgeGuard } from "../security/bot-bridge-guard.js";
import type { EgressSanitizer } from "../security/egress-sanitizer.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { GlobalFaceStore } from "../storage/face-store.js";
import type { GroupMemoryDb } from "../storage/group-memory-db.js";
import type { GroupMemoryObserver } from "../storage/group-observer.js";
import type { GroupHistorySearch } from "../storage/history-search.js";
import { describeJobSchedule, type ScheduledJob } from "../storage/job-scheduler.js";
import type { KnowledgeStore } from "../storage/knowledge-store.js";
import type { MediaMemoryStore } from "../storage/media-memory.js";
import type { MemberRosterStore } from "../storage/member-roster.js";
import type { ActionExecutor } from "./action-executor.js";
import type { HandleAiQueryFn } from "./ai-query-pipeline.js";
import {
  isEmpathyOrEmotionCue,
  type EngagementEngine,
} from "./engagement-engine.js";
import type { ExpressionService } from "./expression-service.js";
import {
  detectDisparagingCaption,
  type FaceConsentManager,
} from "./face-consent.js";
import type { ExecutePhotoEditFn } from "./media-express-commands.js";
import type { MediaLibraryStore } from "./media-library.js";
import type { ObservedExternalBotMessage } from "./mtproto-observer.js";
import type { GroupPublisher } from "./publisher.js";

const MAX_TELEGRAM_MESSAGE = 3900;
const WAKE_EDIT_WINDOW_SECONDS = 5 * 60;
const MAX_EDITABLE_TEXTS = 2048;

export interface GroupMessageRouterDeps {
  config: AppConfig;
  sandbox: SandboxFs;
  adminGuard: AdminGuard;
  botBridgeGuard: BotBridgeGuard;
  egressSanitizer: EgressSanitizer;
  audit: AuditLogger;
  store: KnowledgeStore;
  observer: GroupMemoryObserver;
  memberRoster: MemberRosterStore;
  historySearch: GroupHistorySearch;
  memoryDb: GroupMemoryDb;
  aiProvider: CliModelProvider;
  mediaLibrary: MediaLibraryStore;
  expressionService: ExpressionService;
  engagementEngine: EngagementEngine;
  publisher: GroupPublisher;
  actionExecutor: ActionExecutor;
  chatHistories: Map<number, ChatTurn[]>;
  threadTracker: GroupThreadTracker;
  localEmbedder?: TextEmbedder | undefined;
  localFaceId?: FaceIdEngine | undefined;
  faceStore?: GlobalFaceStore | undefined;
  faceConsent?: FaceConsentManager | undefined;
  mediaMemory?: MediaMemoryStore | undefined;
  isGroupChat: (chatType: string | undefined) => boolean;
  getDisplayName: (ctx: Context) => string;
  escapeRegExp: (value: string) => string;
  extractReplyContext: (ctx: Context) => string | null;
  buildConversationTitle: (
    botName: string,
    chatType: string,
    chatTitle: string | undefined,
    callerName: string,
  ) => string;
  extractWakePrompt: (
    text: string,
    botWakeNames: string | string[],
    botUsername: string | undefined,
    isReplyToBot: boolean,
  ) => string | null;
  resolveRoleOrNotify: (ctx: Context, requireAdmin: boolean, actionName: string) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string, opts?: { allowLocalPaths?: boolean }) => Promise<number | undefined>;
  recordTurn: (chatId: number, speaker: string, text: string) => void;
  getOrWarmChatHistory: (chatId: number) => Promise<ChatTurn[]>;
  enqueueChatTask: (chatId: number, task: () => Promise<void>) => Promise<void>;
  downloadTelegramFileToSandbox: (
    ctx: Context,
    fileId: string,
    relPath: string,
    maxBytes: number,
  ) => Promise<{ savedPath: string; bytes: number }>;
  handleAiQuery: HandleAiQueryFn;
  executePhotoEdit: ExecutePhotoEditFn;
}

export function registerGroupMessageRouter(
  bot: Bot,
  deps: GroupMessageRouterDeps,
): {
  handleExternalBotMessage: (msg: ObservedExternalBotMessage) => Promise<void>;
  runScheduledJob: (job: ScheduledJob) => Promise<void>;
} {
  const {
    config,
    sandbox,
    adminGuard,
    botBridgeGuard,
    egressSanitizer,
    audit,
    store,
    observer,
    memberRoster,
    historySearch,
    memoryDb,
    aiProvider,
    mediaLibrary,
    expressionService,
    engagementEngine,
    publisher,
    actionExecutor,
    chatHistories,
    threadTracker,
    isGroupChat,
    getDisplayName,
    escapeRegExp,
    extractReplyContext,
    buildConversationTitle,
    extractWakePrompt,
    resolveRoleOrNotify,
    sendLongReply,
    recordTurn,
    getOrWarmChatHistory,
    enqueueChatTask,
    downloadTelegramFileToSandbox,
    handleAiQuery,
    executePhotoEdit,
  } = deps;

  // === Uploaded media with caption (/save <path> for Admin, or /postphoto /postvideo /postfile for all members) ===
  const handleUploadedMedia = async (
    ctx: Context,
    kind: "photo" | "video" | "file",
    fileId: string,
    defaultFileName: string,
  ): Promise<void> => {
    const caption = ctx.msg?.caption?.trim() ?? "";
    if (!caption || !ctx.chat || !ctx.from) return;

    if (caption.startsWith("/save")) {
      const role = await resolveRoleOrNotify(ctx, true, "/save");
      if (!role) return;

      const relPath = caption.replace(/^\/save(?:@\w+)?\s*/i, "").trim() || defaultFileName;
      const allowInternal = role === "owner" && !isGroupChat(ctx.chat.type);
      try {
        if (!allowInternal) {
          await sandbox.assertNotInternalPath(relPath);
        }
        const maxBytes = kind === "photo" ? 10 * 1024 * 1024 : 50 * 1024 * 1024;
        const { savedPath, bytes } = await downloadTelegramFileToSandbox(ctx, fileId, relPath, maxBytes);
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: `cmd:save_${kind}`,
          target: savedPath,
          status: "allowed",
        });
        await sendLongReply(ctx, `💾 Đã lưu vào sandbox: "${savedPath}" (${bytes} bytes).`);
      } catch (err) {
        await sendLongReply(ctx, `❌ Lỗi /save: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    const postCmd = kind === "photo" ? "/postphoto" : kind === "video" ? "/postvideo" : "/postfile";
    if (caption.startsWith(postCmd)) {
      const role = await resolveRoleOrNotify(ctx, false, postCmd);
      if (!role) return;
      if (!isGroupChat(ctx.chat.type)) {
        await sendLongReply(ctx, "Hãy gửi lệnh này trong nhóm mà bot có quyền Admin.");
        return;
      }
      const postCaption = caption.replace(new RegExp(`^${escapeRegExp(postCmd)}(?:@\\w+)?\\s*`, "i"), "").trim();
      try {
        const req = {
          targetChatId: ctx.chat.id,
          botId: ctx.me.id,
          telegramFileId: fileId,
          caption: postCaption || undefined,
        };
        if (kind === "photo") await publisher.publishPhoto(ctx.api, req);
        else if (kind === "video") await publisher.publishVideo(ctx.api, req);
        else await publisher.publishFile(ctx.api, req);
      } catch (err) {
        await sendLongReply(ctx, `❌ Không thể đăng: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  bot.on("message:photo", async (ctx) => {
    const largest = ctx.msg.photo[ctx.msg.photo.length - 1];
    if (!largest || !ctx.chat || !ctx.from || ctx.from.is_bot) return;

    const caption = ctx.msg.caption?.trim() ?? "";
    if (caption.startsWith("/save") || caption.startsWith("/postphoto")) {
      await handleUploadedMedia(ctx, "photo", largest.file_id, `uploads/photo-${Date.now()}.jpg`);
      return;
    }

    if (caption.startsWith("/savememe")) {
      const role = await resolveRoleOrNotify(ctx, false, "/savememe");
      if (!role) return;
      const rawTags = caption.replace(/^\/savememe(?:@\w+)?\s*/i, "").trim();
      const tags = rawTags
        .split(/[,;]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const speaker = getDisplayName(ctx);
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

    if (caption.startsWith("/edit")) {
      const role = await resolveRoleOrNotify(ctx, false, "/edit");
      if (!role) return;
      const editRequest = caption.replace(/^\/edit(?:@\w+)?\s*/i, "").trim();
      if (!editRequest) {
        await sendLongReply(ctx, "Cách dùng: gửi ảnh kèm caption `/edit <yêu cầu chỉnh sửa>`");
        return;
      }
      await executePhotoEdit(ctx, role, largest.file_id, editRequest);
      return;
    }

    // Natural wake caption on a sent photo (e.g., "Đây là ảnh của anh, Bé Bự biến anh thành Hulk nhé")
    if (!caption) return;

    if (ctx.chat.type === "private") {
      const role = await resolveRoleOrNotify(ctx, false, "dm:photo_chat");
      if (!role) return;
      void (async () => {
        try {
          const downloaded = await downloadTelegramFileToSandbox(
            ctx,
            largest.file_id,
            `uploads/ref-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.jpg`,
            10 * 1024 * 1024,
          );
          await handleAiQuery(ctx, caption, role, downloaded.savedPath);
        } catch (err) {
          await sendLongReply(ctx, `❌ Không tải được ảnh đính kèm: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
      return;
    }

    if (isGroupChat(ctx.chat.type)) {
      const isReplyToBot = ctx.msg.reply_to_message?.from?.id === ctx.me.id;
      const [groupAliases, memberAliases] = await Promise.all([
        store.getGroupAliases(ctx.chat.id),
        store.getMemberAliases(ctx.from.id),
      ]);
      const wakeNames = [config.botWakeName, ...groupAliases, ...memberAliases];
      const wakePrompt = extractWakePrompt(caption, wakeNames, ctx.me.username, isReplyToBot);
      if (!wakePrompt) {
        // Non-wake single photo WITH substantive caption:
        // First run Soft Reputation Shield (gentle tattle if disparaging another registered member in `full` mode)
        if (ctx.msg.media_group_id) return;
        if (!adminGuard.isGroupAllowed(ctx.chat.id)) return;
        if (await store.getGroupMuteState(ctx.chat.id)) return;

        const callerName = getDisplayName(ctx);
        if (
          deps.localFaceId &&
          deps.faceStore?.hasAnyTemplates() &&
          deps.faceConsent &&
          detectDisparagingCaption(caption)
        ) {
          const guardMode = await store.getGroupFaceGuardMode(ctx.chat.id);
          if (guardMode === "full") {
            void (async () => {
              let tmpAbs: string | null = null;
              try {
                const dl = await downloadTelegramFileToSandbox(
                  ctx,
                  largest.file_id,
                  `uploads/face-shield-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.jpg`,
                  10 * 1024 * 1024,
                );
                tmpAbs = (await sandbox.resolveReadableImage(dl.savedPath)).absolutePath;
                const detected = await deps.localFaceId!.extractFaces(tmpAbs);
                const matchedOthers = deps.faceStore!
                  .identifyFaces(detected)
                  .filter((m) => m.userId !== ctx.from!.id);
                if (matchedOthers.length > 0) {
                  const tattle = deps.faceConsent!.buildGentleTattleIfAllowed(
                    ctx.chat!.id,
                    callerName,
                    matchedOthers,
                  );
                  if (tattle) {
                    await sendLongReply(ctx, tattle);
                  }
                }
              } catch {
                // Non-fatal
              } finally {
                if (tmpAbs) await fsPromises.unlink(tmpAbs).catch(() => undefined);
              }
            })();
            return;
          }
        }

        const chatMode = await store.getGroupChatMode(ctx.chat.id);
        if (chatMode === "strict") return;

        const isReplyToOtherUser = Boolean(
          ctx.msg.reply_to_message && ctx.msg.reply_to_message.from?.id !== ctx.me.id,
        );
        const mentionsOtherUsername = /(?:^|\s)@([a-zA-Z0-9_]{3,32})\b/g.test(
          caption.replace(new RegExp(`@${ctx.me.username ?? "__none__"}`, "gi"), ""),
        );
        const recentTurns = await getOrWarmChatHistory(ctx.chat.id);

        const handoffPhotoToFullAi = async (auditAction: string, detail: string): Promise<void> => {
          const role = await adminGuard.resolveCallerRole(ctx.api, ctx.chat!.type, ctx.chat!.id, ctx.from!.id);
          if (role === "denied") return;
          await audit.log({
            chatId: ctx.chat!.id,
            userId: ctx.from!.id,
            ...(ctx.from!.username ? { username: ctx.from!.username } : {}),
            role,
            action: auditAction,
            target: `msg:${ctx.msg.message_id}`,
            status: "allowed",
            detail,
          });
          const downloaded = await downloadTelegramFileToSandbox(
            ctx,
            largest.file_id,
            `uploads/ref-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.jpg`,
            10 * 1024 * 1024,
          );
          await handleAiQuery(ctx, caption, role, downloaded.savedPath, true);
        };

        void (async () => {
          try {
            const [groupRules, customLimit] = await Promise.all([
              store.getGroupRules(ctx.chat.id),
              store.getGroupChatModeLimit(ctx.chat.id),
            ]);

            // Unified Tier-1 Per-User Floor check for photo captions (ADR-1)
            const follow = await engagementEngine.evaluateFollowUp({
              chatId: ctx.chat.id,
              mode: chatMode,
              limitPer30MinOverride: customLimit,
              botWakeName: config.botWakeName,
              speakerName: callerName,
              speakerUserId: ctx.from.id,
              text: `[Gửi ảnh kèm chú thích]: ${caption}`,
              isReplyToOtherUser,
              mentionsOtherUsername,
              recentTurns,
            });
            if (follow.shouldFollowUp) {
              await handoffPhotoToFullAi("engagement:photo_followup", `confidence=${follow.confidence}`);
              return;
            }

            if (chatMode !== "lurker" && chatMode !== "social" && chatMode !== "party") return;

            const memberInsightsSummary = memoryDb.formatMemberInsightForPrompt(ctx.chat.id, ctx.from.id);
            const decision = await engagementEngine.evaluateTier2({
              chatId: ctx.chat.id,
              mode: chatMode,
              limitPer30MinOverride: customLimit,
              botWakeName: config.botWakeName,
              speakerName: callerName,
              text: `[Gửi ảnh kèm chú thích]: ${caption}`,
              recentTurns,
              rulesHint: groupRules,
              memberInsightsSummary,
              isPhotoCaptionOnly: true,
              isMutedNow: async () => Boolean(await store.getGroupMuteState(ctx.chat.id)),
            });
            if (decision.action === "HANDOFF") {
              await handoffPhotoToFullAi("engagement:photo_handoff", decision.reason);
              return;
            }
            if (decision.action === "REACT_ONLY" && decision.emoji) {
              await expressionService
                .reactToMessage(ctx.api, ctx.chat.id, ctx.msg.message_id, decision.emoji)
                .catch(() => undefined);
            } else if (decision.action === "CHIME_IN" && decision.reply) {
              recordTurn(ctx.chat.id, config.botWakeName, decision.reply);
              engagementEngine.recordBotReply(ctx.chat.id, decision.reply, ctx.from.id, false);
              await sendLongReply(ctx, decision.reply);
            }
          } catch (err) {
            console.error("[PhotoCaptionEngagement] Evaluation error:", err);
          }
        })();
        return;
      }

      const role = await resolveRoleOrNotify(ctx, false, "group:photo_wake_chat");
      if (!role) return;

      void (async () => {
        try {
          const downloaded = await downloadTelegramFileToSandbox(
            ctx,
            largest.file_id,
            `uploads/ref-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.jpg`,
            10 * 1024 * 1024,
          );
          await handleAiQuery(ctx, wakePrompt, role, downloaded.savedPath);
        } catch (err) {
          await sendLongReply(ctx, `❌ Không tải được ảnh đính kèm: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    }
  });

  bot.on("message:animation", async (ctx) => {
    const anim = ctx.msg.animation;
    if (!anim || !ctx.chat || !ctx.from || ctx.from.is_bot) return;
    const caption = ctx.msg.caption?.trim() ?? "";
    if (!caption.startsWith("/savememe")) return;

    const role = await resolveRoleOrNotify(ctx, false, "/savememe");
    if (!role) return;
    const rawTags = caption.replace(/^\/savememe(?:@\w+)?\s*/i, "").trim();
    const tags = rawTags
      .split(/[,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const saved = await mediaLibrary.saveMedia(ctx.chat.id, {
      id: anim.file_unique_id,
      kind: "gif",
      mediaType: "animation",
      telegramFileId: anim.file_id,
      tags: tags.length > 0 ? tags : ["gif"],
      addedBy: getDisplayName(ctx),
      explicit: true,
    });
    await sendLongReply(ctx, `🎞️ Đã lưu ảnh GIF vào kho nhóm (tags: ${saved.tags.join(", ")}).`);
  });

  bot.on("message:sticker", async (ctx) => {
    const sticker = ctx.msg.sticker;
    const chat = ctx.chat;
    const from = ctx.from;
    if (!sticker || !chat || !from || from.is_bot || !isGroupChat(chat.type)) return;
    if (!adminGuard.isGroupAllowed(chat.id)) return;
    if (await store.getGroupMuteState(chat.id)) return;

    const emoji = sticker.emoji ?? "";
    const isReplyToBot = ctx.msg.reply_to_message?.from?.id === ctx.me.id;
    const chatMode = await store.getGroupChatMode(chat.id);

    if (isReplyToBot) {
      const role = await resolveRoleOrNotify(ctx, false, "group:sticker_reply");
      if (!role) return;
      const prompt = emoji
        ? `[Người dùng vừa reply bạn bằng 1 sticker mang biểu cảm ${emoji}] Hãy đáp lại tự nhiên ngắn gọn 1 câu.`
        : "[Người dùng vừa reply bạn bằng 1 sticker] Hãy đáp lại tự nhiên ngắn gọn 1 câu.";
      void handleAiQuery(ctx, prompt, role).catch(() => undefined);
      return;
    }

    if ((chatMode === "social" || chatMode === "party") && emoji && isEmpathyOrEmotionCue(emoji)) {
      const callerName = getDisplayName(ctx);
      const recentTurns = chatHistories.get(chat.id) ?? [];
      void (async () => {
        try {
          const memberInsightsSummary = memoryDb.formatMemberInsightForPrompt(chat.id, from.id);
          const groupRules = await store.getGroupRules(chat.id);
          const decision = await engagementEngine.evaluateTier2({
            chatId: chat.id,
            mode: chatMode,
            botWakeName: config.botWakeName,
            speakerName: callerName,
            text: `[Gửi sticker biểu cảm ${emoji}]`,
            recentTurns,
            rulesHint: groupRules,
            memberInsightsSummary,
            isMutedNow: async () => Boolean(await store.getGroupMuteState(chat.id)),
          });
          if (decision.action === "REACT_ONLY" && decision.emoji) {
            await expressionService
              .reactToMessage(ctx.api, chat.id, ctx.msg.message_id, decision.emoji)
              .catch(() => undefined);
          } else if (decision.action === "CHIME_IN" && decision.reply) {
            recordTurn(chat.id, config.botWakeName, decision.reply);
            engagementEngine.recordBotReply(chat.id, decision.reply, from.id, false);
            await sendLongReply(ctx, decision.reply);
          }
        } catch (err) {
          console.error("[StickerEngagement] Evaluation error:", err);
        }
      })();
    }
  });

  bot.on("message:video", async (ctx) => {
    const video = ctx.msg.video;
    await handleUploadedMedia(
      ctx,
      "video",
      video.file_id,
      `uploads/${video.file_name || `video-${Date.now()}.mp4`}`,
    );
  });

  bot.on("message:document", async (ctx) => {
    const doc = ctx.msg.document;
    await handleUploadedMedia(
      ctx,
      "file",
      doc.file_id,
      `uploads/${doc.file_name || `file-${Date.now()}.bin`}`,
    );
  });

  // === Automatic Conversation Creation when Bot Joins a New Group ===
  bot.on("my_chat_member", async (ctx) => {
    const chat = ctx.chat;
    if (!chat || !isGroupChat(chat.type)) return;

    const oldStatus = ctx.myChatMember.old_chat_member.status;
    const newStatus = ctx.myChatMember.new_chat_member.status;
    const wasOut = oldStatus === "left" || oldStatus === "kicked";
    const isNowIn = newStatus === "member" || newStatus === "administrator";
    const isNowOut = newStatus === "left" || newStatus === "kicked";

    const sessionKey = `chat:${chat.id}`;

    if (isNowOut) {
      await aiProvider.resetSession(sessionKey).catch(() => undefined);
      chatHistories.delete(chat.id);
      return;
    }

    if (!wasOut || !isNowIn || !adminGuard.isGroupAllowed(chat.id)) {
      return;
    }

    const chatTitle = "title" in chat ? chat.title : String(chat.id);
    const conversationTitle = buildConversationTitle(
      config.botWakeName,
      chat.type,
      chatTitle,
      "Group",
    );

    void enqueueChatTask(chat.id, async () => {
      try {
        const [rulesMarkdown, memoryMarkdown] = await Promise.all([
          store.getGroupRules(chat.id),
          store.getGroupMemory(chat.id),
        ]);

        const bootstrapPrompt = buildAgentPrompt({
          operationCapabilities: actionExecutor.getOperationCapabilities?.(),
          botWakeName: config.botWakeName,
          rulesMarkdown,
          memoryMarkdown,
          callerName: "Hệ thống nhóm",
          callerIsAdmin: false,
          allowActions: false,
          userPrompt: `Bạn vừa được thêm vào nhóm Telegram "${chatTitle}". Hãy chào ngắn gọn anh em trong nhóm (1-2 câu đúng chất ${config.botWakeName}) và nhắc mọi người có thể gọi "${config.botWakeName} <câu hỏi>" hoặc gõ /help để xem lệnh.`,
        });

        const res = await aiProvider.generate(bootstrapPrompt, {
          sessionKey,
          conversationTitle,
        });

        const adminNote =
          newStatus === "administrator"
            ? "✅ Bot đã có quyền Admin (sẵn sàng đăng ảnh/video/file/link)."
            : "ℹ️ Để dùng lệnh đăng ảnh/video/file/link (/postphoto, /postvideo, /postfile, /postlink), Admin nhóm vui lòng cấp quyền Admin cho bot.";

        await ctx.api.sendMessage(
          chat.id,
          `${res.text.trim()}\n\n💬 Phiên hội thoại riêng đã được khởi tạo: ${conversationTitle}\n${adminNote}`,
        );
      } catch (err) {
        console.error(`[Join Group] Failed to initialize conversation for chat ${chat.id}:`, err);
        await ctx.api
          .sendMessage(
            chat.id,
            `🤖 ${config.botWakeName} đã vào nhóm "${chatTitle}"! Gọi "${config.botWakeName} <câu hỏi>" hoặc /help để bắt đầu.`,
          )
          .catch(() => undefined);
      }
    });
  });

  // === Natural Chat Listener ("Cục Súc ...", @mention, Reply, Owner DM) ===
  // An edit may add a wake name to an unanswered text. Only retain identities,
  // never message bodies. A missing original (including after a restart) is inert.
  const editable = new Map<string, number>();
  const onText = async (ctx: Filter<Context, "message:text"> | Filter<Context, "edited_message:text">) => {
    const text = ctx.msg.text.trim();
    if (!text || text.startsWith("/")) {
      return;
    }

    const chat = ctx.chat;
    const from = ctx.from;
    if (!chat || !from || from.is_bot) return;

    if (chat.type === "private") {
      if (ctx.editedMessage) return;
      const role = await resolveRoleOrNotify(ctx, false, "dm:chat");
      if (!role) return;
      void handleAiQuery(ctx, text, role).catch((err) => {
        console.error("[dm:chat] Unhandled error:", err);
      });
      return;
    }

    if (isGroupChat(chat.type)) {
      const msg = ctx.msg;
      const key = [chat.id, msg.message_thread_id ?? 0, from.id, msg.message_id].join(":");
      const edited = ctx.editedMessage;
      const now = Math.floor(Date.now() / 1000);
      const eligible = !msg.sender_chat && !msg.forward_origin && Number.isSafeInteger(msg.date)
        && now - msg.date <= WAKE_EDIT_WINDOW_SECONDS;
      if (edited && (!eligible || editable.get(key) !== msg.date || edited.edit_date < msg.date
        || edited.edit_date - msg.date > WAKE_EDIT_WINDOW_SECONDS)) return;
      const isReplyToBot = ctx.msg.reply_to_message?.from?.id === ctx.me.id;
      const [groupAliases, memberAliases] = await Promise.all([
        store.getGroupAliases(chat.id),
        store.getMemberAliases(from.id),
      ]);
      const wakeNames = [config.botWakeName, ...groupAliases, ...memberAliases];
      const wakePrompt = extractWakePrompt(text, wakeNames, ctx.me.username, isReplyToBot);
      if (wakePrompt) {
        // Claim synchronously before any role check or asynchronous side effect.
        if (edited && (!editable.delete(key) || !adminGuard.isGroupAllowed(chat.id) || await store.getGroupMuteState(chat.id))) return;
        const role = await resolveRoleOrNotify(ctx, false, "group:wake_chat");
        if (!role) return;
        void handleAiQuery(ctx, wakePrompt, role).catch((err) => {
          console.error("[group:wake_chat] Unhandled error:", err);
        });
        return;
      }

      if (edited) return;
      // 2-Tier Conversational Engagement Engine (Tier 1: 90–120s Follow-up Floor | Tier 2: Lurker/Social/Party)
      if (!adminGuard.isGroupAllowed(chat.id)) return;
      if (await store.getGroupMuteState(chat.id)) return;

      if (eligible) {
        for (const [id, created] of editable) {
          if (editable.size < MAX_EDITABLE_TEXTS && now - created <= WAKE_EDIT_WINDOW_SECONDS) break;
          editable.delete(id);
        }
        editable.set(key, msg.date);
      }
      const claimOriginal = () => !eligible || editable.delete(key);
      const chatMode = await store.getGroupChatMode(chat.id);
      if (chatMode === "strict") return;

      const callerName = getDisplayName(ctx);
      const replyTarget = ctx.msg.reply_to_message?.from;
      const isReplyToOtherUser = Boolean(replyTarget && replyTarget.id !== ctx.me.id);
      const mentionedUsernames = [...text.matchAll(/@([a-zA-Z0-9_]{3,})/g)].map((m) =>
        m[1]!.toLowerCase(),
      );
      const selfUserLower = ctx.me.username?.toLowerCase() ?? "";
      const mentionsOtherUsername = mentionedUsernames.some((u) => u !== selfUserLower);
      const recentTurns = await getOrWarmChatHistory(chat.id);

      // Non-blocking evaluation on fast proxy / __utility__ lane (never blocks main chat queue!)
      void (async () => {
        try {
          const [groupRules, customLimit] = await Promise.all([
            store.getGroupRules(chat.id),
            store.getGroupChatModeLimit(chat.id),
          ]);

          // Tier 1: Check natural follow-up without wake-name
          const follow = await engagementEngine.evaluateFollowUp({
            chatId: chat.id,
            mode: chatMode,
            limitPer30MinOverride: customLimit,
            botWakeName: config.botWakeName,
            speakerName: callerName,
            speakerUserId: from.id,
            text,
            isReplyToOtherUser,
            mentionsOtherUsername,
            recentTurns,
          });

          if (follow.shouldFollowUp) {
            if (!claimOriginal()) return;
            const role = await adminGuard.resolveCallerRole(ctx.api, chat.type, chat.id, from.id);
            if (role !== "denied") {
              await audit.log({
                chatId: chat.id,
                userId: from.id,
                ...(from.username ? { username: from.username } : {}),
                role,
                action: "engagement:followup",
                target: `msg:${ctx.msg.message_id}`,
                status: "allowed",
                detail: `confidence=${follow.confidence}`,
              });
              await handleAiQuery(ctx, text, role, undefined, true);
            }
            return;
          }

          // Tier 2: Spontaneous lurker / social / party engagement (budgeted, jittered, anti-collision)
          const memberInsightsSummary = memoryDb.formatMemberInsightForPrompt(chat.id, from.id);
          const replyContext = extractReplyContext(ctx) ?? undefined;
          const decision = await engagementEngine.evaluateTier2({
            chatId: chat.id,
            mode: chatMode,
            limitPer30MinOverride: customLimit,
            botWakeName: config.botWakeName,
            speakerName: callerName,
            text,
            recentTurns,
            rulesHint: groupRules,
            memberInsightsSummary,
            replyContext,
            isMutedNow: async () => Boolean(await store.getGroupMuteState(chat.id)),
          });

          if (decision.action === "SILENT" || !claimOriginal()) return;

          if (decision.action === "HANDOFF") {
            const role = await adminGuard.resolveCallerRole(ctx.api, chat.type, chat.id, from.id);
            if (role !== "denied") {
              await audit.log({
                chatId: chat.id,
                userId: from.id,
                ...(from.username ? { username: from.username } : {}),
                role,
                action: "engagement:tool_handoff",
                target: `msg:${ctx.msg.message_id}`,
                status: "allowed",
                detail: decision.reason,
              });
              await handleAiQuery(ctx, text, role, undefined, true);
            }
            return;
          }

          if (decision.action === "REACT_ONLY" && decision.emoji) {
            await expressionService
              .reactToMessage(ctx.api, chat.id, ctx.msg.message_id, decision.emoji)
              .catch(() => undefined);
            await audit.log({
              chatId: chat.id,
              userId: from.id,
              ...(from.username ? { username: from.username } : {}),
              role: "ambient",
              action: `engagement:${chatMode}:react`,
              target: `msg:${ctx.msg.message_id}`,
              status: "allowed",
              detail: `score=${decision.score} emoji=${decision.emoji}`,
            });
            return;
          }

          if (decision.action === "CHIME_IN" && decision.reply) {
            recordTurn(chat.id, config.botWakeName, decision.reply);
            engagementEngine.recordBotReply(chat.id, decision.reply, from.id, false);
            const sentMsgId = await sendLongReply(ctx, decision.reply);
            threadTracker.recordBotTurn(chat.id, config.botWakeName, decision.reply, {
              messageId: sentMsgId,
              replyToMessageId: ctx.msg.message_id,
            });
            if (decision.emoji) {
              void expressionService
                .reactToMessage(ctx.api, chat.id, ctx.msg.message_id, decision.emoji)
                .catch(() => undefined);
            }
            if (decision.mediaMood) {
              void expressionService
                .sendSticker(ctx.api, chat.id, decision.mediaMood, ctx.msg.message_id)
                .catch(() => undefined);
            }
            await audit.log({
              chatId: chat.id,
              userId: from.id,
              ...(from.username ? { username: from.username } : {}),
              role: "ambient",
              action: `engagement:${chatMode}:chime_in`,
              target: `msg:${ctx.msg.message_id}`,
              status: "allowed",
              detail: `score=${decision.score}`,
            });
          }
        } catch (err) {
          console.error("[EngagementEngine] Evaluation error:", err);
        }
      })();
    }
  };
  bot.on("message:text", onText);
  bot.on("edited_message:text", onText);

  // === Handler for External Bot Messages Delivered by Read-Only MTProto Observer ===
  const handleExternalBotMessage = async (msg: ObservedExternalBotMessage): Promise<void> => {
    const botUsername = bot.isInited() ? bot.botInfo.username : undefined;
    botBridgeGuard.setSelfBotUsername(botUsername);

    const groupAliases = await store.getGroupAliases(msg.chatId);
    const wakeNames = [config.botWakeName, ...groupAliases];
    const wakePrompt = extractWakePrompt(msg.text, wakeNames, botUsername, false);
    const decision = botBridgeGuard.evaluate(
      msg.chatId,
      msg.botUsername,
      msg.messageId,
      wakePrompt !== null,
    );

    if (decision.action === "ignore") {
      return;
    }

    const speaker = `${msg.botDisplayName} (@${msg.botUsername} [BOT])`;
    engagementEngine.recordExternalBotActivity(msg.chatId);
    recordTurn(msg.chatId, speaker, msg.text);
    await threadTracker
      .ingestMessage({
        chatId: msg.chatId,
        messageId: msg.messageId,
        userId: msg.botUserId,
        speaker,
        text: msg.text,
        isBot: true,
      })
      .catch(() => undefined);
    await observer.observe({
      timestamp: msg.createdAt, messageId: msg.messageId, topicId: msg.topicId,
      replyToMessageId: msg.replyToMessageId, origin: "mtproto-live",
      chatId: msg.chatId,
      userId: msg.botUserId,
      speaker,
      kind: "text",
      content: msg.text,
    });

    await audit.log({
      chatId: msg.chatId,
      userId: msg.botUserId,
      username: msg.botUsername,
      role: "external_bot",
      action: `mtproto:${decision.action}`,
      target: `msg:${msg.messageId}`,
      status: "allowed",
      detail: decision.reason,
    });

    if (decision.action !== "reply_allowed" || !wakePrompt) {
      return;
    }

    if (await store.getGroupMuteState(msg.chatId)) {
      return;
    }

    void enqueueChatTask(msg.chatId, async () => {
      const sendTyping = (): void => {
        void bot.api.sendChatAction(msg.chatId, "typing").catch(() => undefined);
      };
      sendTyping();
      const typingTimer = setInterval(sendTyping, 4_000);

      try {
        const [rulesMarkdown, memoryMarkdown, groupLongTermMemory] = await Promise.all([
          store.getGroupRules(msg.chatId),
          store.getGroupMemory(msg.chatId),
          store.getGroupLongTermMemory(msg.chatId),
        ]);

        // External bots NEVER get action execution privileges (strict prompt-injection defense)
        const fullPrompt = buildAgentPrompt({
          operationCapabilities: actionExecutor.getOperationCapabilities?.(),
          botWakeName: config.botWakeName,
          rulesMarkdown,
          memoryMarkdown,
          groupLongTermMemory,
          groupBotAliases: groupAliases,
          callerName: speaker,
          callerIsAdmin: false,
          allowActions: false,
          userPrompt: `[Tin nhắn từ bot khác trong nhóm: ${speaker}] ${wakePrompt}`,
          recentTurns: chatHistories.get(msg.chatId) ?? [],
        });

        const conversationTitle = buildConversationTitle(
          config.botWakeName,
          "supergroup",
          msg.chatTitle ?? String(msg.chatId),
          speaker,
        );
        const result = await aiProvider.generate(fullPrompt, {
          sessionKey: `chat:${msg.chatId}`,
          conversationTitle,
        });
        const replyText = parseAiEnvelope(result.text).reply.trim();
        if (!replyText) return;

        const outgoingText = egressSanitizer.sanitize(replyText).slice(0, MAX_TELEGRAM_MESSAGE);
        try {
          await bot.api.sendMessage(msg.chatId, outgoingText, {
            reply_parameters: {
              message_id: msg.messageId,
              allow_sending_without_reply: true,
            },
          });
        } catch {
          // Telegram Bot API hides other bots' message_ids when our bot lacks access;
          // fall back cleanly to sending directly into the group chat.
          await bot.api.sendMessage(msg.chatId, outgoingText);
        }
        botBridgeGuard.recordBotReplySent(msg.chatId);
        recordTurn(msg.chatId, config.botWakeName, replyText);
      } catch (err) {
        console.error("[ExternalBotHandler] Failed to reply to external bot:", err);
      } finally {
        clearInterval(typingTimer);
      }
    });
  };

  // === Scheduled Job Executor (runs per-group cron/reminder tasks cleanly in chat lane) ===
  const runScheduledJob = async (job: ScheduledJob): Promise<void> => {
    await enqueueChatTask(job.chatId, async () => {
      try {
        if (job.mode === "text") {
          const safePrompt = egressSanitizer.sanitize(job.prompt).slice(0, MAX_TELEGRAM_MESSAGE);
          await bot.api.sendMessage(job.chatId, safePrompt);
          recordTurn(job.chatId, config.botWakeName, safePrompt);
          await audit.log({
            chatId: job.chatId,
            userId: 0,
            role: "system",
            action: "job:run_text",
            target: `job:${job.id}`,
            status: "allowed",
          });
          return;
        }

        const sendTyping = (): void => {
          void bot.api.sendChatAction(job.chatId, "typing").catch(() => undefined);
        };
        sendTyping();
        const typingTimer = setInterval(sendTyping, 4_000);

        try {
          const isGroup = job.chatId < 0;
          if (isGroup) {
            await memberRoster.syncAdmins(job.chatId, bot.api);
          }

          const [
            rulesMarkdown,
            memoryMarkdown,
            groupLongTermMemory,
            groupAliases,
            groupMembersSummary,
            preferProvider,
          ] = await Promise.all([
            isGroup ? store.getGroupRules(job.chatId) : store.getRules(),
            isGroup ? store.getGroupMemory(job.chatId) : store.getMemory(),
            isGroup ? store.getGroupLongTermMemory(job.chatId) : Promise.resolve(undefined),
            isGroup ? store.getGroupAliases(job.chatId) : Promise.resolve(undefined),
            isGroup ? memberRoster.formatForPrompt(job.chatId) : Promise.resolve(undefined),
            isGroup ? store.getGroupPreferredModel(job.chatId) : Promise.resolve("agy" as const),
          ]);

          let scheduledInstruction: string;
          let allowScheduledMediaActions = false;

          if (job.mode === "digest") {
            const daily = await historySearch.getDailyTranscriptLines(job.chatId);
            if (daily.lines.length === 0) {
              // No messages today -> stay quiet instead of posting empty digest
              return;
            }
            const parsedMessages = daily.lines.map((line) => {
              const m = line.match(/^\[([^\]]*)\]\s+([^:]+):\s*([\s\S]*)$/);
              if (m) {
                return { timestamp: m[1] ?? "", speaker: m[2] ?? "Member", text: m[3] ?? "" };
              }
              return { timestamp: "", speaker: "Member", text: line };
            });
            const threads = await clusterMessagesIntoThreads(
              parsedMessages,
              deps.localEmbedder,
              { maxThreads: 8 },
            );
            const threadedLog = formatThreadsForPrompt(threads, 6500);
            scheduledInstruction = [
              `[TÓM TẮT CUỐI NGÀY THEO CỤM CHỦ ĐỀ (DAILY DIGEST — ${daily.dateKey})]`,
              `Yêu cầu: ${job.prompt}`,
              "Dựa trên log hội thoại thật hôm nay (đã gom sẵn thành các cụm chủ đề) dưới đây, hãy tóm tắt mạch lạc theo từng chủ đề chính, gồm: 1) Điểm chính / quyết định, 2) Link / tài liệu nổi bật (nếu có), 3) Việc cần làm tiếp theo (nếu có). Tuyệt đối không bịa thêm ngoài log.",
              "",
              threadedLog,
            ].join("\n");
          } else {
            allowScheduledMediaActions = true;
            scheduledInstruction = [
              `[TÁC VỤ LỊCH TỰ ĐỘNG (JOB #${job.id}) — ĐẾN GIỜ THỰC THI]`,
              `Lịch: ${describeJobSchedule(job)} (giờ Việt Nam).`,
              `Yêu cầu cần thực hiện ngay trong nhóm này: ${job.prompt}`,
              `LƯU Ý BẮT BUỘC:`,
              `- Nếu yêu cầu nhắc tên/chúc từng thành viên, CHỈ nhắc các thành viên có mặt trong mục DANH SÁCH THÀNH VIÊN ĐÃ GHI NHẬN TRONG NHÓM NÀY (không tự bịa hoặc mượn tên người từ nhóm khác).`,
              `- Nếu yêu cầu có đính kèm ảnh/thiệp/meme/sticker, bạn ĐƯỢC PHÉP trả về JSON kèm action \`generate_photo\` hoặc \`send_meme\` / \`send_sticker\`.`,
              `- Nếu chỉ cần lời nhắn text thì trả về trực tiếp nội dung tự nhiên để gửi thẳng vào nhóm.`,
            ].join("\n");
          }

          const fullPrompt = buildAgentPrompt({
            operationCapabilities: actionExecutor.getOperationCapabilities?.(),
            botWakeName: config.botWakeName,
            rulesMarkdown,
            memoryMarkdown,
            groupLongTermMemory,
            groupBotAliases: groupAliases,
            ...(groupMembersSummary ? { groupMembersSummary } : {}),
            isScheduledJob: true,
            callerName: `Lịch tự động (${job.createdBy})`,
            callerIsAdmin: false,
            allowActions: allowScheduledMediaActions,
            userPrompt: scheduledInstruction,
            recentTurns: chatHistories.get(job.chatId) ?? [],
          });

          const result = await aiProvider.generate(fullPrompt, {
            sessionKey: `chat:${job.chatId}`,
            conversationTitle: `Trò chuyện với ${config.botWakeName} - Group ${job.chatId}`,
            preferProvider,
          });

          const envelope = parseAiEnvelope(result.text);
          const outgoing = egressSanitizer.sanitize(envelope.reply.trim());

          if (outgoing) {
            for (let i = 0; i < outgoing.length; i += MAX_TELEGRAM_MESSAGE) {
              await bot.api.sendMessage(job.chatId, outgoing.slice(i, i + MAX_TELEGRAM_MESSAGE));
            }
            recordTurn(job.chatId, config.botWakeName, outgoing);
          }

          // Execute safe media/expression actions for scheduled AI jobs (strictly non-admin)
          const safeJobActions = envelope.actions.filter((a) =>
            ["generate_photo", "send_meme", "send_sticker", "send_gif", "send_dice"].includes(a.type),
          );
          if (allowScheduledMediaActions && safeJobActions.length > 0) {
            await actionExecutor.executeAll(safeJobActions, {
              api: bot.api,
              botId: bot.botInfo.id,
              chatId: job.chatId,
              isGroupChat: isGroup,
              userId: 0,
              imageRequest: { current: job.prompt },
              displayName: `Job #${job.id}`,
              role: "member",
            });
          }

          await audit.log({
            chatId: job.chatId,
            userId: 0,
            role: "system",
            action: job.mode === "digest" ? "job:run_digest" : "job:run_ai",
            target: `job:${job.id}`,
            status: "allowed",
          });
        } finally {
          clearInterval(typingTimer);
        }
      } catch (err) {
        const msg = egressSanitizer.sanitizeError(err);
        await audit.log({
          chatId: job.chatId,
          userId: 0,
          role: "system",
          action: "job:run",
          target: `job:${job.id}`,
          status: "error",
          detail: msg,
        });
        throw err;
      }
    });
  };


  return { handleExternalBotMessage, runScheduledJob };
}
