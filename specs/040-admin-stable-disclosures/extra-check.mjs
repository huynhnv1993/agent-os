// Reuses the isolated UI and archive. No POST reaches any network endpoint.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export async function checkPanels({page,origin,folder,mode,frame,find}) {
  const results=[];
  const navigate=async view=>{await page.goto(origin+'/?fixture='+view+'#'+view,{waitUntil:'domcontentloaded'});};
  const size=async width=>{
    await page.setViewportSize({width,height:width<651?812:920});
    await frame();
  };
  const widths=[1440,921,768,651,375,320];
  const isFocused=control=>control.evaluate(el=>el===document.activeElement);
  const isOpen=el=>el.tagName==='SUMMARY'?el.parentElement.open:el.getAttribute('aria-expanded')==='true';
  async function check(name,selector,target,screenWidths=widths){
    const control=find(selector),panel=find(target);
    await size(screenWidths[0]); await control.waitFor();
    for(const width of screenWidths){
      await size(width);
      await control.evaluate(el=>el.scrollIntoView({block:'center'}));
      await frame();
      const box=()=>control.evaluate(el=>{
        const {x,y,width,height}=el.getBoundingClientRect();
        return [x,y,width,height,scrollY];
      });
      const start=await box();
      const click=()=>page.mouse.click(start[0]+start[2]/2,start[1]+start[3]/2);
      assert.equal(await control.evaluate(isOpen),false,name+' closed');
      assert.ok(!await panel.isVisible(),name+' hidden');
      await click();
      await frame();
      const opened=await box();
      assert.ok(await control.evaluate(isOpen)&&await panel.isVisible(),name+' opened at '+width);
      const under=await control.evaluate((el,[x,y,w,h])=>el.contains(document.elementFromPoint(x+w/2,y+h/2)),start);
      if(under)await click();else await control.click();
      await frame();
      const closed=await box();
      const max=Math.max(...[opened,closed].flatMap(coords=>coords.map((v,i)=>Math.abs(v-start[i]))));
      results.push({name,width,max,under,focus:await isFocused(control),closed:!await control.evaluate(isOpen)&&!await panel.isVisible(),
        overflow:await page.evaluate(()=>Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth))});
    }
  }
  const job={id:'test-id',group:'91:-1001',label:'Lập chỉ mục',title:'Nhóm thử',phase:'waiting',status:'running',
    detail:'Đã ghi nhận',trace:[{id:'read',status:'done',count:1,detail:'Dữ liệu thử'}]};
  await page.route('**/api/actions?**',route=>route.fulfill({json:{jobs:[job]}}));
  await navigate('messages');
  await find('#message-query').waitFor();
  await check('menu','#nav-toggle','#workspace-nav',[920,768,651,375,320]);
  await check('progress','.context-jobs>summary','#job-feed');
  await check('message','.message details>summary','.message details p');
  await navigate('knowledge');
  await find('#network-zoom-level').waitFor();
  await check('catalog','.network-catalog>summary','.network-catalog>:nth-child(2)');
  // Exercise an actual update with changed receipt text, while focused on a nested disclosure.
  let revision=0;
  await page.route('**/api/task-monitor*',route=>route.fulfill({json:{
    items:[{...job,detail:'Lần '+(++revision),trace:[{...job.trace[0],detail:'Nguồn '+revision}]}],
    observedAt:new Date().toISOString(),groups:[],actions:[],total:1,matched:1,offset:0,historical:0,
    worker:{state:'alive'},counts:{active:0,waiting:1,queued:0,retrying:0,failed:0,completed:0,worker_unavailable:0}
  }}));
  await navigate('tasks');
  await check('task','.task-row>summary','.task-detail');
  await find('#task-auto').uncheck();
  const row=find('.task-row>summary'),trace=find('.task-row .job-trace>summary');
  await row.click();
  await check('trace','.task-row .job-trace>summary','.task-row .job-trace>ol');
  const refresh=async()=>{
    const next=revision+1;
    await page.evaluate(()=>document.getElementById('task-refresh').click());
    await page.waitForFunction(n=>document.querySelector('.task-row .job-trace ol')?.textContent.includes('Nguồn '+n),next);
    await frame();
  };
  await trace.click();
  await refresh();
  const kept={traceFocus:await isFocused(trace),traceOpen:await trace.evaluate(isOpen),rowOpen:await row.evaluate(isOpen)};
  await row.click();
  await refresh();
  kept.rowFocus=await isFocused(row);
  kept.rowClosed=!await row.evaluate(isOpen);
  await page.keyboard.press('Enter');
  kept.enterReopens=await row.evaluate(isOpen);
  kept.nestedState=await trace.evaluate(isOpen);
  const defects=results.filter(r=>!r.focus||!r.closed||!r.under||r.max>1||r.overflow);
  const report={at:new Date().toISOString(),mode,results,kept,failed:defects.length};
  fs.writeFileSync(path.join(folder,mode+'.json'),JSON.stringify(report,null,2)+'\n');
  console.log({cases:results.length,defects,kept});
  if(mode!=='extra-before'){assert.deepEqual(defects,[]);assert.ok(Object.values(kept).every(Boolean));}
}
