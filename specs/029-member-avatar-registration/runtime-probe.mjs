import assert from 'node:assert/strict';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { startAdminConsole } from '/app/dist/admin/console-server.js';
import { SandboxFs } from '/app/dist/security/sandbox-fs.js';
import { AccountArchiveStore } from '/app/dist/storage/account-archive-store.js';
import { MemberAvatarReader } from '/app/dist/admin/member-avatar.js';
import { readTelegramMemberAvatar } from '/app/dist/telegram/member-avatar.js';
import { MtprotoReadOnlyObserver } from '/app/dist/telegram/mtproto-observer.js';

assert.equal(typeof readTelegramMemberAvatar, 'function');
assert.equal(typeof MtprotoReadOnlyObserver.prototype.readMemberAvatar, 'function');
const sandbox = new SandboxFs('/app/workspace');
await sandbox.ensureRoot();
const archive = new AccountArchiveStore(sandbox, '91', 0);
await archive.write(`${archive.group(-1001)}/group.json`, { chatId: -1001, title: 'Fixture', protected: false });
for (let id = 1; id <= 8; id++) await archive.saveMessage({ chatId: -1001, messageId: id, senderId: String(id), date: '2026-12-16T00:00:00Z', text: 'Fixture', outgoing: false, raw: {} });
const db = new DatabaseSync(await sandbox.resolveSafePath('.bot/faces.sqlite'));
db.exec('CREATE TABLE face_templates (user_id INTEGER, created_at TEXT)');
db.prepare('INSERT INTO face_templates VALUES (?,?)').run(7, '2026-12-10T08:07:57Z');
db.close();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
let calls = 0, active = 0, peak = 0;
const avatars = new MemberAvatarReader('', undefined, async (id, scope, signal) => {
  calls++; active++; peak = Math.max(peak, active);
  assert.deepEqual(scope, { account: '91', chatId: -1001, messageId: id });
  await new Promise(resolve => setImmediate(resolve));
  signal.throwIfAborted(); active--; return png;
});
const running = await startAdminConsole(sandbox, {}, { avatars });
try {
  const headers = await new Promise((resolve, reject) => {
    http.get(running.url, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, response => { response.resume(); resolve(response.headers); }).on('error', reject);
  });
  const cookie = headers['set-cookie']?.[0]?.split(';')[0]; assert.ok(cookie);
  const read = route => fetch(new URL(route, running.url), { headers: { cookie } });
  const members = await (await read('api/members?group=91:-1001')).json();
  assert.deepEqual(members.items.find(m => Number(m.userId) === 7).faceRegistration, { state: 'registered', sampleCount: 1, lastRegisteredAt: '2026-12-10T08:07:57Z' });
  const tree = await (await read('api/member-tree?group=91:-1001&user=7')).json();
  assert.equal(tree.member.faceRegistration.state, 'registered');
  await Promise.all(Array.from({ length: 8 }, async (_, i) => {
    const response = await read(`api/avatar?group=91:-1001&user=${i + 1}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  }));
  assert.equal(calls, 8); assert.ok(peak <= 4);
  assert.equal((await read('api/avatar?group=91:-1001&user=99')).status, 404);
  assert.equal((await fetch(new URL('api/members?group=91:-1001', running.url))).status, 401);
  assert.equal((await fetch(running.url, { headers: { origin: 'https://foreign.invalid' } })).status, 403);
  assert.ok((await (await read('inspectors.js')).text()).includes('Đã đăng ký khuôn mặt'));
  console.log(JSON.stringify({ ok: true, externalNetwork: false, syntheticWorkspace: true, avatarResponses: 8, peak, registrationListAndTree: true, missingSession: 401, foreignOrigin: 403 }));
} finally { running.close(); }
