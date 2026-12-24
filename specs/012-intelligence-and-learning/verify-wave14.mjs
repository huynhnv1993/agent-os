import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const dir = "specs/012-intelligence-and-learning/";
const read = file => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const baseline = read(dir + "code-wave14-baseline.json");
const runtime = [
  "src/ai/openai-chat-provider.ts", "src/scripts/agy-host-bridge.ts", "src/scripts/observe-only.ts",
  "src/storage/cognitive-asset-store.ts", "src/storage/cognitive-schema.ts", "src/storage/cognitive-provenance.ts",
  "src/storage/delivery-receipts.ts", "src/storage/group-observer.ts", "src/storage/group-sync-service.ts",
  "src/storage/history-search.ts", "src/storage/history-evidence.ts", "src/telegram/actions/cognitive-actions.ts",
  "src/telegram/actions/media-publish-action.ts", "src/telegram/actions/message-actions.ts", "src/telegram/actions/types.ts",
  "src/telegram/ai-query-pipeline.ts", "src/telegram/commands.ts", "src/telegram/group-message-router.ts",
  "src/telegram/mtproto-observer.ts", "src/telegram/publisher.ts", "src/evaluation/intelligence-smoke.ts",
  "src/scripts/eval-intelligence-smoke.ts",
];
const tests = ["tests/durable-intelligence.test.ts", "tests/intelligence-smoke.test.ts", "tests/message-delivery.test.ts",
  "tests/media-request-contract.test.ts", "tests/v17-docker-sync-media.test.ts"];
const docs = [".specify/memory/constitution.md", "README.md", "ARCHITECTURE.md", "docs/architecture/2026-12-15-system-review.md",
  ...["tools-rag-roadmap", "media-request-contract-proposal", "face-photo-retrieval-incident", "contextual-agent-review"]
    .map(name => `docs/architecture/2026-12-14-${name}.md`),
  ...["tasks.md", "plan.md", "verification.md", "remaining-plan.md", "correction-retraction.md", "evaluation-tooling.md",
    "history-evidence.md", "pending-decisions.md", "code-wave14.md", "wave14-evaluation-plan.md", "wave14-model-smoke/blind-review.md"]
    .map(name => dir + name)];
const allowed = new Set([...runtime, ...tests, ...docs]);
const changed = Object.entries(baseline.files).filter(([file, before]) => !fs.existsSync(file) || hash(file) !== before).map(([file]) => file);
const missing = Object.keys(baseline.files).filter(file => !fs.existsSync(file));
const unexpected = changed.filter(file => !allowed.has(file));
const output = dir + "code-wave14-scope.json";
const missingLinks = [];
let checkedLinks = 0;
for (const file of docs) for (const match of fs.readFileSync(file, "utf8").matchAll(/\[[^\]]*\]\(([^)\r\n]+)\)/g)) {
  const reference = match[1].trim().replace(/^<|>$/g, "").split("#")[0];
  if (!reference || /^[a-z][a-z0-9+.-]*:/i.test(reference)) continue;
  checkedLinks++;
  const target = path.resolve(path.dirname(file), decodeURIComponent(reference));
  if (!fs.existsSync(target) && target !== path.resolve(output)) missingLinks.push({ file, reference });
}
const whitespace = spawnSync("git", ["diff", "--check", "--", ...runtime, ...tests, ...docs], { encoding: "utf8" });
const trailing = [...runtime, ...tests, ...docs].flatMap(file => fs.readFileSync(file, "utf8").split(/\r?\n/)
  .flatMap((line, index) => /[\t ]+$/.test(line) ? [{ file, line: index + 1 }] : []));
const testReport = read(dir + "code-wave14-tests-final.json");
const model = read(dir + "wave14-model-smoke/summary.json");
const selection = read(dir + "wave14-model-smoke/selection.json");
const packets = read(dir + "wave14-model-smoke/blind-packets.json");
const docker = spawnSync("docker", ["inspect", "cuc-suc-bot", "--format", "{{.State.Status}} running={{.State.Running}}"], { encoding: "utf8" });
const tasks = fs.readFileSync(dir + "tasks.md", "utf8");
const completedTasks = (tasks.match(/^- \[x\] \*\*T\d+/gm) ?? []).length;
const openTasks = [...tasks.matchAll(/^- \[ \] \*\*(T\d+)/gm)].map(match => match[1]);
const result = { date: "2026-12-15", baselineFiles: Object.keys(baseline.files).length, changed, unexpected, missing,
  unchangedBaselineFiles: Object.keys(baseline.files).length - changed.length, runtime, tests, docs,
  sourceHashes: Object.fromEntries([...runtime, ...tests].map(file => [file, hash(file)])),
  checkedLinks, missingLinks, whitespace: { exitCode: whitespace.status, errors: whitespace.stdout.trim(), trailing },
  testsResult: { total: testReport.numTotalTests, passed: testReport.numPassedTests, failed: testReport.numFailedTests,
    skipped: testReport.numPendingTests, files: testReport.testResults.length, success: testReport.success },
  typecheck: "PASS; session 33342 exit 0", build: "PASS; session 33342 exit 0",
  model: { calls: model.calls, elapsedMs: model.elapsedMs, completedPerCandidate: [model.baselineTelemetry.completedAnswers, model.candidateTelemetry.completedAnswers],
    packets: packets.length, fullDevelopmentFamilies: model.expectedFamilies, qualityGate: model.qualityGate, heldoutRead: model.heldoutRead,
    promptSnapshotMatches: selection.candidatePromptHash === hash("src/ai/prompt-builder.ts") },
  completedTasks, openTasks, bot: docker.stdout.trim(), botInspectionExitCode: docker.status,
  limits: ["Temporary SQLite/filesystem fixtures, no production migration", "Only send_messages/publish_media have durable receipts",
    "Legacy vault requires owner review", "Prompt smoke is not retrieval/transfer or prior-release evaluation",
    "Human review, source independence, heldout and release gates remain open", "No packages, Git history or deployment changes"] };
result.allChecksPassed = !unexpected.length && !missing.length && !missingLinks.length && !trailing.length && whitespace.status === 0
  && testReport.success && testReport.numPassedTests === 195 && !testReport.numFailedTests && !testReport.numPendingTests
  && completedTasks === 22 && openTasks.length === 11 && model.calls === 24 && model.elapsedMs <= 600_000
  && model.baselineTelemetry.completedAnswers === 12 && model.candidateTelemetry.completedAnswers === 12
  && packets.length === 12 && model.expectedFamilies === 80 && model.qualityGate === "incomplete" && model.heldoutRead === false
  && result.model.promptSnapshotMatches && docker.status === 0 && result.bot === "created running=false";
fs.writeFileSync(output, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
if (!result.allChecksPassed) process.exitCode = 1;
