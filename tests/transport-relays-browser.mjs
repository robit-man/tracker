import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {randomBytes, createHash} from 'node:crypto';
import {createServer as tlsServer} from 'node:tls';
import {connect as tcpConnect} from 'node:net';
import {trackerRelayServer} from '../scripts/tracker-relay.mjs';

const require=createRequire(join(process.env.TRACKER_TEST_DEPS||join(process.cwd(),'agent/mcp'),'package.json'));
const {chromium}=require('playwright');
const dir=await mkdtemp(join(tmpdir(),'tracker-relay-test-'));
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=127.0.0.1','-days','1','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore'});
const tls={key:await readFile(join(dir,'key.pem')),cert:await readFile(join(dir,'cert.pem'))};
const relay=trackerRelayServer({tls});await new Promise(resolve=>relay.server.listen(0,'127.0.0.1',resolve));
const http='https://127.0.0.1:'+relay.server.address().port;
const routes=[{type:'https',url:http},{type:'sse',url:http},{type:'websocket',url:http.replace('https:','wss:')}];
const proxies=[];
async function proxy(port){const server=tlsServer(tls,socket=>{const upstream=tcpConnect(Number(port),'127.0.0.1');socket.on('error',()=>upstream.destroy());upstream.on('error',()=>socket.destroy());socket.pipe(upstream).pipe(socket);socket.on('close',()=>upstream.destroy());upstream.on('close',()=>socket.destroy())});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));proxies.push(server);return 'wss://127.0.0.1:'+server.address().port;}
if(process.env.TRACKER_STOMP_PORT)routes.push({type:'stomp',url:await proxy(process.env.TRACKER_STOMP_PORT)});
if(process.env.TRACKER_CENTRIFUGO_PORT)routes.push({type:'centrifugo',url:await proxy(process.env.TRACKER_CENTRIFUGO_PORT)+'/connection/websocket'});
const site=process.env.TRACKER_SITE||http+'/tracker/';
const html=process.env.TRACKER_HTML?await readFile(process.env.TRACKER_HTML,'utf8'):await (await fetch(site)).text();
const marker='(async()=>{try{if(!crypto?.subtle||!indexedDB)';assert(html.includes(marker));
const instrumented=html.replace(marker,`
startGlobalNats=startGlobalMqtt=startGlobalNostr=async()=>false;startNats=startMqttRelay=startNostrRelay=startNkn=async()=>false;
startMesh=async()=>{meshStopped=false;meshRoomName='private-tracker-v3:'+roomHash.slice(0,40);wakeOptionalRelays();return true};
wakeTransferTransports=wakeSeederRecoveryTransports=()=>wakeOptionalRelays();promoteRelayActor=async()=>false;
window.__relayTest={get ready(){return !!nodeIdentity},get planes(){return localRelayPlanes()},get actor(){return actor},
  download(cid){const c=contents.get(cid),entry=[...catalog.values()].find(e=>e.contentId===cid);return makeDownloadSession(entry,c,{kind:'idb'})},
  status(cid){const s=sessions.get(cid);return s&&{state:s.state,bytes:s.bytesReceived,error:s.error,paths:[...s.pathStats.keys()]}},
  async hash(cid){const c=contents.get(cid),data=await commandCacheRead(cid,c,0,c.size);return sha256Hex(data)}
};
`+marker);
const browser=await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE,args:['--no-sandbox','--disable-features=LocalNetworkAccessChecks']});
const size=1024*1024,fixture=Buffer.from(Uint8Array.from({length:size},(_,i)=>(i*31+7)%251)),digest=createHash('sha256').update(fixture).digest('hex');
let rateLimits=0;
try{
  for(const route of routes.filter(r=>!process.env.TRACKER_CASE||process.env.TRACKER_CASE.split(',').includes(r.type))){
    const secret=randomBytes(24).toString('hex'),contexts=[];
    try{
      const pages=[];for(let i=0;i<2;i++){const context=await browser.newContext({ignoreHTTPSErrors:true});contexts.push(context);await context.route(site,r=>r.fulfill({contentType:'text/html',body:instrumented}));await context.addInitScript(route=>{window.PRIVATE_TRACKER_TRANSPORTS={routes:[route]}},route);const page=await context.newPage();page.on('response',r=>{if(r.status()===429)rateLimits++});pages.push(page);if(process.env.TRACKER_DEBUG){page.on('pageerror',e=>console.log('page error',e.message));page.on('console',m=>{if(m.type()==='error')console.log('console',m.text().slice(0,300))});page.on('websocket',ws=>{console.log('socket',new URL(ws.url()).origin);ws.on('socketerror',e=>console.log('socket error',e));ws.on('close',()=>console.log('socket closed'))})}await page.goto(site+'#'+secret);await page.waitForFunction(type=>window.__relayTest?.ready&&__relayTest.planes.includes(type),route.type,{timeout:30000})}
      const [source,dest]=pages;await source.locator('#fileInput').setInputFiles({name:'fixture.bin',mimeType:'application/octet-stream',buffer:fixture});const row=source.locator('.row[data-cid]').first();await row.waitFor();const cid=await row.getAttribute('data-cid');await dest.locator('.row[data-cid="'+cid+'"]').waitFor({timeout:30000});
      const started=performance.now();await dest.evaluate(cid=>{void __relayTest.download(cid)},cid);await dest.waitForFunction(cid=>['complete','error'].includes(__relayTest.status(cid)?.state),cid,{timeout:60000});const status=await dest.evaluate(cid=>__relayTest.status(cid),cid);assert.equal(status.state,'complete',JSON.stringify(status));assert.equal(status.bytes,size);assert.equal(await dest.evaluate(cid=>__relayTest.hash(cid),cid),digest);console.log('PASS',route.type,size,'verified bytes in',Math.round(performance.now()-started)+'ms');
    }finally{await Promise.all(contexts.map(c=>c.close()))}
  }
  if(!process.env.TRACKER_CASE||process.env.TRACKER_CASE.split(',').includes('hybrid')){
    const second=trackerRelayServer({tls});await new Promise(resolve=>second.server.listen(0,'127.0.0.1',resolve));
    const alternate={type:'websocket',url:'wss://127.0.0.1:'+second.server.address().port},configured=[routes[0],alternate],secret=randomBytes(24).toString('hex'),contexts=[];
    try{
      const pages=[];for(let i=0;i<2;i++){const context=await browser.newContext({ignoreHTTPSErrors:true});contexts.push(context);await context.route(site,r=>r.fulfill({contentType:'text/html',body:instrumented}));await context.addInitScript(routes=>{window.PRIVATE_TRACKER_TRANSPORTS={routes}},configured);const page=await context.newPage();pages.push(page);await page.goto(site+'#'+secret);await page.waitForFunction(()=>window.__relayTest?.ready&&__relayTest.planes.length===2,{},{timeout:30000})}
      const [source,dest]=pages,bulk=Buffer.from(Uint8Array.from({length:Number(process.env.TRACKER_BULK_CHUNKS||16)*524288},(_,i)=>(i*31+7)%251)),expected=createHash('sha256').update(bulk).digest('hex');
      const bulkPath=join(dir,'hybrid.bin');await writeFile(bulkPath,bulk);await source.locator('#fileInput').setInputFiles(bulkPath);const row=source.locator('.row[data-cid]').first();await row.waitFor();const cid=await row.getAttribute('data-cid');await dest.locator('.row[data-cid="'+cid+'"]').waitFor({timeout:30000});
      await dest.evaluate(cid=>{void __relayTest.download(cid)},cid);await dest.waitForFunction(cid=>{const s=__relayTest.status(cid);return s?.bytes>=524288&&s.paths.some(path=>path.endsWith('relay:https'))&&s.paths.some(path=>path.endsWith('relay:websocket'))},cid,{timeout:30000});const before=await dest.evaluate(cid=>__relayTest.status(cid),cid);assert(before.bytes<bulk.length,'transfer must be active at cut');const cut=performance.now();await relay.close();
      await dest.waitForFunction(([cid,bytes])=>__relayTest.status(cid)?.bytes>bytes,[cid,before.bytes],{timeout:30000});const recovery=Math.round(performance.now()-cut);
      await dest.waitForFunction(cid=>['complete','error'].includes(__relayTest.status(cid)?.state),cid,{timeout:60000});const status=await dest.evaluate(cid=>__relayTest.status(cid),cid);assert.equal(status.state,'complete',JSON.stringify(status));assert.equal(await dest.evaluate(cid=>__relayTest.hash(cid),cid),expected);console.log('PASS hybrid HTTPS/WebSocket, both paths verified before cut; first additional verified bytes',recovery+'ms after HTTPS server cut,',bulk.length,'byte-identical bytes');
    }finally{await Promise.all(contexts.map(c=>c.close()));await second.close()}
  }
  assert.equal(rateLimits,0);console.log('PASS no HTTP 429 responses');
}finally{await browser.close();for(const p of proxies)p.close();await relay.close();await rm(dir,{recursive:true,force:true})}
