import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { auditCorpus, evaluationCorpusSchema, sha256 } from "./intelligence-corpus.js";

const datasetFiles = ["development.inputs.json", "development.labels.json", "heldout.inputs.json", "heldout.labels.json"] as const;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const manifestSchema = z.object({
  version: z.string().min(1), corpusHash: digest, createdAt: z.iso.datetime(), files: z.record(z.string(), digest),
  authoringHashes: z.record(z.string(), digest), familyCounts: z.object({ development: z.number().int().positive(), heldout: z.number().int().positive() }).strict(),
  categoryCounts: z.record(z.string(), z.record(z.string(), z.number().int().nonnegative())), contextualHeldout: z.number().int().nonnegative(),
  sourceSnapshots: z.record(z.string(), digest), heldoutStatus: z.string().min(1), timePolicy: z.string().min(1), limitations: z.array(z.string()),
}).strict();

export async function loadFrozenCorpus(directory: string) {
  const manifest = manifestSchema.parse(JSON.parse(await fs.readFile(path.join(directory, "manifest.json"), "utf8")));
  if (Object.keys(manifest.files).length !== datasetFiles.length || datasetFiles.some(file => !manifest.files[file])) throw new Error("Unexpected manifest file set");
  const contents = new Map<string, unknown[]>();
  for (const file of datasetFiles) {
    const raw = await fs.readFile(path.join(directory, file));
    if (createHash("sha256").update(raw).digest("hex") !== manifest.files[file]) throw new Error(`File hash mismatch: ${file}`);
    const values: unknown = JSON.parse(raw.toString("utf8"));
    if (!Array.isArray(values)) throw new Error(`Expected array: ${file}`);
    contents.set(file, values);
  }
  const corpus = evaluationCorpusSchema.parse({ version: manifest.version,
    inputs: [...contents.get("development.inputs.json")!, ...contents.get("heldout.inputs.json")!],
    labels: [...contents.get("development.labels.json")!, ...contents.get("heldout.labels.json")!] });
  const audit = auditCorpus(corpus);
  if (audit.errors.length || audit.corpusHash !== manifest.corpusHash) throw new Error(`Corpus integrity failure: ${audit.errors.join("; ")}`);
  for (const split of ["development", "heldout"] as const) {
    const inputs = corpus.inputs.filter(input => input.split === split);
    const fileInputs = contents.get(`${split}.inputs.json`)!;
    if (inputs.length !== manifest.familyCounts[split] || sha256(inputs) !== sha256(fileInputs)) throw new Error(`Split mismatch: ${split}`);
    const ids = new Set(inputs.map(input => input.familyId));
    const labels = corpus.labels.filter(label => ids.has(label.familyId));
    if (sha256(labels) !== sha256(contents.get(`${split}.labels.json`))) throw new Error(`Label split mismatch: ${split}`);
  }
  if (sha256(audit.counts) !== sha256(manifest.categoryCounts) || audit.contextualHeldout !== manifest.contextualHeldout) throw new Error("Manifest denominator mismatch");
  if (sha256(Object.fromEntries(corpus.inputs.map(input => [input.familyId, sha256(input.sources)]))) !== sha256(manifest.sourceSnapshots)) throw new Error("Source snapshot mismatch");
  return { manifest, corpus, audit };
}
