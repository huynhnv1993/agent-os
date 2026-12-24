import { describe, expect, it } from "vitest";
import { buildTaskMonitor, type TaskMonitorContext } from "../src/admin/task-monitor.js";
import { renderTaskSnapshot } from "../src/admin/web/task-center.js";

const now=Date.parse("2026-12-15T15:00:00Z");
const at=(seconds=0)=>new Date(now-seconds*1000).toISOString();
const req=(id:string,extra={})=>({id,group:"91:-1001",account:"91",chatId:-1001,action:"pull_all",startedAt:at(300),...extra});
const res=(id:string,extra={})=>({id,version:2,status:"running",updatedAt:at(60),detail:"Receipt",...extra});
const context:TaskMonitorContext={groups:[{key:"91:-1001",chatId:-1001,title:"First"}],allowed:id=>id===-1001,
  labels:{pull_all:"Pull",index_rag:"RAG",analyze_members:"Members",extract_domains:"Extract",analyze_archive_member:"Profile"}};
const worker={version:2,at:at(2),stopped:false,activeJob:"j0"};
const run=(requests:unknown[],results:unknown[]=[],heartbeat:unknown=worker,query={})=>buildTaskMonitor({requests,results,worker:heartbeat,now},context,query);

describe("task monitor evidence",()=>{
  it("counts all requests beyond the group history cap, deduplicates IDs and enforces group policy",()=>{
    const requests=Array.from({length:35},(_,i)=>req(`j${i}`));
    requests.push(req("j0"),req("hidden",{group:"91:-2000",chatId:-2000}));
    const result=run(requests,[res("j0"),res("j1",{status:"completed"}),res("j2",{status:"failed"}),res("j3"),res("j4",{retryAt:now+60000})]);
    expect({total:result.total,counts:result.counts,active:result.active?.id}).toEqual({total:35,
      counts:{active:1,queued:30,waiting:1,retrying:1,worker_unavailable:0,completed:1,failed:1},active:"j0"});
    expect(JSON.stringify(result)).not.toContain("hidden");
  });
  it("never mistakes stale, stopped, errored, incompatible or future heartbeats for execution",()=>{
    for(const bad of [null,{...worker,at:at(31)},{...worker,stopped:true},{...worker,version:1},{...worker,at:at(-60)},{...worker,lastError:"ACTION_WORKER_IO_ERROR"}]){
      const result=run([req("j0")],[res("j0")],bad);
      expect({active:result.active,phase:result.items[0]?.phase,attention:result.attention}).toEqual({active:null,phase:"worker_unavailable",attention:1});
    }
    expect(run([req("j0")],[res("j0",{status:"completed"})]).items[0]).toMatchObject({phase:"completed",attention:false});
  });
  it("distinguishes new counters from copied progress and warns about old active receipts",()=>{
    const progress={messagesProcessed:10,mediaSaved:2,sweepStarted:true,mediaPending:true};
    const result=run([req("j0")],[res("j0",{updatedAt:at(290)}),res("j0",{updatedAt:at(260),progress}),res("j0",{updatedAt:at(180),progress})]);
    expect(result.items[0]).toMatchObject({lastProgressAt:at(260),updatedAt:at(180),firstStartedAt:at(290),elapsedMs:290000,receipts:3,attention:true});
    expect(run([req("j0")],[res("j0",{status:"completed"})]).items[0]?.firstStartedAt).toBeNull();
    expect(run([req("j1")]).items[0]).toMatchObject({firstStartedAt:null,elapsedMs:null,lastProgressAt:null});
  });
  it("keeps global counts stable across filtering and pagination",()=>{
    const requests=Array.from({length:65},(_,i)=>req(`j${i}`,{startedAt:at(i),...(i%2?{action:"index_rag"}:{})}));
    const first=run(requests),second=run(requests,[],worker,{offset:50}),filtered=run(requests,[],worker,{action:"index_rag",q:"First"});
    expect([first.total,first.items.length,first.nextOffset,second.items.length,second.nextOffset,filtered.total,filtered.matched]).toEqual([65,50,50,15,null,65,32]);
    expect(new Set([...first.items,...second.items].map(j=>j.id)).size).toBe(65);
    expect(filtered.counts).toEqual(first.counts);
  });
  it("matches worker priority without assigning a place to deferred retries",()=>{
    const result=run([req("pull"),req("profile",{action:"analyze_archive_member",userId:7,startedAt:at(10)}),req("retry")],
      [res("retry",{retryAt:now+60000})],{...worker,activeJob:null});
    expect(Object.fromEntries(result.items.map(j=>[j.id,j.queuePosition]))).toEqual({profile:1,pull:2,retry:null});
  });
  it("does not trust legacy receipts or malformed scopes",()=>{
    const result=run([req("legacy"),req("bad",{account:"92"}),{...req("invalid"),startedAt:"not-a-date"}],
      [res("legacy",{version:1,status:"completed",trace:[{id:"save",status:"done",count:1,detail:"Old"}]})]);
    expect({total:result.total,invalid:result.invalidRecords,phase:result.items[0]?.phase,trace:result.items[0]?.trace}).toEqual({total:1,invalid:2,phase:"failed",trace:[]});
  });
  it("keeps legacy terminal receipts without updatedAt out of the live queue",()=>{
    const old={id:"legacy",status:"completed",finishedAt:at(200),detail:"Only scheduled by an early worker"};
    const result=run([req("legacy"),req("pending")],[old],{...worker,activeJob:null});
    expect({invalid:result.invalidRecords,counts:result.counts}).toEqual({invalid:0,
      counts:{active:0,queued:1,waiting:0,retrying:0,worker_unavailable:0,completed:0,failed:1}});
    expect(result.items.find(j=>j.id==="legacy")).toMatchObject({phase:"failed",updatedAt:at(200),queuePosition:null});
    expect(old).not.toHaveProperty("updatedAt");
  });
  it("shows alternating queue positions after a completed analysis pass",()=>{
    const result=run([req("done",{action:"index_rag"}),req("p1"),req("p2"),req("a1",{action:"extract_domains"}),req("a2",{action:"index_rag"})],
      [res("done",{status:"completed"})],{...worker,activeJob:null,scheduling:"alternating-passes-v1"});
    expect(Object.fromEntries(result.items.map(j=>[j.id,j.queuePosition]))).toEqual({done:null,p1:1,a1:2,p2:3,a2:4});
  });
  it("renders evidence with escaped text and no invented progress percentage",()=>{
    const data=run([req("j0")],[res("j0",{updatedAt:at(180),detail:'<img src=x onerror="bad">'})]);
    const html=renderTaskSnapshot(data);
    expect(html.summary).toContain("Hơn 2 phút chưa có biên nhận mới");
    expect(html.list).toContain("&lt;img");expect(html.list).not.toContain("<img");
    expect(html.summary).not.toContain("<progress");
  });
});
