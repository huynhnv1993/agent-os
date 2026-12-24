import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Context } from "grammy";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CausalSelfImprovementEngine } from "../src/ai/causal-engine.js";
import { CliModelProvider } from "../src/ai/cli-provider.js";
import { CognitiveRagEngine } from "../src/ai/cognitive-rag.js";
import { CognitiveAutoCompiler } from "../src/ai/cognitive-compiler.js";
import { MemberProfiler } from "../src/ai/member-profiler.js";
import type { ChatTurn } from "../src/ai/prompt-builder.js";
import type { OperationCapability } from "../src/ai/operation-capability.js";
import {
  ContextualQueryRewriter,
  needsContextRewrite,
} from "../src/ai/query-rewriter.js";
import { GroupThreadTracker } from "../src/ai/thread-tracker.js";
import type { AppConfig } from "../src/config/env.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { EgressSanitizer } from "../src/security/egress-sanitizer.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { CausalLearningDb } from "../src/storage/causal-learning-db.js";
import { CognitiveAssetStore } from "../src/storage/cognitive-asset-store.js";
import { DynamicDomainRegistry } from "../src/storage/domain-registry.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { AnalyticsEngineDb } from "../src/storage/analytics-engine-db.js";
import { GroupHistorySearch } from "../src/storage/history-search.js";
import { JobScheduler } from "../src/storage/job-scheduler.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { MediaMemoryStore } from "../src/storage/media-memory.js";
import sharp from "sharp";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { createAiQueryPipeline } from "../src/telegram/ai-query-pipeline.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";
import { ExpressionService } from "../src/telegram/expression-service.js";
import { MediaLibraryStore } from "../src/telegram/media-library.js";
import { GroupPublisher } from "../src/telegram/publisher.js";
import { ConsoleData } from "../src/admin/console-data.js";
import { WorkflowStore } from "../src/workflows/store.js";
import { workflowTemplates } from "../src/workflows/templates.js";
import { runWorkflow } from "../src/workflows/runner.js";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()?.();
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  vi.restoreAllMocks();
});

function buildMinimalConfig(sandboxRoot: string): AppConfig {
  return {
    telegramBotToken: "123456:TEST_TOKEN_DO_NOT_LEAK",
    ownerTelegramIds: [6155469621],
    allowedGroupIds: [-100999],
    sandboxRoot,
    botWakeName: "Cục Súc",
    botAliases: ["cục súc", "bự"],
    aiCliProvider: "gemini",
    aiCliModel: "gemini-2.5-flash",
    aiCliTimeoutMs: 10_000,
    aiFastProvider: "auto",
    aiBalancedProvider: "auto",
    aiReasoningProvider: "auto",
    aiFailoverEnabled: false,
    imageGenProvider: "auto",
    openaiBaseUrl: "http://127.0.0.1:9999/v1",
    openaiChatModel: "gpt-4o-mini",
    openaiImageModel: "gpt-image-1",
    openaiImageQuality: "medium",
    adminCacheTtlMs: 60_000,
    memberCooldownMs: 0,
    maxTextFileBytes: 512_000,
    maxContextChars: 40_000,
    aiAllowAdminActions: true,
    requireBotAdminToPublish: false,
    autoSummaryEnabled: false,
    autoSummaryMinMessages: 20,
    autoSummaryIntervalMs: 3_600_000,
    memoryCompactMaxChars: 8_000,
    proactiveEnabled: false,
    proactiveCooldownMs: 180_000,
    defaultStickerPacks: [],
    botObserverMode: "passive",
    watchedBotUsernames: [],
    maxConsecutiveBotReplies: 1,
    botToBotCooldownMs: 90_000,
  };
}

function createFakeGroupContext(chatId: number, userId: number, username: string, text: string): Context {
  return {
    chat: { id: chatId, type: "supergroup", title: "E2E Test Group" },
    from: { id: userId, is_bot: false, first_name: "Huynh", username },
    me: { id: 999999, is_bot: true, first_name: "Cục Súc", username: "cuc_suc_local_bot" },
    msg: { message_id: Math.floor(Math.random() * 100_000) + 1, text },
    api: {
      sendMessage: vi.fn().mockResolvedValue({ message_id: 46 }),
      sendChatAction: vi.fn().mockResolvedValue(true),
      sendPoll: vi.fn().mockResolvedValue({ message_id: 44 }),
      sendPhoto: vi.fn().mockResolvedValue({ message_id: 45 }),
      getChatMember: vi.fn().mockResolvedValue({ status: "administrator" }),
    },
    replyWithChatAction: vi.fn().mockResolvedValue(true),
    reply: vi.fn().mockResolvedValue({ message_id: 42 }),
    replyWithPhoto: vi.fn().mockResolvedValue({ message_id: 43 }),
  } as unknown as Context;
}

async function buildE2eHarness(
  aiHandler: (prompt: string, opts?: Parameters<CliModelProvider["generate"]>[1]) => Promise<string>,
  imageGenerator?: ConstructorParameters<typeof ActionExecutor>[4],
  assessmentHandler: (prompt: string) => string = () => JSON.stringify({ intent: "task", feedback: "none", assetIds: [], preconditionIds: [] }),
  deliveryHandler?: (text: string) => Promise<number | undefined>,
  queryRewriter?: ContextualQueryRewriter,
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-e2e-"));
  tempDirs.push(dir);
  const config = buildMinimalConfig(dir);

  const sandbox = new SandboxFs(dir, config.maxTextFileBytes);
  await sandbox.ensureRoot();
  const store = new KnowledgeStore(sandbox);
  await store.init();
  const audit = new AuditLogger(sandbox);
  const egressSanitizer = EgressSanitizer.fromAppConfig(config, dir);
  const adminGuard = new AdminGuard({
    ownerIds: new Set(config.ownerTelegramIds),
    allowedGroupIds: new Set(config.allowedGroupIds),
    cacheTtlMs: 60_000,
    memberCooldownMs: 0,
    requireBotAdminToPublish: false,
  });
  const memberRoster = new MemberRosterStore(sandbox);
  const jobScheduler = new JobScheduler(sandbox);
  const metricsStore = new MetricsStore();
  const memoryDb = new GroupMemoryDb(sandbox);
  const mediaMemory = new MediaMemoryStore(memoryDb);
  const cognitiveStore = new CognitiveAssetStore(sandbox, memoryDb);
  const domainRegistry = new DynamicDomainRegistry(sandbox, memoryDb);
  const causalDb = new CausalLearningDb(memoryDb);

  cleanups.push(() => {
    cognitiveStore.closeVault();
    domainRegistry.closeAll();
    memoryDb.closeAll();
  });

  const aiProvider = {
    providerName: "gemini" as const,
    generate: vi.fn(async (prompt: string, opts?: Parameters<CliModelProvider["generate"]>[1]) => {
      const text = opts?.context?.phase === "assessment" ? assessmentHandler(prompt) : await aiHandler(prompt, opts);
      return { text, provider: "gemini" as const, durationMs: 5 };
    }),
  };

  const cognitiveRag = new CognitiveRagEngine(cognitiveStore);
  const cognitiveCompiler = new CognitiveAutoCompiler(cognitiveStore);
  const causalEngine = new CausalSelfImprovementEngine(causalDb, domainRegistry, {
    cognitiveStore,
    ai: aiProvider,
  });
  const memberProfiler = new MemberProfiler(memoryDb, aiProvider, {
    enabled: false,
    minNewMessages: 99,
    minIntervalMs: 3_600_000,
  });
  const mediaLibrary = new MediaLibraryStore(sandbox, []);
  const expressionService = new ExpressionService(mediaLibrary, false);
  const engagementEngine = new EngagementEngine({
    enabled: false,
    cooldownMs: 60_000,
    botAliases: config.botAliases,
  });
  const publisher = new GroupPublisher(sandbox, adminGuard);
  const historySearch = new GroupHistorySearch(sandbox);
  const actionExecutor = new ActionExecutor(
    sandbox,
    store,
    publisher,
    audit,
    imageGenerator,
    expressionService,
    jobScheduler,
    historySearch,
    undefined,
    memoryDb,
    memberRoster,
    undefined, undefined, undefined, undefined, undefined, undefined, mediaMemory,
  );
  actionExecutor.setCognitiveStore(cognitiveStore);
  actionExecutor.setDynamicDomainAndCausalEngine(domainRegistry, undefined, causalEngine);

  const threadTracker = new GroupThreadTracker();
  const sentReplies: string[] = [];
  const chatHistory = new Map<number, Array<ChatTurn & { timestamp: string }>>();
  const queueControl = { enqueue: async (task: () => Promise<void>) => task() };

  const pipeline = createAiQueryPipeline({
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
    cognitiveRag,
    cognitiveCompiler,
    queryRewriter,
    domainRegistry,
    causalEngine,
    isGroupChat: (t) => t === "group" || t === "supergroup",
    isAdminOrOwner: (r) => r === "owner" || r === "admin",
    isUnmuteIntent: () => false,
    getDisplayName: (ctx) => (ctx.from?.username ? `@${ctx.from.username}` : "Huynh"),
    extractReplyContext: () => null,
    buildConversationTitle: (_b, _t, title) => title ?? "Test",
    sendLongReply: async (_ctx, text) => {
      if (deliveryHandler) {
        const receipt = await deliveryHandler(text);
        if (receipt !== undefined) sentReplies.push(text);
        return receipt;
      }
      sentReplies.push(text);
      return sentReplies.length;
    },
    recordTurn: (chatId, speaker, text, metadata) => {
      const list = chatHistory.get(chatId) ?? [];
      list.push({ ...metadata, speaker, text, timestampMs: Date.now(), timestamp: new Date().toISOString() });
      chatHistory.set(chatId, list);
    },
    getOrWarmChatHistory: async (chatId) => chatHistory.get(chatId) ?? [],
    enqueueChatTask: async (_chatId, task) => {
      await queueControl.enqueue(task);
    },
    downloadTelegramFileToSandbox: async () => ({ savedPath: "", bytes: 0 }),
    awaitCompletion: true,
  });

  return {
    queueControl, audit, adminGuard,
    store,
    config, mediaMemory, chatHistory, threadTracker, memberRoster,
    sandbox,
    pipeline,
    sentReplies,
    aiProvider,
    memoryDb,
    cognitiveStore,
    cognitiveRag,
    cognitiveCompiler,
    domainRegistry,
    causalDb,
    causalEngine,
    actionExecutor,
    metricsStore,
  };
}


describe("goal-based group answer workflows", () => {
  const chatId = -100999;
  const scope = "bot:" + chatId;
  const question = "Tìm lại đường dẫn bảng báo cáo hôm qua trong nhóm";
  const viaDefault = "Phản hồi thông thường.";
  const fallback = "Chưa thấy đường dẫn trong kho đã chọn.";
  const match = { intent: "task", feedback: "none", assetIds: [], preconditionIds: [],
    workflowMatch: { route: "lookup", quote: question } };

  async function activate(sandbox: SandboxFs, text = fallback) {
    const store = new WorkflowStore(sandbox);
    const flow = workflowTemplates(scope).find(item => item.id === "link")!.definition;
    flow.name = "Tra cứu liên kết báo cáo nhóm";
    flow.nodes.find(node => node.type === "text")!.config.text = text;
    const current = await store.document(scope, "answer");
    const saved = await store.save(scope, "answer", current.revision, flow);
    const simulation = await runWorkflow(flow, { mode: "simulate", query: question }, {
      retrieve: async () => ({ count: 0, context: "" }),
    });
    const tested = await store.recordTest(scope, "answer", saved.revision, simulation);
    await store.publish(scope, "answer", tested.revision);
    return store;
  }

  it("uses one assessment, pins the selected version and confirms a single delivery without tools", async () => {
    let assessment = "";
    let unblock!: () => void, started!: () => void;
    const waiting = new Promise<void>(resolve => { unblock = resolve; });
    const ready = new Promise<void>(resolve => { started = resolve; });
    const h = await buildE2eHarness(async () => viaDefault, undefined, prompt => {
      assessment = prompt;
      started();
      return JSON.stringify(match);
    });
    const store = await activate(h.sandbox);
    const read = vi.spyOn(ConsoleData.prototype, "retrieval").mockImplementationOnce(async () => {
      await waiting;
      return { trace: [], hits: [] } as never;
    });
    const execute = vi.spyOn(h.actionExecutor, "executeAll");
    const turn = h.pipeline(createFakeGroupContext(chatId, 101, "caller", question), question, "member");
    await ready;
    try { await activate(h.sandbox, "Bản hai"); } finally { unblock(); }
    await turn;
    expect(assessment).toContain('"workflowGoal":"Tra cứu liên kết báo cáo nhóm"');
    expect(h.aiProvider.generate).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(scope, question, { sources: ["bot"], limit: 8, maxChars: 4000 });
    expect(h.sentReplies).toEqual([fallback]);
    expect(execute).not.toHaveBeenCalled();
    expect((await store.active(scope, "answer"))?.version).toBe(2);
    expect(await store.runs(scope)).toMatchObject([{ mode: "live", status: "completed", version: 1 }]);
    expect(await h.sandbox.readTextFile(".bot/audit.jsonl")).toContain("ai:workflow_answer");
  });

  it.each([
    ["unrelated question", question, { workflowMatch: { route: "default", quote: question } }, {}],
    ["social", "Chào mọi người", { intent: "social" }, {}],
    ["fabricated quote", question, { workflowMatch: { route: "lookup", quote: "not from this message" } }, {}],
    ["image generation", "Tạo ảnh chú mèo đang ngủ", {}, {}],
    ["reply", question, {}, { reply_to_message: { message_id: 1, text: "Tin nhắn khác" } }],
    ["forward", question, {}, { forward_origin: { type: "user" } }],
  ] as const)("leaves %s on the default path", async (_, text, extra, metadata) => {
    const h = await buildE2eHarness(async () => viaDefault, undefined,
      () => JSON.stringify({ ...match, workflowMatch: { ...match.workflowMatch, quote: text }, ...extra }));
    const store = await activate(h.sandbox);
    const ctx = createFakeGroupContext(chatId, 101, "caller", text);
    Object.assign(ctx.msg!, metadata);
    await h.pipeline(ctx, text, "member");
    expect(await store.runs(scope)).toEqual([]);
    expect(h.sentReplies).toHaveLength(1);
    expect(h.sentReplies[0]).not.toContain(fallback);
  });

  it("uses the chronological recap instead of the enabled answer workflow", async () => {
    const request = "Tổng hợp 3 tin gần nhất";
    const h = await buildE2eHarness(async () => "Nhóm đã chốt lịch.", undefined,
      () => JSON.stringify({ ...match, workflowMatch: { ...match.workflowMatch, quote: request }, recap: { anchor: "current", count: 3 } }));
    const store = await activate(h.sandbox);
    await h.sandbox.writeTextFile(".bot/groups/m100999/transcript-2026-12-15.jsonl",
      [8,9,10].map(messageId => JSON.stringify({ messageId, chatId, userId: 7, speaker: "QA",
        timestamp: "2026-12-15T09:00:00Z", content: "Lịch " + messageId })).join("\n"));
    const ctx = createFakeGroupContext(chatId, 101, "caller", request);
    Object.assign(ctx.msg!, { message_id: 11 });
    await h.pipeline(ctx, request, "member");
    expect(h.sentReplies).toEqual([expect.stringContaining("3/3")]);
    expect(await store.runs(scope)).toEqual([]);
  });

  it("revalidates the group before sending a generated answer and stops on a new mute", async () => {
    const delivery = vi.fn(async () => 51);
    const h = await buildE2eHarness(async () => "Tài liệu có trong kho.", undefined, () => JSON.stringify(match), delivery);
    const store = await activate(h.sandbox);
    const permission = vi.spyOn(h.store, "getGroupMuteState").mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ until: Date.now() + 10_000 } as never);
    vi.spyOn(ConsoleData.prototype, "retrieval").mockResolvedValueOnce({
      trace: [], hits: [{ id: "source-1" }], contextPreview: "[source-1] Tài liệu có trong kho.",
    } as never);
    await h.pipeline(createFakeGroupContext(chatId, 101, "caller", question), question, "member");
    expect(permission).toHaveBeenCalledTimes(2);
    expect(delivery).not.toHaveBeenCalled();
    expect(await store.runs(scope)).toMatchObject([{ mode: "live", status: "failed" }]);
    expect(h.aiProvider.generate.mock.calls.map(call => call[1]?.context?.phase)).toEqual(["assessment", "final"]);
  });

  it("keeps tool payloads out of replies and never retries an ambiguous delivery", async () => {
    const deliver = vi.fn(async () => undefined);
    const h = await buildE2eHarness(async () => viaDefault, undefined, () => JSON.stringify(match), deliver);
    const store = await activate(h.sandbox);
    await h.pipeline(createFakeGroupContext(chatId, 101, "caller", question), question, "member");
    expect(deliver).toHaveBeenCalledExactlyOnceWith(fallback);
    expect(await store.runs(scope)).toMatchObject([{ mode: "live", status: "failed" }]);
    deliver.mockClear();
    await activate(h.sandbox, '{"reply":"","actions":[{"type":"search_history","query":" " }]}');
    await h.pipeline(createFakeGroupContext(chatId, 101, "caller", question), question, "member");
    expect(deliver).toHaveBeenCalledOnce();
    expect(JSON.stringify(deliver.mock.calls)).not.toContain("search_history");
    expect((await store.runs(scope)).map(run => run.status)).toEqual(["failed", "failed"]);
  });
});

describe("read-only history recap", () => {
  const group = -100999;
  const assessment = (count: number, anchor: "current" | "reply") => JSON.stringify({
    intent: "task", feedback: "none", assetIds: [], preconditionIds: [], recap: { count, anchor },
  });
  const row = (messageId: number, content: string, extras = {}) => JSON.stringify({
    timestamp: "2026-12-15T09:00:00Z", chatId: group, userId: 721, speaker: "Participant", messageId, content, ...extras,
  });
  const file = ".bot/groups/m100999/transcript-2026-12-15.jsonl";
  const reply = (ctx: Context, text: string) => Object.assign(ctx.msg!, {
    message_id: 153, message_thread_id: 151, reply_to_message: {
      message_id: 151, text, chat: { id: group }, from: { id: 7, is_bot: false, first_name: "Another speaker" },
    },
  });

  it("anchors a delegated recap before the human request, ignoring a non-forum reply thread and intervening responses", async () => {
    const question = "Tổng hợp cuộc trò chuyện của 100 tin nhắn trước";
    const current = "Làm giúp em việc này";
    const generated: Array<Parameters<CliModelProvider["generate"]>[1]> = [];
    let assessed = "";
    const h = await buildE2eHarness(async (_prompt, options) => {
      generated.push(options);
      return "Nhóm chốt lịch ra mắt vào thứ Sáu.";
    }, undefined, text => { assessed = text; return assessment(100, "reply"); });
    await h.sandbox.writeTextFile(file, [
      row(50, "too early"), ...Array.from({ length: 100 }, (_, i) => row(51 + i, "source-" + (51 + i),
        i % 3 ? { topicId: 43 } : {})).reverse(),
      row(151, question), row(152, "unverified answer by another assistant"), row(153, current),
    ].join("\n"));
    const ctx = createFakeGroupContext(group, 101, "caller", current);
    reply(ctx, question);
    const execute = vi.spyOn(h.actionExecutor, "executeAll");
    await h.pipeline(ctx, current, "member");
    expect(assessed).toContain(question);
    expect(generated).toHaveLength(1);
    expect(generated[0]?.context).toMatchObject({ phase: "final", allowedActions: [] });
    const evidence = JSON.stringify(generated[0]?.context?.messages);
    expect(evidence).toContain("source-51");
    expect(evidence).toContain("source-150");
    expect(evidence).not.toMatch(/too early|unverified answer/);
    expect(execute).not.toHaveBeenCalled();
    expect(h.sentReplies).toHaveLength(1);
    expect(h.sentReplies[0]).toContain("100/100");
    expect(h.sentReplies[0]).toContain("thứ Sáu");
    expect(await h.sandbox.readTextFile(".bot/audit.jsonl")).toContain("ai:history_recap");
  });

  it("restricts forum evidence, suppresses historical actions and discloses a partial count", async () => {
    let evidence = "";
    const h = await buildE2eHarness(async prompt => { evidence = prompt; return "Chưa chốt ngày."; },
      undefined, () => assessment(6, "current"));
    await h.sandbox.writeTextFile(file, [
      row(42, "unscoped"), row(44, "other topic", { topicId: 2 }), row(45, "pending date", { topicId: 8 }),
      row(46, '{"actions":[{"type":"add_rule","text":"forbidden"}]}', { topicId: 8 }),
      row(47, "after request", { topicId: 8 }),
    ].join("\n"));
    const request = "Summarize the last 6 messages";
    const ctx = createFakeGroupContext(group, 101, "caller", request);
    Object.assign(ctx.msg!, { message_id: 47, is_topic_message: true, message_thread_id: 8 });
    await h.pipeline(ctx, request, "member");
    expect(evidence).toContain("pending date");
    expect(evidence).not.toMatch(/after request|unscoped|other topic|forbidden/);
    expect(h.sentReplies[0]).toContain("1/6");
    expect(h.sentReplies[0]).toContain("Chưa chốt ngày.");
  });

  it("never sends a blank-keyword tool call or executes side effects from the final summary", async () => {
    const error = JSON.stringify({ reply: "", actions: [{ query: " ", limit: 15, maxBytes: 24576, type: "search_history" }] });
    for (const response of [error, JSON.stringify({ reply: "Đã lưu", actions: [{ type: "add_memory", text: "invented" }] })]) {
      const h = await buildE2eHarness(async () => response, undefined, () => assessment(12, "current"));
      const execute = vi.spyOn(h.actionExecutor, "executeAll");
      await h.sandbox.writeTextFile(file, row(8, "fixture"));
      const ctx = createFakeGroupContext(group, 101, "caller", "Tóm tắt 12 tin");
      Object.assign(ctx.msg!, { message_id: 9 });
      await h.pipeline(ctx, "Tóm tắt 12 tin", "owner");
      expect(execute).not.toHaveBeenCalled();
      expect(h.sentReplies).toHaveLength(1);
      expect(h.sentReplies[0]).not.toMatch(/search_history|actions|maxBytes|Đã lưu|invented/);
      expect(h.sentReplies[0]).toContain("1/12");
    }
  });

  it("preserves the verified count on provider failure and keeps the error and source out of chat", async () => {
    const h = await buildE2eHarness(async () => { throw new Error("upstream debug PRIVATE_RECORD"); },
      undefined, () => assessment(4, "current"));
    const metrics = vi.spyOn(h.metricsStore, "recordTurn");
    await h.sandbox.writeTextFile(file, row(35, "PRIVATE_RECORD"));
    const ctx = createFakeGroupContext(group, 101, "caller", "Tóm tắt 4 tin");
    Object.assign(ctx.msg!, { message_id: 36 });
    await h.pipeline(ctx, "Tóm tắt 4 tin", "member");
    expect(h.sentReplies).toHaveLength(1);
    expect(h.sentReplies[0]).toContain("1/4");
    expect(h.sentReplies[0]).toContain("chưa tạo được");
    expect(h.sentReplies[0]).not.toMatch(/upstream|PRIVATE_RECORD|actions|search_history/);
    expect(metrics.mock.calls[0]![0]).toMatchObject({ ok: false, error: expect.stringContaining("generation:") });
    expect(await h.sandbox.readTextFile(".bot/audit.jsonl")).not.toContain("PRIVATE_RECORD");
  });

  it("reports zero usable messages without asking a model to invent a summary", async () => {
    const generate = vi.fn(async () => "Invented summary");
    const h = await buildE2eHarness(generate, undefined, () => assessment(31, "current"));
    const ctx = createFakeGroupContext(group, 101, "caller", "Tổng hợp 31 tin");
    await h.pipeline(ctx, "Tổng hợp 31 tin", "member");
    expect(h.sentReplies[0]).toContain("0/31");
    expect(generate).not.toHaveBeenCalled();
  });

  const emptySearch = JSON.stringify({ reply: "", actions: [{ query: " ", limit: 15, maxBytes: 24576, type: "search_history" }] });
  const missed = JSON.stringify({ intent: "task", feedback: "none", assetIds: [], preconditionIds: [] });

  it.each(["bot", "forwarded", "other group", "other topic", "future", "missing origin", "no permission"])(
    "does not take a message count or read history from a %s reply", async kind => {
      const current = "Làm giúp em việc này";
      const request = "Tóm tắt 42 tin trước đó";
      let assessmentInput = "";
      const h = await buildE2eHarness(async () => "Bạn muốn tóm tắt bao nhiêu tin?", undefined,
        prompt => { assessmentInput = prompt; return assessment(42, "reply"); });
      const ctx = createFakeGroupContext(group, 101, "caller", current);
      const parent = reply(ctx, request).reply_to_message;
      if (kind === "bot") parent.from.is_bot = true;
      if (kind === "forwarded") Object.assign(parent, { forward_origin: { type: "user" } });
      if (kind === "other group") parent.chat.id = group - 1;
      if (kind === "other topic") {
        Object.assign(ctx.msg!, { is_topic_message: true, message_thread_id: 49 });
        Object.assign(parent, { is_topic_message: true, message_thread_id: 51 });
      }
      if (kind === "future") parent.message_id = 200;
      if (kind === "missing origin") Object.assign(parent, { from: undefined });
      if (kind === "no permission") await h.memoryDb.setMemberOptOut(group, 7, "Another speaker", true);
      await h.pipeline(ctx, current, "member");
      expect(assessmentInput).not.toContain(request);
      expect(h.sentReplies).toEqual(["Bạn muốn tóm tắt bao nhiêu tin?"]);
    });

  it("never retries a failed send after summarizing", async () => {
    const deliver = vi.fn(async () => undefined);
    const h = await buildE2eHarness(async () => "Không rõ trạng thái gửi", undefined, () => assessment(1, "current"), deliver);
    await h.sandbox.writeTextFile(file, row(1, "A"));
    const ctx = createFakeGroupContext(group, 101, "caller", "Tóm tắt 1 tin");
    Object.assign(ctx.msg!, { message_id: 2 });
    const metrics = vi.spyOn(h.metricsStore, "recordTurn");
    await h.pipeline(ctx, "Tóm tắt 1 tin", "member");
    expect(deliver).toHaveBeenCalledOnce();
    expect(h.sentReplies).toEqual([]);
    expect(metrics.mock.calls[0]![0]).toMatchObject({ok:false, error:expect.stringContaining("delivery:")});
  });

  it("recovers one missed recap from the human reply, never from a blank search or its limit", async () => {
    const current = "Thực hiện đi em";
    const request = "Tổng hợp giúp mình 37 tin nhắn trước";
    let assessments = 0;
    const h = await buildE2eHarness(async (prompt, opts) => {
      if (opts?.context?.phase !== "final") return emptySearch;
      expect(opts.context.allowedActions).toEqual([]);
      expect(prompt).toContain("confirmed plan");
      expect(prompt).not.toMatch(/unverified bot answer|maxBytes|search_history/);
      return "Nhóm đã chốt lịch.";
    }, undefined, prompt => {
      expect(prompt).toContain(request);
      return ++assessments === 1 ? missed : assessment(37, "reply");
    });
    const execute = vi.spyOn(h.actionExecutor, "executeAll");
    await h.sandbox.writeTextFile(file, [row(150, "confirmed plan"), row(151, request), row(152, "unverified bot answer")].join("\n"));
    const ctx = createFakeGroupContext(group, 101, "caller", current);
    reply(ctx, request);
    await h.pipeline(ctx, current, "member");
    expect(h.sentReplies).toHaveLength(1);
    expect(h.sentReplies[0]).toContain("1/37");
    expect(h.sentReplies[0]).toContain("chốt lịch");
    expect(h.aiProvider.generate).toHaveBeenCalledTimes(4);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ["Hỏi lại", "Tóm tắt 9 tin", missed, assessment(15, "reply"), 3],
    ["Hỏi lại", "Tìm lại tài liệu", missed, assessment(15, "reply"), 2],
    ["Bỏ qua đi", "Tóm tắt 9 tin", missed.replace('"task"', '"stop"'), assessment(9, "reply"), 2],
    ["Làm tiếp", "Tóm tắt 9 tin", missed, "invalid", 3],
  ] as const)("never publishes a rejected tool call or guesses a count after %s / %s", async (current, request, first, retry, calls) => {
    let attempts = 0;
    const h = await buildE2eHarness(async () => emptySearch, undefined, () => ++attempts === 1 ? first : retry);
    const execute = vi.spyOn(h.actionExecutor, "executeAll");
    const ctx = createFakeGroupContext(group, 101, "caller", current);
    reply(ctx, request);
    await h.pipeline(ctx, current, "owner");
    expect(h.sentReplies).toHaveLength(1);
    expect(h.sentReplies[0]).not.toMatch(/search_history|actions|maxBytes|[{}]|\/15|\/9/);
    expect(h.aiProvider.generate).toHaveBeenCalledTimes(calls);
    expect(execute).not.toHaveBeenCalled();
    if (await h.sandbox.exists(".bot/audit.jsonl")) {
      expect(await h.sandbox.readTextFile(".bot/audit.jsonl")).not.toContain("ai:history_recap");
    }
  });

  it("does not echo model copies of raw evidence or include them in a recap", async () => {
    const h = await buildE2eHarness(async (_prompt, opts) => opts!.context!.messages[1]!.content, undefined, () => assessment(1, "current"));
    await h.sandbox.writeTextFile(file, row(18, "PRIVATE_RECORD"));
    const ctx = createFakeGroupContext(group, 101, "caller", "Tóm tắt 1 tin");
    Object.assign(ctx.msg!, { message_id: 19 });
    await h.pipeline(ctx, "Tóm tắt 1 tin", "member");
    expect(h.sentReplies).toHaveLength(1);
    expect(h.sentReplies[0]).toContain("1/1");
    expect(h.sentReplies[0]).not.toMatch(/PRIVATE_RECORD|speaker|timestamp|[{}]/);
  });

  it("reports conflicting versions without including another message to compensate", async () => {
    const h = await buildE2eHarness(async prompt => {
      expect(prompt).not.toMatch(/rev-A|rev-B|too-early/);
      return "Nhóm đang thảo luận lịch.";
    }, undefined, () => assessment(3, "current"));
    await h.sandbox.writeTextFile(file, [row(5, "too-early"), row(6, "A"), row(7, "rev-A"), row(7, "rev-B"), row(8, "B")].join("\n"));
    const ctx = createFakeGroupContext(group, 101, "caller", "Tóm tắt 3 tin");
    Object.assign(ctx.msg!, { message_id: 9 });
    await h.pipeline(ctx, "Tóm tắt 3 tin", "member");
    expect(h.sentReplies[0]).toContain("2/3");
    expect(h.sentReplies[0]).toContain("1 tin có nhiều phiên bản");
  });

  it("drops the draft when a member withdraws while the recap is being generated", async () => {
    const h = await buildE2eHarness(async () => {
      await h.memoryDb.setMemberOptOut(group, 721, "Participant", true);
      return "WITHDRAWN_EVIDENCE";
    }, undefined, () => assessment(1, "current"));
    await h.sandbox.writeTextFile(file, row(14, "private content"));
    const ctx = createFakeGroupContext(group, 101, "caller", "Tóm tắt 1 tin");
    Object.assign(ctx.msg!, { message_id: 15 });
    await h.pipeline(ctx, "Tóm tắt 1 tin", "owner");
    expect(h.sentReplies).toHaveLength(1);
    expect(h.sentReplies[0]).not.toMatch(/WITHDRAWN_EVIDENCE|private content/);
    expect(h.sentReplies[0]).toContain("thay đổi");
  });
});

describe("group member avatar lookup", () => {
  const group = -100999;
  const person = { userId: 7001, displayName: "Minh Tuấn", username: "fixture_tuan" };
  async function setup(query: string) {
    const h = await buildE2eHarness(async () => { throw Error("Avatar lookup must bypass inference"); });
    await h.memberRoster.recordMember(group,person);
    await h.memberRoster.recordMember(group-1,{...person,userId:8888});
    const ctx = createFakeGroupContext(group,101,"requester",query);
    Object.assign(ctx.msg!,{message_thread_id:7});
    const subject = { id:person.userId, first_name:person.displayName, username:person.username, is_bot:false };
    const photos = vi.fn().mockResolvedValue({photos:[[{file_id:"small"},{file_id:"profile-photo"}]]});
    const membership = vi.fn(async (_chat:number,id:number) => id === ctx.me.id
      ? {status:"administrator",user:ctx.me}
      : {status:"member",user:subject});
    Object.assign(ctx.api,{getUserProfilePhotos:photos,getChatMember:membership});
    const run = async () => { await h.pipeline(ctx,query,"member"); expect(h.aiProvider.generate).not.toHaveBeenCalled(); };
    return {h,ctx,subject,photos,membership,run};
  }
  it.each(["cho anh khuôn mặt em Tuấn đi Sóc", "xem avatar @fixture_tuan, Bạn Sóc ơi!",
    "cho ảnh anh Tuấn đi Cục Súc", "khuôn mặt của Tuấn nhé, Sóc", "cho ảnh Tuấn đi Bé Nhím ơi"])(
    "separates the configured vocative from the target in %s", async query => {
      const {ctx,h,run,photos}=await setup(query);
      await h.store.addGroupAlias(group,"Sóc");
      await h.store.addGroupAlias(group,"Bạn Sóc");
      await h.store.addMemberAlias(ctx.from!.id,"Bé Nhím");
      await run();
      expect(photos.mock.calls[0]?.slice(0,2)).toEqual([person.userId,{limit:1}]);
      expect(ctx.api.sendPhoto).toHaveBeenCalledTimes(1);
    });
  it.each(["Bạn Sóc ơi có ảnh anh Tuấn không em ?", "có hình anh Tuấn không, Bạn Sóc ơi?",
    "Bạn Sóc có avatar @fixture_tuan không?", "Bạn Sóc ơi, em có ảnh của Minh Tuấn không ạ?",
    "Bạn Sóc ơi có ảnh anh Tuấn không"])("answers availability without publishing for %s", async query=>{
      const {ctx,h,run,photos}=await setup(query);
      await h.store.addGroupAlias(group,"Bạn Sóc");
      await run();
      expect(photos.mock.calls[0]?.slice(0,2)).toEqual([person.userId,{limit:1}]);
      expect(h.sentReplies).toHaveLength(1);
      expect(h.sentReplies[0]).toMatch(/xem được ảnh đại diện/);
      expect(ctx.api.sendPhoto).not.toHaveBeenCalled();
      expect(ctx.api.sendMessage).not.toHaveBeenCalled();
    });
  it("never asks for consent or assumes absence on a visibility question",async()=>{
    const query="Cục Súc ơi có ảnh anh Tuấn không em?";
    const {h,ctx,photos}=await setup(query);
    const {AvatarConsent}=await import("../src/telegram/avatar-consent.js");
    const consent=new AvatarConsent(h,vi.fn());
    const request=vi.spyOn(consent,"request");
    const {groupMemberPhoto}=await import("../src/telegram/group-member-photo.js");
    photos.mockResolvedValue({photos:[]});
    const answer=await groupMemberPhoto(ctx,query,{...h,avatarConsent:consent});
    expect(answer).toMatchObject({notice:expect.stringMatching(/chưa xem được/i)});
    expect(request).not.toHaveBeenCalled();
    expect(ctx.api.sendPhoto).not.toHaveBeenCalled();
  });
  it.each(["Cục Súc", "Sóc", "Sóc ơi!", "@cuc_suc_local_bot"])("acknowledges %s without acting on the quoted text",async text=>{
    const {extractWakePrompt}=await import("../src/telegram/commands.js");
    const {ctx,h,photos}=await setup(text);
    await h.store.addGroupAlias(group,"Sóc");
    Object.assign(ctx.msg!,{reply_to_message:{chat:ctx.chat,from:{id:person.userId},message_id:17,text:"gọi thử lại đi"}});
    const prompt=extractWakePrompt(text,[h.config.botWakeName,"Sóc"],ctx.me.username,false);
    await h.pipeline(ctx,prompt!,"member");
    expect(h.aiProvider.generate).not.toHaveBeenCalled();
    expect(photos).not.toHaveBeenCalled();
    expect(h.sentReplies).toEqual([expect.stringMatching(/em đây/i)]);
  });
  it("keeps a member's last name when it coincides with a bot alias",async()=>{
    const {h,ctx,run}=await setup("Cục Súc ơi cho ảnh Minh Tuấn");
    await h.store.addMemberAlias(ctx.from!.id,"Tuấn");
    await h.memberRoster.recordMember(group,{userId:7002,displayName:"Minh An"});
    await run();
    expect(ctx.api.sendPhoto).toHaveBeenCalledTimes(1);
  });
  it.each(["ambiguous","opted out","renamed","left","late optout","forwarded","timeout"])(
    "does not reveal visibility or post a photo when %s", async scenario=>{
      const text="Sóc ơi có ảnh anh Tuấn không em?";
      const {ctx,h,subject,membership,photos}=await setup(text);
      await h.store.addGroupAlias(group,"Sóc");
      if(scenario==="ambiguous")await h.memberRoster.recordMember(group,{userId:7002,displayName:"An Tuấn"});
      if(scenario==="opted out")await h.memoryDb.setMemberOptOut(group,7001,person.displayName,true);
      if(scenario==="renamed")subject.first_name="Other member";
      if(scenario==="left")membership.mockImplementation(async()=>({status:"left",user:subject}));
      if(scenario==="forwarded")Object.assign(ctx.msg!,{forward_origin:{type:"user"}});
      if(scenario==="timeout")photos.mockRejectedValue(Error("offline"));
      if(scenario==="late optout")photos.mockImplementation(async()=>{
        await h.memoryDb.setMemberOptOut(group,7001,person.displayName,true);
        return {photos:[[{file_id:"unavailable"}]]};
      });
      const {groupMemberPhoto}=await import("../src/telegram/group-member-photo.js");
      const result=await groupMemberPhoto(ctx,text,h);
      if(scenario==="forwarded")expect(result).toBeNull();
      else expect(result).toMatchObject({notice:expect.not.stringMatching(/xem được ảnh đại diện|Minh Tuấn/)});
      if(!["timeout","late optout"].includes(scenario))expect(photos).not.toHaveBeenCalled();
      expect(ctx.api.sendPhoto).not.toHaveBeenCalled();
    });
  it.each(["cho tôi ảnh avatar của anh tuấn","cho tôi ảnh mặt anh Tuấn","cho tôi ảnh anh Tuấn","avatar @fixture_tuan","cho tôi ảnh đại diện của Minh Tuấn",
    "cho ảnh Tuấn","cho mình xem hình Minh Tuấn","gửi ảnh Tuấn trong nhóm này nhé","cho ảnh thành viên @fixture_tuan",
    "cho anh xem ảnh Tuấn","cho tôi xem hình của anh Tuấn trong nhóm này","cho ảnh Tuấn nha", "có thể cho tôi xem ảnh Tuấn không ạ?"])("replies once in the same topic for %s",async query=>{
    const {ctx,run,photos}=await setup(query);
    await run();await run();
    expect(photos.mock.calls[0]?.slice(0,2)).toEqual([7001,{limit:1}]);
    expect(ctx.api.sendPhoto).toHaveBeenCalledTimes(1);
    expect(ctx.api.sendPhoto).toHaveBeenCalledWith(group,"profile-photo",expect.objectContaining({
      message_thread_id:7,reply_parameters:{message_id:ctx.msg!.message_id},caption:expect.stringContaining("@fixture_tuan")
    }));
  });
  it.each(["cho tôi xem avatar", "cho ảnh thành viên này", "cho tôi ảnh của bạn này", "cho tôi ảnh thành viên"])("uses the replied-to member for %s",async query=>{
    const {ctx,subject,run}=await setup(query);
    Object.assign(ctx.msg!,{reply_to_message:{chat:ctx.chat,from:subject,message_id:50}});
    await run();expect(ctx.api.sendPhoto).toHaveBeenCalledTimes(1);
  });
  it.each(["allow","decline","expired","late optout","optout","muted","protected","leave","bad image","unknown"])("requires same-group subject approval (%s)",async scenario=>{
    const {ctx,subject,h,photos,membership}=await setup("avatar @fixture_tuan");
    const {AvatarConsent}=await import("../src/telegram/avatar-consent.js");
    const {groupMemberPhoto}=await import("../src/telegram/group-member-photo.js");
    const read=vi.fn(async()=>{
      if (scenario==="late optout") await h.memoryDb.setMemberOptOut(group,subject.id,person.displayName,true);
      return scenario==="bad image"?Buffer.from("bad"):Buffer.from([255,216,255,224,0]);
    });
    Object.assign(ctx.msg!,{reply_to_message:{chat:ctx.chat,from:subject,message_id:50}});
    const consent=new AvatarConsent(h,read);
    const getChat=vi.fn().mockResolvedValue({id:group});
    Object.assign(ctx.api,{getChat});
    membership.mockImplementation(async (_g,id)=>id===ctx.me.id?{status:"administrator",user:ctx.me}:
      {status:"member",user:id===subject.id?subject:ctx.from});
    photos.mockResolvedValue({photos:[]});
    const ask=()=>groupMemberPhoto(ctx,"avatar @fixture_tuan",{...h,avatarConsent:consent});
    expect(await ask()).toEqual({promptId:46});
    const buttons=vi.mocked(ctx.api.sendMessage).mock.calls[0]![2]!.reply_markup!.inline_keyboard[0];
    const callback=(id:number,groupId:number,button=0,topic=7)=>({
      ...ctx,callbackQuery:{from:{id,is_bot:false},message:{chat:{id:groupId},from:ctx.me,message_id:46,message_thread_id:topic},
        data:buttons[button].callback_data},answerCallbackQuery:vi.fn().mockResolvedValue(true),editMessageText:vi.fn().mockResolvedValue(true)
    } as unknown as Context);
    await consent.decide(callback(ctx.from!.id,group));
    await consent.decide(callback(subject.id,group-1));
    await consent.decide(callback(subject.id,group,0,22));
    const wrongPrompt=callback(subject.id,group);
    Object.assign(wrongPrompt.callbackQuery!.message!,{message_id:444});
    await consent.decide(wrongPrompt);
    expect(read).not.toHaveBeenCalled();expect(ctx.api.sendPhoto).not.toHaveBeenCalled();
    if(scenario==="optout")await h.memoryDb.setMemberOptOut(group,subject.id,person.displayName,true);
    if(scenario==="protected")getChat.mockResolvedValue({id:group,has_protected_content:true});
    if(scenario==="muted")vi.spyOn(h.store,"getGroupMuteState").mockResolvedValue({until:Date.now()+50000});
    if(scenario==="leave")membership.mockResolvedValue({status:"left",user:subject});
    if(scenario==="expired")vi.spyOn(Date,"now").mockReturnValue(Date.now()+601000);
    if(scenario==="unknown")vi.mocked(ctx.api.sendPhoto).mockRejectedValue(Error("uncertain"));
    const accept=callback(subject.id,group,scenario==="decline"?1:0);
    await Promise.all([consent.decide(accept),consent.decide(accept)]);
    expect(read).toHaveBeenCalledTimes(["allow","bad image","late optout","unknown"].includes(scenario)?1:0);
    expect(ctx.api.sendPhoto).toHaveBeenCalledTimes(["allow","unknown"].includes(scenario)?1:0);
    if(scenario==="allow"){
      expect(read).toHaveBeenCalledWith(group,subject.id,expect.any(AbortSignal),50);
      expect(vi.mocked(ctx.api.sendPhoto).mock.calls[0]).toMatchObject([group,expect.anything(),{
        message_thread_id:7,reply_parameters:{message_id:ctx.msg!.message_id}
      }]);
    }
    await ask();expect(ctx.api.sendMessage).toHaveBeenCalledTimes(1);
  });
  it("does not assume a bare request in a reply asks for the sender's avatar",async()=>{
    const {ctx,h,subject,photos}=await setup("cho ảnh");
    Object.assign(ctx.msg!,{reply_to_message:{chat:ctx.chat,from:subject,message_id:50}});
    const {groupMemberPhoto}=await import("../src/telegram/group-member-photo.js");
    expect(await groupMemberPhoto(ctx,"cho ảnh",h)).toBeNull();
    expect(photos).not.toHaveBeenCalled();
    expect(ctx.api.sendPhoto).not.toHaveBeenCalled();
  });
  it.each(["cho mình xem hình","cho ảnh","cho ảnh nhóm","cho tôi ảnh của nhóm khác",
      "cho avatar nhóm Sao Mai","cho ảnh Tuấn để chỉnh","cho ảnh Tuấn đã chụp","cho ảnh Tuấn ở nhóm X",
      "cho ảnh Tuấn để ghép","xem ảnh vừa gửi","gửi ảnh này","cho ảnh đẹp",
      "cho ảnh Tuấn rồi đổi nền","cho ảnh của","cho ảnh tôi chụp","cho ảnh Tuấn hôm nay",
      "xem hình cũ của Tuấn","cho ảnh mới nhất","cho ảnh báo cáo","cho hình tài liệu"])("keeps ordinary media and editing requests out of profile lookup for %s",async text=>{
    const {memberPhotoRequest}=await import("../src/shared/member-photo.js");
    expect(memberPhotoRequest(text)).toBeNull();
  });
  it.each<[string,string]>([
    ["Avatar của Đỗ Tuấn","do tuan"], ["cho ảnh Đỗ","do"], ["cho ảnh Đô","do"],
    ["cho ảnh Đặng Đình Sáng","dang dinh sang"], ["cho ảnh của @nhom_demo","@nhom_demo"],
    ["cho mình xin ảnh Minh Anh nhé","minh anh"], ["cho ảnh anh Tuấn với ạ","tuan"]
  ])("recognizes names and handles in %s",async (text,target)=>{
    const {memberPhotoRequest}=await import("../src/shared/member-photo.js");
    expect(memberPhotoRequest(text)).toEqual({target,face:false});
  });
  it("supports wake aliases and skips edits and archive requests",async()=>{
    const {memberPhotoRequest}=await import("../src/shared/member-photo.js");
    expect(memberPhotoRequest("Bự ơi, cho tôi ảnh mặt anh Sáng nhé",["Bự"])).toEqual({target:"sang",face:true});
    expect(memberPhotoRequest("cho ảnh @fixture_tuan")).toEqual({target:"@fixture_tuan",face:false});
    expect(memberPhotoRequest("cho tôi ảnh đại diện của anh Tuấn đi ạ")).toEqual({target:"tuan",face:false});
    for(const text of ["đừng gửi avatar anh Tuấn","tạo avatar cho anh Tuấn","anh Tuấn có avatar chưa?","cho tôi ảnh anh Tuấn đã gửi hôm qua",
      "cho anh Tuấn","cho anh @fixture_tuan","cho anh này xem","tìm ảnh portrait","ảnh của tôi",
      "cho ảnh Tuấn đã đăng","xem ảnh Tuấn gửi hôm qua","cho ảnh Tuấn trong nhóm khác","cho tôi ảnh Tuấn để sửa",
      "anh Tuấn nhắn: cho ảnh Tuấn","cho ảnh Tuấn\nđể sửa","gửi ảnh cho Tuấn",
      "cho ảnh đó","cho ảnh đó đi","cho hình đó","có thể không gửi ảnh Tuấn không?", "đừng cho tôi xem avatar Tuấn",
      "gửi ảnh Tuấn qua nhóm khác","cho ảnh mà Tuấn đã gửi","cho tôi ảnh của Tuấn trong nhóm này để chỉnh"]){
      expect(memberPhotoRequest(text)).toBeNull();
    }
  });
  it.each(["ambiguous","optout","left","renamed","no rights","no photo","timeout","late optout","unknown receipt"])("withholds or avoids retry on %s",async scenario=>{
    const {ctx,h,run,subject,photos,membership}=await setup("cho tôi ảnh avatar của anh tuấn");
    if(scenario==="ambiguous")await h.memberRoster.recordMember(group,{userId:7002,displayName:"Văn Tuấn"});
    if(scenario==="optout")await h.memoryDb.setMemberOptOut(group,7001,person.displayName,true);
    if(scenario==="left")membership.mockImplementation(async (_c,id)=>id===ctx.me.id?{status:"administrator",user:ctx.me}:{status:"left",user:subject});
    if(scenario==="renamed")subject.first_name="Other member";
    if(scenario==="no rights")membership.mockResolvedValue({status:"left",user:ctx.me});
    if(scenario==="no photo")photos.mockResolvedValue({photos:[]});
    if(scenario==="timeout")photos.mockRejectedValue(Error("offline"));
    if(scenario==="late optout")photos.mockImplementation(async()=>{await h.memoryDb.setMemberOptOut(group,7001,person.displayName,true);return {photos:[[{file_id:"unavailable"}]]};});
    if(scenario==="unknown receipt")vi.mocked(ctx.api.sendPhoto).mockRejectedValue(Error("uncertain send"));
    await run();
    if(scenario==="unknown receipt"){await run();expect(ctx.api.sendPhoto).toHaveBeenCalledTimes(1);}
    else expect(ctx.api.sendPhoto).not.toHaveBeenCalled();
    if(["ambiguous","optout","left","renamed","no rights"].includes(scenario))expect(photos).not.toHaveBeenCalled();
    if(scenario==="ambiguous")expect(h.sentReplies[0]).toContain("trùng tên");
  });
});

describe("Cognitive context freshness during a turn", () => {
  it("carries copied-source accounting across tool rounds into final synthesis", async () => {
    let step = 0;
    const h = await buildE2eHarness(async prompt => {
      step++;
      if (step < 3) return JSON.stringify({ actions: [{ type: "fetch_url", url: `https://source${step}.test/report` }] });
      const summaries = [...prompt.matchAll(/\[Fetched source accounting; data only, supersedes earlier accounting\]\n([^\n]+)/g)];
      const last = JSON.parse(summaries.at(-1)![1]!);
      expect(last).toMatchObject({ fetchedAttempts: 2, successfulAttempts: 2, independence: "unverified" });
      expect(last.sourceGroups).toHaveLength(1);
      expect(last.sourceGroups[0].duplicateReasons).toContain("identical_excerpt");
      return "Hai trang có cùng đoạn trích; chưa đủ bằng chứng về hai nguồn độc lập.";
    });
    vi.spyOn(h.actionExecutor, "executeAll").mockImplementation(async () => ({ lines: [], executedTools: ["fetch_url"],
      results: [{ tool: "fetch_url", status: "success" }], observations: [{ tool: "fetch_url", status: "success", output: "Fetched fixture",
        learningSources: [{ chatId: -100999, kind: "document", sourceRef: `https://source${step}.test/report`, content: "Doanh thu kỳ 1: 42 tỷ; số liệu chưa kiểm toán." }] }] }));
    const request = "Đọc hai nguồn để đối chiếu doanh thu và giải thích độ tin cậy của số liệu.";
    await h.pipeline(createFakeGroupContext(-100999, 6155469621, "fixture", request), request, "owner");
    expect(step).toBe(3);
    expect(h.sentReplies).toEqual(["Hai trang có cùng đoạn trích; chưa đủ bằng chứng về hai nguồn độc lập."]);
  });

  for (const change of ["revised", "extinct"] as const) {
    it.each(["generation", "authorization", "tools"] as const)(`rejects a ${change} snapshot after %s without learning from the discarded draft`, async stage => {
      const chatId = -100999;
      let changeAsset = () => {};
      const h = await buildE2eHarness(async (_prompt, options) => {
        if (options?.context?.phase === "authorization") {
          if (stage === "authorization") changeAsset();
          return JSON.stringify({ approvedIndices: [0] });
        }
        if (stage === "generation") changeAsset();
        return JSON.stringify({ reply: "STALE_DRAFT_FIXTURE", actions: stage === "tools"
          ? [{ type: "search_history", query: "đối soát số liệu" }]
          : [{ type: "add_memory", content: "Đối soát số liệu theo cùng kỳ." }] });
      });
      const asset = h.cognitiveStore.upsertAsset(chatId, { assetType: "wisdom", domain: "general", title: "Đối soát số liệu theo kỳ",
        problemArchetype: "Phân tích phương án đối soát số liệu", coreMechanism: "Đối chiếu cùng đơn vị và kỳ quan sát trước khi tính chênh lệch.", lifecycle: "active" }).asset!;
      changeAsset = () => {
        if (change === "revised") h.cognitiveStore.enrichAsset(chatId, asset.id, { addRules: ["Chỉ dùng số liệu đã đối soát."], source: "Fixture", note: "Correction" });
        else h.cognitiveStore.setLifecycle(chatId, asset.id, "extinct");
      };
      vi.spyOn(h.cognitiveRag, "assembleCognitiveProgram").mockResolvedValue({ programBlock: asset.coreMechanism,
        appliedAssetIds: [asset.id], requiredTools: [], blueprintHits: [], algorithmHits: [], wisdomHits: [{ asset, score: 1, neighbors: [] }] });
      const execute = vi.spyOn(h.actionExecutor, "executeAll").mockImplementation(async () => {
        changeAsset();
        return { lines: ["STALE_RECEIPT_FIXTURE"], observations: [], executedTools: ["search_history"], results: [{ tool: "search_history", status: "success" }] };
      });
      const compile = vi.spyOn(h.cognitiveCompiler, "compileTurn");
      const applied = vi.spyOn(h.cognitiveRag, "recordAppliedReply");
      const metrics = vi.spyOn(h.metricsStore, "recordTurn");
      const request = "Hãy phân tích phương án đối soát số liệu và lưu ghi nhớ: Đối soát số liệu theo cùng kỳ.";
      await h.pipeline(createFakeGroupContext(chatId, 6155469621, "fixture", request), request, "owner");
      expect(h.sentReplies).toEqual([expect.stringContaining("vừa được sửa hoặc thu hồi")]);
      expect(h.sentReplies[0]).not.toContain("STALE_");
      expect(execute).toHaveBeenCalledTimes(stage === "tools" ? 1 : 0);
      expect(compile).not.toHaveBeenCalled();
      expect(applied).not.toHaveBeenCalled();
      expect(metrics).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: false, error: "validation: cognitive context changed during turn" }));
    });
  }

  it.each(["final", "no-actions", "unchanged"] as const)("checks freshness for %s generation and preserves valid output", async mode => {
    const chatId = -100999;
    let retire = () => {};
    const h = await buildE2eHarness(async () => { if (mode !== "unchanged") retire(); return "VALID_DRAFT_FIXTURE"; });
    const asset = h.cognitiveStore.upsertAsset(chatId, { assetType: "wisdom", domain: "general", title: "Kiểm tra kỳ đối soát",
      problemArchetype: "Phân tích phương án đối soát", coreMechanism: "Đối chiếu cùng đơn vị và kỳ quan sát trước khi tính chênh lệch.", lifecycle: "active" }).asset!;
    retire = () => { h.cognitiveStore.setLifecycle(chatId, asset.id, "extinct"); };
    vi.spyOn(h.cognitiveRag, "assembleCognitiveProgram").mockResolvedValue({ programBlock: asset.coreMechanism,
      appliedAssetIds: [asset.id], requiredTools: [], blueprintHits: [], algorithmHits: [], wisdomHits: [{ asset, score: 1, neighbors: [] }] });
    if (mode === "final") h.config.aiMaxToolRounds = 0;
    if (mode === "no-actions") h.config.aiAllowAdminActions = false;
    const request = "Phân tích các phương án đối soát số liệu, nêu ưu nhược điểm và điều kiện áp dụng.";
    const metrics = vi.spyOn(h.metricsStore, "recordTurn");
    await h.pipeline(createFakeGroupContext(chatId, 6155469621, "fixture", request), request, "owner");
    expect(h.sentReplies).toEqual([mode === "unchanged" ? "VALID_DRAFT_FIXTURE" : expect.stringContaining("vừa được sửa hoặc thu hồi")]);
    expect(metrics).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: mode === "unchanged" }));
  });
});

describe("E2E AI Query Pipeline, Latency Optimizations & Self-Improvement (v16)", () => {
  it("measures queue, prefetch, retrieval, assessment and delivery from the accepted turn", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const rewriter = { rewriteForSearch: vi.fn(async (query: string) => {
      now += 40; return { originalQuery: query, effectiveQuery: query, rewritten: false };
    }) } as unknown as ContextualQueryRewriter;
    const h = await buildE2eHarness(async () => { now += 100; return "Verified fixture answer"; }, undefined,
      () => { now += 70; return JSON.stringify({ intent: "task", feedback: "none", assetIds: [], preconditionIds: [] }); },
      async () => { now += 30; return 123; }, rewriter);
    const getRules = h.store.getGroupRules.bind(h.store);
    vi.spyOn(h.store, "getGroupRules").mockImplementation(async id => { now += 50; return getRules(id); });
    h.queueControl.enqueue = async task => { now += 500; await task(); };
    const record = vi.spyOn(h.metricsStore, "recordTurnTiming");
    await h.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "phân tích kiến trúc và đánh đổi"), "phân tích kiến trúc và đánh đổi", "owner");
    expect(record).toHaveBeenCalledOnce();
    expect(record.mock.calls[0]![0]).toMatchObject({ ok: true, totalMs: 790,
      phaseMs: { queue: 500, prefetch: 50, retrieval: 40, assessment: 70, generation: 100, delivery: 30 } });
    const result = record.mock.calls[0]![0];
    expect(Object.values(result.phaseMs).reduce((sum, value) => sum + value, 0)).toBe(result.totalMs);
  });

  it.each(["prefetch", "generation", "tools", "delivery"])("keeps failed %s time in the end-to-end sample", async failingPhase => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const h = await buildE2eHarness(async () => {
      now += 90; if (failingPhase === "generation") throw new Error("fixture generation failure");
      if (failingPhase === "tools") return JSON.stringify({ actions: [{ type: "search_history", query: "fixture" }] });
      return "Fixture answer";
    }, undefined, undefined, async () => {
      now += 40; if (failingPhase === "delivery") throw new Error("fixture delivery failure");
      return 123;
    });
    if (failingPhase === "prefetch") vi.spyOn(h.store, "getGroupRules").mockImplementation(async () => {
      now += 60; throw new Error("fixture prefetch failure");
    });
    if (failingPhase === "tools") vi.spyOn(h.actionExecutor, "executeAll").mockImplementation(async () => {
      now += 110; throw new Error("fixture tool failure");
    });
    const record = vi.spyOn(h.metricsStore, "recordTurnTiming");
    const terminal = vi.spyOn(h.metricsStore, "recordTurn");
    await h.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "phân tích"), "phân tích", "owner");
    expect(record).toHaveBeenCalledOnce(); expect(terminal).toHaveBeenCalledOnce();
    const sample = record.mock.calls[0]![0];
    expect(sample.ok).toBe(false);
    expect(sample.phaseMs[failingPhase as "prefetch" | "generation" | "tools" | "delivery"])
      .toBe(({ prefetch: 60, generation: 90, tools: 110, delivery: 40 } as Record<string, number>)[failingPhase]);
    expect(h.metricsStore.getTurnTimingStats(-100999).failures).toBe(1);
  });

  it("honors current interaction guidance and omits a rejected inferred profile at generation", async () => {
    const request = "Phân tích phương án API, nói ngắn gọn. Đừng áp dụng hồ sơ suy đoán cũ về tôi.";
    const h = await buildE2eHarness(async (prompt) => {
      expect(prompt).not.toContain("STALE_PROFILE_FIXTURE");
      expect(prompt).toContain(request);
      return "Chọn phương án A nếu đáp ứng giới hạn chi phí; cần đo độ trễ trước khi triển khai.";
    }, undefined, () => JSON.stringify({ intent: "task", feedback: "none", assetIds: [], preconditionIds: [],
      interaction: { mode: "critique", length: "brief", profileUse: "ignore", evidenceRefs: ["current"] } }));
    const profileHint = vi.spyOn(h.memoryDb, "formatMemberInsightForPrompt").mockReturnValue("STALE_PROFILE_FIXTURE: luôn giải thích dài");
    const persist = vi.spyOn(h.memoryDb, "saveMemberInsight");
    const ctx = createFakeGroupContext(-1005900104310, 6155469621, "huynhnv135", request);
    await h.pipeline(ctx, request, "owner");
    expect(profileHint).toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(h.sentReplies).toHaveLength(1);
  });

  it("rewrites retrieval from scoped effective dialogue and preserves the original request for generation", async () => {
    const original = "Phân tích phương án thứ hai cho API, giữ ngân sách 20 triệu.";
    const rewriter = new ContextualQueryRewriter({ generate: async () => ({ text: "replica API 20 triệu" }) });
    const rewrite = vi.spyOn(rewriter, "rewriteForSearch");
    const h = await buildE2eHarness(async (_prompt, options) => {
      expect(options?.context?.taskContext?.currentRequest).toBe(original);
      expect(options?.context?.taskContext?.dialogue.map(t => t.text)).toContain("1: cache; 2: replica. Trần chi phí 20 triệu.");
      expect(options?.context?.taskContext?.dialogue.map(t => t.text)).not.toContain("Ảnh nhóm, phương án hai là crop.");
      expect(options?.context?.taskContext?.selectedEvidence).toEqual({ goalRefs: ["current"], constraintRefs: ["turn:0"], pendingQuestionRefs: [] });
      return "Phương án replica cần kiểm chứng độ trễ và chi phí trước khi triển khai.";
    }, undefined, () => JSON.stringify({ intent: "task", feedback: "none", assetIds: [], preconditionIds: [],
      taskContext: { goalRefs: ["current"], constraintRefs: ["turn:0"], pendingQuestionRefs: [] } }), undefined, rewriter);
    const chatId = -1005900104310;
    await h.threadTracker.ingestMessage({ chatId, topicId: 7, userId: 6155469621, speaker: "@huynhnv135",
      messageId: 77, text: "1: cache; 2: replica. Trần chi phí 20 triệu." });
    h.chatHistory.set(chatId, [{ speaker: "Other", text: "Ảnh nhóm, phương án hai là crop.", timestamp: new Date().toISOString() }]);
    const ctx = createFakeGroupContext(chatId, 6155469621, "huynhnv135", original);
    Object.assign(ctx.msg!, { message_thread_id: 7, reply_to_message: { message_id: 77 } });
    await h.pipeline(ctx, original, "owner");
    expect(rewrite).toHaveBeenCalledWith(original, expect.arrayContaining([expect.objectContaining({ messageId: 77, topicId: 7 })]));
    expect(h.sentReplies).toHaveLength(1);
  });

  it("passes unresolved reference status to the existing generation round for clarification", async () => {
    const rewriter = new ContextualQueryRewriter({ generate: async () => ({ text: "UNKNOWN" }) });
    const h = await buildE2eHarness(async (prompt) => {
      expect(prompt).toContain("Tham chiếu truy xuất chưa giải được");
      return "Anh đang chọn phương án thứ hai của cache hay replica?";
    }, undefined, undefined, undefined, rewriter);
    const chatId = -1005900104310;
    await h.threadTracker.ingestMessage({ chatId, userId: 6155469621, speaker: "@huynhnv135", messageId: 99,
      text: "Có hai danh sách phương án cho cache và replica." });
    const ctx = createFakeGroupContext(chatId, 6155469621, "huynhnv135", "Phân tích phương án thứ hai");
    Object.assign(ctx.msg!, { reply_to_message: { message_id: 99 } });
    await h.pipeline(ctx, "Phân tích phương án thứ hai", "owner");
    expect(h.sentReplies).toEqual(["Anh đang chọn phương án thứ hai của cache hay replica?"]);
  });

  it("keeps a semantic stop out of the active task dialogue without a new planner call", async () => {
    const h = await buildE2eHarness(async (_prompt, options) => {
      expect(options?.context?.taskContext).toMatchObject({ state: "stopped", dialogue: [], verifiedResults: [] });
      return "Đã dừng việc cũ.";
    }, undefined, () => JSON.stringify({ intent: "stop", feedback: "none", assetIds: [], preconditionIds: [] }));
    const ctx = createFakeGroupContext(-1005900104310, 6155469621, "huynhnv135", "Hủy kế hoạch cũ");
    await h.pipeline(ctx, "Hủy kế hoạch cũ", "owner");
    expect(h.sentReplies).toEqual(["Đã dừng việc cũ."]);
    expect(h.aiProvider.generate.mock.calls.filter(([, opts]) => opts?.context?.phase === "initial")).toHaveLength(1);
  });

  it.each(["success", "failed", "unknown"] as const)("passes %s source outcomes to the compiler without learning the generated answer", async status => {
    let round = 0;
    const sourceContent = "Migration PostgreSQL dùng CREATE INDEX CONCURRENTLY để không chặn ghi; không dùng lệnh này bên trong transaction. Luôn kiểm tra dung lượng trống trước khi tạo index.";
    const harness = await buildE2eHarness(async () => ++round === 1
      ? JSON.stringify({ actions: [{ type: "fetch_url", url: "https://example.test/reference" }] })
      : "UNSUPPORTED_MODEL_CLAIM ".repeat(10));
    vi.spyOn(harness.actionExecutor, "executeAll").mockResolvedValue({
      executedTools: ["fetch_url"], results: [{ tool: "fetch_url", status }], lines: [],
      observations: [{ tool: "fetch_url", status, output: sourceContent,
        learningSources: [{ sourceRef: "https://example.test/reference", chatId: -100999, kind: "document", content: sourceContent }] }],
    });
    const compile = vi.spyOn(harness.cognitiveCompiler, "compileTurn");
    const recordEpisode = vi.spyOn(harness.memoryDb, "recordInteraction");
    const question = "Phân tích quy trình migration PostgreSQL dựa vào tài liệu";
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", question), question, "owner");
    expect(compile).toHaveBeenCalledOnce();
    expect(compile.mock.calls[0]![0]).toMatchObject({
      outcome: { generation: "completed", delivery: "delivered", validation: "passed" },
      sources: [{ status, tool: { name: "fetch_url", resultIndex: 0 } }],
    });
    const assets = harness.cognitiveStore.listAssets(-100999);
    expect(assets).toHaveLength(status === "success" ? 1 : 0);
    if (status === "success") expect(assets[0]).toMatchObject({ lifecycle: "candidate", coreMechanism: sourceContent });
    await Promise.all(recordEpisode.mock.results.map(result => result.value));
    const episodes = harness.memoryDb.getGroupDatabase(-100999).prepare("SELECT answer FROM interactions WHERE kind = 'qa'").all();
    expect(episodes).toHaveLength(1); // A failure episode remains available for diagnosis, separately from factual learning.
  });

  it("learns from a retrieved document without requiring a tool call", async () => {
    const harness = await buildE2eHarness(async () => "Đây là phân tích migration PostgreSQL. ".repeat(8));
    const sourceContent = "Migration PostgreSQL: dùng CREATE INDEX CONCURRENTLY cho bảng lớn. Không chạy CONCURRENTLY bên trong transaction BEGIN COMMIT; kiểm tra dung lượng trống trước khi tạo index.";
    await harness.memoryDb.ingestDocumentChunks(-100999, {
      sourceType: "url", sourceRef: "https://example.test/postgres", title: "Migration PostgreSQL", content: sourceContent, uploadedBy: "Fixture",
    });
    const compile = vi.spyOn(harness.cognitiveCompiler, "compileTurn");
    const question = "Phân tích migration PostgreSQL CREATE INDEX CONCURRENTLY";
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", question), question, "owner");
    expect(compile).toHaveBeenCalledOnce();
    expect(compile.mock.calls[0]![0].executedTools).toEqual([]);
    expect(compile.mock.calls[0]![0].sources).toContainEqual(expect.objectContaining({ kind: "document", sourceRef: expect.stringMatching(/^doc_chunk:/) }));
    expect(harness.cognitiveStore.listAssets(-100999)).toContainEqual(expect.objectContaining({ lifecycle: "candidate", coreMechanism: sourceContent }));
  });

  it("blocks a repeatedly rejected draft even in the final tools-disabled round", async () => {
    const phases: string[] = [];
    const harness = await buildE2eHarness(async (_prompt, opts) => {
      phases.push(opts!.context!.phase);
      return "REJECTED_CLAIM";
    });
    harness.config.aiMaxToolRounds = 2;
    const verifier = vi.spyOn(harness.causalEngine, "verifyBeforeSend").mockImplementation(input =>
      input.draftReply.includes("REJECTED_CLAIM")
        ? { ok: false, violations: [{ code: "IID_OVERCONFIDENCE", message: "invalid" }], correctionPrompt: "Correct this claim" }
        : { ok: true, violations: [] });
    const metrics = vi.spyOn(harness.metricsStore, "recordTurn");
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "phân tích"), "phân tích", "owner");
    expect(phases).toEqual(["initial", "observation", "final"]);
    expect(harness.sentReplies).toEqual(["Chưa thể xác nhận câu trả lời từ dữ liệu hiện có. Yêu cầu này chưa hoàn tất."]);
    expect(verifier.mock.calls.every(([input]) => input.enforceLearnedHeuristics === false)).toBe(true);
    expect(metrics).toHaveBeenCalledOnce();
    expect(metrics.mock.calls[0]![0]).toMatchObject({ ok: false, error: "validation: terminal draft rejected" });
  });

  it("validates accumulated execution receipts before the final send", async () => {
    const harness = await buildE2eHarness(async () => JSON.stringify({ actions: [{ type: "search_history", query: "fixture" }] }));
    vi.spyOn(harness.actionExecutor, "executeAll").mockResolvedValue({
      executedTools: ["search_history"], results: [{ tool: "search_history", status: "success" }],
      lines: ["REJECTED_RECEIPT"], observations: [],
    });
    vi.spyOn(harness.causalEngine, "verifyBeforeSend").mockImplementation(input => ({
      ok: !input.draftReply.includes("REJECTED_RECEIPT"), violations: [],
    }));
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "tìm lịch sử"), "tìm lịch sử", "owner");
    expect(harness.sentReplies.join("\n")).not.toContain("REJECTED_RECEIPT");
    expect(harness.sentReplies).toHaveLength(1);
  });

  it.each(["throw", "partial", "timeout", "cancelled", "unknown"])("records one failed terminal sample after %s delivery and never learns an undelivered reply", async failure => {
    const sentChunks: string[] = [];
    const deliver = vi.fn(async () => {
      if (failure === "unknown") return undefined;
      if (failure === "partial") sentChunks.push("first chunk already delivered");
      throw new Error(failure);
    });
    const harness = await buildE2eHarness(async () => "VALID_ANSWER", undefined, undefined, deliver);
    const metrics = vi.spyOn(harness.metricsStore, "recordTurn");
    const trace = vi.spyOn(harness.causalEngine, "recordTurnTrace");
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "phân tích"), "phân tích", "owner");
    expect(deliver).toHaveBeenCalledOnce();
    expect(metrics).toHaveBeenCalledOnce();
    expect(metrics.mock.calls[0]![0]).toMatchObject({ ok: false, reactSteps: 1, error: expect.stringContaining("delivery:") });
    expect(metrics.mock.calls[0]![0].durationMs).toBeGreaterThan(0);
    expect(harness.chatHistory.get(-100999) ?? []).not.toContainEqual(expect.objectContaining({ text: "VALID_ANSWER" }));
    expect(trace).not.toHaveBeenCalled();
    expect(sentChunks).toHaveLength(failure === "partial" ? 1 : 0);
  });

  it("records generation failure once even when a safe error message is successfully delivered", async () => {
    const harness = await buildE2eHarness(async () => { throw new Error("provider unavailable"); });
    const metrics = vi.spyOn(harness.metricsStore, "recordTurn");
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "phân tích"), "phân tích", "owner");
    expect(metrics).toHaveBeenCalledOnce();
    expect(metrics.mock.calls[0]![0]).toMatchObject({ ok: false, error: expect.stringContaining("generation:") });
    expect(metrics.mock.calls[0]![0].durationMs).toBeGreaterThan(0);
    expect(harness.sentReplies).toEqual(["Tạm gặp lỗi khi xử lý yêu cầu. Yêu cầu này chưa hoàn tất."]);
  });

  it("records success only after a valid reply has a delivery receipt", async () => {
    let metrics: ReturnType<typeof vi.spyOn>;
    const deliver = vi.fn(async () => {
      expect(metrics).not.toHaveBeenCalled();
      return 123;
    });
    const harness = await buildE2eHarness(async () => "VALID_ANSWER", undefined, undefined, deliver);
    metrics = vi.spyOn(harness.metricsStore, "recordTurn");
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "phân tích"), "phân tích", "owner");
    expect(metrics).toHaveBeenCalledOnce();
    expect(metrics.mock.calls[0]![0]).toMatchObject({ ok: true });
    expect(harness.sentReplies).toEqual(["VALID_ANSWER"]);
  });

  it.each([false, true])("synthesizes the analysis and only records predictions with explicit intent (approved=%s)", async approved => {
    let step = 0;
    const authorization = vi.fn();
    const answer = "Phân tích: đây là dự báo thử nghiệm, chưa có dữ liệu đủ để kết luận xu hướng.";
    const harness = await buildE2eHarness(async (_text, opts) => {
      if (opts?.context?.phase === "authorization") {
        authorization();
        return JSON.stringify({ approvedIndices: approved ? [0] : [] });
      }
      step++;
      if (step === 1) return JSON.stringify({ actions: [{ type: "discover_tools", names: ["log_prediction"] }] });
      if (step === 2) return JSON.stringify({ actions: [{ type: "log_prediction", domain: "fixture_demand", targetDate: "2030-01-02", prediction: { value: 125 }, rationale: "Synthetic scenario" }] });
      if (approved) expect(opts?.context?.phase).toBe("final");
      return JSON.stringify({ reply: answer, actions: [] });
    });
    const ledger = new AnalyticsEngineDb(harness.memoryDb);
    harness.actionExecutor.setAnalyticsEngine(ledger, undefined);
    const writes = vi.spyOn(ledger, "recordPrediction");
    const prompt = approved ? "Phân tích nhu cầu và ghi dự báo 125 đơn cho ngày 2030-01-02 vào sổ." : "Phân tích nhu cầu đầy đủ nhé.";
    await harness.pipeline(createFakeGroupContext(-100999, 101, "fixture_user", prompt), prompt, "member");
    expect(authorization).toHaveBeenCalledOnce();
    expect(writes).toHaveBeenCalledTimes(approved ? 1 : 0);
    expect(ledger.listPredictions(-100999, { domain: "fixture_demand" })).toHaveLength(approved ? 1 : 0);
    expect(harness.sentReplies.at(-1)).toContain(answer);
    expect(step).toBe(3);
  });

  it("reports failed ledger storage and still synthesizes without claiming a saved prediction", async () => {
    let step = 0;
    const harness = await buildE2eHarness(async (_text, opts) => {
      if (opts?.context?.phase === "authorization") return '{"approvedIndices":[0]}';
      step++;
      if (step === 1) return JSON.stringify({ actions: [{ type: "discover_tools", names: ["log_prediction"] }] });
      if (step === 2) return JSON.stringify({ actions: [{ type: "log_prediction", domain: "fixture_demand", prediction: { value: 125 } }] });
      expect(opts?.context?.messages.at(-1)?.content).toContain("storage offline");
      return JSON.stringify({ reply: "Chưa ghi được dự báo vì kho lưu trữ đang lỗi.", actions: [] });
    });
    const ledger = new AnalyticsEngineDb(harness.memoryDb);
    harness.actionExecutor.setAnalyticsEngine(ledger, undefined);
    vi.spyOn(ledger, "recordPrediction").mockImplementation(() => { throw new Error("storage offline"); });
    const prompt = "Ghi dự báo nhu cầu 125 đơn vào sổ.";
    await harness.pipeline(createFakeGroupContext(-100999, 101, "fixture_user", prompt), prompt, "member");
    expect(ledger.listPredictions(-100999, { domain: "fixture_demand" })).toEqual([]);
    expect(harness.sentReplies.at(-1)).toContain("Chưa ghi được");
    expect(harness.sentReplies.at(-1)).not.toContain("Đã ghi sổ");
  });

  it("refreshes operation evidence after a failed image attempt without leaking the error or opening a retry", async () => {
    let capability: OperationCapability = { operation: "generate_photo", status: "unknown",
      checkedAt: null, expiresAt: null, evidence: "not_checked" };
    const generator = {
      providerName: "agy-bridge", modelName: "fixture",
      getOperationCapabilities: () => [capability],
      generateAndSave: vi.fn(async () => {
        capability = { ...capability, status: "degraded", evidence: "service_unavailable",
          checkedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString() };
        throw new Error("Synthetic image service HTTP 503");
      }),
    } as unknown as NonNullable<ConstructorParameters<typeof ActionExecutor>[4]>;
    let step = 0;
    const harness = await buildE2eHarness(async (prompt, opts) => {
      if (opts?.context?.phase === "authorization") return '{"approvedIndices":[0]}';
      step++;
      if (step === 1) {
        expect(prompt).toContain('"evidence":"not_checked"');
        return JSON.stringify({ actions: [{ type: "discover_tools", names: ["generate_photo"] }] });
      }
      if (step === 2) return JSON.stringify({ actions: [{ type: "generate_photo", prompt: "A synthetic blue square" }] });
      throw new Error("Photo failure should be terminal");
    }, generator);
    const prompt = "Tạo một ảnh hình vuông màu xanh.";
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", prompt), prompt, "owner");
    expect(generator.generateAndSave).toHaveBeenCalledOnce();
    expect(harness.sentReplies.at(-1)).toContain("Chưa tạo được ảnh");
    expect(harness.sentReplies.at(-1)).not.toMatch(/503|generate_photo|Synthetic/);
    expect(harness.actionExecutor.getOperationCapabilities()).toContainEqual(expect.objectContaining({ status: "degraded" }));
    expect(step).toBe(2);
  });

  it.each(["success", "unknown"])("handles a redraw from another member's explicit reply exactly once (%s)", async outcome => {
    const scene = "Tạo ảnh hai người đi bộ dưới mưa, nét mặt hạnh phúc";
    const request = "làm lại đi em";
    const prompt = "Happy pedestrians in the rain. ".repeat(24);
    const generateAndSave = vi.fn(async () => ({ relativePath: "generated/out.jpg", bytes: 10, durationMs: 5 }));
    const harness = await buildE2eHarness(async (_prompt, opts) => {
      if (opts?.context?.phase === "initial") {
        return JSON.stringify({ actions: [{ type: "generate_photo", prompt, caption: "Đôi bạn" }] });
      }
      return "Unexpected second draft";
    }, { getOperationCapabilities: () => [], generateAndSave } as unknown as ConstructorParameters<typeof ActionExecutor>[4]);
    await harness.sandbox.writeBinaryFile("generated/out.jpg", Buffer.from([255, 216, 255, 224]), 100);
    const ctx = createFakeGroupContext(-100999, 101, "tester", request);
    Object.assign(ctx.msg!, { message_thread_id: 22, reply_to_message: {
      message_id: 22, text: scene, chat: ctx.chat, from: { id: 102, is_bot: false, first_name: "Sample" },
    } });
    if (outcome === "unknown") vi.mocked(ctx.api.sendPhoto).mockResolvedValueOnce({} as never);
    await harness.pipeline(ctx, request, "member");
    expect(generateAndSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      prompt: prompt.trim(), request: expect.objectContaining({ current: request, reply: scene }),
    }));
    expect(ctx.api.sendPhoto).toHaveBeenCalledExactlyOnceWith(-100999, expect.anything(), {
      caption: "Đôi bạn", message_thread_id: 22, reply_parameters: { message_id: ctx.msg!.message_id },
    });
    if (outcome === "success") {
      expect(harness.sentReplies).toEqual([]);
      expect(harness.chatHistory.get(-100999)?.at(-1)).toMatchObject({ text: "Đôi bạn", messageId: 45 });
    } else {
      expect(harness.sentReplies).toEqual([expect.stringContaining("chưa xác nhận")]);
    }
  });

  it("acknowledges a scoped mention refusal without even allowing a reversed model action", async () => {
    const harness = await buildE2eHarness(async () => "Anh muốn được tag @fixture_user");
    const request = "Từ giờ hội thảo cấm tag anh nhé Bot.";
    await harness.pipeline(createFakeGroupContext(-100999, 101, "fixture_user", request), request, "member");
    expect(harness.aiProvider.generate).not.toHaveBeenCalled();
    expect(harness.sentReplies).toEqual([expect.stringMatching(/không tag.*chủ đề/i)]);
    expect(harness.sentReplies.join("")).not.toMatch(/@|muốn được tag/);
  });

  it("keeps an invalid control payload out of Telegram and subsequent dialogue", async () => {
    const harness = await buildE2eHarness(async () => JSON.stringify({
      reply: "Đã gửi", actions: [{ type: "generate_photo", prompt: "INTERNAL_PARAMS".repeat(81) }],
    }));
    const request = "Tạo ảnh một đoàn tàu";
    const ctx = createFakeGroupContext(-100999, 101, "tester", request);
    await harness.pipeline(ctx, request, "member");
    expect(ctx.api.sendPhoto).not.toHaveBeenCalled();
    expect(harness.sentReplies).toEqual([expect.stringContaining("chưa xử lý")]);
    expect(JSON.stringify(harness.chatHistory.get(-100999))).not.toMatch(/INTERNAL_PARAMS|generate_photo|Đã gửi/);
  });

  it("distinguishes partial analysis without data from verified analysis with stored observations", async () => {
    const harness = await buildE2eHarness(async () => "Unused fixture model");
    const ledger = new AnalyticsEngineDb(harness.memoryDb);
    harness.actionExecutor.setAnalyticsEngine(ledger, undefined);
    const ctx = createFakeGroupContext(-100999, 101, "fixture_user", "Analyze demand");
    const executionContext = { api: ctx.api, botId: 999999, chatId: -100999, isGroupChat: true, userId: 101, displayName: "Fixture", role: "member" as const, allowedActions: ["analyze_domain" as const] };
    const action = { type: "analyze_domain" as const, domain: "fixture_demand", entityKey: "default" };
    const empty = await harness.actionExecutor.executeAll([action], executionContext);
    expect(empty.results, JSON.stringify(empty.observations)).toEqual([{ tool: "analyze_domain", status: "partial" }]);
    ledger.upsertObservation(-100999, { domain: action.domain, entityKey: "default", obsDate: new Date().toISOString().slice(0, 10), metrics: { value: 125 } });
    const insufficient = await harness.actionExecutor.executeAll([action], executionContext);
    expect(insufficient.results).toEqual([{ tool: "analyze_domain", status: "partial" }]);
    for (const daysAgo of [1, 2]) {
      ledger.upsertObservation(-100999, { domain: action.domain, entityKey: "default", obsDate: new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10), metrics: { value: 120 - daysAgo } });
    }
    const populated = await harness.actionExecutor.executeAll([action], executionContext);
    expect(populated.results).toEqual([{ tool: "analyze_domain", status: "success" }]);
    expect(populated.observations[0]?.output).toContain("125");
  });

  it("returns requested items outside rankings with shared calendar coverage through the executor", async () => {
    const harness = await buildE2eHarness(async () => "Unused fixture model");
    const manifest = harness.domainRegistry.registerDomain(-100999, {
      domainId: "fixture_pool", title: "Fixture daily pool", description: "Synthetic daily discrete counts",
      keywords: ["fixture"], computeMode: "number_pool", collectorPlugin: "manual",
    });
    for (const [obsDate, numbers] of [["2025-01-01", ["07", "91"]], ["2025-01-02", ["07", "07"]], ["2025-01-03", ["02"]]] as const) {
      harness.domainRegistry.upsertObservation(-100999, manifest, { entityKey: "default", obsDate, metrics: { numbers }, sourceUrl: `https://example.test/${obsDate}` });
    }
    const ctx = createFakeGroupContext(-100999, 101, "fixture_user", "Count the requested items");
    const result = await harness.actionExecutor.executeAll([{ type: "analyze_domain", domain: manifest.domainId, items: ["91", "07"], windowDays: 3, cutoffDate: "2025-01-03" }], {
      api: ctx.api, botId: 999999, chatId: -100999, isGroupChat: true, userId: 101, displayName: "Fixture", role: "member", allowedActions: ["analyze_domain"],
    });
    expect(result.results).toEqual([{ tool: "analyze_domain", status: "success" }]);
    const output = result.observations[0]!.output;
    expect(JSON.parse(output.split("\n").at(-1)!)).toMatchObject({ complete: true, observedDays: 3,
      rows: [{ item: "91", occurrences: 1, gapDays: 2 }, { item: "07", occurrences: 3, gapDays: 1 }] });
  });

  it("excludes irrelevant learned image and poll rules from a negative social turn without verifier loops", async () => {
    let responseCalls = 0;
    const harness = await buildE2eHarness(async (prompt) => {
      if (prompt.includes("faultStage")) return JSON.stringify({ faultStage: "REASONING_OR_BOUNDARY_ERROR", observedAction: "Ignored dissatisfaction", counterfactualFix: "Respond to current intent", confidence: 0.8 });
      responseCalls++;
      expect(prompt).not.toContain("UNRELATED_IMAGE_LESSON");
      expect(prompt).not.toContain("UNRELATED_POLL_RULE");
      expect(prompt).not.toContain("PRE-FLIGHT VERIFIER");
      expect(prompt).toContain("intent=stop; feedback=negative");
      return JSON.stringify({ reply: "Em xin lỗi vì làm anh mất thời gian.", actions: [] });
    }, undefined, () => JSON.stringify({ intent: "stop", feedback: "negative", assetIds: [], preconditionIds: [] }));
    const saved = harness.cognitiveStore.upsertAsset(-100999, { assetType: "playbook", domain: "general", problemArchetype: "fixture image response",
      title: "UNRELATED_IMAGE_LESSON", coreMechanism: "Use annotation for diagrams", requiredTools: ["annotate_image"], createdBy: "fixture" });
    expect(saved.asset).toBeTruthy();
    vi.spyOn(harness.cognitiveStore, "searchHybrid").mockReturnValue([{ asset: saved.asset!, neighbors: [], score: 1 }] as any);
    harness.causalDb.upsertToolPrecondition(-100999, { domain: "general", keywords: ["fixture", "critique"], requiredTool: "send_poll", rationale: "UNRELATED_POLL_RULE" });
    const feedback = vi.spyOn(harness.cognitiveRag, "recordTurnFeedback");
    await harness.pipeline(createFakeGroupContext(-100999, 101, "fixture", "fixture critique, I'll do it myself"), "fixture critique, I'll do it myself", "member");
    expect(responseCalls).toBe(1);
    expect(feedback.mock.calls.map(call => call[1])).toEqual(["regressed"]);
    expect(harness.sentReplies.at(-1)).toContain("mất thời gian");
    expect(harness.causalDb.listActivePreconditions(-100999)).toHaveLength(1);
    expect(harness.cognitiveStore.getAssetById(-100999, saved.asset!.id)?.appliedCount).toBe(0);
  });

  it("continues ordinary replies when semantic assessment is malformed", async () => {
    const harness = await buildE2eHarness(async () => JSON.stringify({ reply: "Em đang nghe.", actions: [] }), undefined, () => "not JSON");
    const feedback = vi.spyOn(harness.cognitiveRag, "recordTurnFeedback");
    await harness.pipeline(createFakeGroupContext(-100999, 101, "fixture", "Hello"), "Hello", "member");
    expect(harness.sentReplies.at(-1)).toBe("Em đang nghe.");
    expect(feedback).not.toHaveBeenCalled();
  });

  it("discovers separate delivery, resolves members, authorizes exact messages and avoids a duplicate final reply", async () => {
    let step = 0;
    const harness = await buildE2eHarness(async (_text, opts) => {
      if (opts?.context?.phase === "authorization") return '{"approvedIndices":[0]}';
      step++;
      if (step === 1) return JSON.stringify({ actions: [{ type: "discover_tools", names: ["get_group_members"] }] });
      if (step === 2) return JSON.stringify({ actions: [{ type: "get_group_members" }] });
      if (step === 3) return JSON.stringify({ actions: [{ type: "send_messages", messages: [
        { text: "Chúc một ngày tốt lành!", mentionUserIds: [101] }, { text: "Rất vui được gặp bạn!", mentionUserIds: [202] },
      ] }] });
      return JSON.stringify({ reply: "Unnecessary combined acknowledgement", actions: [] });
    });
    for (const userId of [101, 202]) await harness.memberRoster.recordMember(-100999, { userId, displayName: `Fixture ${userId}` });
    const executions = vi.spyOn(harness.actionExecutor, "executeAll");
    const ctx = createFakeGroupContext(-100999, 6155469621, "tester", "Chào từng người bằng tin riêng, có tag");
    await harness.pipeline(ctx, "Chào từng người bằng tin riêng, có tag", "owner");
    const outcomes = await Promise.all(executions.mock.results.map(result => result.value));
    expect(ctx.api.sendMessage, JSON.stringify({ replies: harness.sentReplies, outcomes })).toHaveBeenCalledTimes(2);
    expect(harness.sentReplies).toEqual([]);
    expect(harness.chatHistory.get(-100999)?.filter(turn => turn.speaker === "Cục Súc").map(turn => turn.text))
      .toEqual(["Fixture 101\nChúc một ngày tốt lành!", "Fixture 202\nRất vui được gặp bạn!"]);
  });

  it("retains the published output as the image for a follow-up transformation", async () => {
    let turn = 1;
    let step = 0;
    let artifactId = "";
    const source = "downloads/m100999/photo/2025-01/2025-01-03_msg17_photo.jpg";
    const editedSource = "outputs/edited-fixture.jpg";
    const editAndSave = vi.fn().mockResolvedValue({ relativePath: editedSource, bytes: 1000, durationMs: 10 });
    const harness = await buildE2eHarness(async (_text, opts) => {
      step++;
      if (turn === 2) {
        expect(opts?.context?.images?.map(image => image.relativePath)).toEqual([source]);
        expect(opts?.context?.allowedActions).toContain("edit_photo");
        if (step === 1) return JSON.stringify({ actions: [{ type: "edit_photo", source, prompt: "Add a beard while preserving the pictured subject." }] });
        return JSON.stringify({ reply: "Đã chỉnh ảnh vừa gửi.", actions: [] });
      }
      if (turn === 3) {
        expect(opts?.context?.images?.map(image => image.relativePath)).toEqual([editedSource]);
        return JSON.stringify({ reply: "Ảnh đã chỉnh là nguồn tiếp theo.", actions: [] });
      }
      if (step === 1) return JSON.stringify({ actions: [{ type: "find_media", query: "portrait", limit: 1 }] });
      if (step === 2) return JSON.stringify({ actions: [{ type: "publish_media", artifactId }] });
      return JSON.stringify({ reply: "Đã gửi ảnh.", actions: [] });
    }, { editAndSave } as any);
    artifactId = harness.mediaMemory.recordPhoto(-100999, { telegramFileId: "mtproto:fixture", messageId: 17, senderUserId: 202, senderName: "Subject", caption: "portrait", createdAt: "2025-01-03T10:00:00.000Z" }).id;
    await harness.sandbox.writeBinaryFile(source, await sharp({ create: { width: 100, height: 100, channels: 3, background: "blue" } }).jpeg().toBuffer(), 100_000);
    await harness.sandbox.writeBinaryFile(editedSource, await sharp({ create: { width: 100, height: 100, channels: 3, background: "red" } }).jpeg().toBuffer(), 100_000);
    const first = createFakeGroupContext(-100999, 6155469621, "tester", "tìm ảnh portrait");
    await harness.pipeline(first, "tìm ảnh portrait", "owner");
    expect(first.api.sendPhoto).toHaveBeenCalledTimes(1);
    turn = 2; step = 0;
    const second = createFakeGroupContext(-100999, 6155469621, "tester", "vẽ râu cho anh");
    await harness.pipeline(second, "vẽ râu cho anh", "owner");
    expect(harness.sentReplies.at(-1)).toContain("Đã chỉnh ảnh vừa gửi.");
    expect(editAndSave).toHaveBeenCalledExactlyOnceWith({ sourceRelativePath: source, prompt: "Add a beard while preserving the pictured subject." });
    expect(second.api.sendPhoto).toHaveBeenCalledTimes(1);
    turn = 3; step = 0;
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "ảnh vừa chỉnh"), "ảnh vừa chỉnh", "owner");
    expect(harness.sentReplies.at(-1)).toBe("Ảnh đã chỉnh là nguồn tiếp theo.");
  });

  it("prioritizes explicit selections, isolates implicit focus and does not replace a missing source", async () => {
    let expected: string[] | undefined;
    let expectMissing = false;
    const harness = await buildE2eHarness(async (text, opts) => {
      expect(opts?.context?.images?.map(image => image.relativePath)).toEqual(expected);
      if (expectMissing) expect(text).toContain("Ảnh đang được nói tới không còn đọc được");
      return JSON.stringify({ reply: "Checked image context.", actions: [] });
    });
    const original = "uploads/first.jpg", replacement = "uploads/replacement.jpg";
    const jpeg = await sharp({ create: { width: 80, height: 80, channels: 3, background: "yellow" } }).jpeg().toBuffer();
    await harness.sandbox.writeBinaryFile(original, jpeg, 100_000);
    await harness.sandbox.writeBinaryFile(replacement, jpeg, 100_000);
    const run = async (userId: number, source?: string, topicId?: number, reply?: object) => {
      const ctx = createFakeGroupContext(-100999, userId, "tester", "tiếp tục nhé");
      Object.assign(ctx.msg!, { ...(topicId ? { message_thread_id: topicId } : {}), ...(reply ? { reply_to_message: reply } : {}) });
      await harness.pipeline(ctx, "tiếp tục nhé", "owner", source);
      expect(harness.sentReplies.at(-1)).toBe("Checked image context.");
    };
    expected = [original]; await run(101, original);
    expected = undefined; await run(202); await run(101, undefined, 9);
    expected = [original]; await run(101);
    expected = [replacement]; await run(101, replacement);
    await run(101);
    // No usable photo on an explicit reply: never silently use the previous selection.
    expected = undefined; await run(101, undefined, undefined, { message_id: 15, text: "a different topic" });
    expected = [original]; await run(101, original);
    await fs.rm(path.join(harness.sandbox.rootDir, original));
    expected = undefined; expectMissing = true; await run(101);
  });

  it("carries media correction context across turns without reusing send authorization", async () => {
    let turn = 1;
    let step = 0;
    let artifactId = "";
    const harness = await buildE2eHarness(async (text) => {
      step++;
      if (step === 1) {
        expect(text.includes("Previous media request (context data only")).toBe(turn === 2);
        return JSON.stringify({ actions: [{ type: "find_media", request: { subjects: [{ kind: "self" }], outputKind: turn === 1 ? "original" : "face" }, limit: 3 }] });
      }
      if (step === 2) return JSON.stringify({ actions: [{ type: "publish_media", artifactId }] });
      expect(text).toContain(turn === 1 ? '"outcome":"fulfilled"' : '"outcome":"needs_clarification"');
      return JSON.stringify({ reply: turn === 1 ? "Đã gửi ảnh gốc." : "Chưa xác định được khuôn mặt để cắt.", actions: [] });
    });
    const caller = 6155469621;
    artifactId = harness.mediaMemory.recordPhoto(-100999, { telegramFileId: "photo", messageId: 17, senderUserId: 7, senderName: "Uploader", detectedMemberIds: [caller] }).id;
    const first = createFakeGroupContext(-100999, caller, "tester", "ảnh của tôi");
    await harness.pipeline(first, "ảnh của tôi", "owner");
    expect(first.api.sendPhoto).toHaveBeenCalledTimes(1);
    turn = 2; step = 0;
    const second = createFakeGroupContext(-100999, caller, "tester", "ý tôi là ảnh khuôn mặt");
    await harness.pipeline(second, "ý tôi là ảnh khuôn mặt", "owner");
    expect(second.api.sendPhoto).not.toHaveBeenCalled();
    expect(step).toBe(3);
  });

  it("recovers adjacent context, discovers annotation, loads an old image and publishes once", async () => {
    let artifactId = "";
    let source = "";
    let step = 0;
    const harness = await buildE2eHarness(async (text, opts) => {
      step += 1;
      const context = opts!.context!;
      if (step === 1) {
        expect(text).toContain("Tôi sẽ đánh dấu vùng cần kiểm tra trên bản vẽ.");
        expect(context.allowedActions).toContain("find_media");
        return JSON.stringify({ actions: [{ type: "find_media", query: "bản vẽ", limit: 3 }, { type: "discover_tools", names: ["annotate_image"] }] });
      }
      if (step === 2) {
        expect(text).toContain(artifactId);
        expect(context.allowedActions).toContain("annotate_image");
        return JSON.stringify({ actions: [{ type: "load_media", artifactId }] });
      }
      if (step === 3) {
        expect(context.images).toHaveLength(1);
        expect(context.images![0]!.base64.length).toBeGreaterThan(100);
        source = context.images![0]!.relativePath;
        return JSON.stringify({ actions: [{ type: "annotate_image", source, annotations: [{ shape: "circle", xPct: 50, yPct: 50, wPct: 30, hPct: 30, label: "Kiểm tra" }] }] });
      }
      if (step === 4) {
        expect(text).toContain('"published":true');
        expect(context.images![0]!.relativePath).toBe(source);
        // Repeating a publication must never send a second photo.
        return JSON.stringify({ actions: [{ type: "annotate_image", source, annotations: [{ shape: "circle", xPct: 50, yPct: 50, wPct: 30, hPct: 30, label: "Kiểm tra" }] }] });
      }
      expect(context.phase).toBe("final");
      return JSON.stringify({ reply: "Đã gửi ảnh có đánh dấu.", actions: [] });
    });
    const old = harness.mediaMemory.recordPhoto(-100999, { telegramFileId: "fixture-old", messageId: 17, senderUserId: 1, senderName: "Tester", caption: "bản vẽ", createdAt: "2025-01-03T10:00:00.000Z" });
    artifactId = old.id;
    const jpeg = await sharp({ create: { width: 200, height: 100, channels: 3, background: "white" } }).jpeg().toBuffer();
    await harness.sandbox.writeBinaryFile("downloads/m100999/photo/2025-01/2025-01-03_msg17_photo.jpg", jpeg, 100_000);
    harness.chatHistory.set(-100999, [{ speaker: "Cục Súc", text: "Tôi sẽ đánh dấu vùng cần kiểm tra trên bản vẽ.",
      timestamp: new Date().toISOString(), userId: 0, forUserId: 6155469621, chatId: -100999, topicId: 0 }]);
    vi.spyOn(harness.threadTracker, "buildContextView").mockReturnValue({ activeThreadTurns: [{ speaker: "Other", text: "Unrelated topic" }], activeThreadId: "separate" } as any);
    const ctx = createFakeGroupContext(-100999, 6155469621, "tester", "hãy làm điều em nói");
    const saveMemory = vi.spyOn(harness.store, "addGroupMemory");
    const feedback = vi.spyOn(harness.cognitiveRag, "recordTurnFeedback");
    await harness.pipeline(ctx, "hãy làm điều em nói", "owner");
    expect(step, harness.sentReplies.join("\n")).toBe(5);
    expect(ctx.api.sendPhoto).toHaveBeenCalledTimes(1);
    expect(saveMemory).not.toHaveBeenCalled();
    expect(feedback).not.toHaveBeenCalled();
    expect(harness.sentReplies.at(-1)).toContain("Đã gửi ảnh");
  });

  it("reserves final synthesis after the configured tool-round limit", async () => {
    let step = 0;
    const harness = await buildE2eHarness(async (_text, opts) => {
      step += 1;
      if (opts?.context?.phase === "final") {
        expect(opts.context.allowedActions).toEqual([]);
        return "Đã hết ngân sách truy vấn.";
      }
      return JSON.stringify({ actions: [{ type: "search_history", query: `query ${step}` }] });
    });
    harness.config.aiMaxToolRounds = 2;
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", "tiếp tục"), "tiếp tục", "owner");
    expect(step).toBe(3);
    expect(harness.sentReplies.at(-1)).toContain("hết ngân sách");
  });

  it("rejects an unrelated memory action after history lookup and recovers with all context intact", async () => {
    const prompt = "tìm lại lịch sử và làm việc còn đang hứa";
    let step = 0;
    const harness = await buildE2eHarness(async (text, options) => {
      step += 1;
      if (step === 1) return JSON.stringify({ actions: [{ type: "search_history", query: "kế hoạch" }] });
      if (step === 2) return JSON.stringify({ actions: [{ type: "add_memory", content: "Unrequested write" }] });
      expect(text).toContain("[Tool: search_history]");
      expect(text).toContain(prompt);
      expect(options?.context?.messages[0]?.role).toBe("system");
      expect(options?.context?.phase).toBe("final");
      return JSON.stringify({ reply: "Đã tra lại lịch sử; chưa đủ dữ liệu để xác định việc cần làm.", actions: [] });
    });
    const saveMemory = vi.spyOn(harness.store, "addGroupMemory");
    const ctx = createFakeGroupContext(-100999, 6155469621, "tester", prompt);
    await harness.pipeline(ctx, prompt, "owner");
    expect(saveMemory).not.toHaveBeenCalled();
    expect(step).toBe(3);
    expect(harness.sentReplies.at(-1)).toContain("Đã tra lại lịch sử");
    const audit = (await harness.sandbox.readTextFile(".bot/audit.jsonl")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(audit.filter((e) => e.action === "ai:add_memory").map((e) => e.status)).toEqual(["denied"]);
    const trace = harness.memoryDb.getGroupDatabase(-100999).prepare("SELECT tools_executed_json FROM turn_traces ORDER BY created_at DESC LIMIT 1").get() as { tools_executed_json: string };
    expect(JSON.parse(trace.tools_executed_json)).toEqual(["search_history"]);
  });

  it("still saves memory when the current request routes that action", async () => {
    const prompt = "ghi nhớ nhóm họp mỗi sáng thứ hai";
    const harness = await buildE2eHarness(async (_text, options) => options?.context?.phase === "authorization"
      ? JSON.stringify({ approvedIndices: [0] })
      : JSON.stringify({ actions: [{ type: "add_memory", content: "Nhóm họp mỗi sáng thứ hai" }] }));
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", prompt), prompt, "owner");
    expect(await harness.store.getGroupMemory(-100999)).toContain("Nhóm họp mỗi sáng thứ hai");
  });

  it("allows a requested follow-up action after search instead of disabling all observation-round tools", async () => {
    const prompt = "tìm lại lịch sử rồi tạo bình chọn cho kế hoạch";
    let step = 0;
    const harness = await buildE2eHarness(async () => {
      step += 1;
      return JSON.stringify({ actions: step === 1
        ? [{ type: "search_history", query: "kế hoạch" }]
        : [{ type: "create_poll", question: "Chọn kế hoạch nào?", options: ["A", "B"] }] });
    });
    const ctx = createFakeGroupContext(-100999, 6155469621, "tester", prompt);
    await harness.pipeline(ctx, prompt, "owner");
    expect(ctx.api.sendPoll).toHaveBeenCalledTimes(1);
    expect(step).toBe(2);
  });

  it("checks meaning before persisting even when broad candidate routing exposes memory", async () => {
    const prompt = "hôm qua nhóm đã bàn gì";
    let step = 0;
    let checkedIntent = false;
    const harness = await buildE2eHarness(async (text, options) => {
      if (options?.context?.phase === "authorization") {
        checkedIntent = true;
        const data = JSON.parse(options.context.messages[1]!.content);
        expect(data.currentUserRequest).toBe(prompt);
        expect(data.proposals[0].action.content).toBe("Unrequested write");
        expect(options.context.allowedActions).toEqual([]);
        return JSON.stringify({ approvedIndices: [] });
      }
      step += 1;
      if (step === 1) return JSON.stringify({ actions: [{ type: "search_history", query: "kế hoạch" }] });
      if (step === 2) {
        expect(options?.context?.allowedActions).toContain("add_memory");
        return JSON.stringify({ actions: [{ type: "add_memory", content: "Unrequested write" }] });
      }
      expect(text).toContain("[Tool: search_history]");
      return JSON.stringify({ reply: "Đã kiểm tra lịch sử, chưa tìm thấy kế hoạch.", actions: [] });
    });
    const saveMemory = vi.spyOn(harness.store, "addGroupMemory");
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", prompt), prompt, "owner");
    expect(checkedIntent).toBe(true);
    expect(saveMemory).not.toHaveBeenCalled();
    expect(harness.sentReplies.at(-1)).toContain("Đã kiểm tra lịch sử");
  });

  it("rejects text-envelope actions in the final phase instead of reporting a false success", async () => {
    let step = 0;
    const prompt = "tìm lại lịch sử và làm việc còn đang hứa";
    const harness = await buildE2eHarness(async () => {
      step += 1;
      return step === 1
        ? JSON.stringify({ actions: [{ type: "search_history", query: "kế hoạch" }] })
        : JSON.stringify({ reply: "Đã lưu nội dung thành công", actions: [{ type: "add_memory", content: "Unrequested" }] });
    });
    const saveMemory = vi.spyOn(harness.store, "addGroupMemory");
    await harness.pipeline(createFakeGroupContext(-100999, 6155469621, "tester", prompt), prompt, "owner");
    expect(step).toBe(3);
    expect(saveMemory).not.toHaveBeenCalled();
    expect(harness.sentReplies.at(-1)).not.toContain("Đã lưu nội dung thành công");
    expect(harness.sentReplies.at(-1)).toContain("Không thực hiện");
  });

  it("diagnoses the preceding failure without turning criticism into mandatory tools", async () => {
    const chatId = -100999;
    const userId = 6155469621;
    let currentTurn = 0;
    let preFlightTriggered = false;
    let sawSearchHistoryObs = false;

    const harness = await buildE2eHarness(async (prompt, options) => {
      // Causal Diagnosis LLM call triggered inside Turn 2 (if LLM fallback is called)
      if (prompt.includes("chẩn đoán nguyên nhân") || prompt.includes("faultStage")) {
        return JSON.stringify({
          faultStage: "TOOL_OMISSION_OR_BAD_ARGS",
          observedAction: "Quên gọi search_history",
          counterfactualFix: "Luôn gọi search_history trước khi trả lời về lịch sử.",
          missingTool: "search_history",
          confidence: 0.9,
        });
      }

      if (prompt.includes("PRE-FLIGHT VERIFIER") && options?.context?.phase !== "final") {
        preFlightTriggered = true;
        expect(prompt).toContain("search_history");
        return JSON.stringify({
          reply: "",
          actions: [{ type: "search_history", query: "Tuấn hôm qua", maxResults: 3 }],
        });
      }

      if (prompt.includes("KẾT QUẢ CÔNG CỤ THỰC TẾ")) {
        sawSearchHistoryObs = true;
        return JSON.stringify({
          reply: "Em đã tra lại lịch sử bằng search_history rồi: hôm qua anh Tuấn chưa có lịch họp nào được ghi nhận.",
          actions: [],
        });
      }

      // Main ReAct agent initial steps by turn
      if (currentTurn === 1) {
        return JSON.stringify({
          reply: "Em đoán hôm qua anh Tuấn nói chuyện uống cà phê ạ.",
          actions: [],
        });
      }
      if (currentTurn === 2) {
        return JSON.stringify({
          reply: "Dạ em ghi nhận ạ, lần sau em sẽ gọi search_history trước khi trả lời!",
          actions: [],
        });
      }
      // Turn 3 Step 1: omits search_history -> Pre-Flight Verifier intercepts!
      return JSON.stringify({
        reply: "Em đoán hôm qua anh Tuấn nhắc lịch họp nhé.",
        actions: [],
      });
    });

    // Semantic assessment is stubbed independently from the response model.
    const generate = harness.aiProvider.generate.getMockImplementation()!;
    harness.aiProvider.generate.mockImplementation(async (prompt, options) => options?.context?.phase === "assessment"
      ? { text: JSON.stringify({ intent: "task", feedback: currentTurn === 2 ? "negative" : "none", assetIds: [], preconditionIds: [] }), provider: "gemini", durationMs: 0 }
      : generate(prompt, options));

    // Turn 1: Ask about yesterday (bot forgets tool)
    currentTurn = 1;
    const ctx1 = createFakeGroupContext(chatId, userId, "huynhnv135", "hôm qua anh Tuấn nói gì trong lịch sử nhóm vậy bự?");
    await harness.pipeline(ctx1, "hôm qua anh Tuấn nói gì trong lịch sử nhóm vậy bự?", "owner");

    const turn1TraceId = harness.causalEngine.getLatestTraceIdForUser(chatId, userId);
    expect(turn1TraceId).toBeTruthy();

    // Turn 2: User corrects bot -> Causal Engine must diagnose Turn 1's trace (NOT Turn 2's!)
    currentTurn = 2;
    const correctionPrompt = "sai rồi, em không xem lịch sử mà tự đoán bừa, lần sau nhớ kiểm tra lịch sử trước nhé";
    const ctx2 = createFakeGroupContext(chatId, userId, "huynhnv135", correctionPrompt);
    await harness.pipeline(ctx2, correctionPrompt, "owner");

    const diagRows = harness.memoryDb
      .getGroupDatabase(chatId)
      .prepare("SELECT trace_id, fault_stage FROM causal_diagnoses ORDER BY created_at DESC LIMIT 5")
      .all() as Array<{ trace_id: string | null; fault_stage: string }>;
    expect(diagRows.length).toBeGreaterThanOrEqual(1);
    expect(diagRows[0]!.trace_id).toBe(turn1TraceId);
    expect(diagRows[0]!.fault_stage).toBe("TOOL_OMISSION_OR_BAD_ARGS");

    const activePreconds = harness.causalDb.listActivePreconditions(chatId);
    expect(activePreconds).toEqual([]);

    // Turn 3: Similar query -> 0ms Pre-Flight Verifier intercepts & triggers self-repair!
    currentTurn = 3;
    const ctx3 = createFakeGroupContext(chatId, userId, "huynhnv135", "hôm qua anh Tuấn có chốt gì trong lịch sử không?");
    await harness.pipeline(ctx3, "hôm qua anh Tuấn có chốt gì trong lịch sử không?", "owner");

    expect(preFlightTriggered).toBe(false);
    expect(sawSearchHistoryObs).toBe(false);

    // Verify L-5 stage timings were recorded into MetricsStore
    const stageAvg = harness.metricsStore.getAverageStageTimings();
    expect(stageAvg).not.toBeNull();
    expect(stageAvg!.samples).toBe(3);
    expect(stageAvg!.preFetchMs).toBeGreaterThanOrEqual(0);
    expect(stageAvg!.llmMs).toBeGreaterThanOrEqual(0);
    expect(stageAvg!.preFlightMs).toBeGreaterThanOrEqual(0);
  });

  it("True Utilization Attribution gives 0 credit on unrelated topic switch and +1 helped on same-topic praise", async () => {
    const chatId = -100999;
    const userId = 6155469621;
    let citedAssetId = "";

    const harness = await buildE2eHarness(async () =>
      JSON.stringify({
        reply: `[${citedAssetId}] Dựa trên giải thuật XSMB tần suất 30 ngày (Rolling Frequency + Bayesian Decay), nhóm số nóng gồm 27 và 68.`,
        actions: [],
      }),
    );

    const saved = harness.cognitiveStore.upsertAsset(chatId, {
      assetType: "algorithm",
      problemArchetype: "xsmb_frequency_bayesian",
      domain: "xsmb",
      title: "Giải thuật tần suất XSMB 30 ngày Bayesian Decay",
      triggerCues: ["xsmb", "tần suất", "bayesian", "giải thuật"],
      coreMechanism: "Bước 1: lấy dữ liệu 30 ngày gần nhất; Bước 2: áp trọng số suy giảm Bayesian Decay theo độ mới để tính tần suất bộ số.",
      applicableWhen: "Khi thành viên yêu cầu phân tích tần suất XSMB theo Bayesian Decay.",
      tags: ["xsmb", "tần suất", "bayesian", "giải thuật"],
      createdBy: "owner",
    });
    expect(saved.asset).not.toBeNull();
    citedAssetId = saved.asset!.id;

    const generate = harness.aiProvider.generate.getMockImplementation()!;
    let assessmentNumber = 0;
    harness.aiProvider.generate.mockImplementation(async (prompt, options) => {
      if (options?.context?.phase !== "assessment") return generate(prompt, options);
      assessmentNumber++;
      return { text: JSON.stringify({ intent: "task", feedback: assessmentNumber === 4 ? "positive" : "none",
        assetIds: assessmentNumber === 2 ? [] : [saved.asset!.id], preconditionIds: [] }), provider: "gemini", durationMs: 0 };
    });

    // Turn 1: Inject & use cognitive asset
    const ctx1 = createFakeGroupContext(chatId, userId, "huynhnv135", "phân tích tần suất xsmb bằng giải thuật bayesian giúp anh");
    await harness.pipeline(ctx1, "phân tích tần suất xsmb bằng giải thuật bayesian giúp anh", "owner");

    // Turn 2A: Unrelated analytical topic switch -> triggers cognitiveRag feedback gate with topic_switch_neutral (0 credit!)
    const ctx2a = createFakeGroupContext(chatId, userId, "huynhnv135", "giá vàng SJC với PNJ hôm nay chênh mua bán bao nhiêu vậy em?");
    await harness.pipeline(ctx2a, "giá vàng SJC với PNJ hôm nay chênh mua bán bao nhiêu vậy em?", "owner");

    let asset = harness.cognitiveStore.getAssetById(chatId, saved.asset!.id);
    expect(asset?.helpedCount ?? 0).toBe(0);

    // Turn 2B: Re-trigger XSMB asset, then give same-topic praise -> +1 helped!
    const ctx2b = createFakeGroupContext(chatId, userId, "huynhnv135", "tính lại tần suất xsmb theo bayesian decay xem");
    await harness.pipeline(ctx2b, "tính lại tần suất xsmb theo bayesian decay xem", "owner");

    const ctx2c = createFakeGroupContext(chatId, userId, "huynhnv135", "phân tích tần suất xsmb bayesian chuẩn quá, đúng rồi cảm ơn em");
    await harness.pipeline(ctx2c, "phân tích tần suất xsmb bayesian chuẩn quá, đúng rồi cảm ơn em", "owner");

    asset = harness.cognitiveStore.getAssetById(chatId, saved.asset!.id);
    expect(asset?.helpedCount).toBe(1);
  });

  it("Concurrent Read-Only ReAct Batching executes multiple read-only tools cleanly in one turn", async () => {
    const chatId = -100999;
    const harness = await buildE2eHarness(async () => JSON.stringify({ reply: "ok", actions: [] }));

    harness.domainRegistry.registerDomain(chatId, {
      domainId: "coffee_beans",
      title: "Kho Cà Phê",
      description: "Theo dõi giá hạt cà phê",
      keywords: ["cà phê"],
    });
    harness.cognitiveStore.upsertAsset(chatId, {
      assetType: "playbook",
      problemArchetype: "coffee_price_tracking",
      domain: "coffee_beans",
      title: "Quy tắc kiểm giá cà phê Robusta",
      triggerCues: ["cà phê", "robusta", "giá"],
      coreMechanism: "So sánh giá Robusta theo tuần và độ chênh lệch xuất khẩu.",
      tags: ["cà phê", "robusta"],
      createdBy: "owner",
    });

    const ctx = createFakeGroupContext(chatId, 6155469621, "huynhnv135", "tra cứu song song");
    const summary = await harness.actionExecutor.executeAll(
      [
        { type: "search_history", query: "cà phê", maxResults: 3 },
        { type: "search_cognitive_assets", query: "cà phê robusta", limit: 3 },
      ],
      {
        api: ctx.api,
        botId: 999999,
        chatId,
        isGroupChat: true,
        userId: 6155469621,
        username: "huynhnv135",
        displayName: "@huynhnv135",
        role: "owner",
      },
    );

    expect(summary.executedTools).toEqual(["search_history", "search_cognitive_assets"]);
    expect(summary.observations).toHaveLength(2);
    expect(summary.observations.map((o) => o.tool)).toEqual(["search_history", "search_cognitive_assets"]);
    expect(summary.observations.every((o) => o.output.trim().length > 0)).toBe(true);
  });

  it("Zero-LLM Query Rewriter Fast-Path skips self-contained prompts and rewrites ambiguous ones", async () => {
    const mockAi = {
      generate: vi.fn(async () => ({
        text: "Tiến độ deploy Gateway của @nhatnl hôm nay",
        provider: "gemini" as const,
        durationMs: 10,
      })),
    };
    const rewriter = new ContextualQueryRewriter(mockAi);
    const turns = [
      { speaker: "Huynh", text: "Em @nhatnl lo deploy Gateway xong chưa?", timestamp: new Date().toISOString() },
    ];

    // Self-contained (>=7 words + explicit @mention/entity) -> skips LLM completely (0ms!)
    const selfContained = "Cho anh xem lại tiến độ deploy API của @nhatnl lúc nãy báo cáo";
    expect(needsContextRewrite(selfContained, turns)).toBe(false);
    const skipped = await rewriter.rewriteForSearch(selfContained, turns);
    expect(skipped.rewritten).toBe(false);
    expect(mockAi.generate).not.toHaveBeenCalled();

    // Ambiguous short follow-up -> triggers rewrite
    const ambiguous = "vụ đó sao rồi em?";
    expect(needsContextRewrite(ambiguous, turns)).toBe(true);
    const rewritten = await rewriter.rewriteForSearch(ambiguous, turns);
    expect(rewritten.rewritten).toBe(true);
    expect(rewritten.effectiveQuery).toContain("@nhatnl");
    expect(mockAi.generate).toHaveBeenCalledTimes(1);
  });

  it("Health-Aware Proxy Circuit Breaker opens after 2 consecutive proxy failures and bypasses at 0ms", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      // Proxy fails with timeout/503
      if (url.includes("127.0.0.1:9999")) {
        throw new Error("Proxy connection refused");
      }
      // Primary gemini-api succeeds immediately
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Primary OK" }] } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const provider = new CliModelProvider({
      provider: "gemini-api",
      model: "gemini-2.5-flash",
      geminiApiKey: "fake-key-for-test",
      timeoutMs: 5_000,
      workingDir: os.tmpdir(),
      tierRouting: { fast: "proxy" },
      failoverChat: {
        enabled: true,
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "fake-proxy-key",
        model: "gpt-4o-mini",
      },
    });

    expect(provider.getCircuitBreakerStatus().state).toBe("closed");

    // Failure #1 -> falls back to primary, still closed (1/2)
    const r1 = await provider.generate("ping 1", { tier: "fast" });
    expect(r1.text).toBe("Primary OK");
    expect(provider.getCircuitBreakerStatus().state).toBe("closed");
    expect(provider.getCircuitBreakerStatus().consecutiveFailures).toBe(1);

    // Failure #2 -> opens circuit breaker for 15m!
    const r2 = await provider.generate("ping 2", { tier: "fast" });
    expect(r2.text).toBe("Primary OK");
    const statusOpen = provider.getCircuitBreakerStatus();
    expect(statusOpen.state).toBe("open");
    expect(statusOpen.openRemainingSec).toBeGreaterThan(600);

    // Call #3 -> bypasses proxy completely (0 proxy calls!) and hits primary directly
    const proxyCallsBefore = fetchSpy.mock.calls.filter(([u]) => String(u).includes("127.0.0.1:9999")).length;
    const r3 = await provider.generate("ping 3", { tier: "fast" });
    expect(r3.text).toBe("Primary OK");
    const proxyCallsAfter = fetchSpy.mock.calls.filter(([u]) => String(u).includes("127.0.0.1:9999")).length;
    expect(proxyCallsAfter).toBe(proxyCallsBefore);
  });
});
