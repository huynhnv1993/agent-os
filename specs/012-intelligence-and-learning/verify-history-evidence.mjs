import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const dir = 'specs/012-intelligence-and-learning';
const timingRun = process.argv.includes('--timings');
const read = file => fs.readFileSync(file, 'utf8');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const baseline = JSON.parse(read(`${dir}/implementation-baseline.json`));
const previous = JSON.parse(read(`${dir}/change-scope-wave${timingRun ? 7 : 6}-check.json`));
const touched = ['src/storage/history-search.ts', 'src/storage/history-evidence.ts', 'src/ai/action-schema.ts',
  'src/telegram/actions/intelligence-actions.ts', 'tests/history-evidence.test.ts',
  ...(timingRun ? ['src/security/turn-timing.ts', 'src/security/metrics-store.ts', 'src/telegram/ai-query-pipeline.ts',
    'src/ai/local-ml-coordinator.ts', 'tests/turn-timing.test.ts', 'tests/e2e-ai-pipeline.test.ts'] : [])];
const allowed = new Set([...previous.changed, ...touched]);
const changed = Object.entries(baseline.sourceTestHashes).filter(([file, sha]) => hash(file) !== sha).map(([file]) => file);
const unexpected = changed.filter(file => !allowed.has(file));
const docs = ['README.md', 'ARCHITECTURE.md', 'docs/architecture/2026-12-15-system-review.md',
  ...['plan', 'tasks', 'verification', 'history-evidence', ...(timingRun ? ['turn-budget'] : [])].map(name => `${dir}/${name}.md`)];
const errors = [];
let links = 0;
const output = `${dir}/change-scope-wave${timingRun ? 8 : 7}-check.json`;
for (const file of docs) {
  const source = read(file);
  if (source.includes('\ufffd')) errors.push(`${file}: replacement character`);
  if ((source.match(/^```/gm) ?? []).length % 2) errors.push(`${file}: unmatched fence`);
  for (const match of source.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1].replace(/^<|>$/g, '').split('#')[0];
    if (!target || /^[a-z]+:/i.test(target)) continue;
    links++;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    if (!fs.existsSync(resolved) && resolved !== path.resolve(output)) errors.push(`${file}: missing ${target}`);
  }
}
const tests = (timingRun ? ['timing-tests.json'] : ['history-evidence-tests.json', 'history-final-tests.json']).map(file => {
  const report = JSON.parse(read(`${dir}/${file}`));
  return { file, success: report.success, files: report.testResults.length, passed: report.numPassedTests,
    failed: report.numFailedTests, skipped: report.numPendingTests };
});
const tasks = [...read(`${dir}/tasks.md`).matchAll(/^- \[([ x])\] \*\*(T\d+)/gm)];
const report = { capturedAt: new Date().toISOString(), changed, unexpected,
  baselineFiles: Object.keys(baseline.sourceTestHashes).length,
  lockUnchanged: hash('package-lock.json') === baseline.packageLockHash,
  completedTasks: tasks.filter(task => task[1] === 'x').length, openTasks: tasks.filter(task => task[1] === ' ').length,
  hashes: Object.fromEntries(touched.map(file => [file, hash(file)])),
  newFiles: Object.fromEntries([...Object.keys(previous.newFiles), 'src/storage/history-evidence.ts', 'tests/history-evidence.test.ts',
    ...(timingRun ? ['src/security/turn-timing.ts', 'tests/turn-timing.test.ts'] : [])].map(file => [file, hash(file)])),
  documentation: { files: docs.length, links, errors }, tests,
  limitation: 'Compared with the original implementation baseline plus prior allowlist; not a complete pre-wave filesystem snapshot. Historical test runs overlap.' };
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, hashes: undefined, newFiles: undefined }, null, 2));
if (unexpected.length || errors.length || !report.lockUnchanged || tests.some(test => !test.success)
  || tasks.length !== 33 || report.completedTasks !== (timingRun ? 18 : 17)) process.exitCode = 1;
