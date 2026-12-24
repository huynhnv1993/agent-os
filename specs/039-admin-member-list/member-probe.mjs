// Runs after the photo and directory checks with synthetic accounts and no external network.
const initialPage=await consoleData.members(scope);
assert.deepEqual(await consoleData.members(scope,0,{preview:true}),initialPage);
for(let id=34;id<=99;id++) {
  await archive.saveMessage({chatId,messageId:id,senderId:id===34?'8':'7',text:'Test',
    outgoing:false,date:'2026-12-16T01:00:00Z',raw:{}});
}
const partialPage=await consoleData.members(scope,0,{preview:true});
assert.equal(partialPage.preview,true);
assert.equal(partialPage.scanned,64);
assert.equal(partialPage.next,null);
assert.deepEqual(partialPage.items.map(item=>[item.userId,item.archive.count]),[[7,64]]);
const finalPage=await consoleData.members(scope);
assert.equal('preview' in finalPage,false);
assert.equal(finalPage.scanned,67);
assert.equal(finalPage.unreadable,0);
assert.deepEqual(finalPage.items.map(item=>[item.userId,item.archive?.count]),[[7,66],[8,1],[91,undefined]]);
assert.deepEqual((await consoleData.members(scope,7)).items.map(item=>item.userId),[8,91]);
assert.deepEqual((await consoleData.members('91:-1002')).items.map(item=>item.userId),[8,91]);
await assert.rejects(consoleData.members(scope,0,{signal:AbortSignal.abort()}), {name:'AbortError'});
await assert.rejects(consoleData.memberTree(scope,7,AbortSignal.abort()), {name:'AbortError'});
assert.equal(await sandbox.exists('.bot/maintenance/action-requests.jsonl'),false);
