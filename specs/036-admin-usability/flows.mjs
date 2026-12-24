import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export async function checkFlows({page,origin,qa,posts,photo}){
  const find=selector=>page.locator(selector);
  const click=async selector=>find(selector).click();
  const wait=async selector=>find(selector).first().waitFor();
  const select=async (selector,value)=>find(selector).selectOption(value);
  const nav=async view=>{
    if(await find('#nav-toggle').isVisible())await click('#nav-toggle');
    await click('#workspace-nav [data-view="'+view+'"]');
    await wait('main[data-page="'+view+'"] h1');
    await find('#view-body>.loading').waitFor({state:'hidden'});
    assert.equal(await find('#workspace-nav [aria-current=page]').getAttribute('data-view'),view);
  };
  const mobile={width:375,height:812};
  const checks=[];
  const record=async name=>{
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.equal(overflow,0,name+' overflow '+overflow);
    checks.push(name);
    await page.screenshot({path:path.join(qa,name+'.jpg'),type:'jpeg',quality:90,animations:'disabled'});
  };
  const confirm=async (act,accept=false)=>{
    const prompt=page.waitForEvent('dialog',{timeout:3000}).then(async dialog=>{
      const message=dialog.message();
      if(accept)await dialog.accept();else await dialog.dismiss();
      return message;
    });
    const [message]=await Promise.all([prompt,act()]);
    return message;
  };

  await page.setViewportSize(mobile);
  await find('#nav-toggle').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.view),'overview');
  await record('mobile-menu');
  await page.keyboard.press('Escape');
  assert.equal(await find('#nav-toggle').getAttribute('aria-expanded'),'false');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'nav-toggle');
  await nav('groups');
  await find('#group-filter').fill('dieu hanh');
  assert.equal(await find('#group-table tbody tr').count(),1);
  const group='91:-1001',second='91:-1002';
  await click('.bulk-controls>details>summary');
  assert.match(await confirm(()=>click('[data-bulk=index_rag]')),/8 nhóm.*ẩn/);
  await record('filtered-groups');
  assert.deepEqual(posts,[]);
  await click('#group-table [data-chat-group]');
  await wait('#archive-chat-scope');
  assert.equal(await find('#archive-chat-scope').inputValue(),group);
  await page.reload();
  await wait('#archive-chat-scope');
  assert.equal(await find('#archive-chat-scope').inputValue(),group);
  await select('#archive-chat-scope','all');
  await page.reload();
  await wait('#archive-chat-scope');
  assert.equal(await find('#archive-chat-scope').inputValue(),'all');
  await select('#archive-chat-scope',group);
  await find('#archive-chat-question').fill('Tìm ảnh đại diện');
  await nav('messages');
  assert.equal(await find('#group-select').inputValue(),group);
  await page.goBack();
  await wait('#archive-chat-scope');
  assert.equal(await find('#archive-chat-question').inputValue(),'Tìm ảnh đại diện');
  await page.goForward();
  await wait('#message-query');
  await select('#group-select',second);
  await wait('#message-query');
  await page.reload();
  await wait('#message-query');
  assert.equal(await find('#group-select').inputValue(),second);
  await find('#message-query').fill('bàn giao');
  await click('#message-search button');
  await wait('.sender-profile');
  const sender=find('.sender-profile').first();
  await record('message-results');
  const user=await sender.getAttribute('data-member-id');
  const message=await sender.locator('[data-source-message]').getAttribute('data-source-message');
  assert.match(message,/^[1-9]\d*$/);
  const source={group:second,user,message};
  let failed=false;
  await page.route('**/api/avatar?**',async route=>{
    const url=new URL(route.request().url());
    if(!failed && Object.entries(source).every(([key,value])=>url.searchParams.get(key)===value)){
      failed=true;
      await route.fulfill({status:503,body:'Unavailable'});
    }else await route.continue();
  });
  await sender.click();
  const open='.member-profile[open]';
  await wait(open+' [data-retry-photo]');
  assert.equal(failed,true);
  assert.equal(await find(open+' [data-member-name]').getAttribute('data-member-name'),user);
  await click(open+' [data-retry-photo]');
  await wait(open+' [data-open-avatar]');
  const photoUrl=new URL(await find(open+' [data-open-avatar]').getAttribute('href'),origin);
  assert.deepEqual(Object.fromEntries(photoUrl.searchParams),source);
  await record('member-photo');
  const checkPreview=async (selector,caption)=>{
    const link=find(selector);
    await link.focus();
    await page.keyboard.press('Enter');
    await wait('#image-viewer[open] a');
    assert.equal(await find('#image-viewer a').getAttribute('href'),new URL(await link.getAttribute('href'),origin).href);
    assert.match(await find('#image-title').innerText(),caption);
    assert.match(await find('#image-context').innerText(),/Sản phẩm/);
    assert.equal(await find('#image-viewer').evaluate(el=>el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight),true);
    assert.equal(await find('#image-viewer [role=status]').innerText(),'900 × 1200 px');
    await page.screenshot({path:path.join(qa,selector==='.media-preview'?'media-detail.jpg':'profile-detail.jpg'),quality:90,animations:'disabled'});
    await page.keyboard.press('Escape');
    assert.equal(await find('#image-viewer img').count(),0);
    assert.equal(await link.evaluate(el=>document.activeElement===el),true);
  };
  await checkPreview(open+' [data-open-avatar]',/Ảnh đại diện/);
  await click(open+' [data-member-tree]');
  await wait(open+' .member-tree');
  await record('member-tree');
  await page.unroute('**/api/avatar?**');

  await nav('media');
  await click('.empty-next');
  await wait('[data-page=jobs] .metrics');
  assert.equal(await find('#group-select').inputValue(),second);
  await page.route('**/api/media?**',route=>route.fulfill({json:{
    items:[{id:'1',media:{fileName:'a'.repeat(65)+'.png'},messageId:33,preview:true,status:'saved'},
      {id:'2',media:{fileName:'Thiết kế.pdf'},messageId:34,status:'pending',attempts:1}]
  }}));
  await page.route('**/api/preview?**',route=>route.fulfill({contentType:'image/png',body:photo}));
  await nav('media');
  await wait('.media-preview');
  assert.equal(new URL(await find('.media-preview').getAttribute('href'),origin).searchParams.get('group'),second);
  await record('media-files');
  await checkPreview('.media-preview',/Ảnh từ tin 33/);
  await page.unroute('**/api/media?**');
  await page.unroute('**/api/preview?**');

  await nav('knowledge');
  await wait('#network-zoom-level');
  for(let i=0;i<12;i++)await click('[data-network-zoom=out]');
  assert.equal(await find('#network-zoom-level').innerText(),'10%');
  await click('[data-network-zoom=reset]');
  assert.equal(await find('#network-zoom-level').innerText(),'100%');
  await click('button[data-network-mode="2d"]');
  assert.equal(await find('button[data-network-mode="2d"]').getAttribute('aria-pressed'),'true');
  const toggle=async selector=>{
    const was=await find(selector).isChecked();
    await find(selector).locator('..').click({position:{x:46,y:20}});
    assert.equal(await find(selector).isChecked(),!was);
  };
  await toggle('#network-labels');
  await record('knowledge-controls');
  await select('#group-select','__all_knowledge__');
  await wait('.network-catalog');
  assert.equal(await find('[data-action]').count(),0);
  await click('.network-catalog summary');
  await click('[data-knowledge-group="'+group+'"]');
  await wait('#network-zoom-level');
  assert.equal(await find('#group-select').inputValue(),group);
  await nav('rag');
  await find('#rag-query').fill('bàn giao');
  await click('#rag-search button');
  await wait('.rag-pipeline');
  assert.equal(await find('#rag-query').inputValue(),'bàn giao');
  await record('rag-results');
  await nav('diagnostics');
  await click('[data-run-diagnostics]');
  await wait('.diagnostic-checks article');
  await nav('tasks');
  await wait('#task-list .pagination');
  await toggle('#task-auto');
  await find('#task-query').fill('thử');
  await click('#task-filters button');
  await page.getByText(/đã tạm dừng tự cập nhật/).first().waitFor();
  await record('task-filters');
  assert.deepEqual(posts,[]);

  await nav('workflows');
  await wait('#wf-name');
  await find('#wf-name').fill('Quy trình đang sửa');
  for(const act of [()=>select('#group-select',second),()=>click('#refresh'),()=>click('[data-wf=reload]'),
    ()=>select('#wf-kind','answer'),()=>page.goBack(),()=>click('.brand')]){
    assert.match(await confirm(act),/chưa lưu/);
    assert.equal(await find('#wf-name').inputValue(),'Quy trình đang sửa');
    assert.equal(await find('#group-select').inputValue(),group);
  }
  await click('[data-wf-node=pull]');
  assert.equal(await page.evaluate(()=>document.activeElement.className),'wf-inspector');
  await select('#wf-add-type','analyze_members');
  await click('[data-wf=add]');
  assert.equal(await find('.wf-step').count(),5);
  await click('[data-wf=up]');
  await record('workflow-editor');
  await click('[data-wf=go-test]');
  assert.equal(await find('[data-wf=publish]').isDisabled(),true);
  const operations=[];
  page.on('request',request=>{
    if(request.method()==='POST'&&request.url().endsWith('/api/workflows')){
      operations.push(request.postDataJSON());
    }
  });
  await click('[data-wf=test]');
  await wait('#wf-test-result .wf-trace');
  assert.deepEqual(operations.map(o=>[o.op,o.group]),[['save',group],['test',group]]);
  assert.deepEqual(operations[0].definition.nodes.map(n=>n.type),['start','analyze_members','pull_all','index_rag','end']);
  assert.equal(await find('#wf-test-result .wf-trace li').count(),5);
  await record('workflow-simulation');
  await click('[data-wf-tab=history]');
  await wait('[data-run-id]');
  await click('[data-run-id] summary');
  const response=page.waitForResponse(r=>r.url().includes('/api/workflows?'));
  await click('[data-wf=refresh-history]');
  await response;
  await wait('[data-run-id][open] .wf-trace');
  await click('[data-wf-tab=edit]');
  await find('#wf-name').fill('Phiên bản khác');
  await click('[data-wf-tab=test]');
  assert.equal(await find('#wf-test-result .wf-trace').count(),0);
  await confirm(()=>select('#wf-kind','answer'),true);
  await wait('[data-wf-node=retrieve]');
  await click('[data-wf-node=retrieve]');
  await toggle('[data-wf-source=bot]');
  await record('workflow-answer');
  await confirm(()=>click('[data-wf=reload]'),true);
  await wait('[data-wf-node=retrieve]');
  await select('#wf-kind','data');
  await wait('[data-wf-node=pull]');
  assert.equal(await find('#wf-name').inputValue(),'Quy trình đang sửa');
  assert.equal(await find('.wf-step').count(),5);
  assert.deepEqual(posts,['/api/workflows','/api/workflows']);

  await page.route('**/api/groups*',async route=>{
    const response=await route.fetch();
    const json=await response.json();
    json.groups=json.groups.filter(item=>item.key!==group);
    await route.fulfill({response,json});
  });
  await click('#refresh');
  await page.getByText('Nhóm đã chọn không còn khả dụng').waitFor();
  assert.equal(await find('#group-select').inputValue(),'');
  assert.equal(await find('[data-wf=save],[data-action]').count(),0);
  await select('#group-select',second);
  await wait('#wf-name');
  assert.notEqual(await find('#wf-name').inputValue(),'Quy trình đang sửa');
  await page.unroute('**/api/groups*');
  await click('#theme');
  await nav('overview');
  await page.reload();
  await wait('.metrics');
  assert.equal(await find('html').getAttribute('data-theme'),'dark');
  await record('dark-overview');
  assert.deepEqual(posts,['/api/workflows','/api/workflows']);
  const report={checks,posts,operations:operations.map(o=>o.op),width:mobile.width};
  fs.writeFileSync(path.join(qa,'flow-checks.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
}
