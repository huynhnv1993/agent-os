import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SandboxFs } from '../src/security/sandbox-fs.js';
import { defaultWorkflow, validateWorkflow } from '../src/workflows/definition.js';
import { runWorkflow } from '../src/workflows/runner.js';
import { WorkflowStore } from '../src/workflows/store.js';

const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0)){if(path.dirname(root)!==path.resolve(os.tmpdir())||!path.basename(root).startsWith('workflow-test-'))throw Error('Invalid fixture');await fs.rm(root,{recursive:true,force:true});}});
async function fixture(){const root=await fs.mkdtemp(path.join(os.tmpdir(),'workflow-test-'));roots.push(root);const sandbox=new SandboxFs(root);await sandbox.ensureRoot();return {sandbox,store:new WorkflowStore(sandbox)};}
const adapters=()=>({retrieve:vi.fn().mockResolvedValue({count:2,context:'[source:1] Test evidence'}),generate:vi.fn().mockResolvedValue('Grounded answer'),action:vi.fn().mockResolvedValue({status:'completed',detail:'complete'})});

describe('editable workflow contract',()=>{
  it('rejects cycles, unreachable nodes and generation without retrieval',()=>{
    const good=defaultWorkflow('bot:-1001','answer');expect(validateWorkflow(good)).toEqual([]);
    const cycle=structuredClone(good);cycle.nodes.find(n=>n.type==='retrieve')!.next=cycle.entry;
    expect(validateWorkflow(cycle).join(' ')).toMatch(/chu trình/);
    const disconnected=structuredClone(good);disconnected.nodes.push({id:'unused',type:'text',config:{text:'unused'},next:'end'});
    expect(validateWorkflow(disconnected).join(' ')).toMatch(/không thể tới/);
    const noEvidence=structuredClone(good);noEvidence.nodes.find(n=>n.id===noEvidence.entry)!.next='answer';
    noEvidence.nodes=noEvidence.nodes.filter(n=>['start','answer','end'].includes(n.id));
    expect(validateWorkflow(noEvidence).join(' ')).toMatch(/nguồn/);
  });
  it('keeps old empty data flows readable without reporting a successful run',async()=>{
    const flow=defaultWorkflow('bot:-1001','data');
    flow.nodes=[{id:'start',type:'start',config:{},next:'end'},{id:'end',type:'end',config:{}}];
    const {store}=await fixture();
    const saved=await store.save(flow.scope,flow.kind,0,flow);
    expect(validateWorkflow(saved.draft,'read')).toEqual([]);
    await expect(runWorkflow(saved.draft,{mode:'simulate',query:''},adapters())).rejects.toThrow(/ít nhất một tác vụ/);
    await expect(store.publish(flow.scope,flow.kind,saved.revision)).rejects.toMatchObject({status:400});
  });
  it('simulates effects and generation while retrieving real evidence',async()=>{
    const io=adapters(),answer=await runWorkflow(defaultWorkflow('bot:-1001','answer'),{mode:'simulate',query:'test evidence'},io);
    expect(io.retrieve).toHaveBeenCalledTimes(1);expect(io.generate).not.toHaveBeenCalled();expect(io.action).not.toHaveBeenCalled();
    expect(answer).toMatchObject({status:'completed',answer:''});expect(answer.trace.find(s=>s.id==='answer')?.status).toBe('simulated');
    const data=await runWorkflow(defaultWorkflow('bot:-1001','data'),{mode:'simulate',query:''},io);
    expect(data.trace.filter(s=>s.status==='simulated').length).toBeGreaterThan(0);expect(io.action).not.toHaveBeenCalled();
  });
  it.each([{count:0,context:''},{count:1,context:'  '}])('stops both simulation and generation without usable excerpts ($count hits)',async evidence=>{
    const flow=defaultWorkflow('bot:-1001','answer');
    flow.nodes=flow.nodes.filter(n=>!['condition','text'].includes(n.type));
    flow.nodes.find(n=>n.type==='retrieve')!.next='answer';
    const io=adapters();
    io.retrieve.mockResolvedValue(evidence);
    for(const mode of ['simulate','answer'] as const) {
      const result=await runWorkflow(flow,{mode,query:'test'},io);
      expect(result).toMatchObject({status:'failed',answer:'',trace:[
        {status:'done'},{status:'done'},{type:'answer',status:'error'},{type:'end',status:'skipped'},
      ]});
    }
    expect(io.generate).not.toHaveBeenCalled();
  });
  it('executes the configured branch and passes settings to the real adapter',async()=>{
    const flow=defaultWorkflow('bot:-1001','answer');flow.nodes.find(n=>n.type==='condition')!.config={minimum:3};
    const io=adapters(),fallback=await runWorkflow(flow,{mode:'answer',query:'test'},io);
    expect(fallback.answer).toContain('Chưa đủ');expect(io.generate).not.toHaveBeenCalled();
    flow.nodes.find(n=>n.type==='condition')!.config={minimum:1};
    flow.nodes.find(n=>n.type==='retrieve')!.config={sources:['bot'],limit:3,maxChars:1200};
    const result=await runWorkflow(flow,{mode:'answer',query:'test'},io);
    expect(result.answer).toBe('Grounded answer');expect(io.retrieve).toHaveBeenLastCalledWith(flow.scope,'test',{sources:['bot'],limit:3,maxChars:1200});
    expect(result.trace.find(s=>s.id==='fallback')?.status).toBe('skipped');
  });
});

describe('workflow versions and optimistic concurrency',()=>{
  it('keeps drafts separate, requires an exact test, pins versions and supports rollback',async()=>{
    const {store}=await fixture(),scope='bot:-1001';let doc=await store.document(scope,'answer');
    doc=await store.save(scope,'answer',doc.revision,doc.draft);
    await expect(store.publish(scope,'answer',doc.revision)).rejects.toMatchObject({status:409});
    const result=await runWorkflow(doc.draft,{mode:'simulate',query:'test'},adapters());
    doc=await store.recordTest(scope,'answer',doc.revision,result);
    doc=await store.publish(scope,'answer',doc.revision);const first=await store.active(scope,'answer');
    const edited=structuredClone(doc.draft);edited.name='Edited draft';doc=await store.save(scope,'answer',doc.revision,edited);
    expect(await store.active(scope,'answer')).toEqual(first);
    await expect(store.publish(scope,'answer',doc.revision)).rejects.toMatchObject({status:409});
    doc=await store.recordTest(scope,'answer',doc.revision,await runWorkflow(doc.draft,{mode:'simulate',query:'test'},adapters()));
    doc=await store.publish(scope,'answer',doc.revision);expect((await store.active(scope,'answer'))?.definition.name).toBe('Edited draft');
    doc=await store.rollback(scope,'answer',doc.revision,first!.version);
    expect(await store.active(scope,'answer')).toEqual(first);expect(doc.versions).toHaveLength(2);
  });
  it('rejects concurrent writers across store instances without losing the winning draft',async()=>{
    const {store,sandbox}=await fixture(),other=new WorkflowStore(sandbox),scope='bot:-1001';
    const base=defaultWorkflow(scope,'data'),a={...base,name:'First'},b={...base,name:'Second'};
    const results=await Promise.allSettled([store.save(scope,'data',0,a),other.save(scope,'data',0,b)]);
    expect(results.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
    expect((await store.document(scope,'data')).revision).toBe(1);
    const loser=results.find(r=>r.status==='rejected') as PromiseRejectedResult;expect(loser.reason.status).toBe(409);
  });
  it('fails closed for invalid scopes and preserves independent group definitions',async()=>{
    const {store}=await fixture();await expect(store.document('../escape','data')).rejects.toMatchObject({status:400});
    await store.save('123:-1001','data',0,defaultWorkflow('123:-1001','data'));
    expect((await store.document('123:-1002','data')).revision).toBe(0);
  });
  it('admits only one concurrent data run per scope across store instances',async()=>{
    const {store,sandbox}=await fixture(),other=new WorkflowStore(sandbox),flow=defaultWorkflow('bot:-1001','data');
    const queued=await Promise.allSettled([store.createRun(flow,'data',1),other.createRun(flow,'data',1)]);
    expect(queued.map(result=>result.status).sort()).toEqual(['fulfilled','rejected']);
    const runs=await store.runs(flow.scope,'data');expect(runs).toHaveLength(1);
    runs[0]!.status='completed';await store.saveRun(runs[0]!);
    expect((await other.createRun(flow,'data',1)).status).toBe('queued');
  });
});
