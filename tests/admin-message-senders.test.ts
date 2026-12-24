import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { ConsoleData } from "../src/admin/console-data.js";
import { MemberIdentityReader } from "../src/admin/member-identity.js";
import { MemberAvatarReader } from "../src/admin/member-avatar.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { renderMessageSender, senderMessageIds } from "../src/admin/web/inspectors.js";

const cleanups:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse())await cleanup();});
async function fixture(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"message-senders-"));
  cleanups.push(async()=>{if(path.dirname(root)!==path.resolve(os.tmpdir())||!path.basename(root).startsWith("message-senders-"))throw new Error("Invalid fixture");await fs.rm(root,{recursive:true,force:true});});
  const sandbox=new SandboxFs(root);await sandbox.ensureRoot();
  const base=".bot/account-archive/91/groups/m1001";
  const write=async(relative:string,data:unknown)=>{const file=await sandbox.resolveSafePath(relative);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(data));};
  await write(`${base}/group.json`,{chatId:-1001,title:"Fixture",protected:false});
  await write(`${base}/messages/1/current.json`,{message:{chatId:-1001,messageId:1,senderId:"7"}});
  const names=new MemberIdentityReader("");const lookup=vi.spyOn(names,"read").mockResolvedValue({userId:7,displayName:"Test Sender",username:"sender"});
  const avatars=new MemberAvatarReader("");const avatar=vi.spyOn(avatars,"read").mockResolvedValue({body:Buffer.from([255,216,255]),mime:"image/jpeg"});
  const memory=new GroupMemoryDb(sandbox);cleanups.push(async()=>memory.closeAll());
  return {base,write,sandbox,memory,lookup,avatar,data:new ConsoleData(sandbox,{},avatars,names)};
}
describe("message sender metadata",()=>{
  it("uses one valid source per sender on a page and skips deleted or protected messages",()=>{
    const rows=[{id:9,senderId:"7",deleted:true},{id:8,senderId:"7",media:{protected:true}},
      {id:7,senderId:"7"},{id:6,senderId:"8"},{id:5,senderId:"7"},{id:4,senderId:"9",deleted:true}];
    const sources=senderMessageIds(rows);
    const rendered=rows.map(row=>renderMessageSender(row,"91:-1001",sources));
    expect(rendered.map(html=>html.match(/message=(\d+)/)?.[1])).toEqual([undefined,undefined,"7","6","7",undefined]);
    expect(rendered.map(html=>html.match(/data-source-message="(\d+)"/)?.[1])).toEqual([undefined,undefined,"7","6","7",undefined]);
  });
  it("uses the collecting account's own group evidence without scanning unrelated messages",async()=>{
    const {data,lookup,avatar,sandbox,memory}=await fixture();
    lookup.mockResolvedValue({userId:91,displayName:"Account",username:null});
    const paths=vi.spyOn(sandbox,"resolveSafePath");
    try{
      const scope="91:-1001";
      const [identity,photo]=await Promise.all([data.memberName(scope,91),data.avatar(scope,91)]);
      expect([identity.displayName,photo.mime]).toEqual(["Account","image/jpeg"]);
      expect([lookup.mock.calls,avatar.mock.calls]).toEqual(Array(2).fill([[91,{account:"91",chatId:-1001}]]));
      expect(paths.mock.calls.filter(([name])=>name.endsWith("current.json"))).toEqual([]);
      await expect(data.avatar(scope,91,1)).rejects.toMatchObject({status:404});
      await memory.setMemberOptOut(-1001,91,"Account",true);
      await expect(data.memberName(scope,91)).rejects.toMatchObject({status:404});
      await expect(data.avatar(scope,91)).rejects.toMatchObject({status:404});
      expect([lookup.mock.calls.length,avatar.mock.calls.length]).toEqual([1,1]);
    }finally{paths.mockRestore();}
  });
  it("rechecks a supplied sender record after each lookup without reading it a third time",async()=>{
    const {data,sandbox,avatar,base,write}=await fixture();
    const paths=vi.spyOn(sandbox,"resolveSafePath");
    try{
      await Promise.all([data.memberName("91:-1001",7,1),data.avatar("91:-1001",7,1)]);
      const reads=paths.mock.calls.filter(([name])=>name.endsWith("current.json"));
      expect(reads).toEqual(Array(4).fill([`${base}/messages/1/current.json`]));
      avatar.mockImplementationOnce(async()=>{
        await write(`${base}/messages/1/deleted.json`,{deleted:true});
        return {body:Buffer.from([255,216,255]),mime:"image/jpeg"};
      });
      await expect(data.avatar("91:-1001",7,1)).rejects.toMatchObject({status:404});
    }finally{paths.mockRestore();}
  });
  it("resolves names and avatars from exact message evidence without a bot profile",async()=>{
    const {data,lookup,avatar,sandbox}=await fixture();
    expect(await data.memberName("91:-1001",7,1)).toEqual({userId:7,displayName:"Test Sender",username:"sender",source:"telegram"});
    expect(await data.avatar("91:-1001",7,1)).toMatchObject({mime:"image/jpeg"});
    expect(lookup.mock.calls).toEqual([[7,{account:"91",chatId:-1001,messageId:1}]]);expect(avatar.mock.calls).toEqual([[7,{account:"91",chatId:-1001,messageId:1}]]);
    expect(await sandbox.exists(".bot/groups/m1001/memory.sqlite")).toBe(false);
  });
  it("finds an archived sender source for the member list without bot memory",async()=>{
    const {data,lookup,sandbox}=await fixture();
    expect(await data.memberName("91:-1001",7)).toEqual({userId:7,displayName:"Test Sender",username:"sender",source:"telegram"});
    expect(lookup.mock.calls).toEqual([[7,{account:"91",chatId:-1001,messageId:1}]]);
    expect(await sandbox.exists(".bot/groups/m1001/memory.sqlite")).toBe(false);
  });
  it("rechecks source evidence after a remote identity read",async()=>{
    const {data,lookup,base,write}=await fixture();
    lookup.mockImplementationOnce(async()=>{await write(`${base}/messages/1/deleted.json`,{deleted:true});return {userId:7,displayName:"Test Sender",username:"sender"};});
    await expect(data.memberName("91:-1001",7,1)).rejects.toMatchObject({status:404});
  });
  it("integrates the account reader for archive-only members and preserves stale labeling",async()=>{
    const {sandbox}=await fixture();
    const source=vi.fn().mockResolvedValue({userId:7,displayName:"Account Sender",username:"account_sender"});
    const identities=new MemberIdentityReader("",vi.fn(),source);
    const data=new ConsoleData(sandbox,{},undefined,identities);
    expect(await data.memberName("91:-1001",7,1)).toEqual({userId:7,displayName:"Account Sender",username:"account_sender",source:"telegram"});
    expect(source).toHaveBeenCalledWith(7,{account:"91",chatId:-1001,messageId:1},expect.any(AbortSignal));
    expect(await sandbox.exists(".bot/groups/m1001/memory.sqlite")).toBe(false);
    vi.spyOn(identities,"read").mockResolvedValue({userId:7,displayName:"Known Sender",username:null,stale:true});
    expect(await data.memberName("91:-1001",7,1)).toEqual({userId:7,displayName:"Known Sender",username:null,stale:true,source:"stored"});
  });
  it("rejects mismatched, deleted, protected or opted-out source evidence before metadata lookup",async()=>{
    const {data,lookup,avatar,base,write,memory}=await fixture();
    await expect(data.memberName("91:-1001",8,1)).rejects.toMatchObject({status:404});
    await expect(data.avatar("91:-1001",7,99)).rejects.toMatchObject({status:404});
    await expect(data.memberName("91:-1001",7,NaN)).rejects.toMatchObject({status:400});
    await write(`${base}/messages/1/deleted.json`,{deleted:true});
    await expect(data.memberName("91:-1001",7,1)).rejects.toMatchObject({status:404});
    await write(`${base}/messages/2/current.json`,{message:{chatId:-1001,messageId:2,senderId:"7",media:{protected:true}}});
    await expect(data.avatar("91:-1001",7,2)).rejects.toMatchObject({status:404});
    await write(`${base}/messages/3/current.json`,{message:{chatId:-1001,messageId:3,senderId:"7"}});
    await memory.setMemberOptOut(-1001,7,"Member",true);
    await expect(data.memberName("91:-1001",7,3)).rejects.toMatchObject({status:404});
    expect(lookup).not.toHaveBeenCalled();expect(avatar).not.toHaveBeenCalled();
  });
  it("renders a stable sender identity and never treats group IDs as personal accounts",()=>{
    const html=renderMessageSender({id:15,senderId:"7"},"91:-1001");
    expect(html).toContain('data-member-name="7"');expect(html).toContain('data-source-message="15"');
    expect(html).toContain("message=15");expect(html).toContain("Telegram ID 7");
    const group=renderMessageSender({id:1,senderId:"-1001"},"91:-1001");
    expect(group).toContain("Gửi với danh nghĩa nhóm/kênh");expect(group).not.toContain("/api/avatar");
    expect(renderMessageSender({id:1},"91:-1001")).toContain("Chưa có thông tin người gửi");
  });
});
