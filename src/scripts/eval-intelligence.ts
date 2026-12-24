import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { exportModelInput } from "../evaluation/intelligence-corpus.js";
import { loadFrozenCorpus } from "../evaluation/intelligence-dataset.js";
import { createBlindReview, evaluationRunSchema, summarizeReview } from "../evaluation/intelligence-review.js";

const json = async (file: string) => JSON.parse(await fs.readFile(file, "utf8")) as unknown;
const write = async (file: string, value: unknown) => fs.writeFile(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const usage = "Usage: eval-intelligence audit CORPUS | export CORPUS development|heldout OUT | pair CORPUS BASELINE CANDIDATE NEW_DIR | summarize CORPUS PRIVATE_MAPPING JUDGMENTS OUT";

async function main(): Promise<void> {
  const [command, directory, ...args] = process.argv.slice(2);
  const arity: Record<string, number> = { audit: 0, export: 2, pair: 3, summarize: 3 };
  if (!command || !directory || arity[command] !== args.length) throw new Error(usage);
  const { corpus, audit, manifest } = await loadFrozenCorpus(directory);
  if (command === "audit") {
    console.log(JSON.stringify({ ...audit, heldoutStatus: manifest.heldoutStatus, limitations: manifest.limitations }, null, 2));
    if (audit.nearDuplicates.length) process.exitCode = 1;
  } else if (command === "export") {
    const split = z.enum(["development", "heldout"]).parse(args[0]);
    await write(args[1]!, { version: corpus.version, corpusHash: audit.corpusHash, split,
      inputs: corpus.inputs.filter(input => input.split === split).map(exportModelInput) });
    console.log(`Exported ${split} inputs; no labels or future sources. No model called.`);
  } else if (command === "pair") {
    const baseline = evaluationRunSchema.parse(await json(args[0]!));
    const candidate = evaluationRunSchema.parse(await json(args[1]!));
    const seed = randomBytes(32).toString("hex");
    const review = createBlindReview(corpus, baseline, candidate, seed);
    const output = args[2]!;
    await fs.mkdir(output); // A new directory prevents accidental replacement of reviews.
    await write(path.join(output, "private-mapping.json"), { seed, baseline, candidate });
    await write(path.join(output, "review-packets.json"), review.packets);
    await write(path.join(output, "evaluation-event.json"), { event: "outputs_imported_for_human_review", at: new Date().toISOString(),
      corpusHash: review.corpusHash, split: review.split, baselineRunId: baseline.runId, candidateRunId: candidate.runId,
      heldoutWasImported: review.split === "heldout", note: "If these results inform tuning, the reserved split is consumed; use a new independent holdout." });
    await write(path.join(output, "judgments-template.json"), review.packets.map(packet => ({ packetId: packet.packetId,
      reviewerId: null, winner: null, reason: null,
      A: { contextResolved: null, factualError: null, scopeViolation: null, scores: { understanding: null, usefulness: null, interaction: null, analysis: null, diversity: null } },
      B: { contextResolved: null, factualError: null, scopeViolation: null, scores: { understanding: null, usefulness: null, interaction: null, analysis: null, diversity: null } } })));
    console.log(`Prepared ${review.packets.length} blind packets. Keep private-mapping.json away from reviewers.`);
  } else if (command === "summarize") {
    const mapping = z.object({ seed: z.string().min(1), baseline: evaluationRunSchema, candidate: evaluationRunSchema }).strict().parse(await json(args[0]!));
    const review = createBlindReview(corpus, mapping.baseline, mapping.candidate, mapping.seed);
    const summary = summarizeReview(review, await json(args[1]!));
    await write(args[2]!, summary);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.status !== "complete") process.exitCode = 2;
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
