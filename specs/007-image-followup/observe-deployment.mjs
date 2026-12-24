import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
const startedAt = new Date();
const until = new Date(startedAt.getTime() + 45000);
const result = spawnSync("docker", ["events", "--since", startedAt.toISOString(), "--until", until.toISOString(),
  "--filter", "container=cuc-suc-bot", "--format", "{{json .}}"], { encoding: "utf8", windowsHide: true, timeout: 60000 });
if (result.status !== 0) throw new Error("Docker event observation failed.");
const actions = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line).Action);
const report = { startedAt: startedAt.toISOString(), until: until.toISOString(), actions,
  adverseEvents: actions.filter(action => ["die", "oom", "restart", "kill", "health_status: unhealthy"].includes(action)) };
report.passed = report.adverseEvents.length === 0;
await fs.writeFile(new URL("deployment-events.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report));
if (!report.passed) process.exitCode = 1;
