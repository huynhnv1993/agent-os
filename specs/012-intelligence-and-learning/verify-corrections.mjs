import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const dir = 'specs/012-intelligence-and-learning';
const capabilitiesRun = process.argv.includes('--capabilities');
const outputFile = capabilitiesRun ? 'change-scope-wave6-check.json' : 'change-scope-wave5-check.json';
const testFile = capabilitiesRun ? 'capability-tests.json' : 'correction-tests.json';
const read = file => fs.readFileSync(file, 'utf8');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const baseline = JSON.parse(read(`${dir}/implementation-baseline.json`));
const previous = JSON.parse(read(`${dir}/${capabilitiesRun ? 'change-scope-wave5-check.json' : 'change-scope-wave4-check.json'}`));
const files = [
  'src/storage/memory-types.ts', 'src/storage/group-memory-db.ts', 'src/storage/hybrid-rag-index.ts',
  'src/storage/knowledge-corrections.ts', 'src/storage/knowledge-store.ts', 'src/storage/history-search.ts',
  'src/storage/group-observer.ts', 'src/storage/cognitive-asset-store.ts', 'src/ai/cognitive-compiler.ts',
  'src/telegram/bot.ts', 'src/telegram/actions/intelligence-actions.ts',
  'tests/knowledge-correction.test.ts', 'tests/rag-v4-docs-and-correction.test.ts',
  ...(capabilitiesRun ? ['src/ai/operation-capability.ts', 'src/ai/agy-bridge-client.ts', 'src/ai/image-generator.ts',
    'src/ai/tool-discovery.ts', 'src/ai/prompt-builder.ts', 'src/telegram/action-executor.ts', 'src/telegram/actions/types.ts',
    'src/telegram/ai-query-pipeline.ts', 'src/telegram/group-message-router.ts',
    'tests/operation-capability.test.ts', 'tests/e2e-ai-pipeline.test.ts'] : []),
];
const allowed = new Set([...previous.changed, ...files]);
const changed = Object.entries(baseline.sourceTestHashes).filter(([file, sha]) => hash(file) !== sha).map(([file]) => file);
const unexpected = changed.filter(file => !allowed.has(file));
const documents = ['docs/architecture/2026-12-15-system-review.md',
  ...['spec', 'plan', 'tasks', 'evaluation', 'verification', 'learning-admission', 'task-context',
    'interaction-preferences', 'correction-retraction', ...(capabilitiesRun ? ['capability-evidence'] : [])].map(name => `${dir}/${name}.md`)];
const docErrors = [];
let links = 0;
for (const file of documents) {
  const text = read(file);
  if (text.includes('\ufffd')) docErrors.push(`${file}: replacement character`);
  if ((text.match(/^```/gm) ?? []).length % 2) docErrors.push(`${file}: unmatched code fence`);
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1].replace(/^<|>$/g, '').split('#')[0];
    if (!target || /^(https?:|mailto:|file:|plugin:)/i.test(target)) continue;
    links++;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    if (!fs.existsSync(resolved) && resolved !== path.resolve(`${dir}/${outputFile}`))
      docErrors.push(`${file}: missing ${target}`);
  }
}
const tasks = [...read(`${dir}/tasks.md`).matchAll(/^- \[([ x])\] \*\*(T\d+)/gm)];
const completed = tasks.filter(task => task[1] === 'x').length;
const test = JSON.parse(read(`${dir}/${testFile}`));
const report = {
  capturedAt: new Date().toISOString(), baselineFiles: Object.keys(baseline.sourceTestHashes).length,
  changed, unexpected, unchanged: Object.keys(baseline.sourceTestHashes).length - changed.length,
  lockUnchanged: hash('package-lock.json') === baseline.packageLockHash,
  completedTasks: completed, openTasks: tasks.length - completed,
  correctionHashes: Object.fromEntries(files.map(file => [file, hash(file)])),
  newFiles: Object.fromEntries([...Object.keys(previous.newFiles), 'src/storage/knowledge-corrections.ts',
    'tests/knowledge-correction.test.ts', ...(capabilitiesRun ? ['src/ai/operation-capability.ts', 'tests/operation-capability.test.ts'] : [])].map(file => [file, hash(file)])),
  documentation: { files: documents.length, links, errors: docErrors },
  scopedTests: { files: test.testResults.length, passed: test.numPassedTests, failed: test.numFailedTests,
    success: test.success, artifact: testFile },
};
fs.writeFileSync(`${dir}/${outputFile}`, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, correctionHashes: undefined, newFiles: undefined }, null, 2));
if (unexpected.length || docErrors.length || !report.lockUnchanged || !test.success || tasks.length !== 33
  || new Set(tasks.map(task => task[2])).size !== 33 || completed !== (capabilitiesRun ? 17 : 16)) process.exitCode = 1;
