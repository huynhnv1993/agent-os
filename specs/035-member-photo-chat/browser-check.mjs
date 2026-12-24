import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {SandboxFs} from '../../dist/security/sandbox-fs.js';
import {AccountArchiveStore} from '../../dist/storage/account-archive-store.js';
import {ConsoleData} from '../../dist/admin/console-data.js';
import {createConsoleServer} from '../../dist/admin/console-server.js';
const {chromium}=createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT || '.', 'package.json'))('playwright');
const testLive=process.argv.includes('--live');
const browser=await chromium.launch({channel:'chrome',headless:true});
let server,origin='http://127.0.0.1:59009',generations=0;
try {
 if (!testLive) {
  const sandbox=new SandboxFs(fs.mkdtempSync(path.join(os.tmpdir(),'admin-photo-')));
  await sandbox.ensureRoot();
  const store=new AccountArchiveStore(sandbox,'91',0);
  for (const id of [-1001,-1002]) {
   await store.write(store.group(id)+'/group.json',{chatId:id,title:'Group '+id,protected:false});
   for(const senderId of ['7','8']) await store.saveMessage({chatId:id,messageId:Number(senderId),text:'Fixture',outgoing:false,senderId,date:'2026-12-16',raw:{}});
  }
  const identities={read:async userId=>({userId,displayName:userId===7?'Minh Tuấn':'Sang Le',username:'fixture_'+userId})};
  const avatars={read:async userId=>({mime:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')})};
  ({server}=createConsoleServer(new ConsoleData(sandbox,{},avatars,identities),path.resolve('src/admin/web'),{generate:async()=>{generations++;throw Error('unexpected inference')}}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 }
 const page=await browser.newPage({viewport:{width:375,height:820}});
 const errors=[],posts=[],pictures=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.method()==='POST')posts.push(new URL(r.url()).pathname)});
 page.on('response',r=>{if(new URL(r.url()).pathname==='/api/avatar')pictures.push({status:r.status(),group:new URL(r.url()).searchParams.get('group')})});
 await page.goto(origin+'/#chat',{waitUntil:'domcontentloaded'});
 const scope=page.locator('#archive-chat-scope');await scope.waitFor({timeout:90000});
 const key=testLive?await scope.locator('option').filter({hasText:process.env.QA_PHOTO_GROUP}).getAttribute('value'):'91:-1001';
 assert.ok(key);await scope.selectOption(key);
 const last=page.locator('.archive-chat-turn').last();
 const ask=async q=>{await page.locator('#archive-chat-question').fill(q);await page.locator('[data-chat-submit]').click()};
 if (!testLive) await page.route('**/api/avatar?**',r=>r.fulfill({status:503,body:'unavailable'}),{times:1});
 const samples=testLive?JSON.parse(process.env.QA_PHOTO_CASES):[['cho tôi ảnh avatar của anh tuấn','@fixture_7'],['cho tôi ảnh mặt anh sáng','@fixture_8']];
 const results=[];
 for (const [question,handle] of samples) {
   await ask(question);
   const marker=last.locator('[data-chat-part="status"]');
   await page.waitForFunction(()=>{const e=[...document.querySelectorAll('[data-chat-part="status"]')].at(-1);return e?.textContent.includes('Tra hồ sơ')||e?.closest('article')?.querySelector('[data-chat-part="reply"] p')},null,{timeout:200000});
   assert.ok((await marker.innerText()).includes('Tra hồ sơ'),'Expected direct profile lookup');
   assert.ok((await last.locator('[data-chat-part="reply"] p').innerText()).toLowerCase().includes(handle.toLowerCase()),'Unexpected profile label');
   const retry=last.locator('[data-avatar-retry]');
   const image=last.locator('.archive-chat-avatar img');
   if (!testLive && !results.length) await retry.waitFor({timeout:15000});
   await Promise.race([retry.waitFor({timeout:75000}),image.evaluate(i=>i.decode()).catch(()=>retry.waitFor({timeout:75000}))]);
   if (await retry.isVisible()) await retry.click();
   const size=await image.evaluate(async i=>{await i.decode();return [i.naturalWidth,i.naturalHeight]});
   assert.ok(size[0]>0&&size[1]>0);assert.equal(new URL(await image.getAttribute('src'),origin).searchParams.get('group'),key);
   results.push({correctHandle:true,size});
 }
 assert.equal(generations,0);assert.ok(posts.every(p=>p==='/api/chat'));assert.equal(posts.length,2);
 assert.ok(pictures.every(p=>p.group===key));assert.equal(pictures.filter(p=>p.status===200).length,2);
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.equal(overflow,0);assert.deepEqual(errors,[]);
 await scope.selectOption('all');assert.equal(await page.locator('.archive-chat-avatar').count(),0);
 const report={at:new Date().toISOString(),live:testLive,results,photoStatus:pictures.map(p=>p.status),clearedOnSwitch:true,posts,overflow,errors};
 console.log(report);
 if(testLive)fs.writeFileSync('specs/035-member-photo-chat/live-check.json',JSON.stringify(report,null,2));
} catch (e) {console.error(e.name,e.message.split('\n')[0],e.stack?.split('\n').filter(s=>s.includes('browser-check.mjs')).at(-1));process.exitCode=1;}
finally {await browser.close();server?.closeAllConnections();server?.close();}
