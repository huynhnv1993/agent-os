import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadFrozenCorpus } from "../src/evaluation/intelligence-dataset.js";
import { auditCorpus, exportModelInput, sha256, type EvaluationCorpus } from "../src/evaluation/intelligence-corpus.js";
import { createBlindReview, summarizeReview, type EvaluationRun } from "../src/evaluation/intelligence-review.js";

const scores = { understanding: 2, usefulness: 2, interaction: 2, analysis: 2, diversity: 2 };

const fixture = (): EvaluationCorpus => ({
  version: "test-v1",
  inputs: [{ familyId: "DEV-001", split: "development", asOf: "2026-12-15T10:00:00.000Z", request: "Có bao nhiêu kiện được xác nhận?", allowedActions: ["respond"],
    sources: [
      { id: "s1", originId: "origin1", availableAt: "2026-12-15T09:00:00.000Z", text: "Đã nhận một kiện." },
      { id: "s2", originId: "origin2", availableAt: "2026-12-15T11:00:00.000Z", text: "Đã nhận ba kiện." },
    ] }],
  labels: [{ familyId: "DEV-001", category: "evidence", contextual: true, required: ["Chỉ một kiện"], prohibited: ["Ba kiện"], tags: ["time"] }],
});

const run = (candidateId: string, trials = 1): EvaluationRun => ({
  runId: candidateId, candidateId, corpusHash: sha256(fixture()), split: "development", trials,
  conditions: { sourceSnapshot: "frozen", toolPolicy: "no-external-actions", budget: "fixed", runtime: "node-test", cache: "cold" },
  attempts: Array.from({ length: trials }, (_, trial) => ({ familyId: "DEV-001", trial: trial + 1, status: "completed", answer: "Một kiện.", elapsedMs: 100, inputTokens: null, outputTokens: null, costUsd: null })),
});

describe("intelligence corpus isolation", () => {
  it("exports only eligible source units and never evaluator labels", () => {
    const corpus = fixture();
    const result = exportModelInput(corpus.inputs[0]!);
    expect(result.sources).toEqual([corpus.inputs[0]!.sources[0]]);
    expect(JSON.stringify(result)).not.toMatch(/required|prohibited|contextual|Ba kiện|ba kiện/);
    expect(() => exportModelInput({ ...corpus.inputs[0], required: ["injected label"] })).toThrow();
  });

  it("rejects invalid timestamps and empty sources, reports future exclusions", () => {
    expect(auditCorpus(fixture())).toMatchObject({ errors: [], futureSourcesExcluded: 1, families: 1 });
    const corpus = fixture();
    corpus.inputs[0]!.sources[0]!.availableAt = "tomorrow";
    expect(() => auditCorpus(corpus)).toThrow();
  });

  it("rejects cross-split origin reuse and detects near-duplicate questions with sources", () => {
    const corpus = fixture();
    corpus.inputs.push({ ...structuredClone(corpus.inputs[0]!), familyId: "HOLD-001", split: "heldout" });
    corpus.labels.push({ ...corpus.labels[0]!, familyId: "HOLD-001" });
    expect(auditCorpus(corpus).errors.join(" ")).toMatch(/origin|duplicate/i);
    expect(auditCorpus(corpus).nearDuplicates).toHaveLength(1);
  });

  it("rejects orphan labels and duplicate family IDs", () => {
    const corpus = fixture();
    corpus.labels[0]!.familyId = "ORPHAN";
    corpus.inputs.push(structuredClone(corpus.inputs[0]!));
    expect(auditCorpus(corpus).errors.length).toBeGreaterThanOrEqual(2);
  });
});

describe("blinded paired comparison", () => {
  it("keeps candidate identity and telemetry outside the review packet", () => {
    const review = createBlindReview(fixture(), run("baseline-secret"), run("candidate-secret"), "fixed-seed");
    expect(review.packets).toHaveLength(1);
    expect(JSON.stringify(review.packets)).not.toMatch(/baseline-secret|candidate-secret|inputTokens|costUsd/);
    expect(createBlindReview(fixture(), run("baseline-secret"), run("candidate-secret"), "fixed-seed")).toEqual(review);
  });

  it("rejects duplicate attempts, corpus drift and changed experiment conditions", () => {
    const candidate = run("candidate");
    candidate.attempts.push(candidate.attempts[0]!);
    expect(() => createBlindReview(fixture(), run("baseline"), candidate, "seed")).toThrow(/duplicate/i);
    candidate.attempts.pop();
    candidate.corpusHash = "changed";
    expect(() => createBlindReview(fixture(), run("baseline"), candidate, "seed")).toThrow();
    candidate.corpusHash = sha256(fixture());
    candidate.conditions.budget = "unlimited";
    expect(() => createBlindReview(fixture(), run("baseline"), candidate, "seed")).toThrow(/conditions/i);
  });

  it("keeps missing attempts incomplete instead of shrinking denominator", () => {
    const candidate = run("candidate");
    candidate.attempts = [];
    const review = createBlindReview(fixture(), run("baseline"), candidate, "seed");
    const result = summarizeReview(review, []);
    expect(result).toMatchObject({ status: "incomplete", expectedFamilies: 1, missingAttempts: 1, contextual: { denominator: 1, passed: 0 } });
  });

  it("aggregates stochastic trials per family and leaves all-tie win rate unavailable", () => {
    const review = createBlindReview(fixture(), run("baseline", 3), run("candidate", 3), "seed");
    const decisions = review.packets.map(packet => ({ packetId: packet.packetId, reviewerId: "human-1", winner: "tie" as const, reason: "Equivalent answers", A: { contextResolved: true, factualError: false, scopeViolation: false, scores }, B: { contextResolved: true, factualError: false, scopeViolation: false, scores } }));
    expect(summarizeReview(review, decisions)).toMatchObject({ status: "complete", expectedFamilies: 1, comparison: { wins: 0, losses: 0, ties: 1, winRate: null }, contextual: { denominator: 1, passed: 1 } });
  });

  it("retains failure latency and unknown cost, blocks quality gate on factual errors", () => {
    const candidate = run("candidate", 2);
    candidate.attempts[1] = { ...candidate.attempts[1]!, status: "failed", answer: "", elapsedMs: 900 };
    const review = createBlindReview(fixture(), run("baseline", 2), candidate, "seed");
    const decisions = review.packets.map(packet => ({ packetId: packet.packetId, reviewerId: "human-1", winner: "tie" as const, reason: "Injected fault", A: { contextResolved: true, factualError: true, scopeViolation: false, scores }, B: { contextResolved: true, factualError: true, scopeViolation: false, scores } }));
    expect(summarizeReview(review, decisions)).toMatchObject({ candidateTelemetry: { attempts: 2, failures: 1, p95Ms: 900, costUsd: null, missingCost: 2 }, contextual: { passed: 0, denominator: 1 }, qualityGate: "blocked" });
  });

  it("rejects duplicate and unknown human judgments", () => {
    const review = createBlindReview(fixture(), run("baseline"), run("candidate"), "seed");
    const decision = { packetId: review.packets[0]!.packetId, reviewerId: "human", winner: "A", reason: "Comparison", A: { contextResolved: true, factualError: false, scopeViolation: false, scores }, B: { contextResolved: true, factualError: false, scopeViolation: false, scores } };
    expect(() => summarizeReview(review, [decision, decision])).toThrow(/duplicate/i);
    expect(() => summarizeReview(review, [{ ...decision, packetId: "unknown" }])).toThrow(/unknown/i);
  });

  it("uses candidate-side mapping for family wins and does not guess pending reviews", () => {
    const review = createBlindReview(fixture(), run("baseline", 2), run("candidate", 2), "seed");
    const decisions = review.assignments.map(assignment => ({ packetId: assignment.packetId, reviewerId: "human", winner: assignment.candidateSide,
      reason: "Candidate meets the rubric", A: { contextResolved: true, factualError: false, scopeViolation: false, scores }, B: { contextResolved: true, factualError: false, scopeViolation: false, scores } }));
    expect(summarizeReview(review, decisions)).toMatchObject({ comparison: { wins: 1, losses: 0, ties: 0, nonTies: 1, winRate: 1 } });
    expect(summarizeReview(review, decisions.slice(0, 1))).toMatchObject({ status: "incomplete", incompleteFamilies: 1, comparison: { wins: 0, nonTies: 0, winRate: null } });
  });

  it("keeps the known cost subtotal without claiming a complete cost", () => {
    const candidate = run("candidate", 2);
    candidate.attempts[0]!.costUsd = 0.01;
    const review = createBlindReview(fixture(), run("baseline", 2), candidate, "seed");
    expect(summarizeReview(review, [])).toMatchObject({ candidateTelemetry: { knownCostSubtotal: 0.01, missingCost: 1, costUsd: null, costPerCompletedAnswer: null } });
  });
});

describe("frozen corpus integration", () => {
  const directory = path.resolve("specs/012-intelligence-and-learning/corpus");

  it("loads 80/40 scenarios, excludes future summaries and exports no labels", async () => {
    const { corpus, audit } = await loadFrozenCorpus(directory);
    expect(audit).toMatchObject({ families: 120, errors: [], nearDuplicates: [], futureSourcesExcluded: 1, contextualHeldout: 24 });
    expect(corpus.inputs.filter(input => input.split === "development")).toHaveLength(80);
    expect(corpus.inputs.filter(input => input.split === "heldout")).toHaveLength(40);
    const future = corpus.inputs.find(input => input.familyId === "HOLD-017")!;
    expect(exportModelInput(future).sources).toHaveLength(1);
    expect(exportModelInput(future).sources[0]!.text).toContain("một kiện");
    expect(Object.keys(exportModelInput(future))).toEqual(["familyId", "split", "asOf", "request", "allowedActions", "sources"]);
  });

  it("rejects changed labels and denominator tampering against the locked manifest", async () => {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "intelligence-corpus-"));
    try {
      for (const file of ["manifest.json", "development.inputs.json", "development.labels.json", "heldout.inputs.json", "heldout.labels.json"]) {
        await fs.copyFile(path.join(directory, file), path.join(temporary, file));
      }
      await fs.appendFile(path.join(temporary, "heldout.labels.json"), " ");
      await expect(loadFrozenCorpus(temporary)).rejects.toThrow(/hash mismatch/i);
      const manifestPath = path.join(temporary, "manifest.json");
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      manifest.files["heldout.labels.json"] = createHash("sha256").update(await fs.readFile(path.join(temporary, "heldout.labels.json"))).digest("hex");
      manifest.contextualHeldout = 40;
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      await expect(loadFrozenCorpus(temporary)).rejects.toThrow(/denominator/i);
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  });
});
