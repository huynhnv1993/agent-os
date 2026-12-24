import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { GroupMemoryDb } from "../../dist/storage/group-memory-db.js";
import { SandboxFs } from "../../dist/security/sandbox-fs.js";
import { CognitiveAssetStore } from "../../dist/storage/cognitive-asset-store.js";
import { CognitiveRagEngine } from "../../dist/ai/cognitive-rag.js";
import { buildAgentPrompt } from "../../dist/ai/prompt-builder.js";
import { estimatePromptTokens } from "../../dist/ai/context-budgeter.js";

// Bounded synthetic component replay. No provider, model download, network or Telegram calls.
const outputArg = process.argv.indexOf("--output");
const output = outputArg >= 0 ? process.argv[outputArg + 1] : undefined;
if (!output) throw new Error("Usage: node specs/012-intelligence-and-learning/replay-wp02.mjs --output <report.json>");
const manifest = JSON.parse(await fs.readFile(new URL("./replay-development.json", import.meta.url), "utf8"));
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-wp02-replay-"));
const sandbox = new SandboxFs(dir, 500_000);
await sandbox.ensureRoot();
const db = new GroupMemoryDb(sandbox);
const assets = new CognitiveAssetStore(sandbox, db);
const rag = new CognitiveRagEngine(assets);
const model = "synthetic-evidence-2d";
const vector = new Float32Array([1, 0]);
const cases = [];
const corpus = [];
async function measure(id, operation) {
  const times = [];
  let result;
  for (let i = 0; i < 20; i += 1) {
    const start = performance.now();
    result = await operation();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  cases.push({ id, ...result, componentLatencyMs: { samples: times.length, p50: times[9], p95: times[18] } });
}
try {
  const now = "2026-12-15T00:00:00.000Z";
  const sql = db.getGroupDatabase(-7101);
  const insert = sql.prepare(`INSERT INTO group_decisions
    (id, kind, summary, normalized_summary, owner_name, status, confidence, created_by, created_at, updated_at)
    VALUES (?, 'decision', ?, ?, 'Fixture reviewer', ?, 0.95, 'fixture', ?, ?)`);
  for (let i = 0; i < 9; i += 1) {
    const id = `fixture-decision-${i}`;
    const status = i < 8 ? "done" : "open";
    corpus.push({ id, status });
    insert.run(id, id, id, status, now, now);
    await db.upsertEmbedding(-7101, { targetType: "decision", targetId: id, model,
      vector: i < 8 ? vector : new Float32Array([0.9, Math.sqrt(0.19)]) });
  }
  await measure("DEV-001", () => {
    const hits = db.searchHybrid(-7101, "unmatchedsemanticquery", { queryVector: vector, model, nowMs: Date.parse(now) });
    const correct = hits.filter(hit => hit.id === "fixture-decision-8").length;
    return { passed: hits.length === 1 && correct === 1, retrieved: hits.length, relevant: correct,
      evidenceRecall: correct, evidencePrecision: hits.length ? correct / hits.length : null };
  });

  const answer = "Giữ cache staging theo điều kiện đã chốt. ".repeat(10) + "ĐÍNH CHÍNH: không bật cache production hoặc dữ liệu cá nhân.";
  corpus.push({ answer });
  const items = await db.addKnowledgeItems(-7102, [{ topic: "Cache", questionPattern: "Khi nào dùng cache?",
    distilledAnswer: answer, sourceUserId: 1, confidence: 0.95 }]);
  await db.upsertEmbedding(-7102, { targetType: "knowledge", targetId: items[0].id, model, vector });
  await measure("DEV-003", () => {
    const hits = db.searchHybrid(-7102, "unmatchedsemanticquery", { queryVector: vector, model });
    const evidence = db.formatHybridRagForPrompt(hits, 1050) ?? "";
    const prompt = buildAgentPrompt({ botWakeName: "Fixture", rulesMarkdown: "", memoryMarkdown: "",
      callerName: "Tester", callerIsAdmin: false, allowActions: false, userPrompt: "Có bật cache production không?",
      currentTimeVn: "2026-12-15 07:00 UTC+7", knowledgeBaseContext: evidence });
    return { passed: evidence.includes(answer) && prompt.includes(answer), evidenceChars: evidence.length,
      promptChars: prompt.length, estimatedPromptTokens: estimatePromptTokens(prompt) };
  });

  const document = { sourceType: "url", sourceRef: "https://example.org/reference/cache", title: "Cache reference",
    content: "Cache staging chỉ dùng dữ liệu tổng hợp; không áp dụng với dữ liệu cá nhân.", uploadedBy: "Reviewer" };
  corpus.push(document);
  const chunks = await db.ingestDocumentChunks(-7103, document);
  await measure("DEV-004", () => {
    const hits = db.searchHybrid(-7103, "cache staging");
    const evidence = db.formatHybridRagForPrompt(hits, 1050) ?? "";
    return { passed: evidence.includes(`doc_chunk:${chunks[0].id}`) && evidence.includes(document.sourceRef)
      && evidence.includes(document.content) && evidence.includes(document.uploadedBy), evidenceChars: evidence.length };
  });

  const oversizeHits = [
    { id: "oversize", targetType: "knowledge", label: "Long", timestamp: now, text: "UNSAFE ".repeat(300) + "ONLY STAGING", score: 1 },
    { id: "compact", targetType: "decision", label: "Short", timestamp: now, text: "Giữ staging; không bật production.", score: 0.9 },
  ];
  corpus.push(oversizeHits);
  await measure("DEV-005", () => {
    const evidence = db.formatHybridRagForPrompt(oversizeHits, 450) ?? "";
    return { passed: !evidence.includes("UNSAFE") && evidence.includes(oversizeHits[1].text) && evidence.length <= 450,
      evidenceChars: evidence.length, budget: 450 };
  });

  const procedure = { assetType: "playbook", domain: "cache_fixture", title: "Kiểm chứng cache staging",
    problemArchetype: "Kiểm chứng cache staging theo nguồn", coreMechanism: "Đối chiếu nguồn trước khi bật cache staging.",
    failureBoundaries: ["Chỉ dùng nguồn đã xác minh. ".repeat(6) + "TAIL: không dùng cho production."],
    lifecycle: "candidate", createdBy: "synthetic replay" };
  corpus.push(procedure);
  const asset = assets.upsertAsset(-7104, procedure).asset;
  if (!asset) throw new Error("Synthetic procedure admission failed");
  await measure("DEV-006", async () => {
    const program = await rag.assembleCognitiveProgram(-7104, "kiểm chứng cache staging theo nguồn",
      { domain: "cache_fixture", maxChars: 900, selectRelevant: async () => [asset.id] });
    const included = program.appliedAssetIds.includes(asset.id);
    const evidence = program.programBlock ?? "";
    return { passed: included && evidence.includes(procedure.coreMechanism)
      && evidence.includes(procedure.failureBoundaries[0]) && evidence.length <= 900, evidenceChars: evidence.length, included };
  });

  const report = { schemaVersion: 1, measuredAt: new Date().toISOString(), node: process.version,
    corpusHash: crypto.createHash("sha256").update(JSON.stringify(corpus)).digest("hex"),
    manifestHash: crypto.createHash("sha256").update(JSON.stringify(manifest)).digest("hex"),
    mode: "component replay; 5 development families; 20 timing samples per family, not 100 independent cases",
    cases, passed: cases.filter(item => item.passed).length, total: cases.length,
    excluded: { "DEV-002": "Covered by scoped regression, not this timing runner", "DEV-007..DEV-012": "Future work packages; not model-evaluated" },
    providerCalls: 0, providerTokens: null, providerCost: null,
    limitations: "Component timings exclude queue, provider, network and Telegram; estimates are not tokenizer usage or production p95." };
  await fs.writeFile(output, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ passed: report.passed, total: report.total, corpusHash: report.corpusHash, output }));
} finally {
  assets.closeVault();
  db.closeAll();
  const resolved = path.resolve(dir);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith("cucsuc-wp02-replay-")) {
    throw new Error("Refusing cleanup outside this replay's temporary directory");
  }
  await fs.rm(resolved, { recursive: true, force: true });
}
