import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const call = args => {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) throw Error(`Docker ${args[0]} failed; configuration output withheld`);
  return result.stdout;
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pointer = 'specs/035-member-photo-chat/deployment-current.json';
const priorDirectory = JSON.parse(fs.readFileSync(fs.existsSync(pointer) ? pointer : 'specs/034-admin-chat-scope/deployment-current.json', 'utf8')).directory;
const prior = JSON.parse(fs.readFileSync(path.join(priorDirectory, 'release.json'), 'utf8'));
const current = JSON.parse(call(['inspect', 'cuc-suc-bot']))[0];
assert.equal(current.Image, prior.candidateImage);
assert.equal(current.State.Health.Status, 'healthy');
assert.equal(current.Config.Labels['com.docker.compose.project'], 'nifty-rutherford');
const compose = JSON.parse(call(['compose', 'config', '--format', 'json'])).services.bot;
const envObject = entries => Object.fromEntries(entries.map(entry => { const i = entry.indexOf('='); return [entry.slice(0, i), entry.slice(i + 1)]; }));
const base = JSON.parse(call(['image', 'inspect', current.Image]))[0];
assert.deepEqual(envObject(current.Config.Env), { ...envObject(base.Config.Env), ...compose.environment });
assert.deepEqual(compose.ports.map(p => [p.host_ip, String(p.published), p.target]), [['127.0.0.1', '59009', 59009]]);
const normalize = value => value.replaceAll('\\', '/').replace(/^([A-Za-z]):\//, (_, drive) => `/run/desktop/mnt/host/${drive.toLowerCase()}/`);
const expectedConfigurationHash = hash(JSON.stringify({ env: Object.entries(envObject(current.Config.Env)).sort(), mounts: current.Mounts.map(m => [m.Type, normalize(m.Source), m.Destination, m.RW]).sort(), restart: current.HostConfig.RestartPolicy, user: current.Config.User, entry: current.Config.Entrypoint, cmd: current.Config.Cmd }));
assert.equal(expectedConfigurationHash, prior.expectedConfigurationHash);
assert.equal(compose.volumes.length, current.Mounts.length);
for (const volume of compose.volumes) {
  const mount = current.Mounts.find(m => m.Destination === volume.target); assert.ok(mount);
  assert.equal(volume.type, mount.Type); assert.equal(Boolean(volume.read_only), !mount.RW);
  assert.equal(normalize(volume.type === 'volume' ? `nifty-rutherford_${volume.source}` : volume.source), normalize(volume.type === 'volume' ? mount.Name : mount.Source));
}
assert.equal(compose.restart, current.HostConfig.RestartPolicy.Name);
assert.equal(compose.stop_grace_period, '3m0s');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const directory = path.resolve(`workspace/.deployment-backups/spec035-${stamp}`);
const context = path.join(directory, 'image');
fs.mkdirSync(context, { recursive: true });
const rollback = `cuc-suc-agent-os:rollback-spec035-${stamp.toLowerCase()}`;
const releaseTag = `cuc-suc-agent-os:spec035-${stamp.toLowerCase()}`;
call(['image', 'tag', current.Image, rollback]);
assert.equal(JSON.parse(call(['image', 'inspect', 'cuc-suc-agent-os:latest']))[0].Id, current.Image);
const modules = ["admin/archive-members","admin/chat-avatar","admin/chat-evidence","admin/chat","shared/member-photo","telegram/ai-query-pipeline","telegram/avatar-consent","telegram/bot","telegram/commands","telegram/group-member-photo","telegram/member-avatar","telegram/mtproto-observer","telegram/publisher"];
const files = [...modules.flatMap(name => [`dist/${name}.js`, `dist/${name}.js.map`]), ...["chat.css","chat.js"].map(file=>'src/admin/web/'+file)];
const hashes = files.map(file => {
  const target = path.join(context, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(file, target);
  if (!file.endsWith('.map') && prior.expectedFiles.some(item=>item.path===file)) {
    const baseline = path.join(directory, 'baseline', file);
    fs.mkdirSync(path.dirname(baseline), { recursive: true });
    const original = spawnSync('docker',['exec','cuc-suc-bot','cat','/app/'+file], {maxBuffer:8*1024*1024});
    assert.equal(original.status,0,'Cannot back up '+file);
    fs.writeFileSync(baseline,original.stdout);
  }
  return { path: file, sha256: hash(fs.readFileSync(file)) };
});
fs.writeFileSync(path.join(context, 'Dockerfile'), `FROM ${rollback}\nCOPY --chown=node:node dist/ /app/dist/\nCOPY --chown=node:node src/ /app/src/\n`);
fs.copyFileSync('docker-compose.yml', path.join(directory, 'original.compose.yml'));
fs.writeFileSync(path.join(directory, 'rollback.compose.json'), JSON.stringify({ services: { bot: { image: rollback } } }, null, 2));
const release = { at: new Date().toISOString(), directory, context, baseImage: current.Image, oldContainerId: current.Id, oldHostname: current.Config.Hostname,
  rollback, releaseTag, expectedConfigurationHash, files: hashes, expectedFiles: [...new Map([...prior.expectedFiles, ...hashes].map(item => [item.path, item])).values()] };
call(['build','--pull=false','--network=none','-t',releaseTag,context]);
release.candidateImage = JSON.parse(call(['image','inspect',releaseTag]))[0].Id;
fs.writeFileSync(path.join(directory, 'release.json'), JSON.stringify(release, null, 2));
fs.writeFileSync('specs/035-member-photo-chat/deployment-current.json', JSON.stringify({ directory }, null, 2));
console.log(JSON.stringify({ releaseTag, rollback, directory, files: files.length, configurationPreflight: 'passed' }, null, 2));
