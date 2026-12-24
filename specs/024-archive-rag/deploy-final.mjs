import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import dotenv from 'dotenv';

// Apply the approved owner archive retrieval slice. Preserve policy, checkpoints and archived content.
if (!process.argv.includes('--apply')) throw new Error('Explicit --apply is required');
const root = process.cwd();
const workspace = fs.realpathSync(path.join(root, 'workspace'));
const docker = args => execFileSync('docker', args, {cwd: root, encoding:'utf8', timeout:240000, windowsHide:true, stdio:['ignore','pipe','pipe']});
const inspect = name => JSON.parse(docker(['inspect', name]))[0];
const old = inspect('cuc-suc-bot');
if (old.Image !== 'sha256:e47657f7a5efbbf80d9350423e9c45b157099ce2bbd3773c196cd9743f8f6f4f' || !old.State.Running) throw new Error('Runtime changed; inspect before recovery');
const candidate = JSON.parse(docker(['image','inspect','cuc-suc-agent-os:spec024']))[0].Id;
const verified = JSON.parse(fs.readFileSync(path.join(root,'specs/024-archive-rag/runtime-verification.json'),'utf8'));
if (candidate === old.Image || candidate !== verified.candidate || verified.matchedFiles !== 9 || verified.imports !== 4) throw new Error('Candidate missing or unverified');
const envFile = path.join(root,'.env.docker');
const envBytes = fs.readFileSync(envFile);
const config = dotenv.parse(envBytes);
const currentEnv = Object.fromEntries(old.Config.Env.map(e => {const p=e.indexOf('=');return [e.slice(0,p),e.slice(p+1)];}));
for (const [key,value] of Object.entries(config)) if (currentEnv[key] !== value) throw new Error(`Environment drift in ${key}`);
if ((config.DISABLED_GROUP_IDS||'').split(',').includes('-1005900104310') || config.MTPROTO_ENABLED !== 'true' || config.ACCOUNT_ARCHIVE_ENABLED !== 'true') throw new Error('Enabled-group / collector precondition failed');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stamp = new Date().toISOString().replace(/[:.]/g,'-');
const backup = path.join(workspace,'.deployment-backups',`spec024-${stamp}`);
const inside = target => {
  const resolved=path.resolve(target); const relative=path.relative(workspace,resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Containment failed');
  return resolved;
};
inside(backup); fs.mkdirSync(backup,{recursive:true});
fs.writeFileSync(path.join(backup,'environment.backup'),envBytes,{flag:'wx',mode:0o600});
const reportFile=path.join(root,'specs/024-archive-rag/deployment-final.json');
const report={startedAt:new Date().toISOString(),oldImage:old.Image,candidate,groupRemainsActive:true,envHash:hash(envBytes),backup:path.relative(root,backup),stage:'prepared',backedUp:0};
const save=()=>fs.writeFileSync(reportFile,JSON.stringify(report,null,2));
const source=old.Mounts.find(m=>m.Destination==='/app/workspace')?.Source;
function verifyNoOtherWriter() {
  const ids=docker(['ps','-q']).trim().split(/\s+/).filter(Boolean);
  if (ids.length) {
    const containers=JSON.parse(docker(['inspect',...ids]));
    if (containers.some(c=>c.Mounts.some(m=>m.Source===source&&m.RW))) throw new Error('A running container still shares the workspace');
  }
  const cmd = `@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and ($_.CommandLine.Replace([char]92,[char]47) -match 'nifty-rutherford.*(dist/index[.]js|observe-only|src/index[.]ts)' -or $_.CommandLine.Replace([char]92,[char]47) -match '[ "](dist/index[.]js|dist/scripts/observe-only[.]js|src/index[.]ts)([ "]|$)') } | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress`;
  const hosts=execFileSync('powershell',['-NoProfile','-Command',cmd],{encoding:'utf8',windowsHide:true}).trim();
  if (hosts && hosts!=='[]') throw new Error('A host collector may be running');
}
function copy(relative) {
  const sourceFile=inside(path.join(workspace,relative));
  if (!fs.existsSync(sourceFile)) return;
  const real=fs.realpathSync(sourceFile); inside(real);
  const dest=inside(path.join(backup,relative));fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.copyFileSync(real,dest,fs.constants.COPYFILE_EXCL);report.backedUp++;
}
function backupTree(relative, filter) {
  const directory=inside(path.join(workspace,relative)); if (!fs.existsSync(directory)) return;
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})) {
    if(entry.isSymbolicLink()) throw new Error('Unexpected backup symlink');
    const child=path.join(relative,entry.name);
    if(entry.isDirectory()) backupTree(child,filter); else if(filter(entry.name)) copy(child);
  }
}
const override=path.join(backup,'runtime.compose.json');
const compose=['compose','--project-name',old.Config.Labels['com.docker.compose.project'],'-f',path.join(root,'docker-compose.yml'),'-f',override];
const writeOverride=image=>fs.writeFileSync(override,JSON.stringify({services:{bot:{image,stop_grace_period:'180s'}}}));
const rollbackTag=`cuc-suc-agent-os:rollback-before-spec024-${stamp.toLowerCase()}`;
const rollbackProof=JSON.parse(fs.readFileSync(path.join(root,'specs/024-archive-rag/rollback-verification.json'),'utf8'));
if(rollbackProof.matchedFiles!==9)throw new Error('Rollback not verified');
const rollbackSource=rollbackProof.image;
docker(['tag',rollbackSource,rollbackTag]);report.rollbackImage=rollbackTag;save();
let stopped=false;
try {
  docker(['stop','--time','180','cuc-suc-bot']); stopped=true;
  if(inspect('cuc-suc-bot').State.Running) throw new Error('Bot did not stop');
  verifyNoOtherWriter(); report.stage='stopped';save();
  backupTree('.bot/maintenance',()=>true);
  backupTree('.bot/groups',name=>/\.sqlite(?:-wal|-shm)?$/.test(name));
  copy('.bot/consolidation-state.json');
  const archives=path.join(workspace,'.bot/account-archive');
  for(const account of fs.readdirSync(archives).filter(n=>/^\d+$/.test(n))) {
    const base=path.join('.bot/account-archive',account);
    for(const name of ['status.json','writer.lock']) copy(path.join(base,name));
    const groups=path.join(workspace,base,'groups'); if(!fs.existsSync(groups))continue;
    for(const group of fs.readdirSync(groups).filter(n=>/^m\d+$/.test(n))) {
      const rel=path.join(base,'groups',group);
      for(const name of ['checkpoint.json','coverage.json','group.json','error.json']) copy(path.join(rel,name));
      backupTree(path.join(rel,'media-jobs'),()=>true);
    }
  }
  if(hash(fs.readFileSync(envFile))!==report.envHash) throw new Error('Environment changed during recovery');
  const lock=inside(path.join(workspace,'.bot/account-archive/100000001/writer.lock'));
  if(fs.existsSync(lock)) {
    inside(fs.realpathSync(lock));
    const owner=JSON.parse(fs.readFileSync(lock,'utf8'));
    if(owner.host!==old.Id.slice(0,12) || owner.pid!==7) throw new Error('Writer lock changed; do not quarantine');
    verifyNoOtherWriter();
    const quarantine=inside(path.join(path.dirname(lock),`writer.lock.quarantined-${stamp}`));
    fs.renameSync(lock,quarantine);report.quarantinedLock=path.relative(workspace,quarantine);
  }
  report.stage='backed-up-and-quarantined';save();
  writeOverride(candidate);
  docker([...compose,'up','-d','--no-deps','--no-build','--pull','never','--force-recreate','bot']);
  const deployed=inspect('cuc-suc-bot');
  if(!deployed.State.Running||deployed.Image!==candidate)throw new Error('Candidate failed to start');
  report.stage='started';report.deployedAt=new Date().toISOString();save();
  console.log(JSON.stringify({stage:report.stage,candidate,backedUp:report.backedUp,groupRemainsActive:true}));
} catch(error) {
  report.failure=error instanceof Error?error.message:'RECOVERY_FAILED';
  if(stopped) {
    try { docker(['stop','--time','180','cuc-suc-bot']);writeOverride(rollbackSource);docker([...compose,'up','-d','--no-deps','--no-build','--pull','never','--force-recreate','bot']);report.stage='rolled-back'; }
    catch { report.stage='rollback-needs-attention'; }
  }
  save(); console.error(JSON.stringify({stage:report.stage,error:report.failure}));process.exitCode=1;
}
