'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const game=require('../server/duel');
const {Room}=require('../server/rooms');
const {createDuel,layout,closest,sight,shotRay,REWIND,TICK_RATE,WEAPONS}=game;
const {camera,direction,GRAVITY}=require('../src/arena/movement');

const court={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
  places:[{name:'Basketball court',anchor:[0,0,0]}]};

test('the visible head stays inside the critical volume throughout a side-on stride',()=>{
  // Run the same bone transforms as WebGL, without requiring a graphics context.
  const source=readFileSync(require.resolve('../src/arena/models.js'),'utf8');
  const {character}=vm.runInNewContext(source+'\nArenaPose;',{ArenaGame:game});
  const players=createDuel(court).peek(),[shooter,rival]=players;
  const gait={total:0,weight:0,sprint:0};
  const fx={now:1000,elapsed:1000,steps:[null,gait],flashes:{}};
  for (const yaw of [-Math.PI/2,Math.PI/2]) {
    for (const [crouch,speed] of [[0,0],[0,28],[0,46],[1,0],[1,14]]) {
      Object.assign(rival,{yaw,crouch,y:shooter.y-3.25*crouch,sprint:speed===46,vx:Math.sin(yaw)*speed});
      gait.weight=Number(speed>0);
      gait.sprint=Number(rival.sprint);
      for (gait.total=0;gait.total<2;gait.total+=.25) {
        const head=character(rival,fx,1).body[2];
        const delta=[head[12]-shooter.x,head[13]-shooter.y,head[14]-shooter.z];
        const ray=delta.map(v=>v/Math.hypot(...delta));
        const hit=closest(court,shooter,ray,players,0);
        assert.ok(hit.id===1 && hit.critical,`yaw=${yaw}, crouch=${crouch}, speed=${speed}, stride=${gait.total}`);
      }
    }
  }
});

function shoulderShot(world,distance) {
  const duel=createDuel(world),players=duel.peek(),[shooter,rival]=players;
  const {walker}=layout(world);
  // Put the rival directly under the reticle, accounting for camera height.
  const level=camera(walker,world,shooter,true);
  rival.x=level.x;
  rival.z=shooter.z-distance;
  shooter.pitch=Math.atan2(rival.y-level.y,distance);
  const view=camera(walker,world,shooter,true);
  const reticle=closest(world,view,direction(view.yaw,view.pitch),players,0);
  assert.equal(reticle.id,1);
  assert.equal(reticle.critical,true);
  duel.step([{third:true,fire:true}]);
  for (let tick=0;tick<3;tick++) duel.step();
  return duel.snapshot();
}

test('a close third-person headshot converges before the full camera offset',()=>{
  for (const distance of [2,3,80]) {
    const {events,players}=shoulderShot(court,distance);
    assert.equal(players[1].hp,100-WEAPONS[0].critical,'distance '+distance);
    assert.equal(events.find(e=>e.end).critical,true);
  }
});

test('a clear shoulder view cannot fire through cover at the eyes',()=>{
  const wall={...court,boxes:[[0,30,1.5,.025,1,0]],cover:[20]};
  const {events,players}=shoulderShot(wall,80);
  const impact=events.find(e=>e.end);
  assert.equal(players[1].hp,100);
  assert.deepEqual(impact.hits,[]);
  assert.ok(Math.abs(impact.end[2]-30)<.063);
});

test('a rival between the camera and the shooter cannot make a round travel backwards',()=>{
  const players=createDuel(court).peek(),[shooter,rival]=players;
  const view=camera(layout(court).walker,court,shooter,true);
  Object.assign(rival,{x:view.x,y:view.y,z:shooter.z+4});
  assert.equal(closest(court,view,[0,0,-1],players,0).id,1);
  assert.ok(sight(court,shooter,true,players,0)[2]<0);
});

test('the angular spread of each pellet follows the actual sight line at any pitch',()=>{
  const p=createDuel(court).peek()[0];
  Object.assign(p,{shots:2,heat:.44,yaw:.3});
  function deflection(axis,k) {
    const ray=shotRay(p,axis,k);
    assert.ok(Math.abs(Math.hypot(...ray)-1)<1e-12);
    // Chord length measures angular deviation between two unit vectors.
    return Math.hypot(...ray.map((v,i)=>v-axis[i]));
  }
  for (const [weapon,gun] of WEAPONS.entries()) {
    p.weapon=weapon;
    for (let k=0;k<gun.pellets;k++) {
      const level=deflection(direction(p.yaw,0),k);
      if (gun.pellets===1 || k>0) assert.ok(level>0);
      for (const pitch of [-1.3,.8,1.3]) {
        // Convergence can also turn the eye ray away from the camera's yaw.
        const tilted=deflection(direction(p.yaw+.5,pitch),k);
        assert.ok(Math.abs(tilted-level)<1e-12,gun.name+' pellet '+k);
      }
    }
  }
});

test('recovered trigger pitches obey the same elevation limit as the player view',()=>{
  const room=new Room('ABCDEFGH',court,0);
  for (const id of [0,1]) {
    room.enter(()=>{},'Player '+id,null,0);
    room.command(id,{type:'loaded'},0);
    room.command(id,{type:'ready',value:true},0);
  }
  room.advance(3000);
  room.command(0,{type:'input',round:room.round,seq:2,weapon:0,yaw:0,pitch:1.5,
    forward:0,right:0,pulses:[[1,1,0,1.5,0,0]]},3000);
  room.advance(3000+1000/TICK_RATE);
  const {players,flights}=room.match.checkpoint();
  assert.equal(flights.length,1);
  const {vx,vy,vz}=flights[0];
  const pitch=Math.atan2(vy+GRAVITY/TICK_RATE,Math.hypot(vx,vz));
  assert.ok(Math.abs(pitch-players[0].pitch)<WEAPONS[0].spread);
});

test('damage falls off with distance and the final flight segment stops at maximum reach',()=>{
  const gun=WEAPONS[0];
  function damage(distance) {
    const duel=createDuel(court);
    duel.peek()[1].z=duel.peek()[0].z-distance;
    for (let i=0;i<8;i++) duel.step([{aim:true}]);
    // Compensate for drop so each unobstructed shot reaches the same head.
    const pitch=.5*Math.asin(GRAVITY*distance/gun.speed**2);
    duel.step([{fire:true,aim:true,pitch}]);
    for (let i=0;i<Math.ceil(distance*TICK_RATE/gun.speed)+1;i++) duel.step();
    return 100-duel.peek()[1].hp;
  }
  assert.equal(damage(gun.range),gun.critical);
  assert.equal(damage(1.5*gun.range),Math.round(gun.critical*.75));
  assert.equal(damage(1399),Math.round(gun.critical*.55));
  assert.equal(damage(1405),0);
});

test('rewound rivals continue moving while the projectile travels',()=>{
  function shoot(rewind) {
    const duel=createDuel(court),rival=duel.peek()[1];
    // The rival crosses the shot five ticks after the observed pose. Neither
    // the pose at trigger time nor the live pose intersects the round.
    Object.assign(rival,{x:2.5+28/TICK_RATE,z:-180,vx:-28});
    const move={right:1};
    duel.step([null,move]);
    const observed=duel.status().tick;
    for (let i=1;i<REWIND;i++) duel.step([null,move]);
    duel.step([{fire:true,viewTick:rewind ? observed : undefined},move]);
    for (let i=0;i<5;i++) {
      assert.equal(duel.peek()[1].hp,100);
      duel.step([null,move]);
    }
    return duel.peek()[1].hp;
  }
  assert.equal(shoot(true),100-WEAPONS[0].critical);
  assert.equal(shoot(false),100);
});

test('a travelling round meets a crossing player at the instant of contact, including rewind and replay',()=>{
  function crossing(x,sign,lag,world=court) {
    const d=createDuel(world,null,[0,1],'solo',[3]);
    const [shooter,rival]=d.peek();
    shooter.ads=1;
    // At the start of segment two the rival is 7 units ahead of the
    // round. Only about 0.10 of their 0.77-unit stride has elapsed at impact.
    Object.assign(rival,{x:x-sign*2*46/TICK_RATE,vx:sign*46,
      z:shooter.z-WEAPONS[3].speed/TICK_RATE-7});
    const move={forward:1,sprint:true,yaw:sign*Math.PI/2};
    for(let i=0;i<=lag;i++)d.step([{aim:true},move]);
    d.step([{aim:true,fire:true,viewTick:d.status().tick+1-lag},move]);
    const saved=d.checkpoint();
    assert.equal(saved.flights.length,1);
    const replay=createDuel(world,structuredClone(saved));
    d.step([null,move]);
    replay.step([null,move]);
    assert.deepEqual(replay.snapshot(),d.snapshot());
    return d.snapshot();
  }
  for(const lag of [0,1,REWIND]) {
    const leaving=crossing(.5,1,lag);
    assert.equal(leaving.players[1].hp,0);
    assert.equal(leaving.events.at(-1).critical,true);
    const entering=crossing(1.4,-1,lag);
    assert.equal(entering.players[1].hp,100);
  }
  // An intervening wall is still traced on the original world-space ray.
  const blocked=crossing(.5,1,0,{...court,boxes:[[0,-15,10,.01,1,0,20]]});
  assert.equal(blocked.players[1].hp,100);
  assert.deepEqual(blocked.events.at(-1).hits,[]);
  assert.equal(blocked.events.at(-1).end[2],-15);
});

test('a changing crouch keeps feet planted and moves the head with the eye line',()=>{
  const standing={x:0,z:0,y:10.7,crouch:0},crouching={...standing,y:10.7-.13*3.25,crouch:.13};
  const hit=(y,a,b)=>closest(court,{x:0,y,z:20},[0,0,-1],[b],-1,40,-1,[a],1/40);
  for(const [a,b] of [[standing,crouching],[crouching,standing]]) {
    assert.equal(hit(.72,a,b).id,0);
    assert.equal(hit(11.32,a,b).critical,true);
    assert.equal(hit(11.55,a,b).id,-1);
  }
});
