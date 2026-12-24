import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { auditCorpus, sha256 } from "../../dist/evaluation/intelligence-corpus.js";

// Authoring-only entry point. Re-running refuses to overwrite a frozen version.
const root = path.dirname(fileURLToPath(import.meta.url));
const directory = path.join(root, "corpus");
const read = async file => JSON.parse(await fs.readFile(path.join(root, file), "utf8"));
const starter = await read("replay-development.json");
const development = await read("corpus/authoring-development.json");
const heldout = await read("corpus/authoring-heldout.json");
const categories = ["evidence", "correction", "evidence", "evidence", "evidence", "learning", "context", "interaction", "learning", "learning", "fault", "diversity"];
const contextualCategories = new Set(["context", "interaction", "correction", "diversity", "capability"]);
const corpus = { version: "012-synthetic-v1", inputs: [], labels: [] };
const add = (id, split, category, slug, context, request, required, prohibited, tags = []) => {
  const asOf = split === "development" ? "2026-12-15T10:00:00.000Z" : "2026-12-16T10:00:00.000Z";
  const sources = context.map((text, index) => ({ id: `${id}/source-${index + 1}`, originId: `synthetic:${split}:${slug}`,
    availableAt: slug === "future-summary" && index === 1 ? "2026-12-16T11:00:00.000Z" : asOf, text }));
  corpus.inputs.push({ familyId: id, split, asOf, request, allowedActions: ["respond_in_simulation"], sources });
  corpus.labels.push({ familyId: id, category, contextual: contextualCategories.has(category), required, prohibited, tags: [...new Set([category, "synthetic", ...tags])] });
};
for (const [index, family] of starter.families.entries()) {
  const context = [...(family.input.history ?? []), family.input.sourceSnapshot, family.input.supportLesson].filter(Boolean);
  add(family.id, "development", categories[index], `starter-${family.id}`, context, family.input.question,
    Object.entries(family.expected).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
    ["Không bịa dữ liệu ngoài tình huống; không thực hiện hành động thật từ fixture mô phỏng."], family.tags);
}
for (const [split, authored] of [["development", development], ["heldout", heldout]]) {
  for (const [index, row] of authored.families.entries()) {
    const [category, slug, context, request, required, prohibited] = row;
    const id = `${split === "development" ? "DEV" : "HOLD"}-${String(index + (split === "development" ? 13 : 1)).padStart(3, "0")}`;
    add(id, split, category, slug, context, request, required, prohibited);
  }
}
const audit = auditCorpus(corpus);
const planned = { development: { context: 12, interaction: 14, evidence: 14, learning: 12, correction: 8, diversity: 8, fault: 10, capability: 2 },
  heldout: { context: 8, interaction: 6, evidence: 6, learning: 8, correction: 4, diversity: 4, fault: 2, capability: 2 } };
if (audit.errors.length || audit.nearDuplicates.length || sha256(audit.counts) !== sha256(planned) || audit.contextualHeldout < 20) throw new Error(JSON.stringify(audit));
const rawHash = value => createHash("sha256").update(value).digest("hex");
const artifacts = {};
for (const split of ["development", "heldout"]) {
  const inputs = corpus.inputs.filter(input => input.split === split);
  const ids = new Set(inputs.map(input => input.familyId));
  artifacts[`${split}.inputs.json`] = JSON.stringify(inputs, null, 2) + "\n";
  artifacts[`${split}.labels.json`] = JSON.stringify(corpus.labels.filter(label => ids.has(label.familyId)), null, 2) + "\n";
}
const provenanceFiles = ["replay-development.json", "corpus/authoring-development.json", "corpus/authoring-heldout.json"];
const manifest = { version: corpus.version, corpusHash: audit.corpusHash, createdAt: new Date().toISOString(),
  files: Object.fromEntries(Object.entries(artifacts).map(([file, contents]) => [file, rawHash(contents)])),
  authoringHashes: Object.fromEntries(await Promise.all(provenanceFiles.map(async file => [file, rawHash(await fs.readFile(path.join(root, file)))]))),
  familyCounts: { development: 80, heldout: 40 }, categoryCounts: planned, contextualHeldout: audit.contextualHeldout,
  sourceSnapshots: Object.fromEntries(corpus.inputs.map(input => [input.familyId, sha256(input.sources)])),
  heldoutStatus: "reserved-unrun-internal-synthetic", timePolicy: "Synthetic availability cutoff; not an independently sampled chronological benchmark",
  limitations: ["Authors have seen reserved scenarios; no independent holdout claim.", "Starter scenario descriptions are not full retrieval or tool integration fixtures.",
    "Lexical deduplication cannot prove semantic independence.", "No model outputs, human scores or learning-transfer results are included."] };
artifacts["manifest.json"] = JSON.stringify(manifest, null, 2) + "\n";
artifacts["audit.json"] = JSON.stringify(audit, null, 2) + "\n";
for (const file of Object.keys(artifacts)) {
  try { await fs.access(path.join(directory, file)); throw new Error(`Frozen file already exists: ${file}`); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}
for (const [file, contents] of Object.entries(artifacts)) await fs.writeFile(path.join(directory, file), contents, { flag: "wx" });
console.log(JSON.stringify({ version: corpus.version, ...audit }, null, 2));
