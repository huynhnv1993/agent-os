// Runs only from verify-candidate.mjs in an isolated temporary filesystem.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { setImmediate as next } from 'node:timers/promises';
import { SandboxFs } from './dist/security/sandbox-fs.js';
import { EgressSanitizer } from './dist/security/egress-sanitizer.js';
import { ConsoleData } from './dist/admin/console-data.js';
import { AccountArchiveStore } from './dist/storage/account-archive-store.js';
import { AdminChat } from './dist/admin/chat.js';
import { ChatEvidence } from './dist/admin/chat-evidence.js';
import { groupMemberPhoto } from './dist/telegram/group-member-photo.js';
import { memberPhotoRequest } from './dist/shared/member-photo.js';
import { mountArchiveChat, renderChatTurn } from './src/admin/web/chat.js';
assert.equal(typeof mountArchiveChat,'function');
assert.equal(process.cwd(),'/app');
assert.ok(process.getuid()!==0);
const expected=JSON.parse(process.argv[2]);
for(const item of expected){
  assert.equal(createHash('sha256').update(fs.readFileSync(item.path)).digest('hex'),item.sha256,item.path);
}
const sandbox=new SandboxFs('/tmp/release-fixture');
await sandbox.ensureRoot();
const archive=new AccountArchiveStore(sandbox,'91',0);
const chatId=-1001,scope='91:-1001';
const user={id:7,is_bot:false,first_name:'Minh Tuấn',username:'demo_7'};
for(const [group,id] of [[chatId,7],[-1002,8]]) {
  await archive.write(archive.group(group)+'/group.json',{chatId:group,title:'Group '+group,protected:false});
  await archive.saveMessage({chatId:group,messageId:33,senderId:String(id),text:'Fixture',outgoing:false,date:'2026-12-16T00:00:00Z',raw:{}});
}
const identities={read:async userId=>({userId,displayName:'  ',username:'demo_'+userId,source:'telegram'})};
const admin=new AdminChat(new ChatEvidence(new ConsoleData(sandbox,{},undefined,identities)),undefined,new EgressSanitizer());
async function ask(scope,question){
  const {id}=admin.start({scope,question,conversation:randomUUID(),requestId:randomUUID()});
  const until=Date.now()+10000;
  while(Date.now()<until){
    const result=await admin.read(id);
    if(result.status==='completed')return result;
    assert.equal(result.status,'retrieving');
    await next();
  }
  assert.fail('Admin read did not settle');
}
assert.deepEqual(memberPhotoRequest('Avatar của Đỗ Tuấn'),{target:'do tuan',face:false});
assert.equal(memberPhotoRequest('cho ảnh đó'),null);
assert.deepEqual(memberPhotoRequest('Có thể cho mình xem ảnh Tuấn không ạ?'),{target:'tuan',face:false});
const question='cho ảnh @demo_7';
const result=await ask(scope,question);
assert.deepEqual(result.avatar,{group:scope,userId:user.id,messageId:33});
assert.equal(result.answer,'Ảnh đại diện của @demo_7 trong Group -1001.');
assert.match(renderChatTurn({question,result}),/api\/avatar\?group=91%3A-1001&amp;user=7&amp;message=33/);
assert.equal((await ask('all',question)).avatar,undefined);
assert.equal((await ask('91:-1002',question)).avatar,undefined);
let changed=false,attempts=0;
const calls=[];
const api={
  getChatMember:async (group,id)=>{assert.equal(group,chatId);assert.equal(id,user.id);return {user,status:'member'};},
  getUserProfilePhotos:async id=>{attempts++;assert.equal(id,user.id);return {photos:[[{file_id:'fixture-image'}]]};},
  sendPhoto:async (...args)=>{calls.push(args);return {message_id:42};}
};
const ctx={api,chat:{id:chatId},msg:{message_id:39,message_thread_id:4,text:'cho ảnh Tuấn'},from:{id:15,first_name:'Tester'},me:{id:33}};
const deps={sandbox,config:{botWakeName:'Bot'},store:{getGroupMuteState:async()=>false,getGroupAliases:async()=>[],getMemberAliases:async()=>[]},
  memoryDb:{listOptedOutUserIds:()=>new Set(),listRecordedSpeakers:()=>[]},
  memberRoster:{getMembers:async id=>{assert.equal(id,chatId);return [{userId:user.id,username:user.username,displayName:user.first_name},
    ...(changed?[{userId:9,displayName:'Tuấn'}]:[])];}},
  adminGuard:{isGroupAllowed:id=>id===chatId,verifyBotCanPublish:async(_api,group,_bot,kind)=>({allowed:group===chatId&&kind==='photo'})}};
const send=prompt=>groupMemberPhoto(ctx,prompt,deps);
await send(ctx.msg.text);await send(ctx.msg.text);
assert.equal(calls.length,1);
assert.deepEqual(calls[0].slice(0,2),[chatId,'fixture-image']);
assert.equal(calls[0][2].message_thread_id,4);
assert.deepEqual(calls[0][2].reply_parameters,{message_id:39});
changed=true;
const before=attempts;
assert.match((await send('cho ảnh Tuấn')).notice,/trùng tên/);
ctx.msg.reply_to_message={from:user,chat:ctx.chat,message_id:12};
assert.equal(await send('cho ảnh'),null);
assert.equal(attempts,before);
for(const prompt of ['cho anh Tuấn','cho ảnh Tuấn để chỉnh','cho ảnh Tuấn trong nhóm khác'])assert.equal(memberPhotoRequest(prompt),null);
assert.equal(calls.length,1);
console.log(JSON.stringify({hashes:expected.length,adminScopes:3,missingName:true,vietnameseNames:true,noModel:true,mockSends:calls.length,topic:4,duplicateSuppressed:true,ambiguousWithheld:true,bareReplyIgnored:true}));
