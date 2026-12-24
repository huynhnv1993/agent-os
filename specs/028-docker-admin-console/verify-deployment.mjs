import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const { directory } = JSON.parse(fs.readFileSync('specs/028-docker-admin-console/deployment-current.json', 'utf8'));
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
assert.equal(signature, release.expectedConfigurationHash, 'Configuration differs beyond approved admin settings');
const priorDirectory = JSON.parse(fs.readFileSync('specs/027-dynamic-workflows/deployment-current.json', 'utf8')).directory;
const priorFiles = JSON.parse(fs.readFileSync(path.join(priorDirectory, 'release.json'), 'utf8')).files;
const expectedFiles = [...new Map([...priorFiles, ...release.files].map(item => [item.path, item])).values()];
const hashScript = `const fs=require('fs'),crypto=require('crypto');console.log(JSON.stringify(JSON.parse(process.argv[1]).map(file=>({path:file,sha256:crypto.createHash('sha256').update(fs.readFileSync('/app/'+file)).digest('hex')}))));`;
const hashes = JSON.parse(call(['exec', 'cuc-suc-bot', 'node', '-e', hashScript, JSON.stringify(expectedFiles.map(item => item.path))]));
assert.deepEqual(hashes, expectedFiles);
const request = (pathname, headers = {}) => new Promise((resolve, reject) => {
  const req = http.get(`http://127.0.0.1:59009${pathname}`, { headers, timeout: 15000 }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
  });
  req.on('timeout', () => req.destroy(Error('HTTP timeout')));
  req.on('error', reject);
});
const page = await request('/', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' });
assert.equal(page.status, 200);
assert.ok(page.body.includes('<html'));
const cookie = page.headers['set-cookie']?.[0]?.split(';')[0];
assert.ok(cookie);
assert.equal((await request('/api/config', { cookie })).status, 200);
const denied = {
  missingSession: (await request('/api/config')).status,
  foreignHost: (await request('/', { host: 'foreign.invalid' })).status,
  foreignOrigin: (await request('/', { origin: 'https://foreign.invalid' })).status,
};
assert.deepEqual(denied, { missingSession: 401, foreignHost: 421, foreignOrigin: 403 });
assert.equal((await request('/', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'cross-site' })).headers['set-cookie'], undefined);
const assets = ['app.js', 'style.css', 'inspectors.js', 'knowledge-network.js', 'knowledge-network-view.js', 'knowledge-space.js', 'knowledge-space-state.js', 'knowledge-overview.js', 'rag-lab.js', 'diagnostics.js', 'workflows.js', 'workflows.css', 'task-center.js', 'member-analysis.js'];
for (const asset of assets) {
  const result = await request(`/${asset}`);
  assert.equal(result.status, 200, asset);
  assert.ok(result.body.length > 0, asset);
}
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
const failures = ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'SyntaxError', 'ACTION_WORKER_IO_ERROR', 'EACCES', 'EPERM', '[AdminConsole] Failed to auto-start'].filter(code => output.includes(code));
assert.deepEqual(failures, []);
let restartVerified = false;
const previousPath = 'specs/028-docker-admin-console/deployment-before-restart.json';
if (process.argv.includes('--after-restart')) {
  const previous = JSON.parse(fs.readFileSync(previousPath, 'utf8'));
  assert.equal(container.Id, previous.containerId);
  assert.notEqual(container.State.StartedAt, previous.startedAt);
  restartVerified = true;
}
const report = { at: new Date().toISOString(), ok: true, containerId: container.Id, image: container.Image, releaseTag: release.releaseTag, rollback: release.rollback, startedAt: container.State.StartedAt, health: container.State.Health.Status, automaticRestarts: container.RestartCount, publishedPort: '127.0.0.1:59009:59009', configurationMatched: true, artifactHashesMatched: hashes.length, htmlStatus: page.status, staticAssets: assets.length, authenticatedRead: true, denied, heartbeatAgeMs, workerAgeMs, workerCapability: worker.workflows.capability, modelAdapterReady: worker.workflows.model, mtprotoConnected: heartbeat.mtprotoOk, startupFailureCodes: failures, restartVerified, actualWindowsRebootTest: false, productionWorkflowTriggered: false, realModelOrTelegramProbe: false };
fs.writeFileSync(restartVerified ? 'specs/028-docker-admin-console/deployment-check.json' : previousPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
