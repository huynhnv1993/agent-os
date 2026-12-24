import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import http from 'node:http';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SandboxFs } from '../../dist/security/sandbox-fs.js';
import { ConsoleData } from '../../dist/admin/console-data.js';
import { createConsoleServer } from '../../dist/admin/console-server.js';
import { LiveModelProvider } from '../../dist/ai/live-model-provider.js';
import { ModelSettings } from '../../dist/admin/model-settings.js';
import { ModelSettingsStore } from '../../dist/admin/model-settings-store.js';
import { AuditLogger } from '../../dist/security/audit-logger.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const report = path.resolve(process.env.MODEL_QA_DIR || path.join(tmpdir(), 'cucsuc-model-screen'));
await mkdir(report, {recursive: true});
const work = await mkdtemp(path.join(tmpdir(), 'cucsuc-test-only-'));
const sandbox = new SandboxFs(work);
await sandbox.ensureRoot();
async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}
const probes = [], catalogs = [];
const proxy = http.createServer(async (req,res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if(req.method==='GET') {
    catalogs.push(req.url);
    if(req.url.startsWith('/unlisted/')) { res.writeHead(404).end(); return; }
    if(req.url.startsWith('/google/')) {
      assert.equal(req.headers['x-goog-api-key'],'fixture-good');
      assert.equal(req.url,'/google/v1beta/models?pageSize=1000');
      res.end(JSON.stringify({models:[
        {name:'models/other',supportedGenerationMethods:['embedContent']},
        {name:'models/gemini-fixture',supportedGenerationMethods:['generateContent']},
      ]}));
      return;
    }
    assert.equal(req.url, '/v1/models');
    assert.equal(req.headers.authorization,'Bearer fixture-start');
    res.end(JSON.stringify({data:[{id:'family/revision-2'},{id:'chat-default'}]}));
    return;
  }
  const body = JSON.parse(Buffer.concat(chunks).toString());
  probes.push(req.url);
  if(req.headers['x-goog-api-key']==='fixture-bad') {res.writeHead(401).end('no');return;}
  if(req.url.endsWith(':generateContent')){
    assert.equal(req.headers['x-goog-api-key'],'fixture-good');
    assert.equal(body.contents.length,1);
    res.end(JSON.stringify({candidates:[{content:{parts:[{text:'OK'}]}}]}));
  } else {
    assert.equal(req.headers.authorization,'Bearer fixture-start');
    assert.equal(body.messages.length,1);
    res.end(JSON.stringify({choices:[{message:{content:'OK'}}]}));
  }
});
const mock = await listen(proxy);
const config = { aiCliProvider:'openai-compatible', aiCliModel:'chat-default', openaiChatModel:'utility',
  openaiBaseUrl:mock+'/v1', openaiApiKey:'fixture-start', aiCliTimeoutMs:5000, imageGenProvider:'pollinations' };
const live = new LiveModelProvider({ provider:config.aiCliProvider, workingDir:work, timeoutMs:5000,
  primaryChat:{baseUrl:config.openaiBaseUrl,apiKey:config.openaiApiKey,model:config.aiCliModel}});
const settings = new ModelSettings(config,live,new ModelSettingsStore(sandbox),new AuditLogger(sandbox));
await settings.restore();
const { server } = createConsoleServer(new ConsoleData(sandbox, {ACCOUNT_ARCHIVE_ENABLED:'true'}),path.resolve('src/admin/web'),
  {generate:(prompt, opts)=>live.generateReadOnly(prompt,opts.context)},undefined,settings);
const url = await listen(server);
let browser;
const errors = [], requests = [];
try {
  browser = await chromium.launch({ headless:true });
  const context = await browser.newContext({viewport:{width:1440,height:980},locale:'vi-VN'});
  const page = await context.newPage();
  page.setDefaultTimeout(5500);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',msg=>{ if(msg.type()==='error' && !msg.text().includes('502')) errors.push(msg.text()); });
  page.on('request',req=>requests.push(req.url()));
  let accept = false;
  page.on('dialog',dialog=>accept ? dialog.accept() : dialog.dismiss());
  const current = page.locator('#model-active'), key = page.locator('#model-key'), provider = page.locator('#model-provider');
  const name = page.locator('#model-name'), endpoint = page.locator('#model-url'), apply = page.locator('#model-apply');
  const button = page.locator('#model-test'), status = page.locator('#model-feedback');
  const list = page.locator('#model-list'), options = page.locator('#model-options');
  const capture = async file => {
    const overflow = await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.ok(overflow<=1,'overflow '+overflow+' at '+file);
    await page.screenshot({path:path.join(report,file+'.png'),fullPage:true});
  };
  await page.goto(url+'/#config');
  await provider.waitFor();
  assert.equal(await name.inputValue(),'chat-default');
  assert.equal(await key.inputValue(),'');
  assert.ok(!requests.some(r=>r.includes('/api/groups')));
  assert.ok(await apply.isDisabled());
  await capture('desktop');
  assert.deepEqual(catalogs,[]);
  await list.click();
  await options.selectOption('family/revision-2');
  assert.equal(await name.inputValue(),'family/revision-2');
  assert.ok(await apply.isDisabled());
  await button.click();
  await page.locator('#model-feedback[data-kind=ok]').waitFor();
  assert.equal(probes.length,1);
  await name.fill('family/revision-3');
  assert.ok(await apply.isDisabled());
  await page.getByRole('button',{name:'Tổng quan',exact:false}).first().click();
  assert.ok(await provider.isVisible());
  await provider.selectOption('gemini-api');
  assert.ok(!await endpoint.isVisible());
  assert.equal(await name.inputValue(),'');
  assert.ok(!await page.locator('#model-options').isVisible());
  await capture('google');
  assert.equal(await key.getAttribute('type'),'password');
  await button.click();
  assert.equal(probes.length,1);
  await key.fill('unused-key');
  await provider.selectOption('gemini-proxy');
  assert.equal(await key.inputValue(),'');
  await endpoint.fill(mock+'/unlisted/v1beta');
  await key.fill('fixture-bad');
  await list.click();
  await page.getByText(/Dịch vụ không cung cấp danh sách/).waitFor();
  assert.ok(!await options.isVisible());
  assert.ok(await name.isEditable());
  await capture('manual');
  await name.fill('gemini-fixture');
  await button.click();
  await page.locator('#model-feedback[data-kind=error]').waitFor();
  assert.match(await status.innerText(),/401/);
  assert.ok(await apply.isDisabled());
  await capture('invalid');
  await key.fill('fixture-good');
  await endpoint.fill(mock+'/google/v1beta');
  assert.equal(await key.inputValue(),'');
  await key.fill('fixture-good');
  await name.fill('');
  await list.click();
  await options.waitFor();
  assert.deepEqual(await options.locator('option').evaluateAll(rows=>rows.map(item=>item.value)),['','gemini-fixture']);
  await options.selectOption('gemini-fixture');
  assert.equal(await name.inputValue(),'gemini-fixture');
  assert.ok(await apply.isDisabled());
  await capture('catalog');
  await button.click();
  await page.locator('#model-feedback[data-kind=ok]').waitFor();
  assert.match(await current.innerText(),/chat-default/);
  assert.ok(await apply.isEnabled());
  await apply.click();
  assert.match(await current.innerText(),/chat-default/);
  accept = true;
  await apply.click();
  await page.getByText(/Đã lưu. Lượt mới/).waitFor();
  assert.equal(await key.inputValue(),'');
  assert.equal(probes.length,3);
  await page.reload();
  await provider.waitFor();
  assert.match(await current.innerText(),/gemini-fixture/);
  assert.equal(await key.inputValue(),'');
  await list.click();
  await options.waitFor();
  assert.deepEqual(catalogs, ['/v1/models','/unlisted/v1beta/models?pageSize=1000',
    '/google/v1beta/models?pageSize=1000','/google/v1beta/models?pageSize=1000']);
  assert.equal(await key.inputValue(),'');
  await page.locator('#theme').click();
  await capture('saved-dark');
  for (const width of [1024, 768, 390, 320]) {
    await page.setViewportSize({width,height:844});
    if(width===390) await page.locator('#theme').click();
    await capture('saved-'+width);
  }
  await page.locator('.config-more summary').click();
  await capture('expanded');
  const stale = await context.newPage();
  stale.setDefaultTimeout(6000);
  stale.on('pageerror', e=>errors.push(e.message));
  stale.on('dialog', dialog=>dialog.accept());
  await stale.goto(url+'/#config');
  await stale.locator('#model-name').fill('model-from-old-tab');
  await stale.locator('#model-test').click();
  await stale.locator('#model-feedback[data-kind=ok]').waitFor();
  await page.locator('#model-reset').click();
  await page.getByText('Đã khôi phục cấu hình khởi động.').waitFor();
  await stale.locator('#model-apply').click();
  await stale.getByText(/Cấu hình đã thay đổi/).waitFor();
  assert.ok(await stale.locator('#model-apply').isDisabled());
  assert.equal(settings.view().source,'startup');
  await stale.close();
  assert.match(await current.innerText(),/chat-default/);
  assert.equal(await provider.inputValue(),'openai-compatible');
  await provider.selectOption('gemini-proxy');
  assert.equal(await endpoint.inputValue(),'');
  assert.equal(await key.inputValue(),'');
  await page.locator('#model-discard').click();
  assert.equal(await provider.inputValue(),'openai-compatible');
  const storage = await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,history.state]));
  assert.ok(!/fixture-|unused-key/.test(storage));
  assert.ok(!requests.some(r=>!r.startsWith(url+'/')||r.includes('fixture-')));
  assert.ok(!(await readFile(path.join(work,'.bot','audit.jsonl'),'utf8')).includes('fixture-'));
  assert.deepEqual(errors,[]);
  console.log({report,probes,catalogs,errors});
} catch(error) {
  console.error(errors);
  if(browser?.contexts().length) {
    const page = browser.contexts()[0].pages()[0];
    console.error((await page.locator('body').innerText()).slice(-1000));
    await page.screenshot({path:path.join(report,'failure.png'),fullPage:true});
  }
  throw error;
} finally {
  await browser?.close();
  for(const instance of [server,proxy]){ instance.closeAllConnections(); instance.close(); }
}
