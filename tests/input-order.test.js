'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Room}=require('../server/rooms.js');
const {WEAPONS,freshArms,layout}=require('../server/duel.js');
const world=require('../dist/arena/world.json');

function play({crossCourt=false}={}) {
  const room=new Room('ABCDEFGH',world,0);
  for (const id of [0,1]) {
    room.enter(()=>{},'Player '+id,null,0);
    room.command(id,{type:'loaded'},0);
    room.command(id,{type:'ready',value:true},0);
  }
  if (crossCourt) {
    // Campus openings face cover. Put both players on a clear, level lane
    // before the first history sample so only the stored pulse aim can hit.
    const {cx,cz,walker}=layout(world);
    for (const [id,p] of room.match.peek().entries()) {
      const x=cx+(id?30:-30);
      Object.assign(p,{x,z:cz,y:walker.floor([x,cz])+world.eye,yaw:0,pitch:0});
    }
  }
  room.advance(3000);
  room.match.peek()[0].ammo=23;
  let now=3000;
  return {
    seat:room.seats[0],
    get player(){return room.match.peek()[0];},
    get target(){return room.match.peek()[1];},
    send(input){room.command(0,{type:'input',round:room.round,weapon:0,yaw:0,pitch:0,
      forward:0,right:0,pulses:[],...input},now);},
    tick(){room.advance(now+=1000/60);}
  };
}
const shot=[1,1,Math.PI/2,0,1,0], reload=[2,4,1.2,.3,2,0], jump=[1,2,0,0,1,0];

for (const order of ['normal','same tick','reordered']) {
  function deliver(game,first,second) {
    if (order!=='reordered') game.send(first);
    if (order==='normal') game.tick();
    game.send(second);
    if (order==='reordered') game.send(first);
    if (order!=='normal') game.tick();
    assert.equal(game.seat.ack,1);
    game.tick();
    assert.equal(game.seat.ack,2);
  }
  test(order+' delivery fires with the original aim before reloading',()=>{
    const game=play({crossCourt:true});
    deliver(game,{seq:1,fire:true,pulses:[shot]},
      {seq:2,yaw:1.2,pitch:.3,reload:true,pulses:[shot,reload]});
    game.tick();
    const {player,target}=game;
    assert.equal(player.shots,1);
    assert.equal(player.ammo,22);
    assert.equal(player.reload,WEAPONS[0].reload-1);
    assert.equal(player.yaw,1.2);
    assert.equal(target.hp,100-WEAPONS[0].critical);
  });
  test(order+' delivery fires the old weapon before switching',()=>{
    const game=play();
    deliver(game,{seq:1,fire:true,pulses:[shot]},{seq:2,weapon:1,pulses:[shot]});
    const {player}=game;
    assert.equal(player.shots,1);
    assert.equal(player.mags[0],22);
    assert.equal(player.weapon,1);
    assert.equal(player.ammo,WEAPONS[1].mag);
    assert.equal(player.equip,16);
  });
  test(order+' delivery jumps before ducking',()=>{
    const game=play();
    deliver(game,{seq:1,jump:true,pulses:[jump]},{seq:2,duck:true,pulses:[jump]});
    assert.ok(game.player.vy>0);
    assert.equal(game.player.grounded,false);
    assert.equal(game.player.duckHeld,true);
  });
}

test('a delayed shot waits for cooldown while movement and looking stay live',()=>{
  const game=play();
  game.player.cooldown=4;
  game.send({seq:2,forward:1,yaw:1.2,pulses:[shot,reload]});
  for (let n=0;n<3;n++) {
    game.tick();
    assert.equal(game.seat.ack,0);
    assert.equal(game.player.shots,0);
    assert.equal(game.player.reload,0);
    assert.equal(game.player.yaw,1.2);
    assert.ok(game.player.vx>0);
  }
  // A newer movement packet must not discard the pending reload.
  game.send({seq:3,yaw:-1});
  game.tick();
  assert.equal(game.player.shots,1);
  assert.equal(game.player.yaw,-1);
  assert.equal(game.seat.ack,1);
  game.tick();
  assert.equal(game.player.reload,WEAPONS[0].reload);
  assert.equal(game.seat.ack,3);
});

test('a recovered shot on each side of a switch respects equip time',()=>{
  const game=play();
  game.send({seq:18,weapon:1,pulses:[shot,[18,1,0,.7,1,1]]});
  game.tick();
  assert.equal(game.player.shots,1);
  assert.equal(game.player.weapon,0);
  for (let i=0;i<16;i++) {
    game.tick();
    assert.equal(game.player.weapon,1);
    assert.equal(game.player.shots,1);
    assert.ok(game.seat.ack<18);
  }
  game.tick();
  assert.equal(game.player.shots,2);
  assert.equal(game.player.mags[0],22);
  assert.equal(game.player.ammo,WEAPONS[1].mag-1);
  assert.equal(game.seat.ack,18);
});

test('all ten recovered trigger edges respect the fire interval and replay only once',()=>{
  const game=play(),interval=WEAPONS[1].interval;
  Object.assign(game.player,freshArms(1));
  const pulses=Array.from({length:10},(_,i)=>[1+i*interval,1,0,.8,0,1]);
  const last=pulses.at(-1)[0];
  for (let frame=0;frame<last+interval;frame++) {
    const seq=last+frame;
    game.send({seq,weapon:1,pulses:pulses.filter(([s])=>seq-s<=36)});
    game.tick();
    assert.equal(game.player.shots,Math.min(10,1+Math.floor(frame/interval)));
  }
  assert.equal(game.player.ammo,WEAPONS[1].mag-10);
  assert.equal(game.seat.ack,2*last+interval-1);
});

test('the last shot fits when recovered inputs span all 42 allowed intervals',()=>{
  const game=play();
  const pulses=Array.from({length:7},(_,i)=>[1+i*WEAPONS[0].interval,1,0,.8,0,0]);
  game.send({seq:43,pulses});
  game.tick();
  for (let seq=44;seq<=85;seq++) {
    game.send({seq});
    game.tick();
  }
  assert.equal(game.player.shots,7);
  assert.equal(game.seat.ack,85);
});

test('acknowledged input cannot be rewritten by a later packet',()=>{
  const game=play();
  game.send({seq:1});
  game.tick();
  game.send({seq:2,pulses:[shot]});
  game.tick();
  assert.equal(game.player.shots,0);
  assert.equal(game.seat.ack,2);
});

test('expired input cannot fire again after controls resume',()=>{
  const game=play();
  game.player.cooldown=25;
  game.send({seq:1,pulses:[shot]});
  for (let i=0;i<25;i++) game.tick();
  game.send({seq:2,pulses:[shot]});
  game.tick();
  assert.equal(game.player.shots,0);
  assert.equal(game.seat.ack,2);
});

test('a respawn discards pending actions and their retransmissions',()=>{
  const game=play();
  game.send({seq:2,pulses:[shot,reload]});
  game.player.respawn=1;
  game.tick();
  game.send({seq:3,pulses:[shot,reload]});
  game.tick();
  assert.equal(game.player.shots,0);
  assert.equal(game.player.reload,0);
  assert.equal(game.seat.ack,3);
});

test('jump and duck requested together still obey the crouch restriction',()=>{
  const game=play();
  game.send({seq:1,duck:true,pulses:[jump]});
  game.tick();
  assert.equal(game.player.grounded,true);
  assert.ok(game.player.crouch>0);
});

test('the new life keeps its exit heading until a fresh movement command arrives',()=>{
  const game=play();
  const stale={life:0,forward:1,yaw:-1.37,fire:true};
  game.send({...stale,seq:1});
  Object.assign(game.player,{hp:0,deaths:1,respawn:1});
  game.tick();
  const {x,z,yaw}=game.player;
  assert.ok(game.player.protection);
  for(let i=0;i<5;i++) {
    if(i===2)game.send({...stale,seq:2,pulses:[[2,1,-1.37,.2,1,0]]});
    game.tick();
    const p=game.player;
    assert.deepEqual([p.x,p.z,p.yaw,p.shots],[x,z,yaw,0]);
  }
  game.send({seq:3,life:1,forward:1,yaw:1.45});
  game.tick();
  assert.ok(game.player.vx>0);
  assert.equal(game.seat.ack,3);
});
