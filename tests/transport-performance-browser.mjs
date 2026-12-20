import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';

const require = createRequire(join(process.env.TRACKER_TEST_DEPS || join(process.cwd(), 'agent/mcp'), 'package.json'));
const {chromium} = require('playwright');
const site = process.env.TRACKER_SITE || 'http://localhost:4179/tracker/';
const html = process.env.TRACKER_HTML ? await readFile(process.env.TRACKER_HTML, 'utf8') : await (await fetch(site)).text();
const marker = '(async()=>{try{if(!crypto?.subtle||!indexedDB)';
const hook = String.raw`
startGlobalNats=startGlobalMqtt=startGlobalNostr=async()=>false;startNats=startMqttRelay=startNostrRelay=startNkn=async()=>false;
startMesh=async()=>{meshStopped=false;return true};
wakeTransferTransports=()=>{};wakeSeederRecoveryTransports=()=>{};
const originalHandleBinary=handleBinary;
const measurements=new Map();
handleBinary=async(packet,context,w)=>{
  if(!context.metadata?.performanceFixture)return originalHandleBinary(packet,context,w);
  const {performanceFixture:label,idx}=context.metadata;
  let entry=measurements.get(label);if(!entry){entry={count:0,bytes:0,invalid:0,ids:new Set()};measurements.set(label,entry)}
  if(entry.ids.has(idx)){entry.invalid++;return}entry.ids.add(idx);
  const data=new Uint8Array(packet);if(data.length!==512*1024||data.some((byte,i)=>byte!==((i+idx)%251)))entry.invalid++;
  entry.count++;entry.bytes+=data.length;
};
window.__perf={get actor(){return actor},get ready(){return !!nodeIdentity},get negotiated(){return !!this.x?.binaryV2},
  async connect(remote,offer){
    const session='performance-fixture',pc=new RTCPeerConnection({iceServers:[]});
    const x=this.x={remote,session,pc,dc:null,closed:false,wrapper:null,frags:new Map};natsState.sessions.set(remote,x);
    const attach=dc=>{const send=dc.send.bind(dc);x.wireBytes=0;x.peak=0;dc.send=data=>{x.wireBytes+=typeof data==='string'?enc.encode(data).byteLength:data.byteLength;send(data);x.peak=Math.max(x.peak,dc.bufferedAmount)};attachNatsChannel(remote,session,pc,dc)};
    if(offer){pc.ondatachannel=e=>attach(e.channel);await pc.setRemoteDescription(offer);await pc.setLocalDescription(await pc.createAnswer());await waitIce(pc);return pc.localDescription.toJSON()}
    attach(pc.createDataChannel('fixture',{ordered:false}));await pc.setLocalDescription(await pc.createOffer());await waitIce(pc);return pc.localDescription.toJSON()
  },
  answer(answer){return this.x.pc.setRemoteDescription(answer)},
  async send(label,binary,count){
    const x=this.x;const negotiated=x.binaryV2;x.binaryV2=binary;x.wireBytes=0;x.peak=0;const start=performance.now();
    for(let i=0;i<count;i++){
      const data=new Uint8Array(512*1024);for(let j=0;j<data.length;j++)data[j]=(j+i)%251;
      if(!await dcSend(x,'bin',data,{metadata:{performanceFixture:label,idx:i}}))throw Error('data channel send refused');
    }
    x.binaryV2=negotiated;return{wireBytes:x.wireBytes,peak:x.peak,dispatchMs:performance.now()-start}
  },
  received(label){const e=measurements.get(label);return e?{count:e.count,bytes:e.bytes,invalid:e.invalid}:null}
};
`;
assert(html.includes(marker));
const instrumented = html.replace(marker, hook + marker);
const browser = await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE, args:['--no-sandbox']});
const pages = [];
try {
  for (let i=0;i<2;i++) {
    const ctx=await browser.newContext();await ctx.route(site, route=>route.fulfill({contentType:'text/html',body:instrumented}));
    const page=await ctx.newPage();pages.push(page);await page.goto(site+'#'+'9'.repeat(48));await page.waitForFunction(()=>window.__perf?.ready);
  }
  const [sender,receiver]=pages,source=await sender.evaluate(()=>__perf.actor),target=await receiver.evaluate(()=>__perf.actor);
  const offer=await sender.evaluate(remote=>__perf.connect(remote),target),answer=await receiver.evaluate(([remote,offer])=>__perf.connect(remote,offer),[source,offer]);await sender.evaluate(answer=>__perf.answer(answer),answer);
  for(const page of pages)await page.waitForFunction(()=>__perf.negotiated);
  const count=12,results={};
  for(const [label,binary] of [['legacy',false],['binary',true],['binary2',true],['legacy2',false]]){
    const started=performance.now();const sent=await sender.evaluate(([label,binary,count])=>__perf.send(label,binary,count),[label,binary,count]);
    await receiver.waitForFunction(([label,count])=>__perf.received(label)?.count===count,[label,count]);
    const received=await receiver.evaluate(label=>__perf.received(label),label);assert.deepEqual(received,{count,bytes:count*512*1024,invalid:0});
    results[label]={...sent,elapsedMs:Math.round(performance.now()-started),...received};
  }
  assert(results.binary.wireBytes<results.legacy.wireBytes*.8,'binary messages should remove Base64 overhead');
  assert(results.binary.peak<=768*1024+48*1024,'data-channel queue exceeded the high-water mark');
  console.log(JSON.stringify(results,null,2));
}finally{await browser.close()}
