import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const {chromium}=createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT||'.','package.json'))('playwright');
const origin='http://127.0.0.1:59009';
const browser=await chromium.launch({channel:'chrome',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:960}});
const data={at:new Date().toISOString(),rows:[],errors:0};
const label=process.argv[2]||'check';
assert.ok(/^[a-z-]+$/.test(label));
const begin=Date.now();
page.on('pageerror',()=>data.errors++);
await page.route('**/*',r=>r.request().method()==='GET'&&new URL(r.request().url()).origin===origin?r.continue():r.abort());
page.on('response',response=>{
 const url=new URL(response.url());
 if(url.pathname.startsWith('/api/'))console.log(url.pathname,response.status(),Date.now()-begin);
});
try {
  await page.goto(origin+'/#config',{waitUntil:'domcontentloaded'});
  const group=await page.locator('#group-select option').evaluateAll((items,title)=>items.filter(i=>i.textContent.includes(title)).map(el=>el.value),process.env.QA_PHOTO_GROUP);
  const key=group.length===1?group[0]:await page.evaluate(async title=>(await (await fetch('/api/groups')).json()).groups.find(g=>g.title===title)?.key,process.env.QA_PHOTO_GROUP);
  assert.ok(key);
  const root='/api/members?'+new URLSearchParams({group:key,preview:1});
  const sample=await page.evaluate(async url=>await (await fetch(url)).json(),root);
  assert.ok(sample.items?.length);
  console.log('preview',sample.items.length,Date.now()-begin);
  for(const item of sample.items){
    const params=new URLSearchParams({group:key,user:item.userId,message:item.archive.messageId});
    const row=await page.evaluate(async ([query,handle])=>{
      const fetchTimed=async name=>{
        const start=performance.now();
        try{
          const response=await fetch('/api/'+name+'?'+query,{signal:AbortSignal.timeout(20000)});
          const ms=Math.round(performance.now()-start);
          if(!response.ok) {
            const {error}=await response.json();
            return {ms,status:response.status,reason:/phạm vi|nguồn/.test(error)?'scope':/Telegram/.test(error)?'telegram':'other'};
          }
          if(name==='avatar'){
            const img=await createImageBitmap(await response.blob());
            return {ms,status:response.status,size:[img.width,img.height]};
          }
          const info=await response.json();
          return {ms,status:response.status,source:info.source,deleted:!!info.deleted,match:('@'+info.username)===handle};
        } catch(e){return {error:e.name};}
      };
      const [photo,member]=await Promise.all([fetchTimed('avatar'),fetchTimed('member-name')]);
      return {photo,member};
    },[params.toString(),process.env.QA_PHOTO_HANDLE]);
    data.rows.push(row);console.log(row);
  }
} finally {
  await browser.close();
  fs.writeFileSync('specs/041-admin-avatar-loading/'+label+'.json',JSON.stringify(data,null,2)+'\n');
}
