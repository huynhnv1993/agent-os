import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AccountArchiveStore } from "../src/storage/account-archive-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { ArchiveMemberProfiles } from "../src/admin/archive-member-profile.js";
import { ConsoleData } from "../src/admin/console-data.js";
import { MemberIdentityReader } from "../src/admin/member-identity.js";
import { readActionLog, startAdminActionWorker, type ActionRequestRecord } from "../src/admin/action-worker.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async()=>{ for(const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const quote = "Vui lòng giải thích ngắn gọn các bước kiểm thử chức năng đồng bộ tin nhắn.";
const request: ActionRequestRecord = { id:"profile-test",group:"91:-1001",account:"91",chatId:-1001,userId:7,
  action:"analyze_archive_member",label:"Profile",startedAt:"2026-12-15" };
async function fixture(count=3) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"admin-profile-"));
  cleanups.push(async()=>{if(path.dirname(root)!==path.resolve(os.tmpdir())||!path.basename(root).startsWith("admin-profile-"))throw new Error("Invalid fixture");await fs.rm(root,{recursive:true,force:true});});
  const sandbox=new SandboxFs(root);await sandbox.ensureRoot();const store=new AccountArchiveStore(sandbox,"91",0);
  await store.write(`${store.group(-1001)}/group.json`,{chatId:-1001,title:"Fixture",protected:false});
  const message=(id:number,user="7",text=quote)=>({chatId:-1001,messageId:id,senderId:user,text,date:"2026-12-15",outgoing:false,raw:{}});
  for(let id=1;id<=count;id++)await store.saveMessage(message(id));
  await store.saveMessage(message(99,"8","Only another member wrote this text"));
  const ai={generate:vi.fn().mockResolvedValue({text:JSON.stringify({observations:[{kind:"length",text:"Đề nghị trả lời ngắn gọn",evidence:[{id:1,quote}]}]})})};
  const service=new ArchiveMemberProfiles(sandbox,()=>true,ai);
  const data=new ConsoleData(sandbox,{});const memory=new GroupMemoryDb(sandbox);cleanups.push(async()=>memory.closeAll());
  return {root,sandbox,store,message,ai,service,data,memory};
}
describe("isolated archive member profiles",()=>{
  it("shows verified recent senders before loading derived profile evidence, then validates that evidence",async()=>{
    const {store,service,data,message}=await fixture();
    await service.execute(request);
    for(let id=4;id<=65;id++) await store.saveMessage(message(id,"8"));
    const profiles=vi.spyOn(ArchiveMemberProfiles.prototype,"get");
    try {
      const preview=await data.members(request.group,0,{preview:true});
      expect(preview).toMatchObject({preview:true,items:[{userId:7,archive:{messageId:3}},{userId:8}]});
      expect(profiles).not.toHaveBeenCalled();
      const full=await data.members(request.group);
      expect(full.items[0]).toMatchObject({userId:7,totalAnalyzed:3,profile:{communicationStyle:{preferredLength:"Đề nghị trả lời ngắn gọn"}}});
      await store.markDeleted(-1001,[1]);
      expect((await data.members(request.group)).items[0]?.profile).toBeNull();
    } finally { profiles.mockRestore(); }
  },15000);
  it("fills only missing evidenced branches and deduplicates repeated cross-group requests",async()=>{
    const {sandbox,store,service,memory,message}=await fixture();
    await service.execute(request);
    for(const [chatId,senderId] of [[-1002,"7"],[-1003,"8"],[-1004,"7"],[-1005,"7"],[-1006,"7"]] as const){
      await store.write(`${store.group(chatId)}/group.json`,{chatId,title:`Fixture ${chatId}`,protected:chatId===-1005});
      await store.saveMessage({...message(1,senderId),chatId});
    }
    await memory.setMemberOptOut(-1006,7,"Member",true);
    const data=new ConsoleData(sandbox,{DISABLED_GROUP_IDS:"-1004"});
    const worker=startAdminActionWorker({sandbox,onAction:req=>service.execute(req)},100000);
    try {
      await worker.runOnce();
      const [first,second]=await Promise.all([data.triggerMissingMemberProfiles(request.group,7),data.triggerMissingMemberProfiles(request.group,7)]);
      const states=first.results.map(r=>({group:r.group,status:r.status}));
      expect(states).toEqual([{group:"91:-1001",status:"skipped"},{group:"91:-1002",status:"queued"}]);
      expect(second.results).toEqual(first.results);
      expect(await readActionLog(sandbox,"requests")).toMatchObject([{group:"91:-1002",userId:7,action:"analyze_archive_member"}]);
      expect(await readActionLog(sandbox,"requests")).toHaveLength(1);
    } finally {await worker.stop();}
  });
  it("dispatches a member-specific job, saves evidence and does not fabricate bot conversations or RAG",async()=>{
    const {sandbox,service,data,ai}=await fixture();
    const worker=startAdminActionWorker({sandbox,onAction:req=>service.execute(req)},100000);
    await worker.runOnce();await data.triggerAction(request.group,request.action,7);await worker.runOnce();await worker.stop();
    expect((await data.actionStatus(request.group)).jobs[0]).toMatchObject({userId:7,status:"completed",trace:[{id:"read"},{id:"model",count:3},{id:"validate",count:1},{id:"save",count:1}]});
    expect(await service.get(-1001,"91",7)).toMatchObject({status:"ready",analyzed:3,profile:{communicationStyle:{preferredLength:"Đề nghị trả lời ngắn gọn"}}});
    expect((await data.memberTree(request.group,7)).branches[0]).toMatchObject({analyzed:3,profileStatus:"ready",profileEvidence:[{evidence:[{id:1,quote}]}]});
    expect(await sandbox.exists(".bot/groups/m1001/memory.sqlite")).toBe(false);
    expect(String(ai.generate.mock.calls[0]?.[0])).not.toContain("Only another member");
    expect(ai.generate.mock.calls[0]?.[1]).toMatchObject({context:{allowedActions:[],phase:"assessment"}});
    await service.execute(request);expect(ai.generate).toHaveBeenCalledTimes(1);
  });
  it("reports insufficient samples without calling the model or inventing a profile",async()=>{
    const {service,ai}=await fixture(2);
    expect(await service.execute(request)).toMatchObject({status:"completed",trace:[{id:"read"},{id:"model",status:"skipped",count:0},{id:"validate",count:0},{id:"save",count:0}]});
    expect(await service.get(-1001,"91",7)).toMatchObject({status:"insufficient",profile:null,analyzed:0});expect(ai.generate).not.toHaveBeenCalled();
  });
  it("rejects invented quotes and malformed outputs, allowing later retry",async()=>{
    const {service,ai}=await fixture();
    ai.generate.mockResolvedValueOnce({text:"invalid JSON"});await expect(service.execute(request)).rejects.toThrow("sai cấu trúc");
    expect(await service.get(-1001,"91",7)).toBeNull();
    ai.generate.mockResolvedValueOnce({text:JSON.stringify({observations:[{kind:"tone",text:"Unsupported claim",evidence:[{id:1,quote:"invented quotation"}]}]})});
    await service.execute(request);expect(await service.get(-1001,"91",7)).toMatchObject({status:"insufficient",profile:null});
    await service.execute(request);expect(await service.get(-1001,"91",7)).toMatchObject({status:"ready"});
  });
  it("rechecks opt-out and source changes after inference and hides invalidated profiles",async()=>{
    const {service,ai,store,message,memory}=await fixture();
    ai.generate.mockImplementationOnce(async()=>{await store.saveMessage({...message(1,"7","Changed source"),editedAt:"2026-12-16"});return {text:JSON.stringify({observations:[]})};});
    await expect(service.execute(request)).rejects.toThrow("nguồn hồ sơ đã thay đổi");
    await memory.setMemberOptOut(-1001,7,"Member",true);
    await expect(service.execute(request)).rejects.toThrow("từ chối");
    expect(ai.generate).toHaveBeenCalledTimes(1);
  });
  it("deduplicates by member and group and rejects invalid name/profile scope before lookup",async()=>{
    const {sandbox,data,service,memory}=await fixture();
    const worker=startAdminActionWorker({sandbox,onAction:req=>service.execute(req)},100000);await worker.runOnce();
    await Promise.all([data.triggerAction(request.group,request.action,7),data.triggerAction(request.group,request.action,7),data.triggerAction(request.group,request.action,8)]);
    expect(await readActionLog(sandbox,"requests")).toHaveLength(2);await worker.stop();
    const names=new MemberIdentityReader("");const lookup=vi.spyOn(names,"read").mockResolvedValue({userId:7,displayName:"Actual Name",username:"actual"});
    const scoped=new ConsoleData(sandbox,{},undefined,names);
    expect(await scoped.memberName(request.group,7)).toMatchObject({displayName:"Actual Name",source:"telegram"});
    await expect(scoped.memberName(request.group,9)).rejects.toMatchObject({status:404});
    await memory.setMemberOptOut(-1001,7,"Member",true);
    await expect(scoped.memberName(request.group,7)).rejects.toMatchObject({status:404});
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});
