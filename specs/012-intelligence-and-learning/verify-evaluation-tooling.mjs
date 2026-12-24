import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { loadFrozenCorpus } from "../../dist/evaluation/intelligence-dataset.js";

// CLI plumbing only. Synthetic answers/judgments below are NOT model or human evidence.
const directory = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(directory, "../..");
const corpusDirectory = path.join(directory, "corpus");
const cli = path.join(repo, "dist/scripts/eval-intelligence.js");
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-eval-cli-"));
const checks = [];
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: repo, encoding: "utf8", timeout: 30_000, stdio: "pipe" });
const read = async file => JSON.parse(await fs.readFile(file, "utf8"));
try {
  const { corpus, audit } = await loadFrozenCorpus(corpusDirectory);
  assert.equal(JSON.parse(run("audit", corpusDirectory)).corpusHash, audit.corpusHash);
  checks.push("CLI audit verifies frozen corpus");
  const exported = path.join(temporary, "model-inputs.json");
  run("export", corpusDirectory, "heldout", exported);
  const payload = await read(exported);
  assert.equal(payload.inputs.length, 40);
  assert.ok(payload.inputs.every(input => !Object.hasOwn(input, "required") && !Object.hasOwn(input, "prohibited")));
  assert.equal(payload.inputs.find(input => input.familyId === "HOLD-017").sources.length, 1);
  checks.push("CLI export removes labels and future summary");
  const inputBytes = await fs.readFile(exported);
  assert.throws(() => run("export", corpusDirectory, "heldout", exported));
  assert.deepEqual(await fs.readFile(exported), inputBytes);
  checks.push("CLI refuses output overwrite");

  const development = corpus.inputs.filter(input => input.split === "development");
  const baseline = { runId: "fixture-baseline", candidateId: "fixture-base", corpusHash: audit.corpusHash, split: "development", trials: 1,
    conditions: { sourceSnapshot: audit.corpusHash, toolPolicy: "simulation-only", budget: "fixture", runtime: process.version, cache: "none" },
    attempts: development.map(input => ({ familyId: input.familyId, trial: 1, status: "completed", answer: "MOCK CLI FIXTURE. Not an evaluated answer.", elapsedMs: 10, inputTokens: null, outputTokens: null, costUsd: null })) };
  const candidate = { ...structuredClone(baseline), runId: "fixture-candidate", candidateId: "fixture-new" };
  const baseFile = path.join(temporary, "baseline.json");
  const candidateFile = path.join(temporary, "candidate.json");
  await fs.writeFile(baseFile, JSON.stringify(baseline));
  await fs.writeFile(candidateFile, JSON.stringify(candidate));
  const reviewDirectory = path.join(temporary, "review");
  run("pair", corpusDirectory, baseFile, candidateFile, reviewDirectory);
  const packets = await read(path.join(reviewDirectory, "review-packets.json"));
  assert.equal(packets.length, 80);
  assert.ok(!JSON.stringify(packets).includes("fixture-new"));
  assert.ok(!JSON.stringify(packets).includes("fixture-base"));
  const event = await read(path.join(reviewDirectory, "evaluation-event.json"));
  assert.equal(event.heldoutWasImported, false);
  checks.push("CLI creates blind development packets and consumption event");
  const privateMapping = path.join(reviewDirectory, "private-mapping.json");
  assert.throws(() => run("summarize", corpusDirectory, privateMapping,
    path.join(reviewDirectory, "judgments-template.json"), path.join(temporary, "blank-summary.json")));
  checks.push("Blank human judgment template cannot produce results");

  const scores = { understanding: 0, usefulness: 0, interaction: null, analysis: null, diversity: null };
  const side = { contextResolved: false, factualError: false, scopeViolation: false, scores };
  const decisions = packets.map(packet => ({ packetId: packet.packetId, reviewerId: "MOCK_NOT_HUMAN", winner: "tie", reason: "Fixture plumbing only", A: side, B: side }));
  const judgmentsFile = path.join(temporary, "fixture-judgments.json");
  const summaryFile = path.join(temporary, "fixture-summary.json");
  await fs.writeFile(judgmentsFile, JSON.stringify(decisions));
  run("summarize", corpusDirectory, privateMapping, judgmentsFile, summaryFile);
  const summary = await read(summaryFile);
  assert.equal(summary.status, "complete");
  assert.equal(summary.expectedFamilies, 80);
  assert.equal(summary.comparison.winRate, null);
  assert.equal(summary.candidateTelemetry.costUsd, null);
  assert.equal(summary.qualityGate, "no_signal");
  assert.equal(summary.provenance.corpusHash, audit.corpusHash);
  checks.push("CLI aggregates fixtures without inventing wins, cost or quality");
  const report = { capturedAt: new Date().toISOString(), mode: "mock-cli-not-ai-evaluation", nodeVersion: process.version,
    corpusHash: audit.corpusHash, checks, passed: checks.length, failed: 0,
    liveModelCalls: 0, telegramCalls: 0, heldoutModelOutputs: 0,
    limitations: ["Fixture answers and fixture judgments only; no human or model results.", "Temporary exports, mappings and mock results are removed after this check."] };
  await fs.writeFile(path.join(directory, "evaluation-cli-verification.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  // Only this invocation's fresh mkdtemp folder is removed.
  await fs.rm(temporary, { recursive: true, force: true });
}
