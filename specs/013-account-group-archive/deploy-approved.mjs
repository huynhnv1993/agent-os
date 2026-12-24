import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import dotenv from "dotenv";

// Owner-approved deployment. No credentials or message contents are emitted.
const root = process.cwd();
const workspace = fs.realpathSync(path.join(root, "workspace"));
const evidencePath = path.join(root, "specs/013-account-group-archive/deployment.json");
const docker = args => execFileSync("docker", args, { cwd: root, encoding: "utf8", timeout: 180000, windowsHide: true });
const current = JSON.parse(docker(["inspect", "cuc-suc-bot"]))[0];
const envPath = path.join(root, ".env.docker");
const original = fs.readFileSync(envPath, "utf8");
const parsed = dotenv.parse(original);
const disabledId = "-1005900104310";
if (!(parsed.DISABLED_GROUP_IDS ?? "").split(",").map(s => s.trim()).includes(disabledId)) throw new Error("Required disabled group missing");
if (parsed.MTPROTO_ENABLED !== "true") throw new Error("MTProto must already be configured");
const expectedOld = "sha256:e83ff97abd3881ecd00c9643fab6ec597a2520b5612452d39e6b2770fed9a87e";
if (current.Image !== expectedOld || current.State.Status !== "running") throw new Error("Deployment precondition changed; inspect current runtime");
const newImage = JSON.parse(docker(["image", "inspect", "cuc-suc-agent-os:latest"]))[0].Id;
if (newImage === current.Image) throw new Error("New build is not available");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupDir = path.join(workspace, ".deployment-backups", `spec013-${stamp}`);
if (!backupDir.startsWith(workspace + path.sep)) throw new Error("Backup containment failed");
const envBackup = path.join(root, `.env.docker.pre-spec013-${stamp}.backup`);
fs.writeFileSync(envBackup, original, { flag: "wx", mode: 0o600 });
const settings = {
  ACCOUNT_ARCHIVE_ENABLED: "true", ACCOUNT_ARCHIVE_INTERVAL_SECONDS: "60", ACCOUNT_ARCHIVE_CYCLE_SECONDS: "120",
  ACCOUNT_ARCHIVE_PAGE_SIZE: "100", ACCOUNT_ARCHIVE_PAGES_PER_GROUP: "2", ACCOUNT_ARCHIVE_GROUPS_PER_CYCLE: "10",
  ACCOUNT_ARCHIVE_MAX_FILE_MB: "500", ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE: "512",
  ACCOUNT_ARCHIVE_MEDIA_FILES_PER_CYCLE: "20", ACCOUNT_ARCHIVE_MIN_FREE_MB: "1024",
};
function hashes(directory) {
  const result = {};
  if (!fs.existsSync(directory)) return result;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Snapshot requires explicit symlink review");
    if (entry.isDirectory()) Object.assign(result, hashes(file));
    else if (entry.isFile()) result[path.relative(workspace, file).replaceAll("\\", "/")] = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  }
  return result;
}
const evidence = { approved: true, startedAt: new Date().toISOString(), oldImage: current.Image, newImage,
  rollbackImage: "cuc-suc-agent-os:rollback-before-spec013-20261215", envBackup: path.basename(envBackup),
  backupDir: path.relative(root, backupDir).replaceAll("\\", "/"), settings, stage: "prepared", integrityChecked: 0,
  disabledBefore: hashes(path.join(workspace, ".bot/groups/m1005900104310")) };
const save = () => fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n");
save();
try {
  docker(["compose", "stop", "-t", "60", "bot"]);
  if (JSON.parse(docker(["inspect", "cuc-suc-bot"]))[0].State.Running) throw new Error("Bot did not stop");
  evidence.stage = "stopped"; save();
  fs.mkdirSync(backupDir, { recursive: true });
  fs.cpSync(path.join(workspace, ".bot"), path.join(backupDir, ".bot"), { recursive: true, force: false, errorOnExist: true });
  for (const name of fs.readdirSync(path.join(backupDir, ".bot"), { recursive: true })) {
    if (!name.endsWith(".sqlite")) continue;
    const db = new DatabaseSync(path.join(backupDir, ".bot", name), { readOnly: true });
    try {
      if (db.prepare("PRAGMA quick_check").all().some(row => row.quick_check !== "ok")) throw new Error("Backup integrity check failed");
      evidence.integrityChecked++;
    } finally { db.close(); }
  }
  evidence.stage = "backed-up"; save();
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  let updated = original;
  for (const [key, value] of Object.entries(settings)) {
    const pattern = new RegExp(`^${key}=.*$`, "m");
    updated = pattern.test(updated) ? updated.replace(pattern, `${key}=${value}`) : updated.trimEnd() + eol + `${key}=${value}` + eol;
  }
  const after = dotenv.parse(updated);
  if (after.DISABLED_GROUP_IDS !== parsed.DISABLED_GROUP_IDS || after.ALLOWED_GROUP_IDS !== parsed.ALLOWED_GROUP_IDS) throw new Error("Group policy changed unexpectedly");
  fs.writeFileSync(envPath, updated, { mode: 0o600 });
  evidence.stage = "configured"; save();
  docker(["compose", "up", "-d", "--no-deps", "--no-build", "--force-recreate", "bot"]);
  const deployed = JSON.parse(docker(["inspect", "cuc-suc-bot"]))[0];
  if (deployed.Image !== newImage || !deployed.State.Running) throw new Error("New container did not start");
  evidence.stage = "started"; evidence.deployedAt = new Date().toISOString(); save();
  console.log(JSON.stringify({ stage: evidence.stage, newImage, integrityChecked: evidence.integrityChecked,
    excludedFiles: Object.keys(evidence.disabledBefore).length, backupDir: evidence.backupDir, archiveEnabled: true }));
} catch (error) {
  fs.writeFileSync(envPath, original, { mode: 0o600 });
  docker(["tag", evidence.rollbackImage, "cuc-suc-agent-os:latest"]);
  docker(["compose", "up", "-d", "--no-deps", "--no-build", "--force-recreate", "bot"]);
  evidence.stage = "rolled-back"; save();
  console.error("Deployment failed; previous configuration and image restored. Review deployment evidence locally.");
  process.exitCode = 1;
}
