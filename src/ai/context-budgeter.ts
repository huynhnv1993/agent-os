import type { AiCapabilityTier } from "./cli-provider.js";
import type { ToolGroupName } from "./tool-router.js";

export type ContextBudgetLevel = "lite" | "standard" | "full";

export interface ContextBudgetPlan {
  level: ContextBudgetLevel;
  runAutoRag: boolean;
  minRagScore: number;
  maxRagChars: number;
  includeLongTermMemory: boolean;
  includeGroupMembers: boolean;
  includeGroupJobs: boolean;
  includeMediaLibrary: boolean;
  includeMemberInsights: boolean;
  maxRecentTurns: number;
  recommendedTier: AiCapabilityTier;
  reason: string;
}

function stripAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

const CASUAL_SHORT_PATTERNS = [
  /^(?:(?:bu|be bu|cuc suc|em|anh|chi)\s+)?(?:chao|hi|hello|alo|hey|yo|oi|di dau roi|o day khong|an com chua|ngu chua|khoe khong|cam on|thank|thanks|ok|oke|gioi qua|ngoan lam|chuan|dung roi|chot don|haha|hehe|lol)[\s!?.,~]*$/i,
];

const CLOSED_TASK_NO_RAG_PATTERNS = [
  /^(?:ve\s+anh|tao\s+anh|draw\s+|tung\s+xuc\s+xac|chia\s+(?:tien|bill)|tao\s+(?:poll|binh\s+chon)|im\s+lang|im\s+di|mute|unmute|doi\s+che\s+do|mo\s+tran|bo\s+tran)/i,
];

const NEEDS_MEMBERS_CUE =
  /(?:chuc|tag|nhac ten|thanh vien|member|ai\s+trong\s+nhom|chia\s+tien|bill|phan\s+tich|mieu\s+ta|xep\s+hang|nhom\s+co\s+ai|thich\s+gi|so\s+thich|tinh\s+cach|hay\s+noi|hay\s+lam|\b(?:a|anh|em|chi|ku|thang|ong)\s+[a-z]{2,})/i;

const NEEDS_MEDIA_CUE = /(?:meme|gif|sticker|bieu\s+cam|anh\s+dong|tha\s+anh)/i;

const DEEP_REASONING_CUE =
  /(?:phan\s+tich|so\s+sanh|kien\s+truc|thiet\s+ke|lap\s+ke\s+hoach|giai\s+thich\s+chi\s+tiet|debug|sua\s+loi|viet\s+code|review|danh\s+gia\s+sau|tong\s+hop)/i;

const ACTIONABLE_FEEDBACK_OR_VISUAL_CUE =
  /(?:\b(?:em|may|bu|bot)\s+(?:nen|can|hay|phai|thu)\b|khoanh|danh\s+dau|chu\s+thich|truc\s+quan|ban\s+ve|so\s+do|mat\s+bang|tren\s+hinh|tren\s+anh|lam\s+lai|rut\s+kinh\s+nghiem|lap\s+bang|tao\s+poll)/i;

/**
 * Fast approximate token estimator tuned for Vietnamese + English mixed text (~3.6 chars/token).
 */
export function estimatePromptTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.6);
}

/**
 * Deterministic 0ms, 0-token Adaptive RAG Gate.
 * Skips Auto-RAG on short greetings, casual banter, or self-contained closed tasks
 * (prevents token waste and context poisoning).
 */
export function shouldRunAutoRag(
  userPrompt: string,
  toolGroups: ToolGroupName[],
  budgetLevel: ContextBudgetLevel,
): boolean {
  if (budgetLevel === "lite") return false;
  const trimmed = userPrompt.trim();
  if (!trimmed) return false;

  const norm = stripAccents(trimmed).toLowerCase().replace(/\s+/g, " ").trim();
  const contentLen = norm.replace(/[^a-z0-9]/g, "").length;
  if (contentLen < 12) return false;

  for (const pat of CASUAL_SHORT_PATTERNS) {
    if (pat.test(norm)) return false;
  }

  // Self-contained closed tasks don't benefit from historical KB/Q&A injection
  const hasExplicitMemoryTools =
    toolGroups.includes("history") ||
    toolGroups.includes("decisions") ||
    toolGroups.includes("member_intel") ||
    toolGroups.includes("group_intel");
  if (!hasExplicitMemoryTools) {
    for (const pat of CLOSED_TASK_NO_RAG_PATTERNS) {
      if (pat.test(norm)) return false;
    }
    if (
      toolGroups.includes("activity_ranking") &&
      !norm.includes("hom truoc") &&
      !norm.includes("tai lieu")
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Deterministic 0ms Context Budget & Capability Tier Planner:
 * Dynamically trims prompt sections to Lite (~400t), Standard (~1200t), or Full (~2500t)
 * based on prompt complexity and routed tool groups — cutting 50–65% input tokens without losing IQ.
 */
export function planContextBudget(input: {
  userPrompt: string;
  toolGroups: ToolGroupName[];
  hasAttachedImage?: boolean | undefined;
  isScheduledJob?: boolean | undefined;
  callerIsAdmin?: boolean | undefined;
}): ContextBudgetPlan {
  const norm = stripAccents(input.userPrompt.trim()).toLowerCase().replace(/\s+/g, " ");
  const contentLen = norm.replace(/[^a-z0-9]/g, "").length;

  const needsFull =
    Boolean(input.hasAttachedImage) ||
    Boolean(input.isScheduledJob) ||
    input.toolGroups.includes("sandbox_fs") ||
    input.toolGroups.includes("member_intel") ||
    input.toolGroups.includes("group_intel") ||
    input.toolGroups.includes("analytics") ||
    input.toolGroups.includes("cognitive") ||
    input.toolGroups.includes("history") ||
    input.toolGroups.includes("jobs") ||
    DEEP_REASONING_CUE.test(norm) ||
    norm.length >= 220;

  if (needsFull) {
    const runRag = !input.isScheduledJob && shouldRunAutoRag(input.userPrompt, input.toolGroups, "full");
    return {
      level: "full",
      runAutoRag: runRag,
      minRagScore: 0.015,
      maxRagChars: 1050,
      includeLongTermMemory: true,
      includeGroupMembers:
        Boolean(input.isScheduledJob) ||
        input.toolGroups.includes("member_intel") ||
        input.toolGroups.includes("group_intel") ||
        input.toolGroups.includes("ledger") ||
        NEEDS_MEMBERS_CUE.test(norm),
      includeGroupJobs: input.toolGroups.includes("jobs"),
      includeMediaLibrary: NEEDS_MEDIA_CUE.test(norm),
      includeMemberInsights: true,
      maxRecentTurns: 12,
      recommendedTier: "reasoning",
      reason: input.hasAttachedImage
        ? "attached_image"
        : input.isScheduledJob
          ? "scheduled_job"
          : "complex_or_analytical",
    };
  }

  const hasNonTrivialTool = input.toolGroups.some(
    (g) => g !== "expressions" && g !== "web" && g !== "core_memory",
  );
  const hasActionableFeedback = ACTIONABLE_FEEDBACK_OR_VISUAL_CUE.test(norm);
  const isShortCasual =
    !hasNonTrivialTool &&
    !hasActionableFeedback &&
    (contentLen < 28 ||
      CASUAL_SHORT_PATTERNS.some((p) => p.test(norm)) ||
      (contentLen < 55 && !/[?]/.test(input.userPrompt) && !/(?:tai sao|nhu the nao|cach|huong dan|la gi|bao nhieu|o dau|khi nao)/i.test(norm)));

  if (isShortCasual) {
    return {
      level: "lite",
      runAutoRag: false,
      minRagScore: 0.02,
      maxRagChars: 0,
      includeLongTermMemory: false,
      includeGroupMembers: false,
      includeGroupJobs: false,
      includeMediaLibrary: NEEDS_MEDIA_CUE.test(norm),
      includeMemberInsights: true,
      maxRecentTurns: 6,
      recommendedTier: "balanced",
      reason: "casual_or_short_turn",
    };
  }

  const runRag = shouldRunAutoRag(input.userPrompt, input.toolGroups, "standard");
  return {
    level: "standard",
    runAutoRag: runRag,
    minRagScore: 0.016,
    maxRagChars: 850,
    includeLongTermMemory: input.toolGroups.includes("history"),
    includeGroupMembers:
      input.toolGroups.includes("ledger") || NEEDS_MEMBERS_CUE.test(norm),
    includeGroupJobs: false,
    includeMediaLibrary: NEEDS_MEDIA_CUE.test(norm),
    includeMemberInsights: true,
    maxRecentTurns: 10,
    recommendedTier:
      input.toolGroups.includes("image_gen") || input.toolGroups.includes("image_edit")
        ? "reasoning"
        : "balanced",
    reason: "standard_qa",
  };
}
