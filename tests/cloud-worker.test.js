'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {DatabaseSync} = require('node:sqlite');
const ArenaWire = require('../src/arena/wire');
const {approach} = require('./approach');
const origin = 'https://example.test';

// Run the real migration and statements in memory. Delay each read until the
// next turn so concurrent polls deliberately race on the same row version.
async function service(t,ctx) {
  const {default:worker}=await import('../server/cloud-worker.js');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // Exercise the hosted migration order. An unlisted SQL file will not run on Sites.
  const migrations = path.join(__dirname, '../drizzle');
  const journal = JSON.parse(fs.readFileSync(path.join(migrations, 'meta/_journal.json'), 'utf8'));
  for (const {tag} of journal.entries) {
    db.exec(fs.readFileSync(path.join(migrations, tag + '.sql'), 'utf8'));
  }
  const env = {
    conflicts: 0,
    checkpoints: 0,
    missedDeletes: 0,
    count: () => db.prepare('SELECT COUNT(*) AS n FROM duel_rooms').get().n,
    ASSETS: {fetch: request => new Response(new URL(request.url).pathname)},
    DB: {
      prepare(sql) {
        const statement = db.prepare(sql);
        return {bind: (...args) => ({
          async first() {
            const row = statement.get(...args);
            if (sql.startsWith('UPDATE')) env.lastAppend=row;
            await new Promise(resolve => setImmediate(resolve));
            return row;
          },
          run() {
            const meta = statement.run(...args);
            if (sql.startsWith('UPDATE')) {
              env.checkpoints++;
              if (!meta.changes) env.conflicts++;
            }
            if (sql.startsWith('DELETE FROM duel_rooms WHERE code') && !meta.changes) env.missedDeletes++;
            return {meta};
          }
        })};
      }
    }
  };
  const fetch = request => worker.fetch(request,env,ctx);
  async function post(body) {
    const request = new Request(origin + '/api/duel', {
      method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify(body)
    });
    const response = await fetch(request);
    assert.equal(response.status, 200);
    const {messages} = await response.json();
    return messages;
  }
  const enter = options => post({messages: [{type: 'enter', version: ArenaWire.VERSION, ...options}]});
  const send = ({code, token}, ...messages) => post({code, token, messages});
  const poll = async (...args) => (await send(...args)).at(-1);
  return {env,fetch,post,enter,send,poll,db};
}

test('upgrading a live lobby preserves its original pads and new invites require the campus version',async t=>{
  const {db,enter,poll}=await service(t);
  t.mock.method(crypto,'getRandomValues',bytes=>bytes.fill(7));
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  for (const version of [2,3])
    assert.match((await enter({create:true,version}))[0].message,/refresh/i);
  for(const legacy of [true,false]) {
    const [host]=await enter({create:true,capacity:2,mode:'solo'});
    const key='v2/'+host.code;
    const stored=()=>JSON.parse(db.prepare('SELECT state FROM duel_rooms WHERE code=?')
      .get(key).state.split('\n')[0]);
    assert.equal(stored().campus,true);
    if(legacy) {
      const original=stored();
      delete original.campus;
      db.prepare('UPDATE duel_rooms SET state=? WHERE code=?').run(JSON.stringify(original)+'\n',key);
    }
    const [guest]=await enter({code:host.code});
    for(const peer of [host,guest])await poll(peer,{type:'loaded'},{type:'ready',value:true});
    now+=3100;
    const start=await poll(host),{match}=start;
    assert.equal(Number.isInteger(match.area),!legacy);
    const lane=await approach(start,host,guest,poll,ms=>now+=ms);
    if (!legacy) assert.ok(lane.seq>1,'A campus duel must require movement before the first clear shot');
    for(let seq=lane.seq;seq<lane.seq+13;seq++) {
      now+=72;
      await poll(host,{...lane.shot,seq});
      await poll(guest);
    }
    // Keep both seats active through the whole respawn. The service
    // limits catch-up to one second of simulation per append.
    for(let n=0;n<6;n++) {
      now+=500;
      await poll(host);
      await poll(guest);
    }
    const fresh=await poll(guest);
    assert.equal(fresh.match.players[1].deaths,1);
    assert.equal(fresh.match.players[1].respawn,0);
    assert.equal(fresh.match.area,match.area);
    assert.equal(stored().campus,!legacy);
    assert.ok(stored().match.pad.every(i=>legacy ? i<144 : i>=144));
    assert.deepEqual((await poll(host)).match,fresh.match);
    for(const peer of [host,guest])await poll(peer,{type:'leave'});
  }
});

test('D1 polling preserves a duel through racing updates, pauses and rejoining', async t => {
  const {env,fetch,post,enter,poll} = await service(t);
  t.mock.method(crypto,'getRandomValues',bytes=>bytes.fill(7));
  let now = 1_750_000_000_000;
  t.mock.method(Date, 'now', () => now);
  assert.equal(await (await fetch(new Request(origin + '/campus.bin'))).text(), '/campus.bin');
  assert.equal((await post({messages: [null]}))[0].type, 'error');
  const [a, lobby] = await enter({create: true, capacity: 2, name: 'A'});
  const {code} = a;
  assert.equal(lobby.phase, 'lobby');
  const [b] = await enter({code, name: 'B'});
  assert.equal(b.id, 1);
  assert.equal((await enter({code}))[0].type, 'error');
  assert.equal((await poll({code, token: 'bad'})).type, 'error');
  const ready = [{type: 'loaded'}, {type: 'ready', value: true}];
  await Promise.all([poll(a, ...ready), poll(b, ...ready)]);
  assert.equal(env.conflicts,0);
  now += 300;
  const countdown = await poll(a);
  assert.equal(countdown.phase, 'countdown');
  assert.ok(!JSON.stringify(countdown).includes(b.token));
  now += 2800;
  const start = await poll(b);
  assert.equal(start.phase, 'play');
  const lane = await approach(start,a,b,poll,ms=>now+=ms);
  for (let seq = lane.seq; seq < lane.seq+12; seq++) {
    now += 75;
    const host = await poll(a, {...lane.shot, seq});
    const peer = await poll(b);
    assert.equal(host.ack, seq);
    assert.deepEqual(peer.match, host.match);
  }
  const scored = await poll(b);
  assert.equal(scored.match.players[0].score, 1);
  now += 1500;
  const later = await poll(a);
  assert.equal(later.match.tick - scored.match.tick, 60);
  for (let n = 0; n < 7; n++) { now += 1000; await poll(a); }
  const paused = await poll(a);
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.peers[1].connected, false);
  const [back] = await enter({code, token: b.token});
  assert.equal(back.restored, true);
  assert.notEqual(back.token, b.token);
  assert.equal((await poll(b)).type, 'error');
  const resume = await poll(back, {type: 'loaded'});
  assert.equal(resume.phase, 'countdown');
  assert.equal(resume.match.tick, paused.match.tick);
  assert.equal(resume.match.players[1].away, false);
  now += 3100;
  assert.equal((await poll(a)).phase, 'play');
  await poll(back, {type: 'leave'});
  assert.equal((await poll(a)).phase, 'lobby');
  await poll(a, {type: 'leave'});
  assert.equal((await enter({code}))[0].type, 'error');
});

test('a lost rejoin welcome can be recovered on a fresh channel without restarting the duel',async t=>{
  const {fetch,enter,poll}=await service(t);
  t.mock.method(crypto,'getRandomValues',bytes=>bytes.fill(7));
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  const [host]=await enter({create:true,capacity:2}),{code}=host;
  const [guest]=await enter({code});
  for (const peer of [host,guest]) await poll(peer,{type:'loaded'},{type:'ready',value:true});
  now+=3100;
  const start=await poll(host);
  assert.equal(start.phase,'play');
  const lane=await approach(start,host,guest,poll,ms=>now+=ms);
  for (let seq=lane.seq;seq<lane.seq+12;seq++) {
    now+=75;
    await poll(host,{...lane.shot,seq});
  }
  const scored=await poll(host);
  assert.equal(scored.match.players[0].score,1);

  // Use the browser transport, discarding the first reply only after D1 has
  // committed the rotation. Each retry in rooms.js constructs a new channel.
  const requests=[];
  let dropped;
  const source=fs.readFileSync(path.join(__dirname,'../src/arena/network.js'),'utf8');
  const {edge}=vm.runInNewContext(source+'\nArenaNetwork;',{
    ArenaWire,crypto,performance:{now:()=>now},
    setTimeout(){},clearTimeout(){},AbortSignal:{timeout(){}},
    async fetch(url,options) {
      requests.push(JSON.parse(options.body).messages[0]);
      const response=await fetch(new Request(origin+url,options));
      if (requests.length===1) {
        dropped=(await response.json()).messages[0];
        throw new TypeError('Dropped welcome');
      }
      return response;
    }
  });
  function reconnect(seat) {
    return new Promise(resolve=>{
      const channel=edge(),messages=[];
      channel.lost=()=>{channel.close(false);resolve(null);};
      channel.receive=m=>{
        messages.push(m);
        if (m.type!=='welcome') {channel.close(false);resolve(messages);}
      };
      channel.open({type:'enter',version:ArenaWire.VERSION,code,token:seat.token});
    });
  }
  assert.equal(await reconnect(guest),null);
  assert.equal(dropped.restored,true);
  assert.notEqual(dropped.token,guest.token);
  const {rejoinId}=requests[0];
  assert.ok(rejoinId);
  now+=650;
  const [back,paused]=await reconnect(guest);
  assert.equal(requests[1].rejoinId,rejoinId);
  assert.deepEqual(back,dropped);
  assert.equal(paused.phase,'paused');
  assert.equal(paused.match.tick,scored.match.tick);
  assert.equal((await poll(guest)).type,'error');
  assert.equal((await enter({code,token:guest.token}))[0].type,'error');
  assert.equal((await enter({code,token:guest.token,rejoinId:crypto.randomUUID()}))[0].type,'error');
  assert.equal((await enter({code,rejoinId}))[0].type,'error');
  assert.equal((await poll(back,{type:'loaded'})).phase,'countdown');
  now+=3100;
  const live=await poll(host);
  assert.equal(live.phase,'play');
  assert.equal(live.match.players[0].score,1);
  for (const secret of [guest.token,back.token,rejoinId]) {
    assert.ok(!JSON.stringify(live).includes(secret));
    assert.ok(!JSON.stringify(paused).includes(secret));
  }
  const [duplicate,state]=await enter(requests[0]);
  assert.deepEqual(duplicate,back);
  assert.equal(state.phase,'play');
  assert.equal(state.round,live.round);
  assert.deepEqual(ArenaWire.expand(state).peers,live.peers);
  const [again]=await reconnect(back);
  assert.equal(again.restored,true);
  assert.notEqual(requests[2].rejoinId,rejoinId);
  assert.notEqual(again.token,back.token);
  assert.equal((await enter(requests[0]))[0].type,'error');
  now+=20_000;
  assert.equal((await enter(requests[2]))[0].type,'error','the recovery window has expired');
});

test('simultaneous requests for one rejoin share a welcome before either checkpoint completes',async t=>{
  const {env,enter,poll}=await service(t);
  t.mock.method(Date,'now',()=>1_750_000_000_000);
  const [host]=await enter({create:true});
  const request={code:host.code,token:host.token,rejoinId:crypto.randomUUID()};
  const [[first],[retry]]=await Promise.all([enter(request),enter(request)]);
  assert.equal(env.conflicts,1);
  assert.equal(first.restored,true);
  assert.deepEqual(retry,first);
  assert.equal((await enter({...request,rejoinId:crypto.randomUUID()}))[0].type,'error');
  assert.equal((await poll(first)).peers.filter(Boolean).length,1);
});

test('the final poll after a leave or seat timeout deletes the empty room synchronously',async t=>{
  const background=[];
  const {env,enter,poll}=await service(t,{waitUntil:task=>background.push(task)});
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  const [host]=await enter({create:true});
  const [left,stale]=await Promise.all([poll(host,{type:'leave'}),poll(host)]);
  assert.equal(left,undefined);
  assert.equal(stale.type,'error');
  assert.equal(env.missedDeletes,1,'the poll must append before the leave can delete its version');
  assert.equal(env.count(),0);
  const [idle]=await enter({create:true});
  now+=27_000;
  assert.equal((await poll(idle)).type,'error');
  assert.equal(env.count(),0);
  assert.equal(background.length,0);
});

test('eight simultaneous sends survive checkpoint races, capacity, out-of-order inputs and departures',async t=>{
  const tasks=[];
  const {env,send}=await service(t,{waitUntil:p=>tasks.push(p)});
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  const enter=async extra=>(await send({},{type:'enter',version:ArenaWire.VERSION,...extra}))[0];
  const h=await enter({create:true,name:'Nova 🌠'});
  const code=h.code;
  const roster=[h,...await Promise.all(Array.from({length:7},(_,i)=>enter({code,name:'Guest '+i})))];
  assert.equal(new Set(roster.map(s=>s.id)).size,8);
  assert.match((await enter({code})).message,/full/i);
  const all=async (...commands)=>Promise.all(roster.map(s=>send(s,...commands)));
  await all({type:'loaded'},{type:'ready',value:true});
  now+=3100;
  const start=(await send(h))[0];
  assert.equal(start.phase,'play');
  assert.equal(start.match.players.length,8);
  const before=env.checkpoints,conflicts=env.conflicts;
  for (let i=0;i<15;i++) {
    now+=67;
    const states=await all({type:'input',seq:2*i+2,round:1,yaw:0,pitch:0,right:0,forward:.3,fire:i===0});
    const versions=states.map(([msg])=>msg.revision);
    assert.equal(new Set(versions).size,8);
    for (const [state] of states) {
      assert.equal(state.phase,'play');
      assert.equal(state.peers[0].name,'Nova 🌠');
      for(const peer of roster) assert.ok(!JSON.stringify(state).includes(peer.token));
    }
  }
  const attempts=env.checkpoints-before,collisions=env.conflicts-conflicts;
  assert.ok(attempts-collisions>=10,'checkpoints must keep pace with 120 inputs');
  assert.ok(attempts<=24,'avoid redundant writes by the eight simultaneous senders');
  now+=80;
  await all({type:'input',seq:1,round:1,yaw:3,pitch:0,right:0,forward:-1});
  now+=80;
  const current=await all();
  for (const [msg] of current) {
    assert.equal(msg.ack,30);
    assert.deepEqual(msg.match,current[0][0].match);
    for(const p of msg.match.players) assert.equal(p.yaw,0);
  }
  const guest=roster.pop();
  await send(guest,{type:'leave'});
  const [later]=await send(h);
  assert.equal(later.phase,'play');
  assert.equal(later.peers[guest.id],null);
  assert.equal(later.match.players[guest.id],null);
  assert.match((await enter({code})).message,/in progress/i);
  await Promise.all(tasks);
  assert.ok(env.conflicts>0);
  await all({type:'leave'});
  assert.match((await enter({code})).message,/not found/i);
});

test('warm and newly started Workers agree on every pose and event across checkpoint changes', async t=>{
  const {env,enter,poll}=await service(t);
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  const [a]=await enter({create:true,capacity:2,mode:'flags'});
  const [b]=await enter({code:a.code});
  for (const peer of [a,b]) await poll(peer,{type:'loaded'},{type:'ready',value:true});
  now+=3010;
  const {round}=await poll(a);
  const initial=env.checkpoints;
  // Feed a cold isolate the exact append result returned to the warm one.
  // The cold path must recover all history and in-flight projectiles even
  // when the preceding request wrote a new database checkpoint.
  const replica={DB:{prepare:()=>({bind:()=>({first:()=>env.lastAppend,run:()=>({})})})}};
  for(let seq=1;seq<=32;seq++) {
    now+=seq%4===0?47:22;
    const peer=seq%2 ? a : b;
    const input={type:'input',round,seq,weapon:0,yaw:0,pitch:.4,right:seq%9<5?.6:-.6,forward:0,
      jump:seq===5,fire:seq%6===1,viewTick:seq};
    const expected=await poll(peer,input);
    const {default:cold}=await import('../server/cloud-worker.js?cold='+seq);
    const res=await cold.fetch(new Request(origin+'/api/duel',{method:'POST',
      body:JSON.stringify({token:peer.token,code:peer.code,messages:[input]})}),replica);
    assert.equal(res.status,200);
    assert.deepEqual((await res.json()).messages,[expected]);
  }
  assert.ok(env.checkpoints>=initial+5);
});

test('open rooms retain their old journal across a deployment while fresh rooms use compact input',async t=>{
  const {db,env,enter,poll}=await service(t);
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  const rooms=[];
  for (const codec of [1,2]) {
    const [host]=await enter({create:true,capacity:2}),{code}=host;
    // Before the first join, lobby records for both formats are identical.
    if (codec===1) db.prepare('UPDATE duel_rooms SET state=replace(state,?,?) WHERE code=?')
      .run('"codec":2','"codec":1','v2/'+code);
    const [guest]=await enter({code});
    for(const peer of [host,guest])await poll(peer,{type:'loaded'},{type:'ready',value:true});
    rooms.push({codec,host,guest});
  }
  now+=3100;
  for(const room of rooms){
    const start=await poll(room.host);
    assert.equal(start.phase,'play');
    room.round=start.round;
  }
  for(let seq=1;seq<=13;seq++) {
    now+=43;
    for (const {codec,host,guest,round} of rooms) {
      const m={type:'input',round,seq,forward:.25,right:0,yaw:0,pitch:0,weapon:0,pulses:[]};
      const reply=await poll(host,m);
      assert.equal(reply.phase,'play');
      const lines=env.lastAppend.state.trimEnd().split('\n');
      assert.equal(JSON.parse(lines[0]).codec,codec);
      const action=JSON.parse(lines.at(-1));
      assert.equal(Array.isArray(action),codec===2);
      if(codec===1)assert.equal(action.actions[0].seq,seq);
      assert.equal((await poll(guest)).phase,'play');
    }
  }
  assert.ok(env.checkpoints>=10);
});
