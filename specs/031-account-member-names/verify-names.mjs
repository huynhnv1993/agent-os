import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
const fixture = JSON.parse(fs.readFileSync('specs/031-account-member-names/fixture.json', 'utf8'));
const base = 'http://127.0.0.1:59009/';
const page = await new Promise((resolve, reject) => {
  const req = http.get(base, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' }, timeout: 15000 }, response => {
    response.resume(); response.on('end', () => resolve({ status: response.statusCode, headers: response.headers }));
  });
  req.on('timeout', () => req.destroy(Error('Navigation timed out'))); req.on('error', reject);
});
assert.equal(page.status, 200);
const cookie = page.headers['set-cookie']?.[0]?.split(';')[0]; assert.ok(cookie);
const read = async (member, group) => {
  const started = Date.now();
  const query = new URLSearchParams({ group, user: String(member.userId), message: String(member.messageId) });
  const response = await fetch(new URL(`api/member-name?${query}`, base), { headers: { cookie }, signal: AbortSignal.timeout(60000) });
  assert.equal(response.status, 200, `Identity HTTP failure for ${member.userId}`);
  const identity = await response.json();
  assert.equal(identity.userId, member.userId);
  assert.equal(identity.source, 'telegram');
  assert.ok(identity.displayName && !/^(Chưa đồng bộ tên|Tài khoản thu thập)$/.test(identity.displayName));
  return { userId: member.userId, previouslyMissing: !!member.previouslyMissing, ...identity, durationMs: Date.now() - started };
};
const rows = await Promise.all(fixture.members.map(member => read(member, `${fixture.account}:${fixture.chatId}`)));
const prior = JSON.parse(fs.readFileSync('specs/030-complete-member-avatars/fixture.json', 'utf8'));
const deleted = await read(prior.members.find(member => member.userId === 9203625099), `${prior.account}:${prior.chatId}`);
assert.equal(deleted.deleted, true);
assert.equal(deleted.displayName, 'Tài khoản đã xóa');
const report = { at: new Date().toISOString(), ok: true, group: fixture.title, members: rows.length,
  resolved: rows.length, previouslyMissingResolved: rows.filter(row => row.previouslyMissing).length,
  rows, deletedAccount: deleted, sentMessages: false, invokedProfileAnalysis: false };
fs.writeFileSync('specs/031-account-member-names/live-check.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
