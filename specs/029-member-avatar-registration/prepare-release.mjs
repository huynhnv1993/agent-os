import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

const call = args => {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) throw Error(`Docker ${args[0]} failed; output withheld to protect configuration`);
  return result.stdout;
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const current = JSON.parse(call(['inspect', 'cuc-suc-bot']))[0];
const priorCheck = JSON.parse(fs.readFileSync('specs/028-docker-admin-console/deployment-check.json', 'utf8'));
assert.equal(current.Image, priorCheck.image);
assert.equal(current.State.Health.Status, 'healthy');
assert.equal(current.Config.Labels['com.docker.compose.project'], 'nifty-rutherford');
const compose = JSON.parse(call(['compose', 'config', '--format', 'json'])).services.bot;
const envObject = entries => Object.fromEntries(entries.map(entry => { const i = entry.indexOf('='); return [entry.slice(0, i), entry.slice(i + 1)]; }));
const base = JSON.parse(call(['image', 'inspect', current.Image]))[0];
assert.deepEqual(envObject(current.Config.Env), { ...envObject(base.Config.Env), ...compose.environment }, 'Unexpected environment change');
assert.deepEqual(compose.ports.map(p => [p.host_ip, String(p.published), p.target]), [['127.0.0.1', '59009', 59009]]);
const normalize = value => value.replaceAll('\\', '/').replace(/^([A-Za-z]):\//, (_, drive) => `/run/desktop/mnt/host/${drive.toLowerCase()}/`);
assert.equal(compose.volumes.length, current.Mounts.length);
for (const volume of compose.volumes) {
  const mount = current.Mounts.find(m => m.Destination === volume.target);
  assert.ok(mount);
  assert.equal(volume.type, mount.Type);
  assert.equal(Boolean(volume.read_only), !mount.RW);
  assert.equal(normalize(volume.type === 'volume' ? `nifty-rutherford_${volume.source}` : volume.source), normalize(volume.type === 'volume' ? mount.Name : mount.Source));
}
assert.equal(compose.restart, current.HostConfig.RestartPolicy.Name);
assert.equal(compose.stop_grace_period, '3m0s');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const directory = path.resolve(`workspace/.deployment-backups/spec029-${stamp}`);
const context = path.join(directory, 'image');
fs.mkdirSync(context, { recursive: true });
const rollback = `cuc-suc-agent-os:rollback-spec029-${stamp.toLowerCase()}`;
const releaseTag = `cuc-suc-agent-os:spec029-${stamp.toLowerCase()}`;
call(['image', 'tag', current.Image, rollback]);
assert.equal(JSON.parse(call(['image', 'inspect', 'cuc-suc-agent-os:latest']))[0].Id, current.Image);

// Keep the unrelated, previously excluded daily-count work in the user's source.
// Only the staged release source omits that pre-existing change.
const archivePath = 'src/admin/archive-members.ts';
const originalSource = fs.readFileSync(archivePath, 'utf8');
const stagedSource = originalSource
  .replace(/^\s*const daily = previous\?\.daily \?\? \{\};\r?\n/m, '\n')
  .replace(/^\s*\/\/ Calendar dates use the admin's displayed timezone, UTC\+07:00\.\r?\n/m, '')
  .replace(/^\s*if \(at\) \{ const day = new Date\(Date\.parse\(at\) \+ 7 \* 3600000\).*\r?\n/m, '')
  .replace(/^\s*daily, undated: \(previous\?\.undated \?\? 0\) \+ \(at \? 0 : 1\),\r?\n/m, '');
assert.notEqual(stagedSource, originalSource);
const compiled = ts.transpileModule(stagedSource, { fileName: archivePath,
  compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ES2022, sourceMap: true, inlineSources: true } });
const baselineFile = path.join(directory, 'baseline-archive-members.js');
call(['cp', 'cuc-suc-bot:/app/dist/admin/archive-members.js', baselineFile]);
const baseline = fs.readFileSync(baselineFile, 'utf8').replaceAll('\r\n', '\n');
const stagedJs = compiled.outputText.replaceAll('\r\n', '\n').trimEnd();
assert.equal(stagedJs.split('    async hasMember(')[0], baseline.split('    async hasMember(')[0], 'Unrelated archive-reader runtime changes');
const expectedTail = baseline.slice(baseline.indexOf('    async hasMember('))
  .replace('    async hasMember(ref, userId) {', '    async hasMember(ref, userId) {\n        return await this.sourceMessageId(ref, userId) !== null;\n    }\n    async sourceMessageId(ref, userId) {')
  .replace('return false;', 'return null;').replace('return true;', 'return id;')
  .replace('(await this.scan(ref)).members.has(userId)', '(await this.scan(ref)).members.get(userId)?.messageId ?? null').trimEnd();
assert.equal(stagedJs.slice(stagedJs.indexOf('    async hasMember(')), expectedTail);
const sourceMap = JSON.parse(compiled.sourceMapText);
sourceMap.sources = ['../../../src/admin/archive-members.ts'];
fs.mkdirSync(path.join(directory, 'source'), { recursive: true });
fs.writeFileSync(path.join(directory, 'source/archive-members.ts'), stagedSource);

const modules = ['index', 'admin/archive-members', 'admin/member-avatar', 'admin/member-registration', 'admin/console-data', 'admin/console-server', 'telegram/member-avatar', 'telegram/mtproto-observer'];
const files = [...modules.flatMap(name => [`dist/${name}.js`, `dist/${name}.js.map`]), 'src/admin/web/inspectors.js'];
const hashes = files.map(file => {
  const bytes = file === 'dist/admin/archive-members.js' ? Buffer.from(stagedJs)
    : file === 'dist/admin/archive-members.js.map' ? Buffer.from(JSON.stringify(sourceMap)) : fs.readFileSync(file);
  const target = path.join(context, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  return { path: file, sha256: hash(bytes) };
});
const priorFiles = [];
for (const spec of ['027-dynamic-workflows', '028-docker-admin-console']) {
  const previousDirectory = JSON.parse(fs.readFileSync(`specs/${spec}/deployment-current.json`, 'utf8')).directory;
  priorFiles.push(...JSON.parse(fs.readFileSync(path.join(previousDirectory, 'release.json'), 'utf8')).files);
}
const previousFiles = [...new Map(priorFiles.map(item => [item.path, item])).values()];
const hashScript = "const fs=require('fs'),crypto=require('crypto');console.log(JSON.stringify(JSON.parse(process.argv[1]).map(path=>({path,sha256:crypto.createHash('sha256').update(fs.readFileSync('/app/'+path)).digest('hex')}))));";
assert.deepEqual(JSON.parse(call(['exec', 'cuc-suc-bot', 'node', '-e', hashScript, JSON.stringify(previousFiles.map(f => f.path))])), previousFiles);
fs.writeFileSync(path.join(context, 'Dockerfile'), `FROM ${rollback}\nCOPY --chown=node:node dist/ /app/dist/\nCOPY --chown=node:node src/ /app/src/\n`);
fs.copyFileSync('docker-compose.yml', path.join(directory, 'original.compose.yml'));
fs.writeFileSync(path.join(directory, 'rollback.compose.json'), JSON.stringify({ services: { bot: { image: rollback } } }, null, 2));
const expectedConfigurationHash = hash(JSON.stringify({ env: Object.entries(envObject(current.Config.Env)).sort(), mounts: current.Mounts.map(m => [m.Type, normalize(m.Source), m.Destination, m.RW]).sort(), restart: current.HostConfig.RestartPolicy, user: current.Config.User, entry: current.Config.Entrypoint, cmd: current.Config.Cmd }));
const release = { at: new Date().toISOString(), directory, context, baseImage: current.Image, rollback, releaseTag, expectedConfigurationHash, files: hashes,
  expectedFiles: [...new Map([...previousFiles, ...hashes].map(item => [item.path, item])).values()], excludedLocalChange: 'Archive daily/undated counts; staged runtime differs from baseline only by sourceMessageId', sourceWorkspaceUnchanged: fs.readFileSync(archivePath, 'utf8') === originalSource };
fs.writeFileSync(path.join(directory, 'release.json'), JSON.stringify(release, null, 2));
fs.writeFileSync('specs/029-member-avatar-registration/deployment-current.json', JSON.stringify({ directory }, null, 2));
console.log(JSON.stringify({ directory, releaseTag, rollback, configurationPreflight: 'passed', files: hashes.length, sourceWorkspaceUnchanged: release.sourceWorkspaceUnchanged }, null, 2));
