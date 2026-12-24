import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Bot, Context } from "grammy";
import { indexSingleRagEmbedding, type TextEmbedder } from "../ai/local-embedder.js";
import type { VoiceTranscriber } from "../ai/local-transcriber.js";
import type { GroupThreadTracker } from "../ai/thread-tracker.js";
import { repairVoiceTranscript, type VoiceRepairAiClient } from "../ai/voice-repair.js";
import type { AdminGuard, CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { GroupMemoryDb } from "../storage/group-memory-db.js";
import type { GroupMemoryObserver } from "../storage/group-observer.js";
import type { KnowledgeStore } from "../storage/knowledge-store.js";
import type { GroupMemberRecord, MemberRosterStore } from "../storage/member-roster.js";
import { extractReadableTextFromHtml } from "../tools/web-fetcher.js";
import type { ChatTurn } from "../ai/prompt-builder.js";
import type { EngagementEngine } from "./engagement-engine.js";
import type { ExpressionService } from "./expression-service.js";

const MAX_INGEST_DOC_BYTES = 2 * 1024 * 1024; // 2 MB cap
const MAX_VOICE_BYTES = 15 * 1024 * 1024; // 15 MB cap (supports up to ~10m voice/audio)
const MAX_VOICE_DURATION_SEC = 600; // 10 minutes
const MAX_SOCIAL_AUTO_VOICE_SEC = 45; // Longer monologues/meetings -> transcribe only unless bot woken
const MAX_PENDING_MEDIA_JOBS = 10;

/**
 * Bounded serial queue (concurrency = 1) protecting local CPU/RAM from simultaneous
 * Whisper / ffmpeg / PDF-parsing spikes when multiple members upload media at once.
 */
export class BoundedSerialQueue {
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private readonly maxPending: number;

  constructor(maxPending = MAX_PENDING_MEDIA_JOBS) {
    this.maxPending = maxPending;
  }

  public get pendingCount(): number {
    return this.pending;
  }

  public enqueue(task: () => Promise<void>): boolean {
    if (this.pending >= this.maxPending) {
      return false;
    }
    this.pending += 1;
    this.chain = this.chain
      .then(async () => {
        try {
          await task();
        } finally {
          this.pending = Math.max(0, this.pending - 1);
        }
      })
      .catch(() => {
        this.pending = Math.max(0, this.pending - 1);
      });
    return true;
  }
}

function stripVnAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Matches wake names from a Whisper voice transcript, including common Vietnamese STT
 * phonetic variants of bot aliases (e.g., "bụ ơi", "bé bụ", "cục xúc").
 */
export function matchVoiceWakePrompt(
  transcript: string,
  wakeNames: string[],
  botUsername: string | undefined,
  isReplyToBot: boolean,
  baseExtractor: (
    text: string,
    names: string[],
    username: string | undefined,
    replyToBot: boolean,
  ) => string | null,
): string | null {
  const direct = baseExtractor(transcript, wakeNames, botUsername, isReplyToBot);
  if (direct) return direct;

  const expanded = new Set<string>();
  for (const name of wakeNames) {
    const norm = stripVnAccents(name).trim();
    if (!norm) continue;
    if (norm === "bu" || norm === "be bu") {
      expanded.add("bu oi");
      expanded.add("be bu");
      expanded.add("bo oi");
    }
    if (norm === "cuc suc") {
      expanded.add("cuc xuc");
      expanded.add("cuc suc");
    }
  }
  if (expanded.size === 0) return null;
  return baseExtractor(transcript, [...expanded], botUsername, false);
}

/**
 * Deterministic 0ms guard: detects if a voice transcript explicitly addresses ANOTHER human
 * member in the group (e.g. "Anh Hưng ơi...", "Tuấn ơi...", "Sếp Công...") so the bot stays SILENT
 * after transcribing instead of interrupting human-to-human voice messages.
 */
export function isAddressedToOtherMember(
  transcript: string,
  roster: GroupMemberRecord[],
  speakerUserId: number,
): boolean {
  const head = stripVnAccents(transcript.trim()).slice(0, 60);
  if (!head) return false;

  for (const member of roster) {
    if (member.userId === speakerUserId) continue;
    const tokens = new Set<string>();
    if (member.username && member.username.length >= 3) {
      tokens.add(stripVnAccents(member.username));
    }
    const nameParts = stripVnAccents(member.displayName)
      .split(/[^a-z0-9]+/)
      .filter((p) => p.length >= 3 && !["anh", "chi", "sep", "epay", "nguyen", "tran", "le", "pham", "hoang", "van", "thi", "minh"].includes(p));
    for (const p of nameParts) tokens.add(p);

    for (const tok of tokens) {
      const esc = escapeRe(tok);
      // Matches "anh hung oi", "hung oi", "gui hung", "cho anh hung" near the start of the voice note
      const pattern = new RegExp(
        `(?:^|[\\s,])(?:(?:anh|chi|em|sep|ong|ba|chu|thay|chu\\s+tich)\\s+)?${esc}(?:\\s+(?:oi|a|nha|nhe|ne)|[,:])`,
        "i",
      );
      if (pattern.test(head)) return true;
    }
  }
  return false;
}

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".log",
  ".xml",
  ".yml",
  ".yaml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".sql",
  ".ini",
  ".env.example",
]);

/**
 * Extracts clean UTF-8 text from supported uploaded files (text/markdown/code/HTML/PDF).
 * Returns null for unsupported binary formats (exe, zip, images, video, etc.).
 */
export async function extractTextFromUploadedBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType?: string,
): Promise<string | null> {
  const lowerName = fileName.trim().toLowerCase();
  const ext = path.extname(lowerName);
  const lowerMime = (mimeType ?? "").toLowerCase();

  if (ext === ".pdf" || lowerMime === "application/pdf") {
    const { extractText } = await import("unpdf");
    const result = await extractText(new Uint8Array(buffer), { mergePages: true });
    const text = typeof result.text === "string" ? result.text.trim() : "";
    return text || null;
  }

  if (ext === ".html" || ext === ".htm" || lowerMime.includes("text/html")) {
    const parsed = extractReadableTextFromHtml(buffer.toString("utf8"));
    return [parsed.title, parsed.text].filter(Boolean).join("\n\n").trim() || null;
  }

  if (TEXT_EXTENSIONS.has(ext) || lowerMime.startsWith("text/") || lowerMime === "application/json") {
    const text = buffer.toString("utf8").replace(/\u0000/g, "").trim();
    return text || null;
  }

  return null;
}

/**
 * Saves an Image / Screenshot memory note (caption + concise visual analysis summary)
 * into THIS group's RAG index and asynchronously generates its 384d vector.
 */
export async function recordImageMemoryNote(
  memoryDb: GroupMemoryDb,
  embedder: TextEmbedder | undefined,
  input: {
    chatId: number;
    userId: number;
    speaker: string;
    caption?: string | undefined;
    analysisSummary: string;
    messageId?: number | undefined;
  },
): Promise<number> {
  if (memoryDb.listOptedOutUserIds(input.chatId).has(input.userId)) return 0;

  const parts = [
    input.caption?.trim() ? `Chú thích ảnh: ${input.caption.trim().slice(0, 200)}` : null,
    input.analysisSummary.trim()
      ? `Nội dung ảnh: ${input.analysisSummary.trim().slice(0, 560)}`
      : null,
  ].filter((p): p is string => Boolean(p));
  if (parts.length === 0) return 0;

  const saved = await memoryDb.ingestDocumentChunks(input.chatId, {
    sourceType: "image_note",
    sourceRef: `img:${input.chatId}:${input.messageId ?? Date.now()}`,
    title: input.caption?.trim().slice(0, 80) || `Ảnh do ${input.speaker} gửi`,
    content: parts.join("\n"),
    uploadedBy: input.speaker,
    maxChunks: 1,
  });

  if (embedder && saved.length > 0) {
    for (const chunk of saved) {
      void indexSingleRagEmbedding(
        memoryDb,
        embedder,
        input.chatId,
        "image_note",
        chunk.id,
        `${chunk.title}: ${chunk.content}`,
      ).catch(() => undefined);
    }
  }

  return saved.length;
}

export interface MediaIngestDeps {
  botToken: string;
  botWakeName: string;
  sandbox: SandboxFs;
  adminGuard: AdminGuard;
  store: KnowledgeStore;
  observer: GroupMemoryObserver;
  memoryDb: GroupMemoryDb;
  memberRoster?: MemberRosterStore | undefined;
  expressionService?: ExpressionService | undefined;
  localEmbedder?: TextEmbedder | undefined;
  localTranscriber?: VoiceTranscriber | undefined;
  voiceRepairAi?: VoiceRepairAiClient | undefined;
  threadTracker?: GroupThreadTracker | undefined;
  engagementEngine?: EngagementEngine | undefined;
  getRecentTurns?: ((chatId: number) => ChatTurn[]) | undefined;
  audit: AuditLogger;
  getDisplayName: (ctx: Context) => string;
  recordTurn: (chatId: number, speaker: string, text: string, metadata?: Omit<ChatTurn, "speaker" | "text">) => void;
  extractWakePrompt: (
    text: string,
    wakeNames: string[],
    botUsername: string | undefined,
    isReplyToBot: boolean,
  ) => string | null;
  sendLongReply: (ctx: Context, text: string) => Promise<void>;
  handleAiQuery: (
    ctx: Context,
    promptText: string,
    role: CallerRole,
    attachedImagePath?: string,
    isFollowupTurn?: boolean,
  ) => Promise<void>;
}

function isGroupChat(chatType: string | undefined): boolean {
  return chatType === "group" || chatType === "supergroup";
}

async function downloadTelegramFileBuffer(
  ctx: Context,
  botToken: string,
  fileId: string,
  maxBytes: number,
): Promise<Buffer | null> {
  const fileInfo = await ctx.api.getFile(fileId);
  if (!fileInfo.file_path) return null;
  if (typeof fileInfo.file_size === "number" && fileInfo.file_size > maxBytes) {
    return null;
  }
  const url = `https://api.telegram.org/file/bot${botToken}/${fileInfo.file_path}`;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) return null;
  return buf;
}

/**
 * Registers `message:document` (Document RAG auto-chunking) and `message:voice`
 * (Local Whisper Vietnamese Speech-to-Text) cleanly outside `commands.ts`.
 */
export function registerMediaIngestHandlers(bot: Bot, deps: MediaIngestDeps): void {
  const {
    botToken,
    botWakeName,
    sandbox,
    adminGuard,
    store,
    observer,
    memoryDb,
    memberRoster,
    expressionService,
    localEmbedder,
    localTranscriber,
    voiceRepairAi,
    threadTracker,
    engagementEngine,
    getRecentTurns,
    audit,
    getDisplayName,
    recordTurn,
    extractWakePrompt,
    sendLongReply,
    handleAiQuery,
  } = deps;

  const heavyMediaQueue = new BoundedSerialQueue(MAX_PENDING_MEDIA_JOBS);

  // === 1. Document Auto-Ingestion into Per-Group RAG ===
  bot.on("message:document", async (ctx, next) => {
    const doc = ctx.msg.document;
    const chat = ctx.chat;
    const from = ctx.from;
    if (!doc || !chat || !from || from.is_bot) {
      await next();
      return;
    }

    const inGroup = isGroupChat(chat.type);
    if (inGroup && !adminGuard.isGroupAllowed(chat.id)) {
      await next();
      return;
    }

    const fileName = doc.file_name ?? "document.txt";
    const fileSize = doc.file_size ?? 0;
    const speaker = getDisplayName(ctx);
    const caption = (ctx.msg.caption ?? "").trim();

    if (fileSize <= MAX_INGEST_DOC_BYTES && !memoryDb.listOptedOutUserIds(chat.id).has(from.id)) {
      heavyMediaQueue.enqueue(async () => {
        try {
          const buf = await downloadTelegramFileBuffer(
            ctx,
            botToken,
            doc.file_id,
            MAX_INGEST_DOC_BYTES,
          );
          if (!buf) return;

          const extracted = await extractTextFromUploadedBuffer(buf, fileName, doc.mime_type);
          if (!extracted || extracted.length < 20) return;

          const savedChunks = await memoryDb.ingestDocumentChunks(chat.id, {
            sourceType: "file",
            sourceRef: `doc:${fileName}`,
            title: fileName,
            content: extracted,
            uploadedBy: speaker,
          });

          if (localEmbedder && savedChunks.length > 0) {
            for (const ch of savedChunks) {
              void indexSingleRagEmbedding(
                memoryDb,
                localEmbedder,
                chat.id,
                "doc_chunk",
                ch.id,
                `${ch.title}: ${ch.content}`,
              ).catch(() => undefined);
            }
          }

          await audit.log({
            chatId: chat.id,
            userId: from.id,
            ...(from.username ? { username: from.username } : {}),
            role: inGroup ? "member" : "owner",
            action: "rag:ingest_document",
            target: fileName,
            status: "allowed",
            detail: `chunks=${savedChunks.length} chars=${extracted.length}`,
          });

          // If user explicitly woke the bot in caption (or DM), answer about the document right away
          const isMuted = inGroup ? Boolean(await store.getGroupMuteState(chat.id)) : false;
          if (isMuted) return;

          const isReplyToBot = ctx.msg.reply_to_message?.from?.id === ctx.me.id;
          const [groupAliases, memberAliases] = await Promise.all([
            inGroup ? store.getGroupAliases(chat.id) : Promise.resolve([]),
            store.getMemberAliases(from.id),
          ]);
          const wakeNames = [botWakeName, ...groupAliases, ...memberAliases];
          const wakePrompt = inGroup
            ? extractWakePrompt(caption, wakeNames, ctx.me.username, isReplyToBot)
            : caption || `Tóm tắt ngắn gọn nội dung tài liệu "${fileName}" giúp anh.`;

          if (wakePrompt) {
            const role = await adminGuard.resolveCallerRole(ctx.api, chat.type, chat.id, from.id);
            if (role !== "denied") {
              const preview = extracted.slice(0, 3500);
              await handleAiQuery(
                ctx,
                `[Tài liệu "${fileName}" vừa gửi (${savedChunks.length} đoạn đã lưu vào RAG nhóm)]\n${preview}\n\nYêu cầu: ${wakePrompt}`,
                role,
              );
            }
          }
        } catch (err) {
          console.warn(
            `[MediaIngest] Document ingest warning (${fileName}):`,
            err instanceof Error ? err.message : err,
          );
        }
      });
    }

    await next();
  });

  // === 2. Intent-Aware 2-Phase Voice & Audio Handler (`message:voice` & `message:audio`) ===
  const processIncomingAudio = async (
    ctx: Context,
    meta: {
      fileId: string;
      duration: number;
      fileSize: number;
      ext: string;
      title?: string | undefined;
    },
  ): Promise<void> => {
    const chat = ctx.chat;
    const from = ctx.from;
    const msg = ctx.msg;
    if (!chat || !from || !msg || from.is_bot || !localTranscriber) return;

    const inGroup = isGroupChat(chat.type);
    if (inGroup && !adminGuard.isGroupAllowed(chat.id)) return;

    const speaker = getDisplayName(ctx);
    const isReplyToBot = msg.reply_to_message?.from?.id === ctx.me.id;

    // Ignore accidental 0-second silent taps cleanly
    if (meta.duration > 0 && meta.duration < 1) return;
    if (meta.duration === 0 && meta.fileSize < 1024) return;

    if (meta.duration > MAX_VOICE_DURATION_SEC || meta.fileSize > MAX_VOICE_BYTES) {
      if (!inGroup || isReplyToBot) {
        await sendLongReply(
          ctx,
          `⚠️ Tệp âm thanh vượt giới hạn xử lý cục bộ (tối đa ${Math.round(MAX_VOICE_DURATION_SEC / 60)} phút và 15MB).`,
        );
      }
      return;
    }

    const isMuted = inGroup ? Boolean(await store.getGroupMuteState(chat.id)) : false;

    const accepted = heavyMediaQueue.enqueue(async () => {
      let tempAbsPath: string | null = null;
      try {
        if (!isMuted) {
          void ctx.api.sendChatAction(chat.id, "typing").catch(() => undefined);
        }

        const buf = await downloadTelegramFileBuffer(
          ctx,
          botToken,
          meta.fileId,
          MAX_VOICE_BYTES,
        );
        if (!buf) return;

        const cleanExt = meta.ext.replace(/[^a-z0-9]/gi, "").toLowerCase() || "ogg";
        const relPath = `uploads/voice-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.${cleanExt}`;
        tempAbsPath = await sandbox.resolveSafePath(relPath);
        await fs.mkdir(path.dirname(tempAbsPath), { recursive: true });
        await fs.writeFile(tempAbsPath, buf);

        const result = await localTranscriber.transcribeFile(
          tempAbsPath,
          meta.duration > 0 ? meta.duration : undefined,
        );
        const rawTranscript = result.text.trim();
        if (!rawTranscript) return;

        const [
          groupAliases,
          memberAliases,
          chatMode,
          customLimit,
          voiceEchoMode,
          groupRules,
          roster,
        ] = await Promise.all([
          inGroup ? store.getGroupAliases(chat.id) : Promise.resolve([]),
          store.getMemberAliases(from.id),
          inGroup ? store.getGroupChatMode(chat.id) : Promise.resolve("strict" as const),
          inGroup ? store.getGroupChatModeLimit(chat.id) : Promise.resolve(undefined),
          inGroup ? store.getGroupVoiceEchoMode(chat.id) : Promise.resolve("on" as const),
          inGroup ? store.getGroupRules(chat.id) : Promise.resolve(""),
          inGroup && memberRoster ? memberRoster.getMembers(chat.id) : Promise.resolve([]),
        ]);

        const wakeNames = [botWakeName, ...groupAliases, ...memberAliases];
        const recentTurns = getRecentTurns ? getRecentTurns(chat.id) : [];
        const memberNames = roster
          .map((m) => (m.username ? `${m.displayName} (@${m.username})` : m.displayName))
          .filter(Boolean);

        // Fast-path: if raw PhoWhisper transcript already clearly wakes the bot, skip LLM repair
        // to save ~3-5s latency (main agent prompt already has full roster + recent context).
        const rawDirectWake = inGroup
          ? matchVoiceWakePrompt(
              rawTranscript,
              wakeNames,
              ctx.me.username,
              isReplyToBot,
              extractWakePrompt,
            )
          : rawTranscript;

        // Context-Aware Phonetic STT Repair for ambiguous / non-wake voice notes (before memory write & routing)
        const repaired = rawDirectWake
          ? { text: rawTranscript, repaired: false, durationMs: 0 }
          : await repairVoiceTranscript(voiceRepairAi, {
              rawTranscript,
              botWakeName,
              botAliases: wakeNames,
              memberNames,
              recentTurns,
              timeoutMs: 7_000,
            });
        const transcript = repaired.text || rawTranscript;

        if (inGroup && engagementEngine) {
          engagementEngine.recordHumanMessage(chat.id);
        }

        await audit.log({
          chatId: chat.id,
          userId: from.id,
          ...(from.username ? { username: from.username } : {}),
          role: inGroup ? "member" : "owner",
          action: "voice:transcribe",
          target: `duration:${meta.duration}s`,
          status: "allowed",
          detail: `ms=${result.durationMs} repairMs=${repaired.durationMs} repaired=${repaired.repaired} chars=${transcript.length}`,
        });

        // Persist repaired voice transcript into group transcript, thread graph, memory DB, and (if long) RAG chunks
        if (inGroup) {
          recordTurn(chat.id, speaker, `[Voice] ${transcript}`, { userId: from.id, messageId: msg.message_id, topicId: msg.message_thread_id });
          if (threadTracker) {
            void threadTracker
              .ingestMessage({
                chatId: chat.id,
                topicId: msg.message_thread_id,
                messageId: msg.message_id,
                replyToMessageId: msg.reply_to_message?.message_id,
                userId: from.id,
                speaker,
                text: `[Voice] ${transcript}`,
              })
              .catch(() => undefined);
          }
          await observer.observe({
            chatId: chat.id,
            userId: from.id,
            speaker,
            kind: "text",
            content: `[Voice] ${transcript}`,
          });
          void memoryDb
            .recordInteraction({
              chatId: chat.id,
              userId: from.id,
              speaker,
              kind: "signal_msg",
              question: transcript,
            })
            .catch(() => undefined);

          if (transcript.length >= 300 && !memoryDb.listOptedOutUserIds(chat.id).has(from.id)) {
            void memoryDb
              .ingestDocumentChunks(chat.id, {
                sourceType: "file",
                sourceRef: `voice:${chat.id}:${msg.message_id}`,
                title: meta.title || `Ghi âm của ${speaker}`,
                content: transcript,
                uploadedBy: speaker,
              })
              .then((savedChunks) => {
                if (!localEmbedder) return;
                for (const ch of savedChunks) {
                  void indexSingleRagEmbedding(
                    memoryDb,
                    localEmbedder,
                    chat.id,
                    "doc_chunk",
                    ch.id,
                    `${ch.title}: ${ch.content}`,
                  ).catch(() => undefined);
                }
              })
              .catch(() => undefined);
          }
        }

        if (isMuted) return;

        // === PHASE 1: Optional Voice-to-Text Echo (controlled per-group by /voice echo off|long|on) ===
        const shouldEcho =
          !inGroup ||
          voiceEchoMode === "on" ||
          (voiceEchoMode === "long_only" && (meta.duration > 30 || transcript.length >= 200));
        if (shouldEcho) {
          await sendLongReply(ctx, `🎙️ Nghe được từ ${speaker}: "${transcript}"`);
        }

        // === PHASE 2: Intent-Aware Decision (never blindly force-reply in social/party!) ===
        const directWake = inGroup
          ? matchVoiceWakePrompt(
              transcript,
              wakeNames,
              ctx.me.username,
              isReplyToBot,
              extractWakePrompt,
            )
          : transcript;

        // Case A: DM, direct reply to bot, or explicitly called bot name (including fuzzy STT)
        if (directWake) {
          const role = await adminGuard.resolveCallerRole(ctx.api, chat.type, chat.id, from.id);
          if (role !== "denied") {
            await handleAiQuery(ctx, directWake, role, undefined, false);
          }
          return;
        }

        // Case B: Strict mode, reply to another user, long monologue/meeting (>45s), or addressing another human member -> SILENT!
        const replyTarget = msg.reply_to_message?.from;
        const isReplyToOther = Boolean(replyTarget && replyTarget.id !== ctx.me.id);
        if (
          chatMode === "strict" ||
          isReplyToOther ||
          meta.duration > MAX_SOCIAL_AUTO_VOICE_SEC ||
          isAddressedToOtherMember(transcript, roster, from.id)
        ) {
          return;
        }

        // Case C: Active Tier-1 Follow-up within conversation floor
        if (engagementEngine) {
          const follow = await engagementEngine.evaluateFollowUp({
            chatId: chat.id,
            mode: chatMode,
            limitPer30MinOverride: customLimit,
            botWakeName,
            speakerName: speaker,
            speakerUserId: from.id,
            text: transcript,
            isReplyToOtherUser: false,
            mentionsOtherUsername: false,
            recentTurns,
          });
          if (follow.shouldFollowUp) {
            const role = await adminGuard.resolveCallerRole(ctx.api, chat.type, chat.id, from.id);
            if (role !== "denied") {
              await handleAiQuery(ctx, transcript, role, undefined, true);
            }
            return;
          }

          // Case D: Route through Tier-2 EngagementEngine (SILENT / REACT_ONLY / CHIME_IN / HANDOFF)
          const memberInsightsSummary = memoryDb.formatMemberInsightForPrompt(chat.id, from.id);
          const decision = await engagementEngine.evaluateTier2({
            chatId: chat.id,
            mode: chatMode,
            limitPer30MinOverride: customLimit,
            botWakeName,
            speakerName: speaker,
            text: transcript,
            recentTurns,
            rulesHint: groupRules,
            memberInsightsSummary,
            isVoiceTranscript: true,
            voiceEchoed: shouldEcho,
            isMutedNow: async () => Boolean(await store.getGroupMuteState(chat.id)),
          });

          if (decision.action === "SILENT") return;

          if (decision.action === "HANDOFF") {
            const role = await adminGuard.resolveCallerRole(ctx.api, chat.type, chat.id, from.id);
            if (role !== "denied") {
              await handleAiQuery(ctx, transcript, role, undefined, true);
            }
            return;
          }

          if (decision.action === "REACT_ONLY" && decision.emoji && expressionService) {
            await expressionService
              .reactToMessage(ctx.api, chat.id, msg.message_id, decision.emoji)
              .catch(() => undefined);
            return;
          }

          if (decision.action === "CHIME_IN" && decision.reply) {
            recordTurn(chat.id, botWakeName, decision.reply);
            engagementEngine.recordBotReply(chat.id, decision.reply, from.id, false);
            await sendLongReply(ctx, decision.reply);
            if (decision.emoji && expressionService) {
              await expressionService
                .reactToMessage(ctx.api, chat.id, msg.message_id, decision.emoji)
                .catch(() => undefined);
            }
          }
        }
      } catch (err) {
        console.warn(
          `[MediaIngest] Voice transcription warning:`,
          err instanceof Error ? err.message : err,
        );
        if (!inGroup || isReplyToBot) {
          await sendLongReply(
            ctx,
            `⚠️ Không thể chuyển tệp âm thanh sang chữ: ${err instanceof Error ? err.message : String(err)}`,
          ).catch(() => undefined);
        }
      } finally {
        if (tempAbsPath) {
          await fs.unlink(tempAbsPath).catch(() => undefined);
        }
      }
    });

    if (!accepted && (!inGroup || isReplyToBot) && !isMuted) {
      await sendLongReply(
        ctx,
        "⏳ Hàng đợi xử lý âm thanh đang bận, vui lòng gửi lại sau vài giây nhé!",
      );
    }
  };

  bot.on("message:voice", async (ctx, next) => {
    const voice = ctx.msg.voice;
    if (voice) {
      await processIncomingAudio(ctx, {
        fileId: voice.file_id,
        duration: voice.duration ?? 0,
        fileSize: voice.file_size ?? 0,
        ext: "ogg",
      });
    }
    await next();
  });

  bot.on("message:audio", async (ctx, next) => {
    const audio = ctx.msg.audio;
    if (audio) {
      const extFromName = audio.file_name ? path.extname(audio.file_name).replace(/^\./, "") : "";
      await processIncomingAudio(ctx, {
        fileId: audio.file_id,
        duration: audio.duration ?? 0,
        fileSize: audio.file_size ?? 0,
        ext: extFromName || "mp3",
        title: audio.title || audio.file_name,
      });
    }
    await next();
  });
}
