import fs from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import { ConsoleData } from '../../dist/admin/console-data.js';
import { SandboxFs } from '../../dist/security/sandbox-fs.js';

const sandbox = new SandboxFs(path.resolve('workspace'));
const config = dotenv.parse(await fs.readFile('.env.docker', 'utf8'));
const data = new ConsoleData(sandbox, config);
const snapshot = await data.overview();
const report = { at: new Date().toISOString(), groups: snapshot.groups.length,
  indexedGroups: snapshot.groups.filter(g => g.archiveRag?.sources > 0).length,
  sources: snapshot.groups.reduce((n, g) => n + (g.archiveRag?.sources ?? 0), 0),
  messages: snapshot.groups.reduce((n, g) => n + g.messages, 0),
  media: snapshot.groups.reduce((n, g) => n + (g.media.saved ?? 0), 0),
  mtprotoOk: snapshot.runtime?.mtprotoOk, scheduling: snapshot.worker?.scheduling,
  queued: [], retrieval: [] };
if (process.argv.includes('--queue')) {
  for (const group of snapshot.groups.filter(g => g.archived && !g.archiveRag?.blocked)) {
    const job = await data.triggerAction(group.key, 'index_rag');
    report.queued.push({ group: group.key, id: job.id, status: job.status });
  }
}
if (process.argv.includes('--retrieve')) {
  for (const group of snapshot.groups.filter(g => g.archiveRag?.sources > 0).slice(0, 4)) {
    const base = `.bot/maintenance/archive-rag/${group.account}/m${-group.chatId}`;
    const summary = JSON.parse(await fs.readFile(await sandbox.resolveSafePath(`${base}/summary.json`), 'utf8'));
    const part = summary.counts.findIndex(n => n > 0);
    const shard = JSON.parse(await fs.readFile(await sandbox.resolveSafePath(`${base}/parts/${part}.json`), 'utf8'));
    const doc = Object.values(shard.documents)[0];
    const query = doc.text.match(/[\p{L}]{4,}/u)?.[0] ?? doc.text.slice(0, 24);
    const result = await data.retrieval(group.key, query);
    report.retrieval.push({ group: group.key, query, hits: result.hits.length,
      archiveHits: result.hits.filter(h => h.type === 'archive_message').length,
      cited: result.hits.filter(h => h.sourceRef).length, contextLength: result.contextPreview?.length ?? 0,
      stages: result.trace.map(s => ({ id: s.id, status: s.status, count: s.count })) });
  }
}
const monitor = await data.taskMonitor({ action: 'index_rag' });
report.tasks = monitor;
const suffix = process.argv.includes('--queue') ? 'queue' : 'check';
await fs.writeFile(await sandbox.resolveSafePath(`.bot/maintenance/archive-rag-live-${suffix}-20261215.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, tasks: undefined, queued: report.queued.length,
  retrieval: report.retrieval.map(({ query, group, ...rest }) => rest) }));
