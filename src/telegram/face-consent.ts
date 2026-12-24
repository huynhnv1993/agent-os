import crypto from "node:crypto";
import { InlineKeyboard, type Context } from "grammy";
import { calibrateFaceConfidencePct, type FaceMatchResult, type FaceSlotAnalysis } from "../storage/face-store.js";
import type { FaceGuardMode } from "../storage/knowledge-store.js";

export type FaceConsentActionKind = "edit" | "ai_edit" | "savememe";

export interface PendingFaceConsent {
  id: string;
  chatId: number;
  requesterUserId: number;
  requesterName: string;
  actionKind: FaceConsentActionKind;
  requestSummary: string;
  targets: Array<{ userId: number; displayName: string; username?: string | undefined; similarity: number }>;
  requiredApproverIds: Set<number>;
  approvedByIds: Set<number>;
  onApproved: () => Promise<void>;
  onCleanup?: (() => Promise<void>) | undefined;
  expiresAtMs: number;
  resolved: boolean;
}

export interface CreateFaceConsentInput {
  chatId: number;
  requesterUserId: number;
  requesterName: string;
  actionKind: FaceConsentActionKind;
  requestSummary: string;
  matchedOthers: FaceMatchResult[];
  onApproved: () => Promise<void>;
  onCleanup?: (() => Promise<void>) | undefined;
  ttlMs?: number | undefined;
}

export interface FaceConsentDecisionResult {
  status: "approved_complete" | "approved_partial" | "denied" | "unauthorized" | "expired_or_missing";
  message: string;
  remainingTargets?: string[] | undefined;
}

const DEFAULT_CONSENT_TTL_MS = 10 * 60_000; // 10 minutes
const TATTLE_COOLDOWN_MS = 60_000; // 60s cooldown per (chat, target)

function stripAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

export function formatMemberTag(m: { username?: string | undefined; displayName: string }): string {
  if (m.username) {
    const clean = m.username.replace(/^@/, "");
    return `@${clean}`;
  }
  return m.displayName;
}

const DISPARAGING_CUE_PATTERNS: readonly RegExp[] = [
  /\b(?:xau\s+(?:trai|gai|vai|qua|dien|gom|hoac|nhu)|mat\s+(?:ngu|ngo|deu|gian|nhu|xau)|nhin\s+nhu\s+(?:cho|lon|khi|ma|con)|trong\s+nhu\s+(?:cho|lon|khi|ma))\b/i,
  /\b(?:dim\s+hang|boc\s+phot|noi\s+xau|che\s+bai|che\s+gieu|beu\s+rieu|troll\s+mat|mat\s+nay\s+(?:di|nhin|trung))\b/i,
  /\b(?:beo\s+(?:nhu|qua|vai|u)|lun\s+(?:tit|qua|vai)|hoi\s+nach|dau\s+hoi|thang\s+(?:nay|kia)\s+(?:ngu|xau|hen|ban|deu))\b/i,
  /\b(?:che\s+(?:anh|mat|no|hinh)\s+(?:thanh|sang|cho|di)|ghep\s+mat\s+(?:no|thang|con)|lam\s+meme\s+(?:dim|troll|che))\b/i,
];

/**
 * Deterministic 0ms detector for captions/messages that appear to mock, insult,
 * or disparage a pictured member (used by Soft Reputation Shield in `full` mode).
 */
export function detectDisparagingCaption(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 4) return false;
  const norm = stripAccents(clean);
  return DISPARAGING_CUE_PATTERNS.some((re) => re.test(norm));
}

/**
 * Formats spatially ordered face slot analysis (ADR-3) for injection into the AI prompt:
 * - Reports EXACT total detected face count + left-to-right spatial positions (`Mặt #1 bên trái`, `Mặt #2 bên phải`);
 * - Separates Hard Confirmed (`high`) from Soft Candidate (`borderline`/`candidate`) so AI hedges soft guesses cleanly
 *   and ONLY applies Reputation Shield / gentle tattle to confirmed (`high`) faces of other members;
 * - Informs the AI about `crop_face` slot indices when the user asks to crop a specific person.
 */
export function formatSpatialFaceContextForPrompt(
  slots: FaceSlotAnalysis[],
  senderUserId: number,
  senderName: string,
  guardMode: FaceGuardMode,
): string | undefined {
  if (slots.length === 0) return undefined;

  const slotDescriptions = slots.map((slot) => {
    const m = slot.match;
    if (!m) {
      return `• Mặt #${slot.index} (${slot.positionLabel}): Chưa khớp với hồ sơ sinh trắc học nào đã đăng ký.`;
    }
    const pct = calibrateFaceConfidencePct(m.similarity);
    const rawCos = m.similarity.toFixed(2);
    const selfNote = m.userId === senderUserId ? " — chính là người gửi ảnh" : "";
    if (m.confidence === "high") {
      return `• Mặt #${slot.index} (${slot.positionLabel}): XÁC NHẬN là ${formatMemberTag(m)} (${m.displayName}, tin cậy ${pct}% [cos ${rawCos}]${selfNote}).`;
    }
    const sampleHint = m.sampleCount && m.sampleCount <= 2 ? `, hồ sơ mới có ${m.sampleCount}/5 mẫu` : "";
    const marginHint = m.margin !== undefined ? `, vượt trội +${Math.round(m.margin * 100)}% so với người kế tiếp` : "";
    return `• Mặt #${slot.index} (${slot.positionLabel}): NGHI NGỜ KHẢ NĂNG CAO là ${formatMemberTag(m)} (${m.displayName}, tin cậy mềm ${pct}% [cos ${rawCos}]${marginHint}${sampleHint}${selfNote}) — chưa đạt ngưỡng cứng, hãy nói theo kiểu phỏng đoán nhẹ và hỏi xác nhận, KHÔNG khẳng định 100%.`;
  });

  const confirmedOthers = slots
    .map((s) => s.match)
    .filter((m): m is FaceMatchResult => Boolean(m && m.confidence === "high" && m.userId !== senderUserId));

  const lines = [
    `[NHẬN DIỆN KHUÔN MẶT SINH TRẮC HỌC]: Hệ thống phát hiện TỔNG CỘNG ${slots.length} khuôn mặt (sắp từ trái sang phải):`,
    ...slotDescriptions,
    `- Nếu người dùng yêu cầu cắt/crop khuôn mặt từ ảnh này, dùng action \`crop_face\` (truyền \`target\` hoặc \`faceIndex\` tương ứng số thứ tự Mặt #1..#${slots.length} ở trên).`,
  ];

  if (confirmedOthers.length > 0) {
    // Deduplicate tags by userId
    const seen = new Set<number>();
    const uniqueOthers = confirmedOthers.filter((m) => {
      if (seen.has(m.userId)) return false;
      seen.add(m.userId);
      return true;
    });
    const otherTags = uniqueOthers.map((m) => formatMemberTag(m)).join(", ");
    lines.push(
      `- TUYỆT ĐỐI KHÔNG hùa theo nói xấu, chê bai ngoại hình, chế giễu ác ý hay đặt điều về ${otherTags}.`,
      `- Nếu ${senderName} đòi chỉnh sửa/chế/crop ảnh có mặt ${otherTags}, hệ thống sẽ yêu cầu chính chủ ${otherTags} (hoặc chủ bot) bấm đồng ý trước.`,
    );
    if (guardMode === "full") {
      lines.push(
        `- CHẾ ĐỘ BẢO VỆ NHẸ NHÀNG (full): Nếu thấy ${senderName} đang nói xấu, dìm hàng hoặc trêu quá đà bằng ảnh của ${otherTags}, hãy khéo léo nhắc nhẹ và tag ${otherTags} theo giọng vui vẻ, dí dỏm — KHÔNG gắt gỏng. Nếu chỉ là ảnh bình thường/kỷ niệm vui thì trả lời tự nhiên, KHÔNG cần mách.`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Formats detected biometric matches for injection into the AI agent prompt so the bot:
 * 1) Knows exactly who is in the photo;
 * 2) Refuses to join in mocking/disparaging a registered member;
 * 3) Gently notifies ("mách nhẹ nhàng") the pictured member in `full` mode if someone mocks them.
 */
export function formatFaceContextForPrompt(
  matches: FaceMatchResult[],
  senderUserId: number,
  senderName: string,
  guardMode: FaceGuardMode,
): string | undefined {
  if (matches.length === 0) return undefined;
  const list = matches
    .map((m) => {
      const pct = calibrateFaceConfidencePct(m.similarity);
      const selfNote = m.userId === senderUserId ? " (chính là người gửi ảnh)" : "";
      return `${formatMemberTag(m)} (${m.displayName}, tin cậy ${pct}%${selfNote})`;
    })
    .join(", ");

  const others = matches.filter((m) => m.userId !== senderUserId);
  if (others.length === 0) {
    return `[NHẬN DIỆN KHUÔN MẶT SINH TRẮC HỌC]: Ảnh có khuôn mặt của ${list}. Người gửi đang dùng ảnh của chính mình.`;
  }

  const otherTags = others.map((m) => formatMemberTag(m)).join(", ");
  const lines = [
    `[NHẬN DIỆN KHUÔN MẶT SINH TRẮC HỌC]: Trong ảnh có khuôn mặt của thành viên nhóm: ${list}. Người gửi ảnh là ${senderName} (KHÔNG phải chính chủ trong ảnh).`,
    `- TUYỆT ĐỐI KHÔNG hùa theo nói xấu, chê bai ngoại hình, chế giễu ác ý hay đặt điều về ${otherTags}.`,
    `- Nếu ${senderName} đòi chỉnh sửa/chế ảnh có mặt ${otherTags}, hệ thống sẽ yêu cầu chính chủ ${otherTags} (hoặc chủ bot) bấm đồng ý trước.`,
  ];
  if (guardMode === "full") {
    lines.push(
      `- CHẾ ĐỘ BẢO VỆ NHẸ NHÀNG (full): Nếu thấy ${senderName} đang nói xấu, dìm hàng hoặc trêu quá đà bằng ảnh của ${otherTags}, hãy khéo léo nhắc nhẹ và tag ${otherTags} theo giọng vui vẻ, dí dỏm (vd: "Ơ kìa ${otherTags} ơi, hình như ${senderName} đang đem ảnh lên bàn tán nhẹ này, vào xác nhận giúp em cái nhé 😅") — KHÔNG gắt gỏng, KHÔNG làm căng thẳng nhóm. Nếu chỉ là ảnh bình thường/kỷ niệm vui thì trả lời tự nhiên, KHÔNG cần mách.`,
    );
  }
  return lines.join("\n");
}

/**
 * Manages temporary Inline-Keyboard consent approvals when a user tries to edit
 * or save-as-meme a photo containing another registered member's face.
 *
 * Approval authority:
 * - Each pictured member (`userId in requiredApproverIds`) approves their own face;
 * - Bot Owner (`ownerTelegramIds`) can approve or deny the entire request on behalf of the group;
 * - Any single denial from a pictured member OR Bot Owner cancels immediately.
 */
export class FaceConsentManager {
  private readonly ownerIds: ReadonlySet<number>;
  private readonly pending = new Map<string, PendingFaceConsent>();
  private readonly tattleCooldowns = new Map<string, number>();

  constructor(ownerTelegramIds: ReadonlySet<number>) {
    this.ownerIds = ownerTelegramIds;
  }

  public pruneExpired(nowMs = Date.now()): void {
    for (const [id, req] of this.pending) {
      if (req.resolved || nowMs >= req.expiresAtMs) {
        this.pending.delete(id);
        if (!req.resolved && req.onCleanup) {
          void req.onCleanup().catch(() => undefined);
        }
      }
    }
    // Evict stale tattle cooldown entries (> 6h) to prevent unbounded RAM growth
    for (const [key, lastMs] of this.tattleCooldowns) {
      if (nowMs - lastMs > 6 * 3_600_000) {
        this.tattleCooldowns.delete(key);
      }
    }
  }

  public get pendingCount(): number {
    this.pruneExpired();
    return this.pending.size;
  }

  public createPendingRequest(
    input: CreateFaceConsentInput,
    nowMs = Date.now(),
  ): { consent: PendingFaceConsent; promptText: string; keyboard: InlineKeyboard } {
    this.pruneExpired(nowMs);
    const id = `${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const ttlMs = input.ttlMs ?? DEFAULT_CONSENT_TTL_MS;

    const targets = input.matchedOthers.map((m) => ({
      userId: m.userId,
      displayName: m.displayName,
      username: m.username,
      similarity: m.similarity,
    }));

    const consent: PendingFaceConsent = {
      id,
      chatId: input.chatId,
      requesterUserId: input.requesterUserId,
      requesterName: input.requesterName,
      actionKind: input.actionKind,
      requestSummary: input.requestSummary.trim().slice(0, 220),
      targets,
      requiredApproverIds: new Set(targets.map((t) => t.userId)),
      approvedByIds: new Set(),
      onApproved: input.onApproved,
      onCleanup: input.onCleanup,
      expiresAtMs: nowMs + ttlMs,
      resolved: false,
    };

    this.pending.set(id, consent);

    const actionVerb =
      input.actionKind === "savememe"
        ? "lưu làm meme nhóm"
        : "chỉnh sửa/chế ảnh";
    const targetList = targets
      .map((t) => `${formatMemberTag(t)} (${calibrateFaceConfidencePct(t.similarity)}%)`)
      .join(", ");

    const promptText = [
      `🛡️ Phát hiện khuôn mặt của ${targetList} trong ảnh!`,
      `• Người yêu cầu: ${input.requesterName}`,
      `• Mục đích (${actionVerb}): "${consent.requestSummary || "(không có ghi chú)"}"`,
      `• Mời chính chủ ${targets.map(formatMemberTag).join(", ")} (hoặc chủ bot) bấm xác nhận trong vòng 10 phút:`,
    ].join("\n");

    const keyboard = new InlineKeyboard()
      .text("✅ Đồng ý cho phép", `fc:ok:${id}`)
      .text("❌ Từ chối", `fc:no:${id}`);

    return { consent, promptText, keyboard };
  }

  /**
   * Core authorization & state transition logic (purely testable without Telegram network).
   */
  public async decide(
    consentId: string,
    decision: "ok" | "no",
    clicker: { userId: number; displayName: string },
    nowMs = Date.now(),
  ): Promise<FaceConsentDecisionResult> {
    this.pruneExpired(nowMs);
    const req = this.pending.get(consentId);
    if (!req || req.resolved || nowMs >= req.expiresAtMs) {
      return {
        status: "expired_or_missing",
        message: "⏳ Yêu cầu xin phép này đã hết hạn hoặc đã được xử lý trước đó.",
      };
    }

    const isOwner = this.ownerIds.has(clicker.userId);
    const isTarget = req.requiredApproverIds.has(clicker.userId);
    if (!isOwner && !isTarget) {
      return {
        status: "unauthorized",
        message: "⛔ Chỉ chính chủ có mặt trong ảnh hoặc chủ bot mới được duyệt yêu cầu này!",
      };
    }

    if (decision === "no") {
      req.resolved = true;
      this.pending.delete(consentId);
      if (req.onCleanup) {
        await req.onCleanup().catch(() => undefined);
      }
      return {
        status: "denied",
        message: `❌ ${clicker.displayName} đã từ chối cho ${req.requesterName} sử dụng ảnh này. Đã huỷ yêu cầu!`,
      };
    }

    // Approved!
    if (isOwner) {
      for (const uid of req.requiredApproverIds) {
        req.approvedByIds.add(uid);
      }
    } else {
      req.approvedByIds.add(clicker.userId);
    }

    const missing = req.targets.filter((t) => !req.approvedByIds.has(t.userId));
    if (missing.length > 0) {
      const remainingTags = missing.map(formatMemberTag);
      return {
        status: "approved_partial",
        remainingTargets: remainingTags,
        message: `✅ ${clicker.displayName} đã đồng ý! Vẫn đang chờ xác nhận từ: ${remainingTags.join(", ")}.`,
      };
    }

    req.resolved = true;
    this.pending.delete(consentId);
    // Execute deferred approved action
    void req.onApproved().catch((err) => {
      console.error("[FaceConsentManager] Deferred action failed:", err);
    });

    return {
      status: "approved_complete",
      message: `✅ ${clicker.displayName} đã đồng ý! Đang thực hiện yêu cầu của ${req.requesterName}...`,
    };
  }

  /**
   * Builds a gentle, playful notification ("mách nhẹ nhàng") when someone posts a photo
   * of another member with disparaging caption in `full` guard mode, respecting a 60s cooldown.
   */
  public buildGentleTattleIfAllowed(
    chatId: number,
    senderName: string,
    matchedOthers: FaceMatchResult[],
    nowMs = Date.now(),
  ): string | null {
    const eligible = matchedOthers.filter((m) => {
      const key = `${chatId}:${m.userId}`;
      const last = this.tattleCooldowns.get(key) ?? 0;
      return nowMs - last >= TATTLE_COOLDOWN_MS;
    });
    if (eligible.length === 0) return null;

    for (const m of eligible) {
      this.tattleCooldowns.set(`${chatId}:${m.userId}`, nowMs);
    }

    const tags = eligible.map(formatMemberTag).join(", ");
    return `👀 Ơ kìa ${tags} ơi, hình như ${senderName} vừa mang ảnh của nhà mình lên "dìm hàng" nhẹ kìa — em mách nhẹ cho biết để vào kiểm tra nha 😅`;
  }

  /**
   * Telegram callback_query handler for Inline Keyboard buttons `fc:ok:<id>` & `fc:no:<id>`.
   */
  public async handleCallbackQuery(
    ctx: Context,
    decision: "ok" | "no",
    consentId: string,
    getDisplayName: (ctx: Context) => string,
  ): Promise<void> {
    const from = ctx.from;
    if (!from) return;

    const clickerName = getDisplayName(ctx);
    const result = await this.decide(consentId, decision, {
      userId: from.id,
      displayName: clickerName,
    });

    if (result.status === "unauthorized" || result.status === "expired_or_missing") {
      await ctx.answerCallbackQuery({ text: result.message, show_alert: true }).catch(() => undefined);
      return;
    }

    await ctx.answerCallbackQuery({
      text: result.status === "denied" ? "Đã từ chối yêu cầu." : "Đã ghi nhận xác nhận!",
    }).catch(() => undefined);

    if (result.status === "approved_partial") {
      const existing = ctx.callbackQuery?.message && "text" in ctx.callbackQuery.message
        ? ctx.callbackQuery.message.text ?? ""
        : "";
      const baseText = existing.split("\n\n📌")[0] ?? existing;
      const updatedText = `${baseText}\n\n📌 ${result.message}`;
      const kb = new InlineKeyboard()
        .text("✅ Đồng ý cho phép", `fc:ok:${consentId}`)
        .text("❌ Từ chối", `fc:no:${consentId}`);
      await ctx.editMessageText(updatedText, { reply_markup: kb }).catch(() => undefined);
      return;
    }

    await ctx.editMessageText(result.message).catch(() => undefined);
  }
}
