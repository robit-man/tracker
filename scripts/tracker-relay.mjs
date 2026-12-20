import {createServer as httpServer} from 'node:http';
import {createServer as httpsServer} from 'node:https';
import {WebSocketServer, WebSocket} from 'ws';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const MAX_FRAME=65536,MAX_QUEUE=512*1024,MAX_ROOMS=32,MAX_PEERS=32;
const pathPattern=/^\/v1\/tracker\/([a-f0-9]{36})\/([a-f0-9]{32})$/;
const validFrame=raw=>typeof raw==='string'&&raw.length>0&&raw.length<=MAX_FRAME&&/^[A-Za-z0-9+/=_-]+$/.test(raw);
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,PUT,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type,Prefer,Accept','Access-Control-Expose-Headers':'Retry-After','Cache-Control':'no-store'};

export function trackerRelayServer({tls}={}) {
  const rooms=new Map();let active=0,closed=false;
  function roomFor(topic,create=false){let room=rooms.get(topic);if(!room&&create&&rooms.size<MAX_ROOMS){room=new Map();rooms.set(topic,room)}return room}
  function peerFor(room,id,create=false){let peer=room?.get(id);if(!peer&&create&&room&&room.size<MAX_PEERS){peer={queue:[],bytes:0,seen:Date.now(),poll:null,sse:null,ws:null};room.set(id,peer)}if(peer)peer.seen=Date.now();return peer}
  function reply(response,status,body='',headers={}){if(!response.destroyed&&!response.writableEnded)response.writeHead(status,{...cors,...headers,'Content-Type':'text/plain; charset=utf-8'}).end(body)}
  function drop(room,id){const peer=room.get(id);if(!peer)return;room.delete(id);if(peer.poll)peer.poll.finish(204);peer.sse?.end();peer.ws?.close();peer.queue=[];peer.bytes=0}
  function current(peer){return peer.ws?.readyState===WebSocket.OPEN||peer.sse&&!peer.sse.destroyed||Date.now()-peer.seen<45000}
  function fits(peer,size){if(peer.ws?.readyState===WebSocket.OPEN)return peer.ws.bufferedAmount+size+128<=MAX_QUEUE;if(peer.sse&&!peer.sse.destroyed)return peer.sse.writableLength+peer.bytes+size+8<=MAX_QUEUE;return peer.bytes+size<=MAX_QUEUE}
  function deliver(peer,raw){if(peer.ws?.readyState===WebSocket.OPEN){peer.ws.send(JSON.stringify({data:raw}));return}if(peer.sse&&!peer.sse.destroyed&&!peer.queue.length){peer.sse.write('data: '+raw+'\n\n');return}if(peer.poll){peer.poll.finish(200,raw);return}peer.queue.push(raw);peer.bytes+=raw.length}
  async function publish(room,sender,raw,wait){
    const frames=Array.isArray(raw)?raw:[raw];if(!frames.length||frames.length>8||frames.some(frame=>!validFrame(frame))||closed)return 400;const size=frames.reduce((sum,frame)=>sum+frame.length+128,0);if(active>=32)return 429;active++;
    try{const deadline=Date.now()+wait;
      while(!closed){
        const recipients=[];for(const [id,peer] of room){if(!current(peer)){drop(room,id);continue}if(id!==sender)recipients.push(peer)}
        if(recipients.every(peer=>fits(peer,size))){for(const peer of recipients)for(const frame of frames)deliver(peer,frame);return 200}
        if(Date.now()>=deadline)return 429;await delay(25);
      }return 503;
    }finally{active--}
  }
  async function readBody(req){let length=0;const chunks=[];for await(const chunk of req){length+=chunk.length;if(length>8*(MAX_FRAME+1))throw Error('Oversized relay frame');chunks.push(chunk)}return Buffer.concat(chunks,length).toString('utf8')}
  async function handle(req,res){
    const match=pathPattern.exec(req.url||'');if(!match){reply(res,404);return}if(req.method==='OPTIONS'){reply(res,204);return}
    const [,topic,id]=match,room=roomFor(topic,req.method==='PUT'),peer=peerFor(room,id,req.method==='PUT');
    if(!peer){reply(res,req.method==='PUT'?429:404,'',{'Retry-After':'2'});return}
    if(req.method==='PUT'){reply(res,200);return}
    if(req.method==='POST'){
      let raw;try{raw=await readBody(req)}catch(_){reply(res,413);return}
      const status=await publish(room,id,raw.split('\n'),req.headers.prefer==='wait=2'?2000:0);reply(res,status,'',status===429?{'Retry-After':'2'}:{});return
    }
    if(req.method!=='GET'){reply(res,405);return}
    if(req.headers.accept==='text/event-stream'){
      if(peer.sse||peer.ws){reply(res,409);return}res.writeHead(200,{...cors,'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});res.write(': ready\n\n');peer.sse=res;
      const drain=()=>{while(peer.queue.length&&res.writableLength<MAX_QUEUE){const raw=peer.queue.shift();peer.bytes-=raw.length;if(!res.write('data: '+raw+'\n\n'))break}};res.on('drain',drain);drain();
      const heartbeat=setInterval(()=>{if(!res.destroyed&&res.writableLength<MAX_QUEUE)res.write(': keepalive\n\n')},15000);res.on('close',()=>{clearInterval(heartbeat);if(peer.sse===res)peer.sse=null});return
    }
    if(peer.queue.length){const frames=peer.queue.splice(0,req.headers.accept==='application/x-ndjson'?8:1);for(const raw of frames)peer.bytes-=raw.length;reply(res,200,frames.join('\n'));return}
    if(req.headers.prefer!=='wait=2'){reply(res,204);return}if(peer.poll){reply(res,409);return}
    const finish=(status,body='')=>{clearTimeout(timer);if(peer.poll?.finish===finish)peer.poll=null;reply(res,status,body)};
    const timer=setTimeout(()=>finish(204),2000);peer.poll={finish};res.on('close',()=>{clearTimeout(timer);if(peer.poll?.finish===finish)peer.poll=null});
  }
  const server=(tls?httpsServer:httpServer)(tls||{},(req,res)=>void handle(req,res).catch(()=>reply(res,500)));
  const sockets=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:MAX_FRAME+512});
  server.on('upgrade',(req,socket,head)=>{
    const match=pathPattern.exec(req.url||'');if(!match||closed){socket.destroy();return}const [,topic,id]=match,room=roomFor(topic,true),peer=peerFor(room,id,true);
    if(!peer||peer.ws||peer.sse){socket.end('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 2\r\nConnection: close\r\n\r\n');return}
    sockets.handleUpgrade(req,socket,head,ws=>{peer.ws=ws;ws.send(JSON.stringify({ready:true}));ws.on('error',()=>ws.close());ws.on('close',()=>{if(peer.ws===ws)drop(room,id)});ws.on('message',(data,isBinary)=>{
      if(isBinary)return;let message;try{message=JSON.parse(data.toString())}catch(_){ws.close(1008);return}if(!Number.isSafeInteger(message.id)||!validFrame(message.data)){ws.close(1008);return}
      void publish(room,id,message.data,2000).then(status=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({id:message.id,ok:status===200,retryAfter:status===429?2:undefined}))},()=>ws.close());
    })});
  });
  const prune=setInterval(()=>{for(const [topic,room] of rooms){for(const [id,peer] of room)if(!current(peer))drop(room,id);if(!room.size)rooms.delete(topic)}},10000);prune.unref();
  server.on('close',()=>{closed=true;clearInterval(prune);sockets.close()});
  return {server,close(){closed=true;clearInterval(prune);for(const room of rooms.values())for(const id of room.keys())drop(room,id);for(const ws of sockets.clients)ws.terminate();server.closeAllConnections();return new Promise(resolve=>server.close(resolve))}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const {server}=trackerRelayServer();server.listen(Number(process.env.PORT)||8787,'127.0.0.1',()=>console.log('Tracker relay listening on loopback'));}
