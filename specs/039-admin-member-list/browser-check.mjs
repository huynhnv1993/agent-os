// Chrome against the real local console with synthetic archive, identity and image data.
// Hold the server's second read explicitly so no timing guess determines when it finishes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SandboxFs } from '../../dist/security/sandbox-fs.js';
import { AccountArchiveStore } from '../../dist/storage/account-archive-store.js';
import { ConsoleData, ConsoleError } from '../../dist/admin/console-data.js';
import { createConsoleServer } from '../../dist/admin/console-server.js';
import { samplePhoto } from '../036-admin-usability/viewer-check.mjs';

const { chromium } = createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT || '.', 'package.json'))('playwright');
const out = path.resolve('.gstack/design-reports/screenshots/members');
fs.mkdirSync(out,{recursive:true});
const sandbox = new SandboxFs(fs.mkdtempSync(path.join(os.tmpdir(),'member-list-')));
await sandbox.ensureRoot();
const store = new AccountArchiveStore(sandbox,'91',0);
const first='91:-1001', second='91:-1002';
for (const [chatId,title] of [[-1001,'Đội sản phẩm'],[-1002,'Vận hành']]) {
  await store.write(store.group(chatId)+'/group.json',{chatId,title,protected:false});
  const senders = chatId===-1001 ? [3,7,7,7,...Array(60).fill(7),8,8,8,8] : [28];
  for (const [i,user] of senders.entries()) {
    await store.saveMessage({chatId,messageId:i+1,senderId:String(user),text:'Bản tin mẫu '+i,
      outgoing:false,date:'2026-12-16T02:00:00Z',raw:{}});
  }
}
const names={3:'Đặng Thu Hà',7:'Nguyễn Minh Tuấn',8:'Trần Thảo',28:'Hoàng Việt',91:'Tài khoản mẫu'};
const requests=[],errors=[],writes=[],checks=[],photos=[],reads=[];
let photo, pending;
const data=new ConsoleData(sandbox,{},
  {read:async(id,ref)=>{photos.push([ref.chatId,id]);return {mime:'image/png',body:photo};}},
  {read:async id=>({userId:id,displayName:names[id]||'Mẫu '+id,username:'demo_'+id})});
const getPage = data.members.bind(data);
const complete = await getPage(first);
const quick = await getPage(first,0,{preview:true});
assert.deepEqual(quick.items.map(item=>[item.userId,item.archive.count]),[[7,60],[8,4]]);
assert.deepEqual(complete.items.map(item=>item.userId),[3,7,8,91]);
data.members=async(group,after,options)=>{
  reads.push([group,after,options.preview]);
  if (group===first && !options.preview && pending) {
    const gate=pending;
    pending=undefined;
    const aborted=()=>gate.cancel.resolve();
    options.signal.addEventListener('abort',aborted,{once:true});
    gate.started.resolve();
    const value=await Promise.race([gate.reply.promise,gate.cancel.promise]);
    options.signal.removeEventListener('abort',aborted);
    options.signal.throwIfAborted();
    if(typeof value==='number') throw new ConsoleError(value,'Tạm thời chưa đọc được dữ liệu.');
    return value || getPage(group,after,options);
  }
  return getPage(group,after,options);
};
function hold(){
  assert.equal(pending,undefined);
  const gate=pending={started:Promise.withResolvers(),reply:Promise.withResolvers(),cancel:Promise.withResolvers()};
  return {started:gate.started.promise,finish:gate.reply.resolve,cancelled:gate.cancel.promise};
}
const {server}=createConsoleServer(data,path.resolve('src/admin/web'));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({channel:'chrome',headless:true});
const page=await browser.newPage({viewport:{width:375,height:812},reducedMotion:'reduce'});
page.setDefaultTimeout(10000);
page.on('pageerror',error=>errors.push(error.message));
page.on('request',req=>{
  const u=new URL(req.url());
  if(req.method()!=='GET'||u.origin!==origin) writes.push([req.method(),u.pathname]);
  if(u.pathname.startsWith('/api/'))requests.push(u.pathname);
});
const find=s=>page.locator(s);
const scope=find('#group-select'), filter=find('#member-filter'), preview=find('#member-coverage[data-preview]');
const row=id=>find('[data-profile-id="'+id+'"]');
const dialog=find('#image-viewer');
const ids=()=>find('.member-profile').evaluateAll(list=>list.map(el=>Number(el.dataset.profileId)));
const focused=el=>el.evaluate(element=>element===document.activeElement);
const waitNamed=async id=>row(id).locator('summary strong').filter({hasText:names[id]}).waitFor({state:'attached'});
const screen=async name=>{
  await page.evaluate(()=>document.fonts.ready);
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  await page.screenshot({path:path.join(out,name+'.jpg'),quality:92,animations:'disabled'});
  assert.equal(overflow,0,name);
  checks.push(name);
};
async function reload(){
  const gate=hold();
  await page.goto(origin+'/?test='+reads.length+'#members',{waitUntil:'domcontentloaded'});
  await preview.waitFor();
  assert.equal(await scope.inputValue(),first);
  await gate.started;
  await waitNamed(7);
  return gate;
}
async function openPhoto(id){
  const profile=row(id);
  if(!await profile.evaluate(el=>el.open))await profile.locator('summary').click();
  await profile.locator('[data-open-avatar]').click();
  await dialog.locator('img').waitFor();
  await dialog.locator('a').waitFor();
  assert.match(await dialog.locator('a').getAttribute('href'),new RegExp('user='+id+'(?:&|$)'));
}
try{
  photo=await samplePhoto(page,240,240);
  const gate=await reload();
  assert.deepEqual(await ids(),[7,8]);
  assert.equal(await find('[data-members-after]').count(),0);
  assert.match(await preview.innerText(),/64/);
  for(const width of [320,375,768,1024,1440]){
    await page.setViewportSize({width,height:width<700?812:900});
    await screen('recent-'+width);
  }
  await row(7).locator('summary').click();
  await row(7).locator('[data-member-tree]').click();
  await find('#member-tree-7 .tree-root').waitFor();
  const widthBefore=(await filter.boundingBox()).width;
  await filter.fill('tuan');
  assert.equal((await filter.boundingBox()).width,widthBefore);
  await filter.evaluate(el=>el.setSelectionRange(1,3));
  const image=await row(7).locator('summary img').elementHandle();
  const tree=await find('#member-tree-7 .tree-root').elementHandle();
  const updated=structuredClone(complete);
  const person=updated.items.find(m=>m.userId===7);
  person.faceRegistration={state:'registered',sampleCount:2};
  person.profile={interests:['Giao diện'],communicationStyle:{tone:'Thân thiện'}};
  gate.finish(updated);
  await preview.waitFor({state:'detached'});
  assert.deepEqual(await ids(),[3,7,8,91]);
  assert.deepEqual(await filter.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el===document.activeElement]),['tuan',1,3,true]);
  assert.equal(await row(7).evaluate(el=>el.open),true);
  assert.equal(await image.evaluate(el=>el.isConnected&&el.complete),true);
  assert.equal(await tree.evaluate(el=>el.isConnected),true);
  const summary=await row(7).locator(':scope > summary').innerText();
  assert.match(summary,/63 tin đã lưu/);
  assert.match(summary,/2 mẫu/);
  assert.match(await row(7).locator('.member-facts').innerText(),/Thân thiện/);
  assert.equal(await find('.member-profile:visible').count(),1);
  await screen('tree-retained');
  assert.equal(await row(7).locator('.tree-root .member-registration').innerText(),
    await row(7).locator(':scope > summary .member-registration').innerText());
  assert.match(await find('#member-coverage').innerText(),/Đã xét 68 tin/);
  await filter.fill('khongtimthay');
  await find('#member-no-match').waitFor();
  await find('[data-clear-members]').click();
  assert.equal(await focused(filter),true);
  await page.setViewportSize({width:375,height:812});
  await page.locator('#theme').click();
  await screen('completed-dark');
  await page.locator('#theme').click();

  const preserved=await reload();
  await openPhoto(7);
  preserved.finish();
  await preview.waitFor({state:'detached'});
  assert.equal(await dialog.isVisible(),true);
  await page.keyboard.press('Escape');
  assert.equal(await focused(row(7).locator('[data-open-avatar]')),true);
  const removed=await reload();
  await openPhoto(8);
  removed.finish({...complete,items:complete.items.filter(item=>item.userId!==8)});
  await dialog.waitFor({state:'hidden'});
  assert.equal(await dialog.locator('img,a[href]').count(),0);
  assert.deepEqual(await ids(),[3,7,91]);
  assert.equal(await focused(filter),true);
  checks.push('avatar-retained-and-removed');

  const failure=await reload();
  await filter.fill('thu ha');
  assert.equal(await find('#member-no-match').isVisible(),false);
  failure.finish(503);
  const retry=find('[data-retry-members]');
  await retry.waitFor();
  await screen('retry-mobile');
  const retryGate=hold();
  await retry.click();
  await retryGate.started;
  assert.equal(await retry.isDisabled(),true);
  assert.equal(await focused(filter),true);
  retryGate.finish();
  await waitNamed(3);
  await row(3).waitFor();
  assert.equal(await filter.inputValue(),'thu ha');
  await screen('matched-late');
  assert.equal(await focused(filter),true);

  for(const status of [401,403,404,409]){
    const denied=await reload();
    await openPhoto(7);
    denied.finish(status);
    await find('#view-body [role=alert]').waitFor();
    assert.equal(await dialog.isVisible(),false);
    assert.equal(await dialog.locator('img,a[href]').count(),0);
    assert.deepEqual(await ids(),[]);
    assert.equal(await filter.count(),0);
    assert.equal(await find(status===401?'#view-body [data-reload-session]':'#view-body [data-retry]').count(),1);
    checks.push('access-'+status);
  }
  const swapped=await reload();
  await filter.fill('tuan');
  await scope.selectOption(second);
  await waitNamed(28);
  await swapped.cancelled;
  assert.equal(await scope.inputValue(),second);
  assert.deepEqual(await ids(),[28,91]);
  assert.equal(await filter.inputValue(),'');
  assert.equal(reads.filter(([group])=>group===second).length,1);
  await screen('switched-group');

  const building=await reload();
  await row(7).locator('summary').click();
  const startTree=Promise.withResolvers(),stopTree=Promise.withResolvers();
  const readTree=data.memberTree.bind(data);
  data.memberTree=async(_key,_user,signal)=>{
    startTree.resolve(Boolean(signal));
    if(!signal)throw Error('No signal');
    signal.addEventListener('abort',stopTree.resolve,{once:true});
    await stopTree.promise;
    signal.throwIfAborted();
  };
  await row(7).locator('[data-member-tree]').click();
  assert.equal(await startTree.promise,true);
  await scope.selectOption(second);
  await waitNamed(28);
  await Promise.all([building.cancelled,stopTree.promise]);
  data.memberTree=readTree;
  assert.deepEqual(await ids(),[28,91]);
  checks.push('tree-and-list-cancelled');

  const paging=await reload();
  paging.finish({...complete,items:complete.items.slice(0,3),next:8});
  await find('[data-members-after]').click();
  await find('[data-members-reset]').waitFor();
  assert.deepEqual(await ids(),[91]);
  assert.deepEqual(reads.at(-1),[first,8,false]);
  const back=hold();
  await find('[data-members-reset]').click();
  await preview.waitFor();
  await back.started;
  assert.deepEqual(reads.at(-2),[first,0,true]);
  await find('#nav-toggle').click();
  await find('#workspace-nav [data-view=messages]').click();
  await back.cancelled;
  checks.push('cursor-return-and-cancel');
  const sender=hold();
  await find('.sender-profile[data-member-id="8"]').first().click();
  await preview.waitFor();
  await sender.started;
  assert.equal(await row(8).evaluate(el=>el.open),true);
  assert.deepEqual(reads.slice(-2),[[first,7,true],[first,7,false]]);
  sender.finish();
  await preview.waitFor({state:'detached'});
  assert.equal(await row(8).evaluate(el=>el.open),true);
  assert.equal(await focused(row(8).locator('summary')),true);
  checks.push('sender-link');
  const losing=await reload();
  const refreshing=Promise.withResolvers();
  await page.route('**/api/groups*',r=>{refreshing.resolve(r);},{times:1});
  await page.locator('#refresh').click();
  const loadDirectory=await refreshing.promise;
  await openPhoto(7);
  await loadDirectory.fulfill({status:401,json:{error:'Hết phiên'}});
  await find('.auth-gate').waitFor();
  await losing.cancelled;
  assert.equal(await dialog.isVisible(),false);
  assert.equal(await dialog.locator('img,a[href]').count(),0);
  checks.push('refresh-expired');
  const empty=await reload();
  empty.finish({...complete,items:[]});
  await find('#member-list .empty').waitFor();
  await filter.fill('abc');
  assert.equal(await find('#member-no-match').isVisible(),false);
  await screen('empty-final');
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
  assert.ok(photos.every(([chat,id])=>id===91||(chat===-1001?[3,7,8].includes(id):id===28)));
  const result={checks,errors,writes,chrome:browser.version(),scopedPhotos:true,
    serverCancellation:true,reads:reads.length,avatarReads:requests.filter(p=>p==='/api/avatar').length};
  fs.writeFileSync(path.join(out,'checks.json'),JSON.stringify(result,null,2)+'\n');
  console.log(result);
}catch(error){
  await page.screenshot({path:path.join(out,'interrupted.jpg')}).catch(()=>{});
  console.error({checks,errors,writes,reads:reads.slice(-4),view:await find('#view-body').innerText({timeout:1500}).then(s=>s.slice(0,350)).catch(()=>'no view')});
  throw error;
}finally{
  await browser.close();
  server.closeAllConnections();
  server.close();
}
