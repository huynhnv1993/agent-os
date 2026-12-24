// Read-only deployment evidence; disabled scopes come from configuration, never names in code.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const env = dotenv.parse(await fs.readFile(path.join(repo, ".env.docker")));
const disabled = (env.DISABLED_GROUP_IDS ?? "").split(",").map(x => x.trim()).filter(Boolean);
if (!disabled.length || disabled.some(id => !/^-\d+$/.test(id))) throw new Error("Expected configured disabled groups before deployment.");
const docker = (...args) => execFileSync("docker", args, { cwd: repo, encoding: "utf8", windowsHide: true });
const container = JSON.parse(docker("inspect", "cuc-suc-bot"))[0];
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
async function hashes(root) {
  const result = {};
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(error => { if (error.code === "ENOENT") return []; throw error; })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) result[path.relative(root, file)] = hash(await fs.readFile(file));
    }
  }
  await walk(root);
  return result;
}
const disabledFiles = {};
for (const id of disabled) disabledFiles[id] = await hashes(path.join(repo, "workspace/.bot/groups", id.replace("-", "m")));
const reportPrefix = process.argv.includes("--readiness") ? "readiness" : "deployment";
const baselinePath = new URL(`${reportPrefix}-baseline.json`, import.meta.url);
if (process.argv.includes("--baseline")) {
  const baseline = { at: new Date().toISOString(), image: container.Image, disabled, disabledFiles };
  await fs.writeFile(baselinePath, JSON.stringify(baseline, null, 2) + "\n");
  console.log(JSON.stringify({ image: baseline.image, disabledGroupCount: disabled.length, files: Object.values(disabledFiles).reduce((n, files) => n + Object.keys(files).length, 0) }));
} else {
  const baseline = JSON.parse(await fs.readFile(baselinePath, "utf8"));
  const differences = [];
  for (const id of new Set([...baseline.disabled, ...disabled])) {
    const before = baseline.disabledFiles[id] ?? {};
    const after = disabledFiles[id] ?? {};
    for (const file of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[file] !== after[file]) differences.push({ id, file });
  }
  const runtimeDisabled = container.Config.Env.find(value => value.startsWith("DISABLED_GROUP_IDS="))?.slice("DISABLED_GROUP_IDS=".length);
  const policyUnchanged = runtimeDisabled === env.DISABLED_GROUP_IDS && JSON.stringify(disabled) === JSON.stringify(baseline.disabled);
  const heartbeat = JSON.parse(await fs.readFile(path.join(repo, "workspace/.bot/heartbeat.json"), "utf8"));
  const heartbeatAgeSeconds = (Date.now() - Date.parse(heartbeat.updatedAt)) / 1000;
  const modules = ["ai/media-request.js", "ai/action-schema.js", "ai/tool-router.js", "storage/media-memory.js", "telegram/action-executor.js",
    "telegram/ai-query-pipeline.js", "telegram/actions/media-retrieval-actions.js", "telegram/actions/media-publish-action.js", "telegram/actions/photo-search-action.js",
    "ai/local-face-id.js", "ai/image-focus.js", "ai/prompt-builder.js", "index.js"];
  const runtimeHashes = JSON.parse(docker("exec", "cuc-suc-bot", "node", "-e",
    `const fs=require('fs'),c=require('crypto');console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(modules)}.map(p=>[p,c.createHash('sha256').update(fs.readFileSync('/app/dist/'+p,'utf8').replace(/\\r\\n/g,'\\n')).digest('hex')]))));`));
  const mismatches = [];
  for (const module of modules) if (hash((await fs.readFile(path.join(repo, "dist", module), "utf8")).replace(/\r\n/g, "\n")) !== runtimeHashes[module]) mismatches.push(module);
  const logResult = spawnSync("docker", ["logs", "--since", container.State.StartedAt, "cuc-suc-bot"], { cwd: repo, encoding: "utf8", windowsHide: true });
  if (logResult.status !== 0) throw new Error("Could not inspect startup logs.");
  const logs = logResult.stdout + logResult.stderr;
  const criticalLogCount = logs.split("\n").filter(line => /fatal|uncaught|unhandled|EADDRINUSE|SQLITE_BUSY|SQLITE_ERROR/i.test(line)).length;
  const faceCache = JSON.parse(docker("exec", "cuc-suc-bot", "node", "--input-type=module", "-e",
    "import { LocalFaceIdService } from '/app/dist/ai/local-face-id.js'; const engine = new LocalFaceIdService({modelPack:process.env.LOCAL_FACE_MODEL ?? 'antelopev2'}); console.log(JSON.stringify(await engine.getModelCacheStatus()));"));
  const report = { at: new Date().toISOString(), startedAt: container.State.StartedAt, image: container.Image, health: container.State.Health?.Status,
    restartCount: container.RestartCount, heartbeatAgeSeconds, mtprotoOk: heartbeat.mtprotoOk, policyUnchanged,
    disabledFileCount: Object.values(disabledFiles).reduce((n, files) => n + Object.keys(files).length, 0), differences,
    verifiedModules: modules.length, mismatches, criticalLogCount, faceCache,
    passed: container.State.Health?.Status === "healthy" && container.RestartCount === 0 && heartbeatAgeSeconds < 90
      && heartbeat.mtprotoOk && policyUnchanged && differences.length === 0 && mismatches.length === 0 && criticalLogCount === 0 && faceCache.ready };
  await fs.writeFile(new URL(`${reportPrefix}-check.json`, import.meta.url), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
  if (!report.passed) process.exitCode = 1;
}
