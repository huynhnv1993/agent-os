import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CausalSelfImprovementEngine } from "../src/ai/causal-engine.js";
import { CognitiveAutoCompiler } from "../src/ai/cognitive-compiler.js";
import { CognitiveRagEngine } from "../src/ai/cognitive-rag.js";
import {
  evaluateSafeFormula,
  executeUniversalAlgorithm,
  runAlgorithmTestCases,
  runFormulaPipeline,
} from "../src/ai/universal-compute.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { CausalLearningDb } from "../src/storage/causal-learning-db.js";
import {
  CognitiveAssetStore,
  computeTemporalFreshness,
  deidentifyTextForVault,
} from "../src/storage/cognitive-asset-store.js";
import { DynamicDomainRegistry } from "../src/storage/domain-registry.js";
import { EntityGraphStore } from "../src/storage/entity-graph.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { handleCognitiveAction } from "../src/telegram/actions/cognitive-actions.js";
import type {
  ActionExecutionContext,
  ActionHandlerDeps,
  ActionMutableState,
} from "../src/telegram/actions/types.js";
import { registerBrainCommands } from "../src/telegram/brain-commands.js";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

async function makeTempEnv() {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "cucsuc-v15-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir, 1_000_000);
  await sandbox.ensureRoot();
  const memoryDb = new GroupMemoryDb(sandbox);
  const domainRegistry = new DynamicDomainRegistry(sandbox, memoryDb);
  const entityGraph = new EntityGraphStore(memoryDb);
  const cognitiveStore = new CognitiveAssetStore(sandbox, memoryDb);
  const cognitiveRag = new CognitiveRagEngine(cognitiveStore);
  const cognitiveCompiler = new CognitiveAutoCompiler(cognitiveStore, {
    domainRegistry,
  });
  const audit = new AuditLogger(sandbox);

  cleanups.push(() => {
    domainRegistry.closeAll();
    cognitiveStore.closeVault();
    memoryDb.closeAll();
  });

  return {
    sandbox,
    memoryDb,
    domainRegistry,
    entityGraph,
    cognitiveStore,
    cognitiveRag,
    cognitiveCompiler,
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

describe("v15 Package 1 — True Utilization Attribution, Priority 1-Hop Graph-RAG & Contradiction Gate", () => {
  it("prevents spurious helped+1 on topic switch or unused reply, and credits ONLY genuinely utilized assets", async () => {
    const env = await makeTempEnv();
    const chatId = -200101;
    const userId = 10;

    const { asset } = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "playbook",
      domain: "engineering",
      problemArchetype: "Xử lý deadlock PostgreSQL khi migration bảng lớn",
      title: "Quy trình Migration PostgreSQL Zero-Downtime",
      coreMechanism: "Tạo index bằng CREATE INDEX CONCURRENTLY và đặt lock_timeout ngắn để tránh chặn traffic production.",
      domainRules: ["Luôn đặt lock_timeout <= 2s trước khi ALTER TABLE"],
      failureBoundaries: ["Không chạy CONCURRENTLY bên trong khối transaction BEGIN/COMMIT"],
      lifecycle: "active",
      createdBy: "test",
    });
    expect(asset).not.toBeNull();

    // Case 1: Injected -> bot reply IGNORES the asset -> same topic next turn -> NO credit!
    const p1 = await env.cognitiveRag.assembleCognitiveProgram(
      chatId,
      "hướng dẫn migration postgresql bảng lớn không bị deadlock",
      { userId },
    );
    expect(p1.appliedAssetIds).toContain(asset!.id);
    env.cognitiveRag.recordAppliedReply(chatId, userId, "Dạ anh cứ chạy bình thường thôi ạ.", [], { messageId: 1 });
    const fb1 = env.cognitiveRag.recordTurnFeedback(chatId, "helped", userId, {
      nextPrompt: "ok cảm ơn em nhé",
    });
    expect(fb1.skippedReason).toBe("not_utilized_in_reply");
    expect(env.cognitiveStore.getAssetById(chatId, asset!.id)!.helpedCount).toBe(0);

    // Case 2: Injected -> bot reply USES it -> user switches to UNRELATED lunch topic -> NO credit!
    await env.cognitiveRag.assembleCognitiveProgram(
      chatId,
      "hướng dẫn migration postgresql bảng lớn không bị deadlock",
      { userId },
    );
    env.cognitiveRag.recordAppliedReply(
      chatId,
      userId,
      `[${asset!.id}] Anh nhớ đặt lock_timeout ngắn và chạy CREATE INDEX CONCURRENTLY để tránh deadlock production nhé.`,
      [], { messageId: 2 },
    );
    const fb2 = env.cognitiveRag.recordTurnFeedback(chatId, "helped", userId, {
      nextPrompt: "trưa nay nhà bếp nấu món gì ngon vậy mọi người?",
    });
    expect(fb2.skippedReason).toBe("topic_switch_neutral");
    expect(env.cognitiveStore.getAssetById(chatId, asset!.id)!.helpedCount).toBe(0);

    // Case 3: Injected -> bot reply USES it -> user continues SAME topic or praises -> genuine helped +1!
    await env.cognitiveRag.assembleCognitiveProgram(
      chatId,
      "hướng dẫn migration postgresql bảng lớn không bị deadlock",
      { userId },
    );
    env.cognitiveRag.recordAppliedReply(
      chatId,
      userId,
      `[${asset!.id}] Anh dùng CREATE INDEX CONCURRENTLY và lock_timeout <= 2s để migration zero-downtime.`,
      [], { messageId: 3 },
    );
    const fb3 = env.cognitiveRag.recordTurnFeedback(chatId, "helped", userId, {
      nextPrompt: "chuẩn rồi cảm ơn em, migration postgresql chạy mượt luôn",
      explicitPositive: true,
    });
    expect(fb3.skippedReason).toBeUndefined();
    expect(env.cognitiveStore.getAssetById(chatId, asset!.id)!.helpedCount).toBe(1);
  });

  it("never truncates failureBoundaries under tight char budget and surfaces 1-hop contradicts/uses_data/extends links", async () => {
    const env = await makeTempEnv();
    const chatId = -200102;

    const a1 = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "playbook",
      domain: "api_latency",
      problemArchetype: "Tối ưu độ trễ p95 API production",
      title: "Chiến lược tối ưu p95 API Gateway",
      coreMechanism: "Dùng connection pooling + circuit breaker + cache read-through để giảm p95 latency.",
      domainRules: ["Đo p95/p99 thay vì trung bình", "Giữ timeout downstream nhỏ hơn upstream"],
      thinkingSteps: ["1. Xác định bottleneck", "2. Cô lập downstream chậm", "3. Đo lại p95 sau khi đổi"],
      failureBoundaries: ["TUYỆT ĐỐI KHÔNG bật cache lâu cho dữ liệu giao dịch tài chính realtime. "
        + "Đối chiếu nguồn trước khi dùng. ".repeat(3) + "TAIL: dừng nếu dữ liệu chưa được kiểm chứng."],
      lifecycle: "verified",
      createdBy: "test",
    }).asset!;

    const a2 = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "wisdom",
      domain: "api_latency",
      problemArchetype: "Tắt cache khi dữ liệu thanh toán thay đổi liên tục",
      title: "Cấm cache dữ liệu thanh toán realtime",
      coreMechanism: "Không được dùng cache cho số dư ví vì gây lệch tiền.",
      lifecycle: "active",
      createdBy: "test",
    }).asset!;

    const a3 = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "mental_model",
      domain: "api_latency",
      problemArchetype: "Giám sát SLO error budget",
      title: "Mô hình SLO Error Budget",
      coreMechanism: "Phân bổ ngân sách lỗi theo cửa sổ trượt 30 ngày.",
      lifecycle: "active",
      createdBy: "test",
    }).asset!;

    env.cognitiveStore.addLink(chatId, a1.id, a2.id, "contradicts", "Mâu thuẫn chính sách cache realtime");
    env.cognitiveStore.addLink(chatId, a1.id, "domain:api_latency", "uses_data", "Liên kết kho độ trễ API");
    env.cognitiveStore.addLink(chatId, a1.id, a3.id, "extends", "Kết hợp giám sát SLO");

    const prog = await env.cognitiveRag.assembleCognitiveProgram(
      chatId,
      "tối ưu độ trễ p95 api gateway cho dữ liệu giao dịch tài chính realtime",
      { maxChars: 520 },
    );

    expect(prog.programBlock).toBeTruthy();
    // A tight budget may omit an entire procedure, but cannot detach its conditions.
    expect(prog.programBlock!.length).toBeLessThanOrEqual(520);
    if (prog.appliedAssetIds.includes(a1.id)) {
      expect(prog.programBlock!).toContain(a1.coreMechanism);
      expect(prog.programBlock!).toContain(a1.failureBoundaries[0]);
      expect(prog.programBlock!).toContain("MÂU THUẪN");
    } else {
      expect(prog.programBlock!).not.toContain(a1.coreMechanism);
    }
    const complete = await env.cognitiveRag.assembleCognitiveProgram(chatId,
      "tối ưu độ trễ p95 api gateway cho dữ liệu giao dịch tài chính realtime",
      { maxChars: 1600, selectRelevant: async () => [a1.id] });
    expect(complete.programBlock!.length).toBeLessThanOrEqual(1600);
    expect(complete.programBlock).toContain(a1.coreMechanism);
    expect(complete.programBlock).toContain(a1.failureBoundaries[0]);
    expect(complete.programBlock).toContain("MÂU THUẪN");
    expect(complete.programBlock).toContain('domain="api_latency"');
  });

  it("links assets to dynamic v14 domains (uses_data) and detects contradicts & supersedes cleanly", async () => {
    const env = await makeTempEnv();
    const chatId = -200103;

    env.domainRegistry.registerDomain(chatId, {
      domainId: "cache_policy",
      title: "Chính sách Caching Hệ thống",
      description: "Quản lý cache TTL Redis và dữ liệu realtime",
      keywords: ["redis", "cache", "ttl", "realtime"],
      scope: "group_private",
      domainClass: "signal_driven",
      computeMode: "numeric_series",
      evaluatorMode: "numeric_error",
      collectorPlugin: "manual",
      createdBy: "admin",
    });

    const first = await env.cognitiveCompiler.compileTurn({
      chatId,
      speaker: "Huynh",
      question: "Thiết kế quy tắc cache TTL Redis cho endpoint báo giá sản phẩm",
      outcome: { generation: "completed", delivery: "delivered", validation: "passed" },
      sources: [{ chatId, kind: "human_statement", sourceRef: "message:cache_old", status: "success",
        content: "Luôn bật cache TTL Redis 3600 giây cho endpoint báo giá để giảm tải database và giữ hiệu năng ổn định cho toàn bộ hệ thống backend." }],
      answer:
        "Luôn bật cache TTL Redis 3600 giây cho endpoint báo giá để giảm tải database và giữ hiệu năng ổn định cho toàn bộ hệ thống backend.",
    });
    expect(first.status).toBe("created");
    expect(first.asset?.domain).toBe("cache_policy");

    const links1 = env.cognitiveStore.getLinksForAsset(chatId, first.asset!.id);
    expect(links1.some((l) => l.relation === "uses_data" && l.toId === "domain:cache_policy")).toBe(true);

    // Second turn directly supersedes the old rule
    const second = await env.cognitiveCompiler.compileTurn({
      chatId,
      speaker: "Huynh",
      question: "Cập nhật quy trình thay thế bỏ cách cũ không được dùng cache TTL Redis cho endpoint báo giá realtime",
      outcome: { generation: "completed", delivery: "delivered", validation: "passed" },
      sources: [{ chatId, kind: "human_statement", sourceRef: "message:cache_correction", status: "success",
        content: "Từ giờ thay thế bỏ cách cũ: tuyệt đối không được dùng cache TTL Redis 3600 giây cho endpoint báo giá realtime vì gây lệch giá giao dịch." }],
      answer:
        "Từ giờ thay thế bỏ cách cũ: tuyệt đối không được dùng cache TTL Redis 3600 giây cho endpoint báo giá realtime vì gây lệch giá giao dịch.",
    });
    expect(second.status).toBe("created");

    const links2 = env.cognitiveStore.getLinksForAsset(chatId, second.asset!.id);
    expect(links2.some((l) => l.relation === "supersedes" && l.toId === first.asset!.id)).toBe(true);
    // Old asset automatically transitioned to `mutated` so it no longer competes in RAG!
    expect(env.cognitiveStore.getAssetById(chatId, first.asset!.id)!.lifecycle).toBe("mutated");
  });
});

describe("v15 Package 2 — Dual-Aspect Vectors, Temporal Decay, Version Rollback & Sleep-Time Miner", () => {
  it("retrieves via dual-aspect trigger vector, decays stale operational playbooks, and rolls back versions cleanly", async () => {
    const env = await makeTempEnv();
    const chatId = -200201;

    const { asset } = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "playbook",
      domain: "ops",
      problemArchetype: "Lỗi OOM crash container production vào giờ cao điểm",
      title: "Xử lý OOM Container",
      coreMechanism: "Tăng giới hạn heap Node.js và phân tích heap snapshot.",
      domainRules: ["Kiểm tra RSS trước khi restart"],
      lifecycle: "active",
      createdBy: "admin",
    });

    // Save distinct `trigger` aspect vector (orthogonal to `full`) -> searchHybrid matches it!
    const trigVec = new Float32Array(8).fill(0);
    trigVec[3] = 1;
    const mechVec = new Float32Array(8).fill(0);
    mechVec[5] = 1;
    env.cognitiveStore.saveAspectEmbedding(chatId, asset!.id, "trigger", "test-m", trigVec);
    env.cognitiveStore.saveAspectEmbedding(chatId, asset!.id, "mechanism", "test-m", mechVec);

    const hits = env.cognitiveStore.searchHybrid(chatId, "symptom query without lexical match", {
      queryVector: trigVec,
      limit: 3,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.asset.id).toBe(asset!.id);
    expect(hits[0]!.cosine).toBeCloseTo(1, 3);

    // Temporal Half-Life Decay: 180-day-old active playbook decays; canonical/verified algorithm does NOT!
    const oldDate = new Date(Date.now() - 180 * 86_400_000).toISOString();
    const decayed = computeTemporalFreshness({ lifecycle: "active", assetType: "playbook", updatedAt: oldDate });
    expect(decayed.stale).toBe(true);
    expect(decayed.multiplier).toBeLessThan(0.8);

    const timeless = computeTemporalFreshness({ lifecycle: "verified", assetType: "algorithm", updatedAt: oldDate });
    expect(timeless.stale).toBe(false);
    expect(timeless.multiplier).toBe(1.0);

    // Version snapshots & Non-Destructive Rollback (v1 -> v2 -> rollback to v1 becomes v3!)
    const v2 = env.cognitiveStore.enrichAsset(chatId, asset!.id, {
      addRules: ["Luôn bật --max-old-space-size=4096"],
      note: "Thêm flag heap",
      source: "Admin",
    });
    expect(v2!.version).toBe(2);
    expect(env.cognitiveStore.listAssetVersions(chatId, asset!.id)).toHaveLength(2);

    const v3 = env.cognitiveStore.rollbackAssetVersion(chatId, asset!.id, 1, "Huynh");
    expect(v3!.version).toBe(3);
    expect(v3!.domainRules).toEqual(["Kiểm tra RSS trước khi restart"]);
    expect(env.cognitiveStore.listAssetVersions(chatId, asset!.id)).toHaveLength(3);
  });

  it("mines passive high-signal human-to-human threads and decisions into candidate assets", async () => {
    const env = await makeTempEnv();
    const chatId = -200202;

    await env.memoryDb.recordInteraction({
      chatId,
      userId: 501,
      speaker: "Vu Tran",
      kind: "signal_msg",
      question:
        "Kinh nghiệm thiết kế quy trình xử lý Change Request cho SDK: luôn tách riêng biên bản phạm vi gốc và báo giá phần phát sinh trước khi dev code.",
      minSignalThreshold: 0.1,
    });
    await env.memoryDb.addDecisions(chatId, [
      {
        summary: "Quy trình deploy production bắt buộc phải qua staging và có checklist rollback chi tiết.",
        ownerName: "Huynh",
        sourceSpeaker: "Huynh",
      },
    ]);

    const report = await env.cognitiveCompiler.mineGroupPassiveSources(chatId, {
      memoryDb: env.memoryDb,
      sinceDays: 7,
      maxNewAssets: 3,
    });

    expect(report.created).toBeGreaterThanOrEqual(1);
    const mined = env.cognitiveStore.listAssets(chatId, { limit: 10 });
    expect(mined.length).toBeGreaterThanOrEqual(1);
    expect(mined.some((a) => a.createdBy.startsWith("SleepMiner("))).toBe(true);
  });
});

describe("v15 Package 3 — Zero-Eval Safe Formula AST, Asset Unit Tests & Entity-Aware Vault Governance", () => {
  it("evaluates chained formula pipelines safely (0% eval), blocks malicious/unsafe formulas, and gates DSL mutations via testCases", async () => {
    const env = await makeTempEnv();
    const chatId = -200301;

    // Direct safe formula math + functions
    expect(evaluateSafeFormula("round(clamp((gain - cost) / cost * 100, 0, 500), 2)", { gain: 135, cost: 100 })).toBe(35);
    expect(evaluateSafeFormula("if(latency > 200, 1, 0)", { latency: 250 })).toBe(1);
    expect(() => evaluateSafeFormula("process.exit(1)", {})).toThrow();
    expect(() => evaluateSafeFormula("10 / 0", {})).toThrow();

    const goodDsl = {
      mode: "formula_pipeline" as const,
      steps: [
        { output: "net_profit", expr: "revenue - cost", unit: "VND" },
        { output: "roi_pct", expr: "round((net_profit / cost) * 100, 2)", unit: "%" },
      ],
      primaryOutput: "roi_pct",
      testCases: [
        { name: "profit_50_pct", input: { revenue: 150, cost: 100 }, expected: 50, tolerance: 0.01 },
        { name: "break_even", input: { revenue: 100, cost: 100 }, expected: 0, tolerance: 0.01 },
      ],
    };

    const pipeRes = runFormulaPipeline(goodDsl, { revenue: 180, cost: 120 });
    expect(pipeRes.primaryValue).toBe(50);
    expect(runAlgorithmTestCases(goodDsl).failed).toBe(0);

    const dispatched = executeUniversalAlgorithm(goodDsl, { facts: { revenue: 200, cost: 100 } });
    expect(dispatched.mode).toBe("formula_pipeline");
    expect(dispatched.summary).toContain("100");

    // Broken testCase MUST be rejected by CognitiveAssetStore!
    const brokenDsl = {
      ...goodDsl,
      testCases: [{ name: "wrong_expected", input: { revenue: 150, cost: 100 }, expected: 999, tolerance: 0.01 }],
    };
    const rejected = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "algorithm",
      domain: "finance",
      problemArchetype: "Tính ROI chiến dịch",
      title: "Công thức tính ROI",
      coreMechanism: "Tính lợi nhuận ròng chia chi phí nhân 100%.",
      executableDsl: brokenDsl,
      createdBy: "test",
    });
    expect(rejected.action).toBe("rejected");
    expect(rejected.reason).toContain("unit test case");

    // Valid testCases accepted!
    const accepted = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "algorithm",
      domain: "finance",
      problemArchetype: "Tính ROI chiến dịch",
      title: "Công thức tính ROI chuẩn",
      coreMechanism: "Tính lợi nhuận ròng chia chi phí nhân 100%.",
      executableDsl: goodDsl,
      createdBy: "test",
    });
    expect(accepted.action).toBe("created");
  });

  it("strips group-specific entity terms when promoting to Global Vault, nominates verified assets, and wires /brain v15 subcommands", async () => {
    const env = await makeTempEnv();
    const chatId = -200302;

    // Direct entity-aware de-identification test
    const deid = deidentifyTextForVault(
      "Theo anh @vuta19 (chủ tịt Vũ) ở EPAY, cần chốt spec trước khi code.",
      ["chủ tịt Vũ", "EPAY", "Vu Tran"],
    );
    expect(deid).not.toContain("@vuta19");
    expect(deid).not.toContain("chủ tịt Vũ");
    expect(deid).not.toContain("EPAY");
    expect(deid).toContain("[thực thể nội bộ]");

    const { asset } = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "playbook",
      domain: "engineering",
      problemArchetype: "Chốt spec dự án EPAY với chủ tịt Vũ",
      title: "Quy trình chốt Spec EPAY",
      coreMechanism: "Yêu cầu chủ tịt Vũ và team EPAY ký nhận scope trước khi code.",
      lifecycle: "active",
      createdBy: "test",
    });

    // Credit 2 genuine `helped` outcomes -> automatically enters Vault Nomination queue!
    env.cognitiveStore.recordOutcome(chatId, [asset!.id], "helped");
    env.cognitiveStore.recordOutcome(chatId, [asset!.id], "helped");
    const nominees = env.cognitiveStore.listVaultNominationCandidates(chatId, 5);
    expect(nominees.some((n) => n.id === asset!.id)).toBe(true);

    // Promote with entity terms -> Global Vault copy is 100% stripped of EPAY / chủ tịt Vũ!
    const promoted = env.cognitiveStore.promoteToGlobalVault(chatId, asset!.id, "Huynh", [
      "chủ tịt Vũ",
      "EPAY",
    ]);
    expect(promoted).not.toBeNull();
    expect(promoted!.title).not.toContain("EPAY");
    expect(promoted!.coreMechanism).not.toContain("chủ tịt Vũ");

    // Verify /brain v15 subcommands (`versions`, `rollback`, `nominees`, `mine`)
    const handlers = new Map<string, (ctx: unknown) => Promise<void>>();
    const fakeBot = {
      command: (name: string, fn: (ctx: unknown) => Promise<void>) => handlers.set(name, fn),
      callbackQuery: () => undefined,
    } as unknown as Parameters<typeof registerBrainCommands>[0];
    const replies: string[] = [];
    registerBrainCommands(fakeBot, {
      cognitiveStore: env.cognitiveStore,
      cognitiveCompiler: env.cognitiveCompiler,
      memoryDb: env.memoryDb,
      entityGraph: env.entityGraph,
      sandbox: env.sandbox,
      audit: env.audit,
      resolveRoleOrNotify: async () => "owner",
      sendLongReply: async (_ctx, text) => {
        replies.push(text);
      },
      getDisplayName: () => "Huynh",
    });

    const mkCtx = (match: string) => ({
      match,
      chat: { id: chatId, type: "supergroup" },
      from: { id: 1, username: "huynhnv135" },
      reply: async (t: string) => {
        replies.push(t);
      },
    });

    await handlers.get("brain")!(mkCtx(`versions ${asset!.id}`));
    expect(replies.at(-1)).toContain("Lịch sử phiên bản");

    await handlers.get("brain")!(mkCtx("mine"));
    expect(replies.at(-1)).toContain("khai thác tri thức thụ động");
  });
});

describe("v15.1 Hardening Audit Fixes (B-1, B-2, H-1, H-2, H-3, M-1, M-2, M-3)", () => {
  it("[B-1 & H-1] diagnoses the PREVIOUS faulty trace (not the apology turn) and blocks single-word precondition spam", async () => {
    const env = await makeTempEnv();
    const chatId = -200901;
    const userId = 88;
    const causalDb = new CausalLearningDb(env.memoryDb);
    const causalEngine = new CausalSelfImprovementEngine(causalDb, env.domainRegistry, {
      cognitiveStore: env.cognitiveStore,
    });

    // Turn 1 (Faulty): user asked about history, bot forgot `search_history`
    const faultyTrace = causalEngine.recordTurnTrace(chatId, {
      userId,
      speaker: "Huynh",
      prompt: "Tìm lại lịch sử tin nhắn hôm qua về kèo FPT giúp anh",
      domain: "general",
      toolsRouted: ["memory_search"],
      toolsExecuted: [],
      replyExcerpt: "Em không thấy gì đâu anh.",
      latencyMs: 500,
    });

    // Simulate commands.ts capturing `previousFaultyTraceId` BEFORE recording Turn 2 (correction/apology turn)!
    const capturedPrevId = causalEngine.getLatestTraceIdForUser(chatId, userId);
    expect(capturedPrevId).toBe(faultyTrace.id);

    // Turn 2 (Correction + Apology): recorded right after reply
    const apologyTrace = causalEngine.recordTurnTrace(chatId, {
      userId,
      speaker: "Huynh",
      prompt: "anh bảo tìm lịch sử hôm qua mà không tra cứu gì cả!",
      domain: "general",
      toolsRouted: ["memory_search"],
      toolsExecuted: ["search_history"], // Bot already apologized & searched in Turn 2!
      replyExcerpt: "Dạ em xin lỗi anh, em vừa tra lại rồi ạ.",
      latencyMs: 700,
    });
    expect(apologyTrace.id).not.toBe(faultyTrace.id);

    // Passing `targetTraceId = capturedPrevId` MUST inspect `faultyTrace` (NOT `apologyTrace`)!
    const diag = await causalEngine.diagnoseAndPatchFailure(chatId, {
      userId,
      speaker: "Huynh",
      userFeedback: "anh bảo tìm lịch sử hôm qua mà không tra cứu gì cả!",
      targetTraceId: capturedPrevId,
    });
    expect(diag.diagnosis.traceId).toBe(faultyTrace.id);
    expect(diag.diagnosis.faultStage).toBe("TOOL_OMISSION_OR_BAD_ARGS");

    // [H-1] Single-word casual chat must NOT trigger precondition spam!
    const casualHits = causalEngine.matchPreconditions(chatId, "hôm nay trời lạnh quá nhỉ", "general");
    expect(casualHits).toHaveLength(0);

    // Multi-keyword real history query DOES trigger the learned precondition!
    const realHits = causalEngine.matchPreconditions(
      chatId,
      "tra lại lịch sử tin nhắn hôm qua xem anh Tuấn chốt gì",
      "general",
    );
    expect(realHits.some((p) => p.requiredTool === "search_history")).toBe(true);
  });

  it("[B-2] prevents casual chat from false-matching general_analytics or short substring keywords, and allows deleting seed safely", async () => {
    const env = await makeTempEnv();
    const chatId = -200902;

    // Register a domain with short keyword `"lo"` -> MUST NOT match `"hello"` / `"deploy"` / `"rollback"`!
    env.domainRegistry.registerDomain(chatId, {
      domainId: "short_kw_test",
      title: "Test short keyword",
      description: "Domain test ranh giới từ",
      keywords: ["lo", "de"],
      scope: "group_private",
      domainClass: "signal_driven",
      computeMode: "numeric_series",
      evaluatorMode: "numeric_error",
      collectorPlugin: "manual",
      createdBy: "admin",
    });

    expect(env.domainRegistry.resolveDomainForQuery(chatId, "hello anh em chuẩn bị deploy rollback nhé")).toBeNull();
    // Casual mention of `"dữ liệu"` or `"báo cáo"` must NOT pollute every chat with `general_analytics`!
    expect(env.domainRegistry.resolveDomainForQuery(chatId, "gửi anh xem dữ liệu báo cáo nhanh cái")).toBeNull();

    // Non-owner cannot delete `owner_chat_id=0` seed; Owner CAN delete it cleanly!
    expect(env.domainRegistry.deleteDomain(chatId, "general_analytics", false)).toBe(false);
    expect(env.domainRegistry.deleteDomain(chatId, "general_analytics", true)).toBe(true);
    expect(env.domainRegistry.getDomain(chatId, "general_analytics")).toBeNull();
  });

  it("[H-2 & H-3 & M-1 & M-2 & M-3] bridges shared v14 series into adapt_and_apply_asset, refreshes dual-aspect vectors, enforces miner idempotency, praise utilization & baseline snapshots", async () => {
    const env = await makeTempEnv();
    const chatId = -200903;
    const userId = 33;

    // [H-2] Seed a SHARED v14 domain (`.bot/domains/crypto_h2.sqlite`) with custom `primaryNumericField: "btc_usd"`
    const cryptoManifest = env.domainRegistry.registerDomain(chatId, {
      domainId: "crypto_h2",
      title: "Crypto BTC",
      description: "Theo dõi giá BTC",
      keywords: ["btc", "bitcoin"],
      scope: "shared",
      domainClass: "signal_driven",
      computeMode: "numeric_series",
      evaluatorMode: "directional_numeric",
      metricSchema: {
        requiredFields: ["btc_usd"],
        numericFields: ["btc_usd"],
        positiveFields: ["btc_usd"],
        primaryNumericField: "btc_usd",
      },
      collectorPlugin: "manual",
      createdBy: "owner",
    });
    for (let d = 1; d <= 6; d += 1) {
      env.domainRegistry.upsertObservation(chatId, cryptoManifest, {
        entityKey: "btc",
        obsDate: `2026-12-0${d}`,
        metrics: { btc_usd: 90000 + d * 1000 },
      });
    }

    const { asset } = env.cognitiveStore.upsertAsset(chatId, {
      assetType: "algorithm",
      domain: "crypto_h2",
      problemArchetype: "Phân tích xu hướng giá BTC",
      title: "Thuật toán Momentum BTC",
      coreMechanism: "Dùng SMA ngắn/dài trên chuỗi giá BTC.",
      executableDsl: { mode: "numeric_series", windowDays: 30, shortWindow: 2, longWindow: 4 },
      lifecycle: "active",
      createdBy: "test",
    });

    const embeddedTexts: string[] = [];
    const fakeEmbedder = {
      modelId: "fake-v15-1",
      embed: async (text: string) => {
        embeddedTexts.push(text);
        const v = new Float32Array(8).fill(0);
        v[1] = 1;
        return v;
      },
    };

    const deps = {
      cognitiveStore: env.cognitiveStore,
      domainRegistry: env.domainRegistry,
      embedder: fakeEmbedder,
      audit: env.audit,
    } as unknown as ActionHandlerDeps;

    const ctx: ActionExecutionContext = {
      api: {} as ActionExecutionContext["api"],
      botId: 1,
      chatId,
      isGroupChat: true,
      userId,
      displayName: "Huynh",
      role: "owner",
    };

    // [H-2] `adapt_and_apply_asset` reads real shared `.bot/domains/crypto_h2.sqlite` observations!
    const s1: ActionMutableState = { lines: [], observations: [], executedTools: [], isAdmin: true };
    await handleCognitiveAction(
      {
        type: "adapt_and_apply_asset",
        assetId: asset!.id,
        newContext: "Kiểm tra xu hướng BTC tuần này",
        customParams: { entityKey: "btc" },
      },
      ctx,
      deps,
      s1,
    );
    expect(s1.observations[0]!.output).toContain("Latest=96000");

    // [H-3] `enrich_cognitive_asset` refreshes BOTH `full` AND dual-aspect (`trigger` + `mechanism`) vectors!
    const s2: ActionMutableState = { lines: [], observations: [], executedTools: [], isAdmin: true };
    await handleCognitiveAction(
      {
        type: "enrich_cognitive_asset",
        assetId: asset!.id,
        addRules: ["Luôn kiểm tra khối lượng giao dịch trước khi xác nhận breakout"],
        note: "Thêm quy tắc volume",
      },
      ctx,
      deps,
      s2,
    );
    expect(embeddedTexts.length).toBe(3); // full + trigger + mechanism!
    expect(env.cognitiveStore.listAssetsMissingDualAspectEmbeddings(chatId, "fake-v15-1", 10)).toHaveLength(0);

    // [M-1] Sleep-Time Miner idempotency: 2nd run on same decisions/signals creates ZERO duplicates!
    await env.memoryDb.addDecisions(chatId, [
      {
        summary: "Quy trình review kiến trúc bắt buộc kiểm tra bảo mật và rollback trước khi deploy.",
        ownerName: "Huynh",
        sourceSpeaker: "Huynh",
      },
    ]);
    const m1 = await env.cognitiveCompiler.mineGroupPassiveSources(chatId, {
      memoryDb: env.memoryDb,
      sinceDays: 7,
      maxNewAssets: 3,
    });
    expect(m1.created).toBe(1);
    const m2 = await env.cognitiveCompiler.mineGroupPassiveSources(chatId, {
      memoryDb: env.memoryDb,
      sinceDays: 7,
      maxNewAssets: 3,
    });
    expect(m2.created).toBe(0);
    expect(m2.enriched).toBe(0);

    // Praise about a paraphrase without exact asset attribution is not verified use.
    await env.cognitiveRag.assembleCognitiveProgram(chatId, "phân tích xu hướng giá momentum btc", { userId });
    env.cognitiveRag.recordAppliedReply(chatId, userId, "Động lượng momentum tuần này đang nghiêng về tăng nhẹ anh nhé.", []);
    const praiseFb = env.cognitiveRag.recordTurnFeedback(chatId, "helped", userId, {
      nextPrompt: "chuẩn rồi cảm ơn em nhiều nhé!",
    });
    expect(praiseFb.skippedReason).toBe("not_utilized_in_reply");
    expect(env.cognitiveStore.getAssetById(chatId, asset!.id)!.helpedCount).toBe(0);

    // [M-3] `ensureBaselineSnapshots` backfills legacy assets with 0 snapshots idempotently
    const grpDb = env.memoryDb.getGroupDatabase(chatId);
    grpDb.prepare("DELETE FROM cognitive_asset_versions WHERE asset_id = ?").run(asset!.id);
    expect(env.cognitiveStore.listAssetVersions(chatId, asset!.id)).toHaveLength(0);
    expect(env.cognitiveStore.ensureBaselineSnapshots(chatId)).toBeGreaterThanOrEqual(1);
    expect(env.cognitiveStore.listAssetVersions(chatId, asset!.id)).toHaveLength(1);
    expect(env.cognitiveStore.ensureBaselineSnapshots(chatId)).toBe(0);
  });
});
