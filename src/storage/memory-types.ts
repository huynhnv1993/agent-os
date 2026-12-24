import type { DatabaseSync } from "node:sqlite";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { RagTrustTier } from "./rag-trust.js";

export type InteractionKind = "qa" | "signal_msg";

export interface InteractionRecord {
  id: string;
  chatId: number;
  userId: number;
  speaker: string;
  kind: InteractionKind;
  question: string;
  answer: string;
  tools: string[];
  signalScore: number;
  redacted: boolean;
  replyToUserId?: number | undefined;
  mentionedUsers?: string[] | undefined;
  createdAt: string;
}

export interface InteractionAnalyticsEvent {
  userId: number;
  speaker: string;
  kind: InteractionKind;
  replyToUserId: number | null;
  mentionedUsers: string[];
  createdAt: string;
}

export interface TemporalFact {
  fact: string;
  validFrom: string;
  status: "active" | "superseded";
  confidence: number;
}

export interface QaHighlight {
  topic: string;
  insight: string;
  date: string;
}

export interface BehavioralProfile {
  personalityTraits: string[];
  desiresAndGoals: string[];
  strengths: string[];
  watchouts: string[];
}

export interface MemberInsightProfile {
  userId: number;
  displayName: string;
  communicationStyle: {
    tone: string;
    preferredLength: string;
    addressing: string;
    habits: string[];
  };
  interests: string[];
  behavioralProfile?: BehavioralProfile | undefined;
  temporalFacts: TemporalFact[];
  qaHighlights: QaHighlight[];
  stats: {
    totalQa: number;
    totalSignals: number;
    topTools: string[];
  };
  updatedAt: string;
}

export interface StoredMemberInsightRow {
  userId: number;
  displayName: string;
  optOut: boolean;
  profile: MemberInsightProfile | null;
  lastAnalyzedId: string | null;
  lastAnalyzedAt: string | null;
  totalAnalyzed: number;
}

export interface KnowledgeItem {
  id: string;
  topic: string;
  questionPattern: string;
  distilledAnswer: string;
  keywords?: string[] | undefined;
  sourceUserId: number;
  confidence: number;
  validFrom: string;
  status: "active" | "superseded";
  createdAt: string;
}

export type RagTargetType = "knowledge" | "qa" | "decision" | "doc_chunk" | "image_note";

export interface RagChunkRecord {
  id: string;
  chatId: number;
  sourceType: "url" | "file" | "image_note";
  sourceRef: string;
  title: string;
  chunkIndex: number;
  content: string;
  uploadedBy: string;
  createdAt: string;
}

export interface HybridRagHit {
  targetType: RagTargetType;
  id: string;
  timestamp: string;
  label: string;
  text: string;
  score: number;
  sourceRef?: string | undefined;
  attribution?: string | undefined;
  evidenceStatus?: string | undefined;
  bm25Rank?: number | undefined;
  vectorRank?: number | undefined;
  cosine?: number | undefined;
}

export type DecisionKind = "decision" | "commitment" | "event";
export type DecisionStatus = "open" | "done" | "cancelled";

export interface GroupDecision {
  id: string;
  chatId: number;
  kind: DecisionKind;
  summary: string;
  ownerName: string;
  dueHint?: string | undefined;
  status: DecisionStatus;
  confidence: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemorySearchHit {
  source: "knowledge" | "interaction";
  id: string;
  timestamp: string;
  speaker: string;
  text: string;
  score: number;
}

export interface MemoryRepoContext {
  readonly sandbox: SandboxFs;
  getDb(chatId: number): DatabaseSync;
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  /** Synchronous insert; caller must hold the write queue and SQLite transaction. */
  persistKnowledgeItems?(
    chatId: number,
    items: Array<{
      topic: string;
      questionPattern: string;
      distilledAnswer: string;
      keywords?: string[] | undefined;
      sourceUserId: number;
      confidence: number;
      trustTier?: RagTrustTier | undefined;
      supersedesId?: string | undefined;
    }>,
  ): KnowledgeItem[];
}
