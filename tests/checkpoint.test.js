'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pack,unpack,packCommand,unpackCommand}=require('../server/checkpoint');
const {Room,inputOf}=require('../server/rooms');
const {createDuel,REWIND,TICK_RATE}=require('../server/duel');
const world=require('../dist/arena/world.json');

const start=1_750_000_000_000,connected=()=>{};
function playing(mode='solo') {
  const room=new Room('ABCDEFGH',world,start,8,mode);
  room.polling=true;
  for (let i=0;i<8;i++) {
    const {seat}=room.enter(connected,i?'Guest '+i:'आकाश 🌠',null,start);
    seat.compact=true;
    seat.credit=9.08;
  }
  for (let i=0;i<8;i++) {
    room.command(i,{type:'loaded'},start);
    room.command(i,{type:'ready',value:true},start);
  }
  room.advance(start+3000);
  assert.equal(room.phase,'play');
  return room;
}
function snapshot(room) {
  const {capacity,mode,round,phase,deadline,activity,seats,match}=room;
  return {capacity,mode,round,phase,deadline,activity,at:activity,
    lastTick:Math.floor(activity*TICK_RATE/1000),base:123,
    seats:seats.map(s=>s && {...s,send:!!s.send}),match:match?.checkpoint() ?? null};
}
function roundTrip(full) {
  const before=structuredClone(full);
  const packed=pack(full);
  assert.notEqual(packed,full);
  assert.deepEqual(full,before);
  const text=JSON.stringify(packed);
  assert.ok(text.startsWith('{"base":'+full.base+','));
  for (const s of full.seats) {
    if (s?.token) assert.ok(text.includes(s.token));
    if (s?.rejoin) assert.ok(text.includes(s.rejoin.token));
  }
  const stored=JSON.parse(text),copy=structuredClone(stored);
  const restored=unpack(stored);
  assert.deepEqual(stored,copy);
  assert.deepEqual(restored,before);
  return restored;
}
function resume(room) {
  const saved=roundTrip(snapshot(room));
  const live=Object.assign(new Room(room.code,world,saved.at),saved);
  live.polling=true;
  if (live.match) live.match=createDuel(world,saved.match);
  for (const s of live.seats) if (s) s.send=s.send?connected:null;
  return live;
}

test('legacy JSON, open seats, disconnected players and retry credentials survive a checkpoint',()=>{
  const lobby=new Room('ABCDEFGH',world,start);
  lobby.enter(connected,'आकाश 🌠',null,start);
  const legacy=JSON.parse(JSON.stringify(snapshot(lobby)));
  assert.deepEqual(unpack(structuredClone(legacy)),legacy);
  assert.deepEqual(roundTrip(legacy),legacy);
  const room=playing('flags'),token=room.seats[0].token;
  room.remove(2,start+3001);
  room.disconnect(0,start+3002);
  const copy=resume(room);
  assert.equal(copy.seats[2],null);
  assert.equal(copy.match.peek()[2],null);
  assert.equal(copy.match.peek()[0].away,true);
  const {seat,restored}=copy.enter(connected,'',token,start+3050);
  assert.ok(restored);
  assert.equal(seat.name,'आकाश 🌠');
  assert.notEqual(seat.token,token);
  seat.compact=true;
  seat.rejoin={token,id:crypto.randomUUID(),until:start+23050};
  const retry=resume(copy);
  assert.deepEqual(retry.seats[0].rejoin,seat.rejoin);
  retry.command(0,{type:'loaded'},start+3070);
  assert.equal(retry.match.peek()[0].away,false);
});

test('sparse rows, nulls and optional fields keep their identity',()=>{
  const pose=[1,2,3,4,5];
  const partial=inputOf({seq:1,forward:0,right:0,pitch:0,yaw:0,viewTick:0,pulses:[]});
  assert.ok(!Object.hasOwn(partial,'weapon'));
  const full={base:1,seats:[null,,undefined,{name:'Nova 🌠',token:crypto.randomUUID(),
    actions:[,{seq:0,extra:false}],input:partial,ready:null,extra:{later:0}}],
    match:{players:[,,{x:.000000000123,extra:0},null],events:[,{id:0,critical:false}],
      flights:[null,,{by:0,extra:true}],feed:[,{id:1,at:12}],
      history:[[null,,pose],[null,,pose.slice()],,[null,,pose.slice()],[pose,pose],[pose],[],[]]}};
  roundTrip(full);
});

test('a full idle lobby saves repeated poses once and restores independent rewind rows',()=>{
  const room=playing();
  for (let i=0;i<8;i++) room.command(i,{type:'input',round:1,seq:1,weapon:0,forward:0,
    right:0,pitch:0,yaw:0,viewTick:0,pulses:[]},start+3000);
  for (let i=1;i<=REWIND;i++) room.advance(start+3000+1000*i/TICK_RATE);
  const state=snapshot(room);
  const {history}=roundTrip(state).match;
  assert.equal(history.length,REWIND+1);
  assert.notEqual(history[1],history[0]);
  assert.notEqual(history[1][0],history[0][0]);
  assert.ok(Buffer.byteLength(JSON.stringify(pack(state)))<.45*Buffer.byteLength(JSON.stringify(state)));
});

for (const mode of ['solo','teams']) test(mode+' restores a 21-tick rewind hit and subsequent tags on campus',()=>{
  const room=playing(mode);
  // Isolate one lane from changing room formations and bystander cover.
  room.match=createDuel(world,null,[0,1,2,3,4,5,6,7],mode);
  const game=room.match;
  game.step();
  // The rival leaves the sight line before a shot aimed at the displayed pose.
  // Other players fire upward, keeping a mix of projectiles and queued actions.
  const controls=tick=>game.peek().map((p,i)=>{
    if (i===0) return {aim:true,fire:tick===35,viewTick:14};
    if (i===1) return {right:tick>=22?1:0};
    return {fire:tick>=25,pitch:1.09,weapon:i===2?2:1};
  });
  for (let tick=2;tick<=35;tick++) game.step(controls(tick));
  const players=game.peek();
  assert.ok(Math.abs(players[0].x-players[1].x)>2);
  assert.ok(game.checkpoint().flights.some(r=>r.by===0 && r.lag===21));
  const now=start+3600;
  room.command(3,{type:'input',round:1,seq:4,forward:.125,right:.375,yaw:Math.PI/6,pitch:1,
    weapon:1,viewTick:14,pulses:[[1,1,0,1,10,1],[3,9,1.2,.875,13,1]],seenEvent:7},now);
  assert.equal(room.seats[3].actions.length,2);
  const restored=resume(room);
  assert.equal(restored.seats[3].input.seenEvent,7);
  const pointAndFire=()=>{
    const [me,rival]=game.peek();
    return {fire:true,aim:true,yaw:Math.atan2(rival.x-me.x,me.z-rival.z)};
  };
  for (let tick=36;tick<=96;tick++) {
    const at=now+(tick-35)*1000/TICK_RATE;
    const cmd=tick>=60 && {type:'input',seq:tick,round:1,forward:0,right:0,pitch:0,...pointAndFire()};
    for (const live of [room,restored]) {
      if (cmd) live.command(0,cmd,at);
      live.advance(at);
    }
    if (tick===39) assert.ok(game.peek()[1].hp<100);
    if (tick%6===0) assert.deepEqual(snapshot(restored),snapshot(room));
  }
  assert.equal(game.peek()[0].score,1);
  if (mode==='teams') assert.deepEqual(game.snapshot().teamScores,[1,0]);
  assert.ok(roundTrip(snapshot(room)).match.feed.length);
});

test('single input journal tuples preserve flags, optional fields and pulse order',()=>{
  const code='ABCDEFGH',token=crypto.randomUUID(),at=1_750_000_000_000;
  const names=['sprint','fire','reload','jump','duck','aim','third'];
  const flags=Object.fromEntries(names.map(k=>[k,false]));
  const base={type:'input',round:4,seq:37,yaw:-.172314564,pitch:.3,forward:-1,right:.039,...flags};
  for(let mask=0;mask<128;mask++){
    const m={...base};
    names.forEach((k,i)=>m[k]=!!(mask&(1<<i)));
    if(mask&1)m.weapon=0;
    if(mask&2)m.viewTick=0;
    if(mask&4)m.pulses=mask&8 ? [[23,7,-.333,1.21,39,4],[26,3,1.22,0,41,0]] : [];
    if(mask&16)m.seenEvent=213;
    if(mask&32)m.life=mask%3;
    const command={code,token,actions:[m],at};
    const row=packCommand(command);
    assert.ok(Array.isArray(row));
    assert.deepEqual(unpackCommand(JSON.parse(JSON.stringify(row)),code),command);
  }
  const ready={type:'ready',value:false};
  for(const command of [{code,enter:true,at},...[[],[ready],[base,ready],[{type:'leave'}]].map(actions=>({code,token,actions,at}))]){
    assert.equal(packCommand(command),command);
    assert.equal(unpackCommand(command,code),command);
  }
});
