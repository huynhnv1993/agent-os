import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkMembers({page,qa,origin,posts}){
  const group='91:-1001', other='91:-1002';
  const find=s=>page.locator(s);
  const current=id=>find('.member-profile>summary [data-member-name="'+id+'"]');
  const row=id=>current(id).locator('xpath=ancestor::details[1]');
  const requests=[];
  const responses={
    1:{username:'demo_1'}, 2:{displayName:'  ',username:null},
    3:{displayName:'Đặng Minh An',username:'demo_3'},
    91:{displayName:'@demo_91',username:'demo_91'}
  };
  const onName=async route=>{
    const params=new URL(route.request().url()).searchParams;
    const id=params.get('user');
    requests.push(id);
    if(params.get('group')===other)return route.fulfill({status:503,json:{error:'Unavailable'}});
    await route.fulfill({json:{userId:Number(id),source:'telegram',...responses[id]}});
  };
  const onPhoto=route=>route.fulfill({status:404,body:'unavailable'});
  await page.route('**/api/member-name?**',onName);
  await page.route('**/api/avatar?**',onPhoto);
  await page.setViewportSize({width:375,height:812});
  await page.goto(origin+'/#members',{waitUntil:'domcontentloaded'});
  await find('#group-select').selectOption(group);
  await page.waitForFunction(()=>document.querySelector('#view-body>.loading')===null);
  await current(3).filter({hasText:'Đặng Minh An'}).waitFor();
  await current(91).filter({hasText:'@demo_91'}).waitFor();
  await current(1).filter({hasText:'demo_1'}).waitFor();
  await row(1).locator('[data-retry-photo]').waitFor({state:'attached'});
  await page.waitForFunction(()=>document.querySelectorAll('.member-profile>summary img[hidden]').length===4);
  await page.screenshot({path:path.join(qa,'member-missing.jpg')});
  const labels=await find('.member-profile>summary [data-member-name]').allTextContents();
  console.log('Synthetic names',labels);
  assert.deepEqual(labels,['@demo_1','Chưa đồng bộ tên','Đặng Minh An (@demo_3)','@demo_91']);
  const filter=find('#member-filter');
  await filter.fill('dang minh');
  assert.equal(await find('.member-profile:visible').count(),1);
  assert.equal(await row(3).isVisible(),true);
  await filter.fill('@demo_1');
  assert.equal(await row(1).isVisible(),true);
  await filter.fill('91');
  assert.equal(await row(91).isVisible(),true);
  await filter.fill('unknown_name');
  assert.equal(await find('.member-profile:visible').count(),0);
  await find('[data-clear-members]').click();
  assert.equal(await filter.inputValue(),'');
  assert.equal(await find('.member-profile:visible').count(),4);
  await row(1).locator('summary').first().click();
  await row(1).locator('[data-retry-photo]').waitFor();
  assert.equal(await row(1).locator('[data-open-avatar]').isVisible(),false);
  assert.equal(await row(1).locator('.avatar-fallback').getAttribute('aria-label'),'Avatar chữ của @demo_1');
  assert.match(await row(1).innerText(),/Chưa có hồ sơ/);
  requests.length=0;
  await row(1).locator('[data-member-tree]').click();
  await row(1).locator('.tree-root h3').filter({hasText:'@demo_1'}).waitFor();
  assert.equal(requests.some(id=>id!=='1'),false);
  await filter.fill('demo_3');
  await find('#group-select').selectOption(other);
  await filter.waitFor();
  assert.equal(await filter.inputValue(),'');
  await find('#nav-toggle').click();
  await find('#workspace-nav [data-view=messages]').click();
  await find('.sender-profile strong').first().filter({hasText:'Chưa đồng bộ tên'}).waitFor();
  assert.equal(await find('.sender-profile').first().locator('.avatar-fallback').isVisible(),true);
  assert.deepEqual(posts,[]);
  await page.unroute('**/api/member-name?**',onName);
  await page.unroute('**/api/avatar?**',onPhoto);
  console.log('Member identity, filters, missing photo, tree and failed lookup OK');
}
