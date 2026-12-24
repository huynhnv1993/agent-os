import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const { directory } = JSON.parse(fs.readFileSync('specs/031-account-member-names/deployment-current.json', 'utf8'));
const release = JSON.parse(fs.readFileSync(path.join(directory, 'release.json'), 'utf8'));
const probe = `import assert from 'node:assert/strict';
import {MemberIdentityReader} from './dist/admin/member-identity.js';
import {readTelegramMemberIdentity} from './dist/telegram/member-identity.js';
import {memberAvatarInitials} from './src/admin/web/inspectors.js';
assert.equal(typeof readTelegramMemberIdentity,'function');
assert.equal(memberAvatarInitials('Tài khoản đã xóa',1299),'99');
let active=0,peak=0;
const source=async userId=>{active++;peak=Math.max(peak,active);await Promise.resolve();active--;return {userId,displayName:'Fixture Member',username:null};};
const reader=new MemberIdentityReader('',undefined,source);
const rows=await Promise.all(Array.from({length:12},(_,i)=>reader.read(i+1,{account:'91',chatId:-1001,messageId:10})));
assert.equal(rows.filter(r=>r?.displayName==='Fixture Member').length,12);assert.equal(peak,4);
console.log(JSON.stringify({ok:true,accountOnlyNames:12,peak,network:'none'}));`;
for (const args of [['--check', '/app/dist/index.js'], ['--input-type=module', '-e', probe]]) {
  const result = spawnSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '--entrypoint', 'node', release.candidateImage, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  if (result.stdout) console.log(result.stdout.trim());
}
