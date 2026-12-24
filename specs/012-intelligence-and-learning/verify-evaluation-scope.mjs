import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const directory = "specs/012-intelligence-and-learning";
const read = file => fs.readFileSync(file, "utf8");
const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const baseline = JSON.parse(read(`${directory}/evaluation-wave9-baseline.json`));
const changed = [], missing = [];
for (const [file, before] of Object.entries(baseline.hashes)) {
  if (!fs.existsSync(file)) missing.push(file);
  else if (hash(file) !== before) changed.push(file);
}
const documentation = ["README.md", "ARCHITECTURE.md", "docs/architecture/2026-12-15-system-review.md",
  ...["plan", "tasks", "verification", "evaluation", "evaluation-tooling"].map(file => `${directory}/${file}.md`)];
const allowedExisting = new Set(documentation);
const allowedNew = new Set([
  "src/evaluation/intelligence-corpus.ts", "src/evaluation/intelligence-dataset.ts", "src/evaluation/intelligence-review.ts",
  "src/scripts/eval-intelligence.ts", "tests/intelligence-evaluation.test.ts",
  ...["evaluation-wave9-baseline.json", "evaluation-tooling.md", "freeze-corpus.mjs", "verify-evaluation-tooling.mjs",
    "verify-evaluation-scope.mjs", "evaluation-tooling-tests.json", "evaluation-cli-verification.json", "change-scope-wave9-check.json"].map(file => `${directory}/${file}`),
  ...["development.inputs.json", "development.labels.json", "heldout.inputs.json", "heldout.labels.json", "manifest.json", "audit.json"].map(file => `${directory}/corpus/${file}`),
]);
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const added = files.filter(file => !Object.hasOwn(baseline.hashes, file));
const unexpected = [...changed.filter(file => !allowedExisting.has(file)), ...added.filter(file => !allowedNew.has(file))];
const errors = [];
let links = 0;
const reportFile = `${directory}/change-scope-wave9-check.json`;
for (const file of documentation) {
  const content = read(file);
  if (content.includes("\ufffd")) errors.push(`${file}: replacement character`);
  if ((content.match(/^```/gm) ?? []).length % 2) errors.push(`${file}: unmatched fence`);
  for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1].replace(/^<|>$/g, "").split("#")[0];
    if (!target || /^[a-z]+:/i.test(target)) continue;
    links++;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    if (!fs.existsSync(resolved) && resolved !== path.resolve(reportFile)) errors.push(`${file}: missing ${target}`);
  }
}
const tests = JSON.parse(read(`${directory}/evaluation-tooling-tests.json`));
const cli = JSON.parse(read(`${directory}/evaluation-cli-verification.json`));
const tasks = [...read(`${directory}/tasks.md`).matchAll(/^- \[([ x])\] \*\*(T\d+)/gm)];
const report = {
  capturedAt: new Date().toISOString(), baselineFiles: Object.keys(baseline.hashes).length, changed, added, missing, unexpected,
  baselineSourceAndTestsUnchanged: !changed.some(file => /^(src|tests)\//.test(file)) && !missing.some(file => /^(src|tests)\//.test(file)),
  packageLockUnchanged: hash("package-lock.json") === baseline.hashes["package-lock.json"],
  packageManifestUnchanged: hash("package.json") === baseline.hashes["package.json"],
  sourceHashes: Object.fromEntries(added.filter(file => /^(src|tests)\//.test(file)).map(file => [file, hash(file)])),
  documentation: { files: documentation.length, links, errors },
  tests: { success: tests.success, passed: tests.numPassedTests, failed: tests.numFailedTests, skipped: tests.numPendingTests },
  cli: { mode: cli.mode, passed: cli.passed, failed: cli.failed, liveModelCalls: cli.liveModelCalls, telegramCalls: cli.telegramCalls },
  completedTasks: tasks.filter(task => task[1] === "x").length, openTasks: tasks.filter(task => task[1] === " ").length,
  limitation: "Snapshot covers git tracked/unignored files; ignored runtime/private data are not hashed or read. No intelligence-quality or production claim.",
};
fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
if (missing.length || unexpected.length || errors.length || !tests.success || cli.failed || !report.packageLockUnchanged
  || !report.packageManifestUnchanged || tasks.length !== 33 || report.completedTasks !== 18) process.exitCode = 1;
