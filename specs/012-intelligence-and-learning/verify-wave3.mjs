import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Run from repository root; this verifier reads synthetic artifacts and source only.
const dir = 'specs/012-intelligence-and-learning';
const interactionRun = process.argv.includes('--interaction');
const outputFile = interactionRun ? 'change-scope-wave4-check.json' : 'change-scope-wave3-check.json';
const read = file => fs.readFileSync(file, 'utf8');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const baseline = JSON.parse(read(`${dir}/implementation-baseline.json`));
const previous = JSON.parse(read(`${dir}/change-scope-wave2-check.json`));
const wave3 = [
  'src/ai/cognitive-compiler.ts', 'src/ai/learning-admission.ts', 'src/ai/generation-context.ts',
  'src/ai/query-rewriter.ts', 'src/ai/thread-tracker.ts', 'src/ai/turn-context.ts',
  'src/ai/turn-assessment.ts', 'src/ai/prompt-builder.ts', 'src/telegram/ai-query-pipeline.ts',
  'src/telegram/actions/types.ts', 'src/telegram/actions/intelligence-actions.ts',
  'src/storage/cognitive-asset-store.ts', 'src/scripts/eval-cognitive.ts',
  'src/telegram/commands.ts', 'src/telegram/media-ingest.ts',
  'tests/learning-admission.test.ts', 'tests/task-context.test.ts', 'tests/turn-assessment.test.ts',
  'tests/e2e-ai-pipeline.test.ts', 'tests/v13-cognitive-os.test.ts', 'tests/v15-living-cognitive-graph.test.ts',
  'tests/web-source-recovery.test.ts',
  ...(interactionRun ? ['src/ai/member-profiler.ts', 'tests/interaction-preferences.test.ts'] : []),
];
const allowed = new Set([...previous.changed, ...wave3]);
const changed = Object.entries(baseline.sourceTestHashes).filter(([file, sha]) => hash(file) !== sha).map(([file]) => file);
const unexpected = changed.filter(file => !allowed.has(file));
const documents = ['README.md', 'ARCHITECTURE.md',
  ...['contextual-agent-review', 'face-photo-retrieval-incident', 'media-request-contract-proposal', 'tools-rag-roadmap']
    .map(name => `docs/architecture/2026-12-14-${name}.md`),
  'docs/architecture/2026-12-15-system-review.md',
  ...['spec', 'plan', 'tasks', 'evaluation', 'verification', 'learning-admission', 'task-context'].map(name => `${dir}/${name}.md`),
  ...(interactionRun ? [`${dir}/interaction-preferences.md`] : []),
];
const docErrors = [];
let links = 0;
for (const file of documents) {
  const text = read(file);
  if (text.includes('\ufffd')) docErrors.push(`${file}: replacement character`);
  if ((text.match(/^```/gm) ?? []).length % 2) docErrors.push(`${file}: unmatched code fence`);
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1].replace(/^<|>$/g, '').split('#')[0];
    if (!target || /^(https?:|mailto:|file:|plugin:)/i.test(target)) continue;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    links++;
    // The report linked by verification.md is emitted synchronously by this run.
    if (!fs.existsSync(resolved) && resolved !== path.resolve(`${dir}/${outputFile}`))
      docErrors.push(`${file}: missing ${target}`);
  }
}
const tasks = [...read(`${dir}/tasks.md`).matchAll(/^- \[([ x])\] \*\*(T\d+)/gm)];
const completed = tasks.filter(t => t[1] === 'x').length;
const testFile = interactionRun ? 'interaction-tests.json' : 'implementation-wave3-tests.json';
const test = JSON.parse(read(`${dir}/${testFile}`));
const report = {
  capturedAt: new Date().toISOString(), baselineFiles: Object.keys(baseline.sourceTestHashes).length,
  changed, unexpected, unchanged: Object.keys(baseline.sourceTestHashes).length - changed.length,
  lockUnchanged: hash('package-lock.json') === baseline.packageLockHash,
  completedTasks: completed, openTasks: tasks.length - completed,
  wave3Hashes: Object.fromEntries(wave3.map(file => [file, hash(file)])),
  newFiles: Object.fromEntries([...Object.keys(previous.newFiles), 'src/ai/learning-admission.ts',
    'tests/learning-admission.test.ts', 'tests/task-context.test.ts',
    ...(interactionRun ? ['tests/interaction-preferences.test.ts'] : [])].map(file => [file, hash(file)])),
  documentation: { files: documents.length, links, errors: docErrors },
  scopedTests: { files: test.testResults.length, passed: test.numPassedTests, failed: test.numFailedTests,
    success: test.success, artifact: testFile },
};
fs.writeFileSync(`${dir}/${outputFile}`, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, wave3Hashes: undefined, newFiles: undefined }, null, 2));
if (unexpected.length || docErrors.length || !report.lockUnchanged || !test.success || tasks.length !== 33
  || new Set(tasks.map(t => t[2])).size !== 33 || completed !== (interactionRun ? 16 : 15)) process.exitCode = 1;
