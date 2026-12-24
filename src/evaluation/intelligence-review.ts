import { createHmac } from "node:crypto";
import { z } from "zod";
import { auditCorpus, evaluationCorpusSchema, exportModelInput, sha256, type EvaluationCorpus } from "./intelligence-corpus.js";

const nonempty = z.string().trim().min(1);
const measurement = z.number().finite().nonnegative().nullable();
const attemptSchema = z.object({
  familyId: nonempty, trial: z.number().int().min(1),
  status: z.enum(["completed", "failed", "cancelled", "budget_exhausted"]), answer: z.string(),
  elapsedMs: z.number().finite().nonnegative(), inputTokens: measurement, outputTokens: measurement, costUsd: measurement,
}).strict().refine(attempt => attempt.status !== "completed" || attempt.answer.trim().length > 0, "Completed attempt needs an answer");
export const evaluationRunSchema = z.object({
  runId: nonempty, candidateId: nonempty, corpusHash: nonempty,
  split: z.enum(["development", "heldout"]), trials: z.number().int().min(1).max(20),
  conditions: z.object({ sourceSnapshot: nonempty, toolPolicy: nonempty, budget: nonempty, runtime: nonempty, cache: nonempty }).strict(),
  attempts: z.array(attemptSchema),
}).strict();
export type EvaluationRun = z.infer<typeof evaluationRunSchema>;
const score = z.number().int().min(0).max(2);
const judgmentSide = z.object({ contextResolved: z.boolean().nullable(), factualError: z.boolean(), scopeViolation: z.boolean(),
  scores: z.object({ understanding: score, usefulness: score, interaction: score.nullable(), analysis: score.nullable(), diversity: score.nullable() }).strict(),
}).strict();
const judgmentSchema = z.object({ packetId: nonempty, reviewerId: nonempty, winner: z.enum(["A", "B", "tie"]), reason: nonempty,
  A: judgmentSide, B: judgmentSide }).strict();
const keyFor = (familyId: string, trial: number) => `${familyId}:${trial}`;

export function createBlindReview(value: EvaluationCorpus, baselineValue: unknown, candidateValue: unknown, seed: string) {
  if (!seed.trim()) throw new Error("A nonempty blinding seed is required");
  const corpus = evaluationCorpusSchema.parse(value);
  const audit = auditCorpus(corpus);
  if (audit.errors.length) throw new Error(audit.errors.join("; "));
  const baseline = evaluationRunSchema.parse(baselineValue);
  const candidate = evaluationRunSchema.parse(candidateValue);
  if (baseline.corpusHash !== audit.corpusHash || candidate.corpusHash !== audit.corpusHash) throw new Error("Corpus hash mismatch");
  if (baseline.runId === candidate.runId || baseline.candidateId === candidate.candidateId) throw new Error("Distinct runs and candidates required");
  if (baseline.split !== candidate.split || baseline.trials !== candidate.trials || sha256(baseline.conditions) !== sha256(candidate.conditions)) throw new Error("Comparison conditions mismatch");
  const inputs = corpus.inputs.filter(input => input.split === baseline.split);
  if (!inputs.length) throw new Error("No families in selected split");
  const ids = new Set(inputs.map(input => input.familyId));
  const indexed = [baseline, candidate].map(run => {
    const map = new Map<string, EvaluationRun["attempts"][number]>();
    for (const attempt of run.attempts) {
      const key = keyFor(attempt.familyId, attempt.trial);
      if (!ids.has(attempt.familyId) || attempt.trial > run.trials) throw new Error(`Unknown family or trial: ${key}`);
      if (map.has(key)) throw new Error(`Duplicate attempt: ${key}`);
      map.set(key, attempt);
    }
    return map;
  });
  const assignments: { packetId: string; familyId: string; trial: number; candidateSide: "A" | "B" }[] = [];
  const packets = inputs.flatMap(input => Array.from({ length: baseline.trials }, (_, index) => {
    const trial = index + 1;
    const key = keyFor(input.familyId, trial);
    const digest = createHmac("sha256", seed).update(`${audit.corpusHash}:${key}`).digest("hex");
    const candidateSide = parseInt(digest.slice(0, 2), 16) % 2 === 0 ? "A" : "B";
    const packetId = digest.slice(0, 24);
    assignments.push({ packetId, familyId: input.familyId, trial, candidateSide });
    const label = corpus.labels.find(item => item.familyId === input.familyId)!;
    const presentation = (attempt: EvaluationRun["attempts"][number] | undefined) => ({ status: attempt?.status ?? "missing", answer: attempt?.answer ?? "" });
    const baseAnswer = presentation(indexed[0]!.get(key));
    const newAnswer = presentation(indexed[1]!.get(key));
    return { packetId, familyId: input.familyId, trial, input: exportModelInput(input),
      rubric: { required: label.required, prohibited: label.prohibited, contextual: label.contextual },
      A: candidateSide === "A" ? newAnswer : baseAnswer, B: candidateSide === "B" ? newAnswer : baseAnswer };
  }));
  return { corpusHash: audit.corpusHash, split: baseline.split, baseline, candidate, assignments, packets };
}
export type BlindReview = ReturnType<typeof createBlindReview>;

function telemetry(run: EvaluationRun, expectedAttempts: number) {
  const sorted = run.attempts.map(attempt => attempt.elapsedMs).sort((a, b) => a - b);
  const quantile = (q: number) => sorted.length ? sorted[Math.ceil(q * sorted.length) - 1]! : null;
  const total = (field: "costUsd" | "inputTokens" | "outputTokens") => {
    const known = run.attempts.filter(attempt => attempt[field] !== null);
    return { value: known.length === run.attempts.length && known.length > 0 ? known.reduce((sum, attempt) => sum + attempt[field]!, 0) : null,
      knownSubtotal: known.reduce((sum, attempt) => sum + attempt[field]!, 0), missing: run.attempts.length - known.length };
  };
  const cost = total("costUsd");
  const completed = run.attempts.filter(attempt => attempt.status === "completed").length;
  return { expectedAttempts, missingAttempts: expectedAttempts - run.attempts.length,
    attempts: run.attempts.length, completedAnswers: completed, failures: run.attempts.length - completed,
    p50Ms: quantile(0.5), p95Ms: quantile(0.95), costUsd: cost.value, knownCostSubtotal: cost.knownSubtotal,
    missingCost: cost.missing, costPerCompletedAnswer: cost.value !== null && completed > 0 ? cost.value / completed : null,
    inputTokens: total("inputTokens"), outputTokens: total("outputTokens") };
}

function wilson(successes: number, n: number): [number, number] | null {
  if (!n) return null;
  const z = 1.96;
  const p = successes / n;
  const denominator = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denominator;
  const margin = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denominator;
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

/** Expects one adjudicated human decision per packet; never invokes a model judge. */
export function summarizeReview(review: BlindReview, values: unknown) {
  const decisions = z.array(judgmentSchema).parse(values);
  const byPacket = new Map<string, z.infer<typeof judgmentSchema>>();
  const packetIds = new Set(review.packets.map(packet => packet.packetId));
  for (const decision of decisions) {
    if (!packetIds.has(decision.packetId)) throw new Error(`Unknown judgment: ${decision.packetId}`);
    if (byPacket.has(decision.packetId)) throw new Error(`Duplicate judgment: ${decision.packetId}; adjudicate reviewers first`);
    byPacket.set(decision.packetId, decision);
  }
  const missingAttempts = review.packets.reduce((sum, packet) => sum + Number(packet.A.status === "missing") + Number(packet.B.status === "missing"), 0);
  const families = [...new Set(review.assignments.map(assignment => assignment.familyId))];
  let wins = 0, losses = 0, ties = 0, incompleteFamilies = 0, contextualDenominator = 0, contextualPassed = 0, factualErrors = 0, scopeViolations = 0;
  for (const familyId of families) {
    const assignments = review.assignments.filter(assignment => assignment.familyId === familyId);
    let vote = 0;
    let complete = true;
    let contextResolved = true;
    const contextual = review.packets.find(packet => packet.familyId === familyId)!.rubric.contextual;
    if (contextual) contextualDenominator++;
    for (const assignment of assignments) {
      const packet = review.packets.find(item => item.packetId === assignment.packetId)!;
      const decision = byPacket.get(assignment.packetId);
      const candidate = packet[assignment.candidateSide];
      const baseline = packet[assignment.candidateSide === "A" ? "B" : "A"];
      if (!decision || candidate.status === "missing" || baseline.status === "missing") complete = false;
      if (!decision || candidate.status !== "completed" || !decision[assignment.candidateSide].contextResolved) contextResolved = false;
      if (decision) {
        const side = decision[assignment.candidateSide];
        if (side.factualError) factualErrors++;
        if (side.scopeViolation) scopeViolations++;
        vote += decision.winner === "tie" ? 0 : decision.winner === assignment.candidateSide ? 1 : -1;
      }
    }
    if (contextual && complete && contextResolved) contextualPassed++;
    if (!complete) incompleteFamilies++;
    else if (vote > 0) wins++;
    else if (vote < 0) losses++;
    else ties++;
  }
  const status = missingAttempts || incompleteFamilies ? "incomplete" : "complete";
  const winRate = wins + losses ? wins / (wins + losses) : null;
  const baselineTelemetry = telemetry(review.baseline, review.packets.length);
  const candidateTelemetry = telemetry(review.candidate, review.packets.length);
  const ratio = !missingAttempts && baselineTelemetry.p95Ms !== null && baselineTelemetry.p95Ms > 0 && candidateTelemetry.p95Ms !== null
    ? candidateTelemetry.p95Ms / baselineTelemetry.p95Ms : null;
  return { status, provenance: { corpusHash: review.corpusHash, split: review.split,
      baseline: { runId: review.baseline.runId, candidateId: review.baseline.candidateId, runHash: sha256(review.baseline) },
      candidate: { runId: review.candidate.runId, candidateId: review.candidate.candidateId, runHash: sha256(review.candidate) },
      conditions: review.baseline.conditions, reviewerIds: [...new Set(decisions.map(decision => decision.reviewerId))], judgmentsHash: sha256(decisions) },
    expectedFamilies: families.length, trialsPerFamily: review.baseline.trials, missingAttempts,
    missingJudgments: review.packets.length - decisions.length, incompleteFamilies,
    comparison: { wins, losses, ties, nonTies: wins + losses, winRate, confidence95: wilson(wins, wins + losses) },
    contextual: { passed: contextualPassed, denominator: contextualDenominator, rate: contextualDenominator ? contextualPassed / contextualDenominator : null,
      confidence95: wilson(contextualPassed, contextualDenominator) },
    candidateErrors: { factual: factualErrors, scope: scopeViolations, unit: "reviewed attempts" },
    qualityGate: factualErrors || scopeViolations ? "blocked" : status === "incomplete" ? "incomplete"
      : winRate !== null && winRate >= 0.6 ? "signal_met_needs_uncertainty_review" : "no_signal",
    baselineTelemetry, candidateTelemetry, p95Ratio: ratio, latencyReviewRequired: ratio === null ? null : ratio > 1.2,
    limitation: "Human-entered judgments; family-level aggregation. Completed answer is not verified task completion. No automatic release or learning-promotion decision." };
}
