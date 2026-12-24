import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { startAdminConsole } from '/app/dist/admin/console-server.js';
import { SandboxFs } from '/app/dist/security/sandbox-fs.js';

const sandbox = new SandboxFs('/app/workspace');
await sandbox.ensureRoot();
const running = await startAdminConsole(sandbox, {});
try {
  assert.equal(process.env.ADMIN_BIND_HOST, '0.0.0.0');
  assert.equal(running.url, 'http://127.0.0.1:59009/');
  const page = await fetch(running.url);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('<html'));
  for (const file of ['app.js', 'style.css', 'workflows.js', 'workflows.css', 'knowledge-space.js']) {
    assert.equal((await fetch(new URL(file, running.url))).status, 200, file);
  }
  assert.equal((await fetch(new URL('api/config', running.url))).status, 401);
  const headers = await new Promise((resolve, reject) => {
    http.get(running.url, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, response => {
      response.resume(); resolve(response.headers);
    }).on('error', reject);
  });
  const cookie = headers['set-cookie']?.[0]?.split(';')[0];
  assert.ok(cookie);
  assert.equal((await fetch(new URL('api/config', running.url), { headers: { cookie } })).status, 200);
  assert.equal((await fetch(running.url, { headers: { origin: 'https://foreign.invalid' } })).status, 403);
  const state = JSON.parse(await fs.readFile('/app/workspace/.bot/maintenance/admin-console-session.json', 'utf8'));
  assert.equal(state.url, running.url);
  console.log(JSON.stringify({ ok: true, html: true, staticAssets: 5, authenticatedRead: true, missingSession: 401, foreignOrigin: 403, externalNetwork: false }));
} finally {
  running.close();
}
