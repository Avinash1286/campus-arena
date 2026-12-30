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
  channel.open({type:'enter',create:true,version:ArenaWire.VERSION});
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
  channel.open({type:'enter',create:true,version:ArenaWire.VERSION});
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
  channel.open({type:'enter',create:true,version:ArenaWire.VERSION});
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
  channel.open({type:'enter',create:true,version:ArenaWire.VERSION});
  while(revision<2)await delay(5);
  const before=revision;
  channel.send({type:'throw',life:1,yaw:.21,pitch:.11,round:2});
  while(revision-before<4 && !lost)await delay(10);
  assert.equal(retries,2);
  assert.equal(lost,0);
});

test('a dropped socket upgrades again on the same seat and retires retries on leave', {timeout:10000}, async t=>{
  const accepted=[],pending=[],seen=[],http=[];
  let joins=0,rev=0,firstSocket;
  const endpoint=await open(t,async req=>{
    accepted.push(req);
    return Response.json({messages:[{type:'state',phase:'play',revision:++rev}]});
  });
  class Client extends WebSocket {
    constructor(...args) {
      super(...args);
      if(!firstSocket) firstSocket=this;
      pending.push(this);
    }
  }
  const ctx={WebSocket:Client,URL,location:{href:endpoint},performance,AbortSignal,
    setTimeout,clearTimeout,ArenaWire,async fetch(_,options) {
      const data=JSON.parse(options.body),action=data.messages[0];
      const welcome=action?.type==='enter';
      if(welcome)joins++;
      else http.push(data);
      return Response.json({messages:[...(welcome?[{...key,type:'welcome',id:1,stream:true}]:[]),
        {type:'state',phase:'play',revision:++rev}]});
    }};
  const channel=vm.runInNewContext(network+';ArenaNetwork.edge()',ctx);
  channel.receive=p=>seen.push(p);
  channel.lost=()=>assert.fail('a stream drop should preserve the original HTTP seat');
  channel.open({type:'enter',create:true,version:ArenaWire.VERSION});
  t.after(()=>channel.close(false));
  while(accepted.length<5)await delay(15);
  firstSocket.terminate();
  while(channel.stats.stream)await delay(15);
  channel.send({type:'input',round:1,seq:7,weapon:0,fire:true,pulses:[[7,1,0,0,18,0]]});
  while(!http.some(r=>r.messages[0]?.seq===7))await delay(15);
  while(!channel.stats.stream)await delay(15);
  channel.send({type:'input',round:1,seq:53,weapon:0,fire:true,pulses:[[53,1,0,0,64,0]]});
  while(!accepted.some(r=>r.messages[0]?.seq===53))await delay(15);
  assert.equal(joins,1);
  assert.equal(pending.length,2);
  assert.equal(seen.filter(m=>m.type==='welcome').length,1);
  assert.ok([...accepted,...http].every(r=>r.token===key.token&&r.code===key.code));
  assert.deepEqual(accepted.filter(r=>r.messages[0]?.fire).map(r=>r.messages[0].seq),[53]);
  pending.at(-1).terminate();
  while(channel.stats.stream)await delay(15);
  channel.close(true);
  await delay(680);
  assert.equal(pending.length,2,'no resurrection after leaving');
  assert.equal(http.at(-1).messages[0].type,'leave');
});

test('a stalled stream releases movement slots for the newest live pulses and preserves discrete commands',async()=>{
  for(const kind of ['input','throw','pingMark','legacy','queued']) {
    let now=0,latest,rescue;
    const queue=[],ws=[],posts=[];
    const control={type:'throw',round:1,yaw:0,pitch:0,life:0};
    const later=(run,ms)=>{const task={at:now+ms,run};queue.push(task);return task;};
    async function until(end) {
      for(;;) {
        for(let k=0;k<12;k++)await Promise.resolve();
        queue.sort((a,b)=>a.at-b.at);
        if(!queue.length || queue[0].at>end)break;
        const task=queue.shift();now=task.at;
        if(!task.cancelled)task.run();
      }
      now=end;
    }
    class Stalled {
      readyState=1;bufferedAmount=0;
      constructor(){later(()=>this.onopen?.(),1);}
      send(raw){ws.push(JSON.parse(raw).messages[0]);}
      close(){this.readyState=3;}
    }
    const ctx={URL,WebSocket:Stalled,location:{href:'https://test.invalid'},ArenaWire,AbortSignal,
      performance:{now:()=>now},setTimeout:later,clearTimeout:t=>{if(t)t.cancelled=true;},
      async fetch(_,req) {
        const [m]=JSON.parse(req.body).messages;
        if(m.type==='enter')return {ok:true,json:async()=>({messages:[{...key,type:'welcome',stream:true},
          {type:'state',phase:'play',revision:1}]})};
        posts.push(m);return new Promise(()=>{}); // HTTP replies remain stalled too.
      }};
    const ch=vm.runInNewContext(network+';ArenaNetwork.edge()',ctx);
    ch.receive=()=>{};ch.lost=()=>assert.fail('Unexpected reconnect');
    ch.open({type:'enter',version:ArenaWire.VERSION,create:true});
    const pulses=[];
    for(let seq=1;seq<=73;seq++) {
      await until(2+(seq-1)*1000/60);
      const fire=seq>=17 && (seq-17)%4===0;
      if(fire && (seq!==17 || kind==='input' || kind==='queued'))pulses.push([seq,1,0,0,42,1]);
      latest={type:'input',seq,round:1,weapon:1,yaw:0,pitch:0,forward:0,right:0,fire,pulses:pulses.slice(-10)};
      if(seq===17 && kind==='legacy')delete latest.pulses;
      if(seq===17 && (kind==='throw' || kind==='pingMark'))
        latest={type:kind,round:1,yaw:0,pitch:0,...(kind==='throw'?{life:0}:{viewTick:42})};
      if(seq===24 && kind==='queued')ch.send(control);
      if(seq===26)rescue={...latest,fire:true}; // merge retains the trigger edge
      ch.send(latest);
    }
    assert.equal(ws.length,4);assert.ok(ws.slice(0,3).every(m=>m.type==='input' && !m.fire));
    assert.deepEqual(posts,[rescue]);
    await until(1211); // Oldest request sent at 10 ms, stream timeout at 1210.
    if(kind==='queued'){
      assert.deepEqual(posts,[rescue,control]);
      await until(1279); // Resume at the eight-seat HTTP cadence after the toss.
      assert.deepEqual(posts,[rescue,control,latest]);
    }
    else assert.deepEqual(posts,kind==='input'?[rescue,latest]:[rescue,ws[3],latest],kind);
    ch.close(false);
  }
});
