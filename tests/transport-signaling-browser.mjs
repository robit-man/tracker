import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createServer as httpsServer} from 'node:https';
import {createServer as tlsServer} from 'node:tls';
import {connect as tcpConnect} from 'node:net';
import {randomBytes,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const require=createRequire(join(process.env.TRACKER_TEST_DEPS||join(process.cwd(),'agent/mcp'),'package.json')),{chromium}=require('playwright');
const deps=process.env.TRACKER_PROVIDER_DEPS;assert(deps,'Tracker provider dependency directory required');
const {createWsRelayServer}=await import(pathToFileURL(join(deps,'node_modules/@trystero-p2p/ws-relay/dist/server.mjs')).href);
const bundle=await readFile(join(deps,'provider.mjs'));
const dir=await mkdtemp(join(tmpdir(),'tracker-signal-test-'));
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=127.0.0.1','-days','1','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore'});
const tls={key:await readFile(join(dir,'key.pem')),cert:await readFile(join(dir,'cert.pem'))};
const server=httpsServer(tls,(req,res)=>{if(req.url==='/provider.mjs')res.writeHead(200,{'Content-Type':'text/javascript'}).end(bundle);else res.writeHead(404).end()});
const signaling=createWsRelayServer({server,path:'/signal'});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='https://127.0.0.1:'+server.address().port,site=origin+'/tracker/';
const providers=[{type:'websocket',urls:[origin.replace('https:','wss:')+'/signal']}],proxies=[];
for(const [type,env] of [['waku','TRACKER_WAKU_PORT'],['zenoh','TRACKER_ZENOH_PORT'],['matrix','TRACKER_MATRIX_PORT'],['libp2p','TRACKER_LIBP2P_PORT']]){if(!process.env[env]){providers.push({type,urls:[origin.replace('https:','wss:')+'/signal']});continue}
 const proxy=tlsServer(tls,socket=>{const upstream=tcpConnect(Number(process.env[env]),'127.0.0.1');socket.on('error',()=>upstream.destroy());upstream.on('error',()=>socket.destroy());socket.pipe(upstream).pipe(socket);socket.on('close',()=>upstream.destroy());upstream.on('close',()=>socket.destroy())});await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));proxies.push(proxy);providers.push({type,urls:['wss://127.0.0.1:'+proxy.address().port+'/v1/'+type]});
}
const html=await readFile(process.env.TRACKER_HTML||'index.html','utf8'),marker='(async()=>{try{if(!crypto?.subtle||!indexedDB)';assert(html.includes(marker));
const instrumented=html.replace("}catch(_){meshStatus.set(key,'err');updateMeshState();return false}","}catch(error){console.error('strategy setup failure',error);meshStatus.set(key,'err');updateMeshState();return false}").replace(marker,`
startGlobalNats=startGlobalMqtt=startGlobalNostr=startNats=startMqttRelay=startNostrRelay=startNkn=async()=>false;
startMesh=async()=>{meshStopped=false;meshRoomName='private-tracker-v3:'+roomHash.slice(0,40);wakeOptionalPeerProviders();return true};
importStrategy=async()=>import('/provider.mjs');wakeTransferTransports=wakeSeederRecoveryTransports=()=>wakeOptionalPeerProviders();promoteRelayActor=async()=>false;
window.__signalTest={get ready(){return !!nodeIdentity},get routes(){return [...peerRoutes.values()].flatMap(routes=>[...routes.values()].map(r=>r.strategy))},download(cid){const c=contents.get(cid),entry=[...catalog.values()].find(e=>e.contentId===cid);return makeDownloadSession(entry,c,{kind:'idb'})},status(cid){return sessions.get(cid)?.state},async hash(cid){const c=contents.get(cid),data=await commandCacheRead(cid,c,0,c.size);return sha256Hex(data)}};
`+marker);
const browser=await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE,args:['--no-sandbox','--disable-features=LocalNetworkAccessChecks']});
const fixture=Buffer.from(Uint8Array.from({length:1024*1024},(_,i)=>(i*13+29)%251)),digest=createHash('sha256').update(fixture).digest('hex');
try{
 for(const provider of providers.filter(p=>!process.env.TRACKER_CASE||process.env.TRACKER_CASE.split(',').includes(p.type))){const contexts=[],secret=randomBytes(24).toString('hex'),name=['waku','libp2p'].includes(provider.type)?provider.type+'-signal':provider.type;
  try{const pages=[];for(let i=0;i<2;i++){const context=await browser.newContext({ignoreHTTPSErrors:true});contexts.push(context);await context.route(site,r=>r.fulfill({contentType:'text/html',body:instrumented}));await context.addInitScript(provider=>{window.PRIVATE_TRACKER_TRANSPORTS={providers:[provider]}},provider);const page=await context.newPage();pages.push(page);if(process.env.TRACKER_DEBUG){page.on('console',m=>console.log('browser',m.type(),m.text().slice(0,350)));page.on('pageerror',e=>console.log('pageerror',e.message));page.on('websocket',ws=>{console.log('websocket',new URL(ws.url()).origin);ws.on('socketerror',error=>console.log(error));ws.on('close',()=>console.log('ws closed'))})}await page.goto(site+'#'+secret);await page.waitForFunction(()=>window.__signalTest?.ready)}
   for(const page of pages)await page.waitForFunction(name=>__signalTest.routes.includes(name),name,{timeout:45000});
   const [source,dest]=pages;await source.locator('#fileInput').setInputFiles({name:'signal-fixture.bin',mimeType:'application/octet-stream',buffer:fixture});const row=source.locator('.row[data-cid]').first();await row.waitFor();const cid=await row.getAttribute('data-cid');await dest.locator('.row[data-cid="'+cid+'"]').waitFor({timeout:15000});const start=performance.now();await dest.evaluate(cid=>{void __signalTest.download(cid)},cid);await dest.waitForFunction(cid=>__signalTest.status(cid)==='complete',cid,{timeout:45000});assert.equal(await dest.evaluate(cid=>__signalTest.hash(cid),cid),digest);console.log('PASS',provider.type,'WebRTC',fixture.length,'verified bytes in',Math.round(performance.now()-start)+'ms');
  }finally{await Promise.all(contexts.map(c=>c.close()))}
 }
}finally{await browser.close();for(const proxy of proxies)proxy.close();await signaling.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true})}
