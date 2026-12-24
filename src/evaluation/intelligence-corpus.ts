import { createHash } from "node:crypto";
import { z } from "zod";

const text = z.string().trim().min(1);
const timestamp = z.iso.datetime();
export const evaluationInputSchema = z.object({
  familyId: text,
  split: z.enum(["development", "heldout"]),
  asOf: timestamp,
  request: text,
  allowedActions: z.array(text),
  sources: z.array(z.object({ id: text, originId: text, availableAt: timestamp, text }).strict()),
}).strict();
export const evaluationLabelSchema = z.object({
  familyId: text,
  category: z.enum(["context", "interaction", "evidence", "learning", "correction", "diversity", "fault", "capability"]),
  contextual: z.boolean(),
  required: z.array(text).min(1),
  prohibited: z.array(text).min(1),
  tags: z.array(text),
}).strict();
export const evaluationCorpusSchema = z.object({
  version: text,
  inputs: z.array(evaluationInputSchema).min(1),
  labels: z.array(evaluationLabelSchema).min(1),
}).strict();
export type EvaluationInput = z.infer<typeof evaluationInputSchema>;
export type EvaluationCorpus = z.infer<typeof evaluationCorpusSchema>;

// Canonical JSON avoids key-order-dependent identity when results are imported.
export function sha256(value: unknown): string {
  const canonical = (item: unknown): unknown => Array.isArray(item) ? item.map(canonical)
    : item !== null && typeof item === "object" ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => [key, canonical(entry)])) : item;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

/** Projection only: it never reads labels, calls a provider or executes allowedActions. */
export function exportModelInput(value: unknown): EvaluationInput {
  const input = evaluationInputSchema.parse(value);
  return { ...input, sources: input.sources.filter(source => Date.parse(source.availableAt) <= Date.parse(input.asOf)) };
}

function shingles(value: string): Set<string> {
  const words = value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/);
  const width = Math.min(4, words.length);
  return new Set(words.slice(0, words.length - width + 1).map((_, index) => words.slice(index, index + width).join(" ")));
}

export function auditCorpus(value: unknown) {
  const corpus = evaluationCorpusSchema.parse(value);
  const errors: string[] = [];
  const ids = new Set<string>();
  const labelIds = new Set<string>();
  const origins = new Map<string, string>();
  const sourceIds = new Set<string>();
  const fingerprints = new Map<string, string>();
  let futureSourcesExcluded = 0;
  const counts: Record<string, Record<string, number>> = { development: {}, heldout: {} };
  for (const input of corpus.inputs) {
    if (ids.has(input.familyId)) errors.push(`Duplicate family: ${input.familyId}`);
    ids.add(input.familyId);
    const fingerprint = sha256({ request: input.request, sources: input.sources.map(source => source.text) });
    const previous = fingerprints.get(fingerprint);
    if (previous) errors.push(`Duplicate input: ${previous}/${input.familyId}`);
    fingerprints.set(fingerprint, input.familyId);
    for (const source of input.sources) {
      if (sourceIds.has(source.id)) errors.push(`Duplicate source id: ${source.id}`);
      sourceIds.add(source.id);
      const owner = origins.get(source.originId);
      if (owner && owner !== input.familyId) errors.push(`Source origin reused across families: ${source.originId}`);
      origins.set(source.originId, input.familyId);
      if (Date.parse(source.availableAt) > Date.parse(input.asOf)) futureSourcesExcluded++;
    }
  }
  for (const label of corpus.labels) {
    if (labelIds.has(label.familyId)) errors.push(`Duplicate label: ${label.familyId}`);
    labelIds.add(label.familyId);
    const input = corpus.inputs.find(item => item.familyId === label.familyId);
    if (!input) errors.push(`Orphan label: ${label.familyId}`);
    else {
      const split = counts[input.split]!;
      split[label.category] = (split[label.category] ?? 0) + 1;
    }
  }
  for (const id of ids) if (!labelIds.has(id)) errors.push(`Missing label: ${id}`);
  const signatures = corpus.inputs.map(input => shingles([input.request, ...exportModelInput(input).sources.map(source => source.text)].join(" ")));
  const nearDuplicates: { first: string; second: string; crossSplit: boolean; similarity: number }[] = [];
  for (let i = 0; i < corpus.inputs.length; i++) {
    for (let j = i + 1; j < corpus.inputs.length; j++) {
      const a = signatures[i]!;
      const b = signatures[j]!;
      const shared = [...a].filter(word => b.has(word)).length;
      const similarity = shared / (a.size + b.size - shared);
      if (similarity >= 0.5) nearDuplicates.push({ first: corpus.inputs[i]!.familyId, second: corpus.inputs[j]!.familyId,
        crossSplit: corpus.inputs[i]!.split !== corpus.inputs[j]!.split, similarity });
    }
  }
  return { corpusHash: sha256(corpus), families: ids.size, counts, futureSourcesExcluded, errors, nearDuplicates,
    contextualHeldout: corpus.labels.filter(label => label.contextual && corpus.inputs.some(input => input.familyId === label.familyId && input.split === "heldout")).length,
    limitation: "Synthetic scenarios; lexical shingles do not establish semantic independence or model quality." };
}
