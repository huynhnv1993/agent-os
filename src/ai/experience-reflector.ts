import { z } from "zod";
import type {
  AnalyticsEngineDb,
  ExperienceNoteRecord,
  PredictionLedgerRecord,
} from "../storage/analytics-engine-db.js";
import type { LessonQueueStore } from "../storage/lesson-queue.js";
import { detectDomainFromText, ensureDefaultPlaybooks } from "./default-playbooks.js";
import { extractJsonObjectFromText, trimAtWordBoundary } from "./member-profiler.js";

export interface ReflectorAiClient {
  generate(
    prompt: string,
    options?: {
      sessionKey?: string;
      tier?: "fast" | "balanced" | "reasoning";
    },
  ): Promise<{ text: string }>;
}

const reflectionOutputSchema = z.object({
  triggerPattern: z.string().min(3).max(160),
  mistakeSummary: z.string().min(3).max(220),
  lessonText: z.string().min(8).max(260),
  confidence: z.number().min(0.5).max(0.99).default(0.78),
});

export interface PostMortemReflectionResult {
  domain: string;
  evaluatedCount: number;
  hitCount: number;
  savedLesson: ExperienceNoteRecord | null;
  promotedToQueue: boolean;
  summary: string;
}

/**
 * Closed-Loop Self-Reflection & Experience-Distillation Engine (v12):
 * - Automatically extracts evidence-backed lessons into `experience_notes` (L2 safe memory)
 *   from BOTH evaluated analytical predictions AND real-time behavioral corrections.
 * - Tracks `applied -> helped / regressed` feedback per chat turn and auto-retires ineffective lessons.
 * - Promotes repeatedly proven lessons (`helped >= 2`, `regressed == 0`) to L1 `/lessons` for Admin rule promotion.
 */
export class ExperienceReflector {
  private readonly analyticsDb: AnalyticsEngineDb;
  private readonly lessonQueue: LessonQueueStore | undefined;
  private readonly ai: ReflectorAiClient | undefined;
  /** Tracks which `experience_notes` IDs were injected per `(chatId, userId)` to prevent multi-user cross-talk (Audit H-2) */
  private readonly lastAppliedByKey = new Map<string, { ids: string[]; atMs: number }>();

  private feedbackKey(chatId: number, userId?: number): string {
    return `${chatId}:${userId ?? 0}`;
  }

  private rememberApplied(chatId: number, userId: number | undefined, ids: string[]): void {
    const nowMs = Date.now();
    for (const [k, entry] of this.lastAppliedByKey) {
      if (nowMs - entry.atMs > 15 * 60_000) {
        this.lastAppliedByKey.delete(k);
      }
    }
    const key = this.feedbackKey(chatId, userId);
    this.lastAppliedByKey.delete(key);
    this.lastAppliedByKey.set(key, { ids, atMs: nowMs });
    if (this.lastAppliedByKey.size > 250) {
      const oldestKey = this.lastAppliedByKey.keys().next().value;
      if (oldestKey) this.lastAppliedByKey.delete(oldestKey);
    }
  }

  constructor(
    analyticsDb: AnalyticsEngineDb,
    options?: {
      lessonQueue?: LessonQueueStore | undefined;
      ai?: ReflectorAiClient | undefined;
    },
  ) {
    this.analyticsDb = analyticsDb;
    this.lessonQueue = options?.lessonQueue;
    this.ai = options?.ai;
  }

  /**
   * Builds a compact `<verified_lessons_and_playbook>` block for the AI prompt,
   * recording which experience IDs were applied on this turn for subsequent verification/decay.
   */
  public preparePromptContext(
    chatId: number,
    userPrompt: string,
    explicitDomain?: string,
    userId?: number,
  ): {
    contextBlock?: string | undefined;
    appliedExperienceIds: string[];
    detectedDomain?: string | undefined;
  } {
    ensureDefaultPlaybooks(this.analyticsDb, chatId);
    const domain = explicitDomain ?? detectDomainFromText(userPrompt);
    const experiences = this.analyticsDb.searchRelevantExperiences(chatId, userPrompt, domain, 3);
    const playbook = domain ? this.analyticsDb.getPlaybook(chatId, domain) : null;

    if (!playbook && experiences.length === 0) {
      return { appliedExperienceIds: [], detectedDomain: domain };
    }

    const lines: string[] = [];
    if (playbook) {
      lines.push(
        `[DOMAIN PLAYBOOK — ${playbook.title} (${playbook.domainClass})]`,
        playbook.methodologyMd,
        ...(playbook.pitfalls.length > 0
          ? [`Bẫy lập luận cần tránh: ${playbook.pitfalls.slice(0, 3).join(" | ")}`]
          : []),
      );
    }

    const appliedIds: string[] = [];
    if (experiences.length > 0) {
      lines.push("[KINH NGHIỆM ĐÃ TỰ RÚT RA TỪ THỰC TẾ (L2 — ƯU TIÊN ÁP DỤNG)]:");
      for (const exp of experiences) {
        appliedIds.push(exp.id);
        const track =
          exp.helpedCount > 0 || exp.regressedCount > 0
            ? ` (hiệu quả: +${exp.helpedCount}/-${exp.regressedCount})`
            : "";
        lines.push(`- [${exp.domain}] ${exp.lessonText}${track}`);
      }
      this.analyticsDb.recordExperienceOutcome(chatId, appliedIds, "applied");
      this.rememberApplied(chatId, userId, appliedIds);
    }

    return {
      contextBlock: lines.join("\n").slice(0, 1000),
      appliedExperienceIds: appliedIds,
      detectedDomain: domain,
    };
  }

  /**
   * Marks previously applied experiences for `(chatId, userId)` as `regressed` (auto-retires if failing repeatedly),
   * or `helped` when the SAME speaker moves on cleanly without correction (Audit H-2: zero multi-user cross-talk).
   * Always consumes the tracked entry so a single application is NEVER double-credited across multiple turns!
   * When an active lesson reaches `helped >= 2 && regressed == 0`, automatically queues it for L1 Admin review (`/lessons`).
   */
  public recordTurnFeedback(
    chatId: number,
    outcome: "helped" | "regressed",
    userId?: number,
  ): { retiredIds: string[]; promotedIds: string[] } {
    const key = this.feedbackKey(chatId, userId);
    const recent = this.lastAppliedByKey.get(key);
    if (!recent) {
      return { retiredIds: [], promotedIds: [] };
    }
    this.lastAppliedByKey.delete(key);
    if (Date.now() - recent.atMs > 15 * 60_000) {
      return { retiredIds: [], promotedIds: [] };
    }

    const res = this.analyticsDb.recordExperienceOutcome(chatId, recent.ids, outcome);
    const promotedIds: string[] = [];

    if (outcome === "helped" && this.lessonQueue) {
      for (const id of recent.ids) {
        const note = this.analyticsDb.getExperienceById(chatId, id);
        if (note && note.status === "active" && note.helpedCount >= 2 && note.regressedCount === 0) {
          const queued = this.lessonQueue.enqueueCandidate(chatId, {
            triggerUserId: 0,
            triggerSpeaker: `Self-Reflection [${note.domain}]`,
            userFeedback: `[L2→L1] Kinh nghiệm đã kiểm chứng (+${note.helpedCount}/-0): ${note.lessonText}`,
            proposedLesson: note.lessonText,
          });
          if (queued) {
            promotedIds.push(id);
          }
        }
      }
    }

    return { retiredIds: res.retiredIds, promotedIds };
  }

  /**
   * Autonomous Behavioral Self-Reflection (L2 immediate learning):
   * Distills a structured experience note whenever an Admin/Member corrects the bot,
   * and penalizes any previously applied experience that failed on the preceding turn.
   */
  public async reflectOnBehavioralCorrection(
    chatId: number,
    input: {
      speaker: string;
      userFeedback: string;
      botPrevReply?: string | undefined;
      triggerUserId: number;
    },
  ): Promise<{ savedLesson: ExperienceNoteRecord | null; retiredIds: string[]; promotedToQueue: boolean }> {
    // 1. Penalize/decay any experience that was just applied for this user and still led to a correction!
    const { retiredIds } = this.recordTurnFeedback(chatId, "regressed", input.triggerUserId);

    const domain = detectDomainFromText(`${input.userFeedback} ${input.botPrevReply ?? ""}`) ?? "general";
    let triggerPattern = trimAtWordBoundary(input.userFeedback, 120);
    let mistakeSummary = input.botPrevReply
      ? `Phản hồi trước chưa khớp kỳ vọng của ${input.speaker}: "${trimAtWordBoundary(input.botPrevReply, 110)}"`
      : `Người dùng ${input.speaker} phản hồi sửa sai trực tiếp.`;
    let lessonText = `Khi trao đổi với ${input.speaker} về chủ đề tương tự: ${trimAtWordBoundary(input.userFeedback, 180)}`;
    let confidence = 0.78;

    // 2. Ask LLM (utility lane) to synthesize crisp actionable root-cause lesson if available
    if (this.ai) {
      try {
        const prompt = [
          "Bạn là bộ máy Tự Rút Kinh Nghiệm (Post-Mortem Self-Reflection). Chỉ trả về 1 object JSON hợp lệ (KHÔNG markdown).",
          `Lĩnh vực: ${domain} | Người góp ý: ${input.speaker}`,
          `Câu trả lời trước của bot: "${(input.botPrevReply ?? "(không có)").slice(0, 260)}"`,
          `Phản hồi sửa sai của người dùng: "${input.userFeedback.slice(0, 280)}"`,
          "Hãy rút ra bài học NGẮN GỌN, HÀNH ĐỘNG ĐƯỢC để lần sau làm đúng hơn (không nhắc lỗi kỹ thuật cũ của bot, không bịa đặt):",
          '{"triggerPattern":"khi nào áp dụng","mistakeSummary":"lỗi đã gặp","lessonText":"bài học hành động cụ thể lần sau","confidence":0.82}',
        ].join("\n");
        const aiRes = await this.ai.generate(prompt, { tier: "fast", sessionKey: "__utility__" });
        const jsonStr = extractJsonObjectFromText(aiRes.text);
        if (jsonStr) {
          const parsed = reflectionOutputSchema.safeParse(JSON.parse(jsonStr));
          if (parsed.success) {
            triggerPattern = parsed.data.triggerPattern;
            mistakeSummary = parsed.data.mistakeSummary;
            lessonText = parsed.data.lessonText;
            confidence = parsed.data.confidence;
          }
        }
      } catch {
        // Clean deterministic fallback already prepared above
      }
    }

    const saved = this.analyticsDb.recordExperienceNote(chatId, {
      scope: "behavioral",
      domain,
      triggerPattern,
      mistakeSummary,
      lessonText,
      confidence,
    });

    // 3. Auto-propose L1 promotion into `/lessons` once a behavioral lesson is proven repeatedly
    let promotedToQueue = false;
    if (saved && saved.helpedCount >= 2 && saved.regressedCount === 0 && this.lessonQueue) {
      const queued = this.lessonQueue.enqueueCandidate(chatId, {
        triggerUserId: input.triggerUserId,
        triggerSpeaker: input.speaker,
        userFeedback: input.userFeedback,
        botPrevReply: input.botPrevReply,
        proposedLesson: saved.lessonText,
      });
      promotedToQueue = queued !== null;
    }

    return { savedLesson: saved, retiredIds, promotedToQueue };
  }

  /**
   * Autonomous Analytical Post-Mortem Reflection (L2):
   * Inspects recently evaluated predictions in `prediction_ledger` for a domain, computes exact
   * empirical hit/miss statistics, and distills an evidence-backed analytical lesson!
   */
  public async reflectOnEvaluatedPredictions(
    chatId: number,
    domain: string,
    limit = 20,
  ): Promise<PostMortemReflectionResult> {
    const evaluated = this.analyticsDb.listPredictions(chatId, {
      domain,
      status: "evaluated",
      limit,
    });

    if (evaluated.length === 0) {
      return {
        domain,
        evaluatedCount: 0,
        hitCount: 0,
        savedLesson: null,
        promotedToQueue: false,
        summary: `Chưa có dự đoán nào ở lĩnh vực "${domain}" được đối chiếu kết quả thực tế để rút kinh nghiệm.`,
      };
    }

    let hitCount = 0;
    const missed: PredictionLedgerRecord[] = [];
    for (const p of evaluated) {
      const hit = Boolean(p.score?.hit || (typeof p.score?.hitCount === "number" && p.score.hitCount > 0));
      if (hit) hitCount += 1;
      else missed.push(p);
    }

    const hitRatePct = ((hitCount / evaluated.length) * 100).toFixed(1);
    const evidenceIds = evaluated.slice(0, 6).map((p) => p.id);
    const playbook = this.analyticsDb.getPlaybook(chatId, domain);

    let triggerPattern = `Phân tích & dự báo lĩnh vực ${domain}`;
    let mistakeSummary = `Qua ${evaluated.length} dự đoán đã đối chiếu (${hitCount} trúng = ${hitRatePct}%), có ${missed.length} ca lệch kỳ vọng.`;
    let lessonText =
      playbook?.domainClass === "iid_random"
        ? `Với ${domain} (tỷ lệ trúng thực tế ${hitRatePct}% qua ${evaluated.length} mẫu), luôn đối chiếu với xác suất ngẫu nhiên nền (23.77%), phân tách rõ gu lô gan vs tần suất và không khẳng định chắc trúng.`
        : `Với ${domain} (${hitRatePct}% đúng qua ${evaluated.length} mẫu), cần kết hợp xác nhận đa chỉ báo và kiểm chứng Walk-Forward trên >= 20 mẫu trước khi nâng độ tin cậy.`;
    let confidence = evaluated.length >= 10 ? 0.85 : 0.74;

    if (this.ai) {
      try {
        const digest = evaluated
          .slice(0, 8)
          .map(
            (p) =>
              `- [${p.targetDate}] ${p.authorName} (strategy=${p.strategyId ?? "manual"}): dự đoán=${JSON.stringify(p.prediction)} | thực tế=${JSON.stringify(p.actualOutcome)} | chấm=${JSON.stringify(p.score)}`,
          )
          .join("\n");
        const prompt = [
          "Bạn là chuyên gia hậu kiểm định lượng (Analytical Post-Mortem). Chỉ trả về JSON hợp lệ.",
          `Lĩnh vực: ${domain} (loại: ${playbook?.domainClass ?? "signal_driven"}) | Đã đối chiếu: ${evaluated.length} mẫu, trúng: ${hitCount} (${hitRatePct}%).`,
          "Bằng chứng đối chiếu gần nhất:",
          digest,
          "Hãy rút ra 1 bài học phân tích KHÁCH QUAN, có dẫn chứng từ số liệu trên (tuyệt đối không ngụy biện con bạc nếu là miền iid_random):",
          '{"triggerPattern":"ngữ cảnh phân tích","mistakeSummary":"điểm lệch chính","lessonText":"bài học áp dụng cho các lần phân tích sau","confidence":0.82}',
        ].join("\n");
        const aiRes = await this.ai.generate(prompt, { tier: "fast", sessionKey: "__utility__" });
        const jsonStr = extractJsonObjectFromText(aiRes.text);
        if (jsonStr) {
          const parsed = reflectionOutputSchema.safeParse(JSON.parse(jsonStr));
          if (parsed.success) {
            triggerPattern = parsed.data.triggerPattern;
            mistakeSummary = parsed.data.mistakeSummary;
            lessonText = parsed.data.lessonText;
            confidence = parsed.data.confidence;
          }
        }
      } catch {
        // Fallback summary already computed deterministically
      }
    }

    const savedLesson = this.analyticsDb.recordExperienceNote(chatId, {
      scope: "analytical",
      domain,
      triggerPattern,
      mistakeSummary,
      lessonText,
      evidenceIds,
      confidence,
    });

    let promotedToQueue = false;
    if (savedLesson && savedLesson.helpedCount >= 2 && this.lessonQueue) {
      const q = this.lessonQueue.enqueueCandidate(chatId, {
        triggerUserId: 0,
        triggerSpeaker: "Self-Reflection Engine",
        userFeedback: mistakeSummary,
        proposedLesson: savedLesson.lessonText,
      });
      promotedToQueue = q !== null;
    }

    return {
      domain,
      evaluatedCount: evaluated.length,
      hitCount,
      savedLesson,
      promotedToQueue,
      summary: `🧠 Hậu kiểm "${domain}" (${hitCount}/${evaluated.length} trúng = ${hitRatePct}%): ${savedLesson ? `đã rút kinh nghiệm [${savedLesson.id}]: "${savedLesson.lessonText}"` : "không có bài học mới."}`,
    };
  }
}
