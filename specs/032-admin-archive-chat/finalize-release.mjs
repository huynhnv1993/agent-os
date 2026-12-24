import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const call=args=>{const r=spawnSync('docker',args,{encoding:'utf8'});assert.equal(r.status,0,`Docker ${args[0]} failed`);return r.stdout;};
const {directory}=JSON.parse(fs.readFileSync('specs/032-admin-archive-chat/deployment-current.json','utf8'));
const release=JSON.parse(fs.readFileSync(path.join(directory,'release.json'),'utf8'));
const current=JSON.parse(call(['inspect','cuc-suc-bot']))[0];
assert.equal(current.Image,release.candidateImage);assert.equal(current.State.Health.Status,'healthy');
fs.writeFileSync(path.join(directory,'intermediate-release.json'),JSON.stringify(release,null,2));
const modules=['index','admin/console-data','admin/console-server','admin/chat','admin/chat-evidence','admin/archive-rag','admin/archive-extraction','ai/cli-provider'];
const files=[...modules.flatMap(m=>[`dist/${m}.js`,`dist/${m}.js.map`]),...['app.js','index.html','chat.js','chat.css'].map(f=>'src/admin/web/'+f)];
const hashes=files.map(file=>{
 const target=path.join(release.context,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(file,target);
 if(file.endsWith('.js')&&(file.includes('/archive-rag.')||file.includes('/archive-extraction.'))){
  const baseline=path.join(directory,'baseline',file);fs.mkdirSync(path.dirname(baseline),{recursive:true});call(['cp',`cuc-suc-bot:/app/${file}`,baseline]);
 }
 return {path:file,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')};
});
release.originalBaseImage??=release.baseImage;release.baseImage=current.Image;release.oldContainerId=current.Id;release.oldHostname=current.Config.Hostname;
release.files=hashes;release.expectedFiles=[...new Map([...release.expectedFiles,...hashes].map(f=>[f.path,f])).values()];
fs.writeFileSync(path.join(directory,'release.json'),JSON.stringify(release,null,2));
console.log(JSON.stringify({context:release.context,releaseTag:release.releaseTag,files:files.length}));
