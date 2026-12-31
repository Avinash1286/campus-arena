'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Room,inputOf,wire}=require('../server/rooms.js');
const {WEAPONS,createDuel}=require('../server/duel.js');
const ArenaPrediction=require('../src/arena/predict.js');
const world=require('../dist/arena/world.json');
const bench=require('../tools/bench-arena.js');

function runRoom() {
  const room=new Room('ABCDEFGH',world,0,8);
  for(let i=0;i<2;i++)room.enter(()=>{},'Player '+i,null,0);
  for(let i=0;i<2;i++) {
    room.command(i,{type:'loaded'},0);
    room.command(i,{type:'ready',value:true},0);
  }
  room.advance(3001);
  assert.equal(room.phase,'play');
  return room;
}
const cmd={type:'input',round:1,seq:1,weapon:0,yaw:1.56,pitch:.2,forward:0,right:0,pulses:[]};

test('stale and replayed packets cannot amplify a single tap or replace its aim',()=>{
  const room=runRoom();
  // The tap must hit an unobstructed target. Use the fixed court fixture
  // instead of assuming that a live campus opening offers a clear shot.
  room.match=createDuel(world);
  const shot={...cmd,pulses:[[1,1,room.match.peek()[0].yaw,0,0,0]]};
  // The fresh movement packet arrives before the one that originated the shot.
  room.command(0,{...shot,seq:3},3002);
  room.command(0,shot,3003);
  for(let k=1;k<16;k++){
    const now=3003+17*k;
    room.command(0,{...shot,seq:3+k},now);
    room.advance(now);
  }
  const [p,t]=room.match.peek();
  assert.equal(p.ammo,WEAPONS[0].mag-1);
  assert.equal(p.shots,1);
  assert.equal(p.yaw,cmd.yaw);
  assert.equal(t.hp,100-WEAPONS[0].critical);
  assert.equal(room.seats[0].ack,18);
  for(const pulses of [[[2,1,0,0,0,0]],[[1,1,0,0,0,999]],Array(11).fill([1,1,0,0,0,0]),
    [[1,1,NaN,0,0,0]],[[1,1,0,0,-1,0]],[[1,1,0,0,0,0],[1,1,0,0,0,0]]])
    assert.equal(inputOf({...cmd,pulses}),null);
});

test('compact transport preserves player, objective and shot data without mutating checkpoints',()=>{
  const room=runRoom();
  room.match=createDuel(world,null,[0,1,2,3,4,5,6,7],'posts');
  room.seats=room.match.peek().map((p,i)=>({...room.seats[0],name:i===2?'Hina ⭐':'Player '+i}));
  for(let i=0;i<9;i++) room.match.step([{fire:i===0},null,{duck:true},{jump:i===0},{forward:1}]);
  const state=room.state(3200),raw=JSON.stringify(state);
  const packed=wire.pack(state),decoded=wire.expand(JSON.parse(JSON.stringify(packed)));
  assert.equal(JSON.stringify(state),raw);
  assert.ok(JSON.stringify(packed).length<raw.length*.5);
  assert.deepEqual(decoded.peers,state.peers);
  assert.deepEqual(decoded.match.objectives,state.match.objectives);
  assert.deepEqual(decoded.match.events,state.match.events);
  for(const [i,expected] of state.match.players.entries()) {
    const actual=decoded.match.players[i];
    for(const key of Object.keys(expected)) {
      if(typeof expected[key]==='number')assert.ok(Math.abs(actual[key]-expected[key])<.0021,key);
      else assert.deepEqual(actual[key],expected[key]);
    }
  }
});

test('local input responds before the first reply, with bounded corrections and pulse retention',()=>{
  const room=runRoom(),model=ArenaPrediction.create(world,0);
  const state=room.state(3001);model.update({...state,ack:0},0);
  const before=state.match.players[0].z;
  const control={...cmd,forward:1,fire:true,jump:true,yaw:0,pitch:0};
  const first=model.step(control);
  assert.equal(first.fired,true);
  assert.ok(first.p.z<before && first.p.vy>0);
  assert.equal(first.cmd.pulses.length,1);
  const next=model.step({...control,jump:false,fire:false});
  assert.equal(next.cmd.pulses[0][0],first.cmd.seq);
  const sample=model.sample(33,16,1,0,0);
  assert.equal(sample.queued,2);
  assert.equal(sample.me.ammo,23);
  for(let k=0;k<47;k++) {
    const {cmd:packet}=model.step({...cmd,fire:false});
    assert.ok(inputOf(packet));
  }
  assert.ok(model.sample(800,16,1,0,0).queued<=36);
});

test('eight delayed clients keep input, shots, room state and packet sizes in bounds',async()=>{
  const trace=await bench({players:8,delay:210,jitter:44,seconds:5});
  assert.deepEqual(trace.taps,trace.roundsFired);
  assert.ok(trace.updatesPerSecond>=8);
  assert.ok(trace.simulationErrorP95<4);
  assert.ok(trace.avgResponseBytes<2000);
});

test('eight simultaneous tags survive a delayed snapshot and acknowledgments stay per seat',()=>{
  const room=runRoom(),seats=Array.from({length:8},(_,i)=>i);
  room.match=createDuel(world,null,seats);
  const {freshArms}=require('../server/duel.js');
  for(const p of room.match.peek())Object.assign(p,freshArms(1),{ads:1});
  const listeners=seats.map(()=>[]);
  room.seats=seats.map(i=>({...room.seats[0],compact:true,send:msg=>listeners[i].push(msg)}));
  const first=ArenaPrediction.create(world,0);
  first.update({...room.state(3001),ack:0},0);
  for(let j=0;j<19;j++)
    room.match.step(room.match.peek().map(p=>({fire:true,aim:true,yaw:p.yaw,pitch:0})));
  room.broadcast(3320);
  const packet=wire.expand(listeners[0][0]);
  const {events,feed}=packet.match;
  assert.equal(feed.length,seats.length);
  assert.deepEqual(feed.map(e=>e.by),seats);
  assert.equal(events.filter(e=>!e.end).length,40);
  assert.equal(events.filter(e=>e.hits?.length).length,40);
  assert.ok(events.every((event,i)=>!i || events[i-1].id<event.id));
  first.update(packet,319);
  const ack=first.step({...cmd,fire:false}).cmd;
  assert.equal(ack.seenEvent,events.at(-1).id);
  room.command(0,ack,3321);
  room.command(1,{...cmd,seenEvent:events[60].id},3321);
  room.broadcast(3322);
  const state=room.state(3322);
  for(const [i,from] of [[0,80],[1,61],[2,0]]) {
    // Both the Node broadcast and the hosted single-seat pack preserve
    // the same suffix without truncating other seats or the shared journal.
    const hosted=wire.pack(state,room.seats[i].input?.seenEvent);
    for(const update of [hosted,listeners[i].at(-1)]) {
      const m=wire.expand(update).match;
      assert.deepEqual(m.events,events.slice(from));
      assert.deepEqual(m.feed,feed);
    }
  }
  assert.equal(room.match.checkpoint().events.length,80);
});
