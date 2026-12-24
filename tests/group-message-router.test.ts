import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Bot, Context } from "grammy";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliModelProvider } from "../src/ai/cli-provider.js";
import { GroupThreadTracker } from "../src/ai/thread-tracker.js";
import type { AppConfig } from "../src/config/env.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { BotBridgeGuard } from "../src/security/bot-bridge-guard.js";
import { EgressSanitizer } from "../src/security/egress-sanitizer.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { GroupMemoryObserver } from "../src/storage/group-observer.js";
import { GroupHistorySearch } from "../src/storage/history-search.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { extractWakePrompt } from "../src/telegram/commands.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";
import { ExpressionService } from "../src/telegram/expression-service.js";
import { registerGroupMessageRouter } from "../src/telegram/group-message-router.js";
import { MediaLibraryStore } from "../src/telegram/media-library.js";
import { GroupPublisher } from "../src/telegram/publisher.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) {
      await fsp.rm(d, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

async function createRouterTestHarness() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-router-"));
  tempDirs.push(dir);

  const config = {
    telegramBotToken: "12345:TEST",
    ownerTelegramIds: new Set([6155469621]),
    allowedGroupIds: new Set([-100123]),
    sandboxRoot: dir,
    botWakeName: "Cục Súc",
    botAliases: ["cục súc", "bự"],
    aiCliProvider: "gemini",
    aiCliTimeoutMs: 10_000,
    aiAllowAdminActions: true,
    adminCacheTtlMs: 60_000,
    memberCooldownMs: 0,
    maxTextFileBytes: 512_000,
    maxContextChars: 40_000,
    requireBotAdminToPublish: false,
    autoSummaryEnabled: false,
    autoSummaryMinMessages: 20,
    autoSummaryIntervalMs: 3_600_000,
    memoryCompactMaxChars: 8_000,
    proactiveEnabled: true,
    proactiveCooldownMs: 0,
    defaultStickerPacks: [],
    botObserverMode: "passive",
    watchedBotUsernames: new Set(["*"]),
    maxConsecutiveBotReplies: 1,
    botToBotCooldownMs: 90_000,
  } as unknown as AppConfig;

  const sandbox = new SandboxFs(dir, 512_000);
  await sandbox.ensureRoot();
  const store = new KnowledgeStore(sandbox);
  await store.init();
  const audit = new AuditLogger(sandbox);
  const egressSanitizer = EgressSanitizer.fromAppConfig(config, dir);
  const adminGuard = new AdminGuard({
    ownerIds: new Set([6155469621]),
    allowedGroupIds: new Set([-100123]),
    cacheTtlMs: 60_000,
    memberCooldownMs: 0,
    requireBotAdminToPublish: false,
  });
  const botBridgeGuard = new BotBridgeGuard({
    mode: "passive",
    watchedBotUsernames: new Set(["*"]),
    maxConsecutiveBotReplies: 1,
    botCooldownMs: 90_000,
  });
  botBridgeGuard.setSelfBotUsername("cuc_suc_local_bot");

  const aiProvider = {
    providerName: "gemini",
    generate: vi.fn(async () => ({ text: "ok", provider: "gemini", durationMs: 5 })),
  } as unknown as CliModelProvider;

  const observer = new GroupMemoryObserver(sandbox, store, aiProvider, {
    enabled: false,
    minMessages: 20,
    intervalMs: 3_600_000,
    compactMaxChars: 8_000,
  });
  const memberRoster = new MemberRosterStore(sandbox);
  const historySearch = new GroupHistorySearch(sandbox);
  const memoryDb = new GroupMemoryDb(sandbox);
  const mediaLibrary = new MediaLibraryStore(sandbox, []);
  const expressionService = new ExpressionService(mediaLibrary, false);
  const engagementEngine = new EngagementEngine({
    enabled: true,
    cooldownMs: 0,
    botAliases: ["cục súc", "bự"],
  });
  const publisher = new GroupPublisher(sandbox, adminGuard);
  const actionExecutor = new ActionExecutor(sandbox, store, publisher, audit);
  const threadTracker = new GroupThreadTracker();
  const chatHistories = new Map<number, Array<{ speaker: string; text: string }>>();

  const handlers = new Map<string, (ctx: Context) => Promise<void>>();
  const fakeBot = {
    on: vi.fn((event: string, fn: (ctx: Context) => Promise<void>) => {
      handlers.set(event, fn);
    }),
    isInited: () => true,
    botInfo: { id: 999, is_bot: true, first_name: "Cục Súc", username: "cuc_suc_local_bot" },
    api: {
      sendMessage: vi.fn().mockResolvedValue({ message_id: 99 }),
      sendChatAction: vi.fn().mockResolvedValue(true),
    },
  } as unknown as Bot;

  const handleAiQuery = vi.fn(async () => undefined);
  const sendLongReply = vi.fn(async () => 1);
  const executePhotoEdit = vi.fn(async () => undefined);

  const controller = registerGroupMessageRouter(fakeBot, {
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
    isGroupChat: (t) => t === "group" || t === "supergroup",
    getDisplayName: (ctx) => (ctx.from?.username ? `@${ctx.from.username}` : "Member"),
    escapeRegExp: (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    extractReplyContext: () => null,
    buildConversationTitle: () => "Test Group",
    extractWakePrompt,
    resolveRoleOrNotify: async () => "owner",
    sendLongReply,
    recordTurn: (chatId, speaker, text) => {
      const arr = chatHistories.get(chatId) ?? [];
      arr.push({ speaker, text });
      chatHistories.set(chatId, arr);
    },
    getOrWarmChatHistory: async (chatId) => chatHistories.get(chatId) ?? [],
    enqueueChatTask: async (_cid, task) => await task(),
    downloadTelegramFileToSandbox: async () => ({ savedPath: "", bytes: 0 }),
    handleAiQuery,
    executePhotoEdit,
  });

  return {
    handlers,
    controller,
    store,
    memoryDb,
    engagementEngine,
    handleAiQuery,
    sendLongReply,
    fakeBot,
  };
}

function createTextCtx(chatId: number, text: string, msgId = 10): Context {
  const message = { message_id: msgId, text };
  return {
    chat: { id: chatId, type: "supergroup", title: "Router Test Group" },
    from: { id: 6155469621, is_bot: false, first_name: "Huynh", username: "huynhnv135" },
    me: { id: 999, is_bot: true, first_name: "Cục Súc", username: "cuc_suc_local_bot" },
    msg: message,
    message,
    api: { sendChatAction: vi.fn().mockResolvedValue(true) },
    reply: vi.fn().mockResolvedValue({ message_id: msgId + 1 }),
  } as unknown as Context;
}

describe("Group Message Router (v16.1 Coverage)", () => {
  it("answers once when a member adds a wake name to a recent unanswered text", async () => {
    const h = await createRouterTestHarness();
    try {
      const group = -100123;
      await h.store.setGroupChatMode(group, "strict", "owner");
      await h.store.addGroupAlias(group, "Bạn Sóc");
      const send = h.handlers.get("message:text")!;
      const edit = h.handlers.get("edited_message:text")!;
      const now = Math.floor(Date.now() / 1000);
      const update = (text: string, id: number, edited = false, date = now - 24) => {
        const ctx = createTextCtx(group, text, id);
        Object.assign(ctx.msg!, { date, message_thread_id: 52 });
        if (edited) Object.assign(ctx, { editedMessage: Object.assign(ctx.msg!, { edit_date: now }) });
        return ctx;
      };
      const query = "có ảnh anh Sơn không em ?";
      const wake = "Bạn Sóc ơi " + query;
      await send(update(query, 910));
      await edit(update(query + "?", 910, true));
      expect(h.handleAiQuery).not.toHaveBeenCalled();
      const changed = update(wake, 910, true);
      await Promise.all([edit(changed), edit(changed)]);
      await edit(update(wake + "!", 910, true));
      expect(h.handleAiQuery).toHaveBeenCalledTimes(1);
      expect(h.handleAiQuery).toHaveBeenCalledWith(changed, wake, "owner");

      await send(update(wake, 911));
      await edit(update(wake + "!", 911, true));
      await edit(update(wake, 912, true));
      await send(update(query, 913, false, now - 3600));
      await edit(update(wake, 913, true, now - 3600));
      await send(update(query, 914));
      const foreign = update(wake, 914, true);
      Object.assign(foreign.from!, { id: 202 });
      await edit(foreign);
      const moved = update(wake, 914, true);
      Object.assign(moved.msg!, { message_thread_id: 99 });
      await edit(moved);
      const forwarded = update(wake, 914, true);
      Object.assign(forwarded.msg!, { forward_origin: { type: "user" } });
      await edit(forwarded);
      await edit(update("/ask " + wake, 914, true));
      await h.store.setGroupMute(group, {mutedUntilMs: Date.now() + 60000, untilLabel: "test", mutedBy: "owner"});
      await edit(update(wake, 914, true));
      expect(h.handleAiQuery).toHaveBeenCalledTimes(2);
    } finally {
      h.memoryDb.closeAll();
    }
  });

  it("routes wake-word group messages to handleAiQuery and ignores non-wake chatter in strict mode", async () => {
    const h = await createRouterTestHarness();
    try {
      const onText = h.handlers.get("message:text");
      expect(onText).toBeDefined();

      await h.store.setGroupChatMode(-100123, "strict", "owner");

      // Casual message without wake word in strict mode -> MUST NOT trigger AI
      await onText!(createTextCtx(-100123, "trưa nay anh em ăn gì thế?", 11));
      expect(h.handleAiQuery).not.toHaveBeenCalled();

      // Wake word message -> MUST trigger handleAiQuery with extracted prompt
      await onText!(createTextCtx(-100123, "Cục Súc kiểm tra giúp anh lịch hôm nay", 12));
      expect(h.handleAiQuery).toHaveBeenCalledTimes(1);
      expect(h.handleAiQuery.mock.calls[0]![1]).toContain("kiểm tra giúp anh lịch hôm nay");
    } finally {
      h.memoryDb.closeAll();
    }
  });

  it("silently suppresses proactive/follow-up AI triggers when the group is muted", async () => {
    const h = await createRouterTestHarness();
    try {
      const onText = h.handlers.get("message:text")!;
      await h.store.setGroupChatMode(-100123, "party", "owner");
      await h.store.setGroupMute(-100123, {
        mutedUntilMs: Date.now() + 600_000,
        untilLabel: "10 phút nữa",
        mutedBy: "@huynhnv135",
      });

      await onText(createTextCtx(-100123, "trưa nay cả nhóm có ai rảnh đi cà phê không nhỉ?", 20));
      expect(h.handleAiQuery).not.toHaveBeenCalled();
    } finally {
      h.memoryDb.closeAll();
    }
  });

  it("handles external bot messages passively via BotBridgeGuard without runaway replies", async () => {
    const h = await createRouterTestHarness();
    try {
      await h.controller.handleExternalBotMessage({
        chatId: -100123,
        messageId: 500,
        senderBotId: 888,
        senderBotUsername: "Cap_Tan_Bot",
        senderDisplayName: "Cáp Tần",
        text: "Chào cả nhà, mình là bot bên ngoài!",
        isReplyToSelf: false,
      });

      // In passive mode, external bot messages are observed & stored, NEVER replied to!
      expect(h.fakeBot.api.sendMessage).not.toHaveBeenCalled();
      expect(h.handleAiQuery).not.toHaveBeenCalled();
    } finally {
      h.memoryDb.closeAll();
    }
  });
});
