import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const directory = "specs/012-intelligence-and-learning";
const read = file => fs.readFileSync(file, "utf8");
const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const baseline = JSON.parse(read(`${directory}/learning-wave10-baseline.json`));
const changed = [], missing = [];
for (const [file, before] of Object.entries(baseline.hashes)) {
  if (!fs.existsSync(file)) missing.push(file);
  else if (hash(file) !== before) changed.push(file);
}
const runtime = ["src/ai/cognitive-rag.ts", "src/telegram/actions/cognitive-actions.ts"];
const docs = ["README.md", "ARCHITECTURE.md", "docs/architecture/2026-12-15-system-review.md",
  ...["plan", "tasks", "verification", "learning-transfer", "learning-admission", "correction-retraction"].map(file => `${directory}/${file}.md`)];
const allowed = new Set([...runtime, ...docs]);
const newAllowed = new Set(["tests/learning-transfer.test.ts", ...[
  "learning-wave10-baseline.json", "learning-transfer.md", "learning-transfer-before.json", "learning-transfer-tests.json",
  "learning-wave10-tests.json", "replay-learning-transfer.mjs", "learning-transfer-replay.json", "verify-learning-wave10.mjs", "change-scope-wave10-check.json",
].map(file => `${directory}/${file}`)]);
const currentFiles = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const added = currentFiles.filter(file => !Object.hasOwn(baseline.hashes, file));
const unexpected = [...changed.filter(file => !allowed.has(file)), ...added.filter(file => !newAllowed.has(file))];
const errors = [];
let links = 0;
const output = `${directory}/change-scope-wave10-check.json`;
for (const file of docs) {
  const content = read(file);
  if (content.includes("\ufffd")) errors.push(`${file}: replacement character`);
  if ((content.match(/^```/gm) ?? []).length % 2) errors.push(`${file}: unmatched fence`);
  for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1].replace(/^<|>$/g, "").split("#")[0];
    if (!target || /^[a-z]+:/i.test(target)) continue;
    links++;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    if (!fs.existsSync(resolved) && resolved !== path.resolve(output)) errors.push(`${file}: missing ${target}`);
  }
}
const tests = JSON.parse(read(`${directory}/learning-wave10-tests.json`));
const replay = JSON.parse(read(`${directory}/learning-transfer-replay.json`));
const candidate = replay.arms.find(arm => arm.arm === "proposed");
const replayHashesMatch = runtime.every(file => replay.candidateModuleHashes[file] === hash(file)
  && replay.baselineModuleHashes[file] === baseline.hashes[file]);
const tasks = [...read(`${directory}/tasks.md`).matchAll(/^- \[([ x])\] \*\*(T\d+)/gm)];
const report = { capturedAt: new Date().toISOString(), baselineFiles: Object.keys(baseline.hashes).length, changed, added, missing, unexpected,
  runtimeChanged: changed.filter(file => file.startsWith("src/")), hashes: Object.fromEntries(runtime.map(file => [file, hash(file)])),
  packageLockUnchanged: hash("package-lock.json") === baseline.hashes["package-lock.json"],
  packageManifestUnchanged: hash("package.json") === baseline.hashes["package.json"],
  corpusUnchanged: Object.entries(baseline.hashes).filter(([file]) => file.startsWith(`${directory}/corpus/`)).every(([file, before]) => hash(file) === before),
  replayHashesMatch, replayCandidatePassed: candidate.observations.every(row => !row.evaluated || row.passed),
  tests: { success: tests.success, passed: tests.numPassedTests, failed: tests.numFailedTests, skipped: tests.numPendingTests, files: tests.testResults.length },
  documentation: { files: docs.length, links, errors },
  completedTasks: tasks.filter(task => task[1] === "x").length, openTasks: tasks.filter(task => task[1] === " ").length,
  limitation: "Tracked/unignored file snapshot; ignored runtime/private data excluded. One synthetic support family; no independent intelligence-quality or production claim." };
fs.writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
if (missing.length || unexpected.length || errors.length || !tests.success || !report.replayHashesMatch || !report.replayCandidatePassed
  || !report.packageLockUnchanged || !report.packageManifestUnchanged || !report.corpusUnchanged || tasks.length !== 33 || report.completedTasks !== 18) process.exitCode = 1;
