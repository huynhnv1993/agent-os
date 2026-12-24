// Read-only Chrome check. Overlay only the verified candidate's static assets in this temporary browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';

const groupName=process.env.QA_PHOTO_GROUP?.trim(), handle=process.env.QA_PHOTO_HANDLE?.trim();
assert.ok(groupName && /^@[a-zA-Z0-9_]+$/.test(handle||''),'Supply QA_PHOTO_GROUP and QA_PHOTO_HANDLE.');
const {chromium}=createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT||'.','package.json'))('playwright');
const folder='specs/037-member-photo-requests';
const {directory}=JSON.parse(fs.readFileSync(path.join(folder,'candidate.json'),'utf8'));
const release=JSON.parse(fs.readFileSync(path.join(directory,'release.json'),'utf8'));
const report=JSON.parse(fs.readFileSync(path.join(folder,'candidate-check.json'),'utf8'));
assert.equal(report.candidate,release.candidateImage);
const assets=new Map();
for(const item of release.files.filter(f=>f.path.startsWith('src/admin/web/'))){
  const name=path.basename(item.path);
  const body=fs.readFileSync(path.join(release.context,item.path));
  assert.equal(createHash('sha256').update(body).digest('hex'),item.sha256);
  assets.set(name==='index.html'?'/':'/'+name,body);
}
const origin='http://127.0.0.1:59009';
const browser=await chromium.launch({channel:'chrome',headless:true});
let step='navigation',blocked=0,errors=0;
const statuses={},since=Date.now();
const seen=new Set(),apiCalls=new Map();
try{
  const page=await browser.newPage({viewport:{width:375,height:812},reducedMotion:'reduce'});
  page.setDefaultTimeout(150000);
  page.on('response',resp=>{
    const pathname=new URL(resp.url()).pathname;
    if(pathname.startsWith('/api/'))statuses[pathname]=[resp.status(),Date.now()-since];
  });
  page.on('pageerror',()=>errors++);
  // Start through the console's normal top-level navigation before overlaying any assets.
  await page.goto(origin+'/#chat',{waitUntil:'domcontentloaded',timeout:60000});
  await page.locator('#archive-chat-scope').waitFor();
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin||req.method()!=='GET'){
      blocked++;return route.abort();
    }
    if(url.pathname.startsWith('/api/'))apiCalls.set(url.pathname,(apiCalls.get(url.pathname)||0)+1);
    if(!assets.has(url.pathname))return route.continue();
    const response=await route.fetch();
    if(!response.ok())return route.fulfill({response});
    seen.add(url.pathname);
    await route.fulfill({response,body:assets.get(url.pathname)});
  });
  const find=selector=>page.locator(selector);
  await page.goto('about:blank');
  await page.goto(origin+'/#groups',{waitUntil:'domcontentloaded',timeout:60000});
  step='choose group';
  await page.locator('#group-filter,.error-box').first().waitFor({state:'visible'});
  assert.equal(await page.locator('.error-box').count(),0);
  step='filter groups';
  await find('#group-filter').fill(groupName);
  const chatButton=find('#group-table [data-chat-group]');
  assert.equal(await chatButton.count(),1);
  const key=await chatButton.getAttribute('data-chat-group');
  step='open group chat';
  await chatButton.click();
  await find('#archive-chat-scope').waitFor();
  assert.ok(await find('#archive-chat-scope').inputValue()===key);
  step='draft and group switch';
  const shortcut=page.getByRole('button',{name:'Avatar',exact:true});
  await shortcut.click();
  assert.equal(await find('#archive-chat-question').inputValue(),'Avatar của ');
  await find('#archive-chat-scope').selectOption('all');
  assert.equal(await shortcut.count(),0);
  assert.equal(await find('#archive-chat-question').inputValue(),'');
  await find('#archive-chat-scope').selectOption(key);
  assert.equal(await find('#archive-chat-question').inputValue(),'Avatar của ');
  step='member lookup';
  await find('#nav-toggle').click();
  await find('#workspace-nav [data-view=members]').click();
  await find('#member-filter').fill(handle);
  assert.ok(await find('#group-select').inputValue()===key);
  const member=find('.member-profile:visible').filter({hasText:handle});
  await member.first().waitFor({timeout:90000});
  assert.equal(await member.count(),1);
  await member.locator('summary').first().click();
  step='preview';
  const open=member.locator('[data-open-avatar]');
  await open.waitFor({timeout:60000});
  const photo=new URL(await open.getAttribute('href'),origin);
  assert.ok(photo.searchParams.get('group')===key);
  await open.click();
  const dialog=find('#image-viewer[open]');
  await dialog.locator('a').waitFor();
  assert.ok((await dialog.locator('h2').textContent()).toLowerCase().includes(handle.toLowerCase()));
  const size=await dialog.locator('img').evaluate(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight];});
  assert.ok(size.every(n=>n>0));
  await page.keyboard.press('Escape');
  assert.equal(await find('#image-viewer img,#image-viewer a[href]').count(),0);
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  assert.deepEqual({blocked,errors,overflow},{blocked:0,errors:0,overflow:0});
  assert.ok(seen.has('/')&&seen.has('/app.js')&&seen.has('/chat.js'));
  const summary={at:new Date().toISOString(),candidate:report.candidate,mode:'browser-only static overlay',liveAPI:true,
    matchedScope:true,independentDraft:true,matchedHandle:true,previewDimensions:size,cleared:true,nonGetRequests:blocked,errors,overflow,
    assets:seen.size,reads:Object.fromEntries(apiCalls),responses:statuses};
  fs.writeFileSync(path.join(folder,'read-only-check.json'),JSON.stringify(summary,null,2)+'\n');
  console.log(summary);
}catch(e){
  console.error('Read-only check stopped at',step,e.name,'page errors',errors,'blocked',blocked,'assets',seen.size,'API reads',Object.fromEntries(apiCalls),statuses);
  process.exitCode=1;
}finally{await browser.close();}
