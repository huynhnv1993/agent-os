import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import dotenv from "dotenv";
const root = process.cwd();
const archive = path.join(root, "workspace/.bot/account-archive");
const privateDir = path.join(root, "workspace/.bot/maintenance");
const reportFile = path.join(root, "specs/013-account-group-archive/acceptance.json");
const read = (file, fallback = null) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback;
const dirs = file => fs.existsSync(file) ? fs.readdirSync(file, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) : [];
const inspect = () => JSON.parse(execFileSync("docker", ["inspect", "cuc-suc-bot"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))[0];
const accounts = dirs(archive).filter(n => /^[1-9]\d*$/.test(n));
const snapshot = () => Object.fromEntries(accounts.map(account => [account, {
  lock: read(path.join(archive, account, "writer.lock")),
  status: read(path.join(archive, account, "status.json")),
  checkpoints: Object.fromEntries(dirs(path.join(archive, account, "groups")).filter(n => /^m\d+$/.test(n))
    .map(group => [group, read(path.join(archive, account, "groups", group, "checkpoint.json"))])),
}]));
if (process.argv[2] === "restart") {
  if (fs.existsSync(reportFile)) throw new Error("Acceptance restart already recorded; use verify");
  const initial = inspect();
  const deployment = read(path.join(root, "specs/013-account-group-archive/deployment.json"));
  if (initial.State.Status !== "running" || initial.Image !== deployment.newImage) throw new Error("Unexpected runtime image/state");
  const config = dotenv.parse(fs.readFileSync(path.join(root, ".env.docker")));
  const call = async (method, body) => {
    const response = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    return response.json();
  };
  const self = await call("getMe", {});
  if (!self.ok) throw new Error("Read-only bot identity check failed");
  const candidates = read(path.join(privateDir, "spec013-candidate-groups.json"), []).slice(0, 3);
  const membership = [];
  for (const chatId of candidates) {
    if (chatId === -1005900104310) throw new Error("Excluded candidate");
    const result = await call("getChatMember", { chat_id: chatId, user_id: self.result.id });
    const records = accounts.reduce((sum, account) => sum + dirs(path.join(archive, account, "groups", `m${-chatId}`, "messages")).length, 0);
    membership.push({ candidate: membership.length + 1, archivedRecords: records, botApiAccessible: Boolean(result.ok),
      membership: result.ok ? result.result.status : "unconfirmed", errorCode: result.ok ? null : result.error_code });
  }
  const before = snapshot();
  fs.writeFileSync(path.join(privateDir, "spec013-before-restart.json"), JSON.stringify(before));
  const report = { at: new Date().toISOString(), membership, stopped: false, started: false, lockReleased: false };
  try {
    execFileSync("docker", ["stop", "--time", "180", "cuc-suc-bot"], { stdio: ["ignore", "pipe", "pipe"], timeout: 200000 });
    const stopped = inspect();
    report.stopped = stopped.State.Status === "exited";
    report.exitCode = stopped.State.ExitCode;
    report.lockReleased = accounts.every(account => !fs.existsSync(path.join(archive, account, "writer.lock")));
    fs.writeFileSync(path.join(privateDir, "spec013-stopped-checkpoints.json"), JSON.stringify(snapshot()));
  } finally {
    execFileSync("docker", ["start", "cuc-suc-bot"], { stdio: ["ignore", "pipe", "pipe"], timeout: 30000 });
    report.started = inspect().State.Running === true;
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
  }
  console.log(JSON.stringify(report));
} else if (process.argv[2] === "verify") {
  const report = read(reportFile);
  if (!report) throw new Error("No restart report");
  const before = read(path.join(privateDir, "spec013-stopped-checkpoints.json"));
  const after = snapshot();
  let checked = 0, regressions = 0, progressed = 0, newerCycles = 0;
  for (const account of accounts) {
    if (after[account].status?.at > before[account]?.status?.at) newerCycles++;
    for (const [group, cp] of Object.entries(before[account]?.checkpoints ?? {})) {
      if (!cp) continue;
      const current = after[account].checkpoints[group];
      checked++;
      if (!current || current.caughtUpThrough < cp.caughtUpThrough || (cp.historyComplete && !current.historyComplete)) regressions++;
      if (current && JSON.stringify(current) !== JSON.stringify(cp)) progressed++;
    }
  }
  const state = inspect();
  Object.assign(report, { verifiedAt: new Date().toISOString(), state: state.State.Status, health: state.State.Health?.Status,
    lockReacquired: accounts.every(account => Boolean(after[account].lock)), checkpointsChecked: checked,
    checkpointRegressions: regressions, checkpointsProgressed: progressed, accountsWithNewerCycle: newerCycles });
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} else throw new Error("Use restart or verify");
