// A delayed response, rather than a timer, determines when totals can become visible.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SandboxFs } from '../../dist/security/sandbox-fs.js';
import { AccountArchiveStore } from '../../dist/storage/account-archive-store.js';
import { ConsoleData } from '../../dist/admin/console-data.js';
import { createConsoleServer } from '../../dist/admin/console-server.js';

const { chromium } = createRequire(path.resolve(process.env.PLAYWRIGHT_ROOT || '.', 'package.json'))('playwright');
const out = path.resolve('.gstack/design-reports/screenshots/directory');
fs.mkdirSync(out,{recursive:true});
const sandbox = new SandboxFs(fs.mkdtempSync(path.join(os.tmpdir(),'directory-fixture-')));
await sandbox.ensureRoot();
const key = '92:-1001';
for (const account of ['91','92']) {
  const store = new AccountArchiveStore(sandbox,account,0);
  await store.write(store.group(-1001)+'/group.json',{chatId:-1001,title:'Đội vận hành',protected:false});
  for (let i=0; i<Number(account)-90; i++) await store.saveMessage({
    chatId:-1001,messageId:30+i,text:'Bản tin '+account,senderId:'7',outgoing:false,date:'2026-12-16T02:00:00Z',raw:{}
  });
}
const data = new ConsoleData(sandbox,{},undefined,{read:async userId=>({userId,displayName:'Mai',username:'demo_7'})});
const {server} = createConsoleServer(data,path.resolve('src/admin/web'));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin = 'http://127.0.0.1:'+server.address().port;
const browser = await chromium.launch({channel:'chrome',headless:true});
const errors=[],writes=[],seen=[],checks=[];
const page=await browser.newPage({viewport:{width:375,height:812},reducedMotion:'reduce'});
page.setDefaultTimeout(10000);
page.on('pageerror',error=>errors.push(error.message));
page.on('request',req=>{
  const u=new URL(req.url());
  if (req.method()!=='GET' || u.origin!==origin) writes.push([req.method(),u.pathname]);
  if (u.pathname.startsWith('/api/')) seen.push(u.pathname);
});
const find=s=>page.locator(s);
const input=find('#group-filter'),scope=find('#group-select');
const button=find('[data-chat-group="'+key+'"]');
const row=find('tr[data-scope="'+key+'"]');
const take=async name=>{
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
  checks.push(name);
  await page.screenshot({path:path.join(out,name+'.jpg'),quality:91,animations:'disabled'});
};
const goto=async view=>page.goto(origin+'/#'+view,{waitUntil:'domcontentloaded'});
const nav=async view=>{
  if(await find('#nav-toggle').isVisible()) await find('#nav-toggle').click();
  await find('#workspace-nav [data-view="'+view+'"]').click();
  await find('#content[data-page="'+view+'"] h1').waitFor();
};
const statsUrl='**/api/overview*';
const holdNext=async()=>{
  const {promise,resolve}=Promise.withResolvers();
  await page.route(statsUrl,route=>{resolve(route);},{times:1});
  return {route:promise};
};
const fixture = await data.overview();
try {
  const first = await holdNext();
  await goto('groups');
  await input.waitFor();
  const held = await first.route;
  assert.equal(await find('.group-name').count(),2);
  assert.equal(await find('tr .count-placeholder').count(),8);
  assert.equal(await find('[data-bulk]:enabled').count(),0);
  assert.ok(!seen.includes('/api/bulk-status'));
  await input.fill('doi van hanh');
  await take('loading-mobile');
  await input.fill('92:-1001');
  assert.equal(await find('.group-name').count(),1);
  const compactRequest=page.waitForRequest(req=>new URL(req.url()).pathname==='/api/bulk-status');
  await find('.bulk-controls > details > summary').click();
  assert.equal(new URL((await compactRequest).url()).searchParams.get('compact'),'1');
  await find('#bulk-read-status').filter({hasText:'Chưa có tác vụ'}).waitFor();
  assert.equal(await find('[data-bulk]:enabled').count(),0);
  await button.focus();
  await held.fulfill({json:fixture});
  await row.locator('td:nth-child(2)').filter({hasText:'2'}).waitFor();
  assert.equal(await input.inputValue(),key);
  assert.ok(await button.evaluate(e=>document.activeElement===e));
  assert.ok(await find('.bulk-controls > details').evaluate(e=>e.open));
  assert.equal(await find('[data-bulk]:enabled').count(),4);
  await find('.bulk-controls > details > summary').click();
  await input.fill('không có kết quả');
  await find('[data-clear-groups]').click();
  assert.equal(await input.inputValue(),'');
  assert.ok(await input.evaluate(e=>document.activeElement===e));
  assert.deepEqual(await find('tbody td:nth-child(2)').allTextContents(),['1','2']);
  await take('ready-mobile');
  assert.ok(seen.includes('/api/bulk-status'));
  const bulkCalls = seen.filter(p=>p==='/api/bulk-status').length;
  assert.equal(bulkCalls,1);

  const later=await holdNext();
  await find('#refresh').click();
  await find('.stats-note').filter({hasText:'Đang tính'}).waitFor();
  await row.locator('.group-name').click();
  await find('#message-query').waitFor();
  assert.equal(await scope.inputValue(),key);
  await page.getByText('Bản tin 92',{exact:true}).first().waitFor();
  await nav('members');
  await find('#member-filter').waitFor();
  assert.equal(await scope.inputValue(),key);
  await nav('media');
  await page.getByText('Chưa có media',{exact:true}).waitFor();
  await nav('groups');
  await button.click();
  await find('#archive-chat-scope').waitFor();
  assert.equal(await find('#archive-chat-scope').inputValue(),key);
  await find('#archive-chat-question').fill('Avatar của Mai');
  const arrival=page.waitForResponse(resp=>new URL(resp.url()).pathname==='/api/overview');
  await (await later.route).fulfill({json:fixture});
  await (await arrival).finished();
  await take('late-chat');
  assert.equal(await find('#archive-chat-question').inputValue(),'Avatar của Mai');
  assert.equal(await find('#archive-chat-scope').inputValue(),key);
  assert.equal(seen.filter(p=>p==='/api/overview').length,2);

  await page.setViewportSize({width:1440,height:900});
  await nav('overview');
  await page.route(statsUrl,r=>r.fulfill({status:503,json:{error:'Unavailable'}}),{times:1});
  await find('#refresh').click();
  await find('[data-retry-stats]').waitFor();
  await take('statistics-error');
  await nav('groups');
  await input.fill('92:');
  await find('[data-retry-stats]').click();
  await row.locator('td:nth-child(2)').filter({hasText:'2'}).waitFor();
  assert.equal(await input.inputValue(),'92:');
  await take('retried-desktop');
  assert.equal(seen.filter(p=>p==='/api/bulk-status').length,bulkCalls);
  await page.route(statsUrl,r=>r.fulfill({json:{...fixture,groups:fixture.groups.filter(g=>g.key!==key)}}),{times:1});
  await find('#refresh').click();
  await find('.stats-note [data-retry]').waitFor();
  assert.equal(await find('[data-bulk]:enabled').count(),0);
  assert.equal(await row.locator('td:nth-child(2)').textContent(),'—');
  await find('.stats-note').filter({hasText:'1 / 2 nhóm'}).waitFor();
  await take('partial-desktop');

  const stale=await holdNext();
  await find('#refresh').click();
  await find('.stats-note').filter({hasText:'Đang tính'}).waitFor();
  const old=await stale.route;
  await find('#refresh').click();
  await row.locator('td:nth-child(2)').filter({hasText:'2'}).waitFor();
  const staleResponse=page.waitForResponse(resp=>new URL(resp.url()).pathname==='/api/overview');
  await old.fulfill({json:{...fixture,groups:[]}});
  await (await staleResponse).finished();
  await take('superseded-refresh');
  assert.equal(await row.locator('td:nth-child(2)').textContent(),'2');

  // A group filter is independent of the message query and survives returning to the list.
  await row.locator('.group-name').click();
  await find('#message-query').waitFor();
  assert.equal(await find('#message-query').inputValue(),'');
  await page.goBack();
  await input.waitFor();
  assert.equal(await input.inputValue(),'92:');
  await take('filter-restored');

  // A failed directory refresh supersedes an older, otherwise complete overview.
  await page.evaluate(()=>{
    const original=window.fetch;
    const gate=Promise.withResolvers();
    window.fetch=async (...args)=>{
      const response=await original(...args);
      if(String(args[0]).startsWith('/api/overview?')) {
        window.releaseCounters=()=>{window.fetch=original;gate.resolve();};
        await gate.promise;
      }
      return response;
    };
  });
  await find('#refresh').click();
  await page.waitForFunction(()=>typeof window.releaseCounters==='function');
  await page.route('**/api/groups*',r=>r.fulfill({status:503,json:{error:'Busy'}}),{times:1});
  await find('#refresh').click();
  await page.getByText(/Chưa làm mới được/).first().waitFor();
  await page.evaluate(()=>window.releaseCounters());
  await row.locator('td:nth-child(2)').filter({hasText:'2'}).waitFor();
  assert.equal(await find('[data-bulk]:enabled').count(),0,'late overview must not unlock a failed directory');
  await nav('overview');
  await nav('groups');
  assert.equal(await find('[data-bulk]:enabled').count(),0);
  await take('refresh-failed-late-overview');
  await find('.stats-note [data-retry]').click();
  await find('[data-bulk]:enabled').first().waitFor({state:'attached'});
  assert.equal(await input.inputValue(),'92:');

  const panel = find('.bulk-controls > details');
  const toggle = panel.locator(':scope > summary');
  const progressUrl = '**/api/bulk-status*';
  const missing = {key:'91:-1001',message:'Chưa đọc được tên nhóm.'};
  await page.route(progressUrl,r=>r.fulfill({json:{groups:[],issues:[missing]}}),{times:1});
  await toggle.click();
  await page.waitForFunction(()=>document.querySelector('[data-retry-bulk], .stats-note [data-retry]'));
  assert.equal(await find('[data-bulk]:enabled').count(),0,'partial progress must block a complete but stale scope');
  assert.equal(await find('.stats-note [data-retry]').count(),1);
  assert.equal(await find('[data-retry-bulk]').count(),0);
  await take('progress-incomplete');
  const directory=await data.groupDirectory();
  await page.route('**/api/groups*',r=>r.fulfill({json:{...directory,groups:directory.groups.filter(g=>g.key===key),issues:[missing]}}),{times:1});
  await find('.stats-note [data-retry]').click();
  await row.locator('td:nth-child(2)').filter({hasText:'2'}).waitFor();
  assert.equal(await find('.stats-note:not(:empty),.directory-warning').count(),1);
  assert.equal(await find('[data-bulk]:enabled').count(),0);
  await take('one-directory-warning');
  await find('.stats-note [data-retry]').click();
  await find('[data-bulk]:enabled').first().waitFor({state:'attached'});
  const pendingNavigation=Promise.withResolvers();
  await page.route(progressUrl,r=>{pendingNavigation.resolve(r);},{times:1});
  await toggle.click();
  const reading=await pendingNavigation.promise;
  const cancelled=page.waitForEvent('requestfailed',req=>req===reading.request());
  await nav('overview');
  await cancelled;
  await reading.abort().catch(()=>{});
  await nav('groups');
  await take('bulk-aborted-on-navigation');
  const slow = Promise.withResolvers();
  await page.route(progressUrl,route=>{slow.resolve(route);},{times:1});
  await toggle.click();
  const pending = await slow.promise;
  const aborted = page.waitForEvent('requestfailed', req=>req===pending.request());
  await toggle.click();
  await aborted;
  await pending.abort().catch(()=>{});
  assert.equal(await panel.evaluate(e=>e.open),false);
  await page.route(progressUrl,r=>r.fulfill({status:503,json:{error:'Busy'}}),{times:1});
  await toggle.click();
  await find('[data-retry-bulk]').waitFor();
  await take('bulk-read-failed');
  const previousStats = seen.filter(p=>p==='/api/overview').length;
  await find('[data-retry-bulk]').click();
  await find('#bulk-progress').filter({hasText:'Chưa có tác vụ'}).waitFor();
  assert.equal(seen.filter(p=>p==='/api/overview').length,previousStats);
  assert.equal(await input.inputValue(),'92:');
  await toggle.click();
  await take('bulk-retry');

  // Both archives have the same title and chat ID. Even a shared bot receipt ID
  // must not carry a disclosure to the other account.
  const receipt=(id,version,active=false)=>({
    id, label:'Phân tích hồ sơ', phase:active?'active':'completed',
    status:active?'running':'completed', detail:'Biên nhận '+id+' lượt '+version,
    startedAt:'2026-12-16T02:00:00Z', updatedAt:'2026-12-16T02:02:00Z',
    trace:[{id:'read',status:'done',count:version,detail:'Nguồn '+version}]
  });
  const progress=version=>({groups:['91:-1001',key].map((group,index)=>({
    key:group,title:'Đội vận hành',
    jobs:[receipt('shared',version,index===1 && version<3),...Array.from({length:4},(_,i)=>receipt('job'+i,1))],
    history:[receipt('prior',version)]
  }))});
  const secondPoll=Promise.withResolvers(), nextResult=Promise.withResolvers();
  let updates=0;
  await page.route(progressUrl,async r=>{
    if (++updates===2) {secondPoll.resolve();await nextResult.promise;}
    return updates===3 ? r.fulfill({status:503,json:{error:'Busy'}})
      : r.fulfill({json:progress(Math.min(updates,3))});
  },{times:4});
  await toggle.click();
  const current=find('#bulk-current');
  const history=find('#bulk-history');
  await current.locator(':scope > summary').click();
  await history.locator(':scope > summary').click();
  const target=area=>area.locator('article').filter({has:find('[data-group="'+key+'"]')}).first();
  const trace=target(current).locator('.job-trace summary');
  await target(history).locator('.job-trace summary').click();
  await trace.click();
  await trace.evaluate(e=>{e.scrollIntoView({block:'center'});e.focus({preventScroll:true});});
  const position=await current.locator('.bulk-job-list').evaluate(e=>e.scrollTop);
  assert.ok(position>0);
  const original=await trace.elementHandle();
  await secondPoll.promise;
  nextResult.resolve();
  await target(current).getByText('Biên nhận shared lượt 2',{exact:true}).waitFor();
  assert.ok(await original.evaluate(e=>e.isConnected && e===document.activeElement),'lost focused step on update');
  assert.equal(await current.locator('.bulk-job-list').evaluate(e=>e.scrollTop),position);
  assert.equal(await find('#bulk-progress .job-trace[open]').count(),2);
  for (const area of [current,history]) {
    assert.match(await target(area).innerText(),/92:-1001/);
    assert.match(await target(area).locator('.job-trace[open]').innerText(),/Nguồn 2/);
  }
  await take('bulk-live-traces');
  await find('[data-retry-bulk]').waitFor();
  assert.equal(await find('#bulk-progress .job-trace[open]').count(),2);
  await take('bulk-temporary-failure');
  await find('[data-retry-bulk]').click();
  await target(current).getByText('Biên nhận shared lượt 3',{exact:true}).waitFor();
  assert.match(await current.locator(':scope > summary').innerText(),/10 hoàn tất/);
  assert.equal(await find('#bulk-progress .job-trace[open]').count(),2);
  await page.setViewportSize({width:375,height:812});
  await trace.evaluate(e=>e.scrollIntoView({block:'center'}));
  await take('bulk-mobile-traces');
  await target(history).locator('button[data-group]').click();
  await find('#message-query').waitFor();
  assert.equal(await scope.inputValue(),key);
  await nav('groups');
  await page.setViewportSize({width:1440,height:900});

  await page.route(statsUrl,r=>r.fulfill({json:{...fixture,issues:[{key:'93:-1002'}]}}),{times:1});
  await find('#refresh').click();
  await find('.stats-note [data-retry]').waitFor();
  assert.equal(await find('[data-bulk]:enabled').count(),0);
  await take('changed-groups');

  // Receipt and API validation have separate tests. Intercept the write in this isolated page.
  const many = await browser.newPage({viewport:{width:375,height:812}});
  many.on('pageerror',error=>errors.push(error.message));
  many.setDefaultTimeout(10000);
  const list=Array.from({length:101},(_,i)=>({
    ...fixture.groups[0],account:'91',title:'Nhóm '+(i+1),key:'91:-'+(1001+i),chatId:-1001-i,messages:i
  }));
  const sorted = [...list].reverse();
  const submissions=[];
  await many.route('**/api/**',r=>{
    const req=r.request();
    const pathname=new URL(req.url()).pathname;
    if (req.method()==='POST' && pathname==='/api/action') {
      submissions.push(req.postDataJSON());
      return r.fulfill({status:409,json:{error:'Danh sách nhóm đã thay đổi. Hãy làm mới.'}});
    }
    if (req.method()!=='GET') {writes.push([req.method(),pathname]);return r.abort();}
    if (pathname==='/api/groups') return r.fulfill({json:{...fixture,groups:list}});
    if (pathname==='/api/overview') return r.fulfill({json:{...fixture,groups:sorted}});
    if (pathname==='/api/bulk-status') return r.fulfill({json:{groups:[],limited:true}});
    return r.continue();
  });
  await many.goto(origin+'/#groups');
  await many.locator('#group-filter').fill('91:-1001');
  assert.equal(await many.locator('.group-name').count(),1);
  await many.getByText('Thao tác hàng loạt · 100 / 101 nhóm có nhiều tin nhất',{exact:true}).click();
  await many.locator('#bulk-targets summary').click();
  const targets=many.locator('#bulk-targets li');
  assert.equal(await targets.count(),100);
  assert.match(await targets.first().innerText(),/91:-1101/);
  assert.doesNotMatch(await many.locator('#bulk-targets').innerText(),/91:-1001/);
  await many.screenshot({path:path.join(out,'target-list.jpg'),quality:91,animations:'disabled'});
  checks.push('target-list');
  await many.locator('#bulk-targets summary').click();
  const dialogText=Promise.withResolvers();
  many.once('dialog',async dialog=>{dialogText.resolve(dialog.message());await dialog.accept();});
  await many.locator('[data-bulk=index_rag]').click();
  assert.match(await dialogText.promise,/100 nhóm.*101 nhóm.*ẩn/);
  const recover=many.locator('.stats-note [data-retry]');
  await recover.waitFor();
  assert.equal(await many.locator('#bulk-feedback').innerText(),'');
  assert.equal(await many.getByText(/Danh sách nhóm đã thay đổi/).count(),1);
  assert.ok(await recover.evaluate(b=>document.activeElement===b && b.getBoundingClientRect().top>=0 &&
    b.getBoundingClientRect().bottom<=innerHeight && document.elementFromPoint(b.getBoundingClientRect().left+10,b.getBoundingClientRect().top+10)===b));
  assert.equal(await targets.count(),0);
  assert.deepEqual(submissions.map(s=>[s.action,s.all,s.targets]),[['index_rag',true,sorted.slice(0,100).map(g=>g.key)]]);
  assert.equal(await many.locator('[data-bulk]:enabled').count(),0);
  assert.equal(await many.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
  await many.screenshot({path:path.join(out,'limited-bulk.jpg'),quality:91,animations:'disabled'});
  checks.push('limited-bulk');
  await recover.click();
  await many.locator('[data-bulk]:enabled').first().waitFor({state:'attached'});
  assert.equal(await many.locator('#group-filter').inputValue(),'91:-1001');
  assert.equal(submissions.length,1);
  await many.close();

  const cold=await holdNext();
  await page.goto(origin,{waitUntil:'domcontentloaded'});
  await find('#overview-metrics .count-placeholder').first().waitFor();
  await take('loading-desktop');
  await button.click();
  await find('#archive-chat-scope').waitFor();
  assert.equal(await find('#archive-chat-scope').inputValue(),key);
  await (await cold.route).fulfill({json:fixture});

  await page.route('**/api/groups*',r=>r.fulfill({status:503,json:{error:'Offline'}}),{times:1});
  await page.goto('about:blank');
  await goto('groups');
  await find('.error-box [data-retry]').waitFor();
  assert.equal(await find('.auth-gate').count(),0);
  await find('.error-box [data-retry]').click();
  await input.waitFor();
  await take('directory-recovered');
  await page.route('**/api/groups*',r=>r.fulfill({status:401,json:{error:'Expired'}}),{times:1});
  await find('#refresh').click();
  await find('.auth-gate [data-reload-session]').waitFor();
  await find('[data-reload-session]').click();
  await input.waitFor();
  await take('session-recovered');
  const delayedJobs = await holdNext();
  await page.goto('about:blank');
  await goto('jobs');
  await scope.selectOption(key);
  await find('#view-body .stats-note').first().waitFor();
  await (await delayedJobs.route).fulfill({json:fixture});
  await find('#view-body .metrics').first().waitFor();
  assert.equal(await scope.inputValue(),key);
  await take('jobs-after-switch');
  await page.setViewportSize({width:375,height:812});
  let polls=0;
  const actionsUrl='**/api/actions?*';
  await page.route(actionsUrl,r=>{
    assert.equal(new URL(r.request().url()).searchParams.get('group'),key);
    const version=++polls;
    if(version===3)return r.fulfill({status:503,json:{error:'Busy'}});
    return r.fulfill({json:{jobs:[{...receipt('now',version,version<3),group:key},
      {...receipt('past',version),historical:true,group:key}]}});
  },{times:4});
  await nav('messages');
  const feed=find('#job-feed');
  await find('.context-jobs > summary').click();
  await find('#job-history > summary').click();
  await find('#job-history .job-trace summary').click();
  const step=feed.locator('.job-trace summary').first();
  await step.click();
  const stepNode=await step.elementHandle();
  await feed.getByText('Biên nhận now lượt 2',{exact:true}).waitFor();
  assert.ok(await stepNode.evaluate(e=>e.isConnected&&document.activeElement===e));
  assert.equal(await feed.locator('.job-trace[open]').count(),2);
  await take('group-progress');
  await feed.getByText(/Chưa đọc được tiến độ/).first().waitFor();
  assert.equal(await feed.locator('.job-trace[open]').count(),2,'retain previous steps during a temporary failure');
  await take('group-temporary-failure');
  await feed.locator('[data-retry-jobs]').click();
  await feed.getByText('Biên nhận now lượt 4',{exact:true}).waitFor();
  assert.equal(await feed.locator('.job-trace[open]').count(),2);
  assert.equal(await feed.locator('[data-retry-jobs]').count(),0);
  await take('group-retried');

  const slowGroup=Promise.withResolvers();
  await page.route(actionsUrl,r=>{slowGroup.resolve(r);},{times:1});
  await nav('jobs');
  const groupRequest=await slowGroup.promise;
  const groupCancelled=page.waitForEvent('requestfailed',req=>req===groupRequest.request());
  await scope.selectOption('91:-1001');
  await groupCancelled;
  await groupRequest.abort().catch(()=>{});
  await take('group-read-aborted');
  await nav('groups');
  // Delay a failed result *after* fetch in the page, independent of the network route's lifetime.
  await page.evaluate(()=>{
    const original=window.fetch;
    const gate=Promise.withResolvers();
    window.fetch=async (...args)=>{
      if(String(args[0]).startsWith('/api/overview?')) {
        window.rejectCounters=()=>{window.fetch=original;gate.resolve();};
        await gate.promise;
        return Response.json({error:'Busy'},{status:503});
      }
      return original(...args);
    };
  });
  await find('#refresh').click();
  await page.waitForFunction(()=>typeof window.rejectCounters==='function');
  await page.route(progressUrl,r=>r.fulfill({status:401,json:{error:'Expired'}}),{times:1});
  await toggle.click();
  await find('.stats-note [data-reload-session]').waitFor();
  await page.evaluate(()=>window.rejectCounters());
  await row.locator('td:nth-child(2)').filter({hasText:'—'}).waitFor();
  assert.equal(await find('[data-reload-session]').count(),1);
  assert.equal(await find('[data-bulk]:enabled').count(),0);
  await take('bulk-expired-late-error');
  await find('[data-reload-session]').click();
  await find('[data-bulk]:enabled').first().waitFor({state:'attached'});
  await page.route('**/api/groups*',route=>route.fulfill({json:{groups:[],issues:[],excluded:[],runtime:null,at:fixture.at}}),{times:1});
  await page.goto('about:blank');
  await goto('groups');
  await page.getByText('Chưa có dữ liệu nhóm',{exact:true}).waitFor();
  assert.equal(await find('[data-bulk]').count(),0);
  await take('empty-directory');
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
  const report={checks,errors,writes,statsRequests:seen.filter(p=>p==='/api/overview').length,
    bulkRequests:seen.filter(p=>p==='/api/bulk-status').length,bulkAbortedOnClose:true,sameChatTwoAccounts:true};
  fs.writeFileSync(path.join(out,'checks.json'),JSON.stringify(report,null,2)+'\n');
  console.log(report);
} catch(error) {
  console.error({checks,errors,writes,seen});
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
