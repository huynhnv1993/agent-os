import type { OperationCapability } from "../../ai/operation-capability.js";
import type { CausalSelfImprovementEngine } from "../../ai/causal-engine.js";
import type { AiAction } from "../../ai/action-schema.js";
import type { MediaExecutionEvidence, MediaTaskState } from "../../ai/media-request.js";
import type { AiImageInput } from "../../ai/generation-context.js";
import type { MessageDeliveryState } from "../../ai/message-delivery.js";
import type { LearningSource } from "../../ai/learning-admission.js";
import type { ExperienceReflector } from "../../ai/experience-reflector.js";
import type { GroupPulseAnalyzer } from "../../ai/group-pulse-analyzer.js";
import type { PollinationsImageGenerator } from "../../ai/image-generator.js";
import type { TextEmbedder } from "../../ai/local-embedder.js";
import type { DetectedFaceEmbedding, FaceIdEngine } from "../../ai/local-face-id.js";
import type { CallerRole } from "../../security/admin-guard.js";
import type { AuditLogger } from "../../security/audit-logger.js";
import type { SandboxFs } from "../../security/sandbox-fs.js";
import type { AnalyticsEngineDb } from "../../storage/analytics-engine-db.js";
import type { CognitiveAssetStore } from "../../storage/cognitive-asset-store.js";
import type { DynamicDomainRegistry } from "../../storage/domain-registry.js";
import type { EntityGraphStore } from "../../storage/entity-graph.js";
import type { CollectorPluginRegistry } from "../../tools/collector-plugins.js";
import type { GlobalFaceStore } from "../../storage/face-store.js";
import type { GroupMemoryDb } from "../../storage/group-memory-db.js";
import type { GroupHistorySearch } from "../../storage/history-search.js";
import type { JobScheduler } from "../../storage/job-scheduler.js";
import type { KnowledgeStore } from "../../storage/knowledge-store.js";
import type { GroupLedgerStore } from "../../storage/ledger-store.js";
import type { MediaMemoryStore } from "../../storage/media-memory.js";
import type { MemberRosterStore } from "../../storage/member-roster.js";
import type { ExpressionService } from "../expression-service.js";
import type { FaceConsentManager } from "../face-consent.js";
import type { ImageArtifact } from "../../ai/image-focus.js";
import type { ImageRequest } from "../../ai/image-review.js";
import type { GroupPublisher, TelegramPublishApi } from "../publisher.js";

export interface ActionExecutionContext {
  api: TelegramPublishApi;
  botId: number;
  chatId: number;
  messageId?: number | undefined;
  /** Server-owned incoming request revision; never supplied by model action arguments. */
  requestVersion?: string | undefined;
  topicId?: number | undefined;
  isGroupChat: boolean;
  userId: number;
  username?: string | undefined;
  displayName: string;
  role: CallerRole;
  /** When supplied by an AI turn, reject every action outside this request scope. */
  allowedActions?: readonly AiAction["type"][];
  /** Exact proposed action objects approved by the separate intent check. */
  authorizedActions?: readonly AiAction[];
  cachedImagePath?: string | undefined;
  viewedImagePaths?: readonly string[];
  /** Shared across one request only. Prevents repeated identical actions, including publications. */
  attemptedActionKeys?: Set<string>;
  deadlineMs?: number;
  imageRequest?: ImageRequest;
  mediaTask?: MediaTaskState;
  messageDelivery?: MessageDeliveryState;
  onTextPublished?: (text: string, messageId: number) => void;
  focusedImage?: ImageArtifact;
  /** Called only after a successful send, including deferred consent completion. */
  onImagePublished?: (image: ImageArtifact) => void;
  cachedDetectedFaces?: DetectedFaceEmbedding[] | undefined;
}

export interface ActionObservation {
  tool: string;
  output: string;
  photoDelivery?: { messageId?: number; caption?: string | undefined; notice?: string };
  status?: "success" | "partial" | "failed" | "denied" | "unknown";
  image?: AiImageInput;
  media?: MediaExecutionEvidence;
  availableActions?: readonly AiAction["type"][];
  /** Exact successfully applied assets, produced by the executor rather than model text. */
  appliedCognitiveAssetIds?: readonly string[];
  /** Source content actually read by this operation, separate from summaries and error text. */
  learningSources?: ReadonlyArray<Omit<LearningSource, "tool" | "status">>;
}

export interface ActionExecutionSummary {
  operationCapabilities?: readonly OperationCapability[];
  lines: string[];
  observations: ActionObservation[];
  executedTools: string[];
  results: Array<{ tool: string; status: NonNullable<ActionObservation["status"]> }>;
}

export interface ActionHandlerDeps {
  sandbox: SandboxFs;
  store: KnowledgeStore;
  publisher: GroupPublisher;
  audit: AuditLogger;
  imageGenerator?: PollinationsImageGenerator | undefined;
  expressionService?: ExpressionService | undefined;
  jobScheduler?: JobScheduler | undefined;
  historySearch?: GroupHistorySearch | undefined;
  ledgerStore?: GroupLedgerStore | undefined;
  memoryDb?: GroupMemoryDb | undefined;
  memberRoster?: MemberRosterStore | undefined;
  groupPulseAnalyzer?: GroupPulseAnalyzer | undefined;
  embedder?: TextEmbedder | undefined;
  faceIdEngine?: FaceIdEngine | undefined;
  faceStore?: GlobalFaceStore | undefined;
  faceConsent?: FaceConsentManager | undefined;
  entityGraph?: EntityGraphStore | undefined;
  mediaMemory?: MediaMemoryStore | undefined;
  analyticsDb?: AnalyticsEngineDb | undefined;
  experienceReflector?: ExperienceReflector | undefined;
  cognitiveStore?: CognitiveAssetStore | undefined;
  domainRegistry?: DynamicDomainRegistry | undefined;
  collectorPlugins?: CollectorPluginRegistry | undefined;
  causalEngine?: CausalSelfImprovementEngine | undefined;
  downloadMtprotoPhoto?: ((chatId: number, messageId: number) => Promise<Buffer | null>) | undefined;
  syncTelegramHistory?:
    | ((
        chatId: number,
        options?: { hoursBack?: number | undefined; limit?: number | undefined },
      ) => Promise<{ hoursBack: number; fetched: number; imported: number; skipped: number; highlights: string[] }>)
    | undefined;
  downloadGroupMedia?:
    | ((
        chatId: number,
        options?: {
          mediaFilter?: "all" | "photo" | "video" | "doc" | "voice" | "gif" | undefined;
          limit?: number | undefined;
          resume?: boolean | undefined;
        },
      ) => Promise<{
        mediaFilter: string;
        pagesFetched: number;
        scanned: number;
        downloaded: number;
        skippedDuplicate: number;
        skippedTooLarge: number;
        failed: number;
        totalBytes: number;
        hasMore: boolean;
        folderRel: string;
        savedPaths: string[];
      }>)
    | undefined;
}

export interface ActionMutableState {
  lines: string[];
  observations: ActionObservation[];
  isAdmin: boolean;
}
