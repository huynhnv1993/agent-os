import type { Bot, Context } from "grammy";
import type { CausalSelfImprovementEngine } from "../ai/causal-engine.js";
import type { CliModelProvider } from "../ai/cli-provider.js";
import type { CognitiveAutoCompiler } from "../ai/cognitive-compiler.js";
import type { CognitiveRagEngine } from "../ai/cognitive-rag.js";
import type { ExperienceReflector } from "../ai/experience-reflector.js";
import type { GroupPulseAnalyzer } from "../ai/group-pulse-analyzer.js";
import type { PollinationsImageGenerator } from "../ai/image-generator.js";
import type { TextEmbedder } from "../ai/local-embedder.js";
import type { FaceIdEngine } from "../ai/local-face-id.js";
import type { LocalMlCoordinator } from "../ai/local-ml-coordinator.js";
import type { VoiceTranscriber } from "../ai/local-transcriber.js";
import type { MemberProfiler } from "../ai/member-profiler.js";
import type { MemoryConsolidator } from "../ai/memory-consolidator.js";
import type { ChatTurn } from "../ai/prompt-builder.js";
import type { ContextualQueryRewriter } from "../ai/query-rewriter.js";
import { GroupThreadTracker } from "../ai/thread-tracker.js";
import type { AppConfig } from "../config/env.js";
import type { AdminGuard, CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { BotBridgeGuard } from "../security/bot-bridge-guard.js";
import type { EgressSanitizer } from "../security/egress-sanitizer.js";
import type { MetricsStore } from "../security/metrics-store.js";
import type { ProcessWatchdog } from "../security/process-watchdog.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { AnalyticsEngineDb } from "../storage/analytics-engine-db.js";
import type { CausalLearningDb } from "../storage/causal-learning-db.js";
import type { CognitiveAssetStore } from "../storage/cognitive-asset-store.js";
import type { DatasetExporter } from "../storage/dataset-exporter.js";
import type { WorkspaceDiskGc } from "../storage/disk-gc.js";
import type { DynamicDomainRegistry } from "../storage/domain-registry.js";
import type { EntityGraphStore } from "../storage/entity-graph.js";
import type { GlobalFaceStore } from "../storage/face-store.js";
import type { GlobalPersonaStore } from "../storage/global-persona-store.js";
import {
  extractMentionedUsernames,
  type GroupMemoryDb,
} from "../storage/group-memory-db.js";
import type { GroupMemoryObserver } from "../storage/group-observer.js";
import type { GroupHistorySearch } from "../storage/history-search.js";
import type { JobScheduler, ScheduledJob } from "../storage/job-scheduler.js";
import type { GroupSyncService } from "../storage/group-sync-service.js";
import type { KnowledgeStore } from "../storage/knowledge-store.js";
import type { GroupLedgerStore } from "../storage/ledger-store.js";
import type { LessonQueueStore } from "../storage/lesson-queue.js";
import type { MediaMemoryStore } from "../storage/media-memory.js";
import type { MemberRosterStore } from "../storage/member-roster.js";
import type { CollectorPluginRegistry } from "../tools/collector-plugins.js";
import type { ActionExecutor } from "./action-executor.js";
import { AvatarConsent, type ApprovedAvatarReader } from "./avatar-consent.js";
import { createAiQueryPipeline } from "./ai-query-pipeline.js";
import { registerBrainCommands } from "./brain-commands.js";
import { registerChatControlCommands } from "./chat-control-commands.js";
import { registerDiagnoseCommands } from "./diagnose-commands.js";
import { registerDomainCommands } from "./domain-commands.js";
import type { EngagementEngine } from "./engagement-engine.js";
import type { ExpressionService } from "./expression-service.js";
import { registerFaceCommands } from "./face-commands.js";
import type { FaceConsentManager } from "./face-consent.js";
import { registerGroupMessageRouter } from "./group-message-router.js";
import { registerHealthCommand } from "./health-command.js";
import {
  registerIntelligenceCommands,
  type TelegramHistorySyncResult,
} from "./intelligence-commands.js";
import { registerMediaDownloadCommands } from "./media-download-commands.js";
import { registerMediaExpressCommands } from "./media-express-commands.js";
import { BoundedSerialQueue, registerMediaIngestHandlers } from "./media-ingest.js";
import type { MediaLibraryStore } from "./media-library.js";
import type { HistoricalGroupPhotoItem, ObservedExternalBotMessage } from "./mtproto-observer.js";
import { registerProfileCommands } from "./profile-commands.js";
import type { GroupPublisher } from "./publisher.js";
import { registerRuleMemoryCommands } from "./rule-memory-commands.js";
import { registerWorkspaceAdminCommands } from "./workspace-admin-commands.js";

export interface BotDependencies {
  readApprovedAvatar?: ApprovedAvatarReader;
  config: AppConfig;
  sandbox: SandboxFs;
  adminGuard: AdminGuard;
  botBridgeGuard: BotBridgeGuard;
  egressSanitizer: EgressSanitizer;
  audit: AuditLogger;
  store: KnowledgeStore;
  observer: GroupMemoryObserver;
  memberRoster: MemberRosterStore;
  jobScheduler: JobScheduler;
  historySearch: GroupHistorySearch;
  ledgerStore: GroupLedgerStore;
  metricsStore: MetricsStore;
  memoryDb: GroupMemoryDb;
  localEmbedder?: TextEmbedder | undefined;
  localTranscriber?: VoiceTranscriber | undefined;
  localFaceId?: FaceIdEngine | undefined;
  mlCoordinator?: LocalMlCoordinator | undefined;
  diskGc?: WorkspaceDiskGc | undefined;
  processWatchdog?: ProcessWatchdog | undefined;
  globalPersona?: GlobalPersonaStore | undefined;
  getMtprotoRunning?: (() => boolean) | undefined;
  fetchRecentGroupPhotos?: ((chatId: number, limit: number) => Promise<HistoricalGroupPhotoItem[]>) | undefined;
  faceStore?: GlobalFaceStore | undefined;
  faceConsent?: FaceConsentManager | undefined;
  entityGraph?: EntityGraphStore | undefined;
  mediaMemory?: MediaMemoryStore | undefined;
  lessonQueue?: LessonQueueStore | undefined;
  analyticsDb?: AnalyticsEngineDb | undefined;
  experienceReflector?: ExperienceReflector | undefined;
  cognitiveStore?: CognitiveAssetStore | undefined;
  cognitiveRag?: CognitiveRagEngine | undefined;
  cognitiveCompiler?: CognitiveAutoCompiler | undefined;
  domainRegistry?: DynamicDomainRegistry | undefined;
  collectorPlugins?: CollectorPluginRegistry | undefined;
  causalDb?: CausalLearningDb | undefined;
  causalEngine?: CausalSelfImprovementEngine | undefined;
  syncTelegramHistory?:
    | ((
        chatId: number,
        options?: { hoursBack?: number | undefined; limit?: number | undefined },
      ) => Promise<TelegramHistorySyncResult>)
    | undefined;
  groupSyncService?: GroupSyncService | undefined;
  downloadMtprotoMedia?:
    | ((
        chatId: number,
        messageId: number,
      ) => Promise<{ buffer: Buffer; fileName?: string; mimeType?: string } | null>)
    | undefined;
  queryRewriter?: ContextualQueryRewriter | undefined;
  memberProfiler: MemberProfiler;
  groupPulseAnalyzer?: GroupPulseAnalyzer | undefined;
  memoryConsolidator?: MemoryConsolidator | undefined;
  datasetExporter: DatasetExporter;
  aiProvider: CliModelProvider;
  imageGenerator: PollinationsImageGenerator;
  mediaLibrary: MediaLibraryStore;
  expressionService: ExpressionService;
  engagementEngine: EngagementEngine;
  publisher: GroupPublisher;
  actionExecutor: ActionExecutor;
}

export interface CommandController {
  handleExternalBotMessage: (msg: ObservedExternalBotMessage) => Promise<void>;
  runScheduledJob: (job: ScheduledJob) => Promise<void>;
}

const MAX_TELEGRAM_MESSAGE = 3900;
const MAX_CHAT_HISTORY = 16;

function stripVietnameseAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks if a group text message addresses the bot via:
 * 1) @BotUsername mention anywhere in the message
 * 2) Wake phrase (default "Cục Súc" or any personal alias set by this sender) ANYWHERE in the message
 * 3) Direct reply to a bot message
 */
export function extractWakePrompt(
  text: string,
  botWakeNames: string | string[],
  botUsername: string | undefined,
  isReplyToBot: boolean,
): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (botUsername) {
    const mentionRegex = new RegExp(`@${escapeRegExp(botUsername)}\\b`, "i");
    if (mentionRegex.test(trimmed)) {
      const cleaned = trimmed.replace(mentionRegex, "").trim();
      return cleaned || trimmed;
    }
  }

  const nameList = Array.isArray(botWakeNames) ? botWakeNames : [botWakeNames];
  const normalizedText = stripVietnameseAccents(trimmed).toLowerCase();

  // Guard 1: If message clearly addresses ANOTHER bot at the start (e.g., "Cáp ơi em...", "@Cap_Tan_Bot ...", "Nở ơi..."),
  // do NOT wake on an incidental third-person mention of our alias later in the text (e.g., "...có làm đc như bự ko").
  if (!isReplyToBot) {
    const startsWithOtherBotMention = /^@[a-z0-9_]+bot\b/i.test(trimmed);
    const startsWithOtherBotVocative =
      /^[\s.,!?-]*(?:cap\s*tan|cap|no|linh\s*nhi)(?:\s+(?:oi|em|a|nha|nhe|ne|giup|tra\s+loi|lam)\b|[,:\n])/i.test(
        normalizedText,
      );
    if (startsWithOtherBotMention || startsWithOtherBotVocative) {
      return null;
    }
  }

  for (const rawName of nameList) {
    const normalizedWake = stripVietnameseAccents(rawName.trim())
      .toLowerCase()
      .replace(/\s+/g, " ");
    if (!normalizedWake) continue;

    const wakePattern = normalizedWake
      .split(" ")
      .map((token) => escapeRegExp(token))
      .join("\\s+");
    const anywhereRegex = new RegExp(
      `(^|[\\s,.:;!?()\\[\\]"'~\\-])(${wakePattern})(?=$|[\\s,.:;!?()\\[\\]"'~\\-])`,
      "gi",
    );

    // Guard 2: Ignore purely third-person / comparative references like "như bự", "giống bự",
    // "ông Huỳnh và bự", "của bự" unless there is ALSO a direct vocative occurrence in the same text.
    let hasDirectWakeHit = false;
    let match: RegExpExecArray | null;
    while ((match = anywhereRegex.exec(normalizedText)) !== null) {
      const startIdx = match.index + (match[1]?.length ?? 0);
      const before = normalizedText.slice(Math.max(0, startIdx - 18), startIdx);
      const isThirdPersonRef = /(?:^|[\s,.:;!?()[\]"'~-])(?:nhu|giong|bang|hon|kem|va|voi|cua)\s+$/i.test(before);
      if (!isThirdPersonRef) {
        hasDirectWakeHit = true;
        break;
      }
    }

    if (hasDirectWakeHit) return trimmed;
  }

  if (isReplyToBot) {
    return trimmed;
  }

  return null;
}

function getDisplayName(ctx: Context): string {
  const from = ctx.from;
  if (!from) return "Unknown";
  if (from.username) return `@${from.username}`;
  return [from.first_name, from.last_name].filter(Boolean).join(" ") || String(from.id);
}

/**
 * Extracts text/caption + sender info from ctx.msg.reply_to_message so when a human
 * replies to another member OR another bot (like @dndvn_bot Nở), Cục Súc reads it accurately.
 */
export function extractReplyContext(ctx: Context): string | null {
  const reply = ctx.msg?.reply_to_message;
  if (!reply) return null;

  const replyText = (reply.text ?? reply.caption ?? "").trim();
  if (!replyText) return null;

  const sender = reply.from;
  const senderLabel = sender
    ? [
        [sender.first_name, sender.last_name].filter(Boolean).join(" ").trim(),
        sender.username ? `(@${sender.username})` : "",
        sender.is_bot ? "[BOT]" : "",
      ]
        .filter(Boolean)
        .join(" ")
    : "Ai đó";

  const preview = replyText.length > 800 ? `${replyText.slice(0, 800)}…` : replyText;
  return `[Người dùng đang Reply tin nhắn của ${senderLabel}: "${preview}"]`;
}

export function buildConversationTitle(
  botWakeName: string,
  chatType: string | undefined,
  chatTitle: string | undefined,
  callerName: string,
): string {
  const cleanTitle = chatTitle?.trim();
  const groupOrChatName =
    (chatType === "group" || chatType === "supergroup") && cleanTitle
      ? cleanTitle
      : `DM ${callerName}`;
  return `Trò chuyện với ${botWakeName} - ${groupOrChatName}`;
}

const TRIVIAL_NOISE_PATTERNS = [
  /^(ok+|oke+|okie+|uh+|uhm+|ừ+|ờ+|à+|ồ+|vâng|dạ|rồi|xong|yes|no|kk+|haha+|hihi+|hehe+|lmao|lol|vl|vcl|đỉnh|chuẩn|ngon|hay|tốt)$/i,
  /^https?:\/\/\S+$/i,
];

/**
 * Fast zero-cost pre-filter for Ambient Mode.
 * Rejects laughs (=]], haha), single emojis, short reactions, commands, and bare URLs
 * before spending any AI call.
 */
export function shouldEvaluateAmbient(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("/")) return false;
  for (const pat of TRIVIAL_NOISE_PATTERNS) {
    if (pat.test(trimmed)) return false;
  }
  // Require at least 8 real letters/digits (filters out "=]]", ":))", "👍", "ok", etc.)
  const alnumOnly = stripVietnameseAccents(trimmed).replace(/[^a-zA-Z0-9]/g, "");
  return alnumOnly.length >= 8;
}

/**
 * Detects explicit Admin/Owner commands allowing a muted bot to speak again.
 * Deterministic zero-AI check so muted groups cannot be tricked by regular questions.
 */
export function isUnmuteIntent(text: string): boolean {
  const normalized = stripVietnameseAccents(text).toLowerCase();
  return /(?:\bunmute\b|noi\s+(?:chuyen\s+)?lai|duoc\s+(?:phep\s+)?noi|cho\s+(?:phep\s+)?(?:em\s+|may\s+|bu\s+|con\s+)?noi|mo\s+(?:mom|mieng|mic|khoa)|bo\s+(?:im\s+lang|cam\s+noi|mute)|het\s+(?:phat|im\s+lang|cam\s+noi)|go\s+(?:mute|im\s+lang|cam)|len\s+tieng\s+di|tra\s+loi\s+lai\s+di|tha\s+cho\s+noi|tinh\s+day\s+di)/i.test(
    normalized,
  );
}

function isGroupChat(chatType: string | undefined): boolean {
  return chatType === "group" || chatType === "supergroup";
}

function isAdminOrOwner(role: CallerRole): boolean {
  return role === "admin" || role === "owner";
}

function parseOptionalTargetChatId(
  firstToken: string | undefined,
  currentChatId: number,
  inGroup: boolean,
): { targetChatId: number | string; consumed: boolean } {
  if (
    !inGroup &&
    firstToken &&
    (/^-100\d+$/.test(firstToken) || /^-\d+$/.test(firstToken) || /^@[a-zA-Z0-9_]{4,}$/.test(firstToken))
  ) {
    const parsed = firstToken.startsWith("@") ? firstToken : Number(firstToken);
    return { targetChatId: parsed, consumed: true };
  }
  return { targetChatId: currentChatId, consumed: false };
}

export function registerCommands(bot: Bot, deps: BotDependencies): CommandController {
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
    jobScheduler,
    historySearch,
    ledgerStore,
    metricsStore,
    memoryDb,
    memberProfiler,
    datasetExporter,
    aiProvider,
    imageGenerator,
    mediaLibrary,
    expressionService,
    engagementEngine,
    publisher,
    actionExecutor,
  } = deps;
  const chatHistories = new Map<number, ChatTurn[]>();
  const warmedChats = new Set<number>();
  const chatQueues = new Map<number, Promise<void>>();
  const mediaQueues = new Map<number, BoundedSerialQueue>();
  const threadTracker = new GroupThreadTracker(deps.localEmbedder);

  /**
   * Detached Media Lane (Package 3): runs heavy image generation/editing commands
   * (`/draw`, `/edit`, `/meme`) off the main `chatQueues` so regular text Q&A never blocks
   * while an image takes 20-40s to render, while keeping per-group media work bounded (cap 4).
   */
  const enqueueMediaTask = (chatId: number, fn: () => Promise<void>): boolean => {
    let q = mediaQueues.get(chatId);
    if (!q) {
      q = new BoundedSerialQueue(4);
      mediaQueues.set(chatId, q);
    }
    return q.enqueue(fn);
  };

  /**
   * Warm-loads the last 10 turns from per-group `transcript-*.jsonl` on first access
   * after startup so bot restarts never wipe short-term conversational context.
   */
  const getOrWarmChatHistory = async (chatId: number): Promise<ChatTurn[]> => {
    if (!warmedChats.has(chatId)) {
      warmedChats.add(chatId);
      const existing = chatHistories.get(chatId) ?? [];
      if (existing.length < 4) {
        try {
          const fromDisk = await historySearch.getRecentTranscriptTurns(chatId, 10);
          if (fromDisk.length > 0) {
            const merged = [...fromDisk.map(t => ({ ...t, chatId, origin: "transcript" as const })), ...existing].slice(-MAX_CHAT_HISTORY);
            chatHistories.set(chatId, merged);
          }
        } catch {
          // Non-fatal
        }
      }
    }
    return chatHistories.get(chatId) ?? [];
  };

  const sendLongReply = async (
    ctx: Context,
    text: string,
    opts?: { allowLocalPaths?: boolean },
  ): Promise<number | undefined> => {
    const safeText = egressSanitizer.sanitize(text, {
      allowLocalPaths: opts?.allowLocalPaths ?? false,
    });
    const cleaned = safeText.trim() || "(Trống)";
    const replyOpt = ctx.msg ? { reply_parameters: { message_id: ctx.msg.message_id } } : undefined;
    let firstSentMsgId: number | undefined;
    if (cleaned.length <= MAX_TELEGRAM_MESSAGE) {
      const sent = await ctx.reply(cleaned, replyOpt);
      firstSentMsgId = sent.message_id;
    } else {
      for (let i = 0; i < cleaned.length; i += MAX_TELEGRAM_MESSAGE) {
        const chunk = cleaned.slice(i, i + MAX_TELEGRAM_MESSAGE);
        const sent = await ctx.reply(chunk, i === 0 ? replyOpt : undefined);
        if (i === 0) firstSentMsgId = sent.message_id;
      }
    }

    // Open Tier-1 Follow-up Floor & record turn for interactive group slash commands
    // (so follow-up questions like "có rule nào trùng lặp hay không?" right after `/rule audit` work seamlessly)
    const incomingText = ctx.msg && "text" in ctx.msg ? (ctx.msg.text ?? "").trim() : "";
    if (
      ctx.chat &&
      isGroupChat(ctx.chat.type) &&
      incomingText.startsWith("/") &&
      !/^\/(?:mute|newchat|ask)(?:@\w+)?\b/i.test(incomingText)
    ) {
      recordTurn(ctx.chat.id, config.botWakeName, cleaned, { topicId: ctx.msg?.message_thread_id,
        userId: 0, forUserId: ctx.from?.id, messageId: firstSentMsgId });
      threadTracker.recordBotTurn(ctx.chat.id, config.botWakeName, cleaned, {
        topicId: ctx.msg?.message_thread_id,
        messageId: firstSentMsgId,
        replyToMessageId: ctx.msg?.message_id,
      });
      engagementEngine.recordBotReply(
        ctx.chat.id,
        cleaned.slice(0, 320),
        ctx.from?.id ?? null,
        false,
      );
    }
    return firstSentMsgId;
  };

  const recordTurn = (chatId: number, speaker: string, text: string, metadata?: Omit<ChatTurn, "speaker" | "text">): void => {
    const list = chatHistories.get(chatId) ?? [];
    list.push({ ...metadata, chatId, speaker, timestampMs: Date.now(), origin: "live",
      text: text.length <= 4_000 ? text : "[Tin dài bị bỏ khỏi working context; cần mở lại nguồn]" });
    if (list.length > MAX_CHAT_HISTORY) {
      list.splice(0, list.length - MAX_CHAT_HISTORY);
    }
    chatHistories.set(chatId, list);
  };

  const enqueueChatTask = (chatId: number, fn: () => Promise<void>): Promise<void> => {
    const prev = chatQueues.get(chatId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    chatQueues.set(chatId, tail);
    void tail.finally(() => {
      if (chatQueues.get(chatId) === tail) {
        chatQueues.delete(chatId);
      }
    });
    return next;
  };

  // A callback carries the bot's prompt in ctx.msg and the person clicking it in ctx.from.
  // Handle it before the passive listener can record that prompt as member-authored text.
  const avatarConsent = deps.readApprovedAvatar ? new AvatarConsent(deps, deps.readApprovedAvatar) : undefined;
  if (avatarConsent) bot.callbackQuery(/^ava:(?:yes|no):/, ctx => avatarConsent.decide(ctx));

  // === ALWAYS-ON PASSIVE GROUP LISTENER MIDDLEWARE ===
  // Runs on EVERY incoming group message so nothing is missed, logs daily transcript,
  // updates short-term ring buffer, and triggers auto-summarization into long-term memory.
  bot.use(async (ctx, next) => {
    const chat = ctx.chat;
    const from = ctx.from;
    const msg = ctx.msg;

    if (chat && from && msg && !from.is_bot && isGroupChat(chat.type) && adminGuard.isGroupAllowed(chat.id)) {
      const speaker = getDisplayName(ctx);
      const fullName = [from.first_name, from.last_name].filter(Boolean).join(" ").trim() || speaker;
      void memberRoster
        .recordMember(chat.id, {
          userId: from.id,
          username: from.username,
          displayName: fullName,
        })
        .catch(() => undefined);
      void memberRoster.syncAdmins(chat.id, ctx.api).catch(() => undefined);

      let kind: "text" | "photo" | "video" | "document" | "other" = "other";
      let content = "";
      let photoFileId: string | undefined;
      let photoCaption: string | undefined;

      if (msg.text) {
        kind = "text";
        content = msg.text;
      } else if (msg.photo) {
        kind = "photo";
        const largestPhoto = msg.photo[msg.photo.length - 1];
        photoFileId = largestPhoto?.file_id;
        photoCaption = msg.caption?.trim() || undefined;
        content = photoCaption ? `[Đã gửi ảnh] ${photoCaption}` : "[Đã gửi 1 ảnh]";
      } else if (msg.animation) {
        kind = "other";
        const fname = msg.animation.file_name || "gif";
        content = msg.caption ? `[Đã gửi GIF: ${fname}] ${msg.caption}` : `[Đã gửi 1 ảnh GIF]`;
        const tags = [
          ...(msg.caption ? [msg.caption] : []),
          ...(msg.animation.file_name ? [msg.animation.file_name.replace(/\.[^.]+$/, "")] : []),
        ];
        void mediaLibrary
          .saveMedia(chat.id, {
            id: msg.animation.file_unique_id,
            kind: "gif",
            mediaType: "animation",
            telegramFileId: msg.animation.file_id,
            tags,
            addedBy: speaker,
            explicit: false,
          })
          .catch(() => undefined);
      } else if (msg.sticker) {
        kind = "other";
        const emo = msg.sticker.emoji ?? "";
        content = emo ? `[Đã gửi sticker ${emo}]` : "[Đã gửi 1 sticker]";
        const tags = [
          ...(emo ? [emo] : []),
          ...(msg.sticker.set_name ? [msg.sticker.set_name] : []),
        ];
        void mediaLibrary
          .saveMedia(chat.id, {
            id: msg.sticker.file_unique_id,
            kind: "sticker",
            mediaType: "sticker",
            telegramFileId: msg.sticker.file_id,
            emoji: msg.sticker.emoji,
            setName: msg.sticker.set_name,
            tags,
            addedBy: speaker,
            explicit: false,
          })
          .catch(() => undefined);
      } else if (msg.video) {
        kind = "video";
        content = msg.caption ? `[Đã gửi video] ${msg.caption}` : "[Đã gửi 1 video]";
      } else if (msg.document) {
        kind = "document";
        const fname = msg.document.file_name || "file";
        content = msg.caption ? `[Đã gửi file: ${fname}] ${msg.caption}` : `[Đã gửi file: ${fname}]`;
      } else if (msg.caption) {
        content = msg.caption;
      }

      if (content && !content.startsWith("/")) {
        // Real human spoke in group -> reset anti-loop bot-to-bot reply streak & bump engagement counter
        botBridgeGuard.recordHumanMessage(chat.id);
        engagementEngine.recordHumanMessage(chat.id);
        const threadId = await threadTracker
          .ingestMessage({
            chatId: chat.id,
            topicId: msg.message_thread_id,
            messageId: msg.message_id,
            replyToMessageId: msg.reply_to_message?.message_id,
            userId: from.id,
            speaker,
            text: content,
            ...(photoFileId ? { photoFileId } : {}),
            ...(photoCaption ? { photoCaption } : {}),
          })
          .catch(() => undefined);
        recordTurn(chat.id, speaker, content, { topicId: msg.message_thread_id, userId: from.id,
          messageId: msg.message_id, threadId: threadId ?? undefined });
        await observer.observe({
          timestamp: new Date(msg.date * 1000).toISOString(),
          messageId: msg.message_id, topicId: msg.message_thread_id,
          replyToMessageId: msg.reply_to_message?.message_id, origin: "bot-api",
          artifactRefs: kind === "text" ? [] : [`telegram-media:${chat.id}:${msg.message_id}`],
          chatId: chat.id,
          userId: from.id,
          speaker,
          kind,
          content,
        });

        if (kind === "text") {
          const replyFrom = msg.reply_to_message?.from;
          const replyToUserId =
            replyFrom && !replyFrom.is_bot ? replyFrom.id : undefined;
          const mentionedUsers = extractMentionedUsernames(content, ctx.me.username);
          void memoryDb
            .recordInteraction({
              chatId: chat.id,
              userId: from.id,
              speaker,
              kind: "signal_msg",
              question: content,
              ...(replyToUserId !== undefined ? { replyToUserId } : {}),
              ...(mentionedUsers.length > 0 ? { mentionedUsers } : {}),
            })
            .then((saved) => {
              if (saved) {
                memberProfiler.maybeTriggerAutoAnalyze(chat.id, from.id, speaker, "passive");
              }
            })
            .catch(() => undefined);
        }

        // Organic zero-AI-cost auto-reaction when Express Mode is enabled (rate-limited by cooldown)
        if (kind === "text" && (await store.isGroupExpressEnabled(chat.id))) {
          const reaction = expressionService.pickOrganicReaction(chat.id, content);
          if (reaction) {
            void expressionService
              .reactToMessage(ctx.api, chat.id, msg.message_id, reaction)
              .catch(() => undefined);
          }
        }
      }
    }

    await next();
  });

  const resolveRoleOrNotify = async (
    ctx: Context,
    requireAdmin: boolean,
    actionName: string,
  ): Promise<CallerRole | null> => {
    const chat = ctx.chat;
    const from = ctx.from;
    if (!chat || !from) return null;

    const role = await adminGuard.resolveCallerRole(ctx.api, chat.type, chat.id, from.id);

    if (role === "denied") {
      await audit.log({
        chatId: chat.id,
        userId: from.id,
        ...(from.username ? { username: from.username } : {}),
        role,
        action: actionName,
        status: "denied",
        detail: chat.type === "private" ? "DM user not in OWNER_TELEGRAM_IDS" : "Group not allowed",
      });
      await sendLongReply(
        ctx,
        chat.type === "private"
          ? "⛔ Bạn không nằm trong danh sách Owner được phép chat riêng với bot."
          : "⛔ Nhóm này chưa nằm trong danh sách được phép sử dụng bot.",
      );
      return null;
    }

    if (isGroupChat(chat.type) && !isAdminOrOwner(role)) {
      const activeMute = await store.getGroupMuteState(chat.id);
      if (activeMute) {
        await audit.log({
          chatId: chat.id,
          userId: from.id,
          ...(from.username ? { username: from.username } : {}),
          role,
          action: actionName,
          status: "denied",
          detail: "Silently ignored non-admin command while group is muted",
        });
        if (ctx.msg && (await store.isGroupExpressEnabled(chat.id))) {
          void expressionService
            .reactToMessage(ctx.api, chat.id, ctx.msg.message_id, "🙊")
            .catch(() => undefined);
        }
        return null;
      }
    }

    if (requireAdmin && !isAdminOrOwner(role)) {
      await audit.log({
        chatId: chat.id,
        userId: from.id,
        ...(from.username ? { username: from.username } : {}),
        role,
        action: actionName,
        status: "denied",
        detail: "Admin privilege required",
      });
      await sendLongReply(
        ctx,
        `⛔ Lệnh \`${actionName}\` chỉ dành cho Admin nhóm. Member có thể dùng /myrule, /mymem, /postphoto, /postvideo, /postfile, /postlink hoặc gọi "${config.botWakeName} <câu hỏi>".`,
      );
      return null;
    }

    return role;
  };

  const downloadTelegramFileToSandbox = async (
    ctx: Context,
    fileId: string,
    relPath: string,
    maxBytes: number,
  ): Promise<{ savedPath: string; bytes: number }> => {
    const file = await ctx.api.getFile(fileId);
    if (!file.file_path) {
      throw new Error("Không lấy được file_path từ Telegram API.");
    }
    const downloadUrl = `https://api.telegram.org/file/bot${config.telegramBotToken}/${file.file_path}`;
    let response: Response;
    try {
      response = await fetch(downloadUrl, { signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new Error("Không thể kết nối máy chủ Telegram để tải file (timeout/lỗi mạng).");
    }
    if (!response.ok) {
      throw new Error(`Tải file thất bại (HTTP ${response.status}).`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const savedPath = await sandbox.writeBinaryFile(relPath, buffer, maxBytes);
    return { savedPath, bytes: buffer.byteLength };
  };

  const handleAiQuery = createAiQueryPipeline({
    avatarConsent,
    config,
    sandbox,
    adminGuard,
    egressSanitizer,
    audit,
    store,
    memberRoster,
    jobScheduler,
    metricsStore,
    memoryDb,
    memberProfiler,
    aiProvider,
    mediaLibrary,
    expressionService,
    engagementEngine,
    actionExecutor,
    threadTracker,
    localEmbedder: deps.localEmbedder,
    localFaceId: deps.localFaceId,
    faceStore: deps.faceStore,
    globalPersona: deps.globalPersona,
    entityGraph: deps.entityGraph,
    mediaMemory: deps.mediaMemory,
    lessonQueue: deps.lessonQueue,
    experienceReflector: deps.experienceReflector,
    cognitiveRag: deps.cognitiveRag,
    cognitiveCompiler: deps.cognitiveCompiler,
    domainRegistry: deps.domainRegistry,
    causalEngine: deps.causalEngine,
    queryRewriter: deps.queryRewriter,
    isGroupChat,
    isAdminOrOwner,
    isUnmuteIntent,
    getDisplayName,
    extractReplyContext,
    buildConversationTitle,
    sendLongReply,
    recordTurn,
    getOrWarmChatHistory,
    enqueueChatTask,
    downloadTelegramFileToSandbox,
  });

  // === /start & /help ===
  const helpHandler = async (ctx: Context): Promise<void> => {
    const role = await resolveRoleOrNotify(ctx, false, "/help");
    if (!role) return;

    const lines = [
      `🤖 Xin chào! Tôi là **${config.botWakeName}**, trợ lý AI hỗ trợ trò chuyện và tóm tắt thông tin trong nhóm.`,
      "",
      "💬 Dành cho MỌI thành viên trong nhóm:",
      `• Gọi "${config.botWakeName} <câu hỏi>", nhắc @${ctx.me.username}, reply bot hoặc /ask <câu hỏi>`,
      "• /myrule [add <nội dung> | set <md> | clear confirm] — Rule riêng của bạn",
      "• /mymem [add <nội dung> | search <từ khóa> | set <md> | clear confirm] — Bộ nhớ riêng của bạn",
      "• /myprofile [optout | optin | clear confirm] — Xem hồ sơ phong cách & tuỳ chọn riêng tư của bạn",
      "• /myalias [add <biệt danh> | clear] — Đặt biệt danh riêng để gọi bot (hoặc nói trực tiếp với bot)",
      "• /groupalias — Xem danh sách biệt danh chung cả nhóm dùng gọi bot",
      "• /postlink <https://...> [mô tả] — Đăng link vào nhóm (yêu cầu bot là Admin)",
      "• /postphoto <path|url> [chú thích] — Đăng ảnh (hoặc reply/gửi ảnh + /postphoto)",
      "• /postvideo <path|url> [chú thích] — Đăng video (hoặc reply/gửi video + /postvideo)",
      "• /postfile <path|url> [chú thích] — Đăng file/tài liệu (hoặc reply/gửi file + /postfile)",
      "• /draw <mô tả ảnh> — Vẽ ảnh AI mới và gửi thẳng vào nhóm",
      "• /edit <yêu cầu chỉnh sửa> — Sửa/chế ảnh có sẵn (reply ảnh hoặc gửi ảnh kèm caption)",
      "• /meme [chủ đề] — Gửi meme từ kho nhóm, meme ngẫu nhiên, hoặc tự chế meme AI theo chủ đề",
      "• /gif [từ khóa] — Gửi ảnh GIF / sticker động biểu cảm",
      "• /savememe <từ khóa> — Reply ảnh/GIF/sticker để lưu vào kho meme của nhóm",
      "• /addpack <tên_pack> — Thêm bộ sticker Telegram cho bot (hoặc reply 1 sticker)",
      "• /jobs — Xem danh sách lịch tự động (cronjob) của nhóm này",
      "• /poll <câu hỏi> | <lựa chọn 1> | <lựa chọn 2> — Tạo bình chọn nhanh",
      "• /search <từ khóa> — Tìm kiếm trực tiếp trên Internet",
      "• /find <từ khóa> — Tìm lại tin nhắn/link/quyết định cũ trong lịch sử nhóm",
      "• /bill [<tiền> <mô tả> | @A @B] — Chia tiền ăn/cafe và xem sổ quỹ nhóm",
      "• /members — Xem danh sách thành viên đã ghi nhận của nhóm này",
      "• /metrics — Xem thống kê tốc độ, lỗi, failover và công cụ của bot",
      "• /groupmem — Xem bộ nhớ dài hạn tự động tóm tắt của nhóm",
      "• /newchat — Bắt đầu phiên hội thoại (conversation session) mới",
      "• /status — Kiểm tra trạng thái bot & quyền Admin",
    ];

    if (isAdminOrOwner(role)) {
      lines.push(
        "",
        "🛡️ Dành riêng cho ADMIN nhóm / Owner:",
        "• /ls [thư_mục] | /read <path> | /write <path>\\n<nội_dung> | /mkdir <path>",
        "• Gửi ảnh/video/file kèm caption `/save <đường_dẫn>` — Lưu vào folder sandbox",
        "• /rule [add|set|clear confirm] — Quản lý RULES chung của nhóm",
        "• /mem [add|search|set|clear confirm] — Quản lý MEMORY chung của nhóm",
        "• /groupalias [add <biệt danh> | clear] — Đặt biệt danh CHUNG cho cả nhóm gọi bot",
        "• /chatmode [strict|followup|lurker|social|party] — Chọn chế độ nói chuyện phiếm / nối mạch của nhóm",
        "• /ambient [on | off] — Lối tắt bật/tắt chế độ nói chuyện phiếm (social/strict)",
        "• /express [on | off] — Bật/tắt tự thả reaction & biểu cảm tự động trong nhóm",
        "• /mute [12:00 | 30m | 2h | forever] | /unmute — Khoá/mở im lặng cứng cho bot trong nhóm",
        "• /job add <HH:MM> <daily|weekdays|once> <yêu cầu> — Tạo lịch tự động cho nhóm (giờ VN)",
        "• /job digest <HH:MM> <daily|weekdays> — Tạo lịch tự tóm tắt cuối ngày từ transcript nhóm",
        "• /job test <id> | /job pause <id> | /job resume <id> | /deljob <id>",
        "• /model [agy | proxy] — Xem hoặc chọn model AI chính cho nhóm",
        "• /profile <@username> — Xem hồ sơ phân tích sâu của 1 thành viên (hoặc hỏi tự nhiên bot miêu tả)",
        "• /grouppulse [refresh] — Xem Nhịp đập nhóm, Social Graph & khung giờ vàng",
        "• /topchat [today|yesterday|7d|30d] — Bảng xếp hạng tương tác của nhóm",
        "• /decisions [all|add|done|cancel] — Quản lý quyết định & kèo đã chốt của nhóm",
        "• /ragdebug <câu hỏi> — Soi điểm Hybrid RAG (BM25 + Vector Cosine + Rewrite)",
        "• /analyze [@username] — Phân tích phong cách thành viên & chưng cất tri thức Q&A của nhóm",
        "• /exportdata [qa|kb|profiles|decisions|all] [jsonl|md|csv] — Xuất dataset sạch của nhóm",
        "• /summarize — Ép tóm tắt ngay các tin nhắn đang chờ vào bộ nhớ dài hạn",
      );
    }

    await sendLongReply(ctx, lines.join("\n"));
  };

  bot.command("start", helpHandler);
  bot.command("help", helpHandler);

  const sendLongReplyVoid = async (ctx: Context, text: string): Promise<void> => {
    await sendLongReply(ctx, text);
  };

  registerProfileCommands(bot, {
    memoryDb,
    memberProfiler,
    datasetExporter,
    memberRoster,
    sandbox,
    audit,
    resolveRoleOrNotify,
    sendLongReply: sendLongReplyVoid,
    getDisplayName,
  });

  if (deps.groupPulseAnalyzer && deps.memoryConsolidator) {
    registerIntelligenceCommands(bot, {
      memoryDb,
      store,
      lessonQueue: deps.lessonQueue,
      analyticsDb: deps.analyticsDb,
      experienceReflector: deps.experienceReflector,
      syncTelegramHistory: deps.syncTelegramHistory,
      groupSyncService: deps.groupSyncService,
      localEmbedder: deps.localEmbedder,
      queryRewriter: deps.queryRewriter,
      getRecentTurns: (cid) => chatHistories.get(cid) ?? [],
      groupPulseAnalyzer: deps.groupPulseAnalyzer,
      memoryConsolidator: deps.memoryConsolidator,
      audit,
      resolveRoleOrNotify,
      sendLongReply: sendLongReplyVoid,
      getDisplayName,
    });
  }

  registerMediaIngestHandlers(bot, {
    botToken: config.telegramBotToken,
    botWakeName: config.botWakeName,
    sandbox,
    adminGuard,
    store,
    observer,
    memoryDb,
    memberRoster,
    expressionService,
    localEmbedder: deps.localEmbedder,
    localTranscriber: deps.localTranscriber,
    voiceRepairAi: aiProvider,
    threadTracker,
    engagementEngine,
    getRecentTurns: (cid) => chatHistories.get(cid) ?? [],
    audit,
    getDisplayName,
    recordTurn,
    extractWakePrompt,
    sendLongReply: async (ctx, text) => {
      await sendLongReply(ctx, text);
    },
    handleAiQuery,
  });

  if (deps.cognitiveStore) {
    registerBrainCommands(bot, {
      cognitiveStore: deps.cognitiveStore,
      cognitiveCompiler: deps.cognitiveCompiler,
      memoryDb,
      entityGraph: deps.entityGraph,
      sandbox,
      embedder: deps.localEmbedder,
      audit,
      resolveRoleOrNotify,
      sendLongReply: sendLongReplyVoid,
      getDisplayName,
    });
  }

  if (deps.domainRegistry) {
    registerDomainCommands(bot, {
      domainRegistry: deps.domainRegistry,
      embedder: deps.localEmbedder,
      audit,
      resolveRoleOrNotify,
      sendLongReply: sendLongReplyVoid,
      getDisplayName,
    });
  }

  if (deps.causalDb && deps.causalEngine) {
    registerDiagnoseCommands(bot, {
      causalDb: deps.causalDb,
      causalEngine: deps.causalEngine,
      audit,
      resolveRoleOrNotify,
      sendLongReply: sendLongReplyVoid,
    });
  }

  registerHealthCommand(bot, {
    metricsStore,
    mlCoordinator: deps.mlCoordinator,
    diskGc: deps.diskGc,
    processWatchdog: deps.processWatchdog,
    getProxyCircuitStatus: () => aiProvider.getCircuitBreakerStatus(),
    getMtprotoRunning: deps.getMtprotoRunning,
    get providerName() { return aiProvider.primaryModel?.provider ?? "tạm dừng"; },
    resolveRoleOrNotify,
    sendLongReply: sendLongReplyVoid,
  });

  registerWorkspaceAdminCommands(bot, {
    sandbox,
    store,
    audit,
    historySearch,
    ledgerStore,
    metricsStore,
    aiProvider,
    resolveRoleOrNotify,
    sendLongReply: sendLongReplyVoid,
    getDisplayName,
    enqueueChatTask,
  });

  if (deps.groupSyncService) {
    registerMediaDownloadCommands(bot, {
      groupSyncService: deps.groupSyncService,
      telegramBotToken: config.telegramBotToken,
      maxMediaFileMb: config.maxMediaDownloadMb,
      downloadMtprotoMedia: deps.downloadMtprotoMedia,
      audit,
      resolveRoleOrNotify,
      sendLongReply: sendLongReplyVoid,
    });
  }

  if (deps.localFaceId && deps.faceStore && deps.faceConsent) {
    registerFaceCommands(bot, {
      faceIdEngine: deps.localFaceId,
      faceStore: deps.faceStore,
      faceConsent: deps.faceConsent,
      store,
      memberRoster,
      adminGuard,
      sandbox,
      audit,
      mediaMemory: deps.mediaMemory,
      fetchRecentGroupPhotos: deps.fetchRecentGroupPhotos,
      resolveRoleOrNotify,
      sendLongReply: sendLongReplyVoid,
      getDisplayName,
      downloadPhotoToTemp: async (ctx, fileId) => {
        const downloaded = await downloadTelegramFileToSandbox(
          ctx,
          fileId,
          `uploads/face-tmp-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.jpg`,
          10 * 1024 * 1024,
        );
        const resolved = await sandbox.resolveReadableImage(downloaded.savedPath);
        return { savedPath: downloaded.savedPath, absPath: resolved.absolutePath };
      },
    });
  }


  registerChatControlCommands(bot, {
    config,
    sandbox,
    adminGuard,
    audit,
    store,
    observer,
    memberRoster,
    jobScheduler,
    aiProvider,
    imageGenerator,
    mediaLibrary,
    engagementEngine,
    localTranscriber: deps.localTranscriber,
    chatHistories,
    threadTracker,
    isGroupChat,
    isAdminOrOwner,
    getDisplayName,
    buildConversationTitle,
    resolveRoleOrNotify,
    sendLongReply,
    handleAiQuery,
  });

  registerRuleMemoryCommands(bot, {
    config,
    audit,
    store,
    observer,
    mediaLibrary,
    isGroupChat,
    isAdminOrOwner,
    getDisplayName,
    resolveRoleOrNotify,
    sendLongReply,
  });

  const { executePhotoEdit } = registerMediaExpressCommands(bot, {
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
    localFaceId: deps.localFaceId,
    faceStore: deps.faceStore,
    faceConsent: deps.faceConsent,
    isGroupChat,
    isAdminOrOwner,
    getDisplayName,
    parseOptionalTargetChatId,
    resolveRoleOrNotify,
    sendLongReply,
    enqueueMediaTask,
    downloadTelegramFileToSandbox,
  });

  return registerGroupMessageRouter(bot, {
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
    localEmbedder: deps.localEmbedder,
    localFaceId: deps.localFaceId,
    faceStore: deps.faceStore,
    faceConsent: deps.faceConsent,
    mediaMemory: deps.mediaMemory,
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
  });
}
