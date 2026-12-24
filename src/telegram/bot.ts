import { Bot } from "grammy";
import { AgyBridgeClient } from "../ai/agy-bridge-client.js";
import { CausalSelfImprovementEngine } from "../ai/causal-engine.js";
import { ModelSettings } from "../admin/model-settings.js";
import { ModelSettingsStore } from "../admin/model-settings-store.js";
import { LiveModelProvider } from "../ai/live-model-provider.js";
import { CognitiveAutoCompiler } from "../ai/cognitive-compiler.js";
import { CognitiveRagEngine } from "../ai/cognitive-rag.js";
import { ExperienceReflector } from "../ai/experience-reflector.js";
import { GroupPulseAnalyzer } from "../ai/group-pulse-analyzer.js";
import { ImageGeneratorService } from "../ai/image-generator.js";
import { reviewGeneratedImage } from "../ai/image-review.js";
import { installReplyGuard } from "./reply-guard.js";
import { LocalEmbeddingService } from "../ai/local-embedder.js";
import { LocalFaceIdService } from "../ai/local-face-id.js";
import { LocalMlCoordinator } from "../ai/local-ml-coordinator.js";
import { LocalVoiceTranscriber } from "../ai/local-transcriber.js";
import { MemberProfiler } from "../ai/member-profiler.js";
import { MemoryConsolidator } from "../ai/memory-consolidator.js";
import { ContextualQueryRewriter } from "../ai/query-rewriter.js";
import type { AppConfig } from "../config/env.js";
import { AdminGuard } from "../security/admin-guard.js";
import { AuditLogger } from "../security/audit-logger.js";
import { BotBridgeGuard } from "../security/bot-bridge-guard.js";
import { EgressSanitizer } from "../security/egress-sanitizer.js";
import { MetricsStore } from "../security/metrics-store.js";
import { ProcessWatchdog } from "../security/process-watchdog.js";
import { SandboxFs } from "../security/sandbox-fs.js";
import { AnalyticsEngineDb } from "../storage/analytics-engine-db.js";
import { CausalLearningDb } from "../storage/causal-learning-db.js";
import { CognitiveAssetStore } from "../storage/cognitive-asset-store.js";
import { DatasetExporter } from "../storage/dataset-exporter.js";
import { WorkspaceDiskGc } from "../storage/disk-gc.js";
import { DynamicDomainRegistry } from "../storage/domain-registry.js";
import { EntityGraphStore } from "../storage/entity-graph.js";
import { CollectorPluginRegistry } from "../tools/collector-plugins.js";
import { GlobalFaceStore } from "../storage/face-store.js";
import { GlobalPersonaStore } from "../storage/global-persona-store.js";
import { GroupAnalyticsService } from "../storage/group-analytics.js";
import { GroupMemoryDb } from "../storage/group-memory-db.js";
import { GroupMemoryObserver } from "../storage/group-observer.js";
import { GroupHistorySearch } from "../storage/history-search.js";
import { JobScheduler } from "../storage/job-scheduler.js";
import { GroupSyncService } from "../storage/group-sync-service.js";
import { KnowledgeStore } from "../storage/knowledge-store.js";
import { GroupLedgerStore } from "../storage/ledger-store.js";
import { LessonQueueStore } from "../storage/lesson-queue.js";
import { MediaMemoryStore } from "../storage/media-memory.js";
import { MemberRosterStore } from "../storage/member-roster.js";
import { ActionExecutor } from "./action-executor.js";
import { registerCommands } from "./commands.js";
import { EngagementEngine } from "./engagement-engine.js";
import { ExpressionService } from "./expression-service.js";
import { FaceConsentManager } from "./face-consent.js";
import { MediaLibraryStore } from "./media-library.js";
import { MtprotoReadOnlyObserver } from "./mtproto-observer.js";
import { GroupPublisher } from "./publisher.js";

export interface BotApp {
  bot: Bot;
  sandbox: SandboxFs;
  store: KnowledgeStore;
  memoryDb: GroupMemoryDb;
  analyticsDb: AnalyticsEngineDb;
  experienceReflector: ExperienceReflector;
  cognitiveStore: CognitiveAssetStore;
  cognitiveRag: CognitiveRagEngine;
  cognitiveCompiler: CognitiveAutoCompiler;
  domainRegistry: DynamicDomainRegistry;
  collectorPlugins: CollectorPluginRegistry;
  causalDb: CausalLearningDb;
  causalEngine: CausalSelfImprovementEngine;
  localEmbedder: LocalEmbeddingService;
  localTranscriber: LocalVoiceTranscriber;
  localFaceId: LocalFaceIdService;
  mlCoordinator: LocalMlCoordinator;
  diskGc: WorkspaceDiskGc;
  metricsStore: MetricsStore;
  processWatchdog: ProcessWatchdog;
  faceStore: GlobalFaceStore;
  memberProfiler: MemberProfiler;
  groupPulseAnalyzer: GroupPulseAnalyzer;
  memoryConsolidator: MemoryConsolidator;
  memberRoster: MemberRosterStore;
  observer: GroupMemoryObserver;
  jobScheduler: JobScheduler;
  aiProvider: LiveModelProvider;
  modelSettings: ModelSettings;
  botBridgeGuard: BotBridgeGuard;
  mtprotoObserver: MtprotoReadOnlyObserver | null;
}

export async function createBotApp(config: AppConfig): Promise<BotApp> {
  const sandbox = new SandboxFs(config.sandboxRoot, config.maxTextFileBytes);
  await sandbox.ensureRoot();

  const audit = new AuditLogger(sandbox);
  const egressSanitizer = EgressSanitizer.fromAppConfig(config, sandbox.rootDir);
  const adminGuard = new AdminGuard({
    ownerIds: config.ownerTelegramIds,
    allowedGroupIds: config.allowedGroupIds,
    disabledGroupIds: config.disabledGroupIds,
    cacheTtlMs: config.adminCacheTtlMs,
    memberCooldownMs: config.memberCooldownMs,
    requireBotAdminToPublish: config.requireBotAdminToPublish,
  });
  const isChatEnabled = (chatId: number): boolean => chatId >= 0 || adminGuard.isGroupAllowed(chatId);
  const memoryDb = new GroupMemoryDb(sandbox, { isGroupAllowed: isChatEnabled });
  const store = new KnowledgeStore(sandbox, {
    filterHistoricalEvidence: (chatId, text) => memoryDb.filterHistoricalEvidence(chatId, text),
  });
  await store.init();

  const aiProvider = new LiveModelProvider({
    provider: config.aiCliProvider,
    model: config.aiCliModel,
    geminiApiKey: config.geminiApiKey,
    binOverride: config.aiCliBin,
    timeoutMs: config.aiCliTimeoutMs,
    workingDir: sandbox.rootDir,
    tierRouting: {
      fast: config.aiFastProvider,
      balanced: config.aiBalancedProvider,
      reasoning: config.aiReasoningProvider,
    },
    primaryChat:
      config.aiCliProvider === "openai-compatible" && config.openaiApiKey
        ? {
            baseUrl: config.openaiBaseUrl,
            apiKey: config.openaiApiKey,
            model: config.openaiChatModel,
          }
        : undefined,
    agyBridge:
      config.aiCliProvider === "agy-bridge"
        ? {
            baseUrl: config.agyBridgeUrl,
            token: config.agyBridgeToken,
          }
        : undefined,
    failoverChat:
      config.aiFailoverEnabled && config.openaiApiKey
        ? {
            enabled: true,
            baseUrl: config.openaiBaseUrl,
            apiKey: config.openaiApiKey,
            model: config.openaiChatModel,
          }
        : undefined,
  });

  const startupFailover = aiProvider.hasFailoverProvider;
  const modelSettings = new ModelSettings(config, aiProvider, new ModelSettingsStore(sandbox), audit);
  await modelSettings.restore();

  const observer = new GroupMemoryObserver(sandbox, store, aiProvider, {
    isGroupAllowed: isChatEnabled,
    enabled: config.autoSummaryEnabled,
    minMessages: config.autoSummaryMinMessages,
    intervalMs: config.autoSummaryIntervalMs,
    compactMaxChars: config.memoryCompactMaxChars,
  });

  const botBridgeGuard = new BotBridgeGuard({
    mode: config.botObserverMode,
    watchedBotUsernames: config.watchedBotUsernames,
    maxConsecutiveBotReplies: config.maxConsecutiveBotReplies,
    botCooldownMs: config.botToBotCooldownMs,
  });

  const imageBridgeClient =
    config.imageGenProvider === "agy-bridge"
      ? aiProvider.getBridgeClient() ??
        new AgyBridgeClient({
          baseUrl: config.agyBridgeUrl,
          token: config.agyBridgeToken,
          timeoutMs: config.aiCliTimeoutMs,
        })
      : undefined;

  const imageGenerator = new ImageGeneratorService(sandbox, {
    provider: config.imageGenProvider,
    review: (buffer, request) => reviewGeneratedImage(aiProvider, buffer, request),
    agyRunner: config.aiCliProvider === "agy" ? aiProvider : undefined,
    agyBridgeClient: imageBridgeClient,
    openaiBaseUrl: config.openaiBaseUrl,
    openaiApiKey: config.openaiApiKey,
    openaiModel: config.openaiImageModel,
    openaiQuality: config.openaiImageQuality,
  });
  const publisher = new GroupPublisher(sandbox, adminGuard);
  const mediaLibrary = new MediaLibraryStore(sandbox, config.defaultStickerPacks);
  const memberRoster = new MemberRosterStore(sandbox);
  const jobScheduler = new JobScheduler(sandbox, { isChatEnabled });
  const mlCoordinator = new LocalMlCoordinator({ maxLoadedModels: 2, maxRamMb: 900 });
  const diskGc = new WorkspaceDiskGc(sandbox.rootDir, {
    outputsMaxAgeDays: 7,
    uploadsMaxAgeDays: 7,
    generatedMaxAgeDays: 30,
  });
  const localEmbedder = new LocalEmbeddingService({ coordinator: mlCoordinator });
  const localTranscriber = new LocalVoiceTranscriber({
    modelId: config.localWhisperModel,
    coordinator: mlCoordinator,
  });
  const localFaceId = new LocalFaceIdService({
    modelPack: config.localFaceModel,
    coordinator: mlCoordinator,
  });
  const faceStore = new GlobalFaceStore(sandbox, ".bot/faces.sqlite", config.localFaceModel);
  const globalPersona = new GlobalPersonaStore(sandbox);
  const faceConsent = new FaceConsentManager(config.ownerTelegramIds);
  const entityGraph = new EntityGraphStore(memoryDb);
  const mediaMemory = new MediaMemoryStore(memoryDb);
  const lessonQueue = new LessonQueueStore(memoryDb);
  const analyticsDb = new AnalyticsEngineDb(memoryDb);
  const experienceReflector = new ExperienceReflector(analyticsDb, {
    lessonQueue,
    ai: aiProvider,
  });
  const domainRegistry = new DynamicDomainRegistry(sandbox, memoryDb);
  const collectorPlugins = new CollectorPluginRegistry();
  const cognitiveStore = new CognitiveAssetStore(sandbox, memoryDb);
  const cognitiveRag = new CognitiveRagEngine(cognitiveStore, {
    embedder: localEmbedder,
  });
  const cognitiveCompiler = new CognitiveAutoCompiler(cognitiveStore, {
    domainRegistry,
    ai: aiProvider,
    embedder: localEmbedder,
    maxCompilesPerHour: 6,
  });
  const causalDb = new CausalLearningDb(memoryDb);
  const causalEngine = new CausalSelfImprovementEngine(causalDb, domainRegistry, {
    cognitiveStore,
    embedder: localEmbedder,
    ai: aiProvider,
  });
  const queryRewriter = new ContextualQueryRewriter(aiProvider, {
    preferFastProxy: startupFailover,
  });
  const memberProfiler = new MemberProfiler(memoryDb, aiProvider, {
    embedder: localEmbedder,
    globalPersona,
  });
  const groupAnalytics = new GroupAnalyticsService(memoryDb, memberRoster, sandbox);
  const groupPulseAnalyzer = new GroupPulseAnalyzer(
    sandbox,
    memoryDb,
    groupAnalytics,
    aiProvider,
    { preferFastProxy: startupFailover, embedder: localEmbedder },
  );
  const datasetExporter = new DatasetExporter(sandbox, memoryDb);
  const historySearch = new GroupHistorySearch(sandbox, memoryDb, localEmbedder);
  const ledgerStore = new GroupLedgerStore(sandbox);
  const metricsStore = new MetricsStore(sandbox, egressSanitizer);
  const expressionService = new ExpressionService(sandbox, mediaLibrary, imageGenerator, {
    reactionCooldownMs: config.expressReactionCooldownMs,
    giphyApiKey: config.giphyApiKey,
    tenorApiKey: config.tenorApiKey,
  });
  const engagementEngine = new EngagementEngine(aiProvider, {
    preferFastProxy: startupFailover,
  });
  const actionExecutor = new ActionExecutor(
    sandbox,
    store,
    publisher,
    audit,
    imageGenerator,
    expressionService,
    jobScheduler,
    historySearch,
    ledgerStore,
    memoryDb,
    memberRoster,
    groupPulseAnalyzer,
    localEmbedder,
    localFaceId,
    faceStore,
    faceConsent,
    entityGraph,
    mediaMemory,
  );
  actionExecutor.setAnalyticsEngine(analyticsDb, experienceReflector);
  actionExecutor.setCognitiveStore(cognitiveStore);
  actionExecutor.setDynamicDomainAndCausalEngine(domainRegistry, collectorPlugins, causalEngine);

  const bot = new Bot(config.telegramBotToken);
  installReplyGuard(bot, memoryDb, memberRoster);
  // Drop disabled chats before commands, roster updates, transcripts, or AI work.
  bot.use(async (ctx, next) => {
    if (ctx.chat && !isChatEnabled(ctx.chat.id)) return;
    await aiProvider.withCurrentRoute(next);
  });

  const sendSafeOwnerDm = async (ownerId: number, text: string): Promise<void> => {
    const clean = egressSanitizer.sanitize(text, { stripInternalBotPaths: true });
    const maxLen = 3900;
    for (let offset = 0; offset < clean.length; offset += maxLen) {
      await bot.api.sendMessage(ownerId, clean.slice(offset, offset + maxLen));
    }
  };

  const memoryConsolidator = new MemoryConsolidator({
    sandbox,
    memoryDb,
    cognitiveStore,
    cognitiveCompiler,
    memberProfiler,
    groupPulseAnalyzer,
    memberRoster,
    metricsStore,
    egressSanitizer,
    ownerIds: config.ownerTelegramIds,
    sendOwnerDm: sendSafeOwnerDm,
  });

  let mtprotoObserverRef: MtprotoReadOnlyObserver | null = null;

  const groupSyncService = new GroupSyncService({
    mediaMemory,
    sandbox,
    memoryDb,
    getMtproto: () => mtprotoObserverRef,
    maxMediaFileMb: config.maxMediaDownloadMb,
  });

  const syncTelegramHistory = async (
    chatId: number,
    options?: { hoursBack?: number | undefined; limit?: number | undefined },
  ): Promise<{
    hoursBack: number;
    fetched: number;
    imported: number;
    skipped: number;
    highlights: string[];
  }> => {
    const res = await groupSyncService.syncGroupHistory(chatId, {
      mode: "recent",
      hoursBack: options?.hoursBack,
      limit: options?.limit,
    });
    return {
      hoursBack: res.hoursBack ?? 48,
      fetched: res.fetched,
      imported: res.imported,
      skipped: res.skipped,
      highlights: res.highlights,
    };
  };

  actionExecutor.setTelegramHistorySync(syncTelegramHistory);
  actionExecutor.setGroupMediaDownload(async (chatId, options) => {
    return groupSyncService.downloadGroupMediaBatch(chatId, {
      mediaFilter: options?.mediaFilter ?? "all",
      limit: options?.limit ?? 100,
      resume: options?.resume ?? false,
    });
  });

  const processWatchdog = new ProcessWatchdog({
    sandboxRoot: sandbox.rootDir,
    mlCoordinator,
    metricsStore,
    onBeforeBackup: () => {
      memoryDb.checkpointAll("PASSIVE");
    },
    getMtprotoRunning: () => Boolean(mtprotoObserverRef?.isRunning),
    getAcpWarm: () => aiProvider.getActiveWorkerCount() > 0,
    getProxyCircuitState: () => aiProvider.getCircuitBreakerStatus().state,
    sendOwnerDm: async (ownerId, text) => {
      await bot.api.sendMessage(ownerId, text);
    },
    ownerIds: config.ownerTelegramIds,
    heartbeatIntervalMs: 30_000,
    maxRssMb: 1400,
    backupHourVn: 3,
    backupRetentionDays: 7,
  });

  const controller = registerCommands(bot, {
    ...(config.mtprotoEnabled && config.telegramApiId && config.telegramApiHash && config.telegramSessionString ? {
      readApprovedAvatar: async (chatId: number, userId: number, signal: AbortSignal, messageId?: number) =>
        mtprotoObserverRef?.readMemberAvatar(userId, {
          account: "bot", chatId, ...(messageId !== undefined ? { messageId } : { resolveSender: true }),
        }, signal) ?? null,
    } : {}),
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
    localEmbedder,
    localTranscriber,
    localFaceId,
    mlCoordinator,
    diskGc,
    processWatchdog,
    globalPersona,
    getMtprotoRunning: () => Boolean(mtprotoObserverRef?.isRunning),
    fetchRecentGroupPhotos: async (chatId, limit) => {
      if (!mtprotoObserverRef) {
        throw new Error("MTProto Observer chưa được cấu hình.");
      }
      return mtprotoObserverRef.fetchRecentGroupPhotos(chatId, limit);
    },
    faceStore,
    faceConsent,
    entityGraph,
    mediaMemory,
    lessonQueue,
    analyticsDb,
    experienceReflector,
    cognitiveStore,
    cognitiveRag,
    cognitiveCompiler,
    domainRegistry,
    collectorPlugins,
    causalDb,
    causalEngine,
    syncTelegramHistory,
    groupSyncService,
    downloadMtprotoMedia: (chatId, messageId) =>
      mtprotoObserverRef
        ? mtprotoObserverRef.downloadGroupMessageMedia(chatId, messageId)
        : Promise.resolve(null),
    queryRewriter,
    memberProfiler,
    groupPulseAnalyzer,
    memoryConsolidator,
    datasetExporter,
    aiProvider,
    imageGenerator,
    mediaLibrary,
    expressionService,
    engagementEngine,
    publisher,
    actionExecutor,
  });

  jobScheduler.setExecutor(controller.runScheduledJob);

  const mtprotoObserver =
    config.mtprotoEnabled &&
    config.telegramApiId &&
    config.telegramApiHash &&
    config.telegramSessionString
      ? new MtprotoReadOnlyObserver({
          apiId: config.telegramApiId,
          apiHash: config.telegramApiHash,
          sessionString: config.telegramSessionString,
          guard: botBridgeGuard,
          isGroupAllowed: (chatId) => adminGuard.isGroupAllowed(chatId),
          onExternalBotMessage: controller.handleExternalBotMessage,
          archive: config.accountArchive?.enabled ? { sandbox, config: config.accountArchive } : undefined,
        })
      : null;

  mtprotoObserverRef = mtprotoObserver;
  if (mtprotoObserver) {
    actionExecutor.setMtprotoPhotoDownloader((chatId, messageId) =>
      mtprotoObserver.downloadGroupMessagePhoto(chatId, messageId),
    );
  }

  bot.catch((err) => {
    metricsStore.recordSoftError("bot_catch", err.error);
    console.error(`[Bot Error] update=${err.ctx.update.update_id}:`, err.error);
  });

  return {
    bot,
    sandbox,
    store,
    memoryDb,
    analyticsDb,
    experienceReflector,
    cognitiveStore,
    cognitiveRag,
    cognitiveCompiler,
    domainRegistry,
    collectorPlugins,
    causalDb,
    causalEngine,
    localEmbedder,
    localTranscriber,
    localFaceId,
    mlCoordinator,
    diskGc,
    metricsStore,
    processWatchdog,
    faceStore,
    memberProfiler,
    groupPulseAnalyzer,
    memoryConsolidator,
    memberRoster,
    observer,
    jobScheduler,
    aiProvider,
    modelSettings,
    botBridgeGuard,
    mtprotoObserver,
  };
}
