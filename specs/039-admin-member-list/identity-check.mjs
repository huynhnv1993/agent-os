// Hold name and page replies independently so completion order is deterministic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SandboxFs } from '../../dist/security/sandbox-fs.js';
import { ConsoleData, ConsoleError } from '../../dist/admin/console-data.js';
import { createConsoleServer } from '../../dist/admin/console-server.js';
import { AccountArchiveStore } from '../../dist/storage/account-archive-store.js';
import { samplePhoto } from '../036-admin-usability/viewer-check.mjs';

const {chromium}=createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT||'.','package.json'))('playwright');
const out=path.resolve('.gstack/design-reports/screenshots/members');
fs.mkdirSync(out,{recursive:true});
const sandbox=new SandboxFs(fs.mkdtempSync(path.join(os.tmpdir(),'name-filter-')));
await sandbox.ensureRoot();
const archive=new AccountArchiveStore(sandbox,'91',0);
const chatId=-1001,key='91:-1001';
await archive.write(archive.group(chatId)+'/group.json',{chatId,title:'Đội sản phẩm',protected:false});
for(let id=1;id<=67;id++) {
  await archive.saveMessage({chatId,messageId:id,senderId:id===1?'3':id===2?'5':id===3?'6':id%2?'7':'8',text:'Bản tin mẫu '+id,
    outgoing:false,date:'2026-12-16T02:00:00Z',raw:{}});
}
const names={3:'Đặng Thu Hà',5:'Nguyễn Thảo',6:'Khánh An',7:'Minh Tuấn',8:'Quốc Huy',91:'Tài khoản thu thập'};
let photo;
const data=new ConsoleData(sandbox,{},{read:async()=>({mime:'image/png',body:photo})},
  {read:async id=>({userId:id,displayName:names[id],username:'demo_'+id})});
const {server}=createConsoleServer(data,path.resolve('src/admin/web'));
const browser=await chromium.launch({channel:'chrome',headless:true});
const page=await browser.newPage({viewport:{width:375,height:812},reducedMotion:'reduce'});
page.setDefaultTimeout(10000);
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const errors=[],writes=[],urls=[],checks={};
const find=s=>page.locator(s);
const filter=find('#member-filter'),status=find('#member-coverage[data-preview]');
const row=id=>find('[data-profile-id="'+id+'"]');
const focus=()=>filter.evaluate(el=>[document.activeElement===el,el.value,el.selectionStart,el.selectionEnd]);
const screen=async name=>{
  await page.screenshot({path:path.join(out,name+'.jpg'),animations:'disabled',quality:92});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
};
page.on('pageerror',e=>errors.push(e.message));
page.on('request',req=>{
  const url=new URL(req.url());
  if(url.origin!==origin||req.method()!=='GET')writes.push(url.pathname);
  if(url.pathname.startsWith('/api/'))urls.push(url);
});
const gates=new Map();
function hold(which){
  assert.equal(gates.has(which),false);
  const started=Promise.withResolvers(),reply=Promise.withResolvers();
  gates.set(which,{started,reply});
  return {started:started.promise,finish:reply.resolve};
}
async function pause(which){
  const gate=gates.get(which);
  if(!gate)return;
  gates.delete(which);
  gate.started.resolve();
  const status=await gate.reply.promise;
  if(status)throw new ConsoleError(status,'Chưa đọc được tên.');
}
const namesFor=data.memberName.bind(data),members=data.members.bind(data);
data.memberName=async(group,id,...rest)=>{
  await pause(id);
  return namesFor(group,id,...rest);
};
data.members=async(group,after,options)=>{
  if(!options.preview)await pause('full');
  return members(group,after,options);
};
const endpoint=(name,id)=>url=>url.pathname==='/api/'+name && url.searchParams.get('user')===String(id);
const observed=async locator=>locator.waitFor({state:'visible',timeout:2500}).then(()=>true,()=>false);
const load=async()=>{
  await page.goto(origin+'/?case='+urls.length+'#members',{waitUntil:'domcontentloaded'});
  await status.waitFor();
  await row(7).locator('summary strong').filter({hasText:names[7]}).waitFor();
};
try{
  photo=await samplePhoto(page,160,160);
  const late=hold('full'),target=hold(3),slow=hold(5);
  await load();
  await filter.fill('thu ha');
  await filter.evaluate(el=>el.setSelectionRange(1,5));
  await late.started;
  late.finish();
  await status.waitFor({state:'detached'});
  await Promise.all([target.started,slow.started]);
  checks.pendingNoFalseMiss=!await find('#member-no-match').isVisible();
  await screen('filter-pending');
  target.finish();
  await row(3).locator('strong').filter({hasText:names[3]}).waitFor({state:'attached'});
  checks.matchWithoutSlowPeer=await observed(row(3));
  slow.finish();
  await row(3).waitFor();
  assert.deepEqual(await focus(),[true,'thu ha',1,5]);
  await row(3).locator('summary').click();
  const link=row(3).locator('[data-open-avatar]');
  await link.waitFor();
  await link.click();
  await find('#image-viewer a').waitFor();
  const photoUrls=urls.filter(u=>endpoint('avatar',3)(u)||endpoint('member-name',3)(u));
  // Chrome may reuse the thumbnail response. Verify the actual image, link and requests.
  const sources=await Promise.all([row(3).locator('summary img').getAttribute('src'),link.getAttribute('href'),
    find('#image-viewer img').getAttribute('src'),find('#image-viewer a').getAttribute('href')]);
  const expected=new URL('/api/avatar?group=91%3A-1001&user=3&message=1',origin);
  checks.evidenceForNameAndPhoto=sources.every(url=>new URL(url,origin).href===expected.href)
    &&photoUrls.some(endpoint('member-name',3))&&photoUrls.some(endpoint('avatar',3))
    &&photoUrls.every(u=>u.searchParams.get('message')==='1'&&u.searchParams.get('group')===key);
  await page.keyboard.press('Escape');
  await page.goto(origin+'/?old=1#messages');
  await find('#message-query').fill('Bản tin mẫu 1');
  await find('#message-query').press('Enter');
  const deferred=hold('full');
  await find('.sender-profile[data-member-id="3"]').first().click();
  await status.waitFor();
  await filter.fill('3');
  await filter.evaluate(el=>el.select());
  await deferred.started;
  deferred.finish();
  await status.waitFor({state:'detached'});
  await row(3).waitFor();
  checks.lateLinkFocus=JSON.stringify(await focus())===JSON.stringify([true,'3',0,1]);
  await screen('filter-deep-link');
  const failure=hold(3),pageRead=hold('full');
  await load();
  await filter.fill('thu ha');
  await pageRead.started;
  pageRead.finish();
  await failure.started;
  failure.finish(503);
  const retry=find('[data-retry-names]');
  checks.retry=await observed(retry);
  await screen('filter-retry');
  if (checks.retry) {
    const from=urls.length;
    await retry.focus();
    await page.keyboard.press('Enter');
    await row(3).waitFor();
    assert.deepEqual(urls.slice(from).filter(u=>u.pathname==='/api/member-name').map(u=>u.searchParams.get('user')),['3']);
    assert.equal((await focus())[0],true);
    assert.equal(await filter.inputValue(),'thu ha');
    await screen('filter-recovered');
  }
  console.log({checks,errors,writes});
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
  assert.deepEqual(Object.entries(checks).filter(([,ok])=>!ok).map(([key])=>key),[]);
  fs.writeFileSync(path.join(out,'identity-checks.json'),JSON.stringify({checks,errors,writes},null,2)+'\n');
}finally{
  await browser.close();
  server.closeAllConnections();
  server.close();
}
