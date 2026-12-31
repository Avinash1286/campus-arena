'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const {Room,VERSION,wire}=require('../server/rooms');
const {layout,WEAPONS}=require('../server/duel');
const world=require('../dist/arena/world.json');
const {approach}=require('./approach');

const loaded={type:'loaded'},ready={type:'ready',value:true};
const toss=(extra={})=>({type:'throw',round:1,life:0,yaw:1,pitch:.35,third:true,...extra});
const invalid=[{round:'1'},{life:undefined},{life:'0'},{life:0.1},{life:-1},{life:null},
  {pitch:'0'},{pitch:1.6},{yaw:-4.1},{yaw:NaN},{pitch:Infinity}];

function local(count) {
  const room=new Room('ABCDEFGH',world,0,count);
  const packets=[];
  for (let id=0;id<count;id++) {
    const joined=room.enter(data=>packets[id]=wire.expand(data),'',null,0);
    joined.seat.compact=id===0;
    room.command(id,loaded,0);
  }
  for (let id=0;id<count;id++) room.command(id,ready,0);
  room.command(0,toss(),0);
  room.advance(3000);
  assert.equal(room.phase,'play');
  return {room,packets};
}

test('Node passes only a live seat and its validated aim to throwFrom',()=>{
  const {room}=local(3);
  const calls=[];
  room.match.throwFrom=(id,aim)=>calls.push([id,aim]);
  const send=extra=>room.command(0,toss(extra),3000);
  const p=room.match.peek()[0];
  assert.equal(p.grenades,1);
  for (const bad of [...invalid,{round:2},{life:1}]) send(bad);
  for (const [key,value] of [['hp',0],['respawn',10],['away',true],['grenades',0]]) {
    const old=p[key];
    p[key]=value;
    send();
    p[key]=old;
  }
  room.disconnect(0,3000);
  assert.equal(room.phase,'play');
  send();
  const returned=room.enter(()=>{},'',room.seats[0].token,3000);
  assert.ok(returned.restored);
  send();
  assert.deepEqual(calls,[]);
  room.command(0,loaded,3000);
  send({id:2,by:1,x:500,z:-10,y:80,velocity:[0,100,0],fuse:0});
  assert.deepEqual(calls,[[0,toss()]]);
});

test('Node spends one grenade in both snapshots and an ammo case only restocks firearms',()=>{
  const {room,packets}=local(2);
  // Retried motion packets must never activate a one-shot command.
  room.command(1,{type:'input',round:1,seq:1,yaw:0,pitch:0,forward:0,right:0,throw:true,grenades:0},3000);
  room.advance(3017);
  assert.deepEqual(room.match.snapshot().grenades,[]);
  for (let i=0;i<2;i++) room.command(0,toss({id:1,x:9999}),3017);
  room.broadcast(3017);
  assert.deepEqual(packets.map(packet=>packet.ack),[0,1]);
  for (const packet of packets) {
    assert.deepEqual(packet.match.players.map(p=>p.grenades),[0,1]);
    assert.equal(packet.match.grenades.length,1);
  }
  const ammo=layout(world).spawns.area(packets[0].match.area).supplies.find(s=>s.kind==='ammo');
  Object.assign(room.match.peek()[0],{x:ammo.x,z:ammo.z,y:ammo.y+world.eye,ammo:3});
  room.advance(3034);
  const p=room.match.peek()[0];
  assert.equal(p.ammo,WEAPONS[0].mag);
  assert.equal(p.grenades,0);
  room.command(0,toss(),3034);
  assert.equal(room.match.snapshot().grenades.length,1);
});

async function hosted(t) {
  const {default:worker}=await import('../server/cloud-worker.js');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for (const {tag} of require('../drizzle/meta/_journal.json').entries)
    db.exec(readFileSync(path.join(__dirname,'../drizzle',tag+'.sql'),'utf8'));
  const DB={prepare(sql) {
    const q=db.prepare(sql);
    return {bind:(...args)=>({first:()=>q.get(...args),run:()=>({meta:q.run(...args)})})};
  }};
  async function post({code,token},...messages) {
    const response=await worker.fetch(new Request('https://example.test/api/duel',{
      method:'POST',body:JSON.stringify({code,token,messages})
    }),{DB});
    assert.equal(response.status,200);
    return (await response.json()).messages.map(wire.expand);
  }
  const enter=options=>post({},{type:'enter',version:VERSION,...options});
  const send=async (seat,...actions)=>(await post(seat,...actions)).at(-1);
  return {enter,send};
}

test('Worker rejects stale throws across death, a checkpoint, a pause and a rotated token',async t=>{
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(crypto,'getRandomValues',bytes=>bytes.fill(7));
  const {enter,send}=await hosted(t);
  const [a]=await enter({create:true,capacity:2});
  const [b]=await enter({code:a.code,compact:true});
  await send(a,loaded,ready);
  await send(b,loaded,ready,toss());
  now+=3000;
  const start=await send(a);
  assert.deepEqual(start.match.players.map(p=>p.grenades),[1,1]);
  for (const bad of invalid) assert.equal((await send(b,toss(bad))).type,'error');

  // Find a clear path to tag the second player. The next life number
  // becomes visible when tagged, before the new body can act.
  const lane=await approach(start,a,b,send,ms=>now+=ms);
  let state;
  for (let seq=lane.seq;seq<lane.seq+12;seq++) {
    await send(a,{...lane.shot,seq});
    now+=75;
    state=await send(b);
    if (state.match.players[1].respawn) break;
  }
  assert.ok(state.match.players[1].respawn);
  assert.equal(state.match.players[1].deaths,1);
  const fresh=toss({life:1});
  assert.deepEqual((await send(b,fresh)).match.grenades,[]);
  for (let i=0;i<3;i++) { now+=1000;await send(a); }
  const stale=await send(b,toss());
  assert.equal(stale.match.players[1].respawn,0);
  assert.equal(stale.match.players[1].grenades,1);
  assert.deepEqual(stale.match.grenades,[]);
  const thrown=await send(b,{...fresh,id:0,x:1e7,y:1e7,z:1e7,by:0,fuse:0},fresh);
  assert.deepEqual(thrown.match.players.map(p=>p.grenades),[1,0]);
  assert.equal(thrown.match.grenades.length,1);
  const [projectile]=thrown.match.grenades,owner=thrown.match.players[1];
  assert.equal(projectile.by,1);
  assert.ok(projectile.fuse>0);
  for (const axis of ['x','y','z']) assert.ok(Math.abs(projectile[axis]-owner[axis])<.001);
  assert.deepEqual((await send(a)).match.grenades,thrown.match.grenades);
  now+=120;
  const saved=await send(a);
  assert.equal(saved.match.grenades.length,1);
  const [back,paused]=await enter({code:a.code,token:b.token,compact:true});
  assert.equal(paused.phase,'paused');
  assert.notEqual(back.token,b.token);
  assert.deepEqual(paused.match.grenades,saved.match.grenades);
  assert.equal((await send(b,fresh)).type,'error');
  assert.equal((await send(a,toss())).match.players[0].grenades,1);
  const countdown=await send(back,loaded);
  assert.equal(countdown.round,2);
  assert.equal(countdown.match.players[1].grenades,0);
  now+=3000;
  assert.equal((await send(a)).phase,'play');
  assert.deepEqual((await send(a,toss())).match.players.map(p=>p.grenades),[1,0]);
  const next=await send(a,toss({round:2}));
  assert.deepEqual(next.match.players.map(p=>p.grenades),[0,0]);
});
