import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CognitiveAutoCompiler } from "../ai/cognitive-compiler.js";
import { checkFailureBoundaryWarnings, CognitiveRagEngine } from "../ai/cognitive-rag.js";
import { LocalEmbeddingService } from "../ai/local-embedder.js";
import { runRuleDecisionTree, runWeightedDecisionMatrix } from "../ai/universal-compute.js";
import { SandboxFs } from "../security/sandbox-fs.js";
import { CognitiveAssetStore } from "../storage/cognitive-asset-store.js";
import { GroupMemoryDb } from "../storage/group-memory-db.js";

async function main(): Promise<void> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-eval-v13-"));
  const embedder = new LocalEmbeddingService();
  let passed = 0;
  let total = 0;

  const check = (label: string, ok: boolean, detail = ""): void => {
    total += 1;
    if (ok) passed += 1;
    console.log(`  ${ok ? "✅" : "❌"} ${label}${detail ? ` -> ${detail}` : ""}`);
  };

  try {
    console.log(`🧬 Warming up 384d embedding model (${embedder.modelId}) for Cognitive OS v13 Eval...`);
    await embedder.embed("warmup");
    const sandbox = new SandboxFs(tmpDir, 1_000_000);
    await sandbox.ensureRoot();
    const memoryDb = new GroupMemoryDb(sandbox);
    const store = new CognitiveAssetStore(sandbox, memoryDb);
    const rag = new CognitiveRagEngine(store, { embedder });
    const compiler = new CognitiveAutoCompiler(store, { embedder, maxCompilesPerHour: 10 });
    const chatId = -100999999;

    const seedAndEmbed = async (input: Parameters<CognitiveAssetStore["upsertAsset"]>[1]) => {
      const res = store.upsertAsset(chatId, input);
      if (res.asset) {
        const vec = await embedder.embed(`${res.asset.title} | ${res.asset.problemArchetype} | ${res.asset.coreMechanism} | ${res.asset.domainRules.join(" ")}`);
        if (vec) store.saveEmbedding(chatId, res.asset.id, embedder.modelId, vec);
      }
      return res.asset!;
    };

    console.log("\n=== 1. Seed & 4-Channel Cognitive RAG Cross-Domain Recall ===");
    const aSdk = await seedAndEmbed({
      assetType: "playbook",
      domain: "engineering_pm",
      problemArchetype: "Xử lý đối tác liên tục đổi yêu cầu làm lệch tài liệu spec",
      title: "Khung tách bạch Bug nội bộ vs Change Request theo hợp đồng",
      coreMechanism: "Đối chiếu ngược spec đã ký để phân loại: sai spec là bug nội bộ phải sửa miễn phí, ngoài spec là Change Request cần báo giá và dời deadline.",
      domainRules: [
        "Mọi yêu cầu mới không có trong spec ban đầu phải ghi thành Change Request riêng.",
        "Không cam kết sửa miễn phí trước khi chốt ảnh hưởng timeline.",
      ],
      thinkingSteps: [
        "1. Đối chiếu yêu cầu với hợp đồng & spec gốc",
        "2. Tách 2 cột Bug nội bộ vs Change Request",
        "3. Gửi báo cáo tác động tiến độ để đối tác chọn ưu tiên",
      ],
      customizableParams: [{ name: "contract_type", description: "Fixed-price hay Time & Material" }],
      failureBoundaries: ["Không áp dụng máy móc cho hợp đồng Time & Material hoặc giai đoạn thử nghiệm POC chưa đóng băng spec."],
      lifecycle: "verified",
    });

    const aMatrix = await seedAndEmbed({
      assetType: "algorithm",
      domain: "architecture",
      problemArchetype: "So sánh và chọn lựa giữa nhiều công nghệ hoặc nhà cung cấp dựa trên nhiều tiêu chí",
      title: "Thuật toán Ma trận Quyết định Đa tiêu chí (Weighted Decision Matrix)",
      coreMechanism: "Chuẩn hóa Min-Max từng tiêu chí theo hướng tối đa/tối thiểu, nhân trọng số và kiểm tra biên độ nhạy giữa #1 và #2.",
      domainRules: ["Luôn kiểm tra sensitivity margin < 5 điểm trước khi chốt."],
      thinkingSteps: ["1. Chốt danh sách tiêu chí & trọng số", "2. Chạy tính toán CPU tất định", "3. Kiểm tra độ nhạy"],
      failureBoundaries: ["Không dùng khi các tiêu chí có ràng buộc loại trừ cứng (hard veto) chưa lọc trước."],
      executableDsl: {
        mode: "weighted_decision_matrix",
        criteria: [
          { key: "cost", label: "Chi phí", weight: 4, direction: "minimize" },
          { key: "latency", label: "Độ trễ", weight: 6, direction: "minimize" },
        ],
      },
      lifecycle: "verified",
    });

    const aWisdom = await seedAndEmbed({
      assetType: "wisdom",
      domain: "performance",
      problemArchetype: "Đánh giá độ trễ và hiệu năng hệ thống API production",
      title: "Nguyên tắc đo p95/p99 thay vì trung bình khi tối ưu hiệu năng API",
      coreMechanism: "Giá trị trung bình che giấu tail latency; luôn đo p95/p99 và tách biệt độ trễ DB với độ trễ mạng ngoài.",
      domainRules: ["Mọi báo cáo hiệu năng API phải có p50, p95 và p99."],
      failureBoundaries: ["Mẫu dưới 100 request khiến p99 dao động mạnh không tin cậy."],
      lifecycle: "verified",
    });

    const q1 = await rag.assembleCognitiveProgram(chatId, "Khách hàng cứ đòi thêm tính năng báo cáo ngoài thỏa thuận ban đầu thì xử lý sao em?");
    check("Paraphrase transfer recall -> SDK Change Request Playbook", q1.appliedAssetIds.includes(aSdk.id), `matched=${q1.appliedAssetIds.join(",")}`);

    const q2 = await rag.assembleCognitiveProgram(chatId, "So sánh chọn giữa PostgreSQL và MongoDB theo chi phí và tốc độ");
    check("Algorithm channel recall -> Weighted Decision Matrix", q2.appliedAssetIds.includes(aMatrix.id), `matched=${q2.appliedAssetIds.join(",")}`);

    const q3 = await rag.assembleCognitiveProgram(chatId, "API backend dạo này thỉnh thoảng chậm đột ngột dù trung bình vẫn nhanh");
    check("Wisdom channel recall -> p95/p99 tail latency", q3.appliedAssetIds.includes(aWisdom.id), `matched=${q3.appliedAssetIds.join(",")}`);

    console.log("\n=== 2. Universal Zero-Eval CPU Compute Verification ===");
    const matrixRes = runWeightedDecisionMatrix(
      {
        mode: "weighted_decision_matrix",
        criteria: [
          { key: "cost", weight: 4, direction: "minimize" },
          { key: "speed", weight: 6, direction: "maximize" },
        ],
      },
      [
        { name: "OptionA", scores: { cost: 100, speed: 95 } },
        { name: "OptionB", scores: { cost: 50, speed: 70 } },
      ],
    );
    check("Weighted Decision Matrix CPU winner & margin", matrixRes.winner?.name === "OptionA" && matrixRes.sensitivityMargin === 20, `winner=${matrixRes.winner?.name} margin=${matrixRes.sensitivityMargin}`);

    const treeRes = runRuleDecisionTree(
      {
        mode: "rule_decision_tree",
        branches: [
          {
            name: "P0_Outage",
            logic: "all",
            conditions: [
              { field: "errorRatePct", op: ">=", value: 5 },
              { field: "p99Ms", op: ">", value: 2000 },
            ],
            decision: "Kích hoạt Rollback khẩn cấp",
            severity: "critical",
            actions: ["Rollback deployment", "Báo On-call"],
          },
        ],
        defaultDecision: "Theo dõi bình thường",
      },
      { errorRatePct: 8.2, p99Ms: 3100 },
    );
    check("Rule Decision Tree AST exact branch match", !treeRes.usedDefault && treeRes.matchedBranches[0]?.name === "P0_Outage", treeRes.primaryDecision);

    console.log("\n=== 3. Failure Boundary Inversion Check & Darwinian Lifecycle ===");
    const bWarnings = checkFailureBoundaryWarnings(aSdk, "Dự án này đang chạy giai đoạn thử nghiệm POC chưa đóng băng spec");
    check("Failure Boundary Gate triggers on POC out-of-bounds context", bWarnings.length > 0, `warnings=${bWarnings.length}`);

    const cand = store.upsertAsset(chatId, {
      assetType: "idea",
      domain: "general",
      problemArchetype: "Ý tưởng tối ưu luồng onboard",
      title: "Checklist onboard tự động cho thành viên mới",
      coreMechanism: "Gửi gói tài liệu tóm tắt 3 bước kèm người hướng dẫn ngay khi vào nhóm.",
      failureBoundaries: ["Không dùng cho nhóm tạm thời dưới 3 ngày."],
    }).asset!;
    store.recordOutcome(chatId, [cand.id], "applied");
    store.recordOutcome(chatId, [cand.id], "helped");
    store.recordOutcome(chatId, [cand.id], "helped");
    check("Usefulness is not transfer validation", store.getAssetById(chatId, cand.id)?.lifecycle === "active");

    const bad = store.upsertAsset(chatId, {
      assetType: "idea",
      domain: "general",
      problemArchetype: "Gợi ý sai lệch",
      title: "Quy tắc tự động xóa log ngay sau 1 phút",
      coreMechanism: "Xóa toàn bộ log hệ thống mỗi phút để tiết kiệm ổ cứng.",
    }).asset!;
    store.recordOutcome(chatId, [bad.id], "regressed");
    const rExt = store.recordOutcome(chatId, [bad.id], "regressed");
    check("Darwinian Auto-Extinction on repeated regressions", rExt.extinctIds.includes(bad.id) && store.getAssetById(chatId, bad.id)?.lifecycle === "extinct");

    console.log("\n=== 4. Privacy De-Identification Global Vault & Auto-Compiler Gate ===");
    const piiAsset = store.upsertAsset(chatId, {
      assetType: "playbook",
      domain: "ops",
      problemArchetype: "Quy trình trực sự cố cuối tuần cho @huynhnv135",
      title: "Lịch trực của @vuta19 và @huynhnv135",
      coreMechanism: "Liên hệ 0912345678 hoặc admin@company.vn khi dịch vụ sập.",
    }).asset!;
    const vaulted = store.promoteToGlobalVault(chatId, piiAsset.id, "Owner");
    const vaultClean = Boolean(
      vaulted &&
        !vaulted.title.includes("@vuta19") &&
        !vaulted.coreMechanism.includes("0912345678") &&
        !vaulted.coreMechanism.includes("admin@company.vn"),
    );
    check("Global Vault strips @usernames, phone, and email", vaultClean, vaulted?.coreMechanism);

    const trivialGate = compiler.shouldCompileTurn({
      chatId,
      question: "trưa nay ăn gì em?",
      answer: "Ăn cơm tấm đi anh!",
    });
    const deepGate = compiler.shouldCompileTurn({
      chatId,
      question: "Hãy phân tích kiến trúc tách service và quy trình xử lý lỗi thanh toán",
      outcome: { generation: "completed", delivery: "delivered", validation: "passed" },
      sources: [{ chatId, kind: "document", sourceRef: "doc_chunk:payment_fixture", status: "success",
        content: "Để thiết kế hệ thống thanh toán chịu lỗi cao, cần áp dụng Idempotency Key ở mọi endpoint, Outbox Pattern để đảm bảo ghi DB và bắn sự kiện nguyên tử, kèm Circuit Breaker và đối soát cuối ngày." }],
      answer: "Để thiết kế hệ thống thanh toán chịu lỗi cao, cần áp dụng Idempotency Key ở mọi endpoint, Outbox Pattern để đảm bảo ghi DB và bắn sự kiện nguyên tử, kèm Circuit Breaker và đối soát cuối ngày.",
    });
    check("Auto-Compiler Novelty Gate blocks trivial banter & allows substantive problems", !trivialGate.eligible && deepGate.eligible);

    console.log("\n================ COGNITIVE OS v13 SCORECARD ================");
    console.log(`• Score : ${passed}/${total} (${((passed / total) * 100).toFixed(1)}%)`);
    console.log("============================================================\n");

    store.closeVault();
    memoryDb.closeAll();
    if (passed < total) {
      process.exitCode = 1;
    }
  } finally {
    await embedder.dispose();
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

void main();
