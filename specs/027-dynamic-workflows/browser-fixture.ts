/** Isolated manual browser QA. Run: node --import tsx specs/027-dynamic-workflows/browser-fixture.ts */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SandboxFs } from '../../src/security/sandbox-fs.js';
import { GroupMemoryDb } from '../../src/storage/group-memory-db.js';
import { ConsoleData } from '../../src/admin/console-data.js';
import { createConsoleServer } from '../../src/admin/console-server.js';
import { createWorkflowAdapters } from '../../src/admin/workflows.js';
import { WorkflowStore } from '../../src/workflows/store.js';
import { WorkflowWorker } from '../../src/workflows/worker.js';
import { WORKFLOW_CAPABILITY } from '../../src/workflows/definition.js';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'workflow-browser-'));
const sandbox=new SandboxFs(root);await sandbox.ensureRoot();
const memory=new GroupMemoryDb(sandbox);
await memory.recordInteraction({chatId:-1001,userId:7,speaker:'QA fixture',kind:'qa',question:'checkpoint archive',answer:'QA fixture: save the checkpoint before advancing to the next archive page.'});
memory.closeAll();
const data=new ConsoleData(sandbox,{}),store=new WorkflowStore(sandbox);
const {server}=createConsoleServer(data,path.resolve('src/admin/web'));
const adapters=createWorkflowAdapters(data,{generate:async()=>({text:'QA giả lập: lưu checkpoint trước khi đọc trang tiếp theo. Không gọi model thật.'})});
const worker=new WorkflowWorker(store,'browser-qa-fixture',adapters,async()=>({status:'completed',detail:'QA giả lập: adapter hoàn tất, không thao tác dữ liệu thật.'}));
let ticking=false;
const heartbeat=async()=>{await store.write('.bot/maintenance/action-worker.json',{at:new Date().toISOString(),workflows:{capability:WORKFLOW_CAPABILITY,model:true}});};
await heartbeat();
const timer=setInterval(()=>{if(ticking)return;ticking=true;void heartbeat().then(()=>worker.tick()).catch(()=>console.error('Fixture tick failed')).finally(()=>{ticking=false;});},500);
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const address=server.address();if(!address||typeof address==='string')throw Error('Fixture listener missing');
console.log(JSON.stringify({url:`http://127.0.0.1:${address.port}/`,workspace:root,scope:'bot:-1001',synthetic:true}));
const stop=()=>{clearInterval(timer);server.closeAllConnections();server.close(()=>process.exit(0));};
process.once('SIGINT',stop);process.once('SIGTERM',stop);
// A forgotten QA fixture cannot become a second long-lived owner console.
setTimeout(stop,20*60*1000).unref();
