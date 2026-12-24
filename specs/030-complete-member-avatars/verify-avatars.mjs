import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';

const fixture = JSON.parse(fs.readFileSync('specs/030-complete-member-avatars/fixture.json', 'utf8'));
const diagnosis = fs.readFileSync('specs/030-complete-member-avatars/diagnosis.jsonl', 'utf8').split(/\r?\n/)
  .filter(line => line.startsWith('{')).map(line => JSON.parse(line)).filter(row => row.userId);
const base = 'http://127.0.0.1:59009/';
const page = await new Promise((resolve, reject) => {
  const req = http.get(base, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' }, timeout: 15000 }, response => {
    response.resume(); response.on('end', () => resolve({ status: response.statusCode, headers: response.headers }));
  });
  req.on('timeout', () => req.destroy(Error('Navigation timed out'))); req.on('error', reject);
});
assert.equal(page.status, 200);
const cookie = page.headers['set-cookie']?.[0]?.split(';')[0]; assert.ok(cookie);
const rows = await Promise.all(fixture.members.map(async member => {
  const started = Date.now();
  const query = new URLSearchParams({ group: `${fixture.account}:${fixture.chatId}`, user: String(member.userId), message: String(member.messageId) });
  const response = await fetch(new URL(`api/avatar?${query}`, base), { headers: { cookie }, signal: AbortSignal.timeout(60000) });
  const bytes = Buffer.from(await response.arrayBuffer());
  const expectedPhoto = diagnosis.find(row => row.userId === member.userId)?.fresh?.photo === 'UserProfilePhoto';
  if (expectedPhoto) {
    assert.equal(response.status, 200, `Available Telegram photo missing for ${member.userId}`);
    assert.ok(bytes.length > 0 && bytes.length <= 512 * 1024);
    assert.ok(/^image\/(jpeg|png|webp)$/.test(response.headers.get('content-type') ?? ''));
  }
  return { userId: member.userId, expectedPhoto, status: response.status, mime: response.headers.get('content-type'), bytes: bytes.length, durationMs: Date.now() - started };
}));
const report = { at: new Date().toISOString(), group: 'AI khắp mọi nơi', tested: rows.length, availableTelegramPhotos: rows.filter(row => row.expectedPhoto).length,
  downloadedPhotos: rows.filter(row => row.status === 200).length, rows, sentMessages: false, biometricOperations: false };
fs.writeFileSync('specs/030-complete-member-avatars/live-check.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
