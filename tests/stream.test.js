'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const vm=require('node:vm'),fs=require('node:fs');
const {WebSocket, WebSocketServer}=require('ws');
const {serveStream,upgrade}=require('../server/stream');
const ArenaWire=require('../src/arena/wire');
const network=fs.readFileSync(require.resolve('../src/arena/network.js'),'utf8');

async function open(t,run) {
  const server=new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:16384});
  t.after(()=>{
    for(const ws of server.clients) ws.terminate();
    server.close();
  });
  server.on('connection',socket=>serveStream(socket,run));
  await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
const key={code:'ABCD2345',token:crypto.randomUUID()};
const request={...key,messages:[],id:1};

test('the stream refuses room changes and stops after credential rollover',async t=>{
  const called=[];
  const origin=await open(t,async data=>{
    called.push(data.id);return Response.json({messages:[]});
  });
  const url=origin.replace('http:','ws:')+'/api/duel/stream';
  for(const bad of [{messages:[{type:'leave'}]},{messages:[{type:'ready',value:true}]},
                    {token:crypto.randomUUID()},{code:'WXYZ2345'},{id:-7}]) {
    const client=new WebSocket(url);await once(client,'open');
    client.send(JSON.stringify(request));
    const [raw]=await once(client,'message');
    assert.deepEqual(JSON.parse(raw.toString()),{id:1,status:200,messages:[]});
    client.send(JSON.stringify({...request,...bad}));
    const [code]=await once(client,'close');
    assert.equal(code,1008);
  }
  assert.equal(called.length,5);
  assert.equal(upgrade(new Request(origin)).status,426);
});

test('one slow poll never blocks a newer update or a pending checkpoint',async t=>{
  let release;
  const slow=new Promise(r=>release=r);
  const origin=await open(t,async (row,ctx)=>{
    if(row.id===1)await slow;
    ctx.waitUntil(slow);
    return Response.json({messages:[{type:'state',revision:row.id}]});
  });
  const client=new WebSocket(origin.replace('http:','ws:')+'/api/duel/stream');
  await once(client,'open');
  client.send(JSON.stringify(request));client.send(JSON.stringify({...request,id:2}));
  const [newer]=await once(client,'message');
  assert.equal(JSON.parse(newer.toString()).id,2);
  release();
  const [older]=await once(client,'message');
  assert.equal(JSON.parse(older.toString()).id,1);
  client.close();
});

test('a broken stream resumes the same seat over HTTP with the same trigger sequence', {timeout:8000},async t=>{
  const streams=[],posts=[],seen=[];
  const endpoint=await open(t,async req=>{
    streams.push(req);
    if(req.messages.some(c=>c.fire))return new Promise(()=>{});
    return Response.json({messages:[{type:'state',phase:'play',revision:++revision}]});
  });
  let closed=false,revision=0;
  const ctx={WebSocket,URL,location:{href:endpoint},performance,AbortSignal,setTimeout,clearTimeout,ArenaWire,
    async fetch(url,options) {
      const data=JSON.parse(options.body);
      posts.push(data);
      if(data.messages[0]?.type==='enter')return Response.json({messages:[
        {...key,type:'welcome',stream:true},{type:'state',revision:++revision,phase:'play'}]});
      return Response.json({messages:[{type:'state',revision:++revision,phase:'play'}]});
    }};
  const channel=vm.runInNewContext(network+';ArenaNetwork.edge()',ctx);
  channel.receive=p=>seen.push(p);
  channel.lost=()=>{closed=true;};
  channel.open({type:'enter',create:true,version:2});
  t.after(()=>channel.close(false));
  while(!streams.length)await delay(15);
  assert.ok(channel.stats.stream);
  const shot={type:'input',round:1,seq:18,weapon:0,fire:true,pulses:[[18,1,0,0,42,0]]};
  channel.send(shot);
  while(!posts.some(p=>p.messages[0]?.fire))await delay(15);
  assert.equal(channel.stats.stream,false);
  assert.equal(closed,false);
  const fallback=posts.find(p=>p.messages[0]?.fire);
  assert.equal(fallback.token,key.token);
  assert.deepEqual(fallback.messages[0].pulses,shot.pulses);
  assert.equal(seen.filter(m=>m.type==='welcome').length,1);
  assert.ok(seen.length>3);
  channel.close(true);
  assert.equal(posts.at(-1).messages[0].type,'leave');
});

test('throws and pings overtake delayed motion replies without blocking the next input', {timeout:8000},async t=>{
  const actions=[];
  let release;
  const slow=new Promise(resolve=>release=resolve);
  let revision=0;
  const endpoint=await open(t,async ({messages})=>{
    if(messages.length) actions.push(messages[0].type);
    if(messages[0]?.seq===1)await slow;
    return Response.json({messages:[{type:'state',revision:++revision,phase:'play'}]});
  });
  const posts=[];
  const ctx={WebSocket,URL,location:{href:endpoint},performance,AbortSignal,setTimeout,clearTimeout,ArenaWire,
    async fetch(_,req) {
      const data=JSON.parse(req.body);
      if(data.messages[0]?.type==='enter')return Response.json({messages:[
        {...key,type:'welcome',stream:true},{type:'state',revision:++revision,phase:'play'}]});
      if(data.messages.length)posts.push(...data.messages);
      return Response.json({messages:[{type:'state',revision:++revision,phase:'play'}]});
    }};
  const channel=vm.runInNewContext(network+';ArenaNetwork.edge()',ctx);
  channel.receive=()=>{};
  channel.lost=()=>assert.fail('Unexpected reconnect');
  t.after(()=>{release();channel.close(false);});
  channel.open({type:'enter',create:true,version:2});
  while(!channel.stats.stream)await delay(5);
  channel.send({type:'input',seq:1,weapon:2,round:1});
  while(!actions.length)await delay(5);
  channel.send({type:'throw',life:0,yaw:.2,pitch:.3,round:1});
  channel.send({type:'pingMark',viewTick:105,yaw:.2,pitch:.3,round:1});
  channel.send({type:'input',seq:2,weapon:2,fire:true,round:1});
  while(actions.length<4)await delay(5);
  assert.deepEqual(actions,['input','throw','pingMark','input']);
  assert.deepEqual(posts,[]);
  assert.equal(channel.stats.stream,true);
});

test('HTTP fallback retries a lost toss or ping once with its original bounds', {timeout:6000},async t=>{
  let revision=0;
  const seen=[];
  const ctx={URL,performance,AbortSignal,setTimeout,clearTimeout,ArenaWire,
    async fetch(_,req) {
      const data=JSON.parse(req.body),action=data.messages[0];
      if (action?.type==='enter') return Response.json({messages:[
        {...key,type:'welcome',stream:false},{type:'state',revision:++revision,phase:'play'}]});
      if (action) {
        seen.push(action);
        if (seen.length%2) throw Error('Lost response');
      }
      return Response.json({messages:[{type:'state',revision:++revision,phase:'play'}]});
    }};
  const channel=vm.runInNewContext(network+';ArenaNetwork.edge()',ctx);
  channel.receive=()=>{};
  channel.lost=()=>assert.fail('Unexpected reconnect');
  t.after(()=>channel.close(false));
  channel.open({type:'enter',create:true,version:2});
  while(!revision)await delay(5);
  const grenade={type:'throw',life:1,yaw:.21,pitch:.11,round:2};
  const ping={type:'pingMark',viewTick:106,yaw:.8,pitch:.1,round:2};
  channel.send(grenade);
  while(seen.length<2)await delay(5);
  channel.send(ping);
  while(seen.length<4)await delay(5);
  assert.deepEqual(seen,[grenade,grenade,ping,ping]);
});

test('busy action retries stay bounded while normal movement succeeds', {timeout:6000},async t=>{
  let revision=0,retries=0,lost=0;
  const ctx={URL,performance,AbortSignal,setTimeout,clearTimeout,ArenaWire,
    async fetch(_,req) {
      const action=JSON.parse(req.body).messages[0];
      if (action?.type==='enter') return Response.json({messages:[
        {...key,type:'welcome',stream:false},{type:'state',revision:++revision,phase:'play'}]});
      if (action?.type==='throw') {
        retries++;
        return Response.json({messages:[]},{status:retries===1?409:503});
      }
      return Response.json({messages:[{type:'state',revision:++revision,phase:'play'}]});
    }};
  const channel=vm.runInNewContext(network+';ArenaNetwork.edge()',ctx);
  channel.receive=()=>{};
  channel.lost=()=>lost++;
  t.after(()=>channel.close(false));
  channel.open({type:'enter',create:true,version:2});
  while(revision<2)await delay(5);
  const before=revision;
  channel.send({type:'throw',life:1,yaw:.21,pitch:.11,round:2});
  while(revision-before<4 && !lost)await delay(10);
  assert.equal(retries,2);
  assert.equal(lost,0);
});
