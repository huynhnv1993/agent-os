import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const { directory } = JSON.parse(fs.readFileSync('specs/029-member-avatar-registration/deployment-current.json', 'utf8'));
const release = JSON.parse(fs.readFileSync(path.join(directory, 'release.json'), 'utf8'));
const call = args => {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) throw Error(`Docker ${args[0]} failed`);
  return result.stdout;
};
const container = JSON.parse(call(['inspect', 'cuc-suc-bot']))[0];
assert.equal(container.Image, release.candidateImage);
assert.equal(container.State.Health.Status, 'healthy');
assert.equal(container.RestartCount, 0);
assert.deepEqual(container.NetworkSettings.Ports['59009/tcp'], [{ HostIp: '127.0.0.1', HostPort: '59009' }]);
assert.deepEqual(Object.keys(container.HostConfig.PortBindings), ['59009/tcp']);
assert.equal(container.Config.StopTimeout, 180);
const normalize = value => value.replaceAll('\\', '/').replace(/^([A-Za-z]):\//, (_, drive) => `/run/desktop/mnt/host/${drive.toLowerCase()}/`);
const env = container.Config.Env.map(entry => { const i = entry.indexOf('='); return [entry.slice(0, i), entry.slice(i + 1)]; }).sort();
const signature = createHash('sha256').update(JSON.stringify({ env, mounts: container.Mounts.map(m => [m.Type, normalize(m.Source), m.Destination, m.RW]).sort(), restart: container.HostConfig.RestartPolicy, user: container.Config.User, entry: container.Config.Entrypoint, cmd: container.Config.Cmd })).digest('hex');
assert.equal(signature, release.expectedConfigurationHash, 'Runtime configuration changed');
const hashScript = "const fs=require('fs'),crypto=require('crypto');console.log(JSON.stringify(JSON.parse(process.argv[1]).map(path=>({path,sha256:crypto.createHash('sha256').update(fs.readFileSync('/app/'+path)).digest('hex')}))));";
const hashes = JSON.parse(call(['exec', 'cuc-suc-bot', 'node', '-e', hashScript, JSON.stringify(release.expectedFiles.map(f => f.path))]));
assert.deepEqual(hashes, release.expectedFiles);
const heartbeat = JSON.parse(fs.readFileSync('workspace/.bot/heartbeat.json', 'utf8'));
const worker = JSON.parse(fs.readFileSync('workspace/.bot/maintenance/action-worker.json', 'utf8'));
const heartbeatAgeMs = Date.now() - Date.parse(heartbeat.updatedAt);
const workerAgeMs = Date.now() - Date.parse(worker.at);
assert.ok(heartbeatAgeMs >= -5000 && heartbeatAgeMs < 180000);
assert.ok(workerAgeMs >= -5000 && workerAgeMs < 30000);
assert.equal(worker.workflows?.capability, 'group-workflows-v1');
assert.equal(worker.workflows.model, true);
assert.equal(worker.stopped, false);
assert.equal(worker.lastError, null);
assert.equal(heartbeat.mtprotoOk, true);
const logs = spawnSync('docker', ['logs', '--since', container.State.StartedAt, 'cuc-suc-bot'], { encoding: 'utf8' });
assert.equal(logs.status, 0);
const output = `${logs.stdout}\n${logs.stderr}`;
const failures = ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'SyntaxError', 'ACTION_WORKER_IO_ERROR', 'EACCES', 'EPERM', '[AdminConsole] Failed to auto-start', 'ARCHIVE_WRITER_LOCKED'].filter(code => output.includes(code));
assert.deepEqual(failures, []);
const report = { at: new Date().toISOString(), ok: true, image: container.Image, releaseTag: release.releaseTag, rollback: release.rollback,
  health: container.State.Health.Status, automaticRestarts: container.RestartCount, publishedPort: '127.0.0.1:59009:59009', configurationMatched: true,
  artifactHashesMatched: hashes.length, overlayFiles: release.files.length, heartbeatAgeMs, workerAgeMs,
  workerCapability: worker.workflows.capability, modelAdapterReady: worker.workflows.model, mtprotoConnected: heartbeat.mtprotoOk, startupFailureCodes: failures };
fs.writeFileSync('specs/029-member-avatar-registration/deployment-check.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (process.argv.includes('--live') || process.argv.includes('--avatars-only')) {
  const base = 'http://127.0.0.1:59009/';
  const page = await new Promise((resolve, reject) => {
    const req = http.get(base, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' }, timeout: 15000 }, response => {
      response.resume(); response.on('end', () => resolve({ status: response.statusCode, headers: response.headers }));
    });
    req.on('timeout', () => req.destroy(Error('Navigation timed out'))); req.on('error', reject);
  });
  assert.equal(page.status, 200);
  const cookie = page.headers['set-cookie']?.[0]?.split(';')[0]; assert.ok(cookie);
  const read = (route, values = {}) => fetch(new URL(`api/${route}?${new URLSearchParams(values)}`, base), { headers: { cookie }, signal: AbortSignal.timeout(120000) });
  const groupMeta = JSON.parse(fs.readFileSync('workspace/.bot/account-archive/100000001/groups/m1005900104310/group.json', 'utf8'));
  assert.equal(groupMeta.title, 'AI khắp mọi nơi');
  const group = { title: groupMeta.title, key: `100000001:${groupMeta.chatId}` };
  console.log('Checking the requested group directly; no full overview scan.');
  let members = null, registered = null;
  if (!process.argv.includes('--avatars-only')) {
    const response = await read('members', { group: group.key }); assert.equal(response.status, 200);
    members = await response.json();
    registered = members.items.find(m => Number(m.userId) === 1617979010); assert.ok(registered, 'Requested member absent from first page');
    assert.equal(registered.faceRegistration.state, 'registered');
    assert.equal(registered.faceRegistration.sampleCount, 1);
    console.log(JSON.stringify({ memberProjection: response.status, items: members.items.length, registration: registered.faceRegistration }));
  }
  const ids = [1617979010, 621659577, 779676902, 807645954, 1842708159, 1853120860, 1833203737, 5405762459];
  const avatars = await Promise.all(ids.map(async user => {
    const started = Date.now();
    const image = await read('avatar', { group: group.key, user });
    const body = Buffer.from(await image.arrayBuffer());
    return { userId: user, status: image.status, mime: image.headers.get('content-type'), bytes: body.length, durationMs: Date.now() - started };
  }));
  const live = { at: new Date().toISOString(), groupTitle: group.title, memberCount: members?.items.length ?? null, registration: registered?.faceRegistration ?? null,
    registrationListAndTreeMatch: null, avatars, telegramReadOnly: true, newRegistration: false, modelCalled: false };
  fs.writeFileSync('specs/029-member-avatar-registration/live-check.json', JSON.stringify(live, null, 2));
  console.log(JSON.stringify(live, null, 2));
  assert.equal(avatars.find(a => a.userId === 1617979010)?.status, 200, 'Requested member avatar unavailable');
  if (process.argv.includes('--tree') && registered) {
    const treeResponse = await read('member-tree', { group: group.key, user: 1617979010 }); assert.equal(treeResponse.status, 200);
    const tree = await treeResponse.json();
    assert.deepEqual(tree.member.faceRegistration, registered.faceRegistration);
    live.registrationListAndTreeMatch = true;
    fs.writeFileSync('specs/029-member-avatar-registration/live-check.json', JSON.stringify(live, null, 2));
  }
}
