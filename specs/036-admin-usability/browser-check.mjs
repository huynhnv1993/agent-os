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
const mode=process.argv[2] || 'after';
assert.ok(['before','preview','after','identity','draft','candidate','viewer'].includes(mode),'Unsupported check mode');
const qa=path.resolve('.gstack/design-reports/screenshots',mode);
fs.mkdirSync(qa,{recursive:true});
const root=fs.mkdtempSync(path.join(os.tmpdir(),'owner-console-'));
const sandbox=new SandboxFs(root);await sandbox.ensureRoot();
const store=new AccountArchiveStore(sandbox,'91',0);
for(const [i,title] of ['Ban điều hành','Sản phẩm & trải nghiệm khách hàng','Dự án Sao Mai','Nghiên cứu dữ liệu','Vận hành khu vực phía Nam','Truyền thông','Đội phát triển','Thiết kế'].entries()){
 const chatId=-1001-i;
 await store.write(store.group(chatId)+'/group.json',{chatId,title,protected:false});
 for(let j=0;j<10+i;j++)await store.saveMessage({chatId,messageId:30+j,text:'Bản tin thử nghiệm về kế hoạch bàn giao sản phẩm hằng tháng.',senderId:String(j%3+1),outgoing:false,date:'2026-12-16T02:00:00Z',raw:{}});
}
const identities={read:async userId=>({userId,displayName:['','Minh Anh','Nam Hà','Nguyễn An'][userId],username:'demo_'+userId})};
const {samplePhoto,checkViewer}=await import('./viewer-check.mjs');
let photo;
const {server}=createConsoleServer(new ConsoleData(sandbox,{},{read:async()=>({mime:'image/png',body:photo})},identities),path.resolve('src/admin/web'),{generate:async()=>{throw Error('Unexpected inference')}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({channel:'chrome',headless:true});
const results=[],errors=[],posts=[];
try{
 const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
 photo=await samplePhoto(page,900,1200);
 page.setDefaultTimeout(8000);
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.method()!=='GET')posts.push(new URL(r.url()).pathname)});
 await page.goto(origin);
 await page.locator('.metrics').first().waitFor();
 if(mode==='viewer'){
   await checkViewer({page,origin,qa,posts});
   assert.deepEqual(errors,[]);
 }else if(mode==='draft'){
   const {checkChatDraft}=await import('./draft-check.mjs');
   await checkChatDraft({page,origin,qa,posts});
   assert.deepEqual(errors,[]);
 }else if(mode==='identity'){
   const {checkMembers}=await import('./member-check.mjs');
   await checkMembers({page,origin,qa,posts});
   assert.deepEqual(errors,[]);
 }else{
 const views=['overview','groups','messages','media','members','chat','knowledge','rag','diagnostics','jobs','tasks','workflows','config'];
 const shots=[];
 for(const view of views){
   if(view!=='overview'){
    const target=view==='messages'?'#group-table [data-group]':'#workspace-nav [data-view="'+view+'"]';
    await page.locator(target).first().click();
    await page.locator('main[data-page="'+view+'"] h1').waitFor();
    await page.locator('#view-body>.loading').waitFor({state:'hidden'});
    const ready={chat:'#archive-chat-scope',workflows:'#wf-name',tasks:'#task-list .pagination',members:'.member-profile summary',knowledge:'#knowledge-map'};
    if(ready[view])await page.locator(ready[view]).first().waitFor();
   }
   for(const width of [375,768,1024,1440]){
     await page.setViewportSize({width,height:width===375?812:900});
     await page.evaluate(()=>window.scrollTo(0,0));
     const row=await page.evaluate(()=>{
       const controls=[...document.querySelectorAll('button,select,input,textarea,summary,a.btn')].filter(e=>e.checkVisibility()&&e.offsetWidth&&e.offsetHeight);
       const undersized=e=>e.offsetWidth<44||e.offsetHeight<44;
       const narrow=controls.filter(e=>undersized(e)&&!(e.matches('input[type=checkbox]')&&e.labels?.length&&[...e.labels].some(label=>!undersized(label))));
       const heading=document.querySelector('h1');
       const body=document.querySelector('#view-body,.metrics,#group-table,#archive-chat-question,#task-center');
       return {width:innerWidth,rawSmall:controls.filter(undersized).length,overflow:document.documentElement.scrollWidth-innerWidth,heading:heading?.innerText,
         top:Math.round(body?.getBoundingClientRect().top||0),small:narrow.length,controls:controls.length,
         firstSmall:[...new Set(narrow.map(e=>e.className||e.tagName))].slice(0,5),error:!!document.querySelector('.error-box:not(:empty)')};
     });
     results.push({view,...row});
     if(width===1440||width===375){
       const filename=view+'-'+width+'.jpg';
       await page.screenshot({path:path.join(qa,filename),type:'jpeg',quality:84,animations:'disabled'});
       shots.push(filename);
     }
   }
 }
 const report={results,errors,posts};
 fs.writeFileSync(path.join(qa,'checks.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({errors,posts,count:results.length,overflow:results.filter(v=>v.overflow).map(v=>v.view+v.width+'+'+v.overflow),small:results.reduce((n,r)=>n+r.small,0)}));
 const sheet=await browser.newPage();
 for(const width of [375,1440]){
   const files=shots.filter(f=>f.endsWith(width+'.jpg'));
   const cw=width===375?185:390,ch=width===375?402:244,cols=width===375?5:3;
   const url=await sheet.evaluate(async({images,cw,ch,cols})=>{
     const c=document.createElement('canvas');c.width=cols*(cw+5);c.height=Math.ceil(images.length/cols)*(ch+5);
     const g=c.getContext('2d');g.fillStyle='#9da8a5';g.fillRect(0,0,c.width,c.height);
     for (const [j,img] of images.entries()){const i=new Image();i.src=img;await i.decode();g.drawImage(i,(j%cols)*(cw+5),Math.floor(j/cols)*(ch+5),cw,ch);}
     return c.toDataURL('image/jpeg',.9);
   },{images:files.map(f=>'data:image/jpeg;base64,'+fs.readFileSync(path.join(qa,f),'base64')),cw,ch,cols});
   fs.writeFileSync(path.join(qa,'sheet-'+width+'.jpg'),Buffer.from(url.split(',')[1],'base64'));
 }
 assert.deepEqual(errors,[]);assert.deepEqual(posts,[]);
 if(mode!=='before'){
   assert.equal(results.length,52);
   assert.deepEqual(results.filter(v=>v.overflow||v.small||v.error||!v.heading),[]);
   const {checkFlows}=await import('./flows.mjs');
   await checkFlows({page,origin,qa,posts,photo});
   for(const [module,fn] of [['member-check','checkMembers'],['draft-check','checkChatDraft'],['viewer-check','checkViewer']]){
     const probe=await browser.newPage({viewport:{width:375,height:812},reducedMotion:'reduce'});
     probe.setDefaultTimeout(10000);
     const sent=[];
     probe.on('pageerror',e=>errors.push(e.message));
     probe.on('request',r=>{if(r.method()!=='GET')sent.push(new URL(r.url()).pathname)});
     try{await (await import('./'+module+'.mjs'))[fn]({page:probe,origin,qa,posts:sent});}
     finally{await probe.close();}
   }
   assert.deepEqual(errors,[]);
 }
 }
} finally {await browser.close();server.closeAllConnections();server.close();}
