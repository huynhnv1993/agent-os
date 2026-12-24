import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { EgressSanitizer } from "../src/security/egress-sanitizer.js";
import { AccountArchiveStore } from "../src/storage/account-archive-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { ConsoleData } from "../src/admin/console-data.js";
import { ChatEvidence, type ChatEvidenceResult } from "../src/admin/chat-evidence.js";
import { ArchiveRagIndex } from "../src/admin/archive-rag.js";
import { AdminChat } from "../src/admin/chat.js";
import { CliModelProvider } from "../src/ai/cli-provider.js";
import { createConsoleServer } from "../src/admin/console-server.js";
import { renderChatTurn } from "../src/admin/web/chat.js";

const cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => { vi.useRealTimers(); for (const dispose of cleanup.splice(0).reverse()) await dispose(); vi.restoreAllMocks(); });
async function fixture(config: Record<string, string> = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "admin-chat-"));
  cleanup.push(async () => { if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("admin-chat-")) throw Error("Invalid fixture"); await fs.rm(root, { recursive: true, force: true }); });
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const store = new AccountArchiveStore(sandbox, "91", 0);
  const save = async (chatId: number, messageId: number, text: string, extra = {}) => {
    await store.write(`${store.group(chatId)}/group.json`, { chatId, title: `Group ${chatId}`, protected: false });
    return store.saveMessage({ chatId, messageId, text, date: "2026-12-16", senderId: "7", outgoing: false, raw: {}, ...extra });
  };
  const data = new ConsoleData(sandbox, config);
  return { root, sandbox, store, save, data, reader: new ChatEvidence(data) };
}
const request = (scope = "91:-1001", question = "checkpoint đồng bộ") => ({ scope, question, conversation: randomUUID(), requestId: randomUUID() });
async function finished(chat: AdminChat, id: string) {
  let result: Awaited<ReturnType<AdminChat["read"]>>;
  await vi.waitFor(async () => { result = await chat.read(id); expect(["completed", "failed", "cancelled"]).toContain(result.status); }, { timeout: 10000 });
  return result!;
}
function mockEvidence(): ChatEvidenceResult {
  return { citations: [{ id: "S1", group: "91:-1001", title: "Fixture", source: "Tin #10", text: "checkpoint đồng bộ sau xác nhận" }],
    coverage: [], omittedGroups: 0, validate: vi.fn().mockResolvedValue(true) };
}
function chatFixture(generate = vi.fn().mockResolvedValue({ text: "Checkpoint được lưu sau xác nhận [S1]." }), evidence = mockEvidence(), timeoutMs = 120000) {
  const reader = { collect: vi.fn().mockResolvedValue(evidence) };
  const chat = new AdminChat(reader, { generate }, new EgressSanitizer({ secrets: [{ value: "fixture-private-key", placeholder: "[SECRET]" }] }), timeoutMs);
  cleanup.push(() => chat.close());
  return { chat, reader, generate, evidence };
}

describe("admin archive chat evidence", () => {
  it("answers from a no-bot archive, includes media metadata and preserves read-only storage", async () => {
    const { root, sandbox, save, reader } = await fixture();
    await save(-1001, 10, "Checkpoint đồng bộ sau xác nhận.", { media: { key: "photo", kind: "photo", fileName: "checkpoint.png", protected: false, downloadable: true } });
    const before = await fs.readdir(root, { recursive: true });
    const result = await reader.collect("91:-1001", "checkpoint", new AbortController().signal, () => {});
    expect(result.citations).toMatchObject([{ id: "S1", group: "91:-1001", text: expect.stringContaining("chưa đọc tệp") }]);
    expect(await result.validate()).toBe(true);
    expect(await fs.readdir(root, { recursive: true })).toEqual(before);
    expect(await sandbox.exists(".bot/maintenance/action-requests.jsonl")).toBe(false);
  });
  it.each(["citation","coverage"])("rejects a mismatched %s before generation",async kind=>{
    const evidence=mockEvidence();
    if(kind==="citation") evidence.citations[0]!.group="91:-1002";
    else evidence.coverage=[{group:"92:-1001",title:"Other account",hits:1,scanned:1,note:""}];
    const {chat,generate}=chatFixture(undefined,evidence);
    expect(await finished(chat,chat.start(request()).id)).toMatchObject({status:"failed",answer:"",citations:[],coverage:[]});
    expect(generate).not.toHaveBeenCalled();
  });
  it.each(["fwdFrom","fwd_from"])("marks a forwarded archive message (%s) without assigning a source group",async key=>{
    const {save,reader}=await fixture();
    await save(-1001,10,"Lịch đồng bộ mới.",{raw:{[key]:{fromName:"unverified origin"}}});
    const result=await reader.collect("91:-1001","Tóm tắt gần đây",new AbortController().signal,()=>{});
    expect(result.citations).toMatchObject([{group:"91:-1001",source:expect.stringContaining("Tin chuyển tiếp")}]);
    expect(JSON.stringify(result.citations)).not.toContain("unverified origin");
  });
  it("resolves a scoped avatar without inference, and hides it after deletion",async()=>{
    const {data,save,reader,store}=await fixture();
    await save(-1001,14,"Tin nhóm A");await save(-1002,14,"Tin nhóm B");
    const identity=vi.spyOn(data,"memberName").mockResolvedValue({userId:7,displayName:"Sang Le",username:"sang_test",source:"telegram"});
    const generate=vi.fn();
    const chat=new AdminChat(reader,{generate},new EgressSanitizer());cleanup.push(()=>chat.close());
    const {id}=chat.start(request("91:-1001","cho tôi ảnh mặt anh sáng"));
    const result=await finished(chat,id);
    expect(result).toMatchObject({status:"completed",avatar:{group:"91:-1001",userId:7,messageId:14},citations:[]});
    expect(result.answer).toContain("chưa xác nhận");
    expect(identity.mock.calls.every(args=>args[0]==="91:-1001"&&args[1]===7&&args[2]===14)).toBe(true);
    expect(generate).not.toHaveBeenCalled();
    await store.markDeleted(-1001,[14]);identity.mockRestore();
    const hidden=await chat.read(id);
    expect(hidden).toMatchObject({status:"failed",answer:""});expect(hidden).not.toHaveProperty("avatar");
  });
  it("requires a group and disambiguates names before providing an avatar",async()=>{
    const {data,save,reader}=await fixture();
    await save(-1001,10,"Xin chào");await save(-1001,11,"Chào bạn",{senderId:"8"});
    const names=vi.spyOn(data,"memberName").mockImplementation(async(_key,userId)=>({
      userId,displayName:userId===7?"Minh Tuấn":"Đỗ Tuấn",username:"person_"+userId,source:"telegram"
    }));
    const chat=new AdminChat(reader,undefined,new EgressSanitizer());cleanup.push(()=>chat.close());
    const ask=(name:string,scope="91:-1001")=>finished(chat,chat.start(request(scope,"cho tôi ảnh avatar của "+name)).id);
    expect((await ask("anh tuấn","all")).answer).toContain("Chọn một nhóm");expect(names).not.toHaveBeenCalled();
    const ambiguous=await ask("anh tuấn");expect(ambiguous.answer).toContain("trùng tên");expect(ambiguous).not.toHaveProperty("avatar");
    expect((await ask("@person_8")).avatar).toEqual({group:"91:-1001",userId:8,messageId:11});
    expect(await ask("anh Tu")).not.toHaveProperty("avatar");
  });
  it("serves a handle-only identity without inventing a display name",async()=>{
    const {data,save,reader}=await fixture();
    await save(-1001,12,"Chào mọi người");
    vi.spyOn(data,"memberName").mockResolvedValue({userId:7,displayName:"  ",username:"demo_7",source:"telegram"});
    const chat=new AdminChat(reader,undefined,new EgressSanitizer());cleanup.push(()=>chat.close());
    const turn=await finished(chat,chat.start(request("91:-1001","cho tôi ảnh @demo_7")).id);
    expect(turn).toMatchObject({status:"completed",answer:"Ảnh đại diện của @demo_7 trong Group -1001.",
      avatar:{group:"91:-1001",userId:7,messageId:12},citations:[]});
  });
  it("rejects a profile reference from a different group",async()=>{
    const evidence=mockEvidence();
    evidence.profile={answer:"Other",avatar:{group:"91:-1002",userId:7}};
    const {chat,generate}=chatFixture(undefined,evidence);
    const result=await finished(chat,chat.start(request()).id);
    expect(result).toMatchObject({status:"failed",answer:""});expect(result).not.toHaveProperty("avatar");
    expect(generate).not.toHaveBeenCalled();
  });
  it("isolates single groups and accounts and distributes all-group citations", async () => {
    const { sandbox, save, reader } = await fixture();
    await save(-1001, 10, "Checkpoint nhóm một"); await save(-1002, 10, "Checkpoint nhóm hai");
    const other = new AccountArchiveStore(sandbox, "92", 0);
    await other.write(`${other.group(-1001)}/group.json`, { chatId: -1001, title: "Other account", protected: false });
    await other.saveMessage({ chatId: -1001, messageId: 10, text: "Checkpoint tài khoản khác", date: "2026-12-16", outgoing: false, raw: {} });
    const one = await reader.collect("91:-1001", "checkpoint", new AbortController().signal, () => {});
    expect(one.citations.map(c=>c.group)).toEqual(["91:-1001"]);
    const all = await reader.collect("all", "checkpoint", new AbortController().signal, () => {});
    expect(all.citations.map(c=>c.group).sort()).toEqual(["91:-1001","91:-1002","92:-1001"]);
    expect(all.coverage).toHaveLength(3);
  });
  it("summarizes recent messages without requiring prompt wording in each source or scanning other groups", async()=>{
    const {data,save,reader}=await fixture();
    await save(-1001,10,"Lịch triển khai thứ ba.");await save(-1001,11,"Tài liệu kiểm thử đã sẵn sàng.");
    vi.spyOn(data,"chatGroups").mockRejectedValue(new Error("Single scope must not enumerate groups"));
    const retrieval=vi.spyOn(data,"retrieval");
    const result=await reader.collect("91:-1001","Tóm tắt nội dung gần đây, kèm nguồn tin.",new AbortController().signal,()=>{});
    expect(result.citations.map(c=>c.text)).toEqual(["Tài liệu kiểm thử đã sẵn sàng.","Lịch triển khai thứ ba."]);
    const follow=await reader.collect("91:-1001","Nêu chi tiết các tin vừa tìm được.\nTóm tắt nội dung gần đây",new AbortController().signal,()=>{});
    expect(follow.citations).toEqual(result.citations);
    expect(retrieval).not.toHaveBeenCalled();
  });
  it("keeps the context of a recovery behind short reactions, excluding revoked and uncaptioned rows", async()=>{
    const {save,reader,store}=await fixture();
    await save(-1001,1,"Quyết định tạm dừng thống kê cho đến khi đối soát xong.");
    await save(-1001,2,"Có phản ánh màn hình mất tín hiệu.");
    await save(-1001,3,"Lên hình rồi", {replyToMessageId:2});
    await save(-1001,4,"Đã xác định nguyên nhân không chính xác.");
    await store.markDeleted(-1001,[4]);
    await save(-1001,5,"",{media:{key:"a",kind:"photo",fileName:"untitled.png",protected:false,downloadable:true}});
    for(let i=6;i<=22;i++)await save(-1001,i,i%2?"👍":"ok");
    const result=await reader.collect("91:-1001","Tóm tắt nội dung gần đây",new AbortController().signal,()=>{});
    expect(result.citations.map(c=>c.text)).toEqual(["Lên hình rồi","Có phản ánh màn hình mất tín hiệu.","Quyết định tạm dừng thống kê cho đến khi đối soát xong."]);
    expect(result.citations[0]?.source).toContain("trả lời tin #2");
    expect(result.coverage[0]?.scanned).toBe(22);
    const generate=vi.fn().mockResolvedValue({text:"Đã lên hình trở lại [S1]."});
    const chat=new AdminChat(reader,{generate},new EgressSanitizer());
    cleanup.push(()=>chat.close());
    const answer=await finished(chat,chat.start(request("91:-1001","Tóm tắt nội dung gần đây")).id);
    expect(answer.status).toBe("completed");
    const context=generate.mock.calls[0]?.[1].context;
    const prompt=context.messages[1].content;
    expect(prompt.indexOf("mất tín hiệu")).toBeLessThan(prompt.indexOf("Lên hình rồi"));
    expect(prompt).not.toMatch(/untitled|không chính xác/);
    expect(context.allowedActions).toEqual([]);
    await store.markDeleted(-1001,[1]);
    expect(await result.validate()).toBe(false);
  },25000);
  it("keeps a bounded set of distinct recent sources even when there are more than 32 messages",async()=>{
    const {save,reader}=await fixture();
    for(let i=1;i<=49;i++)await save(-1001,i,"Bản kiểm tra thứ "+i+" đã sẵn sàng.");
    const result=await reader.collect("91:-1001","Tóm tắt nội dung gần đây",new AbortController().signal,()=>{});
    expect(result.coverage[0]?.scanned).toBe(48);
    expect(result.citations).toHaveLength(32);
    expect(result.citations[0]?.text).toContain("49");
    expect(result.citations.at(-1)?.text).toContain("18");
    expect(await result.validate()).toBe(true);
  },25000);
  it("rechecks an indexed citation directly against the source and hides a later edit",async()=>{
    const {data,save,reader,sandbox}=await fixture();
    await save(-1001,10,"Checkpoint đồng bộ dữ liệu đã lưu.");
    await new ArchiveRagIndex(sandbox,()=>true).execute({id:"chat-index",group:"91:-1001",account:"91",chatId:-1001,
      action:"index_rag",label:"Index",startedAt:"2026-12-16"});
    const retrieval=vi.spyOn(data,"retrieval");
    const found=await reader.collect("91:-1001","checkpoint",new AbortController().signal,()=>{});
    expect(found.citations).toMatchObject([{source:expect.stringContaining("archive_message")}]);
    expect(await found.validate()).toBe(true);
    await save(-1001,10,"Bản mới thay thế nội dung cũ.");
    expect(await found.validate()).toBe(false);
    expect(retrieval).toHaveBeenCalledTimes(1);
  });
  it("ranks relevant topics above weak matches even after the first twelve groups",async()=>{
    const {save,reader}=await fixture();
    for(let i=1;i<=13;i++)await save(-1000-i,10,i===13?"Checkpoint đồng bộ dữ liệu.":"Checkpoint");
    const result=await reader.collect("all","Tóm tắt nội dung về checkpoint đồng bộ dữ liệu",new AbortController().signal,()=>{});
    expect(result.coverage).toHaveLength(13);
    expect(result.citations).toHaveLength(12);
    expect(result.citations[0]?.group).toBe("91:-1013");
  });
  it("excludes deleted, protected, opted-out and disabled sources, including later revocation", async () => {
    const { sandbox, save, store, data, reader } = await fixture({ DISABLED_GROUP_IDS: "-1003" });
    await save(-1001, 10, "Checkpoint visible"); await save(-1001, 11, "Checkpoint deleted");
    await save(-1001, 12, "Checkpoint protected", { raw: { noforwards: true } });
    await save(-1002, 10, "Checkpoint hidden");await save(-1003,10,"Checkpoint disabled");
    await store.markDeleted(-1001,[11]);
    await store.write(`${store.group(-1002)}/group.json`, { chatId:-1002,protected:true });
    expect((await data.chatGroups()).groups.map(g=>g.key)).toEqual(["91:-1001"]);
    const found = await reader.collect("all","checkpoint",new AbortController().signal,()=>{});
    expect(found.citations).toHaveLength(1); expect(found.citations[0]?.source).toContain("#10");
    const db = new GroupMemoryDb(sandbox);cleanup.push(()=>db.closeAll());
    await db.setMemberOptOut(-1001,7,"Fixture",true);
    expect(await found.validate()).toBe(false);
    expect((await reader.collect("all","checkpoint",new AbortController().signal,()=>{})).citations).toEqual([]);
  });
  it("discloses the recent-message scan bound and never claims unsearched history", async () => {
    const { save,reader,sandbox,store }=await fixture();
    await save(-1001,151,"Checkpoint recent");
    for(let start=1;start<=150;start+=10)await Promise.all(Array.from({length:10},(_,i)=>sandbox.makeDir(`${store.group(-1001)}/messages/${start+i}`)));
    const result=await reader.collect("91:-1001","checkpoint",new AbortController().signal,()=>{});
    expect(result.coverage).toMatchObject([{scanned:150,note:expect.stringContaining("150/151")}]);
    expect(result.citations.length).toBeLessThanOrEqual(12);
  },20000);
});

describe("admin chat runs", () => {
  it("uses only a text API and refuses agent or bridge fallback", async () => {
    const provider = Object.create(CliModelProvider.prototype);
    provider.options = { provider: "agy" };
    provider.bridgeClient = { generate: vi.fn() };
    provider.agyProvider = { generate: vi.fn() };
    expect(provider.hasReadOnlyModel).toBe(false);
    const context = { phase:"initial",allowedActions:["send_message"],messages:[{role:"user",content:"hello"}] };
    await expect(provider.generateReadOnly("hello",context)).rejects.toThrow("text API");
    const generate = vi.fn().mockResolvedValue({text:"answer"});provider.failoverProvider={generate};
    expect(provider.hasReadOnlyModel).toBe(true);await provider.generateReadOnly("hello",context);
    expect(generate).toHaveBeenCalledWith("hello",{phase:"final",allowedActions:[],messages:context.messages});
    generate.mockRejectedValue(new Error("provider offline"));
    await expect(provider.generateReadOnly("hello",context)).rejects.toThrow("offline");
    expect(provider.bridgeClient.generate).not.toHaveBeenCalled();expect(provider.agyProvider.generate).not.toHaveBeenCalled();
  });
  it("fails clearly when the provider is unavailable without exposing its errors", async () => {
    const {chat}=chatFixture(vi.fn().mockRejectedValue(new Error("fixture-private-key upstream failure")));
    const result=await finished(chat,chat.start(request()).id);
    expect(result).toMatchObject({status:"failed",answer:"",citations:[]});expect(JSON.stringify(result)).not.toContain("fixture-private-key");
  });
  it("deduplicates simultaneous submissions and exposes a final-only generation context", async () => {
    const { chat,generate }=chatFixture();const req=request();const first=chat.start(req);
    expect(chat.start(req)).toEqual(first);expect((await finished(chat,first.id)).answer).toContain("[S1]");
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0]?.[1]).toMatchObject({context:{phase:"final",allowedActions:[]}});
    expect(()=>chat.start({...req,question:"different question"})).toThrow("câu hỏi khác");
  });
  it("uses prior questions for follow-up without treating previous model answers as evidence", async () => {
    const { chat,reader,generate }=chatFixture();const req=request();await finished(chat,chat.start(req).id);
    await finished(chat,chat.start({...req,requestId:randomUUID(),question:"Giải thích thêm bước đó"}).id);
    expect(reader.collect.mock.calls[1]?.[1]).toContain(req.question);
    expect(generate.mock.calls[1]?.[0]).not.toContain("Checkpoint được lưu sau xác nhận [S1].");
    expect(()=>chat.start({...req,scope:"all",requestId:randomUUID()})).toThrow("Phạm vi đã đổi");
  });
  it("does not call the model when no eligible evidence exists", async () => {
    const evidence=mockEvidence();evidence.citations=[];const {chat,generate}=chatFixture(undefined,evidence);
    expect(await finished(chat,chat.start(request()).id)).toMatchObject({status:"completed",detail:expect.stringContaining("Không gọi model")});
    expect(generate).not.toHaveBeenCalled();
  });
  it.each(['{"reply":"OK [S1]","actions":[{"type":"invented_action"}]}','Sai nguồn [S99]','Không có dẫn nguồn'])
    ("rejects model actions or invalid citations: %s",async text=>{
      const {chat}=chatFixture(vi.fn().mockResolvedValue({text}));
      expect(await finished(chat,chat.start(request()).id)).toMatchObject({status:"failed",answer:"",citations:[]});
    });
  it("sanitizes questions, model replies and citations", async () => {
    const evidence=mockEvidence();evidence.citations[0]!.text+=" fixture-private-key";
    const {chat,generate}=chatFixture(vi.fn().mockResolvedValue({text:"fixture-private-key [S1]"}),evidence);
    const result=await finished(chat,chat.start(request("91:-1001","fixture-private-key checkpoint")).id);
    expect(JSON.stringify(result)).not.toContain("fixture-private-key");
    expect(generate.mock.calls[0]?.[0]).not.toContain("fixture-private-key");
  });
  it("reveals checked sources while the model is busy and discards them if access changes",async()=>{
    let release!: (v:{text:string})=>void;
    const pending=new Promise<{text:string}>(resolve=>{release=resolve;});
    const {chat,generate,evidence}=chatFixture(vi.fn().mockReturnValue(pending));
    const {id}=chat.start(request());
    await vi.waitFor(()=>expect(generate).toHaveBeenCalledTimes(1));
    expect(await chat.read(id)).toMatchObject({status:"generating",citations:[]});
    expect(await chat.read(id,{preview:true})).toMatchObject({status:"generating",answer:"",citations:evidence.citations});
    vi.mocked(evidence.validate).mockResolvedValue(false);
    expect(await chat.read(id,{preview:true})).toMatchObject({status:"failed",citations:[]});
    release({text:"Late [S1]"});await pending;await Promise.resolve();
    expect(await chat.read(id)).toMatchObject({status:"failed",answer:"",citations:[]});
  });
  it("holds both model slots after cancellation and discards late results", async () => {
    let release!: (value:{text:string})=>void;
    const pending=new Promise<{text:string}>(resolve=>{release=resolve;});
    const {chat,generate}=chatFixture(vi.fn().mockReturnValue(pending));
    const first=chat.start(request()),second=chat.start(request());
    await vi.waitFor(()=>expect(generate).toHaveBeenCalledTimes(2));
    chat.cancel(first.id);chat.cancel(second.id);
    expect(()=>chat.start(request())).toThrow("hai lượt chat");
    release({text:"Late [S1]"});await pending;await Promise.resolve();
    expect(await chat.read(first.id)).toMatchObject({status:"cancelled",answer:"",citations:[]});
  });
  it("keeps timeout slots reserved until upstream settles", async () => {
    vi.useFakeTimers();let release!: (v:{text:string})=>void;
    const pending=new Promise<{text:string}>(resolve=>{release=resolve;});
    const {chat,generate}=chatFixture(vi.fn().mockReturnValue(pending),mockEvidence(),50);
    const first=chat.start(request());chat.start(request());
    await vi.advanceTimersByTimeAsync(51);expect(generate).toHaveBeenCalledTimes(2);
    expect(await chat.read(first.id)).toMatchObject({status:"failed",answer:""});
    expect(()=>chat.start(request())).toThrow("hai lượt chat");
    release({text:"late [S1]"});await pending;await Promise.resolve();
  });
  it("revalidates sources after generation and when reading completed results", async () => {
    const evidence=mockEvidence(),{chat}=chatFixture(undefined,evidence);
    const id=chat.start(request()).id;expect((await finished(chat,id)).status).toBe("completed");
    vi.mocked(evidence.validate).mockResolvedValue(false);
    expect(await chat.read(id)).toMatchObject({status:"failed",answer:"",citations:[]});
    const later=mockEvidence();vi.mocked(later.validate).mockResolvedValueOnce(true).mockResolvedValue(false);
    const second=chatFixture(undefined,later).chat;
    expect(await finished(second,second.start(request()).id)).toMatchObject({status:"failed",answer:""});
  });
  it("renders untrusted questions, answers and source titles as escaped text",()=>{
    const dangerous='<img src=x onerror="alert(1)">';
    const html=renderChatTurn({question:dangerous,result:{answer:dangerous,citations:[{id:'S1',title:dangerous,text:dangerous,group:'91:-1001',source:dangerous}]}});
    expect(html).not.toContain('<img');expect(html).toContain('&lt;img');expect(html).toContain('Nguồn tham khảo');
  });
});

describe("admin chat HTTP boundary",()=>{
  it("requires owner auth and same origin; stores no execution job and publishes nothing",async()=>{
    const {data,sandbox,save}=await fixture();await save(-1001,10,"checkpoint đồng bộ");
    const generate=vi.fn().mockResolvedValue({text:"Có checkpoint đồng bộ [S1]."});
    const {server,bootstrap}=createConsoleServer(data,path.resolve('src/admin/web'),{generate});
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    cleanup.push(()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();}));
    const address=server.address();if(!address||typeof address==='string')throw Error('No port');
    const origin=`http://127.0.0.1:${address.port}`;
    expect((await fetch(`${origin}/api/chat/groups`)).status).toBe(401);
    const login=await fetch(`${origin}/bootstrap/${bootstrap}`,{redirect:'manual'});const cookie=login.headers.get('set-cookie')!.split(';')[0]!;
    const body=JSON.stringify(request());
    expect((await fetch(`${origin}/api/chat`,{method:'POST',headers:{cookie},body})).status).toBe(403);
    expect((await fetch(`${origin}/api/chat`,{method:'POST',headers:{cookie,origin:'https://foreign.invalid'},body})).status).toBe(403);
    const started=await fetch(`${origin}/api/chat`,{method:'POST',headers:{cookie,origin},body});expect(started.status).toBe(202);
    const {id}=await started.json() as {id:string};
    await vi.waitFor(async()=>expect(await (await fetch(`${origin}/api/chat?id=${id}`,{headers:{cookie}})).json()).toMatchObject({status:'completed',answer:expect.stringContaining('[S1]')}),{timeout:10000});
    expect(await sandbox.exists('.bot/maintenance/action-requests.jsonl')).toBe(false);
    expect(await sandbox.exists('.bot/groups/m1001/memory.sqlite')).toBe(false);
    expect(generate.mock.calls[0]?.[1].context.allowedActions).toEqual([]);
  });
});
