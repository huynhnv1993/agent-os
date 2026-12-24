import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const folder='specs/041-admin-avatar-loading';
const {directory}=JSON.parse(fs.readFileSync(path.join(folder,'candidate.json'),'utf8'));
const release=JSON.parse(fs.readFileSync(path.join(directory,'release.json'),'utf8'));
const docker=(args,input)=>{
  const result=spawnSync('docker',args,{input,encoding:'utf8',timeout:60000});
  if(result.status!==0)throw Error(result.stderr.slice(-1800)||'Docker check failed');
  return result.stdout.trim();
};
assert.equal(docker(['image','inspect',release.releaseTag,'--format','{{.Id}}']),release.candidateImage);
for(const file of release.files) assert.equal(createHash('sha256').update(fs.readFileSync(file.path)).digest('hex'),file.sha256,file.path);
const probe = [
  fs.readFileSync('specs/037-member-photo-requests/isolated-check.mjs','utf8'),
  fs.readFileSync('specs/038-admin-group-directory/directory-probe.mjs','utf8'),
  fs.readFileSync('specs/039-admin-member-list/member-probe.mjs','utf8')
].join('\n');
const report=JSON.parse(docker(['run','--rm','--network=none','--read-only','--cap-drop=ALL','--no-healthcheck',
 '--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--tmpfs','/app/workspace:ro','--tmpfs','/home/node/.cache:ro','--entrypoint','node','-i',
 release.candidateImage,'--no-warnings','--input-type=module','-',JSON.stringify(release.expectedFiles)],probe));
assert.equal(report.hashes,release.expectedFiles.length);
const running=docker(['inspect','cuc-suc-bot','--format','{{.Image}}']);
const last=docker(['image','inspect','cuc-suc-agent-os:latest','--format','{{.Id}}']);
assert.ok([release.baseImage,release.candidateImage].includes(running));
assert.equal(running,last);
const summary={at:new Date().toISOString(),candidate:release.candidateImage,base:release.baseImage,files:release.files.length,network:'none',fixture:'synthetic',directoryChecks:true,memberChecks:true,...report};
fs.writeFileSync(path.join(folder,'candidate-check.json'),JSON.stringify(summary,null,2)+'\n');
console.log(summary);
