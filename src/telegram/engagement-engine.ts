import { z } from "zod";
import { extractJsonObjectFromText } from "../ai/member-profiler.js";
import type { ChatTurn } from "../ai/prompt-builder.js";
import type { GroupChatMode, GroupChatModeLimit } from "../storage/knowledge-store.js";
import { isPhotoQuestionOrTask } from "./photo-tools.js";

export interface EngagementAiClient {
  generate(
    prompt: string,
    options?: {
      sessionKey?: string;
      conversationTitle?: string;
      preferProvider?: "agy" | "proxy";
      tier?: "fast" | "balanced" | "reasoning";
    },
  ): Promise<{ text: string }>;
}

export interface ChatModeProfile {
  mode: GroupChatMode;
  label: string;
  description: string;
  followupEnabled: boolean;
  followupWindowMs: number;
  maxConsecutiveFollowups: number;
  tier2Kind: "none" | "react_only" | "chime_in";
  minHumanMessagesBetween: number;
  maxTier2Per30Min: number;
  minChimeScore: number;
  allowPartyMedia: boolean;
}

export const CHAT_MODE_PROFILES: Record<GroupChatMode, ChatModeProfile> = {
  strict: {
    mode: "strict",
    label: "Nghiêm túc (strict)",
    description: "Chỉ trả lời khi gọi tên, @mention hoặc Reply trực tiếp.",
    followupEnabled: false,
    followupWindowMs: 0,
    maxConsecutiveFollowups: 0,
    tier2Kind: "none",
    minHumanMessagesBetween: 0,
    maxTier2Per30Min: 0,
    minChimeScore: 11,
    allowPartyMedia: false,
  },
  followup: {
    mode: "followup",
    label: "Nối mạch tự nhiên (followup)",
    description: "Tự bắt mạch trong 90s khi có người đáp tiếp câu bot vừa nói mà không cần gọi tên.",
    followupEnabled: true,
    followupWindowMs: 90_000,
    maxConsecutiveFollowups: 4,
    tier2Kind: "none",
    minHumanMessagesBetween: 0,
    maxTier2Per30Min: 0,
    minChimeScore: 11,
    allowPartyMedia: false,
  },
  lurker: {
    mode: "lurker",
    label: "Hóng ngầm thả icon (lurker)",
    description: "Nối mạch 90s + thỉnh thoảng tự thả reaction hợp mood (không tự nhắn chữ).",
    followupEnabled: true,
    followupWindowMs: 90_000,
    maxConsecutiveFollowups: 4,
    tier2Kind: "react_only",
    minHumanMessagesBetween: 2,
    maxTier2Per30Min: 6,
    minChimeScore: 11,
    allowPartyMedia: false,
  },
  social: {
    mode: "social",
    label: "Nói chuyện phiếm (social)",
    description: "Nối mạch 90s + tự góp 1-2 câu vui hoặc hỏi thăm khi thật sự duyên (tối đa 3 lần/30p).",
    followupEnabled: true,
    followupWindowMs: 90_000,
    maxConsecutiveFollowups: 4,
    tier2Kind: "chime_in",
    minHumanMessagesBetween: 3,
    maxTier2Per30Min: 3,
    minChimeScore: 8,
    allowPartyMedia: false,
  },
  party: {
    mode: "party",
    label: "Hoạt náo quẩy vui (party)",
    description: "Nối mạch 120s + tung hứng năng động (có thể kèm sticker/GIF, tối đa 6 lần/30p).",
    followupEnabled: true,
    followupWindowMs: 120_000,
    maxConsecutiveFollowups: 6,
    tier2Kind: "chime_in",
    minHumanMessagesBetween: 2,
    maxTier2Per30Min: 6,
    minChimeScore: 7,
    allowPartyMedia: true,
  },
};

export function describeChatMode(mode: GroupChatMode): string {
  const p = CHAT_MODE_PROFILES[mode];
  return `${p.label} — ${p.description}`;
}

interface UserFloorState {
  lastBotReplyAt: number;
  lastBotSnippet: string;
  consecutiveFollowups: number;
  active: boolean;
}

interface ChatEngagementState {
  lastBotReplyAt: number;
  lastBotSnippet: string;
  lastAddressedUserId: number | null;
  consecutiveFollowups: number;
  floorActive: boolean;
  userFloors: Map<number, UserFloorState>;
  humanMessagesSinceLastTier2: number;
  messageSeq: number;
  lastExternalBotMsgAt: number;
  lastTier2ActionAt: number;
  tier2Timestamps: number[];
}

export interface EngagementEngineOptions {
  preferFastProxy?: boolean | undefined;
  jitterMinMs?: number | undefined;
  jitterMaxMs?: number | undefined;
  minTier2CooldownMs?: number | undefined;
  followupMinConfidence?: number | undefined;
}

export interface FollowUpInput {
  chatId: number;
  mode: GroupChatMode;
  limitPer30MinOverride?: GroupChatModeLimit | undefined;
  botWakeName: string;
  speakerName: string;
  speakerUserId: number;
  text: string;
  isReplyToOtherUser: boolean;
  mentionsOtherUsername: boolean;
  recentTurns: ChatTurn[];
  nowMs?: number | undefined;
}

export interface FollowUpDecision {
  shouldFollowUp: boolean;
  confidence: number;
  reason: string;
}

export interface Tier2Input {
  chatId: number;
  mode: GroupChatMode;
  limitPer30MinOverride?: GroupChatModeLimit | undefined;
  botWakeName: string;
  speakerName: string;
  text: string;
  recentTurns: ChatTurn[];
  rulesHint?: string | undefined;
  memberInsightsSummary?: string | undefined;
  replyContext?: string | undefined;
  isPhotoCaptionOnly?: boolean | undefined;
  isVoiceTranscript?: boolean | undefined;
  voiceEchoed?: boolean | undefined;
  isMutedNow?: () => Promise<boolean> | boolean;
  nowMs?: number | undefined;
}

export interface Tier2Decision {
  action: "SILENT" | "REACT_ONLY" | "CHIME_IN" | "HANDOFF";
  score: number;
  emoji?: string | undefined;
  reply?: string | undefined;
  mediaMood?: string | undefined;
  reason: string;
}

const followupClassifierSchema = z.object({
  intent: z.enum(["followup", "other"]).default("other"),
  confidence: z.number().min(0).max(1).default(0),
});

const tier2ScorerSchema = z.object({
  score: z.number().min(0).max(10).default(0),
  action: z.enum(["SILENT", "REACT_ONLY", "CHIME_IN", "HANDOFF"]).default("SILENT"),
  emoji: z.string().trim().max(16).optional(),
  reply: z.string().trim().max(420).optional(),
  mediaMood: z.string().trim().max(40).optional(),
});

const BUDGET_WINDOW_MS = 30 * 60 * 1000;

function stripAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function isTrivialNoise(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("/")) return true;
  if (/^https?:\/\/\S+$/i.test(trimmed)) return true;
  if (
    /^(?:ok+|oke+|okie+|uh+|uhm+|ừ+|ờ+|à+|ồ+|vâng|dạ|rồi|xong|yes|no|kk+|haha+|hihi+|hehe+|lmao|lol|vl|vcl|=\]\]|:\)\))$/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  const alnum = stripAccents(trimmed).replace(/[^a-zA-Z0-9]/g, "");
  return alnum.length < 8;
}

const EMPATHY_EMOJI_PATTERN =
  /(?:🥲|😢|😭|🥹|🥺|😔|😞|😩|😫|😤|😡|🤬|💔|🤯|😱|🤒|🤕|🥱|😴|🫠|😵‍💫|😰|😥|😓|😖|😣)/u;

/**
 * Detects short heartfelt emotional / mood expressions ("mệt quá", "nay a hơi mệt",
 * "đói quá", "buồn vãi", "toang rồi") AND emotional emojis ("🥲", "😭", "😡", "💔"...)
 * so social/party modes can respond empathetically without waiting for 3+ filler messages.
 */
export function isEmpathyOrEmotionCue(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("/")) return false;
  if (EMPATHY_EMOJI_PATTERN.test(trimmed)) return true;
  const normalized = stripAccents(trimmed).toLowerCase();
  return /\b(?:met|om|dau\s+dau|stress|ap\s+luc|buon|chan\s+(?:qua|vai|doi|ghe)|doi\s+(?:qua|bung|vai|roi)|toang|sap\s+(?:roi|prod|server)|mat\s+ngu|kiet\s+suc|chuc\s+mung|trung\s+(?:giai|so|thuong))\b/i.test(
    normalized,
  );
}

/**
 * Detects requests that clearly require full agent tools (stats/ranking, history lookup,
 * web search, image generation, polls, bills, decisions) so tool-less Tier-2 chit-chat
 * never fabricates answers from a short RAM buffer.
 */
export function isToolTaskRequest(text: string): boolean {
  const normalized = stripAccents(text).toLowerCase();
  return /(?:tong hop.*(?:tu sang|hom nay|hom qua|xep hang|tuong tac|tin nhan)|xep hang.*(?:tuong tac|tin nhan|tu nhieu|danh sach)|bang xep hang|ai\s+tuong\s+tac\s+(?:it|nhieu)|it\s+tuong\s+tac|ai\s+it\s+noi|nhac\s+nhe.*tuong\s+tac|thong ke.*(?:tuong tac|tin nhan|tu sang|hom nay|xo so)|dem\s+(?:so\s+luong\s+)?tin nhan|tim lai.*(?:lich su|hom qua|link)|tra cuu|tim kiem tren mang|ve\s+(?:cho|giup|ho)\s+.*anh|tao\s+(?:poll|binh chon|job|lich))/i.test(
    normalized,
  );
}

/**
 * 2-Tier Conversational Engagement Engine:
 * - Tier 1 (Active Floor Follow-up): recognizes natural continuations within 90–120s of the bot's reply
 *   without requiring wake-name or explicit Telegram Reply.
 * - Tier 2 (Multi-Mode Social / Lurker / Party): budget-capped, jittered, anti-collision spontaneous
 *   reactions or 1–2 line chit-chat evaluated on the fast proxy / `__utility__` lane (never pollutes main chat session).
 */
export class EngagementEngine {
  private readonly ai: EngagementAiClient;
  private readonly preferFastProxy: boolean;
  private readonly jitterMinMs: number;
  private readonly jitterMaxMs: number;
  private readonly minTier2CooldownMs: number;
  private readonly followupMinConfidence: number;
  private readonly states = new Map<number, ChatEngagementState>();
  private readonly inFlightTier2 = new Set<number>();
  private readonly inFlightFollowup = new Set<number>();

  constructor(ai: EngagementAiClient, options: EngagementEngineOptions = {}) {
    this.ai = ai;
    this.preferFastProxy = options.preferFastProxy ?? true;
    this.jitterMinMs = options.jitterMinMs ?? 1_500;
    this.jitterMaxMs = options.jitterMaxMs ?? 3_500;
    this.minTier2CooldownMs = options.minTier2CooldownMs ?? 20_000;
    this.followupMinConfidence = options.followupMinConfidence ?? 0.72;
  }

  private getState(chatId: number): ChatEngagementState {
    let state = this.states.get(chatId);
    if (!state) {
      state = {
        lastBotReplyAt: 0,
        lastBotSnippet: "",
        lastAddressedUserId: null,
        consecutiveFollowups: 0,
        floorActive: false,
        userFloors: new Map(),
        humanMessagesSinceLastTier2: 0,
        messageSeq: 0,
        lastExternalBotMsgAt: 0,
        lastTier2ActionAt: 0,
        tier2Timestamps: [],
      };
      this.states.set(chatId, state);
    }
    return state;
  }

  private pruneBucket(state: ChatEngagementState, nowMs: number): void {
    const cutoff = nowMs - BUDGET_WINDOW_MS;
    state.tier2Timestamps = state.tier2Timestamps.filter((ts) => ts >= cutoff);
  }

  public recordHumanMessage(chatId: number): void {
    const state = this.getState(chatId);
    state.messageSeq += 1;
    state.humanMessagesSinceLastTier2 += 1;
  }

  public recordExternalBotActivity(chatId: number, nowMs = Date.now()): void {
    const state = this.getState(chatId);
    state.messageSeq += 1;
    state.lastExternalBotMsgAt = nowMs;
  }

  public recordBotReply(
    chatId: number,
    replyText: string,
    addressedUserId: number | null = null,
    isFollowupTurn = false,
    nowMs = Date.now(),
  ): void {
    const state = this.getState(chatId);
    const snippet = replyText.trim().slice(0, 320);
    state.lastBotReplyAt = nowMs;
    state.lastBotSnippet = snippet;
    state.lastAddressedUserId = addressedUserId;
    state.floorActive = true;
    state.consecutiveFollowups = isFollowupTurn ? state.consecutiveFollowups + 1 : 0;

    // Maintain isolated per-user open floor so a second member chatting with the bot
    // never hijacks or wipes the first member's active follow-up conversation.
    if (addressedUserId !== null && addressedUserId > 0) {
      const prev = state.userFloors.get(addressedUserId);
      state.userFloors.set(addressedUserId, {
        lastBotReplyAt: nowMs,
        lastBotSnippet: snippet,
        consecutiveFollowups: isFollowupTurn && prev ? prev.consecutiveFollowups + 1 : 0,
        active: true,
      });
      if (state.userFloors.size > 8) {
        let oldestUid: number | null = null;
        let oldestAt = Infinity;
        for (const [uid, f] of state.userFloors) {
          if (f.lastBotReplyAt < oldestAt) {
            oldestAt = f.lastBotReplyAt;
            oldestUid = uid;
          }
        }
        if (oldestUid !== null && oldestUid !== addressedUserId) {
          state.userFloors.delete(oldestUid);
        }
      }
    }
  }

  public closeFloor(chatId: number): void {
    const state = this.getState(chatId);
    state.floorActive = false;
    state.consecutiveFollowups = 0;
    state.userFloors.clear();
  }

  public getBudgetStatus(
    chatId: number,
    mode: GroupChatMode,
    limitOverride?: GroupChatModeLimit,
    nowMs = Date.now(),
  ): {
    mode: GroupChatMode;
    usedIn30Min: number;
    maxIn30Min: number | "unlimited";
    isCustomLimit: boolean;
    humanMsgsSinceLast: number;
    minHumanMsgs: number;
    floorOpen: boolean;
  } {
    const state = this.getState(chatId);
    const profile = CHAT_MODE_PROFILES[mode];
    this.pruneBucket(state, nowMs);
    const floorOpen =
      profile.followupEnabled &&
      state.floorActive &&
      state.lastBotReplyAt > 0 &&
      nowMs - state.lastBotReplyAt <= profile.followupWindowMs &&
      state.consecutiveFollowups < profile.maxConsecutiveFollowups;
    const effectiveMax: number | "unlimited" =
      profile.tier2Kind === "none"
        ? 0
        : limitOverride !== undefined
          ? limitOverride
          : profile.maxTier2Per30Min;
    return {
      mode,
      usedIn30Min: state.tier2Timestamps.length,
      maxIn30Min: effectiveMax,
      isCustomLimit: profile.tier2Kind !== "none" && limitOverride !== undefined,
      humanMsgsSinceLast: state.humanMessagesSinceLastTier2,
      minHumanMsgs:
        limitOverride === "unlimited" && profile.tier2Kind !== "none"
          ? 1
          : profile.minHumanMessagesBetween,
      floorOpen,
    };
  }

  private async runFastLane(prompt: string): Promise<string> {
    // Route via tier="fast" (which automatically uses low-latency proxy when available AND
    // bidirectionally fails over to primary AGY on proxy timeout/error instead of silently dying).
    const res = await this.ai.generate(prompt, {
      tier: "fast",
      ...(!this.preferFastProxy ? { preferProvider: "agy" } : {}),
    });
    return res.text;
  }

  /**
   * Tier 1: Checks whether a human message sent right after the bot spoke (without wake-name or Reply)
   * is naturally continuing the conversation with the bot.
   */
  public async evaluateFollowUp(input: FollowUpInput): Promise<FollowUpDecision> {
    const profile = CHAT_MODE_PROFILES[input.mode];
    if (!profile.followupEnabled) {
      return { shouldFollowUp: false, confidence: 0, reason: "followup_disabled" };
    }

    const nowMs = input.nowMs ?? Date.now();
    const state = this.getState(input.chatId);

    // Prefer this speaker's own open floor (immune to another member talking to the bot in between),
    // falling back to the group's shared most-recent bot reply floor.
    const personalFloor = state.userFloors.get(input.speakerUserId);
    const usePersonalFloor = Boolean(personalFloor && personalFloor.active && personalFloor.lastBotReplyAt > 0);
    const activeReplyAt = usePersonalFloor ? personalFloor!.lastBotReplyAt : state.lastBotReplyAt;
    const activeSnippet = usePersonalFloor ? personalFloor!.lastBotSnippet : state.lastBotSnippet;
    const activeConsecutive = usePersonalFloor
      ? personalFloor!.consecutiveFollowups
      : state.consecutiveFollowups;
    const isFloorActive = usePersonalFloor ? true : state.floorActive && state.lastBotReplyAt > 0;

    if (!isFloorActive || activeReplyAt <= 0) {
      return { shouldFollowUp: false, confidence: 0, reason: "floor_closed" };
    }
    if (nowMs - activeReplyAt > profile.followupWindowMs) {
      if (usePersonalFloor && personalFloor) {
        personalFloor.active = false;
      } else {
        state.floorActive = false;
      }
      return { shouldFollowUp: false, confidence: 0, reason: "floor_expired" };
    }
    const effectiveMaxFollowups =
      input.limitPer30MinOverride === "unlimited"
        ? Math.max(profile.maxConsecutiveFollowups, 12)
        : profile.maxConsecutiveFollowups;
    if (activeConsecutive >= effectiveMaxFollowups) {
      if (usePersonalFloor && personalFloor) {
        personalFloor.active = false;
      } else {
        state.floorActive = false;
      }
      return { shouldFollowUp: false, confidence: 0, reason: "max_followups_reached" };
    }
    if (input.isReplyToOtherUser || input.mentionsOtherUsername) {
      return { shouldFollowUp: false, confidence: 0, reason: "directed_to_other_user" };
    }
    if (input.text.trim().length < 2) {
      return { shouldFollowUp: false, confidence: 0, reason: "too_short" };
    }
    if (this.inFlightFollowup.has(input.chatId)) {
      return { shouldFollowUp: false, confidence: 0, reason: "busy" };
    }

    this.inFlightFollowup.add(input.chatId);
    try {
      const sameUser = usePersonalFloor || state.lastAddressedUserId === input.speakerUserId;
      const secsAgo = Math.max(0, Math.round((nowMs - activeReplyAt) / 1000));
      const contextLines = input.recentTurns
        .slice(-5)
        .map((t) => `- ${t.speaker}: ${t.text.slice(0, 180)}`)
        .join("\n");

      const prompt = [
        `Bạn là bộ phân loại hội thoại siêu nhanh cho bot Telegram "${input.botWakeName}". Chỉ trả về 1 JSON object duy nhất, KHÔNG giải thích.`,
        `Bot "${input.botWakeName}" vừa nói cách đây ${secsAgo} giây:`,
        `"${activeSnippet}"`,
        "",
        "Ngữ cảnh 5 câu gần nhất:",
        contextLines || "(trống)",
        "",
        `Tin nhắn mới từ ${input.speakerName} (${sameUser ? "CHÍNH NGƯỜI bot vừa trả lời" : "thành viên khác trong nhóm"}):`,
        `"${input.text.slice(0, 300)}"`,
        "",
        "HÃY PHÁN ĐOÁN:",
        `- Chọn "followup" NẾU tin nhắn mới đang trực tiếp đáp lại, hỏi tiếp, phản biện, xác nhận, trêu lại câu bot vừa nói, HOẶC tiếp tục nhờ bot làm việc ngay nối tiếp.`,
        `- Chọn "other" NẾU họ đang nói chuyện với người khác, hoặc chỉ cười/cảm thán bâng quơ không cần bot đáp tiếp.`,
        'Trả về đúng JSON: {"intent":"followup"|"other","confidence":0.0-1.0}',
      ].join("\n");

      const raw = await this.runFastLane(prompt);
      const jsonStr = extractJsonObjectFromText(raw);
      if (!jsonStr) {
        return { shouldFollowUp: false, confidence: 0, reason: "invalid_json" };
      }
      const parsed = followupClassifierSchema.parse(JSON.parse(jsonStr));
      if (parsed.intent === "followup" && parsed.confidence >= this.followupMinConfidence) {
        return {
          shouldFollowUp: true,
          confidence: parsed.confidence,
          reason: usePersonalFloor ? "user_floor_followup_matched" : "followup_matched",
        };
      }
      // Close floor if the original interlocutor clearly moved on
      if (sameUser && parsed.intent === "other" && parsed.confidence >= 0.7) {
        if (usePersonalFloor && personalFloor) {
          personalFloor.active = false;
        } else {
          state.floorActive = false;
        }
      }
      return {
        shouldFollowUp: false,
        confidence: parsed.confidence,
        reason: "classifier_other",
      };
    } catch (err) {
      console.warn(
        `[EngagementEngine] Tier-1 follow-up classifier error (chat=${input.chatId}):`,
        err instanceof Error ? err.message : err,
      );
      return { shouldFollowUp: false, confidence: 0, reason: "classifier_error" };
    } finally {
      this.inFlightFollowup.delete(input.chatId);
    }
  }

  /**
   * Tier 2: Budget-capped, jittered, anti-collision spontaneous engagement
   * (`lurker` = reactions only, `social` = restrained 1–2 line chime-ins, `party` = energetic).
   */
  public async evaluateTier2(input: Tier2Input): Promise<Tier2Decision> {
    const profile = CHAT_MODE_PROFILES[input.mode];
    if (profile.tier2Kind === "none") {
      return { action: "SILENT", score: 0, reason: "tier2_disabled" };
    }
    if (this.inFlightTier2.has(input.chatId)) {
      return { action: "SILENT", score: 0, reason: "busy" };
    }
    const empathyCue = isEmpathyOrEmotionCue(input.text);
    if (!empathyCue && isTrivialNoise(input.text)) {
      return { action: "SILENT", score: 0, reason: "trivial_noise" };
    }

    const state = this.getState(input.chatId);
    const nowMs = input.nowMs ?? Date.now();
    this.pruneBucket(state, nowMs);

    // Tool-requiring task requests must NEVER be answered by tool-less Tier-2 from a short RAM snippet.
    // If the bot was actively conversing within the last 3 minutes, hand off to full handleAiQuery; else stay silent.
    if (isToolTaskRequest(input.text)) {
      const recentConversation =
        state.lastBotReplyAt > 0 && nowMs - state.lastBotReplyAt <= 180_000;
      if (recentConversation && profile.tier2Kind === "chime_in") {
        return { action: "HANDOFF", score: 10, reason: "tool_task_handoff" };
      }
      return { action: "SILENT", score: 0, reason: "tool_task_requires_wake" };
    }

    if (
      this.minTier2CooldownMs > 0 &&
      state.lastTier2ActionAt > 0 &&
      nowMs - state.lastTier2ActionAt < this.minTier2CooldownMs
    ) {
      return { action: "SILENT", score: 0, reason: "min_cooldown_active" };
    }

    const minMsgsRequired =
      input.limitPer30MinOverride === "unlimited" ||
      (empathyCue && profile.tier2Kind === "chime_in")
        ? 1
        : profile.minHumanMessagesBetween;
    if (state.humanMessagesSinceLastTier2 < minMsgsRequired) {
      return { action: "SILENT", score: 0, reason: "min_human_msgs_not_met" };
    }

    const effectiveMax: number | "unlimited" =
      input.limitPer30MinOverride !== undefined
        ? input.limitPer30MinOverride
        : profile.maxTier2Per30Min;
    if (effectiveMax !== "unlimited" && state.tier2Timestamps.length >= effectiveMax) {
      return { action: "SILENT", score: 0, reason: "budget_exhausted" };
    }

    // Deterministic 0ms fast-path for photo captions that clearly ask about image content or request crop/face-id:
    // Tier-2 is blind to image pixels, so hand straight off to Vision + FaceId in social/party modes (respecting mute & budget).
    if (
      input.isPhotoCaptionOnly &&
      profile.tier2Kind === "chime_in" &&
      isPhotoQuestionOrTask(input.text.replace(/^\[Gửi ảnh kèm chú thích\]:\s*/i, ""))
    ) {
      if (input.isMutedNow && (await input.isMutedNow())) {
        return { action: "SILENT", score: 0, reason: "muted" };
      }
      state.lastTier2ActionAt = nowMs;
      state.humanMessagesSinceLastTier2 = 0;
      state.tier2Timestamps.push(nowMs);
      return { action: "HANDOFF", score: 9, reason: "photo_question_handoff" };
    }

    this.inFlightTier2.add(input.chatId);
    try {
      const seqBefore = state.messageSeq;
      const extBotBefore = state.lastExternalBotMsgAt;

      // Anti-collision jitter: yield cleanly if humans burst-chat or another bot (Nở / Linh Nhi) jumps in
      const jitterRange = Math.max(0, this.jitterMaxMs - this.jitterMinMs);
      const jitterMs =
        this.jitterMaxMs > 0
          ? this.jitterMinMs + Math.floor(Math.random() * (jitterRange + 1))
          : 0;
      if (jitterMs > 0) {
        await new Promise((r) => setTimeout(r, jitterMs));
      }

      if (state.messageSeq !== seqBefore || state.lastExternalBotMsgAt !== extBotBefore) {
        return { action: "SILENT", score: 0, reason: "yielded_to_new_activity" };
      }
      if (input.isMutedNow && (await input.isMutedNow())) {
        return { action: "SILENT", score: 0, reason: "muted" };
      }

      const recentLines = input.recentTurns
        .slice(-10)
        .map((t) => `- ${t.speaker}: ${t.text.slice(0, 180)}`)
        .join("\n");

      const modeInstructions =
        profile.tier2Kind === "react_only"
          ? "CHẾ ĐỘ LURKER: CHỈ được chọn `SILENT` hoặc `REACT_ONLY` (tuyệt đối KHÔNG chọn `CHIME_IN`)."
          : input.mode === "party"
            ? "CHẾ ĐỘ PARTY (hoạt náo): Nếu có kèo vui/cà khịa/chém gió hợp gu (score >= 7), chọn `CHIME_IN` với 1-2 câu thật duyên, tự nhiên (không sến, không gượng) và có thể gợi ý `mediaMood` (vd: cuoi / chay / ca khia / soc)."
            : "CHẾ ĐỘ SOCIAL (nói chuyện phiếm có chừng mực): Chỉ chọn `CHIME_IN` khi score >= 8 (có câu hỏi mở, kèo vui rõ ràng hoặc chỗ tung hứng thật duyên). Nếu chỉ hơi vui (score 5-7), ưu tiên `REACT_ONLY`.";

      const prompt = [
        `Bạn là bộ điều phối tương tác tự nhiên của bot Telegram "${input.botWakeName}". Chỉ trả về 1 JSON object hợp lệ, KHÔNG giải thích thêm.`,
        modeInstructions,
        "",
        "QUY TẮC BẮT BUỘC:",
        "- Nếu nhóm đang xử lý sự cố gấp, tranh cãi căng thẳng, hoặc nói chuyện riêng tư nghiêm túc -> BẮT BUỘC `score: 0, action: \"SILENT\"`.",
        "- Không spam, không giải thích dài dòng, không dùng Markdown (`**`, `*`, `_`, `` ` ``) trong `reply`, không thêm tiền tố \"🤖 OSIN:\".",
        "- BẠN KHÔNG CÓ CÔNG CỤ tra cứu lịch sử/thống kê/tìm web/vẽ ảnh/tag thành viên ở chế độ góp chuyện nhanh này — TUYỆT ĐỐI KHÔNG tự bịa số liệu hay trả lời kiểu 'em chỉ thấy vài tin gần nhất'. Nếu người dùng đang trực tiếp nhờ bot làm việc cần công cụ thật (thống kê ai tương tác ít/nhiều, tìm lịch sử, tra web, vẽ ảnh, nhắc thành viên, tạo lịch/poll, kiểm tra luật...) -> chọn `score: 9, action: \"HANDOFF\"` để hệ thống chuyển ngay sang trợ lý đầy đủ công cụ! Nếu chỉ là 2 thành viên nói chuyện riêng với nhau -> chọn `score: 0, action: \"SILENT\"`.",
        ...(input.isPhotoCaptionOnly
          ? [
              "- LƯU Ý ẢNH ĐÍNH KÈM: Bạn CHỈ đọc được chú thích (caption), KHÔNG nhìn thấy nội dung ảnh — TUYỆT ĐỐI không bịa chi tiết trong ảnh! Nếu người dùng đang đặt câu hỏi về nội dung ảnh (vd: 'có ai trong ảnh', 'đây có phải...', 'ảnh gì đây', 'nhìn xem...') HOẶC nhờ nhận diện/cắt/crop/chỉnh sửa ảnh -> BẮT BUỘC chọn `score: 9, action: \"HANDOFF\"` để hệ thống tải ảnh thật và đưa sang AI Vision + quét mặt xử lý! Nếu chỉ chia sẻ ảnh bình thường không hỏi/nhờ gì -> ưu tiên `SILENT` hoặc `REACT_ONLY`.",
            ]
          : []),
        ...(input.isVoiceTranscript
          ? [
              input.voiceEchoed
                ? "- LƯU Ý TIN NHẮN THOẠI: Hệ thống ĐÃ chép lời và gửi văn bản ra nhóm. CHỈ chọn `CHIME_IN` khi câu nói đáng góp chuyện hoặc hỏi/nhờ bot; nếu là cuộc trao đổi giữa các thành viên khác -> chọn `SILENT`."
                : "- LƯU Ý TIN NHẮN THOẠI: Đây là tin nhắn thoại người dùng vừa gửi (bot CHƯA in text ra nhóm). Nếu người dùng đang nhờ bot làm việc, gọi ai đó, làm thơ, đặt câu hỏi hoặc nói chuyện hướng về bot (vd 'đi em', 'cho anh', 'nhé em') -> chấm điểm >= 8 và chọn `CHIME_IN` để đáp lại tự nhiên; CHỈ chọn `SILENT` khi rõ ràng họ đang nói chuyện riêng với thành viên khác hoặc câu bị nhiễu vô nghĩa.",
            ]
          : []),
        ...(empathyCue && profile.tier2Kind === "chime_in"
          ? [
              "- TÍN HIỆU CẢM XÚC/TÂM SỰ: Thành viên đang chia sẻ cảm xúc thật (mệt/ốm/buồn/đói/toang/tin vui...). Nếu phù hợp ngữ cảnh nhóm, hãy chấm điểm cao (>= 8) và chọn `CHIME_IN` để hỏi thăm/động viên tự nhiên 1-2 câu có tâm.",
            ]
          : []),
        ...(input.rulesHint ? [`- Lưu ý RULES nhóm: ${input.rulesHint.slice(0, 500)}`] : []),
        ...(input.memberInsightsSummary
          ? [`- Gợi ý gu giao tiếp ngầm của ${input.speakerName} (không nhắc công khai): ${input.memberInsightsSummary}`]
          : []),
        "",
        "10 tin nhắn gần nhất trong nhóm:",
        recentLines || "(trống)",
        ...(input.replyContext ? ["", input.replyContext] : []),
        "",
        `Tin nhắn mới nhất từ ${input.speakerName}: "${input.text.slice(0, 320)}"`,
        "",
        'Trả về đúng JSON: {"score":0-10,"action":"SILENT"|"REACT_ONLY"|"CHIME_IN"|"HANDOFF","emoji":"🤣","reply":"1-2 câu ngắn nếu CHIME_IN","mediaMood":"tùy chọn"}',
      ].join("\n");

      const raw = await this.runFastLane(prompt);
      const jsonStr = extractJsonObjectFromText(raw);
      if (!jsonStr) {
        return { action: "SILENT", score: 0, reason: "invalid_json" };
      }
      const parsed = tier2ScorerSchema.parse(JSON.parse(jsonStr));

      // Enforce deterministic thresholds per mode
      let finalAction = parsed.action;
      if (profile.tier2Kind === "react_only" && (finalAction === "CHIME_IN" || finalAction === "HANDOFF")) {
        finalAction = "REACT_ONLY";
      }
      if (finalAction === "HANDOFF" && parsed.score < profile.minChimeScore) {
        finalAction = "SILENT";
      }
      if (finalAction === "CHIME_IN" && (parsed.score < profile.minChimeScore || !parsed.reply)) {
        finalAction = parsed.score >= 5 ? "REACT_ONLY" : "SILENT";
      }
      if (finalAction === "REACT_ONLY" && parsed.score < 5) {
        finalAction = "SILENT";
      }

      if (finalAction === "SILENT") {
        return { action: "SILENT", score: parsed.score, reason: "scorer_silent" };
      }

      const actionNow = input.nowMs ?? Date.now();
      this.pruneBucket(state, actionNow);
      state.lastTier2ActionAt = actionNow;
      state.humanMessagesSinceLastTier2 = 0;

      // In social/party modes, REACT_ONLY does not consume the 30-min text CHIME_IN budget
      if (finalAction === "CHIME_IN" || finalAction === "HANDOFF" || profile.tier2Kind === "react_only") {
        state.tier2Timestamps.push(actionNow);
      }

      if (finalAction === "HANDOFF") {
        return {
          action: "HANDOFF",
          score: parsed.score,
          reason: "scorer_tool_handoff",
        };
      }

      if (finalAction === "CHIME_IN") {
        return {
          action: "CHIME_IN",
          score: parsed.score,
          reply: parsed.reply,
          emoji: parsed.emoji,
          mediaMood: profile.allowPartyMedia ? parsed.mediaMood : undefined,
          reason: "chime_in",
        };
      }

      return {
        action: "REACT_ONLY",
        score: parsed.score,
        emoji: parsed.emoji || "👀",
        reason: "react_only",
      };
    } catch (err) {
      console.warn(
        `[EngagementEngine] Tier-2 scorer error (chat=${input.chatId}):`,
        err instanceof Error ? err.message : err,
      );
      return { action: "SILENT", score: 0, reason: "scorer_error" };
    } finally {
      this.inFlightTier2.delete(input.chatId);
    }
  }
}
