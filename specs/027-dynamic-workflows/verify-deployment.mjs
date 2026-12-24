import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const {directory}=JSON.parse(fs.readFileSync('specs/027-dynamic-workflows/deployment-current.json','utf8'));
const release=JSON.parse(fs.readFileSync(path.join(directory,'release.json'),'utf8'));
const call=(args)=>{const result=spawnSync('docker',args,{encoding:'utf8'});if(result.status!==0)throw Error(`Docker failed: ${args.slice(0,2).join(' ')}`);return result.stdout;};
const container=JSON.parse(call(['inspect','cuc-suc-bot']))[0];
const mounts=container.Mounts.map(m=>({type:m.Type,source:m.Source,destination:m.Destination,rw:m.RW})).sort((a,b)=>a.destination.localeCompare(b.destination));
if(release.verifiedOriginalMounts){
  const normalize=items=>items.map(item=>({...item,source:item.source.replace(/^([A-Za-z]):[\\/]/,(_,drive)=>`/run/desktop/mnt/host/${drive.toLowerCase()}/`).replaceAll('\\','/')}));
  assert.deepEqual(normalize(mounts),normalize(release.verifiedOriginalMounts),'Mount locations changed');
  mounts.forEach((mount,index)=>{mount.source=release.verifiedOriginalMounts[index].source;});
}
const signature=createHash('sha256').update(JSON.stringify({env:[...container.Config.Env].sort(),mounts,restart:container.HostConfig.RestartPolicy,user:container.Config.User,entry:container.Config.Entrypoint,cmd:container.Config.Cmd})).digest('hex');
assert.equal(container.Image,release.candidateImage,'Candidate image mismatch');
assert.equal(signature,release.configurationHash,'Runtime environment or mounts changed');
assert.equal(container.State.Health.Status,'healthy');assert.equal(container.RestartCount,0);
const script=`const fs=require('fs'),crypto=require('crypto');const files=JSON.parse(process.argv[1]);console.log(JSON.stringify(files.map(file=>({path:file,sha256:crypto.createHash('sha256').update(fs.readFileSync('/app/'+file)).digest('hex')}))));`;
const hashes=JSON.parse(call(['exec','cuc-suc-bot','node','-e',script,JSON.stringify(release.files.map(item=>item.path))]));
assert.deepEqual(hashes,release.files,'Deployed artifacts differ from the staged build');
const worker=JSON.parse(fs.readFileSync('workspace/.bot/maintenance/action-worker.json','utf8'));
const heartbeat=JSON.parse(fs.readFileSync('workspace/.bot/heartbeat.json','utf8'));
const workerAgeMs=Date.now()-Date.parse(worker.at),heartbeatAgeMs=Date.now()-Date.parse(heartbeat.updatedAt);
assert.equal(worker.workflows?.capability,'group-workflows-v1');assert.equal(worker.workflows.model,true);
assert.equal(worker.stopped,false);assert.equal(worker.lastError,null);assert.ok(workerAgeMs>=-5000&&workerAgeMs<30000);assert.ok(heartbeatAgeMs>=-5000&&heartbeatAgeMs<180000);
assert.equal(heartbeat.mtprotoOk,true,'MTProto is not connected');
const log=spawnSync('docker',['logs','--since',container.State.StartedAt,'cuc-suc-bot'],{encoding:'utf8'});
assert.equal(log.status,0);
const output=log.stdout+'\n'+log.stderr;
const failureCodes=['ERR_MODULE_NOT_FOUND','MODULE_NOT_FOUND','SyntaxError','ACTION_WORKER_IO_ERROR','EACCES','EPERM'];
const detected=failureCodes.filter(code=>output.includes(code));assert.deepEqual(detected,[]);
const report={at:new Date().toISOString(),ok:true,image:container.Image,releaseTag:release.releaseTag,rollback:release.rollback,health:container.State.Health.Status,restarts:container.RestartCount,configurationUnchanged:true,mountPathAliasNormalized:Boolean(release.verifiedOriginalMounts),artifactHashesMatched:hashes.length,workerCapability:worker.workflows.capability,modelAdapterReady:worker.workflows.model,workerAgeMs,heartbeatAgeMs,mtprotoConnected:heartbeat.mtprotoOk,startupFailureCodes:detected,productionWorkflowActivated:false,realModelOrTelegramProbe:false};
fs.writeFileSync('specs/027-dynamic-workflows/deployment-check.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
