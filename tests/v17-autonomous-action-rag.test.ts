import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Context } from "grammy";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { aiActionSchema } from "../src/ai/action-schema.js";
import { CausalSelfImprovementEngine } from "../src/ai/causal-engine.js";
import { CognitiveAutoCompiler } from "../src/ai/cognitive-compiler.js";
import { CognitiveRagEngine } from "../src/ai/cognitive-rag.js";
import { planContextBudget } from "../src/ai/context-budgeter.js";
import { ensureDefaultActionPlaybooks } from "../src/ai/default-action-playbooks.js";
import { MemberProfiler } from "../src/ai/member-profiler.js";
import { MemoryConsolidator } from "../src/ai/memory-consolidator.js";
import { GroupThreadTracker } from "../src/ai/thread-tracker.js";
import { mapToolsToGroups } from "../src/ai/tool-router.js";
import type { AppConfig } from "../src/config/env.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { EgressSanitizer } from "../src/security/egress-sanitizer.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { CausalLearningDb } from "../src/storage/causal-learning-db.js";
import {
  CognitiveAssetStore,
  type SimpleTextEmbedder,
} from "../src/storage/cognitive-asset-store.js";
import { DynamicDomainRegistry } from "../src/storage/domain-registry.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { JobScheduler } from "../src/storage/job-scheduler.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { detectConstructiveActionCue } from "../src/storage/lesson-queue.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { createAiQueryPipeline } from "../src/telegram/ai-query-pipeline.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";
import { ExpressionService } from "../src/telegram/expression-service.js";
import { MediaLibraryStore } from "../src/telegram/media-library.js";
import { hasVisualAnaphoraCue } from "../src/telegram/photo-tools.js";
import { GroupPublisher } from "../src/telegram/publisher.js";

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
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  vi.restoreAllMocks();
});

function buildStubEmbedder(): SimpleTextEmbedder {
  const vecFor = (text: string): Float32Array => {
    const t = text.toLowerCase();
    // Deterministic 4d semantic basis: [diagram/annotate, poll/vote, history, general]
    const v = new Float32Array([0.05, 0.05, 0.05, 0.1]);
    if (/(?:sơ đồ|so do|bản vẽ|ban ve|mặt bằng|mat bang|khoanh|đánh dấu|danh dau|chú thích|chu thich|trực quan|truc quan|beacon|sóng|annotate_image|ảnh)/i.test(t)) {
      v[0] = 0.98;
    }
    if (/(?:poll|vote|bình chọn|binh chon|biểu quyết)/i.test(t)) {
      v[1] = 0.98;
    }
    if (/(?:lịch sử|lich su|hôm qua|hom qua)/i.test(t)) {
      v[2] = 0.98;
    }
    let norm = 0;
    for (let i = 0; i < v.length; i += 1) norm += v[i]! * v[i]!;
    norm = Math.sqrt(norm);
    for (let i = 0; i < v.length; i += 1) v[i] = v[i]! / norm;
    return v;
  };
  return {
    modelId: "stub-4d",
    embed: async (text: string) => vecFor(text),
  };
}

async function createSampleDiagramJpeg(absPath: string, width = 800, height = 600): Promise<void> {
  await fsp.mkdir(path.dirname(absPath), { recursive: true });
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 245, g: 247, b: 250 },
    },
  })
    .jpeg({ quality: 90 })
    .toFile(absPath);
}

describe("v17 Autonomous Action-Grounded RAG, annotate_image & Multi-User Learning", () => {
  it("validates annotate_image schema, composites crisp SVG overlays via sharp, and expands visual cues", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-v17-annot-"));
    tempDirs.push(dir);
    const sandbox = new SandboxFs(dir, 512_000);
    await sandbox.ensureRoot();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const adminGuard = new AdminGuard({
      ownerIds: [1],
      allowedGroupIds: [-1001],
      cacheTtlMs: 60_000,
      memberCooldownMs: 0,
      requireBotAdminToPublish: false,
    });
    const publisher = new GroupPublisher(sandbox, adminGuard);
    const executor = new ActionExecutor(sandbox, store, publisher, audit);

    const relSrc = "uploads/floorplan.jpg";
    await createSampleDiagramJpeg(path.join(dir, relSrc), 800, 600);

    const parsed = aiActionSchema.parse({
      type: "annotate_image",
      source: relSrc,
      annotations: [
        { shape: "circle", xPct: 50, yPct: 45, wPct: 22, hPct: 18, label: "Giữa sảnh check-in thiếu beacon", color: "red" },
        { shape: "rect", xPct: 15, yPct: 20, wPct: 18, hPct: 14, label: "Gắn ké ty treo biển", color: "blue" },
        { shape: "arrow", xPct: 75, yPct: 70, toXPct: 82, toYPct: 62, label: "Đầu thang cuốn", color: "amber" },
      ],
      caption: "Sơ đồ đã khoanh các điểm tối ưu",
    });

    const sentPhotos: Array<{ file: unknown; caption?: string }> = [];
    const fakeApi = {
      sendPhoto: vi.fn(async (_chatId: number, file: unknown, opts?: { caption?: string }) => {
        sentPhotos.push({ file, caption: opts?.caption });
        return { message_id: 77 };
      }),
      getChatMember: vi.fn().mockResolvedValue({ status: "administrator" }),
    };

    const summary = await executor.executeAll([parsed], {
      api: fakeApi as never,
      botId: 999,
      chatId: -1001,
      isGroupChat: true,
      userId: 1,
      displayName: "@huynhnv135",
      role: "owner",
    });

    expect(summary.executedTools).toEqual(["annotate_image"]);
    expect(sentPhotos).toHaveLength(1);
    const outputs = await fsp.readdir(path.join(dir, "outputs"));
    const outFile = outputs.find((f) => f.startsWith("annotated-img-"));
    expect(outFile).toBeDefined();
    const meta = await sharp(path.join(dir, "outputs", outFile!)).metadata();
    expect(meta.width).toBe(800);
    expect(meta.height).toBe(600);

    // Visual anaphora & constructive feedback cue checks
    expect(hasVisualAnaphoraCue("Em nên khoanh, đánh dấu trực quan trên hình ảnh")).toBe(true);
    expect(detectConstructiveActionCue("Em nên khoanh, đánh dấu trực quan trên hình ảnh")).toBe(true);
    expect(detectConstructiveActionCue("Em nên ăn gì trưa nay?")).toBe(false);
    expect(planContextBudget({
      userPrompt: "Em nên khoanh, đánh dấu trực quan trên hình ảnh",
      toolGroups: ["expressions", "web", "core_memory"],
      hasAttachedImage: false,
    }).level).not.toBe("lite");
    expect(mapToolsToGroups(["annotate_image", "create_poll"])).toEqual(["image_edit", "poll"]);
  });

  it("retains the diagram, corrects a hollow promise and diagnoses feedback without installing learned enforcement", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-v17-e2e-"));
    tempDirs.push(dir);

    const chatId = -1005649591513;
    const memberVu = 7918247934;
    const adminHuynh = 6155469621;
    const config = {
      telegramBotToken: "123456:TEST",
      ownerTelegramIds: [adminHuynh],
      allowedGroupIds: [chatId],
      sandboxRoot: dir,
      botWakeName: "Cục Súc",
      botAliases: ["cục súc"],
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
    } as unknown as AppConfig;

    const sandbox = new SandboxFs(dir, config.maxTextFileBytes);
    await sandbox.ensureRoot();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const egressSanitizer = EgressSanitizer.fromAppConfig(config, dir);
    const adminGuard = new AdminGuard({
      ownerIds: config.ownerTelegramIds,
      allowedGroupIds: config.allowedGroupIds,
      cacheTtlMs: 60_000,
      memberCooldownMs: 0,
      requireBotAdminToPublish: false,
    });
    const memberRoster = new MemberRosterStore(sandbox);
    const jobScheduler = new JobScheduler(sandbox);
    const metricsStore = new MetricsStore();
    const memoryDb = new GroupMemoryDb(sandbox);
    const cognitiveStore = new CognitiveAssetStore(sandbox, memoryDb);
    const domainRegistry = new DynamicDomainRegistry(sandbox, memoryDb);
    const causalDb = new CausalLearningDb(memoryDb);
    const embedder = buildStubEmbedder();

    cleanups.push(() => {
      cognitiveStore.closeVault();
      domainRegistry.closeAll();
      memoryDb.closeAll();
    });

    // Seed Global Vault idempotently
    const seedRes1 = await ensureDefaultActionPlaybooks(cognitiveStore, embedder);
    expect(seedRes1.seeded).toBeGreaterThanOrEqual(3);
    const seedRes2 = await ensureDefaultActionPlaybooks(cognitiveStore, embedder);
    expect(seedRes2.seeded).toBe(0);

    const diagramRel = "uploads/hui-t2-plan.jpg";
    await createSampleDiagramJpeg(path.join(dir, diagramRel), 1000, 700);

    let turnNumber = 0;
    let sawHollowPromiseIntercept = false;
    let sawImageDimensionsInPrompt = false;
    let sawAnnotateToolOnTurn3 = false;

    const aiProvider = {
      providerName: "gemini" as const,
      generate: vi.fn(async (prompt: string, options?: { context?: { phase: string } }) => {
        if (options?.context?.phase === "assessment") {
          return { text: JSON.stringify({ intent: "task", feedback: turnNumber === 2 ? "negative" : "none", assetIds: [], preconditionIds: [] }), provider: "gemini" as const, durationMs: 0 };
        }
        if (options?.context?.phase === "final") {
          return { text: "Đã khoanh trực tiếp các vị trí trên sơ đồ theo kết quả công cụ.", provider: "gemini" as const, durationMs: 0 };
        }
        if (prompt.includes("Causal Root-Cause Debugger") || prompt.includes("faultStage")) {
          return {
            text: JSON.stringify({
              faultStage: "TOOL_OMISSION_OR_BAD_ARGS",
              observedAction: "Chỉ trả lời text khi đánh giá sơ đồ mà bỏ qua annotate_image.",
              counterfactualFix: "Khi đánh giá bản vẽ/sơ đồ hoặc nhận góp ý trực quan, gọi ngay annotate_image để khoanh vùng lên ảnh gốc.",
              missingTool: "annotate_image",
              confidence: 0.92,
            }),
            provider: "gemini" as const,
            durationMs: 4,
          };
        }

        if (prompt.includes("PRE-FLIGHT VERIFIER") && prompt.includes("HOLLOW_PROMISE")) {
          sawHollowPromiseIntercept = true;
          return {
            text: JSON.stringify({
              reply: "Dạ em khoanh trực tiếp 2 điểm tối ưu lên sơ đồ cho anh luôn đây!",
              actions: [
                {
                  type: "annotate_image",
                  source: diagramRel,
                  annotations: [
                    { shape: "circle", xPct: 50, yPct: 48, wPct: 24, hPct: 18, label: "Giữa sảnh check-in", color: "red" },
                    { shape: "rect", xPct: 22, yPct: 30, wPct: 16, hPct: 12, label: "Khung treo biển", color: "blue" },
                  ],
                },
              ],
            }),
            provider: "gemini" as const,
            durationMs: 4,
          };
        }

        if (turnNumber === 1) {
          return {
            text: JSON.stringify({
              reply: "Bản vẽ Tầng 2 (114 beacon) làm rất bài bản, giữa sảnh check-in cần thêm điểm L.",
              actions: [],
            }),
            provider: "gemini" as const,
            durationMs: 4,
          };
        }

        if (turnNumber === 2) {
          if (prompt.includes("1000×700px")) sawImageDimensionsInPrompt = true;
          // Simulate initial LLM mistake: tries to give a hollow promise instead of calling annotate_image!
          return {
            text: JSON.stringify({
              reply: "Dạ chuẩn bài anh ơi, rút kinh nghiệm lần sau gặp bản vẽ sơ đồ em sẽ khoanh vùng đánh dấu thẳng lên ảnh rồi gửi lại cho trực quan!",
              actions: [],
            }),
            provider: "gemini" as const,
            durationMs: 4,
          };
        }

        // Turn 3: paraphrased query ("kiểm tra lại mặt bằng này xem chỗ nào sóng yếu")
        sawAnnotateToolOnTurn3 = prompt.includes('"type": "annotate_image"');
        return {
          text: JSON.stringify({
            reply: "Em đánh dấu lại vùng sóng yếu giữa sảnh ngay trên ảnh ạ.",
            actions: [
              {
                type: "annotate_image",
                source: diagramRel,
                annotations: [{ shape: "circle", xPct: 50, yPct: 50, label: "Vùng sóng yếu", color: "red" }],
              },
            ],
          }),
          provider: "gemini" as const,
          durationMs: 4,
        };
      }),
    };

    const cognitiveRag = new CognitiveRagEngine(cognitiveStore, { embedder });
    const cognitiveCompiler = new CognitiveAutoCompiler(cognitiveStore, {
      domainRegistry,
      ai: aiProvider,
      embedder,
    });
    const compileSpy = vi.spyOn(cognitiveCompiler, "compileTurn");
    const causalEngine = new CausalSelfImprovementEngine(causalDb, domainRegistry, {
      cognitiveStore,
      embedder,
      ai: aiProvider,
    });
    const memberProfiler = new MemberProfiler(memoryDb, aiProvider, {});
    const mediaLibrary = new MediaLibraryStore(sandbox, []);
    const expressionService = new ExpressionService(mediaLibrary, false);
    const engagementEngine = new EngagementEngine({ enabled: false, cooldownMs: 60_000, botAliases: ["cục súc"] });
    const publisher = new GroupPublisher(sandbox, adminGuard);
    const actionExecutor = new ActionExecutor(sandbox, store, publisher, audit);
    const threadTracker = new GroupThreadTracker();

    const sentReplies: string[] = [];
    const sentPhotos: Array<{ chatId: number }> = [];
    const chatHistory = new Map<number, Array<{ speaker: string; text: string }>>();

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
      localEmbedder: embedder as never,
      cognitiveRag,
      cognitiveCompiler,
      domainRegistry,
      causalEngine,
      isGroupChat: (t) => t === "supergroup",
      isAdminOrOwner: (r) => r === "owner" || r === "admin",
      isUnmuteIntent: () => false,
      getDisplayName: (ctx) => `@${ctx.from?.username ?? "user"}`,
      extractReplyContext: () => undefined,
      buildConversationTitle: () => "Test Group",
      sendLongReply: async (_ctx, text) => {
        sentReplies.push(text);
        return sentReplies.length;
      },
      recordTurn: (cid, speaker, text) => {
        const list = chatHistory.get(cid) ?? [];
        list.push({ speaker, text });
        chatHistory.set(cid, list);
      },
      getOrWarmChatHistory: async (cid) => chatHistory.get(cid) ?? [],
      enqueueChatTask: async (_cid, task) => await task(),
      downloadTelegramFileToSandbox: async () => ({ savedPath: diagramRel, bytes: 1024 }),
      awaitCompletion: true,
    });

    const apiMock = {
      sendChatAction: vi.fn().mockResolvedValue(true),
      sendPhoto: vi.fn(async (cid: number) => {
        sentPhotos.push({ chatId: cid });
        return { message_id: 900 + sentPhotos.length };
      }),
      getChatMember: vi.fn().mockResolvedValue({ status: "administrator" }),
    };

    // Simulate an older unrelated trace by Admin Huynh (7 minutes earlier)
    causalDb.recordTrace(chatId, {
      userId: adminHuynh,
      speaker: "@huynhnv135",
      prompt: "lập kế hoạch cho chủ tịt",
      replyExcerpt: "Ok anh em lên kế hoạch 3 giai đoạn đây.",
      latencyMs: 100,
    });

    // Turn 1 (t0): Member Vu sends diagram photo
    const t0 = Date.now() - 160_000;
    await threadTracker.ingestMessage({
      chatId,
      messageId: 633,
      userId: memberVu,
      speaker: "@vuta19",
      text: "[Đã gửi ảnh] đánh giá sơ đồ vị trí lắp đặt dự kiến này của anh",
      photoFileId: "file_diagram_1",
      nowMs: t0,
    });
    threadTracker.updateRecentPhotoCache(chatId, "file_diagram_1", { savedRelativePath: diagramRel });

    turnNumber = 1;
    await pipeline(
      {
        chat: { id: chatId, type: "supergroup", title: "Test" },
        from: { id: memberVu, is_bot: false, first_name: "Vu", username: "vuta19" },
        me: { id: 999, is_bot: true, first_name: "Cục Súc", username: "cuc_suc_local_bot" },
        msg: { message_id: 633, photo: [{ file_id: "file_diagram_1" }], caption: "đánh giá sơ đồ vị trí lắp đặt dự kiến này của anh" },
        api: apiMock,
      } as unknown as Context,
      "đánh giá sơ đồ vị trí lắp đặt dự kiến này của anh",
      "member",
      diagramRel,
    );

    // Turn 2 (t0 + 160s, NO direct reply to photo): Admin Huynh gives constructive feedback!
    compileSpy.mockClear();
    turnNumber = 2;
    await threadTracker.ingestMessage({
      chatId,
      messageId: 635,
      userId: adminHuynh,
      speaker: "@huynhnv135",
      text: "Em nên khoanh, đánh dấu trực quan trên hình ảnh",
      nowMs: Date.now(),
    });
    await pipeline(
      {
        chat: { id: chatId, type: "supergroup", title: "Test" },
        from: { id: adminHuynh, is_bot: false, first_name: "Huynh", username: "huynhnv135" },
        me: { id: 999, is_bot: true, first_name: "Cục Súc", username: "cuc_suc_local_bot" },
        msg: { message_id: 635, text: "Em nên khoanh, đánh dấu trực quan trên hình ảnh" },
        api: apiMock,
      } as unknown as Context,
      "Em nên khoanh, đánh dấu trực quan trên hình ảnh",
      "owner",
    );

    // Verify Turn 2: re-attached photo, passed dimensions, blocked hollow promise, and sent annotated diagram!
    expect(sawImageDimensionsInPrompt).toBe(true);
    expect(sawHollowPromiseIntercept).toBe(true);
    expect(sentPhotos.length).toBeGreaterThanOrEqual(1);
    expect(sentReplies.at(-1)).toContain("khoanh trực tiếp");
    // Verify CognitiveAutoCompiler did NOT run on constructive feedback turn (no Frankenstein asset!)
    expect(compileSpy).not.toHaveBeenCalled();

    // Verify CausalEngine diagnosed Turn 1 (Vu's diagram trace, NOT Huynh's older plan trace) and compiled Action Playbook into RAG!
    const diagnoses = causalDb.listFailureClusters(chatId, 5);
    expect(diagnoses.some((d) => d.faultStage === "TOOL_OMISSION_OR_BAD_ARGS")).toBe(true);
    const preconditions = causalDb.listActivePreconditions(chatId);
    expect(preconditions.some((p) => p.requiredTool === "annotate_image")).toBe(false);
    const groupAssets = cognitiveStore.listAssets(chatId, { assetType: "playbook", limit: 10 });
    const learnedPlaybook = groupAssets.find((a) => a.requiredTools.includes("annotate_image"));
    expect(learnedPlaybook).toBeUndefined();

    // Turn 3: Paraphrased prompt without any "khoanh/đánh dấu" regex -> RAG playbook unlocks annotate_image + re-attaches recent photo!
    turnNumber = 3;
    await pipeline(
      {
        chat: { id: chatId, type: "supergroup", title: "Test" },
        from: { id: memberVu, is_bot: false, first_name: "Vu", username: "vuta19" },
        me: { id: 999, is_bot: true, first_name: "Cục Súc", username: "cuc_suc_local_bot" },
        msg: { message_id: 640, text: "kiểm tra lại mặt bằng này xem chỗ nào sóng yếu" },
        api: apiMock,
      } as unknown as Context,
      "kiểm tra lại mặt bằng này xem chỗ nào sóng yếu",
      "member",
    );
    expect(sawAnnotateToolOnTurn3).toBe(true);
    expect(sentPhotos.length).toBeGreaterThanOrEqual(2);
  });

  it("reports useful group playbooks as nominations without automatically publishing them into Global Vault", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-v17-promote-"));
    tempDirs.push(dir);
    const sandbox = new SandboxFs(dir, 512_000);
    await sandbox.ensureRoot();
    const memoryDb = new GroupMemoryDb(sandbox);
    const cognitiveStore = new CognitiveAssetStore(sandbox, memoryDb);
    const embedder = buildStubEmbedder();
    const cognitiveRag = new CognitiveRagEngine(cognitiveStore, { embedder });
    const chatId = -100777;

    cleanups.push(() => {
      cognitiveStore.closeVault();
      memoryDb.closeAll();
    });

    const created = cognitiveStore.upsertAsset(chatId, {
      assetType: "playbook",
      domain: "general",
      problemArchetype: "Phân tích log lỗi hệ thống và khoanh vùng vùng đỏ trên ảnh chụp",
      title: "Playbook khoanh lỗi trên ảnh chụp màn hình",
      coreMechanism: "Gọi `annotate_image` để khoanh đỏ đúng dòng stacktrace trên ảnh chụp màn hình.",
      domainRules: ["Dùng `annotate_image` để đánh dấu dòng lỗi trên ảnh chụp màn hình."],
      requiredTools: ["annotate_image"],
      lifecycle: "active",
      createdBy: "CausalPlaybook(@huynhnv135)",
    }).asset!;

    // Simulate 2 successful cross-user/same-user cycles
    for (let i = 0; i < 2; i += 1) {
      await cognitiveRag.assembleCognitiveProgram(chatId, "khoanh lỗi trên ảnh chụp màn hình", { userId: 10 });
      cognitiveRag.recordAppliedReply(chatId, 10, `[${created.id}] Đã gọi annotate_image đánh dấu dòng lỗi trên ảnh chụp màn hình.`, ["annotate_image"], { messageId: 80 + i });
      cognitiveRag.recordTurnFeedback(chatId, "helped", 20, {
        nextPrompt: "chuẩn rồi cảm ơn em",
        allowCrossUserFallback: true,
        explicitPositive: true, replyToMessageId: 80 + i,
      });
    }

    const updated = cognitiveStore.getAssetById(chatId, created.id)!;
    expect(updated.helpedCount).toBe(2);
    expect(updated.lifecycle).toBe("active");

    const fakeAi = { generate: vi.fn().mockResolvedValue({ text: "{}" }) };
    const roster = new MemberRosterStore(sandbox);
    const metrics = new MetricsStore();
    const sanitizer = new EgressSanitizer(dir, []);
    const consolidator = new MemoryConsolidator({
      sandbox,
      memoryDb,
      cognitiveStore,
      cognitiveCompiler: new CognitiveAutoCompiler(cognitiveStore, { embedder }),
      memberProfiler: new MemberProfiler(memoryDb, fakeAi, { enabled: false }),
      groupPulseAnalyzer: {
        analyzeGroupPulse: async () => ({
          pulse: null,
          cached: false,
          analytics: { trendLabel: "steady" },
        }),
      } as never,
      memberRoster: roster,
      metricsStore: metrics,
      egressSanitizer: sanitizer,
      ownerIds: new Set([1]),
    });

    // Ensure group appears in memoryDb known groups
    await memoryDb.recordInteraction({
      chatId,
      userId: 10,
      speaker: "@vuta19",
      kind: "qa",
      question: "test",
      answer: "ok",
      tools: [],
    });

    const report = await consolidator.runWeeklyConsolidation({ force: true, sendDigest: false });
    expect(report.groupsProcessed).toBe(1);

    const vaultAssets = cognitiveStore.listAssets("vault", { limit: 20 });
    const promoted = vaultAssets.find((v) => v.title.includes("khoanh lỗi trên ảnh chụp màn hình"));
    expect(promoted).toBeUndefined();
    expect(cognitiveStore.listVaultNominationCandidates(chatId).map(asset => asset.id)).toContain(created.id);
    expect(fs.existsSync(path.join(dir, ".bot", "knowledge_vault.sqlite"))).toBe(true);
  });
});
