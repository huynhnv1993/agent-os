// One-time, bounded recovery of a confirmed orphan. Never reclaim a live writer.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const expectedHost = process.argv[2];
assert.match(expectedHost ?? '', /^[a-f0-9]{12}$/);
const call = args => {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  assert.equal(result.status, 0, `Docker ${args[0]} failed`);
  return result.stdout;
};
const ids = call(['ps', '-aq']).trim().split(/\s+/).filter(Boolean);
const containers = JSON.parse(call(['inspect', ...ids]));
assert.equal(containers.some(c => c.Config.Hostname === expectedHost || c.Id.startsWith(expectedHost)), false, 'Previous owner still exists');
const current = containers.find(c => c.Name === '/cuc-suc-bot');
assert.ok(current?.State.Running);
const root = fs.realpathSync('workspace');
const normalize = value => value.replaceAll('\\', '/').replace(/^([A-Za-z]):\//, (_, drive) => `/run/desktop/mnt/host/${drive.toLowerCase()}/`);
const writers = containers.filter(c => c.State.Running && c.Mounts.some(m => m.RW && normalize(m.Source) === normalize(root)));
assert.deepEqual(writers.map(c => c.Id), [current.Id], 'More than one running container shares the workspace');
const heartbeat = JSON.parse(fs.readFileSync(path.join(root, '.bot/heartbeat.json'), 'utf8'));
assert.equal(heartbeat.mtprotoOk, false);
const logs = spawnSync('docker', ['logs', '--since', current.State.StartedAt, 'cuc-suc-bot'], { encoding: 'utf8' });
assert.equal(logs.status, 0);
assert.match(logs.stdout + logs.stderr, /MTProto Read-Only Observer startup failed[\s\S]*EEXIST[\s\S]*writer\.lock/);
const { directory } = JSON.parse(fs.readFileSync('specs/028-docker-admin-console/deployment-current.json', 'utf8'));
const backup = fs.realpathSync(directory);
assert.ok(backup.startsWith(path.join(root, '.deployment-backups') + path.sep));
const archive = path.join(root, '.bot/account-archive');
const candidates = fs.readdirSync(archive, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => path.join(archive, entry.name, 'writer.lock')).filter(file => fs.existsSync(file));
const recovered = [];
for (const file of candidates) {
  const original = fs.readFileSync(file);
  const lock = JSON.parse(original);
  if (lock.host !== expectedHost) continue;
  assert.ok(Date.parse(lock.startedAt) < Date.parse(current.State.StartedAt));
  assert.ok(fs.realpathSync(file).startsWith(archive + path.sep));
  const destination = path.join(backup, `orphan-writer-lock-${recovered.length + 1}.json`);
  assert.equal(fs.existsSync(destination), false);
  assert.deepEqual(fs.readFileSync(file), original, 'Lock changed during verification');
  fs.renameSync(file, destination);
  recovered.push({ priorHost: lock.host, startedAt: lock.startedAt, sha256: createHash('sha256').update(original).digest('hex'), backupName: path.basename(destination) });
}
assert.equal(recovered.length, 1, 'Expected one confirmed stale lock');
fs.writeFileSync(path.join(backup, 'lock-recovery.json'), JSON.stringify({ at: new Date().toISOString(), recovered, dataFilesChanged: false }, null, 2));
fs.writeFileSync('specs/028-docker-admin-console/deployment-before-restart.json', JSON.stringify({ at: new Date().toISOString(), containerId: current.Id, startedAt: current.State.StartedAt, mtprotoConnected: false, reason: 'Orphan archive writer lock from an absent prior container; preserved in release backup.' }, null, 2));
console.log(JSON.stringify({ recoveredLocks: recovered.length, previousContainerAbsent: true, onlyCurrentContainerSharesWorkspace: true, lockPreservedInBackup: true, dataFilesChanged: false }));
