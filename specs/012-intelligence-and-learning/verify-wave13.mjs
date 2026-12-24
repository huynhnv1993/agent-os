import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const dir = "specs/012-intelligence-and-learning/";
const readJson = file => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const baseline = readJson(dir + "code-wave13-baseline.json");
const runtime = ["src/security/safe-fetch.ts", "src/security/pinned-http.ts", "src/ai/cognitive-rag.ts",
  "src/ai/research-evidence.ts", "src/telegram/ai-query-pipeline.ts", "src/telegram/actions/intelligence-actions.ts"];
const tests = ["tests/safe-fetch.test.ts", "tests/pinned-http.test.ts", "tests/research-evidence.test.ts",
  "tests/e2e-ai-pipeline.test.ts", "tests/web-source-recovery.test.ts", "tests/expression-service.test.ts"];
const docs = ["README.md", "ARCHITECTURE.md", "docs/architecture/2026-12-15-system-review.md",
  ...["tools-rag-roadmap", "media-request-contract-proposal", "face-photo-retrieval-incident", "contextual-agent-review"]
    .map(name => `docs/architecture/2026-12-14-${name}.md`),
  ...["tasks.md", "plan.md", "verification.md", "remaining-plan.md", "correction-retraction.md", "code-wave13.md", "pending-decisions.md"]
    .map(name => dir + name)];
const allowed = new Set([...runtime, ...tests, ...docs]);
const changed = Object.entries(baseline.files).filter(([file, before]) => !fs.existsSync(file) || hash(file) !== before).map(([file]) => file);
const missing = Object.keys(baseline.files).filter(file => !fs.existsSync(file));
const unexpected = changed.filter(file => !allowed.has(file));
const taskText = fs.readFileSync(dir + "tasks.md", "utf8");
const completed = (taskText.match(/^- \[x\] \*\*T\d+/gm) ?? []).length;
const openTasks = [...taskText.matchAll(/^- \[ \] \*\*(T\d+)/gm)].map(match => match[1]);
const output = dir + "code-wave13-scope.json";
const missingLinks = [];
let checkedLinks = 0;
for (const file of docs) {
  for (const match of fs.readFileSync(file, "utf8").matchAll(/\[[^\]]*\]\(([^)\r\n]+)\)/g)) {
    const reference = match[1].trim().replace(/^<|>$/g, "").split("#")[0];
    if (!reference || /^[a-z][a-z0-9+.-]*:/i.test(reference)) continue;
    checkedLinks++;
    const target = path.resolve(path.dirname(file), decodeURIComponent(reference));
    if (!fs.existsSync(target) && target !== path.resolve(output)) missingLinks.push({ file, reference });
  }
}
const whitespace = spawnSync("git", ["diff", "--check", "--", ...runtime, ...tests, ...docs], { encoding: "utf8" });
const newFiles = [...runtime, ...tests, ...docs, dir + "verify-wave13.mjs"].filter(file => !(file in baseline.files));
const newWhitespace = newFiles.flatMap(file => fs.readFileSync(file, "utf8").split(/\r?\n/)
  .flatMap((line, index) => /[\t ]+$/.test(line) ? [{ file, line: index + 1 }] : []));
const docker = spawnSync("docker", ["inspect", "cuc-suc-bot", "--format", "{{.State.Status}} running={{.State.Running}}"], { encoding: "utf8" });
const report = readJson(dir + "code-wave13-tests.json");
const result = {
  date: "2026-12-15", baselineFiles: Object.keys(baseline.files).length, changed, unexpected, missing,
  runtimeFiles: runtime, testFiles: tests, newFiles, checkedLinks, missingLinks,
  completed, open: openTasks.length, openTasks,
  tests: { total: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests,
    pending: report.numPendingTests, files: report.testResults.length, success: report.success },
  typecheck: "PASS; session 11122 exit 0", build: "PASS; session 11122 exit 0",
  whitespace: { exitCode: whitespace.status, errors: whitespace.stdout.trim(), newFiles: newWhitespace },
  bot: docker.stdout.trim(), botInspectionExitCode: docker.status,
  unchangedBaselineFiles: Object.keys(baseline.files).length - changed.length,
  sourceHashes: Object.fromEntries([...runtime, ...tests].map(file => [file, hash(file)])),
  limits: ["Controlled native request fixtures; no live TLS/provider acceptance", "No model/human or independent transfer evidence",
    "T021/T026 partial; pending decisions documented", "No schema, constitution, package, production config, Git history or deployment changes"],
};
result.allChecksPassed = !unexpected.length && !missing.length && !missingLinks.length && !newWhitespace.length
  && whitespace.status === 0 && completed === 22 && openTasks.length === 11 && report.success
  && report.numPassedTests === 234 && report.numFailedTests === 0 && report.numPendingTests === 0
  && docker.status === 0 && result.bot === "created running=false";
fs.writeFileSync(output, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
if (!result.allChecksPassed) process.exitCode = 1;
