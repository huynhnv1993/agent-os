// Loaded by verify-candidate.mjs after the member-photo fixture setup.
const consoleData = new ConsoleData(sandbox, {});
const directory = await consoleData.groupDirectory();
assert.deepEqual(directory.groups.map(g => g.key).sort(), ['91:-1001', '91:-1002']);
assert.equal(directory.issues.length, 0);
assert.ok(directory.groups.every(g => !('messages' in g) && !('media' in g)));
const totals = await consoleData.overview();
assert.equal(totals.issues.length, 0);
assert.deepEqual(totals.groups.map(g => g.messages), [1, 1]);
assert.deepEqual((await consoleData.bulkStatus()).groups.map(g => g.jobs), [[], []]);
await assert.rejects(consoleData.triggerBulk('index_rag', [scope]), { status: 409 });
assert.equal(await sandbox.exists('.bot/maintenance/action-requests.jsonl'), false);
