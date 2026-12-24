import { spawnSync } from 'node:child_process';
import { readFileSync,writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const docker = (args, input) => {
  const result = spawnSync('docker',args,{encoding:'utf8',input,timeout:240000});
  if (result.status !== 0) throw Error('Read-only timing check did not finish: '+(result.error?.code || result.status)+' '+(result.stderr||'').match(/(?:ERR_[A-Z_]+|EACCES|EPERM|ENOENT|SQLITE_[A-Z_]+|AssertionError|TypeError|RangeError)/)?.[0]);
  return result.stdout.trim();
};
const folder='specs/041-admin-avatar-loading';
const live=docker(['inspect','cuc-suc-bot','--format','{{.Image}}']);
const mode=process.argv[2] || 'candidate';
assert.ok(['base','candidate'].includes(mode));
const image=mode==='base'?live:JSON.parse(readFileSync(folder+'/candidate-check.json','utf8')).candidate;
if(!process.env.QA_PHOTO_GROUP) throw Error('Provide a single group name in QA_PHOTO_GROUP');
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
const groups = directory || await measure('directoryMs',()=>data.chatGroups());
const matches = groups.groups.filter(g=>g.title===groupName);
assert.equal(matches.length,1);
const key = matches[0].key;
const messages = await measure('messagesMs',()=>data.messages(key,Number.MAX_SAFE_INTEGER,''));
assert.ok(messages.items.length>0);
await measure('mediaMs',()=>data.media(key,''));
const recent = directory ? await measure('previewMs',()=>data.members(key,0,{preview:true})) : null;
const page = await measure('pageMs',()=>data.members(key));
Object.assign(result,{groups:groups.groups.length,pageCount:page.items.length,scanned:page.scanned,unreadable:page.unreadable,limited:page.limited});
assert.ok(page.items.length>0);
if (recent) {
  assert.equal(recent.preview,true);
  assert.equal(recent.scanned,64);
  assert.equal(recent.next,null);
  assert.ok(recent.items.length>0);
  assert.ok(recent.items.every(m=>m.archive?.messageId && m.archive.count>0));
  assert.equal('preview' in page,false);
  const counts=new Map(page.items.map(m=>[m.userId,m.archive?.count ?? 0]));
  assert.ok(recent.items.every(m=>counts.has(m.userId)?counts.get(m.userId)>=m.archive.count:page.next && m.userId>page.next));
  Object.assign(result,{previewCount:recent.items.length,previewScanned:recent.scanned,previewUnreadable:recent.unreadable,countsConsistent:true});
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
