// Run against the approved release on localhost. Never store identities, messages or pictures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const {chromium}=createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT||'.','package.json'))('playwright');
const origin='http://127.0.0.1:59009';
const groupName=process.env.QA_PHOTO_GROUP?.trim(),handle=process.env.QA_PHOTO_HANDLE?.trim();
assert.ok(groupName && /^@[a-zA-Z0-9_]+$/.test(handle||''),'Supply QA_PHOTO_GROUP and QA_PHOTO_HANDLE.');
const folder='specs/041-admin-avatar-loading';
const deployment=JSON.parse(fs.readFileSync(path.join(folder,'deployment-check.json'),'utf8'));
const browser=await chromium.launch({channel:'chrome',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
page.setDefaultTimeout(90000);
const report={at:new Date().toISOString(),image:deployment.image,chrome:browser.version(),live:true,
  screens:{},interactions:[],failed:[],blocked:0,errors:0,responses:{}};
const find=s=>page.locator(s);
const click=async s=>find(s).first().click({timeout:9000});
const wait=async s=>find(s).first().waitFor();
const overflow=()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
const menu='#workspace-nav [data-view]';
let step='navigation',key;
page.on('pageerror',()=>report.errors++);
page.on('response',res=>{
  const endpoint=new URL(res.url()).pathname;
  if(!endpoint.startsWith('/api/'))return;
  const counts=report.responses[endpoint]??={};
  counts[res.status()]=(counts[res.status()]||0)+1;
});
await page.route('**/*',route=>{
  const request=route.request();
  if(request.method()==='GET'&&new URL(request.url()).origin===origin)return route.continue();
  report.blocked++;
  return route.abort();
});
async function check(name,run) {
  step=name;
  try {
    await run();
    report.interactions.push(name);
  } catch(error) {
    report.failed.push({step:name,error:error.name,line:error.stack?.split('\n').find(line=>line.includes('live-ui.mjs'))?.match(/:(\d+):\d+\)?$/)?.[1]});
    console.log('Review',report.failed.at(-1));
  }
}
const viewport=width=>page.setViewportSize({width,height:width===375?812:900});
const ready={
  overview:'.group-list tr[data-scope]',groups:'#group-filter',chat:'#archive-chat-scope',config:'.config-row',members:'#member-filter',
  tasks:'#task-list .pagination',workflows:'#wf-name',media:'.gallery,.empty-next',rag:'#rag-query',knowledge:'#network-zoom-level',
  diagnostics:'[data-run-diagnostics]',messages:'#message-query',jobs:'#view-body .metrics'
};
async function open(view,initial=false){
  step='open-'+view;
  const start=Date.now();
  if(initial)await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
  else{
    if(await find('#nav-toggle').isVisible()&&await find('#nav-toggle').getAttribute('aria-expanded')!=='true')await click('#nav-toggle');
    await click('#workspace-nav [data-view="'+view+'"]');
  }
  await wait('main[data-page="'+view+'"] h1');
  const headingMs=Date.now()-start;
  await wait(ready[view]);
  const readyMs=Date.now()-start;
  assert.equal(await find('#workspace-nav [aria-current="page"]').getAttribute('data-view'),view);
  if(key&&await find('#group-select').count())assert.ok((await find('#group-select').inputValue())===key);
  assert.equal(await find('#content .error-box').count(),0);
  const sizes={};
  for(const width of [1440,375]){await viewport(width);sizes[width]=await overflow();}
  report.screens[view]={headingMs,readyMs,overflow:sizes};
  console.log(view,headingMs,readyMs,sizes);
  assert.ok(Object.values(sizes).every(x=>x===0));
}
try {
  await open('overview',true);
  assert.equal(await find(menu).count(),13);
  await open('groups');
  report.groups=await find('#group-table tbody tr[data-scope]').count();
  await find('#group-filter').fill(groupName);
  const chat=find('#group-table [data-chat-group]');
  assert.equal(await chat.count(),1);
  key=await chat.getAttribute('data-chat-group');
  await check('group-chat',async()=>{
    await chat.click();
    await wait('#archive-chat-scope');
    assert.ok((await find('#archive-chat-scope').inputValue())===key);
    const shortcut=page.getByRole('button',{name:'Avatar',exact:true});
    await shortcut.click({timeout:7000});
    const input=find('#archive-chat-question');
    assert.equal(await input.inputValue(),'Avatar của ');
    await find('#archive-chat-scope').selectOption('all');
    assert.equal(await input.inputValue(),'');
    await find('#archive-chat-scope').selectOption(key);
    assert.equal(await input.inputValue(),'Avatar của ');
  });
  await check('chat',()=>open('chat'));
  for(const view of ['members','messages','media','workflows','knowledge','rag','diagnostics','jobs','tasks','config']){
    await check(view,()=>open(view));
    if(!report.screens[view])continue;
    if(view==='members')await check('scoped-photo',async()=>{
      const start=Date.now();
      await find('#member-filter').fill(handle);
      const member=find('.member-profile:visible').filter({hasText:handle});
      await member.first().waitFor();
      assert.equal(await member.count(),1);
      await member.locator('summary').first().click();
      const link=member.locator('[data-open-avatar]');
      await link.waitFor({timeout:60000});
      const url=new URL(await link.getAttribute('href'),origin);
      const who=member.locator('summary [data-member-name]');
      assert.ok(url.searchParams.get('group')===key && url.searchParams.get('user')===await who.getAttribute('data-member-name')
        &&url.searchParams.get('message')===await who.getAttribute('data-source-message'));
      await link.click();
      await wait('#image-viewer[open] a');
      const size=await find('#image-viewer img').evaluate(async el=>{await el.decode();return [el.naturalWidth,el.naturalHeight]});
      assert.ok(size.every(n=>n>0));
      assert.ok(await find('#image-viewer a').getAttribute('href')===url.href);
      report.photo={dimensions:size,ms:Date.now()-start,scoped:true,preview:!!await find('#member-coverage[data-preview]').count()};
      await page.keyboard.press('Escape');
      assert.equal(await find('#image-viewer img,#image-viewer a[href]').count(),0);
      await find('#member-coverage[data-preview]').waitFor({state:'detached',timeout:150000});
      assert.equal(await member.count(),1);
      assert.equal(await find('#member-filter').inputValue(),handle);
      report.photo.pageMs=Date.now()-start;
    });
    if(view==='messages')await check('message-details',async()=>{
      const details=find('article.message details').first();
      await details.locator('summary').click({timeout:5000});
      assert.equal(await details.evaluate(el=>el.open),true);
    });
    if(view==='media')await check('media-open',async()=>{
      if(!await find('.media-preview').count()){report.firstPageHasPreview=false;return;}
      await click('.media-preview');
      await wait('#image-viewer[open] a');
      await page.keyboard.press('Escape');
      report.firstPageHasPreview=true;
    });
    if(view==='workflows')await check('workflow-panels',async()=>{
      await click('[data-wf=go-test]');
      await wait('[data-wf=test]');
      await find('#wf-kind').selectOption('answer');
      await wait('#wf-name');
    });
    if(view==='knowledge')await check('zoom',async()=>{
      for(let i=0;i<12;i++)await click('[data-network-zoom=out]');
      assert.equal(await find('#network-zoom-level').innerText(),'10%');
      await click('[data-network-zoom=reset]');
      assert.equal(await find('#network-zoom-level').innerText(),'100%');
      await click('button[data-network-mode="2d"]');
      assert.equal(await find('button[data-network-mode="2d"]').getAttribute('aria-pressed'),'true');
    });
    if(view==='tasks')await check('task-pause',async()=>{
      if(await find('#task-auto').isChecked())await find('#task-auto').uncheck({timeout:5000});
      assert.equal(await find('#task-auto').isChecked(),false);
    });
    if(await find('#image-viewer[open]').count())await page.keyboard.press('Escape');
  }
  await check('theme',async()=>{
    const prior=await find('#theme').getAttribute('aria-pressed');
    await click('#theme');assert.notEqual(await find('#theme').getAttribute('aria-pressed'),prior);
    await click('#theme');assert.equal(await find('#theme').getAttribute('aria-pressed'),prior);
  });
  assert.equal(Object.keys(report.screens).length,13);
  assert.deepEqual([report.errors,report.blocked,report.failed.length],[0,0,0]);
} catch(error) {
  process.exitCode=1;
  console.error('Check incomplete',step,error.name);
} finally {
  fs.writeFileSync(path.join(folder,'live-ui.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
  await browser.close();
}
