import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const root = process.cwd();
const base = "specs/013-account-group-archive";
const baseline = JSON.parse(fs.readFileSync(path.join(root, base, "baseline.json"), "utf8"));
const permitted = new Set([
  ".env.example", ".env.docker.example", "README.md", "ARCHITECTURE.md", "package.json",
  "src/config/env.ts", "src/scripts/observe-only.ts", "src/telegram/bot.ts", "src/telegram/mtproto-observer.ts",
]);
const changed = [];
const missing = [];
let unchanged = 0;
for (const [file, digest] of Object.entries(baseline.files)) {
  const target = path.join(root, file);
  if (!fs.existsSync(target)) { missing.push(file); continue; }
  const actual = createHash("sha256").update(fs.readFileSync(target)).digest("hex");
  if (actual !== digest) changed.push(file);
  else unchanged++;
}
const unexpected = changed.filter(file => !permitted.has(file));
const result = { baselineFiles: Object.keys(baseline.files).length, unchanged, changed, missing, unexpected,
  pass: missing.length === 0 && unexpected.length === 0,
  scope: "Hashes compare existing files against the pre-Spec-013 workspace snapshot; new feature files are reviewed separately." };
fs.writeFileSync(path.join(root, base, "scope-result.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result));
if (!result.pass) process.exitCode = 1;
