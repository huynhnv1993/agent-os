import { InputFile } from "grammy";
import { isFocusedImageEdit } from "../ai/image-focus.js";
import { ImageReviewError } from "../ai/image-review.js";
import { OperationHttpError } from "../ai/operation-capability.js";
import { requiresExplicitUserIntent, type AiAction } from "../ai/action-schema.js";
import { ADMIN_ONLY_ACTIONS } from "../ai/action-policy.js";
import { describeTools, discoverTools } from "../ai/tool-discovery.js";
import type { OperationCapability } from "../ai/operation-capability.js";
import { handleMediaRetrievalAction } from "./actions/media-retrieval-actions.js";
import { handleMediaPublishAction } from "./actions/media-publish-action.js";
import { handleMessageAction } from "./actions/message-actions.js";
import { createMediaTaskState } from "../ai/media-request.js";
import type { CausalSelfImprovementEngine } from "../ai/causal-engine.js";
import type { ExperienceReflector } from "../ai/experience-reflector.js";
import type { GroupPulseAnalyzer } from "../ai/group-pulse-analyzer.js";
import type { PollinationsImageGenerator } from "../ai/image-generator.js";
import type { TextEmbedder } from "../ai/local-embedder.js";
import type { FaceIdEngine } from "../ai/local-face-id.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { AnalyticsEngineDb } from "../storage/analytics-engine-db.js";
import type { CognitiveAssetStore } from "../storage/cognitive-asset-store.js";
import type { DynamicDomainRegistry } from "../storage/domain-registry.js";
import type { EntityGraphStore } from "../storage/entity-graph.js";
import type { CollectorPluginRegistry } from "../tools/collector-plugins.js";
import type { GlobalFaceStore } from "../storage/face-store.js";
import type { GroupMemoryDb } from "../storage/group-memory-db.js";
import type { GroupHistorySearch } from "../storage/history-search.js";
import { describeJobSchedule, type JobScheduler } from "../storage/job-scheduler.js";
import { computeMuteUntilMs, type KnowledgeStore } from "../storage/knowledge-store.js";
import type { GroupLedgerStore } from "../storage/ledger-store.js";
import type { MediaMemoryStore } from "../storage/media-memory.js";
import type { MemberRosterStore } from "../storage/member-roster.js";
import { handleAnalyticsAction } from "./actions/analytics-actions.js";
import { handleCognitiveAction } from "./actions/cognitive-actions.js";
import { handleFaceAction } from "./actions/face-actions.js";
import { handleImageAnnotateAction } from "./actions/image-annotate-action.js";
import { handleIntelligenceAction } from "./actions/intelligence-actions.js";
import { handleSearchPhotosAction } from "./actions/photo-search-action.js";
import { ForgeToolStore } from "../forge/forge-store.js";
import type {
  ActionExecutionContext,
  ActionExecutionSummary,
  ActionHandlerDeps,
  ActionObservation,
} from "./actions/types.js";
import type { ExpressionService } from "./expression-service.js";
import type { FaceConsentManager } from "./face-consent.js";
import type { GroupPublisher } from "./publisher.js";

export type { ActionExecutionContext, ActionExecutionSummary, ActionObservation };

export class ActionExecutor {
  private readonly sandbox: SandboxFs;
  private readonly store: KnowledgeStore;
  private readonly publisher: GroupPublisher;
  private readonly audit: AuditLogger;
  private readonly imageGenerator: PollinationsImageGenerator | undefined;
  private readonly expressionService: ExpressionService | undefined;
  private readonly jobScheduler: JobScheduler | undefined;
  private readonly historySearch: GroupHistorySearch | undefined;
  private readonly ledgerStore: GroupLedgerStore | undefined;
  private readonly memoryDb: GroupMemoryDb | undefined;
  private readonly memberRoster: MemberRosterStore | undefined;
  private readonly groupPulseAnalyzer: GroupPulseAnalyzer | undefined;
  private readonly embedder: TextEmbedder | undefined;
  private readonly faceIdEngine: FaceIdEngine | undefined;
  private readonly faceStore: GlobalFaceStore | undefined;
  private readonly faceConsent: FaceConsentManager | undefined;
  private readonly entityGraph: EntityGraphStore | undefined;
  private readonly mediaMemory: MediaMemoryStore | undefined;
  private analyticsDb: AnalyticsEngineDb | undefined;
  private experienceReflector: ExperienceReflector | undefined;
  private cognitiveStore: CognitiveAssetStore | undefined;
  private domainRegistry: DynamicDomainRegistry | undefined;
  private collectorPlugins: CollectorPluginRegistry | undefined;
  private causalEngine: CausalSelfImprovementEngine | undefined;
  private downloadMtprotoPhotoFn: ((chatId: number, messageId: number) => Promise<Buffer | null>) | undefined;
  private syncTelegramHistoryFn: ActionHandlerDeps["syncTelegramHistory"];
  private downloadGroupMediaFn: ActionHandlerDeps["downloadGroupMedia"];

  constructor(
    sandbox: SandboxFs,
    store: KnowledgeStore,
    publisher: GroupPublisher,
    audit: AuditLogger,
    imageGenerator?: PollinationsImageGenerator,
    expressionService?: ExpressionService,
    jobScheduler?: JobScheduler,
    historySearch?: GroupHistorySearch,
    ledgerStore?: GroupLedgerStore,
    memoryDb?: GroupMemoryDb,
    memberRoster?: MemberRosterStore,
    groupPulseAnalyzer?: GroupPulseAnalyzer,
    embedder?: TextEmbedder,
    faceIdEngine?: FaceIdEngine,
    faceStore?: GlobalFaceStore,
    faceConsent?: FaceConsentManager,
    entityGraph?: EntityGraphStore,
    mediaMemory?: MediaMemoryStore,
  ) {
    this.sandbox = sandbox;
    this.store = store;
    this.publisher = publisher;
    this.audit = audit;
    this.imageGenerator = imageGenerator;
    this.expressionService = expressionService;
    this.jobScheduler = jobScheduler;
    this.historySearch = historySearch;
    this.ledgerStore = ledgerStore;
    this.memoryDb = memoryDb;
    this.memberRoster = memberRoster;
    this.groupPulseAnalyzer = groupPulseAnalyzer;
    this.embedder = embedder;
    this.faceIdEngine = faceIdEngine;
    this.faceStore = faceStore;
    this.faceConsent = faceConsent;
    this.entityGraph = entityGraph;
    this.mediaMemory = mediaMemory;
  }

  public setMtprotoPhotoDownloader(
    fn: ((chatId: number, messageId: number) => Promise<Buffer | null>) | undefined,
  ): void {
    this.downloadMtprotoPhotoFn = fn;
  }

  public getOperationCapabilities(): OperationCapability[] {
    const observed = this.imageGenerator?.getOperationCapabilities?.();
    if (observed) return observed;
    return ["generate_photo", "edit_photo"].map(operation => ({
      operation, status: this.imageGenerator ? "unknown" : "unconfigured",
      checkedAt: this.imageGenerator ? null : new Date().toISOString(), expiresAt: null,
      evidence: this.imageGenerator ? "not_checked" : "configuration_missing",
    }));
  }

  public setAnalyticsEngine(
    analyticsDb: AnalyticsEngineDb | undefined,
    experienceReflector: ExperienceReflector | undefined,
  ): void {
    this.analyticsDb = analyticsDb;
    this.experienceReflector = experienceReflector;
  }

  public setCognitiveStore(cognitiveStore: CognitiveAssetStore | undefined): void {
    this.cognitiveStore = cognitiveStore;
  }

  public setDynamicDomainAndCausalEngine(
    domainRegistry: DynamicDomainRegistry | undefined,
    collectorPlugins: CollectorPluginRegistry | undefined,
    causalEngine: CausalSelfImprovementEngine | undefined,
  ): void {
    this.domainRegistry = domainRegistry;
    this.collectorPlugins = collectorPlugins;
    this.causalEngine = causalEngine;
  }

  public setTelegramHistorySync(fn: ActionHandlerDeps["syncTelegramHistory"]): void {
    this.syncTelegramHistoryFn = fn;
  }

  public setGroupMediaDownload(fn: ActionHandlerDeps["downloadGroupMedia"]): void {
    this.downloadGroupMediaFn = fn;
  }

  private getHandlerDeps(): ActionHandlerDeps {
    return {
      sandbox: this.sandbox,
      store: this.store,
      publisher: this.publisher,
      audit: this.audit,
      imageGenerator: this.imageGenerator,
      expressionService: this.expressionService,
      jobScheduler: this.jobScheduler,
      historySearch: this.historySearch,
      ledgerStore: this.ledgerStore,
      memoryDb: this.memoryDb,
      memberRoster: this.memberRoster,
      groupPulseAnalyzer: this.groupPulseAnalyzer,
      embedder: this.embedder,
      faceIdEngine: this.faceIdEngine,
      faceStore: this.faceStore,
      faceConsent: this.faceConsent,
      entityGraph: this.entityGraph,
      mediaMemory: this.mediaMemory,
      analyticsDb: this.analyticsDb,
      experienceReflector: this.experienceReflector,
      cognitiveStore: this.cognitiveStore,
      domainRegistry: this.domainRegistry,
      collectorPlugins: this.collectorPlugins,
      causalEngine: this.causalEngine,
      downloadMtprotoPhoto: this.downloadMtprotoPhotoFn,
      syncTelegramHistory: this.syncTelegramHistoryFn,
      downloadGroupMedia: this.downloadGroupMediaFn,
    };
  }

  public async executeAll(
    actions: AiAction[],
    execCtx: ActionExecutionContext,
  ): Promise<ActionExecutionSummary> {
    const lines: string[] = [];
    const observations: ActionObservation[] = [];
    const executedTools: string[] = [];
    execCtx.mediaTask ??= createMediaTaskState();
    const isAdmin = execCtx.role === "admin" || execCtx.role === "owner";

    if (execCtx.allowedActions) {
      const allowed = new Set(execCtx.allowedActions);
      const permitted: AiAction[] = [];
      for (const action of actions) {
        const inScope = allowed.has(action.type);
        const intentApproved = !requiresExplicitUserIntent(action) || execCtx.authorizedActions?.includes(action);
        if (inScope && intentApproved) {
          permitted.push(action);
          continue;
        }
        await this.audit.log({
          chatId: execCtx.chatId,
          userId: execCtx.userId,
          role: execCtx.role,
          action: `ai:${action.type}`,
          status: "denied",
          detail: inScope ? "Explicit user intent not authorized" : "Action outside the current request scope",
        });
        observations.push({
          tool: action.type,
          status: "denied",
          output: "Không thực hiện hành động này vì chưa được cho phép bởi yêu cầu hiện tại. Hãy dùng kết quả đã có để trả lời đúng yêu cầu; không được báo đã thực hiện hành động bị từ chối.",
        });
      }
      actions = permitted;
    }

    const attempts = execCtx.attemptedActionKeys ?? new Set<string>();
    actions = actions.filter((action) => {
      const key = JSON.stringify(action);
      if (attempts.has(key)) {
        observations.push({ tool: action.type, status: "denied", output: "Hành động giống hệt đã được thử trong lượt này; không thực thi lặp. Dùng kết quả trước hoặc thay đổi truy vấn theo dữ kiện mới." });
        return false;
      }
      attempts.add(key);
      return true;
    });

    // v16 Latency Optimization [L-3]: Concurrent Read-Only Tool Batching (max concurrency = 3)
    // Runs consecutive read-only observation tools in parallel via Promise.all while keeping
    // all mutating / messaging actions strictly serial and deterministic!
    const CONCURRENT_READ_ONLY = new Set<AiAction["type"]>([
      "web_search",
      "fetch_url",
      "search_history",
      "discover_tools",
      "search_cognitive_assets",
      "analyze_domain",
      "inspect_member",
      "inspect_group",
      "list_decisions",
      "show_ledger",
      "list_dir",
      "read_file",
    ]);

    let idx = 0;
    while (idx < actions.length) {
      const current = actions[idx]!;
      if (CONCURRENT_READ_ONLY.has(current.type)) {
        const batch: AiAction[] = [];
        while (idx < actions.length && batch.length < 3 && CONCURRENT_READ_ONLY.has(actions[idx]!.type)) {
          batch.push(actions[idx]!);
          idx += 1;
        }
        if (batch.length > 1) {
          const batchResults = await Promise.all(
            batch.map(async (act) => {
              const subLines: string[] = [];
              const subObs: ActionObservation[] = [];
              await this.executeSingleAction(act, execCtx, isAdmin, subLines, subObs);
              return { type: act.type, subLines, subObs };
            }),
          );
          for (const res of batchResults) {
            executedTools.push(res.type);
            lines.push(...res.subLines);
            observations.push(...res.subObs);
          }
          continue;
        }
        executedTools.push(current.type);
        await this.executeSingleAction(current, execCtx, isAdmin, lines, observations);
        continue;
      }

      executedTools.push(current.type);
      await this.executeSingleAction(current, execCtx, isAdmin, lines, observations);
      idx += 1;
    }

    const results: ActionExecutionSummary["results"] = [
      ...observations.map((o) => ({ tool: o.tool, status: o.status ?? "unknown" as const })),
      ...executedTools.filter((tool) => !observations.some((o) => o.tool === tool)).map((tool) => ({ tool, status: "unknown" as const })),
    ];
    return { lines, observations, executedTools, results, operationCapabilities: this.getOperationCapabilities() };
  }

  private async executeSingleAction(
    action: AiAction,
    execCtx: ActionExecutionContext,
    isAdmin: boolean,
    lines: string[],
    observations: ActionObservation[],
  ): Promise<void> {
    if (execCtx.deadlineMs !== undefined && Date.now() >= execCtx.deadlineMs) {
      observations.push({ tool: action.type, status: "denied", output: "Hết ngân sách thời gian; hành động này chưa được bắt đầu." });
      return;
    }
    if (ADMIN_ONLY_ACTIONS.has(action.type) && !isAdmin) {
      await this.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: `ai:${action.type}`,
        status: "denied",
        detail: "Non-admin attempted admin-only action",
      });
      lines.push(`⛔ Hành động \`${action.type}\` chỉ dành cho Admin nhóm.`);
      observations.push({ tool: action.type, status: "denied", output: "Hành động chỉ dành cho Admin nhóm." });
      return;
    }

    if (action.type === "delete_rule" && ((!execCtx.isGroupChat && execCtx.role !== "owner")
      || !execCtx.authorizedActions?.includes(action))) {
      await this.audit.log({ chatId: execCtx.chatId, userId: execCtx.userId, role: execCtx.role,
        action: "ai:delete_rule", status: "denied", detail: "Rule deletion requires exact explicit intent and owner permission for global scope" });
      observations.push({ tool: action.type, status: "denied", output: "Chưa có quyền và yêu cầu tường minh phù hợp để xóa rule trong phạm vi này." });
      return;
    }

    try {
      const request = execCtx.mediaTask?.request;
      const constrainedMedia = request && (request.input.outputKind === "face" || request.subjectUserIds.length > 0 || request.unresolved.length > 0 || request.senderUserId !== undefined || request.excludedSenderUserIds.length > 0);
      const editsEstablishedOutput = action.type === "edit_photo" && isFocusedImageEdit(action.source, execCtx.focusedImage, request);
      if (constrainedMedia && !editsEstablishedOutput && ["post_photo", "post_video", "post_file", "generate_photo", "edit_photo", "crop_face", "annotate_faces", "annotate_image"].includes(action.type)) {
        observations.push({ tool: action.type, status: "partial", output: "Yêu cầu media đang có điều kiện chủ thể/đầu ra. Dùng publish_media với artifactId đã tìm để kiểm tra trước khi gửi; không gửi qua đường dẫn tùy ý." });
        return;
      }
      switch (action.type) {
          case "get_group_members":
          case "send_messages": {
            await handleMessageAction(action, execCtx, this.getHandlerDeps(), { lines, observations, isAdmin });
            break;
          }
          case "publish_media": {
            await handleMediaPublishAction(action, execCtx, this.getHandlerDeps(), { lines, observations, isAdmin });
            break;
          }
          case "discover_tools": {
            const availableActions = discoverTools(action.names, isAdmin);
            observations.push({ tool: action.type, status: availableActions.length ? "success" : "denied", availableActions,
              output: availableActions.length ? describeTools(availableActions, this.getOperationCapabilities()) : "Không có công cụ hợp lệ được phép mở." });
            break;
          }
          case "find_media":
          case "load_media": {
            const loadedPaths = observations.flatMap((observation) => observation.image ? [observation.image.relativePath] : []);
            await handleMediaRetrievalAction(action, { ...execCtx, viewedImagePaths: [...(execCtx.viewedImagePaths ?? []), ...loadedPaths] }, this.getHandlerDeps(), { lines, observations, isAdmin });
            break;
          }
          case "add_rule": {
            const target = execCtx.isGroupChat
              ? `.bot/groups/${String(execCtx.chatId).replace("-", "m")}/RULES.md`
              : ".bot/RULES.md";
            if (execCtx.isGroupChat) {
              await this.store.addGroupRule(execCtx.chatId, action.content, execCtx.displayName);
            } else {
              await this.store.addRule(action.content, execCtx.displayName);
            }
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:add_rule",
              target,
              status: "allowed",
            });
            lines.push(
              execCtx.isGroupChat
                ? "✅ Đã lưu rule riêng của nhóm này vào RULES.md."
                : "✅ Đã lưu rule mẫu Global vào .bot/RULES.md.",
            );
            break;
          }

          case "delete_rule": {
            const target = execCtx.isGroupChat
              ? `.bot/groups/${String(execCtx.chatId).replace("-", "m")}/RULES.md`
              : ".bot/RULES.md";
            const res = execCtx.isGroupChat
              ? await this.store.deleteGroupRule(execCtx.chatId, action.match)
              : await this.store.deleteRule(action.match);
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:delete_rule",
              target,
              status: "allowed",
              detail: `match=${action.match} removed=${res.removed.length}`,
            });
            lines.push(
              res.removed.length > 0
                ? `🗑️ Đã xóa ${res.removed.length} rule khớp "${action.match}" khỏi ${target}.`
                : `ℹ️ Không tìm thấy rule nào khớp "${action.match}" trong ${target}.`,
            );
            observations.push({ tool: action.type, status: res.removed.length > 0 ? "success" : "partial",
              output: res.removed.length > 0 ? `Đã xóa ${res.removed.length} rule khớp yêu cầu.` : "Không có rule khớp yêu cầu; chưa xóa rule nào." });
            break;
          }

          case "add_memory": {
            const target = execCtx.isGroupChat
              ? `.bot/groups/${String(execCtx.chatId).replace("-", "m")}/MEMORY.md`
              : ".bot/MEMORY.md";
            if (execCtx.isGroupChat) {
              await this.store.addGroupMemory(execCtx.chatId, action.content, execCtx.displayName);
            } else {
              await this.store.addMemory(action.content, execCtx.displayName);
            }
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:add_memory",
              target,
              status: "allowed",
            });
            lines.push(
              execCtx.isGroupChat
                ? "🧠 Đã lưu bộ nhớ riêng của nhóm này vào MEMORY.md."
                : "🧠 Đã lưu bộ nhớ Global vào .bot/MEMORY.md.",
            );
            break;
          }

          case "set_group_alias": {
            if (!execCtx.isGroupChat) {
              lines.push("⚠️ Biệt danh chung chỉ áp dụng trong nhóm chat. Trong DM hãy dùng set_bot_alias.");
              break;
            }
            const aliases = await this.store.addGroupAlias(
              execCtx.chatId,
              action.alias,
              execCtx.displayName,
            );
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:set_group_alias",
              target: `group:${execCtx.chatId}`,
              status: "allowed",
              detail: action.alias,
            });
            lines.push(
              `🏷️ Đã lưu biệt danh CHUNG "${action.alias}" cho cả nhóm (hiện có: ${aliases.join(", ")}).`,
            );
            break;
          }

          case "mute_group": {
            if (!execCtx.isGroupChat) {
              lines.push("⚠️ Chế độ im lặng (/mute) chỉ áp dụng trong nhóm chat.");
              break;
            }
            const timing = computeMuteUntilMs({
              durationMinutes: action.durationMinutes,
              untilTimeVn: action.untilTimeVn,
            });
            const state = await this.store.setGroupMute(execCtx.chatId, {
              mutedUntilMs: timing.mutedUntilMs,
              untilLabel: timing.untilLabel,
              reason: action.reason,
              mutedBy: execCtx.displayName,
            });
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:mute_group",
              target: `group:${execCtx.chatId}`,
              status: "allowed",
              detail: state.untilLabel,
            });
            const untilPhrase =
              state.mutedUntilMs === null ? state.untilLabel : `đến ${state.untilLabel}`;
            lines.push(
              `🔇 Đã bật chế độ im lặng cứng ${untilPhrase}. Trong lúc này bot sẽ không trả lời bất kỳ ai cho đến hết giờ hoặc khi Admin/Owner ra lệnh mở lại (/unmute hoặc nhắn cho phép nói lại).`,
            );
            break;
          }

          case "unmute_group": {
            if (!execCtx.isGroupChat) {
              lines.push("⚠️ Chế độ /unmute chỉ áp dụng trong nhóm chat.");
              break;
            }
            await this.store.clearGroupMute(execCtx.chatId);
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:unmute_group",
              target: `group:${execCtx.chatId}`,
              status: "allowed",
            });
            lines.push("🔊 Đã mở khoá chế độ im lặng cho nhóm này!");
            break;
          }

          case "set_chat_mode": {
            if (!execCtx.isGroupChat) {
              lines.push("⚠️ Chế độ tương tác nhóm (/chatmode) chỉ áp dụng trong nhóm chat.");
              break;
            }
            const changes: string[] = [];
            if (action.mode) {
              const updated = await this.store.setGroupChatMode(
                execCtx.chatId,
                action.mode,
                execCtx.displayName,
              );
              changes.push(`chế độ = ${updated}`);
            }
            if (action.limitPer30Min !== undefined) {
              const nextLimit = action.limitPer30Min === "default" ? null : action.limitPer30Min;
              const savedLimit = await this.store.setGroupChatModeLimit(
                execCtx.chatId,
                nextLimit,
                execCtx.displayName,
              );
              changes.push(
                savedLimit === "unlimited"
                  ? "trần 30p = không giới hạn (unlimited)"
                  : savedLimit !== undefined
                    ? `trần 30p = ${savedLimit} lần`
                    : "trần 30p = mặc định theo chế độ",
              );
            }
            if (action.voiceEcho !== undefined) {
              const savedEcho = await this.store.setGroupVoiceEchoMode(
                execCtx.chatId,
                action.voiceEcho,
                execCtx.displayName,
              );
              changes.push(
                savedEcho === "off"
                  ? "echo voice = tắt (im lặng hiểu & hành động)"
                  : savedEcho === "long_only"
                    ? "echo voice = chỉ in khi ghi âm > 30s"
                    : "echo voice = luôn in text",
              );
            }
            if (changes.length === 0) {
              lines.push("⚠️ Cần chỉ định chế độ (mode), giới hạn (limitPer30Min) hoặc voiceEcho.");
              break;
            }
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:set_chat_mode",
              target: `group:${execCtx.chatId}`,
              status: "allowed",
              detail: changes.join(", "),
            });
            lines.push(`🎭 Đã cập nhật tương tác nhóm: ${changes.join(" | ")}.`);
            break;
          }

          case "create_job": {
            if (!this.jobScheduler) {
              lines.push("⚠️ Bộ lập lịch job chưa được khởi tạo.");
              break;
            }
            const job = await this.jobScheduler.createJob({
              chatId: execCtx.chatId,
              time: action.time,
              repeat: action.repeat,
              dayOfWeek: action.dayOfWeek,
              runDate: action.runDate,
              mode: action.mode,
              prompt: action.prompt,
              createdBy: execCtx.displayName,
            });
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:create_job",
              target: `job:${job.id}`,
              status: "allowed",
              detail: `${job.repeat} ${job.time} (${job.mode})`,
            });
            lines.push(
              `⏰ Đã tạo job [${job.id}] — ${describeJobSchedule(job)} (giờ VN, mode=${job.mode}). Dùng "/job test ${job.id}" để chạy thử ngay hoặc "/deljob ${job.id}" để xóa.`,
            );
            break;
          }

          case "list_jobs": {
            if (!this.jobScheduler) {
              lines.push("⚠️ Bộ lập lịch job chưa được khởi tạo.");
              break;
            }
            const jobs = await this.jobScheduler.listJobs(execCtx.chatId);
            if (jobs.length === 0) {
              lines.push("⏰ Nhóm hiện chưa có job tự động nào.");
            } else {
              const formatted = jobs
                .map(
                  (j) =>
                    `• [${j.id}] ${j.enabled ? "🟢" : "⏸️"} ${describeJobSchedule(j)} (${j.mode}): ${j.prompt}`,
                )
                .join("\n");
              lines.push(`⏰ Danh sách job của nhóm:\n${formatted}`);
            }
            break;
          }

          case "delete_job": {
            if (!this.jobScheduler) {
              lines.push("⚠️ Bộ lập lịch job chưa được khởi tạo.");
              break;
            }
            const removed = await this.jobScheduler.deleteJob(execCtx.chatId, action.jobId);
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:delete_job",
              target: `job:${action.jobId}`,
              status: removed ? "allowed" : "error",
            });
            if (removed) {
              lines.push(`🗑️ Đã xóa job [${removed.id}] (${describeJobSchedule(removed)}).`);
            } else {
              lines.push(`⚠️ Không tìm thấy job [${action.jobId}] trong nhóm này.`);
            }
            break;
          }

          case "add_my_rule": {
            await this.store.addMemberRule(execCtx.userId, action.content, execCtx.displayName);
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:add_my_rule",
              target: `.bot/members/${execCtx.userId}/RULES.md`,
              status: "allowed",
            });
            lines.push(`✅ Đã lưu rule riêng cho ${execCtx.displayName}.`);
            break;
          }

          case "add_my_memory": {
            await this.store.addMemberMemory(execCtx.userId, action.content, execCtx.displayName);
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:add_my_memory",
              target: `.bot/members/${execCtx.userId}/MEMORY.md`,
              status: "allowed",
            });
            lines.push(`🧠 Đã lưu bộ nhớ riêng cho ${execCtx.displayName}.`);
            break;
          }

          case "set_bot_alias": {
            const aliases = await this.store.addMemberAlias(
              execCtx.userId,
              action.alias,
              execCtx.displayName,
            );
            await this.store.addMemberRule(
              execCtx.userId,
              `${execCtx.displayName} gọi bot bằng biệt danh "${action.alias}" — hãy nhận diện và xưng hô đúng biệt danh này.`,
              execCtx.displayName,
            );
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:set_bot_alias",
              target: `.bot/members/${execCtx.userId}/PROFILE.json`,
              status: "allowed",
              detail: action.alias,
            });
            lines.push(
              `🏷️ Đã lưu biệt danh "${action.alias}" vào profile của ${execCtx.displayName} (hiện có: ${aliases.join(", ")}).`,
            );
            break;
          }

          case "list_dir": {
            const rel = action.path ?? ".";
            await this.sandbox.assertNotInternalPath(rel);
            const entries = await this.sandbox.listDir(rel, { excludeInternal: true });
            const listing =
              entries.length === 0
                ? "(trống)"
                : entries
                    .slice(0, 30)
                    .map((e) => (e.type === "dir" ? `📁 ${e.name}/` : `📄 ${e.name} (${e.size}B)`))
                    .join("\n");
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:list_dir",
              target: rel,
              status: "allowed",
            });
            observations.push({ tool: "list_dir", output: `Thư mục "${rel}":\n${listing}` });
            break;
          }

          case "read_file": {
            await this.sandbox.assertNotInternalPath(action.path);
            const content = await this.sandbox.readTextFile(action.path);
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:read_file",
              target: action.path,
              status: "allowed",
            });
            const preview = content.length > 4000 ? `${content.slice(0, 4000)}\n...(đã cắt bớt)` : content;
            observations.push({ tool: "read_file", output: `Nội dung "${action.path}":\n${preview}` });
            break;
          }

          case "write_file": {
            await this.sandbox.assertNotInternalPath(action.path);
            const savedRel = await this.sandbox.writeTextFile(action.path, action.content);
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:write_file",
              target: savedRel,
              status: "allowed",
            });
            lines.push(`💾 Đã ghi file \`${savedRel}\` trong sandbox.`);
            break;
          }

          case "post_link": {
            if (!execCtx.isGroupChat) {
              lines.push("⚠️ Để đăng link vào nhóm từ DM, hãy dùng lệnh /postlink <chat_id> <url> [mô tả].");
              break;
            }
            const publishedUrl = await this.publisher.publishLink(
              execCtx.api,
              execCtx.botId,
              execCtx.chatId,
              action.url,
              action.caption,
            );
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:post_link",
              target: publishedUrl,
              status: "allowed",
            });
            lines.push("🔗 Đã đăng link vào nhóm.");
            break;
          }

          case "post_photo": {
            if (!execCtx.isGroupChat) {
              lines.push("⚠️ Để đăng ảnh vào nhóm từ DM, hãy dùng lệnh /postphoto <chat_id> <path|url> [chú thích].");
              break;
            }
            const publishedSrc = await this.publisher.publishPhoto(execCtx.api, {
              targetChatId: execCtx.chatId,
              botId: execCtx.botId,
              source: action.source,
              caption: action.caption,
              allowInternalDotBot: false,
            });
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:post_photo",
              target: publishedSrc,
              status: "allowed",
            });
            lines.push(`🖼️ Đã đăng ảnh (\`${publishedSrc}\`) vào nhóm.`);
            break;
          }

          case "post_video": {
            if (!execCtx.isGroupChat) {
              lines.push("⚠️ Để đăng video vào nhóm từ DM, hãy dùng lệnh /postvideo <chat_id> <path|url> [chú thích].");
              break;
            }
            const publishedVideo = await this.publisher.publishVideo(execCtx.api, {
              targetChatId: execCtx.chatId,
              botId: execCtx.botId,
              source: action.source,
              caption: action.caption,
              allowInternalDotBot: false,
            });
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:post_video",
              target: publishedVideo,
              status: "allowed",
            });
            lines.push(`🎬 Đã đăng video (\`${publishedVideo}\`) vào nhóm.`);
            break;
          }

          case "post_file": {
            if (!execCtx.isGroupChat) {
              lines.push("⚠️ Để đăng file vào nhóm từ DM, hãy dùng lệnh /postfile <chat_id> <path|url> [chú thích].");
              break;
            }
            const publishedFile = await this.publisher.publishFile(execCtx.api, {
              targetChatId: execCtx.chatId,
              botId: execCtx.botId,
              source: action.source,
              caption: action.caption,
              allowInternalDotBot: false,
            });
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:post_file",
              target: publishedFile,
              status: "allowed",
            });
            lines.push(`📎 Đã đăng file (\`${publishedFile}\`) vào nhóm.`);
            break;
          }

          case "generate_photo": {
            if (!this.imageGenerator) {
              const notice = "Tính năng tạo ảnh chưa được bật nên mình chưa gửi ảnh.";
              observations.push({ tool: action.type, status: "failed", output: notice, photoDelivery: { notice } });
              break;
            }
            let sending = false;
            try {
              const generated = await this.imageGenerator.generateAndSave({
                prompt: action.prompt,
                request: { ...(execCtx.imageRequest ?? { current: action.prompt }),
                  ...(execCtx.deadlineMs !== undefined ? { deadlineMs: execCtx.deadlineMs } : {}) },
              });
              if (execCtx.deadlineMs !== undefined && Date.now() >= execCtx.deadlineMs) {
                throw new ImageReviewError("Đã hết thời gian xử lý nên mình chưa gửi ảnh.");
              }
              let messageId: number | undefined;
              const caption = action.caption?.trim();
              if (execCtx.isGroupChat) {
                sending = true;
                await this.publisher.publishPhoto(execCtx.api, {
                  targetChatId: execCtx.chatId, botId: execCtx.botId, source: generated.relativePath,
                  caption, topicId: execCtx.topicId, replyTo: execCtx.messageId, allowInternalDotBot: false,
                  onReceipt: id => { messageId = id; },
                });
              } else {
                const img = await this.sandbox.resolveReadableImage(generated.relativePath);
                sending = true;
                const receipt = await execCtx.api.sendPhoto(execCtx.chatId, new InputFile(img.absolutePath), caption ? { caption } : undefined);
                if (receipt && typeof receipt === "object" && "message_id" in receipt && typeof receipt.message_id === "number") {
                  messageId = receipt.message_id;
                }
              }
              if (!messageId || !Number.isSafeInteger(messageId) || messageId <= 0) throw new Error("Missing photo receipt");
              observations.push({ tool: action.type, status: "success", output: "Đã gửi ảnh.", photoDelivery: { messageId, caption } });
              await this.audit.log({
                chatId: execCtx.chatId, userId: execCtx.userId, role: execCtx.role,
                action: "ai:generate_photo", target: generated.relativePath, status: "allowed",
                detail: `${generated.bytes}B in ${generated.durationMs}ms, receipt=${messageId}`,
              }).catch(() => undefined);
              execCtx.focusedImage = { source: generated.relativePath };
              try { execCtx.onImagePublished?.(execCtx.focusedImage); } catch { /* Delivery already confirmed. */ }
            } catch (err) {
              const notice = sending ? "Mình chưa xác nhận được Telegram đã nhận ảnh, nên chưa gửi lại để tránh trùng."
                : err instanceof ImageReviewError ? err.message : "Chưa tạo được ảnh vì dịch vụ đang gặp lỗi. Bạn thử lại sau nhé.";
              observations.push({ tool: action.type, status: sending ? "unknown" : "failed", output: notice, photoDelivery: { notice } });
              await this.audit.log({ chatId: execCtx.chatId, userId: execCtx.userId, role: execCtx.role,
                action: "ai:generate_photo", status: "error",
                detail: err instanceof OperationHttpError ? `Image HTTP ${err.statusCode}` : notice }).catch(() => undefined);
            }
            break;
          }

          case "edit_photo": {
            if (!this.imageGenerator) {
              lines.push("⚠️ Tính năng chỉnh sửa ảnh AI chưa được kích hoạt.");
              observations.push({ tool: action.type, status: "failed", output: "Image editing is unavailable; no image was edited or sent." });
              break;
            }

            let editStarted = false;
            const executeEditAndSend = async (): Promise<{ relativePath: string; bytes: number; durationMs: number }> => {
              if (editStarted) throw new Error("Yêu cầu chỉnh ảnh này đã được thực hiện hoặc đang chạy.");
              editStarted = true;
              const edited = await this.imageGenerator!.editAndSave({
                sourceRelativePath: action.source,
                prompt: action.prompt,
              });
              if (execCtx.isGroupChat) {
                await this.publisher.publishPhoto(execCtx.api, {
                  targetChatId: execCtx.chatId,
                  botId: execCtx.botId,
                  source: edited.relativePath,
                  caption: action.caption,
                  allowInternalDotBot: false,
                });
              } else {
                const img = await this.sandbox.resolveReadableImage(edited.relativePath);
                const captionOpt = action.caption?.trim()
                  ? { caption: action.caption.trim().slice(0, 1024) }
                  : undefined;
                await execCtx.api.sendPhoto(execCtx.chatId, new InputFile(img.absolutePath), captionOpt);
              }
              execCtx.focusedImage = { ...(action.source === execCtx.focusedImage?.source ? execCtx.focusedImage : {}), source: edited.relativePath };
              execCtx.onImagePublished?.(execCtx.focusedImage);
              observations.push({ tool: action.type, status: "success", output: JSON.stringify({ source: action.source, outputSource: edited.relativePath, published: true }) });
              await this.audit.log({
                chatId: execCtx.chatId,
                userId: execCtx.userId,
                ...(execCtx.username ? { username: execCtx.username } : {}),
                role: execCtx.role,
                action: "ai:edit_photo",
                target: `${action.source} -> ${edited.relativePath}`,
                status: "allowed",
                detail: `${edited.bytes}B in ${edited.durationMs}ms`,
              }).catch(() => undefined);
              return edited;
            };

            // Biometric Consent Gate: if editing a photo containing another registered member's face in a group,
            // hold execution until the pictured member(s) or Bot Owner clicks Approve.
            if (
              execCtx.isGroupChat &&
              this.faceIdEngine &&
              this.faceStore?.hasAnyTemplates() &&
              this.faceConsent
            ) {
              const guardMode = await this.store.getGroupFaceGuardMode(execCtx.chatId);
              if (guardMode !== "off") {
                try {
                  const srcImg = await this.sandbox.resolveReadableImage(action.source);
                  const detected = await this.faceIdEngine.extractFaces(srcImg.absolutePath);
                  const matches = this.faceStore.identifyFaces(detected);
                  const knownOthers = action.source === execCtx.focusedImage?.source
                    ? (execCtx.focusedImage.subjectUserIds ?? []).filter(id => id !== execCtx.userId) : [];
                  if (knownOthers.some(id => !matches.some(match => match.userId === id))) {
                    throw new Error("Chưa xác nhận lại đủ chủ thể của ảnh đã chọn để xin phép chỉnh sửa.");
                  }
                  const matchedOthers = matches.filter((m) => m.userId !== execCtx.userId);
                  if (matchedOthers.length > 0) {
                    const { promptText, keyboard } = this.faceConsent.createPendingRequest({
                      chatId: execCtx.chatId,
                      requesterUserId: execCtx.userId,
                      requesterName: execCtx.displayName,
                      actionKind: "ai_edit",
                      requestSummary: action.caption || action.prompt,
                      matchedOthers,
                      onApproved: async () => {
                        try {
                          await executeEditAndSend();
                        } catch (deferErr) {
                          await execCtx.api
                            .sendMessage(
                              execCtx.chatId,
                              `❌ Không thể chỉnh sửa ảnh sau khi được duyệt: ${deferErr instanceof Error ? deferErr.message : String(deferErr)}`,
                            )
                            .catch(() => undefined);
                        }
                      },
                    });
                    await execCtx.api.sendMessage(execCtx.chatId, promptText, {
                      reply_markup: keyboard,
                      ...(execCtx.messageId
                        ? { reply_parameters: { message_id: execCtx.messageId } }
                        : {}),
                    });
                    await this.audit.log({
                      chatId: execCtx.chatId,
                      userId: execCtx.userId,
                      ...(execCtx.username ? { username: execCtx.username } : {}),
                      role: execCtx.role,
                      action: "ai:edit_photo_consent_hold",
                      target: matchedOthers.map((m) => `user:${m.userId}`).join(","),
                      status: "allowed",
                    });
                    lines.push(
                      "🛡️ Ảnh có khuôn mặt thành viên khác — đã gửi thẻ xin phép để chính chủ (hoặc chủ bot) bấm duyệt trước khi chỉnh sửa.",
                    );
                    observations.push({ tool: action.type, status: "partial", output: JSON.stringify({ outcome: "pending_consent", source: action.source, published: false }) });
                    break;
                  }
                } catch (error) {
                  throw new Error(`Không kiểm tra được điều kiện xin phép chỉnh ảnh: ${error instanceof Error ? error.message : String(error)}`);
                }
              }
            }

            const edited = await executeEditAndSend();
            lines.push(`🪄 Đã chỉnh sửa & gửi ảnh (\`${edited.relativePath}\`).`);
            break;
          }

          case "crop_face":
          case "register_face":
          case "annotate_faces": {
            await handleFaceAction(action, execCtx, this.getHandlerDeps(), {
              lines,
              observations,
              isAdmin,
            });
            break;
          }

          case "annotate_image": {
            await handleImageAnnotateAction(action, execCtx, this.getHandlerDeps(), {
              lines,
              observations,
              isAdmin,
            });
            break;
          }

          case "search_photos": {
            await handleSearchPhotosAction(action, execCtx, this.getHandlerDeps(), {
              lines,
              observations,
              isAdmin,
            });
            break;
          }

          case "react_message": {
            if (!this.expressionService || !execCtx.messageId) {
              break;
            }
            const reacted = await this.expressionService.reactToMessage(
              execCtx.api,
              execCtx.chatId,
              execCtx.messageId,
              action.emoji,
            );
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:react_message",
              target: `msg:${execCtx.messageId}`,
              status: reacted ? "allowed" : "error",
              detail: reacted ?? action.emoji,
            });
            // Keep reactions natural without adding robotic text footer
            break;
          }

          case "send_sticker": {
            if (!this.expressionService) {
              break;
            }
            const sent = await this.expressionService.sendSticker(
              execCtx.api,
              execCtx.chatId,
              action.mood,
              execCtx.messageId,
            );
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:send_sticker",
              target: sent?.source ?? "none",
              status: sent ? "allowed" : "error",
              detail: action.mood ?? "random",
            });
            break;
          }

          case "send_gif": {
            if (!this.expressionService) {
              break;
            }
            const sent = await this.expressionService.sendGif(
              execCtx.api,
              execCtx.chatId,
              action.query,
              action.caption,
              execCtx.messageId,
            );
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:send_gif",
              target: sent?.source ?? "none",
              status: sent ? "allowed" : "error",
              detail: action.query ?? "random",
            });
            if (!sent) {
              lines.push("ℹ️ Kho GIF của nhóm đang trống — anh em cứ thả vài ảnh GIF vào nhóm hoặc reply GIF gõ `/savememe <từ khóa>` để tôi học nhé!");
            }
            break;
          }

          case "send_meme": {
            if (!this.expressionService) {
              break;
            }
            const sent = await this.expressionService.sendMeme(execCtx.api, execCtx.chatId, {
              topic: action.topic,
              caption: action.caption,
              forceGenerate: action.generate,
              replyToMessageId: execCtx.messageId,
            });
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:send_meme",
              target: sent?.source ?? "none",
              status: sent ? "allowed" : "error",
              detail: action.topic ?? "random",
            });
            if (!sent) {
              lines.push("ℹ️ Chưa tìm thấy meme phù hợp — hãy thử `/meme <chủ đề>` để tôi tự chế meme mới nhé!");
            }
            break;
          }

          case "send_dice": {
            if (!this.expressionService) {
              break;
            }
            const emoji = await this.expressionService.sendDice(
              execCtx.api,
              execCtx.chatId,
              action.emoji,
              execCtx.messageId,
            );
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:send_dice",
              target: emoji,
              status: "allowed",
            });
            break;
          }

          case "create_poll": {
            if (!execCtx.api.sendPoll) {
              lines.push("⚠️ Telegram client không hỗ trợ tạo bình chọn.");
              break;
            }
            const opts = action.options.slice(0, 10).map((text) => ({ text: text.slice(0, 100) }));
            await execCtx.api.sendPoll(execCtx.chatId, action.question.slice(0, 300), opts, {
              is_anonymous: action.isAnonymous ?? false,
              allows_multiple_answers: action.allowsMultipleAnswers ?? false,
            });
            await this.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:create_poll",
              target: action.question.slice(0, 80),
              status: "allowed",
            });
            break;
          }

          case "web_search":
          case "fetch_url":
          case "search_history":
          case "inspect_member":
          case "inspect_group":
          case "group_activity_ranking":
          case "list_decisions":
          case "record_decision":
          case "close_decision":
          case "correct_knowledge":
          case "add_bill":
          case "show_ledger": {
            await handleIntelligenceAction(action, execCtx, this.getHandlerDeps(), {
              lines,
              observations,
              isAdmin,
            });
            break;
          }

          case "register_domain":
          case "analyze_domain":
          case "ingest_observation":
          case "log_prediction":
          case "evaluate_predictions":
          case "improve_strategy":
          case "record_experience":
          case "sync_telegram_history":
          case "download_media": {
            await handleAnalyticsAction(action, execCtx, this.getHandlerDeps(), {
              lines,
              observations,
              isAdmin,
            });
            break;
          }

          case "search_cognitive_assets":
          case "enrich_cognitive_asset":
          case "adapt_and_apply_asset":
          case "recombine_assets":
          case "run_decision_algorithm": {
            await handleCognitiveAction(action, execCtx, this.getHandlerDeps(), {
              lines,
              observations,
              isAdmin,
            });
            break;
          }

          case "propose_tool":
          case "approve_tool":
          case "run_forge_tool": {
            const isOwner = execCtx.role === "owner";
            const forge = new ForgeToolStore(this.sandbox.rootDir);
            try {
              if (action.type === "propose_tool") {
                const requestedScope = action.scope ?? "group";
                const effectiveScope = !isOwner && requestedScope === "global" ? "group" : requestedScope;
                const scopeId =
                  effectiveScope === "global"
                    ? "0"
                    : effectiveScope === "member"
                      ? String(execCtx.userId)
                      : String(execCtx.chatId);
                const saved = forge.saveTool({
                  id: action.id,
                  name: action.name,
                  description: action.description,
                  tier: action.tier,
                  scope: effectiveScope,
                  scopeId,
                  reasoningMd: action.reasoningMd ?? "",
                  payloadJson: JSON.stringify(action.payload),
                  createdBy: execCtx.username ? `@${execCtx.username}` : String(execCtx.userId),
                });
                const tested = await forge.runTestsAsync(saved.id);
                const allPassed = tested.report.total > 0 && tested.report.passed === tested.report.total;
                let finalTool = tested.tool;
                let autoApproved = false;
                if (isOwner && action.autoApprove && allPassed) {
                  finalTool = forge.setStatus(saved.id, "active");
                  autoApproved = true;
                }
                const summary = autoApproved
                  ? `✅ Đã tạo, test PASS ${tested.report.passed}/${tested.report.total} và tự động kích hoạt tool "${finalTool.id}" (v${finalTool.version}) theo sự đồng ý của Bot Owner.`
                  : `🧪 Đã tạo tool "${finalTool.id}" (v${finalTool.version}, status=${finalTool.status}, test=${tested.report.passed}/${tested.report.total} PASS).${isOwner ? ` Reply đồng ý để kích hoạt hoặc dùng approve_tool.` : " Chờ Bot Owner duyệt để kích hoạt."}`;
                lines.push(summary);
                observations.push({ tool: "propose_tool", status: allPassed ? "success" : "partial", output: summary });
              } else if (action.type === "approve_tool") {
                if (!isOwner) {
                  const msg = "⛔ Chỉ Bot Owner mới có quyền duyệt kích hoạt tool.";
                  lines.push(msg);
                  observations.push({ tool: "approve_tool", status: "denied", output: msg });
                } else {
                  const res = await forge.approveToolByOwner(action.id, true);
                  const msg = `✅ Bot Owner đã duyệt & kích hoạt tool "${res.tool.id}" (v${res.tool.version}, test=${res.report?.passed ?? 0}/${res.report?.total ?? 0} PASS).`;
                  lines.push(msg);
                  observations.push({ tool: "approve_tool", status: "success", output: msg });
                }
              } else {
                const res = await forge.executeTool(action.id, action.input ?? {});
                const outStr = JSON.stringify(res.output);
                const msg = `⚙️ Kết quả tool "${res.tool.id}" (${res.durationMs}ms): ${outStr.slice(0, 1200)}`;
                lines.push(msg);
                observations.push({ tool: "run_forge_tool", status: "success", output: outStr.slice(0, 2000) });
              }
            } finally {
              forge.close();
            }
            break;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.audit.log({
          chatId: execCtx.chatId,
          userId: execCtx.userId,
          ...(execCtx.username ? { username: execCtx.username } : {}),
          role: execCtx.role,
          action: `ai:${action.type}`,
          status: "error",
          detail: msg,
        });
        lines.push(`❌ Lỗi thực thi ${action.type}: ${msg}`);
        observations.push({ tool: action.type, status: "failed", output: msg });
      }
  }
}
