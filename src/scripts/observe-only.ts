import "dotenv/config";
import path from "node:path";
import { loadConfig } from "../config/env.js";
import { AdminGuard } from "../security/admin-guard.js";
import { BotBridgeGuard } from "../security/bot-bridge-guard.js";
import { ProcessInstanceLock } from "../security/process-lock.js";
import { SandboxFs } from "../security/sandbox-fs.js";
import { GroupMemoryDb } from "../storage/group-memory-db.js";
import { GroupSyncService } from "../storage/group-sync-service.js";
import { groupDirRel } from "../shared/text-vector.js";
import { MtprotoReadOnlyObserver } from "../telegram/mtproto-observer.js";
import type { MtprotoMediaFilterKind } from "../telegram/mtproto-observer.js";

function parseCliArgs(argv: string[]): {
  syncChat?: number;
  all?: boolean;
  resume?: boolean;
  hours?: number;
  limit?: number;
  downloadMediaChat?: number;
  mediaType: MtprotoMediaFilterKind;
} {
  const out: {
    syncChat?: number;
    all?: boolean;
    resume?: boolean;
    hours?: number;
    limit?: number;
    downloadMediaChat?: number;
    mediaType: MtprotoMediaFilterKind;
  } = { mediaType: "all" };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const next = argv[i + 1];
    if (arg === "--sync-chat" && next) {
      out.syncChat = Number(next);
      i += 1;
    } else if (arg === "--download-media" && next) {
      out.downloadMediaChat = Number(next);
      i += 1;
    } else if (arg === "--type" && next) {
      if (["all", "photo", "video", "doc", "voice", "gif"].includes(next)) {
        out.mediaType = next as MtprotoMediaFilterKind;
      }
      i += 1;
    } else if (arg === "--hours" && next) {
      out.hours = Number(next);
      i += 1;
    } else if (arg === "--limit" && next) {
      out.limit = Number(next);
      i += 1;
    } else if (arg === "--all") {
      out.all = true;
    } else if (arg === "--resume") {
      out.resume = true;
    }
  }
  return out;
}

/**
 * Headless Read-Only MTProto Observer & Archiver (`npm run observe`):
 * - Continuous mode (no `--sync-chat` / `--download-media`): captures ALL group messages & media metadata
 *   into per-group `transcript-YYYY-MM-DD.jsonl` and `memory.sqlite` without starting Bot API polling.
 * - One-shot CLI mode: run full historical sync or batch media download cleanly from terminal/Docker.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.mtprotoEnabled || !config.telegramApiId || !config.telegramApiHash || !config.telegramSessionString) {
    console.error(
      "❌ Headless `observe` yêu cầu MTPROTO_ENABLED=true, TELEGRAM_API_ID, TELEGRAM_API_HASH, và TELEGRAM_SESSION_STRING (chạy `npm run auth:observer` trước).",
    );
    process.exit(1);
  }

  const args = parseCliArgs(process.argv.slice(2));
  const isOneShot = args.syncChat !== undefined || args.downloadMediaChat !== undefined;
  const archiveMode = process.argv.includes("--archive") || Boolean(config.accountArchive?.enabled);
  if (archiveMode && isOneShot) throw new Error("Archive mode cannot be combined with legacy one-shot sync/media flags.");
  const instanceLock = new ProcessInstanceLock(config.sandboxRoot, "observer.lock");
  const lockRes = instanceLock.acquire();
  if (!lockRes.ok) {
    console.error(`⛔ Another headless observer is already running (PID=${lockRes.existingPid}).`);
    process.exit(1);
  }
  process.on("exit", () => instanceLock.release());

  const sandbox = new SandboxFs(config.sandboxRoot, config.maxTextFileBytes);
  await sandbox.ensureRoot();
  const adminGuard = new AdminGuard({
    ownerIds: config.ownerTelegramIds,
    allowedGroupIds: config.allowedGroupIds,
    disabledGroupIds: config.disabledGroupIds,
    cacheTtlMs: config.adminCacheTtlMs,
    memberCooldownMs: config.memberCooldownMs,
    requireBotAdminToPublish: config.requireBotAdminToPublish,
  });
  for (const chatId of [args.syncChat, args.downloadMediaChat]) {
    if (chatId !== undefined && (!Number.isSafeInteger(chatId) || chatId >= 0 || !adminGuard.isGroupAllowed(chatId))) {
      throw new Error("Requested MTProto group is invalid, disabled or not allowed.");
    }
  }
  const memoryDb = new GroupMemoryDb(sandbox, { isGroupAllowed: (chatId) => adminGuard.isGroupAllowed(chatId) });
  const botBridgeGuard = new BotBridgeGuard({
    mode: config.botObserverMode,
    watchedBotUsernames: config.watchedBotUsernames,
    maxConsecutiveBotReplies: config.maxConsecutiveBotReplies,
    botCooldownMs: config.botToBotCooldownMs,
  });

  let observerClient: MtprotoReadOnlyObserver | null = null;
  const groupSyncService = new GroupSyncService({
    sandbox,
    memoryDb,
    getMtproto: () => observerClient,
    maxMediaFileMb: config.maxMediaDownloadMb,
  });

  observerClient = new MtprotoReadOnlyObserver({
    apiId: config.telegramApiId,
    apiHash: config.telegramApiHash,
    sessionString: config.telegramSessionString,
    guard: botBridgeGuard,
    isGroupAllowed: (cid) => adminGuard.isGroupAllowed(cid),
    onExternalBotMessage: async () => undefined,
    archive: archiveMode && config.accountArchive ? { sandbox, config: config.accountArchive } : undefined,
    onAnyGroupMessage: isOneShot || archiveMode
      ? undefined
      : async (msg) => {
          const dateStr = msg.createdAt.slice(0, 10);
          const rel = `${groupDirRel(msg.chatId)}/transcript-${dateStr}.jsonl`;
          const entry = {
            timestamp: msg.createdAt,
            messageId: msg.messageId, topicId: msg.topicId,
          artifactRefs: msg.mediaKind ? [`telegram-media:${msg.chatId}:${msg.messageId}`] : [],
          replyToMessageId: msg.replyToMessageId, origin: "mtproto-live",
            chatId: msg.chatId,
            userId: msg.senderUserId,
            speaker: msg.senderName,
            kind: msg.mediaKind ?? "text",
            content: msg.text.slice(0, 2000),
          };
          await sandbox.appendTextFile(rel, `${JSON.stringify(entry)}\n`);
          if (!msg.isBot && msg.senderUserId > 0) {
            await memoryDb
              .recordInteraction({
                chatId: msg.chatId,
                userId: msg.senderUserId,
                speaker: msg.senderName,
                kind: "signal_msg",
                question: msg.text,
                createdAt: msg.createdAt,
                minSignalThreshold: 0.2,
              })
              .catch(() => undefined);
          }
        },
  });

  await observerClient.start();

  try {
    if (args.syncChat !== undefined && Number.isSafeInteger(args.syncChat)) {
      const mode = args.resume ? "resume" : args.all ? "all" : "recent";
      console.log(`📥 Running MTProto history sync for chat ${args.syncChat} (mode=${mode})...`);
      const res = await groupSyncService.syncGroupHistory(args.syncChat, {
        mode,
        hoursBack: args.hours,
        limit: args.limit,
      });
      console.log(
        `✅ Sync done: pages=${res.pagesFetched}, fetched=${res.fetched}, transcriptSaved=${res.transcriptSaved}, sqliteImported=${res.imported}, hasMore=${res.hasMore}`,
      );
      return;
    }

    if (args.downloadMediaChat !== undefined && Number.isSafeInteger(args.downloadMediaChat)) {
      console.log(
        `📥 Running MTProto batch media download for chat ${args.downloadMediaChat} (type=${args.mediaType})...`,
      );
      const res = await groupSyncService.downloadGroupMediaBatch(args.downloadMediaChat, {
        mediaFilter: args.mediaType,
        limit: args.limit ?? (args.all ? 1000 : 100),
        resume: args.resume,
      });
      console.log(
        `✅ Media download done: scanned=${res.scanned}, saved=${res.downloaded} (${(res.totalBytes / (1024 * 1024)).toFixed(2)} MB), dir=workspace/${res.folderRel}`,
      );
      return;
    }

    console.log(archiveMode ? "👁️ Isolated account archive running; local analysis only (Ctrl+C to stop)."
      : "👁️ Headless MTProto Observer đang lắng nghe realtime (Ctrl+C để dừng)...");
    await new Promise<void>((resolve) => {
      const stop = () => resolve();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  } finally {
    await observerClient.stop();
    memoryDb.closeAll();
    instanceLock.release();
  }
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  path.basename(process.argv[1]).startsWith("observe-only");

if (isDirectEntry) {
  void main();
}
