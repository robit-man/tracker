import assert from 'node:assert/strict';
import {readFile,mkdtemp,open,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {Transform} from 'node:stream';
import {createServer as tlsServer} from 'node:tls';
import {createServer as httpsServer} from 'node:https';

const require=createRequire(join(process.env.TRACKER_TEST_DEPS||join(process.cwd(),'agent/mcp'),'package.json'));
const {chromium}=require('playwright');
const sdkDir=resolve(process.env.TRACKER_SDK_DEPS||'../tty');
const sdkRequire=createRequire(join(sdkDir,'package.json'));
const {build}=sdkRequire('esbuild');
const {connect:tcpConnect}=await import('node:net');
const natsPort=Number(process.env.TRACKER_NATS_PORT),mqttPort=Number(process.env.TRACKER_MQTT_PORT);
assert(natsPort&&mqttPort,'Provide local WebSocket listeners for NATS and MQTT.');
const privacyShards=process.env.TRACKER_PRIVACY_SHARDS==='1';
const swarmBenchmark=Boolean(process.env.TRACKER_SWARM_SEEDERS),seedCount=Number(process.env.TRACKER_SWARM_SEEDERS)||(privacyShards?2:1);
const uploadRate=Number(process.env.TRACKER_SWARM_RATE)||0;
assert(Number.isInteger(seedCount)&&seedCount>=1&&seedCount<=16);
const size=Number(process.env.TRACKER_BULK_BYTES)||64*1024*1024,chunkSize=512*1024,total=Math.ceil(size/chunkSize);
const dir=await mkdtemp(join(tmpdir(),'tracker-native-bulk-'));
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=127.0.0.1','-days','1','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore'});
const tls={key:await readFile(join(dir,'key.pem')),cert:await readFile(join(dir,'cert.pem'))};
const servers=[];
async function proxy(port){
  const sockets=new Set(),server=tlsServer(tls,down=>{
    const up=tcpConnect(port,'127.0.0.1');sockets.add(down);sockets.add(up);
    down.on('error',()=>up.destroy());up.on('error',()=>down.destroy());
    down.on('close',()=>{sockets.delete(down);up.destroy()});up.on('close',()=>{sockets.delete(up);down.destroy()});
    // Every client has its own upload ceiling on each broker. The download
    // direction is unrestricted so distinct seeders can genuinely add bandwidth.
    if(uploadRate){const throttle=new Transform({transform(chunk,_encoding,done){setTimeout(()=>done(null,chunk),Math.ceil(chunk.length*1000/uploadRate))}});down.pipe(throttle).pipe(up)}else down.pipe(up);
    up.pipe(down)
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const close=()=>{for(const socket of sockets)socket.destroy();server.close()};
  servers.push(close);
  return {url:'wss://127.0.0.1:'+server.address().port,stall:()=>{server.close();for(const socket of sockets)socket.pause()},close}
}
const [nats,mqtt]=await Promise.all([proxy(natsPort),proxy(mqttPort)]);
async function sdk(source){
  return (await build({stdin:{contents:source,resolveDir:sdkDir},bundle:true,platform:'browser',format:'esm',write:false,logLevel:'silent'})).outputFiles[0].text
}
const [natsSdk,mqttSdk]=await Promise.all([sdk("export * from '@nats-io/nats-core'"),sdk("export {connect} from 'mqtt'")]);
const siteServer=httpsServer(tls,(_req,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('ready'));
await new Promise(resolve=>siteServer.listen(0,'127.0.0.1',resolve));servers.push(()=>siteServer.close());
const site='https://127.0.0.1:'+siteServer.address().port+'/tracker/';
const html=await readFile(process.env.TRACKER_HTML||'index.html','utf8'),marker='(async()=>{try{if(!crypto?.subtle||!indexedDB)';
assert(html.includes(marker));
const hook=`
startGlobalNats=startGlobalMqtt=startGlobalNostr=startNostrRelay=startNkn=joinStrategy=async()=>false;
startDecentralized=startWaku=async()=>false;wakeOptionalPeerProviders=wakeOptionalRelays=()=>{};
configuredNatsServers=()=>[${JSON.stringify(nats.url)}];
const oldPick=pickCandidates;pickCandidates=(kind,...args)=>kind==='mqtt'?[${JSON.stringify(mqtt.url+'/mqtt')}]:oldPick(kind,...args);
importNats=()=>import(${JSON.stringify(site+'nats.js')});importMqttRelay=()=>import(${JSON.stringify(site+'mqtt.js')});
startMesh=async()=>{meshStopped=false;meshRoomName='private-tracker-v3:'+roomHash.slice(0,40);await Promise.allSettled([startNats(),startMqttRelay()]);return true};
promoteRelayActor=async()=>false;
const published=Object.create(null),originalPublish=publishRelayBinaryFrames;
publishRelayBinaryFrames=async(plane,frames,...args)=>{const x=published[plane]||(published[plane]={bytes:0,compact:0,total:0});for(const raw of frames){x.bytes+=typeof raw==='string'?raw.length:raw.byteLength;x.total++;if(typeof raw!=='string')x.compact++}return originalPublish(plane,frames,...args)};
window.__bulk={get ready(){return !!nodeIdentity},get planes(){return localRelayPlanes()},
  download(cid){const c=contents.get(cid),entry=[...catalog.values()].find(e=>e.contentId===cid);return makeDownloadSession(entry,c,{kind:'idb'})},
  seeders(cid){return advertisedRemoteSeeders(cid)},
  status(cid){const s=sessions.get(cid);return s&&{state:s.state,bytes:s.bytesReceived,chunks:s.receivedCount,error:s.error,paths:[...s.pathStats].map(([key,value])=>({peer:key.split('|')[0],path:key.split('|').at(-1),bytes:value.bytes})),inflight:s.inflight.size}},
  source(){return {published,queues:[...serveQueues.values()].filter(q=>q.download).map(q=>({active:q.active.size,pending:q.pending.size,sent:q.sent.size,acked:q.acked.size}))}},
  async root(cid){const c=contents.get(cid);return verifyCachedDownloadRoot({cid,total:contentTotal(c),chunkSize:contentChunkSize(c)})}
};
`;
const instrumented=html.replace(marker,hook+marker);
const file=join(dir,'fixture.bin'),fd=await open(file,'w'),block=randomBytes(chunkSize);
let expected=createHash('sha256').update(`robit-swarm-v2\0${size}\0${chunkSize}\0${total}`).digest();
try{for(let i=0;i<total;i++){block.writeUInt32BE(i,0);const bytes=block.subarray(0,Math.min(chunkSize,size-i*chunkSize));await fd.write(bytes);expected=createHash('sha256').update(expected).update(createHash('sha256').update(bytes).digest()).digest()}}finally{await fd.close()}
const browser=await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE,args:['--no-sandbox','--disable-features=LocalNetworkAccessChecks']});
let rateLimits=0,timer,cid;const pages=[];
try{
  const room=randomBytes(24).toString('hex');
  for(let i=0;i<seedCount+1;i++){
    const context=await browser.newContext({ignoreHTTPSErrors:true});
    if(privacyShards)await context.addInitScript(()=>{localStorage.setItem('private-tracker-deep-privacy-v1','1');window.privacyRtcCount=0;const Native=window.RTCPeerConnection;window.RTCPeerConnection=new Proxy(Native,{construct(target,args){window.privacyRtcCount++;return Reflect.construct(target,args)}})});
    await context.route(site,r=>r.fulfill({contentType:'text/html',body:instrumented}));
    await context.route(site+'nats.js',r=>r.fulfill({contentType:'text/javascript',body:natsSdk}));
    await context.route(site+'mqtt.js',r=>r.fulfill({contentType:'text/javascript',body:mqttSdk}));
    const page=await context.newPage();pages.push(page);page.on('response',r=>{if(r.status()===429)rateLimits++});
    page.on('pageerror',e=>console.error('Browser error',e.message.slice(0,200)));
    await page.goto(site+'#'+room);await page.waitForFunction(()=>__bulk.ready&&__bulk.planes.includes('mqtt')&&__bulk.planes.includes('nats'),{},{timeout:30000})
  }
  const [source,dest,...others]=pages;
  if(privacyShards){for(const page of pages){assert.equal(await page.locator('#privacyBtn').getAttribute('aria-pressed'),'true');assert.equal(await page.evaluate(()=>{try{new RTCPeerConnection({iceServers:[{urls:'turn:unreachable.example'}]});return false}catch(e){return e.name==='NotAllowedError'}}),true);assert.equal(await page.evaluate(()=>window.privacyRtcCount),0)}console.log('PASS all pages refuse even TURN peer connections in privacy mode')}
  await source.locator('#fileInput').setInputFiles(file);
  const row=source.locator('.row[data-cid]').first();await row.waitFor({timeout:60000});cid=await row.getAttribute('data-cid');
  const destRow=dest.locator('.row[data-cid="'+cid+'"]');await destRow.waitFor({timeout:30000});
  await Promise.all(others.map(async peer=>{await peer.locator('#fileInput').setInputFiles(file);await peer.locator('.row[data-cid="'+cid+'"] [data-seed][aria-pressed="true"]').first().waitFor({timeout:60000})}));
  await dest.waitForFunction(([cid,count])=>__bulk.seeders(cid).length>=count,[cid,seedCount],{timeout:30000});
  if(privacyShards){await destRow.first().click();await dest.locator('#tabShards').click()}
  if(process.env.TRACKER_DEBUG)timer=setInterval(async()=>{try{console.log('Progress',JSON.stringify({source:await source.evaluate(()=>__bulk.source()),dest:await dest.evaluate(cid=>__bulk.status(cid),cid),peers:await dest.evaluate(()=>Object.values(PrivateTrackerMesh.relayActors()).map(x=>({planes:Object.keys(x.planes)})))}))}catch(_){}},3000);
  const start=performance.now();await dest.evaluate(cid=>{void __bulk.download(cid)},cid);
  await dest.waitForFunction(cid=>{const s=__bulk.status(cid);return s?.paths.some(p=>p.path==='relay:nats'&&p.bytes>0)&&s.paths.some(p=>p.path==='relay:mqtt'&&p.bytes>0)&&s.bytes>=4*1024*1024},cid,{timeout:60000});
  if(privacyShards){await dest.waitForFunction(()=>/\b(?:B|KB|MB|GB)\/s/.test(document.querySelector('#resourceTransferRate')?.textContent));assert.match(await dest.locator('#resourceTransferRate').textContent(),/\b(?:B|KB|MB|GB)\/s/);assert.ok(await dest.locator('#resourceTransferEta').textContent())}
  const cutPlane=swarmBenchmark?null:process.env.TRACKER_STALL_PLANE||'mqtt';let recovery=null;
  if(cutPlane){
    const before=await dest.evaluate(cid=>__bulk.status(cid),cid),survivor=cutPlane==='nats'?'mqtt':'nats',prior=before.paths.filter(p=>p.path==='relay:'+survivor).reduce((n,p)=>n+p.bytes,0);
    assert(before.bytes<size,'Both routes must be active before fault injection.');
    const cut=performance.now();(cutPlane==='nats'?nats:mqtt).stall();
    await dest.waitForFunction(([cid,prior,survivor])=>__bulk.status(cid)?.paths.filter(p=>p.path==='relay:'+survivor).reduce((n,p)=>n+p.bytes,0)>prior,[cid,prior,survivor],{timeout:30000});
    recovery=Math.round(performance.now()-cut);
  }
  await dest.waitForFunction(cid=>['complete','error'].includes(__bulk.status(cid)?.state),cid,{timeout:180000});
  const status=await dest.evaluate(cid=>__bulk.status(cid),cid);assert.equal(status.state,'complete',JSON.stringify(status));assert.equal(status.bytes,size);
  assert.equal(await dest.evaluate(cid=>__bulk.root(cid),cid),expected.toString('hex'));
  if(privacyShards){const tiles=await dest.locator('#resourceShards .chunk-grid span').evaluateAll(nodes=>nodes.map(n=>n.title));assert(tiles.length>0&&tiles.every(t=>/received/.test(t)));const contributors=new Set(tiles.flatMap(title=>[...title.matchAll(/\(([a-f0-9]{8})\) · \d+ shard/g)].map(m=>m[1])));assert.equal(contributors.size,seedCount,'Every contributing peer must appear in shard tooltips: '+[...contributors]);assert.equal(await dest.locator('#resourceTransferEta').textContent(),'0s');await dest.locator('#tabActivity').click();assert.equal(await dest.locator('#resourceTransferEta').isVisible(),true);for(const page of pages)assert.equal(await page.evaluate(()=>window.privacyRtcCount),0);console.log('PASS verified shard tooltips identify all seeders and Shards/Activity show rate and ETA')}
  const measured=await source.evaluate(()=>__bulk.source()),elapsed=Math.round(performance.now()-start);
  const contributors=new Map();for(const p of status.paths){if(!contributors.has(p.peer))contributors.set(p.peer,{});const paths=contributors.get(p.peer);paths[p.path]=(paths[p.path]||0)+p.bytes}
  assert.equal(contributors.size,seedCount,'Every available seeder must deliver unique shards');
  if(swarmBenchmark){for(const paths of contributors.values()){assert(paths['relay:nats']>0&&paths['relay:mqtt']>0,'Each seeder used both independent carriers')}console.log('PASS every seeder delivered unique shards across NATS and MQTT')}
  if(!privacyShards){assert(measured.published.mqtt?.compact>0,'MQTT transmitted compact binary records');assert(measured.published.nats?.compact>0,'NATS transmitted compact binary records')}assert.equal(rateLimits,0);
  console.log(JSON.stringify({bytes:size,chunks:total,seedCount,uploadRate,elapsedMs:elapsed,cutPlane,recoveryMs:recovery,contributors:[...contributors.values()],paths:status.paths,published:measured.published,rateLimits},null,2));
}catch(e){console.error('Transfer state',JSON.stringify(await Promise.all(pages.map(page=>page.evaluate(cid=>({status:__bulk.status(cid),source:__bulk.source(),planes:__bulk.planes,peers:Object.values(PrivateTrackerMesh.relayActors()).map(x=>Object.keys(x.planes))}),cid).catch(()=>null)))));throw e}finally{clearInterval(timer);await browser.close();for(const close of servers)close();await rm(dir,{recursive:true,force:true})}
