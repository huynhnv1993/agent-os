import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const { directory } = JSON.parse(fs.readFileSync('specs/032-admin-archive-chat/deployment-current.json','utf8'));
const release = JSON.parse(fs.readFileSync(path.join(directory,'release.json'),'utf8'));
const probe = `import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {SandboxFs} from './dist/security/sandbox-fs.js';
import {AccountArchiveStore} from './dist/storage/account-archive-store.js';
import {ConsoleData} from './dist/admin/console-data.js';
import {ChatEvidence} from './dist/admin/chat-evidence.js';
import {AdminChat} from './dist/admin/chat.js';
import {EgressSanitizer} from './dist/security/egress-sanitizer.js';
import {CliModelProvider} from './dist/ai/cli-provider.js';
import {createConsoleServer} from './dist/admin/console-server.js';
import {renderChatTurn} from './src/admin/web/chat.js';
assert.equal(typeof createConsoleServer,'function');
assert.ok(!renderChatTurn({question:'<img src=x>'}).includes('<img'));
const sandbox=new SandboxFs('/tmp/admin-chat-probe');await sandbox.ensureRoot();
const store=new AccountArchiveStore(sandbox,'91',0);
for(const chatId of [-1001,-1002]){
 await store.write(store.group(chatId)+'/group.json',{chatId,title:'Fixture',protected:false});
 await store.saveMessage({chatId,messageId:10,text:'Checkpoint stored after confirmation',date:'2026-12-16',outgoing:false,raw:{}});
}
const data=new ConsoleData(sandbox,{}),reader=new ChatEvidence(data);
const all=await reader.collect('all','checkpoint',new AbortController().signal,()=>{});
assert.equal(all.citations.length,2);assert.equal(await all.validate(),true);
let modelCalls=0;
const chat=new AdminChat(reader,{generate:async(prompt,options)=>{modelCalls++;assert.deepEqual(options.context.allowedActions,[]);assert.equal(options.context.phase,'final');return {text:'Checkpoint stored [S1].'};}},new EgressSanitizer());
const request={scope:'91:-1001',question:'checkpoint',conversation:randomUUID(),requestId:randomUUID()};
const first=chat.start(request);assert.deepEqual(chat.start(request),first);
let result;
for(let i=0;i<400;i++){result=await chat.read(first.id);if(['completed','failed'].includes(result.status))break;await new Promise(resolve=>setTimeout(resolve,25));}
assert.equal(result.status,'completed');assert.equal(modelCalls,1);assert.equal(await sandbox.exists('.bot/maintenance/action-requests.jsonl'),false);
await store.markDeleted(-1001,[10]);assert.equal((await chat.read(first.id)).status,'failed');
const provider=Object.create(CliModelProvider.prototype);provider.options={provider:'agy'};
assert.equal(provider.hasReadOnlyModel,false);await assert.rejects(()=>provider.generateReadOnly('probe',{messages:[]}),/text API/);
chat.close();console.log(JSON.stringify({ok:true,groups:2,deduplication:true,sourceRevocation:true,textOnlyProvider:true,network:'none'}));`;
for (const args of [['--check','/app/dist/index.js'],['--input-type=module','-e',probe]]) {
  const result=spawnSync('docker',['run','--rm','--network','none','--read-only','--tmpfs','/tmp:rw,size=32m,mode=1777','--entrypoint','node',release.candidateImage,...args],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  if(result.stdout)console.log(result.stdout.trim());
}
