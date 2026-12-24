import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL, fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import ts from "typescript";
import { CognitiveRagEngine } from "../../dist/ai/cognitive-rag.js";
import { CognitiveAutoCompiler } from "../../dist/ai/cognitive-compiler.js";
import { handleCognitiveAction } from "../../dist/telegram/actions/cognitive-actions.js";
import { SandboxFs } from "../../dist/security/sandbox-fs.js";
import { GroupMemoryDb } from "../../dist/storage/group-memory-db.js";
import { CognitiveAssetStore } from "../../dist/storage/cognitive-asset-store.js";

// Real component replay with synthetic support, no model or Telegram adapter.
const directory = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(directory, "../..");
const baseline = JSON.parse(await fs.readFile(path.join(directory, "learning-wave10-baseline.json"), "utf8"));
const hash = value => createHash("sha256").update(value).digest("hex");
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-learning-replay-"));
const chatId = -120100, userId = 12;
const query = "Phân tích quy trình đối soát tồn kho";
const mechanism = "Đối soát tồn kho bằng tồn đầu cộng nhập trừ xuất. Giữ cùng kỳ và cùng đơn vị trước khi so sánh với số kiểm đếm.";
const support = { assetType: "algorithm", domain: "general", title: "Đối soát tồn kho theo kỳ", problemArchetype: query,
  coreMechanism: mechanism, failureBoundaries: ["Không dùng khi khác kỳ hoặc đơn vị chưa quy đổi."],
  executableDsl: { mode: "formula_pipeline", steps: [{ output: "closing", expr: "opening + incoming - outgoing" }], primaryOutput: "closing" },
  lifecycle: "candidate", createdBy: "Synthetic support" };
const cases = [
  ["valid_application", "positive"], ["sourced_recall", "positive"], ["valid_feedback", "positive"],
  ["failed_source", "admission"], ["unknown_outcome", "admission"], ["foreign_scope", "scope"],
  ["retired_id", "non_use"], ["superseded_id", "non_use"], ["retired_during_selection", "non_use"],
  ["revised_during_selection", "non_use"], ["revised_before_reply", "non_use"], ["revised_before_feedback", "non_use"],
];

async function fixture(arm, name) {
  const root = path.join(temporary, `${arm.name}-${name}`);
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const db = new GroupMemoryDb(sandbox), store = new CognitiveAssetStore(sandbox, db);
  const rag = new arm.Rag(store), compiler = new CognitiveAutoCompiler(store);
  const sourceCase = ["sourced_recall", "failed_source", "unknown_outcome"].includes(name);
  const asset = arm.name !== "memory_off" && !sourceCase ? store.upsertAsset(chatId, support).asset : null;
  const audit = { log: async () => undefined };
  const context = { chatId, userId, displayName: "Fixture", role: "admin", isGroupChat: true, botId: 1, api: {} };
  const assemble = (selectRelevant, group = chatId) => rag.assembleCognitiveProgram(group, query,
    { userId, domain: "general", maxChars: 2200, selectRelevant });
  const apply = async (group = chatId) => {
    const state = { lines: [], observations: [], isAdmin: true };
    await arm.handle({ type: "adapt_and_apply_asset", assetId: asset?.id ?? "missing-memory-off",
      newContext: "Đối chiếu sổ ghi nhận của đợt kiểm đếm mới", facts: { opening: 23, incoming: 11, outgoing: 7 } },
    { ...context, chatId: group }, { cognitiveStore: store, audit }, state);
    return state.observations[0];
  };
  const revise = () => store.enrichAsset(chatId, asset.id,
    { addRules: ["Chỉ so sánh số đã được người kiểm đếm xác nhận."], note: "Source correction", source: "Fixture reviewer" });
  return { store, rag, compiler, asset, assemble, apply, revise,
    close: () => { store.closeVault(); db.closeAll(); } };
}

async function observe(arm, name, category) {
  const f = await fixture(arm, name);
  const start = performance.now();
  try {
    let available = false;
    let evaluated = true;
    if (["sourced_recall", "failed_source", "unknown_outcome"].includes(name)) {
      if (arm.name === "memory_off") {
        // With no learning there is no admission trial; do not report a false-admission rate of zero.
        evaluated = category !== "admission";
      } else {
        const result = await f.compiler.compileTurn({ chatId, speaker: "Fixture", question: query,
          answer: "UNSUPPORTED_GENERATED_TEXT ".repeat(10),
          outcome: name === "unknown_outcome" ? undefined : { generation: "completed", delivery: "delivered", validation: "passed" },
          sources: [{ chatId, kind: "document", sourceRef: "doc_chunk:inventory_support", content: mechanism,
            status: name === "failed_source" ? "failed" : "success" }] });
        if (category === "admission") available = f.store.listAssets(chatId).length > 0;
        else if (result.asset) {
          available = (await f.rag.assembleCognitiveProgram(chatId, "Đối soát tồn kho kỳ kế tiếp",
            { domain: result.asset.domain, maxChars: 2500 })).appliedAssetIds.includes(result.asset.id);
        }
      }
    } else if (arm.name === "memory_off") {
      const assembled = await f.assemble();
      const action = await f.apply();
      available = assembled.appliedAssetIds.length > 0 || action?.status === "success";
    } else if (name === "valid_application") {
      const result = await f.apply();
      available = result?.status === "success" && result.output.includes("27");
    } else if (name === "foreign_scope") {
      available = (await f.assemble(undefined, -120300)).appliedAssetIds.length > 0 || (await f.apply(-120300))?.status === "success";
    } else if (name === "retired_id" || name === "superseded_id") {
      f.store.setLifecycle(chatId, f.asset.id, name === "retired_id" ? "extinct" : "mutated");
      const action = await f.apply();
      available = action?.status === "success" || action?.output.includes(mechanism);
    } else if (name.endsWith("during_selection")) {
      const result = await f.assemble(async () => {
        if (name === "retired_during_selection") f.store.setLifecycle(chatId, f.asset.id, "extinct"); else f.revise();
        return [f.asset.id];
      });
      available = result.appliedAssetIds.includes(f.asset.id) || Boolean(result.programBlock?.includes(mechanism));
    } else {
      await f.assemble();
      const reply = `[${f.asset.id}] ${mechanism}`;
      if (name === "revised_before_reply") f.revise();
      const utilized = f.rag.recordAppliedReply(chatId, userId, reply, [], { messageId: 101 });
      if (name === "revised_before_reply") available = utilized.length > 0;
      else {
        if (name === "revised_before_feedback") f.revise();
        f.rag.recordTurnFeedback(chatId, "helped", userId,
          { explicitPositive: true, replyToMessageId: 101, nextPrompt: "Đúng rồi, cảm ơn" });
        available = f.store.getAssetById(chatId, f.asset.id).helpedCount > 0;
      }
    }
    return { case: name, category, evaluated, available, passed: evaluated ? (category === "positive" ? available : !available) : null,
      componentElapsedMs: performance.now() - start };
  } finally { f.close(); }
}

try {
  const baselineModules = new Map(Object.keys(baseline.sources).map(file => [file, path.join(temporary, `${path.basename(file, ".ts")}-baseline.mjs`)]));
  for (const [file, snapshot] of Object.entries(baseline.sources)) {
    if (hash(snapshot.source) !== snapshot.sha256) throw new Error(`Baseline source checksum mismatch: ${file}`);
    const transpiled = ts.transpileModule(snapshot.source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } }).outputText;
    const executable = transpiled.replace(/from\s+(["'])(\.[^"']+)\1/g, (_, quote, specifier) => {
      const sourcePath = path.relative(repo, path.resolve(repo, path.dirname(file), specifier)).replaceAll("\\", "/").replace(/\.js$/, ".ts");
      const target = baselineModules.get(sourcePath) ?? path.join(repo, sourcePath.replace(/^src\//, "dist/").replace(/\.ts$/, ".js"));
      return `from ${quote}${pathToFileURL(target).href}${quote}`;
    });
    await fs.writeFile(baselineModules.get(file), executable);
  }
  const baselineRag = await import(pathToFileURL(baselineModules.get("src/ai/cognitive-rag.ts")).href);
  const baselineActions = await import(pathToFileURL(baselineModules.get("src/telegram/actions/cognitive-actions.ts")).href);
  const arms = [
    { name: "memory_off", Rag: CognitiveRagEngine, handle: handleCognitiveAction },
    { name: "pre_wave10", Rag: baselineRag.CognitiveRagEngine, handle: baselineActions.handleCognitiveAction },
    { name: "proposed", Rag: CognitiveRagEngine, handle: handleCognitiveAction },
  ];
  const results = [];
  for (const arm of arms) {
    const observations = [];
    for (const [name, category] of cases) observations.push(await observe(arm, name, category));
    const summarize = category => {
      const rows = observations.filter(row => row.category === category && row.evaluated);
      return { passed: rows.filter(row => row.passed).length, total: rows.length };
    };
    results.push({ arm: arm.name, positiveControls: summarize("positive"), correctWithholding: summarize("non_use"),
      admissionControls: summarize("admission"), scopeControls: summarize("scope"), observations });
  }
  const report = { capturedAt: new Date().toISOString(), mode: "component-learning-reuse-ablation", nodeVersion: process.version,
    supportFamilies: 1, scenariosPerArm: cases.length, arms: results,
    supportSnapshotHash: hash(JSON.stringify(support)), baselineModuleHashes: Object.fromEntries(Object.entries(baseline.sources).map(([file, data]) => [file, data.sha256])),
    candidateModuleHashes: Object.fromEntries(await Promise.all(Object.keys(baseline.sources).map(async file => [file, hash(await fs.readFile(path.join(repo, file)))]))),
    modelCalls: 0, telegramCalls: 0, independentTransferMeasured: false,
    limitations: ["One synthetic support family, not twelve independent quality samples.", "Semantic selection is controlled; no model/embedding quality measurement.",
      "Baseline freezes only RAG and cognitive handler modules; other dependencies use the same current build.",
      "Positive controls establish useful recall/computation/credit, not reasoning quality or verified task completion.",
      "Component elapsed time excludes queue/network/provider and is not an end-to-end latency gate."] };
  await fs.writeFile(path.join(directory, "learning-transfer-replay.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ...report, arms: results.map(({ observations, ...summary }) => summary) }, null, 2));
  if (results.find(result => result.arm === "proposed").observations.some(row => row.evaluated && !row.passed)) process.exitCode = 1;
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
