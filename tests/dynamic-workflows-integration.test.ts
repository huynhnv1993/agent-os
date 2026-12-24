import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SandboxFs } from '../src/security/sandbox-fs.js';
import { EgressSanitizer } from '../src/security/egress-sanitizer.js';
import { GroupMemoryDb } from '../src/storage/group-memory-db.js';
import { defaultWorkflow, workflowDigest, WORKFLOW_CAPABILITY } from '../src/workflows/definition.js';
import { WorkflowStore } from '../src/workflows/store.js';
import { WorkflowWorker } from '../src/workflows/worker.js';
import { runWorkflow } from '../src/workflows/runner.js';
import { generateWorkflowAnswer } from '../src/workflows/model.js';
import { ConsoleData } from '../src/admin/console-data.js';
import { createConsoleServer } from '../src/admin/console-server.js';
import { WorkflowConsole } from '../src/admin/workflows.js';
import { prepareWorkflowAnswer } from '../src/telegram/workflow-answer.js';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
async function fixture(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'workflow-integration-'));
  cleanup.push(async()=>{if(path.dirname(root)!==path.resolve(os.tmpdir())||!path.basename(root).startsWith('workflow-integration-'))throw Error('Invalid fixture');await fs.rm(root,{recursive:true,force:true});});
  const sandbox=new SandboxFs(root);await sandbox.ensureRoot();const store=new WorkflowStore(sandbox);
  const memory=new GroupMemoryDb(sandbox);await memory.recordInteraction({chatId:-1001,userId:7,speaker:'Fixture',kind:'qa',question:'checkpoint archive',answer:'Persist durable checkpoint archive before advancing'});memory.closeAll();
  return {sandbox,store,data:new ConsoleData(sandbox,{})};
}
const io=()=>({authorize:vi.fn().mockResolvedValue(undefined),retrieve:vi.fn().mockResolvedValue({count:2,context:'[source:1] Fixture'}),generate:vi.fn().mockResolvedValue('Fixture answer')});
async function publish(store:WorkflowStore,kind:'data'|'answer'='data',scope='bot:-1001'){
  const flow=defaultWorkflow(scope,kind);let doc=await store.save(flow.scope,kind,0,flow);
  doc=await store.recordTest(flow.scope,kind,doc.revision,await runWorkflow(flow,{mode:'simulate',query:'checkpoint archive'},io()));
  doc=await store.publish(flow.scope,kind,doc.revision);return (await store.active(flow.scope,kind))!;
}

describe('real worker workflow adapters',()=>{
  it('waits for collection completion, carries progress and never replays a completed step',async()=>{
    const {store}=await fixture(),active=await publish(store,'data','123:-1001');
    const run=await store.createRun(active.definition,'data',active.version);
    const action=vi.fn().mockResolvedValueOnce({status:'running',detail:'waiting',retryAt:Date.now()+100000,progress:{sweepStarted:true,mediaPending:true,messagesProcessed:5,mediaSaved:2}})
      .mockResolvedValue({status:'completed',detail:'complete'});
    const worker=new WorkflowWorker(store,'instance',io(),action);
    await worker.tick();await worker.tick();expect(action).toHaveBeenCalledTimes(1);
    await worker.tick();expect(action).toHaveBeenCalledTimes(1);
    const waiting=await store.getRun(run.id);expect(waiting).toMatchObject({status:'running',current:'pull',trace:[{id:'start',status:'done'},{id:'pull',status:'waiting'}]});
    waiting.retryAt=0;await store.saveRun(waiting);await worker.tick();await worker.tick();await worker.tick();await worker.tick();
    expect(action.mock.calls.map(call=>call[0].action)).toEqual(['pull_all','pull_all','index_rag']);
    expect(action.mock.calls[1][1]).toMatchObject({progress:{messagesProcessed:5,mediaSaved:2}});
    expect((await store.getRun(run.id)).status).toBe('completed');
  });
  it('pins the starting definition even when the active draft is edited',async()=>{
    const {store}=await fixture(),active=await publish(store,'data','123:-1001'),run=await store.createRun(active.definition,'data',active.version);
    const doc=await store.document(active.definition.scope,'data'),draft=structuredClone(doc.draft);draft.nodes.find(n=>n.id==='index')!.type='analyze_members';
    await store.save(active.definition.scope,'data',doc.revision,draft);
    const action=vi.fn().mockResolvedValue({status:'completed',detail:'done'}),worker=new WorkflowWorker(store,'instance',io(),action);
    for(let i=0;i<4;i++)await worker.tick();
    expect(action.mock.calls.map(call=>call[0].action)).toEqual(['pull_all','index_rag']);expect((await store.getRun(run.id)).digest).toBe(active.digest);
  });
  it('honors cancellation during retry backoff and blocks uncertain restart effects',async()=>{
    const {store}=await fixture(),active=await publish(store,'data','123:-1001'),action=vi.fn(),worker=new WorkflowWorker(store,'new-instance',io(),action);
    const cancel=await store.createRun(active.definition,'data',active.version);cancel.retryAt=Date.now()+86400000;await store.saveRun(cancel);await store.cancel(cancel);await worker.tick();
    expect((await store.getRun(cancel.id)).status).toBe('cancelled');
    const interrupted=await store.createRun(active.definition,'data',active.version);interrupted.status='running';interrupted.current='pull';interrupted.executing=true;interrupted.owner='old-instance';await store.saveRun(interrupted);
    await store.cancel(interrupted);await worker.tick();const uncertain=await store.getRun(interrupted.id);
    expect(uncertain.status).toBe('uncertain');expect(uncertain.trace.find(step=>step.id==='pull')?.status).toBe('blocked');expect(action).not.toHaveBeenCalled();
  });
  it('rechecks scope before an adapter and runs model previews without action calls',async()=>{
    const {store}=await fixture(),adapters=io(),action=vi.fn(),worker=new WorkflowWorker(store,'instance',adapters,action);
    const denied=await store.createRun(defaultWorkflow('bot:-1001','data'),'data',null);adapters.authorize.mockRejectedValueOnce(Error('denied'));
    await worker.tick();expect((await store.getRun(denied.id)).status).toBe('failed');expect(action).not.toHaveBeenCalled();
    const preview=await store.createRun(defaultWorkflow('bot:-1001','answer'),'model',null,'private fixture question');
    await worker.tick();const completed=await store.getRun(preview.id);
    expect(completed).toMatchObject({status:'completed',answer:'Fixture answer'});expect(completed.query).toBeUndefined();expect(action).not.toHaveBeenCalled();
    expect(adapters.generate).toHaveBeenCalledTimes(1);expect(JSON.stringify(completed)).not.toContain('private fixture question');
  });
});

describe('guided workflow console', () => {
  const group = '123:-1001', other = '456:-1001', bot = 'bot:-1001';
  const base = '.bot/account-archive/123/groups/m1001';
  const heartbeat = (store:WorkflowStore, capability=WORKFLOW_CAPABILITY) =>
    store.write('.bot/maintenance/action-worker.json',{at:new Date().toISOString(),workflows:{capability,model:true}});
  async function archives(store:WorkflowStore) {
    for (const account of ['123','456']) {
      await store.write('.bot/account-archive/' + account + '/groups/m1001/group.json',
        {chatId:-1001, title:'Fixture ' + account, protected:false});
    }
  }
  it('checks selected sources without creating a test, saving a query or contacting AI', async () => {
    const {data,store}=await fixture();
    await archives(store);
    const model={generate:vi.fn()}, ui=new WorkflowConsole(data,model);
    const signal=new AbortController().signal, query='checkpoint archive';
    const config={sources:['bot','archive'],limit:3,maxChars:500};
    const read=(scope:string,options={})=>ui.inspect({op:'inspect',group:scope,config,query,...options},signal);
    const first=await read(group);
    expect(first.scope).toBe(group);
    expect(first.evidence.sources).toEqual([
      { source:'bot',count:1,status:'searched' },
      { source:'archive',count:0,status:'missing',scanned:0,limited:false },
    ]);
    expect(first.evidence.entries).toMatchObject([{source:'bot',included:true,excerpt:expect.stringContaining('checkpoint')}]);
    const otherResult=await read(other,{config:{...config,sources:['archive']}});
    expect(otherResult.evidence.entries).toEqual([]);
    expect((await read(group,{query:'checkpoint'})).evidence.sources[0]).toMatchObject({status:'keywords',count:0});
    for(const opts of [{query:' '},{query:'x'.repeat(501)},{definition:{}},{config:{...config,sources:[]}},{config:{...config,limit:11}}]){
      await expect(read(group,opts)).rejects.toMatchObject({status:400});
    }
    await expect(read(bot)).rejects.toMatchObject({status:400});
    await expect(read('456:-1002')).rejects.toMatchObject({status:404});
    await store.write(base+'/group.json',{chatId:-1001,protected:true});
    await expect(read(group)).rejects.toMatchObject({status:403});
    expect(await store.runs()).toEqual([]);
    expect(await store.document(group,'answer')).toMatchObject({revision:0,test:null,activeVersion:null});
    expect(model.generate).not.toHaveBeenCalled();
  });

  it('returns only packed excerpts from the actual simulation and keeps source content out of saved receipts',async()=>{
    const {data,store,sandbox}=await fixture();
    const memory=new GroupMemoryDb(sandbox);
    await memory.recordInteraction({chatId:-1001,userId:8,speaker:'QA',kind:'qa',question:'checkpoint archive audit',
      answer:'Stored example content '+'x'.repeat(1600)});
    memory.closeAll();
    const ui=new WorkflowConsole(data);
    const draft=defaultWorkflow(bot,'answer');
    const config={sources:['bot'],limit:4,maxChars:500};
    draft.nodes.find(n=>n.type==='retrieve')!.config={...config};
    const saved=await store.save(bot,'answer',0,draft);
    const read=vi.spyOn(data,'retrieval');
    const {result}=await ui.mutate({op:'test',group:bot,kind:'answer',revision:saved.revision,query:'checkpoint archive'});
    expect(read).toHaveBeenCalledTimes(1);
    const resultData=await read.mock.results[0]!.value;
    const evidence=(result as { searches: Array<{ chars:number;entries:Array<{excerpt:string;included:boolean;shortened:boolean}> }> }).searches[0]!;
    expect(evidence.chars).toBe(resultData.contextPreview.length);
    expect(evidence.chars).toBeLessThanOrEqual(500);
    expect(evidence.entries.length).toBe(2);
    expect(evidence.entries.some(entry=>entry.shortened)).toBe(true);
    for(const entry of evidence.entries){
      if(entry.included)expect(resultData.contextPreview).toContain(entry.excerpt);
      else expect(entry.excerpt).toBe('');
    }
    expect(JSON.stringify([await store.document(bot,'answer'),await store.runs()])).not.toMatch(/checkpoint archive|Stored example content|excerpt|searches/);
    const aborted=new AbortController();aborted.abort();
    await expect(ui.inspect({op:'inspect',group:bot,query:'checkpoint archive',config},aborted.signal)).rejects.toMatchObject({name:'AbortError'});
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('sends all five editable samples through the same validated traversal', async () => {
    const {data,store}=await fixture();
    await archives(store);
    const ui=new WorkflowConsole(data);
    const {templates}=await ui.read(group,'data');
    const adapters=io();
    const results:Record<string,string[]>={};
    for(const {id,definition} of templates) {
      const result=await runWorkflow(definition,{mode:'simulate',query:'fixture'},adapters);
      expect(result.status).toBe('completed');
      results[id]=result.trace.filter(step=>step.status!=='skipped').map(step=>step.type);
    }
    expect(results).toEqual({
      index:['start','index_rag','end'],sync:['start','pull_all','index_rag','end'],
      extract:['start','extract_domains','index_rag','end'],
      link:['start','retrieve','condition','answer','end'],decision:['start','retrieve','condition','answer','end'],
    });
    expect(adapters.retrieve.mock.calls).toEqual([
      [group,'fixture',{sources:['bot','archive'],limit:8,maxChars:4000}],
      [group,'fixture',{sources:['archive'],limit:10,maxChars:4000}],
    ]);
    expect(adapters.generate).not.toHaveBeenCalled();
    expect(await store.runs()).toEqual([]);
  });

  it('uses the edited threshold without reading messages, saving or clearing a publication gate', async () => {
    const {data,store}=await fixture(), model={generate:vi.fn()}, ui=new WorkflowConsole(data,model);
    const read=vi.spyOn(data,'retrieval');
    const {templates}=await ui.read(bot,'answer');
    const flow=templates.find(t=>t.id==='link')!.definition;
    expect(flow.nodes.find(n=>n.type==='retrieve')!.config.sources).toEqual(['bot']);
    flow.nodes.find(n=>n.type==='condition')!.config.minimum=3;
    flow.nodes.find(n=>n.type==='text')!.config.text='Try a different expression';
    const demo=(hits:number|string)=>ui.mutate({op:'example',group:bot,kind:'answer',definition:flow,hits});
    expect((await demo(2)).result).toMatchObject({answer:'Try a different expression',status:'completed'});
    expect((await demo(3)).result).toMatchObject({status:'completed',trace:expect.arrayContaining([expect.objectContaining({type:'answer',status:'simulated'})])});
    expect((await demo('error')).result).toMatchObject({status:'failed',answer:'',trace:expect.arrayContaining([expect.objectContaining({type:'answer',status:'skipped'})])});
    await expect(demo(11)).rejects.toMatchObject({status:400});
    expect(model.generate).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(await store.runs()).toEqual([]);
    expect(await store.document(bot,'answer')).toMatchObject({revision:0,test:null,activeVersion:null});
    await heartbeat(store);
    await expect(ui.mutate({op:'publish',group:bot,kind:'answer',revision:0})).rejects.toMatchObject({status:409});
  });

  it('limits bot-only drafts to available sources and leaves old records readable',async()=>{
    const {data,store}=await fixture(),ui=new WorkflowConsole(data);
    const view=await ui.read(bot,'data');
    expect(view.document.draft.nodes.map(n=>n.type)).toEqual(['start','index_rag','end']);
    const before=await store.createRun(defaultWorkflow(group,'data'),'data',1);
    const legacy={...before,scope:bot,definition:{...before.definition,scope:bot}};
    legacy.digest=workflowDigest(legacy.definition);
    await store.saveRun(legacy);
    expect((await ui.read(bot,'data')).runs[0]?.id).toBe(legacy.id);
    const draft=await store.save(bot,'data',0,legacy.definition);
    await expect(ui.mutate({op:'test',kind:'data',group:bot,revision:draft.revision})).rejects.toThrow(/kho tài khoản/);
    const answer=defaultWorkflow(bot,'answer');
    answer.nodes.find(n=>n.type==='retrieve')!.config.sources=['archive'];
    await expect(ui.mutate({op:'example',kind:'answer',group:bot,definition:answer,hits:1})).rejects.toThrow(/kho bot/);
    expect(await store.runs()).toHaveLength(1);
  });

  it('blocks an unreachable threshold before searching or approving the draft',async()=>{
    const {store,data}=await fixture(),ui=new WorkflowConsole(data),read=vi.spyOn(data,'retrieval');
    const flow=defaultWorkflow(bot,'answer');
    flow.nodes.find(n=>n.type==='retrieve')!.config.limit=2;
    flow.nodes.find(n=>n.type==='condition')!.config.minimum=3;
    const doc=await store.save(bot,'answer',0,flow);
    const params={group:bot,kind:'answer',revision:doc.revision};
    await expect(ui.mutate({...params,op:'test',query:'checkpoint'})).rejects.toThrow(/tối đa 2/);
    await heartbeat(store);
    await expect(ui.mutate({...params,op:'publish'})).rejects.toThrow(/tối đa 2/);
    expect(read).not.toHaveBeenCalled();
    expect(await store.runs()).toEqual([]);
  });

  it('distinguishes missing, partial and potentially stale indexes without inspecting the message corpus',async()=>{
    const {store,sandbox,data}=await fixture();
    await archives(store);
    await sandbox.makeDir(base+'/messages');
    const at='2025-01-02T03:04:05.000Z';
    await store.write(base+'/coverage.json',{at});
    const index='.bot/maintenance/archive-rag/123/m1001/summary.json';
    const summary={version:1,account:'123',chatId:-1001,sources:64,counts:Array(64).fill(1),at,complete:false};
    const status=()=>data.workflowArchive(group);
    expect(await status()).toMatchObject({status:'missing',collectedAt:at,indexedAt:null});
    await store.write(index,summary);
    expect(await status()).toMatchObject({status:'partial',sources:64,indexedAt:at});
    await store.write(index,{...summary,complete:true});
    expect(await status()).toMatchObject({status:'changed'});
    await fs.utimes(await sandbox.resolveSafePath(base+'/messages'),new Date(at),new Date(at));
    expect(await status()).toMatchObject({status:'scanned'});
    await store.write(index,{...summary,account:'456'});
    expect(await status()).toMatchObject({status:'unknown',sources:null});
    expect(await data.workflowArchive(other)).toMatchObject({status:'missing',collectedAt:null});
  });

  it('shares only the group policy and keeps test receipts, previews and actions on their source account',async()=>{
    const {store,data}=await fixture(), ui=new WorkflowConsole(data);
    await archives(store);await heartbeat(store);
    const draft=defaultWorkflow(group,'answer');
    const saved=await store.save(group,'answer',0,draft);
    const receipt=await store.recordTest(group,'answer',saved.revision,await runWorkflow(draft,{mode:'simulate',query:'fixture'},io()));
    const doc=await store.publish(group,'answer',receipt.revision);
    const preview=await store.createRun(draft,'model',null,'sensitive question');
    preview.answer='private preview';await store.saveRun(preview);
    const view=await ui.read(other,'answer');
    expect(view.overview.answer).toMatchObject({version:1,source:group,draftSource:group,last:null,lookup:null});
    expect((await ui.read(group,'data')).overview.answer.lookup).toEqual(draft.nodes.find(n=>n.type==='retrieve')!.config);
    expect(view.runs).toEqual([]);expect(view.document.test).toBeNull();
    expect(JSON.stringify(view)).not.toMatch(/private preview|sensitive question/);
    const parameters={group:other,kind:'answer',revision:doc.revision};
    for(const op of ['preview','test','publish','rollback']) {
      await expect(ui.mutate({...parameters,op,version:1,query:'qa'})).rejects.toMatchObject({status:409});
    }
    await expect(ui.mutate({...parameters,op:'cancel',runId:preview.id})).rejects.toMatchObject({status:403});
    expect(await store.isCancelled(preview.id)).toBe(false);
    expect((await ui.read(group,'answer')).runs[0]).toMatchObject({answer:'private preview'});
    await store.write(base+'/group.json',{chatId:-1001,protected:true});
    await expect(ui.read(group,'answer')).rejects.toMatchObject({status:403});
    await expect(ui.mutate({op:'test',group,kind:'answer',revision:doc.revision,query:'q'})).rejects.toMatchObject({status:403});
  });

  it('separates choosing, running, and the most recent real run, even after a newer simulation',async()=>{
    const {data,store}=await fixture(),ui=new WorkflowConsole(data);
    const active=await publish(store);
    await heartbeat(store,'group-workflows-v1');
    const request={op:'run',group:bot,kind:'data',version:active.version};
    await expect(ui.mutate(request)).rejects.toMatchObject({status:503});
    await heartbeat(store);
    await expect(ui.mutate({...request,version:2})).rejects.toMatchObject({status:409});
    expect(await store.runs()).toEqual([]);
    expect((await ui.read(bot,'data')).canRun).toBe(true);
    await ui.mutate(request);
    const simulation=await store.createRun(active.definition,'simulate',null);
    simulation.status='completed';await store.saveRun(simulation);
    const current=await ui.read(bot,'data');
    expect(current.canRun).toBe(false);
    expect(current.overview.data.last).toMatchObject({version:active.version,status:'queued'});
    expect(current.overview.answer.last).toBeNull();
  });

  it('checks independent questions with tools disabled, no message lookup and no publication receipt',async()=>{
    const {data,store}=await fixture(),generate=vi.fn();
    const read=vi.spyOn(data,'retrieval');
    const ui=new WorkflowConsole(data,{generate});
    const assess=(query:string)=>ui.route({op:'route',group:bot,goal:'Tìm tài liệu',query},new AbortController().signal);
    const result={intent:'task',feedback:'none',assetIds:[],preconditionIds:[],workflowMatch:{route:'lookup',quote:'Tìm tài liệu'}};
    generate.mockResolvedValueOnce({text:JSON.stringify(result)})
      .mockResolvedValueOnce({text:JSON.stringify({...result,recap:{count:15,anchor:'current'}})})
      .mockRejectedValueOnce(new Error('unavailable'));
    expect(await assess('Tìm tài liệu cuộc họp')).toMatchObject({route:'lookup'});
    expect(generate.mock.calls[0][1].context).toMatchObject({phase:'assessment',allowedActions:[]});
    expect(await assess('Tóm tắt 15 tin trước')).toEqual({route:'recap',count:15});
    expect(await assess('Tạo ảnh một con mèo')).toMatchObject({route:'media'});
    expect(await assess('Bạn có ở đây không?')).toMatchObject({route:'uncertain'});
    await expect(assess('a'.repeat(501))).rejects.toMatchObject({status:400});
    expect(generate).toHaveBeenCalledTimes(3);expect(read).not.toHaveBeenCalled();
    expect(await store.runs()).toEqual([]);
    expect((await store.document(bot,'answer')).test).toBeNull();
  });

  it('rejects an invalid model envelope before recording it as a successful answer',async()=>{
    const model={generate:vi.fn().mockResolvedValue({text:'{"reply":"","actions":[{"type":"search_history","query":" "}]}'})};
    await expect(generateWorkflowAnswer(model,new EgressSanitizer(),'question','evidence','instruction')).rejects.toMatchObject({status:409});
  });

  it('stops waiting after cancellation even when a model ignores its signal',async()=>{
    const {data}=await fixture(),controller=new AbortController();
    const generate=vi.fn(async()=>{controller.abort();return new Promise<never>(()=>{});});
    const ui=new WorkflowConsole(data,{generate});
    await expect(ui.route({op:'route',group:bot,goal:'Lookup',query:'Find the document'},controller.signal)).rejects.toMatchObject({status:504});
    expect(generate).toHaveBeenCalledOnce();
  });
});

describe('workflow console HTTP and live answer boundary',()=>{
  it('requires session/origin, blocks old workers and rejects oversized or invalid writes',async()=>{
    const {data,sandbox,store}=await fixture(),{server,bootstrap}=createConsoleServer(data,path.resolve('src/admin/web'));
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cleanup.push(()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();}));
    const address=server.address();if(!address||typeof address==='string')throw Error('listener');const url=`http://127.0.0.1:${address.port}`;
    expect((await fetch(`${url}/api/workflows?group=bot:-1001`)).status).toBe(401);
    const login=await fetch(`${url}/bootstrap/${bootstrap}`,{redirect:'manual'}),cookie=login.headers.get('set-cookie')!.split(';')[0]!;
    const body={op:'save',group:'bot:-1001',kind:'answer',revision:0,definition:defaultWorkflow('bot:-1001','answer')};
    expect((await fetch(`${url}/api/workflows`,{method:'POST',headers:{cookie},body:JSON.stringify(body)})).status).toBe(403);
    const headers={cookie,origin:url,'content-type':'application/json'};
    const inspect=JSON.stringify({op:'inspect',group:'bot:-1001',config:{sources:['bot'],limit:3,maxChars:500},query:'checkpoint archive'});
    expect((await fetch(url+'/api/workflows',{method:'POST',headers:{cookie},body:inspect})).status).toBe(403);
    const inspection=await fetch(url+'/api/workflows',{method:'POST',headers,body:inspect});
    expect(inspection.status).toBe(200);
    expect(inspection.headers.get('cache-control')).toBe('no-store');
    expect(await inspection.json()).toMatchObject({scope:'bot:-1001',evidence:{entries:[{source:'bot',included:true}]}});
    expect(await store.runs()).toEqual([]);
    const response=await fetch(`${url}/api/workflows`,{method:'POST',headers,body:JSON.stringify(body)});expect(response.status).toBe(200);
    let state=(await response.json()).state;expect(state.worker.ready).toBe(false);
    const tested=await fetch(`${url}/api/workflows`,{method:'POST',headers,body:JSON.stringify({op:'test',group:'bot:-1001',kind:'answer',revision:state.document.revision,query:'checkpoint archive'})});
    expect(tested.status).toBe(200);state=(await tested.json()).state;
    const publication={op:'publish',group:'bot:-1001',kind:'answer',revision:state.document.revision};
    expect((await fetch(`${url}/api/workflows`,{method:'POST',headers,body:JSON.stringify(publication)})).status).toBe(503);
    await store.write('.bot/maintenance/action-worker.json',{at:new Date().toISOString(),workflows:{capability:WORKFLOW_CAPABILITY,model:true}});
    expect((await fetch(`${url}/api/workflows`,{method:'POST',headers,body:JSON.stringify(publication)})).status).toBe(200);
    expect((await fetch(`${url}/api/workflows`,{method:'POST',headers,body:'x'.repeat(65537)})).status).toBe(413);
    expect((await fetch(`${url}/api/workflows`,{method:'POST',headers,body:'null'})).status).toBe(400);
    expect(await sandbox.exists('.bot/maintenance/action-requests.jsonl')).toBe(false);
  });
  it('keeps failed simulations unpublishable and confines run cancellation to its group',async()=>{
    const {data,store,sandbox}=await fixture(),console=new WorkflowConsole(data);
    const saved=await console.mutate({op:'save',group:'bot:-1001',kind:'data',revision:0,definition:defaultWorkflow('bot:-1001','data')});
    expect(saved.state.document.revision).toBe(1);
    const foreign=await store.createRun(defaultWorkflow('bot:-1002','data'),'data',null);
    await expect(console.mutate({op:'cancel',group:'bot:-1001',kind:'data',runId:foreign.id})).rejects.toMatchObject({status:403});
    const denied=new WorkflowConsole(new ConsoleData(sandbox,{DISABLED_GROUP_IDS:'-1001'}));
    await expect(denied.read('bot:-1001','data')).rejects.toMatchObject({status:403});
    const answer=await console.mutate({op:'save',group:'bot:-1001',kind:'answer',revision:0,definition:defaultWorkflow('bot:-1001','answer')});
    vi.spyOn(data,'retrieval').mockRejectedValueOnce(Error('fixture source unavailable'));
    const tested=await console.mutate({op:'test',group:'bot:-1001',kind:'answer',revision:answer.state.document.revision,query:'checkpoint archive'});
    expect(tested.state.document.test?.status).toBe('failed');
    await store.write('.bot/maintenance/action-worker.json',{at:new Date().toISOString(),workflows:{capability:WORKFLOW_CAPABILITY,model:true}});
    await expect(console.mutate({op:'publish',group:'bot:-1001',kind:'answer',revision:tested.state.document.revision})).rejects.toMatchObject({status:409});
  });
  it('uses the published answer configuration and records delivery separately',async()=>{
    const {sandbox,store}=await fixture();expect(await prepareWorkflowAnswer({sandbox,chatId:-1001,query:'checkpoint archive',config:{allowedGroupIds:new Set(),disabledGroupIds:new Set()} as never,ai:{generate:vi.fn()},sanitizer:new EgressSanitizer()})).toBeNull();
    await publish(store,'answer');const model={generate:vi.fn().mockResolvedValue({text:'Answer with [source:1]'})};
    const result=await prepareWorkflowAnswer({sandbox,chatId:-1001,query:'checkpoint archive',config:{allowedGroupIds:new Set(),disabledGroupIds:new Set()} as never,ai:model,sanitizer:new EgressSanitizer()});
    expect(result?.answer).toBe('Answer with [source:1]');expect(model.generate.mock.calls[0][1].context.allowedActions).toEqual([]);
    expect((await store.runs())[0].detail).toContain('chưa xác nhận');await result!.finish(true);expect((await store.runs())[0].detail).toContain('biên nhận');
    expect((await store.runs())[0].answer).toBeUndefined();
  });
  it('rejects model action envelopes and does not leak configured secrets into model messages',async()=>{
    const model={generate:vi.fn().mockResolvedValue({text:JSON.stringify({reply:'done',actions:[{type:'add_memory',content:'unsafe'}]})})};
    const sanitizer=new EgressSanitizer({secrets:[{value:'fixture-sensitive-value',placeholder:'[REDACTED]'}]});
    await expect(generateWorkflowAnswer(model,sanitizer,'fixture-sensitive-value','source fixture-sensitive-value','instruction')).rejects.toMatchObject({status:409});
    expect(JSON.stringify(model.generate.mock.calls[0])).not.toContain('fixture-sensitive-value');
    model.generate.mockResolvedValueOnce({text:'   '});
    await expect(generateWorkflowAnswer(model,sanitizer,'question','evidence','instruction')).rejects.toMatchObject({status:502});
  });
});
