import http from 'node:http';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const origin='http://127.0.0.1:59009';
let cookie='';
const call=(route,body,login=false)=>new Promise((resolve,reject)=>{
 const request=http.request(origin+route,{method:body?'POST':'GET',headers:{...(cookie?{cookie}:{}),...(body?{origin,'content-type':'application/json'}:{}),...(login?{'sec-fetch-mode':'navigate','sec-fetch-dest':'document','sec-fetch-site':'none'}:{})}},response=>{
  let text='';response.on('data',chunk=>{text+=chunk;});response.on('end',()=>{
   if(login){cookie=response.headers['set-cookie']?.[0]?.split(';')[0]??'';resolve({status:response.statusCode});return;}
   try{resolve({status:response.statusCode,body:JSON.parse(text)});}catch{reject(Error('Non-JSON response'));}
  });
 });request.setTimeout(90000,()=>request.destroy(Error('Request timeout')));request.on('error',reject);request.end(body?JSON.stringify(body):undefined);
});
assert.equal((await call('/api/chat/groups')).status,401);
await call('/',undefined,true);assert.ok(cookie);
const listing=await call('/api/chat/groups');assert.equal(listing.status,200);assert.equal(listing.body.modelReady,true);
const group=process.argv[2] ? listing.body.groups.find(g=>g.title===process.argv[2]) : listing.body.groups[0];assert.ok(group);
const conversation=randomUUID();
async function turn(scope,question,session){
 const request={scope,question,conversation:session,requestId:randomUUID()};
 const started=await call('/api/chat',request);assert.equal(started.status,202,JSON.stringify(started.body));
 const replay=await call('/api/chat',request);assert.deepEqual(replay.body,started.body);
 let result,last='',at=Date.now();
 while(Date.now()-at<210000){
  const read=await call('/api/chat?id='+started.body.id);assert.equal(read.status,200);
  result=read.body;
  if(result.detail!==last){last=result.detail;console.log(JSON.stringify({scope:scope==='all'?'all':'single',status:result.status,detail:result.detail}));}
  if(['completed','failed','cancelled'].includes(result.status))break;
  await new Promise(resolve=>setTimeout(resolve,1500));
 }
 assert.equal(result.scope,scope);assert.deepEqual(result.coverage.map(c=>c.group),[scope]);assert.equal(result?.status,'completed');assert.ok(result.answer.length>0);assert.ok(result.citations.length>0);assert.match(result.answer,/\[S\d+\]/);assert.ok(result.citations.every(c=>scope==="all"||c.group===scope));
 return {scope:scope==='all'?'all':'single',status:result.status,answerCharacters:result.answer.length,citations:result.citations.length,groupsRepresented:new Set(result.citations.map(c=>c.group)).size,groupsSearched:result.coverage.length,omittedGroups:result.omittedGroups,durationMs:Date.now()-at};
}

const results=[];
for (const title of ['AI khắp mọi nơi','Ae cây khế']){
  const entry=listing.body.groups.find(g=>g.title===title);assert.ok(entry);
  results.push(await turn(entry.key,'Tóm tắt nội dung gần đây',randomUUID()));
}
const report={at:new Date().toISOString(),ok:true,modelReady:true,results};
fs.writeFileSync('specs/034-admin-chat-scope/live-check.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
