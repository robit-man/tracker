const test=require('node:test'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');

test('long poll wakes on delivery and negotiated bulk publication waits for receiver capacity',async()=>{
 const {trackerRelayServer}=await import('../scripts/tracker-relay.mjs');
 const relay=trackerRelayServer();await new Promise(resolve=>relay.server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+relay.server.address().port+'/v1/tracker/',topic='a'.repeat(36),a=base+topic+'/'+ '1'.repeat(32),b=base+topic+'/'+ '2'.repeat(32);
 const send=frames=>fetch(a,{method:'POST',headers:{Prefer:'wait=2'},body:frames.join('\n')}),receive=()=>fetch(b,{headers:{Prefer:'wait=2',Accept:'application/x-ndjson'}});
 try{
  await Promise.all([a,b].map(url=>fetch(url,{method:'PUT'})));
  const waiting=receive();await delay(20);assert.equal((await send(['first'])).status,200);assert.equal(await (await waiting).text(),'first');
  const queued=Array.from({length:7},(_,i)=>String(i).repeat(60000)),next=['8'.repeat(60000),'9'.repeat(60000)];
  assert.equal((await send(queued)).status,200);let settled=false;const pending=send(next).then(res=>{settled=true;return res});await delay(75);assert.equal(settled,false,'full receiver queue should defer publication');
  assert.deepEqual((await (await receive()).text()).split('\n'),queued);assert.equal((await pending).status,200);assert.deepEqual((await (await receive()).text()).split('\n'),next);
 }finally{await relay.close()}
});
