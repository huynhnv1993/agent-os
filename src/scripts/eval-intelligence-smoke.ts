import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import dotenv from "dotenv";
import { z } from "zod";
import { OpenAiCompatibleChatProvider } from "../ai/openai-chat-provider.js";
import { evaluationInputSchema, evaluationLabelSchema, auditCorpus } from "../evaluation/intelligence-corpus.js";
import { createBlindReview, summarizeReview } from "../evaluation/intelligence-review.js";
import { runIntelligenceSmoke, SMOKE_FAMILIES } from "../evaluation/intelligence-smoke.js";

const dir = "specs/012-intelligence-and-learning";
const output = path.join(dir, "wave14-model-smoke");
// Exclusive directory prevents accidental replay of this approved paid batch.
await fs.mkdir(output);
const manifest = JSON.parse(await fs.readFile(path.join(dir, "corpus/manifest.json"), "utf8")) as { files: Record<string, string>; version: string; corpusHash: string };
async function readDevelopment(file: "development.inputs.json" | "development.labels.json") {
  const raw = await fs.readFile(path.join(dir, "corpus", file));
  if (createHash("sha256").update(raw).digest("hex") !== manifest.files[file]) throw new Error(`Hash mismatch: ${file}`);
  return JSON.parse(raw.toString("utf8")) as unknown;
}
const inputs = z.array(evaluationInputSchema).parse(await readDevelopment("development.inputs.json"));
const labels = z.array(evaluationLabelSchema).parse(await readDevelopment("development.labels.json"));
if (inputs.length !== 80 || inputs.some(i => i.split !== "development")) throw new Error("Development denominator mismatch");
const corpus = { version: `${manifest.version}/development-only-smoke-v1`, inputs, labels };
const audit = auditCorpus(corpus);
if (audit.errors.length) throw new Error("Development corpus audit failed");
const config = dotenv.parse(await fs.readFile(".env.docker"));
if (config.AI_CLI_PROVIDER !== "openai-compatible" || !config.OPENAI_API_KEY || !config.OPENAI_BASE_URL || !config.OPENAI_CHAT_MODEL) {
  throw new Error("Configured Docker API provider unavailable; no provider substitution permitted");
}
const selected = inputs.filter(input => SMOKE_FAMILIES.includes(input.familyId));
await fs.writeFile(path.join(output, "selection.json"), JSON.stringify({ originalCorpusHash: manifest.corpusHash, developmentHash: audit.corpusHash,
  families: SMOKE_FAMILIES, fullDevelopmentDenominator: 80, heldoutRead: false, inputAudit: "source-reviewed synthetic scenarios; semantic independence needs human review",
  comparison: "Minimal source-grounded baseline versus current prompt; not previous release, retrieval or transfer evaluation",
  candidatePromptHash: createHash("sha256").update(await fs.readFile("src/ai/prompt-builder.ts")).digest("hex"), selected }, null, 2));
const result = await runIntelligenceSmoke({ inputs: selected, corpusHash: audit.corpusHash, runId: "wave14", model: config.OPENAI_CHAT_MODEL,
  generate: (context, timeoutMs) => new OpenAiCompatibleChatProvider({ baseUrl: config.OPENAI_BASE_URL!, apiKey: config.OPENAI_API_KEY!,
    model: config.OPENAI_CHAT_MODEL!, timeoutMs }).generate("", context),
  checkpoint: async runs => { await fs.writeFile(path.join(output, "runs.json"), JSON.stringify(runs, null, 2)); },
});
const review = createBlindReview(corpus, result.runs[0], result.runs[1], randomBytes(32).toString("hex"));
await fs.writeFile(path.join(output, "review-key.json"), JSON.stringify(review.assignments, null, 2));
await fs.writeFile(path.join(output, "blind-packets.json"), JSON.stringify(review.packets.filter(p => SMOKE_FAMILIES.includes(p.familyId)), null, 2));
const summary = { calls: result.calls, elapsedMs: result.elapsedMs, heldoutRead: false, selectedFamilies: 12, ...summarizeReview(review, []) };
await fs.writeFile(path.join(output, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ calls: result.calls, elapsedMs: result.elapsedMs, completed: result.runs.map(run => run.attempts.filter(a => a.status === "completed").length), qualityGate: summary.qualityGate }));
