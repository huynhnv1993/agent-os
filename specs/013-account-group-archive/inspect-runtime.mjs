import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const root = process.cwd();
const workspace = path.join(root, "workspace");
const feature = path.join(root, "specs/013-account-group-archive");
const read = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const dirs = file => fs.existsSync(file) ? fs.readdirSync(file, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) : [];
const files = file => fs.existsSync(file) ? fs.readdirSync(file, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name) : [];
let container;
try { container = JSON.parse(execFileSync("docker", ["inspect", "cuc-suc-bot"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))[0]; }
catch { throw new Error("Cannot inspect bot runtime"); }
const env = Object.fromEntries(container.Config.Env.map(v => { const i = v.indexOf("="); return [v.slice(0, i), v.slice(i + 1)]; }));
const deployment = read(path.join(feature, "deployment.json"));
const report = { at: new Date().toISOString(), state: container.State.Status, health: container.State.Health?.Status,
  image: container.Image, restartCount: container.RestartCount, observerConnected: read(path.join(workspace, ".bot/heartbeat.json"))?.mtprotoOk ?? false,
  archiveEnabled: env.ACCOUNT_ARCHIVE_ENABLED === "true", accounts: 0, discoveredGroups: 0, groupDirectories: 0,
  currentMessages: 0, revisions: 0, mediaStatuses: {}, mediaBytesSaved: 0, liveFailures: 0, completedCycles: 0,
  latestCycleAt: null, groupErrors: {}, disabledPolicyPreserved: (env.DISABLED_GROUP_IDS ?? "").split(",").includes("-1005900104310"),
  disabledArchiveAbsent: true, disabledLegacyUnchanged: true, disabledFilesCompared: 0, mediaSample: null };
let sample;
const candidateIds = [];
const archiveRoot = path.join(workspace, ".bot/account-archive");
for (const account of dirs(archiveRoot)) {
  if (!/^\d+$/.test(account)) continue;
  report.accounts++;
  const base = path.join(archiveRoot, account);
  const status = read(path.join(base, "status.json"));
  report.discoveredGroups += status?.joinedAllowedGroups ?? 0;
  report.liveFailures += status?.liveFailures ?? 0;
  if (status?.at && (!report.latestCycleAt || status.at > report.latestCycleAt)) report.latestCycleAt = status.at;
  report.completedCycles += files(path.join(base, "runs")).filter(n => n.endsWith(".json")).length;
  if (fs.existsSync(path.join(base, "groups/m1005900104310"))) report.disabledArchiveAbsent = false;
  for (const group of dirs(path.join(base, "groups"))) {
    if (!/^m\d+$/.test(group) || group === "m1005900104310") continue;
    const groupPath = path.join(base, "groups", group);
    report.groupDirectories++;
    if (!fs.existsSync(path.join(workspace, ".bot/groups", group))) candidateIds.push(-Number(group.slice(1)));
    const error = read(path.join(groupPath, "error.json"));
    if (error?.code) report.groupErrors[error.code] = (report.groupErrors[error.code] ?? 0) + 1;
    for (const id of dirs(path.join(groupPath, "messages"))) {
      if (!/^\d+$/.test(id)) continue;
      const messagePath = path.join(groupPath, "messages", id);
      if (fs.existsSync(path.join(messagePath, "current.json"))) report.currentMessages++;
      report.revisions += files(path.join(messagePath, "versions")).filter(n => n.endsWith(".json")).length;
    }
    for (const jobFile of files(path.join(groupPath, "media-jobs"))) {
      if (!jobFile.endsWith(".json")) continue;
      const job = read(path.join(groupPath, "media-jobs", jobFile));
      if (!job) continue;
      report.mediaStatuses[job.status] = (report.mediaStatuses[job.status] ?? 0) + 1;
      if (job.status === "saved") {
        report.mediaBytesSaved += job.bytes ?? 0;
        if (!sample && job.bytes > 0 && job.bytes < 16 * 1048576) sample = job;
      }
    }
  }
}
for (const [relative, expected] of Object.entries(deployment?.disabledBefore ?? {})) {
  report.disabledFilesCompared++;
  const absolute = path.join(workspace, relative);
  if (!fs.existsSync(absolute) || createHash("sha256").update(fs.readFileSync(absolute)).digest("hex") !== expected) report.disabledLegacyUnchanged = false;
}
if (sample) {
  const file = path.resolve(workspace, sample.path);
  if (!file.startsWith(path.resolve(archiveRoot) + path.sep)) throw new Error("Media sample scope mismatch");
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  report.mediaSample = { kind: sample.media.kind, bytes: sample.bytes, hashMatches: hash.digest("hex") === sample.sha256 };
}
fs.writeFileSync(path.join(feature, "runtime-verification.json"), JSON.stringify(report, null, 2) + "\n");
// IDs stay in the private workspace for a bounded Bot API membership probe.
fs.mkdirSync(path.join(workspace, ".bot/maintenance"), { recursive: true });
fs.writeFileSync(path.join(workspace, ".bot/maintenance/spec013-candidate-groups.json"), JSON.stringify(candidateIds.slice(0, 3)));
console.log(JSON.stringify(report));
