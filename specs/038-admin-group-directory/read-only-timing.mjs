import { spawnSync } from 'node:child_process';
import { readFileSync,writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const docker = (args, input) => {
  const result = spawnSync('docker',args,{encoding:'utf8',input,timeout:240000});
  if (result.status !== 0) throw Error('Read-only timing check did not finish: '+(result.error?.code || result.status)+' '+(result.stderr||'').match(/(?:ERR_[A-Z_]+|EACCES|EPERM|ENOENT|SQLITE_[A-Z_]+|AssertionError|TypeError|RangeError)/)?.[0]);
  return result.stdout.trim();
};
const folder='specs/038-admin-group-directory';
const live=docker(['inspect','cuc-suc-bot','--format','{{.Image}}']);
const mode=process.argv[2] || 'base';
assert.ok(['base','candidate'].includes(mode));
const image=mode==='base'?live:JSON.parse(readFileSync(folder+'/candidate-check.json','utf8')).candidate;
const target=resolve('workspace');
const allowed=docker(['inspect','cuc-suc-bot','--format','{{range .Config.Env}}{{if or (eq (index (split . "=") 0) "DISABLED_GROUP_IDS") (eq (index (split . "=") 0) "ALLOWED_GROUP_IDS")}}{{println .}}{{end}}{{end}}']);
const settings=Object.fromEntries(allowed.split(/\r?\n/).filter(Boolean).map(pair=>pair.split('=')));
assert.ok(Object.keys(settings).every(key=>['ALLOWED_GROUP_IDS','DISABLED_GROUP_IDS'].includes(key)));
const script=`
import { ConsoleData } from './dist/admin/console-data.js';
import { SandboxFs } from './dist/security/sandbox-fs.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const [config,groupName] = JSON.parse(readFileSync(0,'utf8'));
const sandbox = new SandboxFs('/app/workspace');
const data = new ConsoleData(sandbox,config);
const timing = {};
async function measure(label,get) {
  const start = performance.now();
  const result = await get();
  timing[label] = Math.round(performance.now()-start);
  return result;
}
const result = {timing};
const directory = typeof data.groupDirectory==='function' ? await measure('directoryMs',()=>data.groupDirectory()) : undefined;
const progress = directory ? await measure('bulkProgressMs',()=>data.bulkStatus(undefined,'compact')) : undefined;
const overview = await measure('overviewMs',()=>data.overview());
const chat = await measure('chatGroupsMs',()=>data.chatGroups());
result.groups = overview.groups.length;
result.issues = overview.issues.length;
result.chatGroups = chat.groups.length;
if(directory) {
  assert.deepEqual(directory.groups.map(g=>g.key).sort(),overview.groups.map(g=>g.key).sort());
  result.directoryGroups = directory.groups.length;
  result.directoryIssues = directory.issues.length;
  assert.equal(progress.issues.length,0);
  assert.deepEqual(progress.groups.map(g=>g.key).sort(),overview.groups.slice(0,100).map(g=>g.key).sort());
  result.progressGroups = progress.groups.length;
}
if (groupName) {
  const matches = chat.groups.filter(g=>g.title===groupName);
  assert.equal(matches.length,1);
  const members = await measure('membersMs',()=>data.members(matches[0].key));
  result.memberPage = members.items.length;
  result.scanned = members.scanned;
  result.memberErrors = members.unreadable;
}
console.log(JSON.stringify(result));
`;
const args=['run','--rm','--network=none','--read-only','--no-healthcheck','--cap-drop=ALL','--tmpfs','/tmp:rw,nosuid,nodev,size=64m',
  '--tmpfs','/home/node/.cache:ro','--mount','type=bind,source='+target+',target=/app/workspace,readonly',
  '--entrypoint','node','-i',image,'--no-warnings','--input-type=module','-e',script];
const measurements=JSON.parse(docker(args,JSON.stringify([settings,process.env.QA_PHOTO_GROUP||''])));
const report={at:new Date().toISOString(),image,mode,network:'none',readOnly:true,...measurements};
writeFileSync(folder+'/timing-'+mode+'.json',JSON.stringify(report,null,2)+'\n');
console.log(report);
