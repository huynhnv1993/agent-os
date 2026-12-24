import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import os from 'node:os';
import {createRequire} from 'node:module';
import {SandboxFs} from '../../dist/security/sandbox-fs.js';
import {AccountArchiveStore} from '../../dist/storage/account-archive-store.js';
import {ConsoleData} from '../../dist/admin/console-data.js';
import {createConsoleServer} from '../../dist/admin/console-server.js';
const {chromium}=createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT || '.', 'package.json'))('playwright');
const qa=path.resolve('.gstack/qa-reports');
fs.mkdirSync(path.join(qa,'screenshots'),{recursive:true});
const root=fs.mkdtempSync(path.join(os.tmpdir(),'admin-chat-browser-'));
const sandbox=new SandboxFs(root);await sandbox.ensureRoot();
const store=new AccountArchiveStore(sandbox,'91',0);
for(const [chatId,title] of [[-1001,'Nhóm thử nghiệm'],[-1002,'Dự án mẫu']]){
 await store.write(store.group(chatId)+'/group.json',{chatId,title,protected:false});
 await store.saveMessage({chatId,messageId:11,text:chatId===-1001?'Alpha đã hoàn thành':'Beta đã cập nhật',outgoing:false,date:'2026-12-16',raw:{}});
}
let calls=0,release;
const {server}=createConsoleServer(new ConsoleData(sandbox,{}),path.resolve('src/admin/web'),{generate:async(prompt,opts)=>{
 calls++;
 assert.deepEqual(opts.context.allowedActions,[]);
 if(calls===1)await new Promise(resolve=>{release=resolve});
 assert.notEqual(prompt.includes('Alpha'),prompt.includes('Beta'));return {text:(prompt.includes('Beta')?'Beta':'Alpha')+' [S1].'};
}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1366,height:880}});
 const errors=[],posts=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 page.on('request',r=>{if (r.method()==='POST')posts.push(new URL(r.url()).pathname)});
 await page.goto(origin+'/#chat');
 const scope=page.locator('#archive-chat-scope'),textarea=page.locator('#archive-chat-question');
 const take=async name=>page.screenshot({path:path.join(qa,'screenshots',name+'.png'),fullPage:true});
 await scope.selectOption('91:-1001');

 const requestScopes=[];
 page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/api/chat'))requestScopes.push(r.postDataJSON().scope)});
 const ask=async()=>{await textarea.fill('Tóm tắt nội dung gần đây');await page.locator('[data-chat-submit]').click()};
 await ask();await page.locator('.archive-chat-preview').waitFor();
 await scope.selectOption('91:-1002');
 assert.equal(await page.locator('.archive-chat-turn').count(),0);
 await ask();await page.locator('[data-chat-part=reply] p').waitFor();
 release();
 const reply=await page.locator('[data-chat-part=reply]').innerText();
 assert.match(reply,/Beta/);
 assert.deepEqual(requestScopes,['91:-1001','91:-1002']);
 console.log('switched during pending generation:',reply,requestScopes);
 await page.locator('[data-view=groups]').click();
 await page.locator('[data-group="91:-1001"]').first().click({timeout:10000});
 await page.locator('[data-view=chat]').click();
 await scope.waitFor();const value=await scope.inputValue();
 console.log({requestedFromGroupPage:'91:-1001',displayed:value,errors});
 assert.equal(value,'91:-1001');
 assert.match(await scope.locator('option:checked').innerText(),/-1001/);
 assert.equal(await page.locator('.archive-chat-turn').count(),1);
 await page.getByText('Đã trả lời trong admin.').waitFor({timeout:30000});
 assert.match(await page.locator('[data-chat-part=reply]').innerText(),/Alpha/);
 await page.route('**/api/chat?**',async route=>{
   const upstream=await route.fetch();
   const payload=await upstream.json();
   await route.fulfill({response:upstream,json:{...payload,scope:'91:-1002',answer:'wrong-scope'}});
 });
 await page.locator('[data-chat-new]').click();
 await ask();
 await page.getByText('Phạm vi kết quả không khớp',{exact:false}).waitFor({timeout:25000});
 assert.equal(await page.locator('[data-chat-part=reply]').innerText(),'');
 assert.equal(await page.locator('.archive-chat-sources').count(),0);
 assert.deepEqual(errors,[]);
 console.log('Late response isolated, navigation and wrong-scope rejection passed');
}finally{release?.();await browser.close();server.closeAllConnections();server.close();}
