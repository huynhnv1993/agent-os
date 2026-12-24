import assert from 'node:assert/strict';
import path from 'node:path';

export async function samplePhoto(page,width,height){
  // Generate large synthetic fixtures without a photo dependency or personal data.
  const url=await page.evaluate(([w,h])=>{
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    const g=canvas.getContext('2d');
    g.fillStyle='#d0ece5';g.fillRect(0,0,w,h);
    g.fillStyle='#156756';g.beginPath();g.arc(w/2,h/2,Math.min(w,h)*.38,0,Math.PI*2);g.fill();
    g.font='600 '+Math.floor(Math.min(w,h)*.26)+'px sans-serif';
    g.fillStyle='#fff';g.textAlign='center';g.textBaseline='middle';g.fillText('QA',w/2,h/2);
    return canvas.toDataURL('image/png');
  },[width,height]);
  return Buffer.from(url.split(',')[1],'base64');
}

export async function checkViewer({page,origin,qa,posts}){
  const find=s=>page.locator(s);
  const dialog=find('#image-viewer'),status=dialog.locator('[role=status]');
  const retry=dialog.locator('[data-reload-image]'),close=dialog.locator('[data-close-image]');
  const group=find('#group-select');
  const picture=find('.media-preview');
  const first='91:-1001',second='91:-1002';
  const photo=await samplePhoto(page,1920,1080);
  const sendPhoto=route=>route.fulfill({contentType:'image/png',body:photo,headers:{'Cache-Control':'no-store'}});
  await page.setViewportSize({width:375,height:812});
  await page.route('**/api/media?**',route=>route.fulfill({json:{items:[
    {id:'1',media:{fileName:'Bản vẽ thử.png'},messageId:33,preview:true,status:'saved'}
  ]}}));
  await page.route('**/api/preview?**',sendPhoto);
  await page.goto(origin+'/#messages');
  await group.selectOption(first);
  await find('#message-query').waitFor();
  await find('#nav-toggle').click();
  await find('#workspace-nav [data-view=media]').click();
  const loaded=()=>picture.locator('img').evaluate(img=>img.decode());
  await loaded();
  const focus=el=>el.evaluate(e=>document.activeElement===e);
  const shot=name=>page.screenshot({path:path.join(qa,'preview-'+name+'.jpg'),quality:92,animations:'disabled'});
  const checkEmpty=async()=>{
    assert.equal(await dialog.isVisible(),false);
    assert.equal(await dialog.locator('img, a[href]').count(),0);
    assert.equal(await dialog.locator('h2').textContent(),'');
    assert.equal(await dialog.locator('#image-context').textContent(),'');
    assert.equal(await status.textContent(),'');
  };
  // Expire the image between thumbnail and preview, as can happen after the file moves.
  const expire=async()=>{
    await picture.locator('img').evaluate(img=>img.removeAttribute('src'));
    await page.route('**/api/preview?**',route=>route.fulfill({status:503,body:'Unavailable',headers:{'Cache-Control':'no-store'}}),{times:1});
  };
  await expire();
  await picture.focus();
  await page.keyboard.press('Enter');
  await retry.waitFor();
  assert.match(await status.innerText(),/Chưa mở được ảnh/);
  assert.equal(await dialog.locator('a').isVisible(),false);
  assert.equal(await focus(close),true);
  await shot('error');
  await page.keyboard.press('Tab');
  assert.equal(await focus(retry),true);
  await page.keyboard.press('Enter');
  await dialog.locator('a').waitFor();
  assert.equal(await status.innerText(),'1920 × 1080 px');
  assert.equal(await focus(close),true,'Focus must stay on a visible dialog control after retry');
  for(const [width,height] of [[375,812],[320,568],[812,375],[1440,900]]){
    await page.setViewportSize({width,height});
    const layout=await dialog.evaluate(el=>{
      const image=el.querySelector('img').getBoundingClientRect();
      const box=el.getBoundingClientRect();
      return {overflow:el.scrollWidth-el.clientWidth,outer:document.documentElement.scrollWidth-innerWidth,
        vertical:el.scrollHeight-el.clientHeight,
        inside:image.x>=box.x&&image.right<=box.right&&image.width>0,
        ratio:Math.abs(image.width/image.height-1920/1080)<.02};
    });
    assert.deepEqual(layout,{overflow:0,outer:0,vertical:0,inside:true,ratio:true});
    await shot(width);
  }
  await page.keyboard.press('Escape');
  assert.equal(await focus(picture),true);
  await checkEmpty();
  await page.setViewportSize({width:375,height:812});
  // Hold a response until after a scope change or browser Back.
  for(const navigation of ['group','back']){
    if(navigation==='back')await loaded();
    // Give this simulated file a fresh ID so the decoded thumbnail cannot satisfy a later lookup.
    await picture.evaluate((link,id)=>{
      const next=new URL(link.href);
      next.searchParams.set('id',id);
      link.href=next.href;
    },navigation==='group'?'2':'3');
    const gate=Promise.withResolvers();
    const finished=Promise.withResolvers();
    const request=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/preview');
    await page.route('**/api/preview?**',async route=>{
      await gate.promise;
      try{await sendPhoto(route);}finally{finished.resolve();}
    },{times:1});
    try{
      await picture.click();
      await dialog.waitFor();
      await request;
      assert.equal(await status.innerText(),'Đang tải ảnh…');
      if(navigation==='group'){
        await group.selectOption(second,{force:true});
        await page.waitForFunction(()=>new URL(document.querySelector('.media-preview')?.href||location.href).searchParams.get('group')==='91:-1002');
      }else{
        await page.goBack();
        await find('#message-query').waitFor();
      }
      await checkEmpty();
    }finally{gate.resolve();}
    await finished.promise;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await checkEmpty();
    assert.equal(await group.inputValue(),navigation==='group'?second:first);
  }
  assert.deepEqual(posts,[]);
  console.log('Preview error, keyboard retry, viewport sizes, group switch and back during load OK');
}
