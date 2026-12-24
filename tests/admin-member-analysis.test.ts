import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { ArchiveMemberReader } from "../src/admin/archive-members.js";
import { summarizeMember, renderMemberAnalysis } from "../src/admin/web/member-analysis.js";

const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0)){if(path.dirname(root)!==path.resolve(os.tmpdir())||!path.basename(root).startsWith("member-trends-"))throw new Error("Invalid fixture");await fs.rm(root,{recursive:true,force:true});}});
const observedAt="2026-12-15T15:00:00Z";
describe("member activity evidence",()=>{
  it("counts exact senders on local calendar boundaries and excludes deleted/protected messages",async()=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),"member-trends-"));roots.push(root);
    const sandbox=new SandboxFs(root);await sandbox.ensureRoot();
    const ref={account:"91",chatId:-1001,base:".bot/account-archive/91/groups/m1001"};
    const write=async(relative:string,data:unknown)=>{const file=await sandbox.resolveSafePath(relative);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(data));};
    await write(`${ref.base}/group.json`,{chatId:-1001,title:"Fixture",protected:false});
    for(const [id,date,extra] of [
      [1,"2026-11-30T16:59:59Z",{}],[2,"2026-11-30T17:00:00Z",{}],
      [3,"2026-12-14T17:00:00Z",{}],[4,"invalid",{}],
      [5,"2026-12-05T12:00:00Z",{senderId:"8"}],
      [6,"2026-12-05T12:00:00Z",{media:{protected:true}}],
      [7,"2026-12-05T12:00:00Z",{}],
    ] as const)await write(`${ref.base}/messages/${id}/current.json`,{message:{chatId:-1001,messageId:id,senderId:"7",date,...extra}});
    await write(`${ref.base}/messages/7/deleted.json`,{deleted:true});
    const scan=await new ArchiveMemberReader(sandbox).scan(ref);
    expect(scan.members.get(7)).toMatchObject({count:4,undated:1,daily:{"2026-11-30":1,"2026-12-01":1,"2026-12-15":1}});
    const summary=summarizeMember({member:{userId:7},observedAt,branches:[{key:"91:-1001",title:"Fixture",archive:scan.members.get(7)}]});
    expect({archive:summary.archive,undated:summary.undated,prior:summary.prior,recent:summary.recent,range:[summary.days[0].date,summary.days[27].date]})
      .toEqual({archive:4,undated:1,prior:1,recent:1,range:["2026-11-17","2026-12-14"]});
    const limited=await new ArchiveMemberReader(sandbox).scan(ref,{remaining:2});expect(limited.limited).toBe(true);
  });
  it("keeps archive, bot and analysis counts separate and retains all topic source groups",()=>{
    const summary=summarizeMember({member:{userId:7},observedAt,branches:[
      {key:"91:-1001",title:"One",archive:{count:4,daily:{"2026-12-01":2}},interactions:10,analyzed:10,profile:{interests:["RAG"," RAG "]}},
      {key:"91:-1002",title:"Two",archive:{count:8,daily:{"2026-11-20":3}},interactions:0,analyzed:3,profile:{interests:["rag","Testing"]}},
      {key:"91:-1003",title:"Three",archive:{count:1,daily:{}},profile:null},
    ]});
    expect({archive:summary.archive,interactions:summary.interactions,analyzed:summary.analyzed,ready:summary.ready,missing:summary.missing,prior:summary.prior,recent:summary.recent})
      .toEqual({archive:13,interactions:10,analyzed:13,ready:2,missing:1,prior:3,recent:2});
    expect(summary.topics.find(t=>t.label==='RAG').sources).toEqual([{key:"91:-1001",title:"One"},{key:"91:-1002",title:"Two"}]);
  });
  it("discloses empty/limited samples and escapes names and observations",()=>{
    const html=renderMemberAnalysis({member:{userId:7},observedAt,limited:true,branches:[
      {key:"91:-1001",title:"<img src=x>",archive:{count:2,daily:{}},profile:{communicationStyle:{tone:"<script>bad</script>"},interests:["<b>topic</b>"]}},
    ]});
    expect(html).toContain("Mẫu còn ít để đánh giá xu hướng");expect(html).toContain("Phạm vi quét chưa đầy đủ");
    expect(html).toContain("&lt;script&gt;");expect(html).not.toContain("<script>");expect(html).not.toContain("<img");
    expect(html).toContain("số 0 không chứng minh thành viên không hoạt động");
  });
});
