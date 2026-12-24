import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';

const {chromium}=createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT||'.','package.json'))('playwright');
const origin='http://127.0.0.1:59009',mode=process.argv[2],title=process.env.QA_PHOTO_GROUP;
assert.ok(title && /^(before|after|warm|control)$/.test(mode));
const browser=await chromium.launch({channel:'chrome',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:1040},reducedMotion:'reduce'});
page.setDefaultTimeout(140000);
const start=Date.now();
const report={at:new Date().toISOString(),image:execFileSync('docker',['inspect','cuc-suc-bot','--format','{{.Image}}'],{encoding:'utf8'}).trim(),mode,errors:0,writes:0,stats:{}};
let stage='directory',since=start;
const phases=new WeakMap(),failures=[];
page.on('pageerror',()=>report.errors++);
page.on('request',req=>phases.set(req,{phase:stage,started:Date.now()}));
page.on('response',res=>{
  const endpoint=new URL(res.url()).pathname;
  if(!endpoint.startsWith('/api/'))return;
  const {phase,started}=phases.get(res.request())||{phase:stage,started:since};
  const key=phase+endpoint+' '+res.status();
  const row=report.stats[key]??={count:0,min:Infinity,max:0};
  const ms=Date.now()-started;row.count++;row.min=Math.min(row.min,ms);row.max=Math.max(row.max,ms);
  if(endpoint==='/api/avatar'&&res.status()>=400)failures.push(res.json().then(body=>{
    const reason=/phạm vi|nguồn/.test(body.error)?'scope':/Telegram/.test(body.error)?'telegram':'other';
    row[reason]=(row[reason]||0)+1;
  }).catch(()=>{}));
});
await page.route('**/*',route=>{
  const r=route.request();
  if(r.method()==='GET'&&new URL(r.url()).origin===origin)return route.continue();
  report.writes++;return route.abort();
});
const snap=()=>page.evaluate(()=>{
  const pics=[...document.querySelectorAll('img.member-avatar')];
  const seen=pics.filter(p=>p.complete&&p.naturalWidth>0&&!p.hidden&&p.getBoundingClientRect().width>0&&getComputedStyle(p).opacity==='1');
  const ids=arr=>new Set(arr.map(p=>p.closest('[data-avatar-user]').dataset.avatarUser)).size;
  const total=document.querySelectorAll('.member-profile').length;
  return {total,images:pics.length,unique:ids(pics),loaded:seen.length,uniqueLoaded:ids(seen),failed:pics.filter(p=>p.hidden).length,
    pending:pics.filter(p=>!p.complete).length,hasMessage:pics.filter(p=>new URL(p.src).searchParams.has('message')).length,
    decodedButInvisible:pics.filter(p=>p.complete&&p.naturalWidth&&!seen.includes(p)).length,
    names:document.querySelectorAll('[data-name-state=ready]').length};
});
const settle=async()=>{
  const pics=page.locator('img.member-avatar');
  if(await pics.count())await pics.last().scrollIntoViewIfNeeded();
  const ready=await page.waitForFunction(()=>[...document.querySelectorAll('img.member-avatar')].every(i=>i.complete),null,{timeout:65000}).then(()=>true,()=>false);
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  return {...await snap(),ready,ms:Date.now()-since};
};
try{
  await page.goto(origin+'/#groups',{waitUntil:'domcontentloaded'});
  await page.locator('#group-filter').fill(title);
  const button=page.locator('#group-table .group-name');
  assert.equal(await button.count(),1);
  report.directoryMs=Date.now()-start;
  const group=await button.getAttribute('data-group');
  assert.ok(group);
  stage='messages';since=Date.now();
  await button.click();
  await page.locator('#message-query').waitFor();
  report.messagesMs=Date.now()-since;
  report.messages=await settle();
  stage='members';since=Date.now();
  await page.locator('.group-context [data-view=members]').click();
  await page.locator('#member-filter').waitFor();
  report.firstMs=Date.now()-since;
  report.first=await snap();
  assert.ok(await page.locator('#group-select').inputValue()===group);
  const firstImage=page.locator('.member-avatar.is-loaded').first().waitFor({timeout:48000}).then(()=>Date.now()-since,()=>null);
  await page.locator('#member-coverage[data-preview]').waitFor({state:'detached'});
  report.fullMs=Date.now()-since;
  report.firstPhotoMs=await firstImage;
  report.members=await settle();
  assert.ok(await page.locator('#group-select').inputValue()===group);
  if(process.env.QA_PHOTO_HANDLE){
    const named=page.locator('.member-profile').filter({hasText:process.env.QA_PHOTO_HANDLE});
    report.targetPhotos=await named.locator('img.is-loaded:visible').count();
  }
  await Promise.allSettled(failures);
  assert.equal(report.errors+report.writes,0);
}catch(error){report.problem=error.name;process.exitCode=1;}
finally{await browser.close();fs.writeFileSync('specs/041-admin-avatar-loading/'+mode+'.json',JSON.stringify(report,null,2)+'\n');console.log(report);}
