'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,layout,TICK_RATE,WEAPONS}=require('../server/duel');
const checkpoint=require('../server/checkpoint');
const wire=require('../src/arena/wire');
const world=require('../dist/arena/world.json');

const {supplies,walker,cx,cz}=layout(world);
const shield=supplies.find(s=>s.kind==='shield'),ammo=supplies.find(s=>s.kind==='ammo');
const full=WEAPONS.map(gun=>gun.mag),delay=22*TICK_RATE,fresh=[0,-1,0];
const place=(game,id,s,extra={})=>Object.assign(game.peek()[id],{
  x:s.x,y:s.y+world.eye,z:s.z,vx:0,vy:0,vz:0,...extra
});
const status=(game,site)=>game.snapshot().supplies[site.id];

test('campus supply sites are paired, clear of obstacles and indexed by their snapshot slot',()=>{
  const rows=createDuel(world).snapshot().supplies;
  for (const kind of ['shield','ammo']) assert.ok(supplies.some(s=>s.kind===kind));
  assert.equal(rows.length,supplies.length);
  for (const [id,s] of supplies.entries()) {
    assert.equal(s.id,id);
    assert.deepEqual(rows[id],fresh);
    assert.equal(s.y,walker.floor([s.x,s.z]));
    assert.ok(walker.clear([s.x,s.z])>=2.4);
    assert.ok(supplies.some(t=>t!==s && t.kind===s.kind && t.x+s.x===2*cx && t.z+s.z===2*cz));
  }
});

test('shield pickup restores at most 40 health, caps at 100 and leaves equipment untouched',()=>{
  for (const hp of [1,60,94,100]) {
    const game=createDuel(world);
    place(game,0,shield,{hp,ammo:3,grenades:0});
    game.step();
    const p=game.peek()[0],amount=Math.min(40,100-hp);
    assert.deepEqual([p.hp,p.ammo,p.grenades,p.points],[hp+amount,3,0,0]);
    assert.deepEqual(status(game,shield),amount?[1+delay,0,amount]:fresh);
  }
});

test('ammo restores active and holstered magazines once and cancels a partial reload',()=>{
  for (const [weapon,gun] of WEAPONS.entries()) {
    const game=createDuel(world);
    const mags=full.map((capacity,i)=>capacity-i-1);
    // Active ammunition lives on the player. Its saved slot can be stale.
    mags[weapon]=gun.mag;
    const amount=mags.reduce((sum,n,i)=>sum+full[i]-n,0)+gun.mag-2;
    place(game,1,ammo,{weapon,mags,ammo:2,reload:10,hp:25,grenades:0});
    game.step();
    const p=game.peek()[1];
    assert.deepEqual(p.mags,full);
    assert.deepEqual([p.weapon,p.ammo,p.reload,p.hp,p.grenades],[weapon,gun.mag,0,25,0]);
    assert.deepEqual(status(game,ammo),[1+delay,1,amount]);
    const next=(weapon+1)%full.length;
    game.step([null,{weapon:next}]);
    assert.equal(game.peek()[1].ammo,full[next]);
  }
  const game=createDuel(world);
  const p=place(game,0,ammo,{grenades:0});
  p.mags[p.weapon]=0;
  game.step();
  assert.deepEqual(status(game,ammo),fresh);
  game.peek()[0].mags[2]--;
  game.step();
  assert.deepEqual(status(game,ammo),[2+delay,0,1]);
});

test('both cases require a live, grounded player in reach, using feet even when crouched',()=>{
  for (const s of [shield,ammo]) {
    for (const invalid of [{hp:0},{away:true},{respawn:5},{protection:2},{x:s.x+5.31},
      {y:s.y+world.eye+2.1},{grounded:false,y:s.y+world.eye+1}]) {
      const game=createDuel(world);
      place(game,0,s,{hp:50,ammo:1,...invalid});
      game.step();
      assert.deepEqual(status(game,s),fresh,s.kind+' '+JSON.stringify(invalid));
    }
    const game=createDuel(world);
    place(game,0,s,{x:s.x+5.29,y:s.y+world.eye-3.25,crouch:1,hp:50,ammo:1});
    game.step([{duck:true}]);
    assert.equal(status(game,s)[1],0);
  }
});

test('one award goes to the nearest eligible player, with a stable seat order for a tie',()=>{
  for (const [distance,winner] of [[4.8,6],[4,1]]) {
    const game=createDuel(world,null,[1,4,6],'teams');
    place(game,1,shield,{x:shield.x-distance,hp:30});
    place(game,4,shield); // Full health cannot block a teammate or rival.
    place(game,6,shield,{x:shield.x+4,hp:30});
    game.step();
    assert.deepEqual(status(game,shield),[1+delay,winner,40]);
    assert.equal(game.peek()[winner].hp,70);
    assert.equal(game.peek()[winner===1?6:1].hp,30);
    assert.equal(game.peek()[4].hp,100);
    assert.deepEqual(game.snapshot().teamScores,[0,0]);
  }
});

test('damage resolves before pickups and a lethal hit leaves the shield available',()=>{
  for (const hp of [1,75]) {
    const game=createDuel(world);
    place(game,0,shield,{z:shield.z+12});
    place(game,1,shield,{hp});
    game.step([{yaw:0,pitch:0,fire:true}]);
    const p=game.peek()[1],hit=game.snapshot().events.find(e=>e.hits?.length);
    assert.equal(hit.hits[0][0],1);
    if (hp===1) {
      assert.equal(p.hp,0);
      assert.ok(p.respawn);
      assert.deepEqual(status(game,shield),fresh);
    } else {
      assert.equal(p.hp,hp-hit.hits[0][1]+40);
      assert.deepEqual(status(game,shield),[1+delay,1,40]);
    }
  }
});

test('cooldowns survive compact packets and a checkpoint and reopen exactly 22 seconds later',()=>{
  const game=createDuel(world);
  place(game,0,shield,{hp:10});
  place(game,1,ammo,{ammo:5});
  game.step();
  const snapshot=game.snapshot();
  const packet=wire.pack({peers:[],match:snapshot});
  assert.deepEqual(wire.expand(JSON.parse(JSON.stringify(packet))).match.supplies,snapshot.supplies);
  const saved=checkpoint.pack({base:1,seats:[],match:game.checkpoint()});
  const copy=createDuel(world,checkpoint.unpack(JSON.parse(JSON.stringify(saved))).match);
  copy.peek()[1].ammo--;
  for (let i=1;i<delay;i++) copy.step();
  assert.deepEqual(copy.snapshot().supplies,snapshot.supplies);
  assert.equal(copy.peek()[0].hp,50);
  assert.equal(copy.peek()[1].ammo,full[0]-1);
  copy.step();
  assert.deepEqual(status(copy,shield),[1+2*delay,0,40]);
  assert.deepEqual(status(copy,ammo),[1+2*delay,1,1]);
  assert.equal(copy.peek()[0].hp,90);
  assert.equal(copy.peek()[1].ammo,full[0]);
  assert.deepEqual(game.snapshot().supplies,snapshot.supplies);
});
