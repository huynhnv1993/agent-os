import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CausalSelfImprovementEngine } from "../src/ai/causal-engine.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AnalyticsEngineDb } from "../src/storage/analytics-engine-db.js";
import { CausalLearningDb } from "../src/storage/causal-learning-db.js";
import { CognitiveAssetStore } from "../src/storage/cognitive-asset-store.js";
import { DynamicDomainRegistry } from "../src/storage/domain-registry.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { handleAnalyticsAction } from "../src/telegram/actions/analytics-actions.js";
import type {
  ActionExecutionContext,
  ActionHandlerDeps,
  ActionMutableState,
} from "../src/telegram/actions/types.js";
import { registerDiagnoseCommands } from "../src/telegram/diagnose-commands.js";
import { registerDomainCommands } from "../src/telegram/domain-commands.js";
import {
  CollectorPluginRegistry,
  evaluatePredictionByManifest,
  validateObservationByManifest,
} from "../src/tools/collector-plugins.js";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

async function makeTempEnv() {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "cucsuc-v14-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir, 1_000_000);
  await sandbox.ensureRoot();
  const store = new KnowledgeStore(sandbox);
  await store.init();
  const memoryDb = new GroupMemoryDb(sandbox);
  const analyticsDb = new AnalyticsEngineDb(memoryDb);
  const cognitiveStore = new CognitiveAssetStore(sandbox, memoryDb);
  const domainRegistry = new DynamicDomainRegistry(sandbox, memoryDb);
  const collectorPlugins = new CollectorPluginRegistry();
  const causalDb = new CausalLearningDb(memoryDb);
  const causalEngine = new CausalSelfImprovementEngine(causalDb, domainRegistry, {
    cognitiveStore,
  });
  const audit = new AuditLogger(sandbox);

  cleanups.push(() => {
    domainRegistry.closeAll();
    cognitiveStore.closeVault();
    memoryDb.closeAll();
  });

  return {
    dir,
    sandbox,
    store,
    memoryDb,
    analyticsDb,
    cognitiveStore,
    domainRegistry,
    collectorPlugins,
    causalDb,
    causalEngine,
    audit,
  };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()!();
    } catch {
      // Ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await fsPromises.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("v14 Part A — Dynamic Domain Registry, Physical Isolation & Schema-Driven Evaluation", () => {
  it("creates shared vs group_private domains with physical SQLite isolation and zero hardcoding", async () => {
    const { dir, domainRegistry } = await makeTempEnv();
    const groupA = -100111;
    const groupB = -100222;

    // 1. Dynamically register a brand-new SHARED domain (`crypto`)
    const cryptoManifest = domainRegistry.registerDomain(groupA, {
      domainId: "crypto",
      title: "Tiền điện tử & On-chain",
      description: "Theo dõi giá BTC, ETH, volume và xu hướng biến động crypto.",
      keywords: ["bitcoin", "btc", "eth", "crypto", "onchain"],
      scope: "shared",
      domainClass: "signal_driven",
      computeMode: "numeric_series",
      evaluatorMode: "directional_numeric",
      metricSchema: {
        requiredFields: ["close"],
        numericFields: ["close", "volume"],
        positiveFields: ["close"],
        primaryNumericField: "close",
      },
      collectorPlugin: "manual",
      createdBy: "owner",
    });

    // 2. Dynamically register a GROUP_PRIVATE domain (`api_latency`) in Group A only
    const latencyManifest = domainRegistry.registerDomain(groupA, {
      domainId: "api_latency",
      title: "Độ trễ API Production (Nhóm A)",
      description: "Theo dõi p95 latency (ms) và tỷ lệ lỗi hệ thống backend nội bộ.",
      keywords: ["latency", "p95", "slo", "apilatency", "timeout"],
      scope: "group_private",
      domainClass: "signal_driven",
      computeMode: "numeric_series",
      evaluatorMode: "numeric_error",
      metricSchema: {
        requiredFields: ["p95_ms"],
        numericFields: ["p95_ms", "error_rate"],
        positiveFields: ["p95_ms"],
        primaryNumericField: "p95_ms",
      },
      collectorPlugin: "manual",
      createdBy: "adminA",
    });

    // Insert data into both from Group A
    domainRegistry.upsertObservation(groupA, cryptoManifest, {
      entityKey: "BTC",
      obsDate: "2026-12-08",
      metrics: { close: 94500, volume: 12000 },
    });
    domainRegistry.upsertObservation(groupA, latencyManifest, {
      entityKey: "checkout_api",
      obsDate: "2026-12-08",
      metrics: { p95_ms: 142, error_rate: 0.2 },
    });

    // Verify physical `.bot/domains/crypto.sqlite` exists on disk
    const sharedDbPath = path.join(dir, ".bot", "domains", "crypto.sqlite");
    expect(fs.existsSync(sharedDbPath)).toBe(true);

    // Group B CAN read `crypto` (shared) and sees Group A's BTC observation!
    const cryptoInB = domainRegistry.getDomain(groupB, "crypto");
    expect(cryptoInB).not.toBeNull();
    const btcSeriesFromB = domainRegistry.getSeries(groupB, cryptoInB!, "BTC", 10);
    expect(btcSeriesFromB).toHaveLength(1);
    expect(btcSeriesFromB[0]!.metrics.close).toBe(94500);

    // Group B CANNOT see Group A's `api_latency` (strict physical & registry isolation)
    expect(domainRegistry.getDomain(groupB, "api_latency")).toBeNull();
    expect(domainRegistry.resolveDomainForQuery(groupB, "phân tích p95 latency của checkout_api")).toBeNull();

    // Group A resolves `api_latency` dynamically via FTS5 + semantic vector
    const hitA = domainRegistry.resolveDomainForQuery(groupA, "kiểm tra độ trễ p95 latency của backend");
    expect(hitA?.manifest.domainId).toBe("api_latency");

    // Semantic 384d vector resolution works even with zero keyword overlap!
    const syntheticVec = new Float32Array(8).fill(0);
    syntheticVec[0] = 1;
    domainRegistry.saveDomainEmbedding(cryptoManifest, "test-embed-v1", syntheticVec);
    const vecHit = domainRegistry.resolveDomainForQuery(groupB, "tài sản số phi tập trung", syntheticVec);
    expect(vecHit?.manifest.domainId).toBe("crypto");
  });

  it("validates observations via manifest schema, evaluates all 4 modes, and tracks analysis_reports deltas", async () => {
    const env = await makeTempEnv();
    const chatId = -100333;

    // Schema-driven validation test
    const manifest = env.domainRegistry.registerDomain(chatId, {
      domainId: "api_latency",
      title: "API Latency Monitor",
      description: "Theo dõi độ trễ p95 của API nội bộ",
      keywords: ["latency", "p95"],
      scope: "group_private",
      domainClass: "signal_driven",
      computeMode: "numeric_series",
      evaluatorMode: "numeric_error",
      metricSchema: {
        requiredFields: ["p95_ms"],
        numericFields: ["p95_ms"],
        positiveFields: ["p95_ms"],
        primaryNumericField: "p95_ms",
      },
      collectorPlugin: "manual",
      createdBy: "admin",
    });

    expect(validateObservationByManifest(manifest, "2026-12-08", { p95_ms: 120 }).p95_ms).toBe(120);
    expect(() => validateObservationByManifest(manifest, "2026-12-08", { p95_ms: -5 })).toThrow();
    expect(() => validateObservationByManifest(manifest, "2026-12-08", {})).toThrow();

    const makePred = (prediction: Record<string, unknown>) => ({
      id: "prd_1",
      domain: manifest.domainId,
      entityKey: "gateway",
      targetDate: "2026-12-08",
      prediction,
      status: "pending" as const,
      createdAt: new Date().toISOString(),
    });
    const makeObs = (metrics: Record<string, unknown>) => ({
      id: "obs_1",
      domain: manifest.domainId,
      entityKey: "gateway",
      obsDate: "2026-12-08",
      metrics,
      validated: true,
      createdAt: new Date().toISOString(),
    });

    // 4-mode evaluator test
    expect(
      evaluatePredictionByManifest(
        { ...manifest, evaluatorMode: "set_match" },
        makePred({ numbers: ["12", "45"] }),
        makeObs({ numbers: ["45", "88", "09"] }),
      ).hit,
    ).toBe(true);

    expect(
      evaluatePredictionByManifest(
        { ...manifest, evaluatorMode: "numeric_error" },
        makePred({ targetValue: 100, tolerancePct: 5 }),
        makeObs({ p95_ms: 103 }),
      ).hit,
    ).toBe(true);

    expect(
      evaluatePredictionByManifest(
        { ...manifest, evaluatorMode: "exact_label" },
        makePred({ label: "healthy" }),
        makeObs({ label: "degraded" }),
      ).hit,
    ).toBe(false);

    expect(
      evaluatePredictionByManifest(
        { ...manifest, evaluatorMode: "directional_numeric" },
        makePred({ direction: "up", baselineValue: 100 }),
        makeObs({ p95_ms: 112 }),
      ).hit,
    ).toBe(true);

    // End-to-end `handleAnalyticsAction` on dynamic domain `api_latency` (zero hardcoding!)
    for (let day = 1; day <= 6; day += 1) {
      env.domainRegistry.upsertObservation(chatId, manifest, {
        entityKey: "gateway",
        obsDate: `2026-12-0${day}`,
        metrics: { p95_ms: 100 + day * 5 },
      });
    }

    const deps = {
      sandbox: env.sandbox,
      store: env.store,
      audit: env.audit,
      analyticsDb: env.analyticsDb,
      domainRegistry: env.domainRegistry,
      collectorPlugins: env.collectorPlugins,
      causalEngine: env.causalEngine,
    } as unknown as ActionHandlerDeps;

    const ctx: ActionExecutionContext = {
      api: {} as ActionExecutionContext["api"],
      botId: 999,
      chatId,
      isGroupChat: true,
      userId: 42,
      displayName: "Huynh",
      role: "owner",
    };

    const state1: ActionMutableState = { lines: [], observations: [], executedTools: [] };
    await handleAnalyticsAction(
      { type: "analyze_domain", domain: "api_latency", entityKey: "gateway", windowDays: 14 },
      ctx,
      deps,
      state1,
    );
    expect(state1.observations.length).toBe(1);
    expect(state1.observations[0]!.tool).toBe("analyze_domain");

    // Add a new day with jump -> run 2nd analysis -> verify automatic `deltaFromPrev`!
    env.domainRegistry.upsertObservation(chatId, manifest, {
      entityKey: "gateway",
      obsDate: "2026-12-07",
      metrics: { p95_ms: 165 },
    });

    const state2: ActionMutableState = { lines: [], observations: [], executedTools: [] };
    await handleAnalyticsAction(
      { type: "analyze_domain", domain: "api_latency", entityKey: "gateway", windowDays: 14 },
      ctx,
      deps,
      state2,
    );

    const reports = env.domainRegistry.getRecentReports(chatId, manifest, "gateway", 5);
    expect(reports.length).toBe(2);
    expect(reports[0]!.deltaFromPrev).toBeTruthy();
    expect(reports[0]!.deltaFromPrev).toContain("→");
    expect(state2.observations[0]!.output).toContain("SO SÁNH VỚI BÁO CÁO TRƯỚC");
  });
});

describe("v14 Part B — Deep Causal Attribution, Aleatoric Gate, Double-Loop Patch & Pre-Flight Verifier", () => {
  it("attributes TOOL_OMISSION_OR_BAD_ARGS from real turn_traces, patches preconditions, freezes regression case, and catches violation at 0ms Pre-Flight", async () => {
    const env = await makeTempEnv();
    const chatId = -100444;
    const userId = 101;

    // Step 1: Record execution trace where bot forgot to call `search_history`
    env.causalEngine.recordTurnTrace(chatId, {
      userId,
      speaker: "Huynh",
      prompt: "Tìm lại lịch sử tin nhắn hôm qua anh Tuấn nói về kèo chứng khoán",
      domain: "general",
      ragIds: [],
      cognitiveAssetIds: [],
      toolsRouted: ["memory_search"],
      toolsExecuted: [],
      replyExcerpt: "Em không thấy anh Tuấn nói gì hôm qua đâu anh.",
      latencyMs: 650,
    });

    // Step 2: User complains -> causal engine inspects trace & patches deterministically
    const res = await env.causalEngine.diagnoseAndPatchFailure(chatId, {
      userId,
      speaker: "Huynh",
      userFeedback: "anh bảo tìm lịch sử hôm qua mà em không tra cứu gì cả, tự đoán bừa!",
    });

    expect(res.diagnosis.faultStage).toBe("TOOL_OMISSION_OR_BAD_ARGS");
    expect(res.diagnosis.epistemicType).toBe("epistemic");
    expect(res.regressionCaseId).toBeTruthy();

    const preconds = env.causalDb.listActivePreconditions(chatId);
    expect(preconds.length).toBe(1);
    expect(preconds[0]!.requiredTool).toBe("search_history");

    // Step 3: 0ms Pre-Flight Verifier catches violation BEFORE sending when tool is skipped!
    const badCheck = env.causalEngine.verifyBeforeSend({
      chatId,
      prompt: "kiểm tra lại lịch sử tin nhắn hôm qua giúp anh",
      domainManifest: null,
      toolsExecuted: [],
      draftReply: "Hôm qua không có ai nhắn gì anh ạ.",
    });
    expect(badCheck.ok).toBe(false);
    expect(badCheck.violations.some((v) => v.code === "TOOL_PRECONDITION_MISSED")).toBe(true);
    expect(badCheck.correctionPrompt).toContain("search_history");

    // Passes immediately once `search_history` IS executed!
    const goodCheck = env.causalEngine.verifyBeforeSend({
      chatId,
      prompt: "kiểm tra lại lịch sử tin nhắn hôm qua giúp anh",
      domainManifest: null,
      toolsExecuted: ["search_history"],
      draftReply: "Theo lịch sử hôm qua, anh Tuấn đã chốt mã FPT lúc 14h20.",
    });
    expect(goodCheck.ok).toBe(true);

    // Step 4: Frozen Regression Replay executes deterministically and passes!
    const replay = env.causalEngine.runRegressionReplay(chatId);
    expect(replay.total).toBeGreaterThanOrEqual(1);
    expect(replay.passed).toBe(replay.total);
    expect(replay.failed).toBe(0);
  });

  it("isolates ALEATORIC_NOISE on iid_random domains (zero rule mutation) and blocks overconfident replies at Pre-Flight", async () => {
    const env = await makeTempEnv();
    const chatId = -100555;
    const xsmbManifest = env.domainRegistry.getDomain(chatId, "xsmb");
    expect(xsmbManifest).not.toBeNull();
    expect(xsmbManifest!.domainClass).toBe("iid_random");

    // Normal prediction miss on iid_random -> MUST be classified ALEATORIC_NOISE with zero mutation
    const diagRes = await env.causalEngine.diagnoseAndPatchFailure(chatId, {
      userId: 77,
      speaker: "system_eval",
      userFeedback: "Dự báo kỳ 2026-12-09 không trúng",
      explicitDomain: "xsmb",
      isPredictionMissOnly: true,
    });

    expect(diagRes.diagnosis.faultStage).toBe("ALEATORIC_NOISE");
    expect(diagRes.diagnosis.epistemicType).toBe("aleatoric");
    expect(diagRes.regressionCaseId).toBeUndefined();
    expect(env.causalDb.listActivePreconditions(chatId)).toHaveLength(0);

    // Pre-Flight Verifier catches gambler's fallacy / guaranteed-win claim on iid_random!
    const overconfident = env.causalEngine.verifyBeforeSend({
      chatId,
      prompt: "phân tích cầu xsmb hôm nay",
      domainManifest: xsmbManifest,
      toolsExecuted: ["analyze_domain"],
      draftReply: "Con 88 hôm nay chắc chắn trúng 100% không thể trượt đâu anh!",
    });
    expect(overconfident.ok).toBe(false);
    expect(overconfident.violations.some((v) => v.code === "IID_OVERCONFIDENCE")).toBe(true);

    const calibrated = env.causalEngine.verifyBeforeSend({
      chatId,
      prompt: "phân tích cầu xsmb hôm nay",
      domainManifest: xsmbManifest,
      toolsExecuted: ["analyze_domain"],
      draftReply: "Theo tần suất 30 kỳ, 88 xuất hiện nhiều nhưng mỗi kỳ quay độc lập ~23.7% nên chỉ tham khảo.",
    });
    expect(calibrated.ok).toBe(true);
  });

  it("patches CognitiveAsset directly on REASONING_OR_BOUNDARY_ERROR and catches unaddressed failureBoundaries at Pre-Flight", async () => {
    const env = await makeTempEnv();
    const chatId = -100666;

    const { asset } = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "mental_model",
      domain: "stock_vn",
      title: "Chiến lược Momentum Cổ phiếu VN",
      problemArchetype: "Đánh giá xu hướng tăng cổ phiếu theo thanh khoản",
      coreMechanism: "Kết hợp RSI(14) và khối lượng vượt trung bình 20 phiên.",
      applicableConditions: ["Thị trường có thanh khoản cao"],
      failureBoundaries: ["Không áp dụng khi cổ phiếu thanh khoản thấp hoặc dính tin đồn pháp lý"],
      provenance: "test",
    });

    // Record trace referencing this CognitiveAsset
    env.causalEngine.recordTurnTrace(chatId, {
      userId: 55,
      speaker: "Huynh",
      prompt: "phân tích cổ phiếu penny thanh khoản thấp đang tăng trần",
      domain: "stock_vn",
      ragIds: [],
      cognitiveAssetIds: [asset.id],
      toolsRouted: ["analytics"],
      toolsExecuted: ["analyze_domain"],
      replyExcerpt: "Đà tăng rất đẹp, anh có thể giải ngân ngay.",
      latencyMs: 900,
    });

    // Pre-Flight Verifier detects failureBoundary overlap ("cổ phiếu", "thanh khoản", "thấp") without caveat!
    const ignored = env.causalEngine.verifyBeforeSend({
      chatId,
      prompt: "phân tích cổ phiếu thanh khoản thấp hôm nay",
      domainManifest: env.domainRegistry.getDomain(chatId, "stock_vn"),
      toolsExecuted: ["analyze_domain"],
      activeCognitiveAssets: [asset],
      draftReply: "Mã này đang tăng mạnh, có thể mua theo xu hướng ngay.",
    });
    expect(ignored.ok).toBe(false);
    expect(ignored.violations.some((v) => v.code === "FAILURE_BOUNDARY_IGNORED")).toBe(true);

    // Double-Loop Surgical Patch mutates the CognitiveAsset directly (version 1 -> 2)
    await env.causalEngine.diagnoseAndPatchFailure(chatId, {
      userId: 55,
      speaker: "Huynh",
      userFeedback: "phân tích thiếu cảnh báo rủi ro thanh khoản thấp!",
      explicitDomain: "stock_vn",
    });

    const updated = env.cognitiveStore.getAssetById(chatId, asset.id);
    expect(updated).not.toBeNull();
    expect(updated!.version).toBeGreaterThanOrEqual(2);
    expect(updated!.domainRules.some((r) => r.includes("thanh khoản thấp"))).toBe(true);
  });

  it("registers /domain and /diagnose command handlers cleanly and executes subcommands", async () => {
    const env = await makeTempEnv();
    const handlers = new Map<string, (ctx: unknown) => Promise<void>>();
    const fakeBot = {
      command: (name: string, fn: (ctx: unknown) => Promise<void>) => {
        handlers.set(name, fn);
      },
    } as unknown as Parameters<typeof registerDomainCommands>[0];

    const replies: string[] = [];
    registerDomainCommands(fakeBot, {
      domainRegistry: env.domainRegistry,
      audit: env.audit,
      resolveRoleOrNotify: async () => "owner",
      sendLongReply: async (_ctx, text) => {
        replies.push(text);
      },
      getDisplayName: () => "Huynh",
    });

    registerDiagnoseCommands(fakeBot, {
      causalDb: env.causalDb,
      causalEngine: env.causalEngine,
      audit: env.audit,
      resolveRoleOrNotify: async () => "owner",
      sendLongReply: async (_ctx, text) => {
        replies.push(text);
      },
    });

    expect(handlers.has("domain")).toBe(true);
    expect(handlers.has("diagnose")).toBe(true);

    const makeCtx = (match: string) => ({
      match,
      chat: { id: -100777, type: "supergroup" },
      from: { id: 1, username: "huynhnv135" },
    });

    await handlers.get("domain")!(makeCtx("create iot_temp private numeric_series Nhiệt độ phòng server"));
    expect(replies.at(-1)).toContain("iot_temp");

    await handlers.get("domain")!(makeCtx("list"));
    expect(replies.at(-1)).toContain("iot_temp");

    await handlers.get("diagnose")!(makeCtx("replay"));
    expect(replies.at(-1)).toContain("regression_cases");

    // Seed a real failure -> verify `/diagnose replay` runs Regression Replay!
    env.causalEngine.recordTurnTrace(-100777, {
      userId: 1,
      speaker: "Huynh",
      prompt: "Tìm lại lịch sử tin nhắn hôm qua",
      domain: "general",
      ragIds: [],
      cognitiveAssetIds: [],
      toolsRouted: ["memory_search"],
      toolsExecuted: [],
      replyExcerpt: "Không tìm thấy.",
      latencyMs: 300,
    });
    await env.causalEngine.diagnoseAndPatchFailure(-100777, {
      userId: 1,
      speaker: "Huynh",
      userFeedback: "anh bảo tìm lịch sử hôm qua mà không tra!",
    });
    await handlers.get("diagnose")!(makeCtx("replay"));
    expect(replies.at(-1)).toContain("Regression Replay");
  });
});
