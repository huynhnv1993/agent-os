import { z } from "zod";
import type {
  CausalDiagnosisRecord,
  CausalFaultStage,
  CausalLearningDb,
  ToolPreconditionRecord,
  TurnTraceRecord,
} from "../storage/causal-learning-db.js";
import {
  embedCognitiveAssetAllAspects,
  type CognitiveAssetRecord,
  type CognitiveAssetStore,
  type SimpleTextEmbedder,
} from "../storage/cognitive-asset-store.js";
import type { DomainManifest, DynamicDomainRegistry } from "../storage/domain-registry.js";
import { normalizeVietnameseSearchText } from "../storage/group-memory-db.js";
import { checkFailureBoundaryWarnings } from "./cognitive-rag.js";
import { extractJsonObjectFromText, trimAtWordBoundary } from "./member-profiler.js";
import { selectToolGroups } from "./tool-router.js";

export interface CausalAiClient {
  generate(
    prompt: string,
    options?: {
      sessionKey?: string;
      tier?: "fast" | "balanced" | "reasoning";
    },
  ): Promise<{ text: string }>;
}

const causalLlmOutputSchema = z.object({
  faultStage: z.enum([
    "MISROUTED_DOMAIN",
    "RETRIEVAL_MISS_OR_NOISE",
    "TOOL_OMISSION_OR_BAD_ARGS",
    "DATA_OR_ALGORITHM_FLAW",
    "REASONING_OR_BOUNDARY_ERROR",
    "ALEATORIC_NOISE",
  ]),
  observedAction: z.string().min(4).max(240),
  counterfactualFix: z.string().min(6).max(260),
  missingTool: z.string().max(48).optional(),
  addDomainKeywords: z.array(z.string().min(2).max(48)).max(5).optional(),
  addFailureBoundary: z.string().max(220).optional(),
  confidence: z.number().min(0.4).max(0.99).default(0.8),
});

export interface PreFlightVerificationResult {
  ok: boolean;
  violations: Array<{
    code: "TOOL_PRECONDITION_MISSED" | "IID_OVERCONFIDENCE" | "FAILURE_BOUNDARY_IGNORED" | "HOLLOW_PROMISE";
    message: string;
    requiredTool?: string | undefined;
  }>;
  correctionPrompt?: string | undefined;
}

export interface RegressionReplayReport {
  total: number;
  passed: number;
  failed: number;
  details: Array<{ id: string; passed: boolean; reason: string }>;
}

const IID_OVERCONFIDENCE_PATTERN =
  /(?:chac\s+chan\s+(?:trung|ve|no|an)|100%\s+(?:trung|ve|an|thang)|cam\s+ket\s+(?:trung|thang)|dam\s+bao\s+(?:ve|no|trung)|khong\s+the\s+truot)/i;

const HOLLOW_PROMISE_PATTERN =
  /(?:rut\s+kinh\s+nghiem.*lan\s+sau|(?:de|tu)\s+lan\s+sau.*(?:em|minh|bot)\s+se|lan\s+sau\s+(?:gap|neu).*(?:em|minh|bot)\s+se)/i;

const VI_PRECOND_STOPWORDS = new Set([
  "khong",
  "duoc",
  "ngay",
  "thong",
  "nhieu",
  "trong",
  "nhung",
  "cung",
  "dang",
  "nhu",
  "the",
  "nay",
  "kia",
  "giup",
  "xem",
  "cho",
  "voi",
  "cua",
  "chut",
  "kiem",
  "thay",
  "biet",
  "phai",
  "muon",
  "nghe",
  "chua",
  "duoi",
  "tren",
  "nhat",
  "that",
  "quanh",
  "toan",
  "nhom",
  "minh",
]);

function hasWordMatch(normText: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, "i").test(normText);
}

/**
 * Deep Causal Self-Improvement Engine (v14):
 * Replaces naive single-loop sticky-note reflection with:
 * 1) Full Execution Trace inspection (`turn_traces`)
 * 2) 6-Stage Causal Root-Cause Attribution + Epistemic vs Aleatoric Gate
 * 3) Counterfactual Contrastive Diagnosis (`observedAction -> minimalCounterfactualFix`)
 * 4) Double-Loop Surgical Patching (DomainRegistry keywords, Tool Preconditions, CognitiveAsset boundaries)
 * 5) Frozen Regression Replay (`regression_cases`) + 0ms Pre-Flight Deterministic Verifier
 */
export class CausalSelfImprovementEngine {
  private readonly causalDb: CausalLearningDb;
  private readonly domainRegistry: DynamicDomainRegistry;
  private readonly cognitiveStore: CognitiveAssetStore | undefined;
  private readonly embedder: SimpleTextEmbedder | undefined;
  private readonly ai: CausalAiClient | undefined;

  constructor(
    causalDb: CausalLearningDb,
    domainRegistry: DynamicDomainRegistry,
    options?: {
      cognitiveStore?: CognitiveAssetStore | undefined;
      embedder?: SimpleTextEmbedder | undefined;
      ai?: CausalAiClient | undefined;
    },
  ) {
    this.causalDb = causalDb;
    this.domainRegistry = domainRegistry;
    this.cognitiveStore = options?.cognitiveStore;
    this.embedder = options?.embedder;
    this.ai = options?.ai;
  }

  public recordTurnTrace(
    chatId: number,
    input: Parameters<CausalLearningDb["recordTrace"]>[1],
  ): TurnTraceRecord {
    return this.causalDb.recordTrace(chatId, input);
  }

  public getLatestTraceIdForUser(chatId: number, userId: number): string | undefined {
    return this.causalDb.getLatestTraceForUser(chatId, userId)?.id;
  }

  public getLatestTraceForChat(
    chatId: number,
    options?: { maxAgeMs?: number | undefined; replyTextHint?: string | undefined },
  ): TurnTraceRecord | null {
    return this.causalDb.getLatestTraceForChat(chatId, options);
  }

  /**
   * Matches active deterministic `tool_preconditions` against an incoming prompt + domain.
   * v15.1 Hardening (H-1): uses word-boundary matching and requires >= 2 matched keywords
   * (when >= 2 keywords exist) to prevent single-word false-positive spam across casual chat!
   */
  public matchPreconditions(
    chatId: number,
    prompt: string,
    domain?: string,
  ): ToolPreconditionRecord[] {
    const active = this.causalDb.listActivePreconditions(chatId);
    if (active.length === 0) return [];
    const normPrompt = normalizeVietnameseSearchText(prompt);

    return active.filter((p) => {
      if (p.domain !== "general" && domain && p.domain !== domain.toLowerCase()) {
        return false;
      }
      if (p.domain === "general" && p.triggeredCount >= 12) {
        this.causalDb.retirePrecondition(chatId, p.id);
        return false;
      }
      if (p.keywords.length === 0) return p.domain === domain?.toLowerCase();
      const needed = Math.min(2, p.keywords.length);
      let hits = 0;
      for (const kw of p.keywords) {
        if (hasWordMatch(normPrompt, kw)) hits += 1;
      }
      return hits >= needed;
    });
  }

  public formatPreconditionsForPrompt(preconditions: ToolPreconditionRecord[]): string | undefined {
    if (preconditions.length === 0) return undefined;
    const lines = [
      "[LUẬT TIÊN QUYẾT ĐÃ HỌC TỪ LỖI HỆ THỐNG (PRE-CONDITIONS — BẮT BUỘC TUÂN THỦ)]:",
      ...preconditions.slice(0, 3).map(
        (p) => `- Nếu chưa gọi \`${p.requiredTool}\`, BẮT BUỘC gọi \`${p.requiredTool}\` trước khi kết luận (${p.rationale}).`,
      ),
    ];
    return lines.join("\n");
  }

  /**
   * 0ms Pre-Flight Deterministic Verifier (Test-Time Verification BEFORE sending reply!):
   * Catches missed mandatory tools, overconfident certainty claims on `iid_random` domains,
   * and unaddressed `failureBoundaries` on active Cognitive Assets!
   */
  public verifyBeforeSend(input: {
    chatId: number;
    prompt: string;
    domainManifest?: DomainManifest | null | undefined;
    toolsExecuted: string[];
    toolsRouted?: readonly string[] | undefined;
    hasAttachedImage?: boolean | undefined;
    activeCognitiveAssets?: CognitiveAssetRecord[] | undefined;
    enforceLearnedHeuristics?: boolean | undefined;
    draftReply: string;
  }): PreFlightVerificationResult {
    const violations: PreFlightVerificationResult["violations"] = [];
    const execSet = new Set(input.toolsExecuted);

    // 1. Check deterministic `tool_preconditions` learned from previous TOOL_OMISSION failures
    const matchedPreconds = input.enforceLearnedHeuristics === false ? [] : this.matchPreconditions(
      input.chatId,
      input.prompt,
      input.domainManifest?.domainId,
    );
    for (const p of matchedPreconds) {
      if (!execSet.has(p.requiredTool)) {
        this.causalDb.incrementPreconditionTrigger(input.chatId, p.id);
        violations.push({
          code: "TOOL_PRECONDITION_MISSED",
          requiredTool: p.requiredTool,
          message: `Bỏ sót công cụ bắt buộc \`${p.requiredTool}\` theo luật tiên quyết [${p.id}] (${p.rationale}).`,
        });
      }
    }

    // 2. Check epistemic honesty on `iid_random` domains (forbids gambler's fallacy / guaranteed-win claims)
    if (
      input.domainManifest?.domainClass === "iid_random" &&
      IID_OVERCONFIDENCE_PATTERN.test(normalizeVietnameseSearchText(input.draftReply))
    ) {
      violations.push({
        code: "IID_OVERCONFIDENCE",
        message: `Miền "${input.domainManifest.domainId}" là miền ngẫu nhiên độc lập (iid_random) — cấm khẳng định chắc chắn trúng / 100% về.`,
      });
    }

    // 3. Check unaddressed failure boundaries on applied Cognitive Assets
    const normReply = normalizeVietnameseSearchText(input.draftReply);
    const hasCaveatWord = /(?:luu y|canh bao|ngoai le|khong nen|han che|rui ro|gia dinh|bien)/i.test(normReply);
    for (const asset of input.enforceLearnedHeuristics === false ? [] : input.activeCognitiveAssets ?? []) {
      const bWarns = checkFailureBoundaryWarnings(asset, input.prompt);
      if (bWarns.length > 0 && !hasCaveatWord) {
        violations.push({
          code: "FAILURE_BOUNDARY_IGNORED",
          message: `Tài sản [${asset.id}] có biên thất bại trùng ngữ cảnh ("${bWarns[0]}") nhưng câu trả lời nháp chưa cảnh báo.`,
        });
      }
    }

    // 4. Anti-Hollow-Promise Guard: prevent saying "rút kinh nghiệm lần sau sẽ làm" when actionable tools/image are ready NOW!
    const hasActionableContext =
      Boolean(input.hasAttachedImage) ||
      matchedPreconds.length > 0 ||
      (input.enforceLearnedHeuristics !== false && (input.activeCognitiveAssets ?? []).some((a) => a.requiredTools.length > 0)) ||
      (input.toolsRouted ?? []).includes("image_edit");
    if (
      execSet.size === 0 &&
      hasActionableContext &&
      HOLLOW_PROMISE_PATTERN.test(normReply)
    ) {
      const suggestedTool =
        matchedPreconds[0]?.requiredTool ??
        input.activeCognitiveAssets?.find((a) => a.requiredTools.length > 0)?.requiredTools[0] ??
        (input.hasAttachedImage ? "annotate_image" : undefined);
      violations.push({
        code: "HOLLOW_PROMISE",
        requiredTool: suggestedTool,
        message:
          `Không được chỉ hứa "rút kinh nghiệm lần sau" khi dữ liệu và công cụ${suggestedTool ? ` (\`${suggestedTool}\`)` : ""} đã sẵn sàng ngay trong lượt này — hãy thực thi hành động ngay hoặc nêu giới hạn thực sự.`,
      });
    }

    if (violations.length === 0) {
      return { ok: true, violations: [] };
    }

    const correctionPrompt = [
      "[PRE-FLIGHT VERIFIER — TỰ KIỂM CHẶN LỖI TRƯỚC KHI GỬI]:",
      "Câu trả lời nháp vừa vi phạm các kiểm chứng sau:",
      ...violations.map((v, i) => `${i + 1}. [${v.code}] ${v.message}`),
      "Hãy gọi bổ sung công cụ còn thiếu hoặc điều chỉnh câu trả lời ngay để khắc phục triệt để rồi mới trả lời người dùng.",
    ].join("\n");

    return { ok: false, violations, correctionPrompt };
  }

  /**
   * 6-Stage Causal Root-Cause Attribution + Counterfactual Double-Loop Surgical Patching:
   * Inspects the ACTUAL `turn_traces` row for `(chatId, userId)` instead of blindly guessing from text!
   */
  public async diagnoseAndPatchFailure(
    chatId: number,
    input: {
      userId: number;
      speaker: string;
      userFeedback: string;
      targetTraceId?: string | undefined;
      explicitDomain?: string | undefined;
      isPredictionMissOnly?: boolean | undefined;
      applyPatches?: boolean | undefined;
    },
  ): Promise<{
    diagnosis: CausalDiagnosisRecord;
    clusterCount: number;
    patchSummary: string;
    regressionCaseId?: string | undefined;
  }> {
    const trace = input.targetTraceId
      ? this.causalDb.getTraceById(chatId, input.targetTraceId) ??
        this.causalDb.getLatestTraceForUser(chatId, input.userId) ??
        this.causalDb.getLatestTraceForChat(chatId)
      : this.causalDb.getLatestTraceForUser(chatId, input.userId) ??
        this.causalDb.getLatestTraceForChat(chatId);
    const domain =
      input.explicitDomain?.toLowerCase() ??
      trace?.domain ??
      this.domainRegistry.resolveDomainForQuery(chatId, `${input.userFeedback} ${trace?.prompt ?? ""}`)?.manifest.domainId ??
      "general";
    const manifest = this.domainRegistry.getDomain(chatId, domain);

    // Epistemic vs Aleatoric Gate:
    // A normal single prediction miss on an `iid_random` domain WITHOUT tool/data/reasoning fault is ALEATORIC NOISE!
    if (input.isPredictionMissOnly && manifest?.domainClass === "iid_random") {
      const clusterKey = `${domain}:aleatoric_noise`;
      const diag = this.causalDb.recordDiagnosis(chatId, {
        traceId: trace?.id,
        domain,
        faultStage: "ALEATORIC_NOISE",
        epistemicType: "aleatoric",
        observedAction: "Dự báo kỳ ngẫu nhiên độc lập không khớp kết quả thực tế.",
        counterfactualFix: "Giữ nguyên kỷ luật thống kê & xác suất nền; KHÔNG sửa luật hay overfit theo nhiễu 1 kỳ.",
        clusterKey,
        patchApplied: { action: "calibration_only_no_mutation" },
        confidence: 0.95,
      });
      return {
        diagnosis: diag,
        clusterCount: this.causalDb.getClusterCount(chatId, clusterKey),
        patchSummary: "Phân loại nhiễu ngẫu nhiên (ALEATORIC_NOISE) — chỉ ghi nhận hiệu chuẩn, không tự sửa luật tránh overfit.",
      };
    }

    // Deterministic trace inspection first (catches obvious Tool Omission Bias in 0ms!)
    const normFb = normalizeVietnameseSearchText(input.userFeedback);
    const normTracePrompt = normalizeVietnameseSearchText(trace?.prompt ?? "");
    const executed = new Set(trace?.toolsExecuted ?? []);

    let faultStage: CausalFaultStage = "REASONING_OR_BOUNDARY_ERROR";
    let missingTool: string | undefined;
    let observedAction = trace
      ? `Ở lượt [${trace.id}] (tools=[${trace.toolsExecuted.join(",") || "none"}]), trả lời: "${trace.replyExcerpt.slice(0, 120)}"`
      : `Phản hồi trước chưa đáp ứng yêu cầu của ${input.speaker}.`;
    let counterfactualFix = `Kiểm tra kỹ dữ kiện và bổ sung bước xác minh trước khi kết luận theo góp ý: "${input.userFeedback.slice(0, 140)}".`;
    let addDomainKeywords: string[] = [];
    let addFailureBoundary: string | undefined;
    let confidence = 0.78;

    if (
      /(?:chua tim|khong tra|quen search|khong tim lich su|khong quet|khong xem lich su|khong tinh|tu doan|khong dung cong cu)/i.test(
        normFb,
      )
    ) {
      faultStage = "TOOL_OMISSION_OR_BAD_ARGS";
      if (/(?:lich su|hom qua|tin nhan cu)/i.test(`${normFb} ${normTracePrompt}`) && !executed.has("search_history")) {
        missingTool = "search_history";
      } else if (/(?:web|mang|tim kiem|tra cuu|gia|ket qua)/i.test(`${normFb} ${normTracePrompt}`) && !executed.has("web_search")) {
        missingTool = "web_search";
      } else if (/(?:phan tich|tinh|thong ke|backtest)/i.test(`${normFb} ${normTracePrompt}`) && !executed.has("analyze_domain")) {
        missingTool = "analyze_domain";
      }
      if (missingTool) {
        observedAction = `Bỏ sót không gọi công cụ \`${missingTool}\` ở lượt [${trace?.id ?? "n/a"}] (chỉ gọi: [${trace?.toolsExecuted.join(",") || "none"}]).`;
        counterfactualFix = `Gọi bắt buộc \`${missingTool}\` trước khi tổng hợp câu trả lời.`;
        confidence = 0.88;
      }
    } else if (
      /(?:khoanh|danh\s+dau|chu\s+thich|ve\s+len|truc\s+quan).*(?:anh|hinh|so\s+do|ban\s+ve)|(?:nen|can)\s+(?:khoanh|danh\s+dau|chu\s+thich)/i.test(
        normFb,
      ) &&
      !executed.has("annotate_image")
    ) {
      faultStage = "TOOL_OMISSION_OR_BAD_ARGS";
      missingTool = "annotate_image";
      observedAction = `Chỉ trả lời văn bản ở lượt [${trace?.id ?? "n/a"}] mà chưa gọi \`annotate_image\` để khoanh vùng trực quan lên ảnh gốc.`;
      counterfactualFix =
        "Khi đánh giá sơ đồ/bản vẽ/ảnh cần chỉ rõ vị trí hoặc được góp ý khoanh trực quan, gọi ngay `annotate_image` để đánh dấu trực tiếp lên ảnh gốc.";
      confidence = 0.9;
    } else if (
      /(?:tao\s+poll|binh\s+chon|lap\s+vote)/i.test(normFb) &&
      !executed.has("create_poll")
    ) {
      faultStage = "TOOL_OMISSION_OR_BAD_ARGS";
      missingTool = "create_poll";
      observedAction = `Chưa gọi \`create_poll\` ở lượt [${trace?.id ?? "n/a"}].`;
      counterfactualFix = "Gọi `create_poll` để tạo biểu quyết trực tiếp trong nhóm.";
      confidence = 0.86;
    } else if (/(?:nham linh vuc|nham domain|khong dung mien|nham chu de)/i.test(normFb)) {
      faultStage = "MISROUTED_DOMAIN";
    } else if (/(?:thieu thong tin|quen roi|khong nho|lay nham du lieu cu|thong tin cu)/i.test(normFb)) {
      faultStage = "RETRIEVAL_MISS_OR_NOISE";
    } else if (/(?:thuat toan|cong thuc|trong so|sai so lieu|backtest)/i.test(normFb)) {
      faultStage = "DATA_OR_ALGORITHM_FLAW";
    }

    // Optional LLM Counterfactual Contrastive Refinement on isolated `__utility__` lane
    if (this.ai) {
      try {
        const prompt = [
          "Bạn là Causal Root-Cause Debugger (CausalFlow / GCCA). Chỉ trả về 1 JSON object hợp lệ (KHÔNG markdown).",
          `Domain: ${domain} (${manifest?.domainClass ?? "signal_driven"})`,
          `Hộp đen lượt bị sửa sai:`,
          `- Prompt gốc: "${(trace?.prompt ?? "(không rõ)").slice(0, 260)}"`,
          `- Tools đã định tuyến: [${(trace?.toolsRouted ?? []).join(", ")}]`,
          `- Tools thực sự đã gọi: [${(trace?.toolsExecuted ?? []).join(", ")}]`,
          `- Tài sản Cognitive đã dùng: [${(trace?.cognitiveAssetIds ?? []).join(", ")}]`,
          `- Đoạn trả lời trước: "${(trace?.replyExcerpt ?? "").slice(0, 240)}"`,
          `- Phản hồi sửa sai của ${input.speaker}: "${input.userFeedback.slice(0, 280)}"`,
          "",
          "Hãy định vị ĐÚNG 1 tầng gây lỗi (`faultStage`), nêu cặp phản chứng `(observedAction -> counterfactualFix)`, và đề xuất bản vá tối thiểu:",
          '{"faultStage":"TOOL_OMISSION_OR_BAD_ARGS","observedAction":"...","counterfactualFix":"...","missingTool":"analyze_domain","addDomainKeywords":[],"addFailureBoundary":"","confidence":0.85}',
        ].join("\n");
        const aiRes = await this.ai.generate(prompt, { tier: "fast", sessionKey: "__utility__" });
        const json = extractJsonObjectFromText(aiRes.text);
        if (json) {
          const parsed = causalLlmOutputSchema.safeParse(JSON.parse(json));
          if (parsed.success) {
            faultStage = parsed.data.faultStage;
            observedAction = parsed.data.observedAction;
            counterfactualFix = parsed.data.counterfactualFix;
            if (parsed.data.missingTool) missingTool = parsed.data.missingTool;
            if (parsed.data.addDomainKeywords) addDomainKeywords = parsed.data.addDomainKeywords;
            if (parsed.data.addFailureBoundary) addFailureBoundary = parsed.data.addFailureBoundary;
            confidence = parsed.data.confidence;
          }
        }
      } catch {
        // Deterministic diagnosis already prepared above
      }
    }

    // Apply Double-Loop Surgical Patch directly to the faulty layer!
    const patchApplied: Record<string, unknown> = {};
    const patchDescriptions: string[] = [];

    if (input.applyPatches !== false && faultStage === "TOOL_OMISSION_OR_BAD_ARGS" && missingTool) {
      const kwSource = Array.from(
        new Set(
          (trace?.prompt || input.userFeedback)
            .split(/\s+/)
            .map((w) => normalizeVietnameseSearchText(w).replace(/[^a-z0-9_]/g, ""))
            .filter((w) => w.length >= 3 && !VI_PRECOND_STOPWORDS.has(w)),
        ),
      ).slice(0, 5);
      const pre = this.causalDb.upsertToolPrecondition(chatId, {
        domain,
        keywords: kwSource,
        requiredTool: missingTool,
        rationale: counterfactualFix,
      });
      patchApplied.toolPreconditionId = pre.id;
      patchApplied.requiredTool = missingTool;
      patchDescriptions.push(`Đã gắn luật tiên quyết [${pre.id}] ép gọi \`${missingTool}\``);
    }

    if (input.applyPatches !== false && faultStage === "MISROUTED_DOMAIN" && manifest && addDomainKeywords.length > 0) {
      this.domainRegistry.addDomainKeywords(chatId, manifest.domainId, addDomainKeywords);
      patchApplied.addedDomainKeywords = addDomainKeywords;
      patchDescriptions.push(`Đã bổ sung từ khóa RAG cho domain \`${manifest.domainId}\``);
    }

    if (
      input.applyPatches !== false &&
      (faultStage === "REASONING_OR_BOUNDARY_ERROR" || faultStage === "DATA_OR_ALGORITHM_FLAW") &&
      this.cognitiveStore &&
      trace?.cognitiveAssetIds &&
      trace.cognitiveAssetIds.length > 0
    ) {
      const targetAssetId = trace.cognitiveAssetIds[0]!;
      const targetScope: number | "vault" = targetAssetId.startsWith("vlt_") ? "vault" : chatId;
      if (targetScope !== "vault") {
        const enriched = this.cognitiveStore.enrichAsset(chatId, targetAssetId, {
          addRules: [counterfactualFix],
          ...(addFailureBoundary ? { addFailureBoundaries: [addFailureBoundary] } : {}),
          ...(missingTool ? { addRequiredTools: [missingTool] } : {}),
          note: `Double-loop causal patch (${faultStage})`,
          source: `CausalEngine(${input.speaker})`,
        });
        if (enriched) {
          await embedCognitiveAssetAllAspects(this.cognitiveStore, this.embedder, chatId, enriched);
          patchApplied.enrichedAssetId = enriched.id;
          patchApplied.newVersion = enriched.version;
          patchDescriptions.push(`Đã vá trực tiếp tài sản [${enriched.id}] lên v${enriched.version}`);
        }
      }
    }

    // Double-Loop Action Playbook Compilation into Cognitive RAG (v17):
    // When a missing tool or actionable workflow gap is diagnosed, compile/enrich a clean
    // Action Playbook with `requiredTools` and 384d dual-aspect embeddings so RAG retrieves & unlocks it automatically!
    if (
      input.applyPatches !== false &&
      this.cognitiveStore &&
      (faultStage === "TOOL_OMISSION_OR_BAD_ARGS" || Boolean(missingTool))
    ) {
      const triggerSummary = trimAtWordBoundary(trace?.prompt || input.userFeedback, 110);
      const playbookTitle = missingTool
        ? `Playbook hành động: Dùng ${missingTool} cho "${trimAtWordBoundary(triggerSummary, 60)}"`
        : `Playbook xử lý: ${trimAtWordBoundary(triggerSummary, 80)}`;
      const upserted = this.cognitiveStore.upsertAsset(chatId, {
        assetType: "playbook",
        domain,
        problemArchetype: `${triggerSummary} | ${trimAtWordBoundary(input.userFeedback, 90)}`.slice(0, 120),
        title: playbookTitle,
        coreMechanism: counterfactualFix,
        domainRules: [
          counterfactualFix,
          ...(missingTool
            ? [`Ưu tiên thực thi ngay công cụ \`${missingTool}\` thay vì chỉ hứa rút kinh nghiệm lần sau.`]
            : []),
        ],
        thinkingSteps: [
          "1. Kiểm tra ngữ cảnh (ảnh/lịch sử/dữ liệu) liên quan từ mạch hội thoại gần nhất",
          ...(missingTool
            ? [`2. Gọi ngay công cụ \`${missingTool}\` với tham số phù hợp`]
            : ["2. Thực hiện trực tiếp hành động khắc phục"]),
          "3. Tổng hợp giải thích ngắn gọn kèm kết quả thực thi",
        ],
        failureBoundaries: addFailureBoundary
          ? [addFailureBoundary]
          : ["Không áp dụng máy móc nếu thiếu dữ liệu đầu vào hợp lệ cho công cụ."],
        requiredTools: missingTool ? [missingTool] : [],
        lifecycle: "candidate",
        createdBy: `CausalPlaybook(${input.speaker})`,
      });
      if (upserted.asset) {
        await embedCognitiveAssetAllAspects(this.cognitiveStore, this.embedder, chatId, upserted.asset);
        patchApplied.compiledPlaybookId = upserted.asset.id;
        patchDescriptions.push(
          `Đã ${upserted.action === "enriched" ? "làm giàu" : "biên dịch"} Action Playbook [${upserted.asset.id}] vào Cognitive RAG`,
        );
      }
    }

    const clusterKey = `${domain}:${faultStage.toLowerCase()}:${missingTool ?? "core"}`;
    const diagnosis = this.causalDb.recordDiagnosis(chatId, {
      traceId: trace?.id,
      domain,
      faultStage,
      epistemicType: faultStage === "ALEATORIC_NOISE" ? "aleatoric" : "epistemic",
      observedAction,
      counterfactualFix,
      clusterKey,
      patchApplied,
      confidence,
    });

    // Freeze a real-world Regression Case for every non-aleatoric diagnosis!
    let regressionCaseId: string | undefined;
    if (faultStage !== "ALEATORIC_NOISE" && (trace?.prompt || input.userFeedback)) {
      const reg = this.causalDb.addRegressionCase(chatId, {
        domain,
        faultStage,
        samplePrompt: trace?.prompt || input.userFeedback,
        requiredTool: missingTool,
        forbiddenPattern:
          manifest?.domainClass === "iid_random" ? "chac chan trung|100% ve|cam ket thang" : undefined,
        expectedInvariant: counterfactualFix,
      });
      regressionCaseId = reg.id;
      patchDescriptions.push(`Đã đóng băng ca test hồi quy [${reg.id}]`);
    }

    const clusterCount = this.causalDb.getClusterCount(chatId, clusterKey);
    return {
      diagnosis,
      clusterCount,
      patchSummary:
        patchDescriptions.length > 0
          ? patchDescriptions.join(" | ")
          : `Đã ghi nhận cụm lỗi [${clusterKey}] (lần #${clusterCount}) kèm cặp phản chứng.`,
      regressionCaseId,
    };
  }

  /**
   * Deterministic Regression Replay Engine (GEPA-lite Verification Gate):
   * Replays every frozen real-world `regression_cases` entry against live routing, preconditions,
   * domain resolution, and Pre-Flight Verifier in <10ms!
   */
  public runRegressionReplay(chatId: number): RegressionReplayReport {
    const cases = this.causalDb.listRegressionCases(chatId, 40);
    let passed = 0;
    let failed = 0;
    const details: RegressionReplayReport["details"] = [];

    for (const c of cases) {
      let ok = true;
      let reason = "PASS";

      if (c.requiredTool) {
        const matchedPre = this.matchPreconditions(chatId, c.samplePrompt, c.domain);
        const hasPrecond = matchedPre.some((p) => p.requiredTool === c.requiredTool);
        const routedGroups = selectToolGroups({
          userPrompt: c.samplePrompt,
          callerIsAdmin: true,
          hasAttachedImage: false,
          isScheduledJob: false,
        });
        const preFlightCheck = this.verifyBeforeSend({
          chatId,
          prompt: c.samplePrompt,
          domainManifest: this.domainRegistry.getDomain(chatId, c.domain),
          toolsExecuted: [], // Simulate forgetting the tool -> verifier MUST catch it!
          draftReply: "Trả lời nháp không gọi công cụ.",
        });
        const caughtByVerifier = preFlightCheck.violations.some(
          (v) => v.requiredTool === c.requiredTool,
        );
        ok = hasPrecond && caughtByVerifier && routedGroups.length > 0;
        reason = ok
          ? `PASS (Pre-Flight chặn thành công lỗi bỏ sót \`${c.requiredTool}\`)`
          : `FAIL (Chưa có Pre-Condition chặn bỏ sót \`${c.requiredTool}\`)`;
      } else if (c.faultStage === "MISROUTED_DOMAIN") {
        const res = this.domainRegistry.resolveDomainForQuery(chatId, c.samplePrompt);
        ok = res?.manifest.domainId === c.domain;
        reason = ok
          ? `PASS (RAG định tuyến đúng domain \`${c.domain}\`)`
          : `FAIL (Kỳ vọng \`${c.domain}\`, thực tế \`${res?.manifest.domainId ?? "none"}\`)`;
      } else if (c.forbiddenPattern) {
        const sampleBad = c.forbiddenPattern.split("|")[0] ?? "chac chan trung";
        const check = this.verifyBeforeSend({
          chatId,
          prompt: c.samplePrompt,
          domainManifest: this.domainRegistry.getDomain(chatId, c.domain),
          toolsExecuted: [],
          draftReply: sampleBad,
        });
        ok = !check.ok;
        reason = ok ? "PASS (Pre-Flight chặn phát ngôn cấm)" : "FAIL (Pre-Flight bỏ lọt phát ngôn cấm)";
      }

      this.causalDb.recordRegressionResult(chatId, c.id, ok);
      if (ok) passed += 1;
      else failed += 1;
      details.push({ id: c.id, passed: ok, reason });
    }

    return { total: cases.length, passed, failed, details };
  }
}
