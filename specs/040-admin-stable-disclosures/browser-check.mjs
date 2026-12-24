// Layout regression. Uses a disposable archive or the already-approved loopback UI in GET-only mode.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {createRequire} from 'node:module';
import {SandboxFs} from '../../dist/security/sandbox-fs.js';
import {AccountArchiveStore} from '../../dist/storage/account-archive-store.js';
import {ConsoleData} from '../../dist/admin/console-data.js';
import {createConsoleServer} from '../../dist/admin/console-server.js';

const folder='specs/040-admin-stable-disclosures';
const mode=process.argv[2]||'after',live=mode==='live';
assert.ok(['before','after','live','extra-before','extra-after'].includes(mode));
const out=path.resolve('.gstack/design-reports/screenshots/disclosures',mode);
fs.mkdirSync(out,{recursive:true});
let server,origin='http://127.0.0.1:59009';
if(!live){
  const sandbox=new SandboxFs(fs.mkdtempSync(path.join(os.tmpdir(),'disclosure-')));
  await sandbox.ensureRoot();
  const archive=new AccountArchiveStore(sandbox,'91',0);
  for(let i=0;i<7;i++){
    const chatId=-1001-i;
    const title=i?'Nhóm '+i:'Ban điều hành sản phẩm và thiết kế trải nghiệm khách hàng toàn quốc';
    await archive.write(archive.group(chatId)+'/group.json',{chatId,title,protected:false});
    for(let messageId=1;messageId<=8;messageId++)await archive.saveMessage({
      chatId,messageId,text:'Thông báo nội bộ.',senderId:String(messageId),outgoing:false,date:'2026-12-16',raw:{}
    });
  }
  const identities={read:async id=>({userId:id,displayName:'Thành viên '+id,username:'demo_'+id})};
  ({server}=createConsoleServer(new ConsoleData(sandbox,{},undefined,identities),path.resolve('src/admin/web')));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
}
const {chromium}=createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT||'.','package.json'))('playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
page.setDefaultTimeout(live?75000:8500);
const rows=[],widths=live?[1440,1024,768,375]:[1440,1152,1024,921,920,768,651,650,600,375,320];
let errors=0,writes=0;
const find=s=>page.locator(s).first();
const frame=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
page.on('pageerror',()=>errors++);
await page.route('**/*',route=>{
  const req=route.request();
  if(req.method()==='GET'&&new URL(req.url()).origin===origin)return route.continue();
  writes++;return route.abort();
});
const position=(control,field)=>control.evaluate((el,other)=>{
  const rect=e=>{const {x,y,width,height}=e.getBoundingClientRect();return [x,y,width,height].map(Math.round)};
  const input=document.querySelector(other);
  return {button:rect(el),field:rect(input),scroll:window.scrollY,
    open:el.tagName==='SUMMARY'?el.parentElement.open:el.getAttribute('aria-expanded')==='true',
    focus:document.activeElement===el,overflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth)};
},field);
async function run(name,selector,field,panel){
  const control=find(selector),content=find(panel);
  const snapshot=()=>position(control,field);
  for(const width of widths){
    await page.setViewportSize({width,height:width<=650?844:960});
    await page.evaluate(()=>window.scrollTo(0,0));
    await frame();
    const before=await snapshot();
    assert.equal(before.open,false);
    assert.equal(await content.isVisible(),false);
    await control.click();
    await frame();
    const opened=await snapshot();
    assert.ok(opened.open&&await content.isVisible());
    const rect=await content.boundingBox();
    const point=before.button;
    const under=await control.evaluate((el,[x,y,w,h])=>el.contains(document.elementFromPoint(x+w/2,y+h/2)),point);
    if(!live&&[1440,768,375].includes(width)){
      await page.screenshot({path:path.join(out,name+'-'+width+'.jpg'),quality:88,animations:'disabled'});
    }
    if(under)await page.mouse.click(point[0]+point[2]/2,point[1]+point[3]/2);
    else await control.click();
    await frame();
    const closed=await snapshot();
    assert.ok(!closed.open&&!await content.isVisible());
    await control.focus();
    await page.keyboard.press('Enter');
    assert.ok(await content.isVisible());
    await page.keyboard.press('Space');
    await frame();
    assert.equal(await content.isVisible(),false);
    const last=await snapshot();
    const diff=(a,b)=>b.map((n,i)=>Math.round(n-a[i]));
    const movement=[opened,closed,last].flatMap(p=>[...diff(before.button,p.button),...diff(before.field,p.field)]);
    rows.push({name,width,delta:diff(before.button,opened.button),max:Math.max(...movement.map(Math.abs)),
      samePoint:under,focus:last.focus,hit:point[2]>=44&&point[3]>=44,
      below:rect.y>=Math.max(opened.button[1]+opened.button[3],opened.field[1]+opened.field[3])-1,
      overflow:Math.max(before.overflow,opened.overflow,closed.overflow,last.overflow)});
  }
}
try{
  if(mode.startsWith('extra-')){
    const {checkPanels}=await import('./extra-check.mjs');
    await checkPanels({page,origin,folder,mode,frame,find});
  }else{
  await page.goto(origin+'/#members',{waitUntil:'domcontentloaded'});
  await find('#member-filter').waitFor();
  const scope=await find('#group-select').inputValue();
  assert.ok(scope);
  if(!live)await find('[data-name-state="ready"]').waitFor();
  await find('#member-filter').fill(live?'':'demo');
  await run('actions','.group-tools>summary, [aria-controls="group-actions"]','#group-select','.group-context .action-bar');
  await run('help','.member-help>summary, [aria-controls="member-source"]','#member-filter','.member-help .note');
  assert.ok(await find('#group-select').inputValue()===scope);
  assert.ok(await find('#member-filter').inputValue()===(live?'':'demo'));
  if(!live)await run('member','.member-profile>summary','#member-filter','.member-profile .member-photo-actions');
  await find('#nav-toggle').click();
  await find('#workspace-nav [data-view=groups]').click();
  await find('#group-filter').waitFor();
  if(!live)await find('.group-list tr[data-scope] .number').waitFor();
  await run('bulk','.bulk-controls>details>summary','#group-filter','.bulk-controls .action-bar');
  const failed=rows.filter(row=>row.max>1||row.overflow||!row.focus||!row.samePoint||!row.hit||!row.below);
  const report={at:new Date().toISOString(),mode,chrome:browser.version(),cases:rows.length,failed:failed.length,errors,writes,rows};
  fs.writeFileSync(path.join(folder,mode+'.json'),JSON.stringify(report,null,2)+'\n');
  console.log({mode,cases:rows.length,failed:failed.length,errors,writes,
    sample:rows.filter(r=>r.width===1440).map(r=>[r.name,r.delta,r.samePoint])});
  if(mode!=='before')assert.deepEqual(failed,[]);
  else assert.ok(failed.length>0);
  }
  assert.equal(errors+writes,0);
}finally{await browser.close();server?.closeAllConnections();server?.close();}
