'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,layout,freshArms,WEAPONS,TICK_RATE}=require('../server/duel.js');
const {Room}=require('../server/rooms.js');
const prediction=require('../src/arena/predict.js');
const world=require('../dist/arena/world.json');
const ms=1000/TICK_RATE;

test('replaying a five-tick sprint resolves contact against the latest opponents only',()=>{
  const model=prediction.create(world,1),match=createDuel(world).snapshot();
  const {walker,cx,cz}=layout(world),y=walker.floor([cx,cz])+world.eye;
  const [other,me]=match.players;
  Object.assign(other,{x:cx,z:cz,y});
  Object.assign(me,{x:cx,z:cz+3.58,y,yaw:0,vz:-46});
  const original=structuredClone(match);
  model.update({round:1,match,ack:0},0);
  for(let i=0;i<5;i++)model.step({forward:1,sprint:true,yaw:0});
  const predicted=model.mine;
  assert.equal(predicted.z,me.z);
  model.update({round:1,match,ack:0},5*ms);
  assert.deepEqual(model.mine,predicted);
  assert.equal(model.sample(5*ms,ms,1,0,0).error,0);
  assert.deepEqual(match,original);

  // A new snapshot clears the path. Neither the old opponent position nor
  // our own authoritative pose should block any of the five inputs.
  const open={...match,tick:1,players:[{...other,x:cx+20},me]};
  model.update({round:1,match:open,ack:0},6*ms);
  assert.ok(Math.abs(model.mine.z-(me.z-5*46/TICK_RATE))<1e-8);
});

for(const held of [false,true])test('carbine cadence survives 0–2 ticks of jitter each way with '+
  (held?'a held trigger':'twenty taps'),()=>{
  const room=new Room('ABCDEFGH',world,0),model=prediction.create(world,0);
  const inbound=[],outbound=[],fired=[],accepted=[];
  let tick=-1,seed=2;
  function schedule(packets,packet){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    const at=tick+Math.floor(seed/2**32*3);
    (packets[at]??=[]).push(packet);
  }
  for(const i of [0,1]){
    room.enter(msg=>{
      if(i===0 && msg.phase==='play' && tick>=0)schedule(inbound,msg);
    },'Player '+i,null,0);
    room.command(i,{type:'loaded'},0);
    room.command(i,{type:'ready',value:true},0);
  }
  room.advance(3000);
  model.update({...room.state(3000),ack:0},3000);
  const {interval,mag}=WEAPONS[0],duration=20*interval;
  for(tick=0;tick<duration+20;tick++){
    const now=3000+(tick+1)*ms;
    const fire=tick<duration && (held || tick%interval===0);
    const step=model.step({forward:0,right:0,yaw:1.1,pitch:.8,weapon:0,fire});
    if(step.fired)fired.push(tick);
    schedule(outbound,step.cmd);
    for(const cmd of outbound[tick]||[])room.command(0,cmd,now);
    room.advance(now);
    if(room.match.peek()[0].shots>accepted.length)accepted.push(tick);
    for(const msg of inbound[tick]||[])model.update(msg,now);
    assert.equal(model.mine.shots,fired.length);
  }
  assert.deepEqual(fired,Array.from({length:20},(_,i)=>i*interval));
  assert.equal(accepted.length,20);
  assert.ok(accepted.slice(1).every((t,i)=>t-accepted[i]>=interval));
  assert.equal(room.match.peek()[0].ammo,mag-20);
  assert.equal(model.mine.ammo,mag-20);
});

for(const timer of ['reload','equip'])test('prediction respects initial cooldown and a corrected '+timer+' timer',()=>{
  const model=prediction.create(world,0),match=createDuel(world).snapshot();
  const trigger={fire:true,yaw:0,pitch:0,weapon:0};
  match.players[0].cooldown=2;
  model.update({round:1,match,ack:0},0);
  assert.deepEqual(model.step(trigger).cmd.pulses,[]);
  const shot=model.step(trigger);
  assert.equal(shot.fired,true);
  const ack=shot.cmd.seq,interval=WEAPONS[0].interval;
  const player={...shot.p,[timer]:interval+1};
  model.update({round:1,match:{...match,tick:ack,players:[player,match.players[1]]},ack},ack*ms);
  for(let i=0;i<interval;i++)assert.deepEqual(model.step(trigger).cmd.pulses,[]);
  assert.equal(model.step(trigger).fired,true);
});

test('a delayed Swift snapshot cannot refill a spent magazine during automatic reload',()=>{
  const model=prediction.create(world,0),game=createDuel(world);
  const {mag,interval,reload}=WEAPONS[1],empty=1+(mag-1)*interval;
  const trigger={weapon:1,yaw:0,pitch:.56,fire:true};
  Object.assign(game.peek()[0],freshArms(1));
  model.update({round:1,match:game.snapshot(),ack:0},0);
  // Two rounds and a short strafe fall outside the movement replay window.
  // Both rounds still count toward the empty magazine.
  const ack=empty-41;
  for (let tick=1;tick<=empty;tick++) {
    const right=tick>ack && tick<=empty-36 ? 1 : 0;
    const {cmd}=model.step({...trigger,right});
    if (tick<=ack) game.step([cmd]);
  }
  const match=game.snapshot();
  model.update({round:1,match,ack},empty*ms);
  assert.equal(model.sample(empty*ms,ms,1,0,.56).queued,36);
  assert.equal(model.mine.x,match.players[0].x);
  assert.equal(model.mine.shots,mag);
  assert.equal(model.mine.ammo,0);
  assert.equal(model.mine.reload,reload);
  for (let tick=1;tick<=reload;tick++) {
    const {cmd,fired}=model.step(trigger);
    assert.equal(fired,tick===reload);
    assert.ok(cmd.pulses.every(([seq])=>cmd.seq-seq<=36));
    assert.equal(cmd.seenEvent,match.events.at(-1).id);
  }
});

test('practice replays held controls without treating every tick as a shot',()=>{
  const model=prediction.create(world,0,true),match=createDuel(world).snapshot();
  model.update({round:1,match,ack:0},0);
  for(let i=0;i<WEAPONS[0].interval;i++)model.step({fire:true});
  model.update({round:1,match,ack:0},ms);
  assert.equal(model.mine.shots,1);
  assert.equal(model.step({fire:true}).fired,true);
});
