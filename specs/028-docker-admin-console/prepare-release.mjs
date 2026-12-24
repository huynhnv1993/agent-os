import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const call = (args) => {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) throw Error(`Docker ${args[0]} failed (details withheld to avoid config disclosure)`);
  return result.stdout;
};
const current = JSON.parse(call(['inspect', 'cuc-suc-bot']))[0];
assert.equal(current.State.Health.Status, 'healthy');
assert.equal(current.Config.Labels['com.docker.compose.project'], 'nifty-rutherford');
const compose = JSON.parse(call(['compose', 'config', '--format', 'json'])).services.bot;
assert.deepEqual(compose.ports.map(p => ({ host: p.host_ip, published: String(p.published), target: p.target })),
  [{ host: '127.0.0.1', published: '59009', target: 59009 }]);
const changedKeys = ['ADMIN_BIND_HOST', 'ADMIN_CONSOLE_ENABLED', 'ADMIN_PORT'];
const base = JSON.parse(call(['image', 'inspect', current.Image]))[0];
const envObject = entries => Object.fromEntries(entries.map(entry => { const i = entry.indexOf('='); return [entry.slice(0, i), entry.slice(i + 1)]; }));
const beforeEnv = envObject(current.Config.Env);
const afterEnv = { ...envObject(base.Config.Env), ...compose.environment };
const changed = [...new Set([...Object.keys(beforeEnv), ...Object.keys(afterEnv)])]
  .filter(key => beforeEnv[key] !== afterEnv[key]).sort();
assert.deepEqual(changed, changedKeys, 'Unexpected environment change');
assert.equal(afterEnv.ADMIN_BIND_HOST, '0.0.0.0');
assert.equal(afterEnv.ADMIN_PORT, '59009');
assert.equal(afterEnv.ADMIN_CONSOLE_ENABLED, 'true');
const normalize = value => value.replaceAll('\\', '/').replace(/^([A-Za-z]):\//, (_, drive) => `/run/desktop/mnt/host/${drive.toLowerCase()}/`);
for (const volume of compose.volumes) {
  const existing = current.Mounts.find(mount => mount.Destination === volume.target);
  assert.ok(existing, 'Unknown volume target');
  assert.equal(volume.type, existing.Type);
  assert.equal(Boolean(volume.read_only), !existing.RW);
  assert.equal(normalize(volume.type === 'volume' ? `nifty-rutherford_${volume.source}` : volume.source),
    normalize(volume.type === 'volume' ? existing.Name : existing.Source), 'Mount location differs');
}
assert.equal(compose.volumes.length, current.Mounts.length);
assert.equal(compose.restart, current.HostConfig.RestartPolicy.Name);
assert.equal(compose.stop_grace_period, '3m0s');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const directory = path.resolve(`workspace/.deployment-backups/spec028-${stamp}`);
const context = path.join(directory, 'image');
fs.mkdirSync(context, { recursive: true });
const rollback = `cuc-suc-agent-os:rollback-spec028-${stamp.toLowerCase()}`;
const releaseTag = `cuc-suc-agent-os:spec028-${stamp.toLowerCase()}`;
call(['image', 'tag', current.Image, rollback]);
const latest = JSON.parse(call(['image', 'inspect', 'cuc-suc-agent-os:latest']))[0].Id;
const previousLatestTag = `cuc-suc-agent-os:previous-latest-spec028-${stamp.toLowerCase()}`;
call(['image', 'tag', latest, previousLatestTag]);
const files = ['dist/admin/console-server.js', 'dist/admin/console-server.js.map'];
const hashes = files.map(file => {
  fs.copyFileSync(file, path.join(context, path.basename(file)));
  return { path: file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
});
fs.writeFileSync(path.join(context, 'Dockerfile'), `FROM ${rollback}\nCOPY --chown=node:node console-server.js console-server.js.map /app/dist/admin/\n`);
// The original Compose has no secrets; its env_file reference remains relative to the repo.
const original = spawnSync('git', ['show', 'HEAD:docker-compose.yml'], { encoding: 'utf8' });
assert.equal(original.status, 0);
fs.writeFileSync(path.join(directory, 'original.compose.yml'), original.stdout);
fs.writeFileSync(path.join(directory, 'rollback.compose.json'), JSON.stringify({ services: { bot: { image: rollback, stop_grace_period: '180s' } } }, null, 2));
const configurationHash = createHash('sha256').update(JSON.stringify({ env: Object.entries(afterEnv).sort(), mounts: current.Mounts.map(m => [m.Type, normalize(m.Source), m.Destination, m.RW]).sort(), restart: current.HostConfig.RestartPolicy, user: current.Config.User, entry: current.Config.Entrypoint, cmd: current.Config.Cmd })).digest('hex');
const release = { at: new Date().toISOString(), directory, context, baseImage: current.Image, rollback, releaseTag, previousLatestTag, previousLatestImage: latest, expectedConfigurationHash: configurationHash, changedEnvironmentKeys: changedKeys, files: hashes, originalCompose: path.join(directory, 'original.compose.yml'), rollbackCompose: path.join(directory, 'rollback.compose.json') };
fs.writeFileSync(path.join(directory, 'release.json'), JSON.stringify(release, null, 2));
fs.writeFileSync('specs/028-docker-admin-console/deployment-current.json', JSON.stringify({ directory }, null, 2));
console.log(JSON.stringify({ directory, releaseTag, rollback, configurationPreflight: 'passed', replacedFiles: files }, null, 2));
