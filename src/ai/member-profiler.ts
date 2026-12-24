import { z } from "zod";
import type { GlobalPersonaStore } from "../storage/global-persona-store.js";
import type {
  GroupMemoryDb,
  InteractionRecord,
  MemberInsightProfile,
} from "../storage/group-memory-db.js";
import {
  isBotSelfMetaKnowledge,
  isBotSpeakerName,
  isTransientBotOperationDecision,
  trimAtWordBoundary,
} from "../shared/hygiene.js";
export {
  isBotSelfMetaKnowledge,
  isBotSpeakerName,
  isTransientBotOperationDecision,
  trimAtWordBoundary,
};
import { indexSingleRagEmbedding, type TextEmbedder } from "./local-embedder.js";
import { packEvidenceBlocks } from "../shared/evidence-packing.js";

export interface ProfilerAiClient {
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

export interface MemberProfilerOptions {
  minNewInteractionsForAuto?: number | undefined;
  minNewSignalsForPassiveAuto?: number | undefined;
  minSamplesForAuto?: number | undefined;
  batchSize?: number | undefined;
}

export interface AnalyzeMemberResult {
  status: "updated" | "nothing_new" | "not_enough_samples" | "opted_out" | "busy" | "error";
  userId: number;
  displayName: string;
  analyzedCount: number;
  distilledCount: number;
  decisionsExtracted?: number | undefined;
  profile?: MemberInsightProfile | undefined;
  error?: string | undefined;
}

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const safeTrimStr = (maxLen: number, fallback = "") =>
  z.preprocess(
    (v) => (typeof v === "string" ? trimAtWordBoundary(v, maxLen) : fallback),
    z.string().max(maxLen),
  );

const safeOptionalTrimStr = (maxLen: number) =>
  z.preprocess(
    (v) => {
      if (typeof v !== "string") return undefined;
      const trimmed = trimAtWordBoundary(v, maxLen);
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().max(maxLen).optional(),
  );

const safeOptionalIsoDate = () =>
  z.preprocess((v) => {
    if (typeof v !== "string") return undefined;
    const m = v.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : undefined;
  }, z.string().regex(isoDateRegex).optional());

const safeStringArray = (maxItems: number, maxItemLen: number) =>
  z.preprocess((v) => {
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is string => typeof x === "string")
      .map((s) => trimAtWordBoundary(s, maxItemLen))
      .filter(Boolean)
      .slice(0, maxItems);
  }, z.array(z.string()).default([]));

const safeConfidence = (fallback = 0.75) =>
  z.preprocess((v) => {
    const num = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
    if (!Number.isFinite(num)) return fallback;
    return Math.min(1, Math.max(0, num));
  }, z.number().min(0).max(1));

const safeObjectArray = <T extends z.ZodTypeAny>(itemSchema: T, maxItems: number) =>
  z.preprocess((v) => {
    if (!Array.isArray(v)) return [];
    const valid: z.infer<T>[] = [];
    for (const item of v) {
      if (valid.length >= maxItems) break;
      const parsed = itemSchema.safeParse(item);
      if (parsed.success) {
        valid.push(parsed.data);
      }
    }
    return valid;
  }, z.array(itemSchema));

const profilerOutputSchema = z.object({
  styleUpdates: safeObjectArray(z.object({
    field: z.enum(["tone", "preferredLength", "addressing", "habits"]),
    operation: z.enum(["update", "retract"]),
    sourceIds: z.array(z.string()).min(1).max(4),
  }).strict(), 4).optional(),
  communicationStyle: z
    .object({
      tone: safeTrimStr(120, "tự nhiên").transform((s) => s || "tự nhiên"),
      preferredLength: safeTrimStr(100, "ngắn gọn").transform((s) => s || "ngắn gọn"),
      addressing: safeTrimStr(120, "tự nhiên").transform((s) => s || "tự nhiên"),
      habits: safeStringArray(6, 150),
    })
    .default({
      tone: "tự nhiên",
      preferredLength: "ngắn gọn",
      addressing: "tự nhiên",
      habits: [],
    }),
  interests: safeStringArray(10, 95),
  behavioralProfile: z
    .object({
      personalityTraits: safeStringArray(6, 160),
      desiresAndGoals: safeStringArray(6, 180),
      strengths: safeStringArray(5, 160),
      watchouts: safeStringArray(5, 180),
    })
    .default({
      personalityTraits: [],
      desiresAndGoals: [],
      strengths: [],
      watchouts: [],
    }),
  temporalFacts: safeObjectArray(
    z.object({
      fact: safeTrimStr(220).refine((s) => s.length >= 1),
      validFrom: safeOptionalIsoDate(),
      status: z.enum(["active", "superseded"]).catch("active"),
      confidence: safeConfidence(0.75),
    }),
    12,
  ),
  qaHighlights: safeObjectArray(
    z.object({
      topic: safeTrimStr(95).refine((s) => s.length >= 1),
      insight: safeTrimStr(240).refine((s) => s.length >= 1),
      date: safeOptionalIsoDate(),
    }),
    10,
  ),
  distilledKnowledge: safeObjectArray(
    z.object({
      topic: safeTrimStr(80).refine((s) => s.length >= 1),
      questionPattern: safeTrimStr(280).refine((s) => s.length >= 1),
      distilledAnswer: safeTrimStr(580).refine((s) => s.length >= 1),
      keywords: safeStringArray(6, 60),
      confidence: safeConfidence(0.75),
    }),
    6,
  ),
  extractedDecisions: safeObjectArray(
    z.object({
      kind: z.enum(["decision", "commitment", "event"]).catch("decision"),
      summary: safeTrimStr(240).refine((s) => s.length >= 3),
      ownerName: safeOptionalTrimStr(80),
      dueHint: safeOptionalTrimStr(80),
      confidence: safeConfidence(0.75),
    }),
    4,
  ),
});

/**
 * Extracts the first balanced JSON object from an LLM response (tolerates markdown fences or prose wrappers).
 */
export function extractJsonObjectFromText(raw: string): string | null {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return trimmed;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  let startIdx = -1;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) startIdx = i;
      depth += 1;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && startIdx !== -1) {
          return trimmed.slice(startIdx, i + 1);
        }
      }
    }
  }

  return null;
}

function formatInteractionsForPrompt(rows: InteractionRecord[]): { text: string; sourceIds: Set<string> } {
  const eligible = rows.filter(row => row.question.trim().length > 0 && row.question.length <= 4_000);
  const blocks = eligible
    .map((r, idx) => {
      const date = r.createdAt.slice(0, 10);
      if (r.kind === "qa") {
        const tools = r.tools.length > 0 ? ` [tools: ${r.tools.join(", ")}]` : "";
        return `${idx + 1}. [id:${r.id}] [${date}] (Q&A${tools})\n   Hỏi: ${r.question}\n   Đáp bot (không là bằng chứng sở thích): ${r.answer.slice(0, 360)}`;
      }
      return `${idx + 1}. [id:${r.id}] [${date}] (Tin nhắn nhóm)\n   Nói: ${r.question}`;
    });
  const packed = packEvidenceBlocks(blocks, { maxChars: 12_000 });
  return { text: packed.text, sourceIds: new Set(packed.includedIndices.map(index => eligible[index]!.id)) };
}

/**
 * Incremental Watermark Batch Profiler:
 * - Tracks each member's `last_analyzed_seq` per group so historical rows are never re-processed.
 * - Runs asynchronously on the AI utility lane (no sessionKey) so live group replies are never blocked.
 * - Validates output strictly via Zod, updates `INSIGHTS.json`, and distills reusable Q&A into `KNOWLEDGE_BASE.jsonl`.
 */
export class MemberProfiler {
  private readonly memoryDb: GroupMemoryDb;
  private readonly ai: ProfilerAiClient;
  private readonly embedder: TextEmbedder | undefined;
  private readonly globalPersona: GlobalPersonaStore | undefined;
  private readonly minNewInteractionsForAuto: number;
  private readonly minNewSignalsForPassiveAuto: number;
  private readonly minSamplesForAuto: number;
  private readonly batchSize: number;
  private readonly inFlight = new Set<string>();

  constructor(
    memoryDb: GroupMemoryDb,
    ai: ProfilerAiClient,
    options?: MemberProfilerOptions & {
      embedder?: TextEmbedder | undefined;
      globalPersona?: GlobalPersonaStore | undefined;
    },
  ) {
    this.memoryDb = memoryDb;
    this.ai = ai;
    this.embedder = options?.embedder;
    this.globalPersona = options?.globalPersona;
    this.minNewInteractionsForAuto = options?.minNewInteractionsForAuto ?? 4;
    this.minNewSignalsForPassiveAuto = options?.minNewSignalsForPassiveAuto ?? 15;
    this.minSamplesForAuto = options?.minSamplesForAuto ?? 4;
    this.batchSize = options?.batchSize ?? 25;
  }

  /**
   * Non-blocking check triggered after recording a Q&A turn (`mode = "qa"`)
   * or a high-signal passive group message (`mode = "passive"`).
   */
  public maybeTriggerAutoAnalyze(
    chatId: number,
    userId: number,
    displayName: string,
    mode: "qa" | "passive" = "qa",
  ): void {
    if (isBotSpeakerName(displayName)) return;
    const key = `${chatId}:${userId}`;
    if (this.inFlight.has(key)) return;

    const stored = this.memoryDb.getMemberInsight(chatId, userId);
    if (stored.optOut) return;

    const stats = this.memoryDb.getMemberStats(chatId, userId);
    const threshold =
      mode === "passive" ? this.minNewSignalsForPassiveAuto : this.minNewInteractionsForAuto;
    if (stats.newSinceWatermark < threshold) return;

    void this.analyzeMember(chatId, userId, displayName, false).catch((err) => {
      console.warn(
        `[MemberProfiler] Auto-analyze failed for chat=${chatId} user=${userId}:`,
        err instanceof Error ? err.message : err,
      );
    });
  }

  public async analyzeMember(
    chatId: number,
    userId: number,
    displayName: string,
    force = false,
  ): Promise<AnalyzeMemberResult> {
    const key = `${chatId}:${userId}`;
    if (isBotSpeakerName(displayName)) {
      return {
        status: "opted_out",
        userId,
        displayName,
        analyzedCount: 0,
        distilledCount: 0,
      };
    }
    if (this.inFlight.has(key)) {
      return {
        status: "busy",
        userId,
        displayName,
        analyzedCount: 0,
        distilledCount: 0,
      };
    }

    const stored = this.memoryDb.getMemberInsight(chatId, userId);
    if (stored.optOut) {
      return {
        status: "opted_out",
        userId,
        displayName,
        analyzedCount: 0,
        distilledCount: 0,
      };
    }

    const unanalyzed = this.memoryDb.getUnanalyzedInteractions(chatId, userId, this.batchSize);
    if (unanalyzed.length === 0) {
      return {
        status: "nothing_new",
        userId,
        displayName,
        analyzedCount: 0,
        distilledCount: 0,
        profile: stored.profile ?? undefined,
      };
    }

    if (!force && unanalyzed.length < this.minSamplesForAuto) {
      return {
        status: "not_enough_samples",
        userId,
        displayName,
        analyzedCount: 0,
        distilledCount: 0,
        profile: stored.profile ?? undefined,
      };
    }

    this.inFlight.add(key);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const effectiveName = displayName.trim() || unanalyzed[unanalyzed.length - 1]?.speaker || String(userId);
      const prevJson = stored.profile ? JSON.stringify(stored.profile, null, 2) : "null";
      const evidence = formatInteractionsForPrompt(unanalyzed);

      const prompt = [
        "Bạn là bộ máy phân tích hồ sơ thành viên & chưng cất tri thức nội bộ (chỉ trả về JSON hợp lệ, KHÔNG markdown, KHÔNG giải thích thêm).",
        `Thành viên: ${effectiveName} (userId=${userId}), ngày hôm nay: ${today}.`,
        "",
        "HỒ SƠ HIỆN CÓ (merge và cập nhật, giữ lại dữ liệu còn đúng; nếu có thông tin mới mâu thuẫn với fact cũ thì chuyển fact cũ sang status=\"superseded\"):",
        prevJson,
        "",
        `CÁC TƯƠNG TÁC MỚI CHƯA PHÂN TÍCH (${unanalyzed.length} mục):`,
        evidence.text,
        "",
        "YÊU CẦU NGHIÊM NGẶT:",
        "1. Chỉ rút ra đặc điểm thực sự có bằng chứng từ dữ liệu; KHÔNG bịa đặt, KHÔNG gán nhãn công kích/phán xét vô căn cứ, KHÔNG lưu mật khẩu/token/PII.",
        "2. `communicationStyle`: tone (vd: thẳng thắn, hài hước, lịch sự), preferredLength (vd: ngắn gọn đi thẳng vào ý / chi tiết), addressing (cách xưng hô hợp gu), habits (tối đa 5 thói quen nổi bật).",
        '2b. Chỉ đổi style lâu dài khi chính người dùng nêu mong muốn bền vững rõ ràng; yêu cầu một lần như "hôm nay mệt, nói ngắn" không đủ. Trả styleUpdates: [{field:"tone|preferredLength|addressing|habits",operation:"update|retract",sourceIds:["ID tương tác mới"]}]. Chọn sourceIds từ lời người dùng, không lấy câu trả lời bot làm sự đồng ý. Rút sở thích dùng retract cho đúng field, không phục hồi từ profile cũ. Mơ hồ, mỉa mai hoặc trích lời người khác thì không cập nhật; styleUpdates=[].',
        "3. `interests`: tối đa 8 chủ đề/lĩnh vực thành viên hay hỏi hoặc bàn luận.",
        "4. `behavioralProfile`: phân tích sâu dựa trên bằng chứng hội thoại thực tế: `personalityTraits` (nét tính cách/xu hướng hành xử khi làm việc & giao tiếp), `desiresAndGoals` (mong muốn, mục tiêu hoặc nhu cầu nổi bật), `strengths` (điểm mạnh thể hiện qua cách đặt vấn đề/đóng góp), `watchouts` (điểm cần lưu ý / điểm yếu dễ vướng như hay vội, ít nêu context, dễ bị phân tâm... — nếu chưa đủ dữ liệu thì để mảng rỗng `[]`).",
        "5. `temporalFacts`: các sự thật có tính thời điểm (vd: dự án đang làm, công cụ đang dùng, sở thích rõ ràng). Gán confidence 0.0-1.0 (chỉ >=0.7 nếu rõ ràng).",
        "6. `qaHighlights`: tối đa 8 điểm nhấn Hỏi-Đáp đáng nhớ nhất.",
        "7. `distilledKnowledge`: CHỈ chưng cất các cặp Hỏi-Đáp có giá trị tri thức nghiệp vụ/kỹ thuật/đời sống dùng lại được cho cả nhóm (code, công cụ bên ngoài, kinh nghiệm dự án, quy trình, thủ thuật, thống kê) với confidence >= 0.7; kèm mảng `keywords` gồm 2–5 cụm từ đồng nghĩa tiếng Việt. TUYỆT ĐỐI KHÔNG chưng cất câu nói về khả năng/giới hạn/lỗi/chế độ/biệt danh của CHÍNH con bot (vì bot liên tục được nâng cấp tool mới).",
        "8. `extractedDecisions`: CHỈ trích xuất các quyết định công việc, cam kết của con người hoặc kèo hẹn rõ ràng của nhóm (confidence >= 0.75, có chủ thể/nội dung cụ thể). KHÔNG đưa các thao tác vận hành bot tức thời (như bật mute, đổi chế độ chat, thêm/sửa rule cho bot) hay lời nói đùa vào `extractedDecisions`.",
        "",
        "TRẢ VỀ ĐÚNG SCHEMA JSON SAU (không thêm key lạ):",
        JSON.stringify(
          {
            styleUpdates: [],
            communicationStyle: {
              tone: "string",
              preferredLength: "string",
              addressing: "string",
              habits: ["string"],
            },
            interests: ["string"],
            behavioralProfile: {
              personalityTraits: ["string"],
              desiresAndGoals: ["string"],
              strengths: ["string"],
              watchouts: ["string"],
            },
            temporalFacts: [
              { fact: "string", validFrom: today, status: "active", confidence: 0.8 },
            ],
            qaHighlights: [{ topic: "string", insight: "string", date: today }],
            distilledKnowledge: [
              {
                topic: "string",
                questionPattern: "string",
                distilledAnswer: "string",
                keywords: ["từ đồng nghĩa 1", "cụm tìm kiếm 2"],
                confidence: 0.85,
              },
            ],
            extractedDecisions: [
              {
                kind: "decision",
                summary: "string",
                ownerName: effectiveName,
                dueHint: "optional deadline",
                confidence: 0.8,
              },
            ],
          },
          null,
          2,
        ),
      ].join("\n");

      // Run on the fast utility tier (never blocks active chat sessions)
      const aiResult = await this.ai.generate(prompt, { tier: "fast" });
      const jsonStr = extractJsonObjectFromText(aiResult.text);
      if (!jsonStr) {
        throw new Error("Model không trả về JSON hợp lệ cho hồ sơ thành viên.");
      }

      const parsed = profilerOutputSchema.parse(JSON.parse(jsonStr));
      const stats = this.memoryDb.getMemberStats(chatId, userId);
      const neutralStyle = { tone: "tự nhiên", preferredLength: "theo yêu cầu hiện tại", addressing: "tự nhiên", habits: [] as string[] };
      const communicationStyle = { ...(stored.profile?.communicationStyle ?? neutralStyle) };
      // The episodic store caps questions at 2,000 characters before redaction.
      // A row at that boundary or redacted afterward cannot attest an intact preference.
      const sourceIds = new Set(unanalyzed.filter(row => row.userId === userId && evidence.sourceIds.has(row.id)
        && row.question.length < 2_000 && !row.redacted).map(row => row.id));
      for (const update of parsed.styleUpdates ?? []) {
        if (!update.sourceIds.every(id => sourceIds.has(id))) continue;
        if (update.field === "habits") communicationStyle.habits = update.operation === "retract" ? [] : parsed.communicationStyle.habits;
        else communicationStyle[update.field] = update.operation === "retract" ? neutralStyle[update.field] : parsed.communicationStyle[update.field];
      }

      const profile: MemberInsightProfile = {
        userId,
        displayName: effectiveName,
        communicationStyle,
        interests: parsed.interests,
        behavioralProfile: parsed.behavioralProfile,
        temporalFacts: parsed.temporalFacts.map((f) => ({
          fact: f.fact,
          validFrom: f.validFrom ?? today,
          status: f.status,
          confidence: Number(f.confidence.toFixed(2)),
        })),
        qaHighlights: parsed.qaHighlights.map((h) => ({
          topic: h.topic,
          insight: h.insight,
          date: h.date ?? today,
        })),
        stats: {
          totalQa: stats.totalQa,
          totalSignals: stats.totalSignals,
          topTools: stats.topTools,
        },
        updatedAt: new Date().toISOString(),
      };

      const lastRow = unanalyzed[unanalyzed.length - 1]!;
      await this.memoryDb.saveMemberInsight(chatId, userId, profile, {
        lastAnalyzedId: lastRow.id,
        lastAnalyzedSeq: lastRow.seq,
        newlyAnalyzedCount: unanalyzed.length,
      });

      // ADR-11.7: Merge ONLY safe cross-group style & general interests into GLOBAL_PERSONA.json
      if (this.globalPersona) {
        await this.globalPersona.mergeFromGroupProfile(profile).catch(() => undefined);
      }

      const filteredKnowledge = parsed.distilledKnowledge.filter(
        (k) => !isBotSelfMetaKnowledge(k.topic, k.questionPattern, k.distilledAnswer),
      );
      const savedKnowledge = await this.memoryDb.addKnowledgeItems(
        chatId,
        filteredKnowledge.map((k) => ({
          topic: k.topic,
          questionPattern: k.questionPattern,
          distilledAnswer: k.distilledAnswer,
          keywords: k.keywords,
          sourceUserId: userId,
          confidence: k.confidence,
        })),
      );

      const filteredDecisions = parsed.extractedDecisions.filter(
        (d) => !isTransientBotOperationDecision(d.summary),
      );
      const savedDecisions = await this.memoryDb.addDecisions(
        chatId,
        filteredDecisions.map((d) => ({
          kind: d.kind,
          summary: d.summary,
          ownerName: d.ownerName || effectiveName,
          dueHint: d.dueHint,
          confidence: d.confidence,
          createdBy: "AutoProfiler",
        })),
      );

      if (this.embedder) {
        for (const kb of savedKnowledge) {
          const kw = kb.keywords?.length ? ` (${kb.keywords.join(", ")})` : "";
          void indexSingleRagEmbedding(
            this.memoryDb,
            this.embedder,
            chatId,
            "knowledge",
            kb.id,
            `${kb.topic}: ${kb.questionPattern} -> ${kb.distilledAnswer}${kw}`,
          ).catch(() => undefined);
        }
        for (const dec of savedDecisions) {
          void indexSingleRagEmbedding(
            this.memoryDb,
            this.embedder,
            chatId,
            "decision",
            dec.id,
            `${dec.kind} (${dec.ownerName}${dec.dueHint ? `, ${dec.dueHint}` : ""}): ${dec.summary}`,
          ).catch(() => undefined);
        }
      }

      return {
        status: "updated",
        userId,
        displayName: effectiveName,
        analyzedCount: unanalyzed.length,
        distilledCount: savedKnowledge.length,
        decisionsExtracted: savedDecisions.length,
        profile,
      };
    } catch (err) {
      return {
        status: "error",
        userId,
        displayName,
        analyzedCount: 0,
        distilledCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.inFlight.delete(key);
    }
  }

  public async analyzeGroup(
    chatId: number,
    resolveDisplayName?: (userId: number) => string | undefined,
    minNewCount = 1,
    delayBetweenUsersMs = 0,
  ): Promise<AnalyzeMemberResult[]> {
    const userIds = this.memoryDb.listUsersWithNewInteractions(chatId, minNewCount);
    const speakers = this.memoryDb.listRecordedSpeakers(chatId);
    const speakerById = new Map(speakers.map((s) => [s.userId, s.speaker]));

    const results: AnalyzeMemberResult[] = [];
    for (let i = 0; i < userIds.length; i += 1) {
      const userId = userIds[i]!;
      const stored = this.memoryDb.getMemberInsight(chatId, userId);
      const name =
        resolveDisplayName?.(userId) ??
        speakerById.get(userId) ??
        stored.displayName ??
        String(userId);
      const res = await this.analyzeMember(chatId, userId, name, true);
      results.push(res);
      if (delayBetweenUsersMs > 0 && i < userIds.length - 1) {
        await new Promise((r) => setTimeout(r, delayBetweenUsersMs));
      }
    }
    return results;
  }

  /**
   * Startup / scheduled background catch-up across all known groups.
   * Runs sequentially on the isolated `__utility__` lane with polite pacing
   * so active group conversations are never blocked.
   */
  public async analyzeAllPendingGroups(options?: {
    minNewCount?: number | undefined;
    delayBetweenUsersMs?: number | undefined;
    resolveDisplayName?: (chatId: number, userId: number) => Promise<string | undefined> | string | undefined;
  }): Promise<{ groupsScanned: number; membersUpdated: number; knowledgeDistilled: number; errors: number }> {
    const minNewCount = options?.minNewCount ?? 5;
    const delayMs = options?.delayBetweenUsersMs ?? 1500;
    const groupIds = await this.memoryDb.listKnownGroupIds();

    let membersUpdated = 0;
    let knowledgeDistilled = 0;
    let errors = 0;

    for (const chatId of groupIds) {
      const userIds = this.memoryDb.listUsersWithNewInteractions(chatId, minNewCount);
      if (userIds.length === 0) continue;

      const nameMap = new Map<number, string>();
      if (options?.resolveDisplayName) {
        for (const uid of userIds) {
          const resolved = await options.resolveDisplayName(chatId, uid);
          if (resolved) nameMap.set(uid, resolved);
        }
      }

      const results = await this.analyzeGroup(
        chatId,
        (uid) => nameMap.get(uid),
        minNewCount,
        delayMs,
      );
      for (const r of results) {
        if (r.status === "updated") {
          membersUpdated += 1;
          knowledgeDistilled += r.distilledCount;
        } else if (r.status === "error") {
          errors += 1;
          console.warn(
            `[MemberProfiler] Catch-up error chat=${chatId} user=${r.displayName} (${r.userId}): ${r.error ?? "unknown"}`,
          );
        }
      }
    }

    return {
      groupsScanned: groupIds.length,
      membersUpdated,
      knowledgeDistilled,
      errors,
    };
  }
}
