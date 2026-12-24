// Read-only deployment verification; never print environment credentials or message contents.
import fs from "node:fs/promises";
import { watch } from "node:fs";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import dotenv from "dotenv";

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true });
const container = JSON.parse(docker("inspect", "cuc-suc-bot"))[0];
const env = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
const runtimeDisabled = container.Config.Env.find(value => value.startsWith("DISABLED_GROUP_IDS="))?.slice("DISABLED_GROUP_IDS=".length) ?? "";
const policyMatches = runtimeDisabled === (env.DISABLED_GROUP_IDS ?? "");
const baselinePath = new URL("deployment-baseline.json", import.meta.url);
if (process.argv.includes("--baseline")) {
  const baseline = { at: new Date().toISOString(), image: container.Image, disabledPolicy: runtimeDisabled, policyMatches };
  if (!policyMatches) throw new Error("Configured policy does not match existing runtime; review before deployment.");
  await fs.writeFile(baselinePath, JSON.stringify(baseline, null, 2) + "\n");
  console.log(JSON.stringify(baseline));
} else {
  const baseline = JSON.parse(await fs.readFile(baselinePath, "utf8"));
  const modules = ["ai/action-schema.js", "ai/action-authorization.js", "ai/message-delivery.js", "ai/image-focus.js", "telegram/actions/message-actions.js",
    "telegram/action-executor.js", "telegram/ai-query-pipeline.js", "telegram/publisher.js", "security/admin-guard.js", "telegram/actions/analytics-actions.js", "telegram/actions/intelligence-actions.js", "tools/web-fetcher.js",
    "ai/turn-assessment.js", "ai/item-statistics.js", "ai/cognitive-rag.js", "ai/causal-engine.js", "ai/prompt-builder.js", "ai/tool-router.js",
    "security/safe-fetch.js", "tools/web-source-recovery.js"];
  const normalizeHash = text => crypto.createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
  const runtimeHashes = JSON.parse(docker("exec", "cuc-suc-bot", "node", "-e",
    `const fs=require('fs'),c=require('crypto');console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(modules)}.map(p=>[p,c.createHash('sha256').update(fs.readFileSync('/app/dist/'+p,'utf8').replace(/\\r\\n/g,'\\n')).digest('hex')]))));`));
  const mismatches = [];
  for (const module of modules) if (normalizeHash(await fs.readFile(new URL(`../../dist/${module}`, import.meta.url), "utf8")) !== runtimeHashes[module]) mismatches.push(module);
  const heartbeatPath = new URL("../../workspace/.bot/heartbeat.json", import.meta.url);
  let heartbeat = JSON.parse(await fs.readFile(heartbeatPath, "utf8"));
  if (Date.parse(heartbeat.updatedAt) < Date.parse(container.State.StartedAt) || !heartbeat.mtprotoOk) {
    await new Promise((resolve, reject) => {
      const watcher = watch(new URL("../../workspace/.bot/", import.meta.url), (_event, name) => {
        if (name?.toString() === "heartbeat.json") void check();
      });
      const timer = setTimeout(() => { watcher.close(); reject(new Error("No fresh connected heartbeat within observation window")); }, 60000);
      async function check() {
        try {
          heartbeat = JSON.parse(await fs.readFile(heartbeatPath, "utf8"));
          if (Date.parse(heartbeat.updatedAt) >= Date.parse(container.State.StartedAt) && heartbeat.mtprotoOk) {
            clearTimeout(timer); watcher.close(); resolve();
          }
        } catch { /* Atomic replacement can temporarily hide the file; wait for the next event. */ }
      }
      void check();
    });
  }
  const heartbeatAgeSeconds = (Date.now() - Date.parse(heartbeat.updatedAt)) / 1000;
  const logs = spawnSync("docker", ["logs", "--since", container.State.StartedAt, "cuc-suc-bot"], { encoding: "utf8", windowsHide: true });
  if (logs.status !== 0) throw new Error("Startup logs unavailable");
  const criticalLogCount = `${logs.stdout}\n${logs.stderr}`.split("\n").filter(line => /fatal|uncaught|unhandled|EADDRINUSE|SQLITE_BUSY|SQLITE_ERROR/i.test(line)).length;
  const policyUnchanged = policyMatches && baseline.disabledPolicy === runtimeDisabled;
  const currentContainer = JSON.parse(docker("inspect", "cuc-suc-bot"))[0];
  const report = { at: new Date().toISOString(), image: container.Image, previousImage: baseline.image, startedAt: container.State.StartedAt,
    health: currentContainer.State.Health?.Status, restartCount: currentContainer.RestartCount, heartbeatAgeSeconds,
    freshHeartbeat: Date.parse(heartbeat.updatedAt) >= Date.parse(container.State.StartedAt), mtprotoOk: heartbeat.mtprotoOk,
    policyUnchanged, disabledGroupCount: runtimeDisabled.split(",").filter(Boolean).length, verifiedModules: modules.length, mismatches, criticalLogCount };
  report.passed = report.health === "healthy" && report.restartCount === 0 && report.freshHeartbeat && heartbeatAgeSeconds < 90
    && report.mtprotoOk && policyUnchanged && mismatches.length === 0 && criticalLogCount === 0;
  await fs.writeFile(new URL("deployment-check.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
  if (!report.passed) process.exitCode = 1;
}
