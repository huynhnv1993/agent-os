import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const docker = args => execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
const candidate = docker(['image', 'inspect', '--format', '{{.Id}}', 'cuc-suc-agent-os:spec024']).trim();
const manifest = JSON.parse(fs.readFileSync('specs/024-archive-rag/runtime-manifest.json', 'utf8'));
const script = `import fs from 'node:fs';import{createHash}from'node:crypto';
const expected=${JSON.stringify(manifest.files)};
for(const[file,hash]of Object.entries(expected)) {
  if(createHash('sha256').update(fs.readFileSync('/app/'+file)).digest('hex')!==hash) throw new Error('File mismatch');
}
for(const name of ['archive-rag','archive-extraction','action-executor','console-data']) await import('/app/dist/admin/'+name+'.js');
console.log(JSON.stringify({matchedFiles:Object.keys(expected).length,imports:4}));`;
const result = JSON.parse(docker(['run', '--rm', '--network', 'none', '--read-only', '--entrypoint', 'node', candidate, '--input-type=module', '-e', script]));
fs.writeFileSync('specs/024-archive-rag/runtime-verification.json', JSON.stringify({ candidate, at: new Date().toISOString(), ...result }, null, 2));
console.log(JSON.stringify({ candidate, ...result }));
