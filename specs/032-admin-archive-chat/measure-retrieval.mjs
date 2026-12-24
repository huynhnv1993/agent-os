import { spawnSync } from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';

const image = spawnSync('docker', ['inspect', '--format', '{{.Image}}', 'cuc-suc-bot'], { encoding: 'utf8' }).stdout.trim();
assert.match(image, /^sha256:[a-f0-9]{64}$/);
const policies = ['ALLOWED_GROUP_IDS','DISABLED_GROUP_IDS'].flatMap(key => {
  const res = spawnSync('docker',['exec','cuc-suc-bot','node','-p','process.env.'+key+' || ""'],{encoding:'utf8'});
  assert.equal(res.status,0);
  assert.match(res.stdout.trim(),/^[0-9, -]*$/);
  return ['-e', key+'='+res.stdout.trim()];
});
const probe = `import { SandboxFs } from './dist/security/sandbox-fs.js';
import { ConsoleData } from './dist/admin/console-data.js';
import { ChatEvidence } from './dist/admin/chat-evidence.js';
const data = new ConsoleData(new SandboxFs('/app/workspace'), {
  ALLOWED_GROUP_IDS: process.env.ALLOWED_GROUP_IDS, DISABLED_GROUP_IDS: process.env.DISABLED_GROUP_IDS
});
const start = Date.now();
const reader = new ChatEvidence(data);
const signal = AbortSignal.timeout(120000);
const result = await reader.collect('all', process.argv[1], signal, (done, total) => {
  if (done === 1 || done % 5 === 0 || done === total) console.log({done,total,elapsedMs:Date.now()-start});
});
const validation = Date.now();
const valid = await result.validate();
console.log({groups:result.coverage.length, unreadable:result.coverage.filter(c=>c.note.includes('đã bỏ qua')).length,
selected:result.citations.length, represented:new Set(result.citations.map(c=>c.group)).size, valid, validationMs:Date.now()-validation});
if (!valid || !result.citations.length) process.exitCode = 1;`;
const run = spawnSync('docker', ['run', '--rm', '--network', 'none', '--read-only',
  '--mount', 'type=bind,source='+path.resolve('workspace')+',target=/app/workspace,readonly',
  '--mount', 'type=bind,source='+path.resolve('dist/admin')+',target=/app/dist/admin,readonly',
  ...policies,'--entrypoint','node',image,'--input-type=module','-e',probe,process.argv[2] || 'Tóm tắt nội dung gần đây'],
  { stdio: 'inherit', timeout: 155000 });
process.exitCode = run.status ?? 1;
