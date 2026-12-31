'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const game=require('../server/duel');
const nav=require('../src/arena/navigation');
const {trace,camera}=require('../src/arena/movement');
const campus=require('../dist/arena/world.json');
const {walker,cx,cz,spawns:{nav:grid}}=game.layout(campus);
const seats=[0,1,2,3,4,5,6,7];
const hunt=seed=>game.createDuel(campus,null,seats,'teams',[3],seed,{hunt:true});
const distance=(p,q)=>Math.hypot(p.x-q.x,p.z-q.z);

function hidden(p,q) {
  const view=camera(walker,campus,p,true);
  for(const from of [p,view]) {
    const x=q.x-from.x,z=q.z-from.z;
    for(const y of [q.y,q.y-3,q.y+1]) {
      const d=Math.hypot(x,y-from.y,z);
      assert.ok(trace(walker,campus,from,[x/d,(y-from.y)/d,z/d],d)<d-.05,'visible on arrival');
    }
  }
}

test('Hunt uses varied, connected campus sites with hidden starts and open exits',()=>{
  const starts=new Set();
  for(let i=0;i<32;i++) {
    const seed=Math.imul(i,2654435761)>>>0;
    const m=hunt(seed).snapshot();
    const [hunter,...bots]=m.players;
    starts.add(hunter.x+','+hunter.z);
    assert.equal(m.hunt,true);
    assert.equal(m.mode,'teams');
    assert.equal(hunter.weapon,3);
    assert.deepEqual(m.players.map(p=>p.team),[0,1,1,1,1,1,1,1]);
    const field=nav.distances(grid,hunter);
    const sites=[...m.players,...m.huntSupplies];
    for(const [i,p] of sites.entries()) {
      assert.ok(field[nav.cell(grid,p)]<65535,'unreachable site');
      assert.ok(walker.clearAtLeast([p.x,p.z],1.5));
      for(const q of sites.slice(0,i))assert.ok(distance(p,q)>(i<8?140:16));
    }
    for(const p of m.players) {
      assert.ok(p.hp===100 && !p.respawn && p.grounded);
      for(let d=2;d<=14;d+=2) {
        assert.ok(walker.clearAtLeast([p.x+d*Math.sin(p.yaw),p.z-d*Math.cos(p.yaw)],.23));
      }
    }
    for(const bot of bots) {
      hidden(hunter,bot);
      hidden(bot,hunter);
    }
    const span=k=>Math.max(...bots.map(p=>p[k]))-Math.min(...bots.map(p=>p[k]));
    assert.ok(span('x')>460 && span('z')>300,'patrols should cover the campus');
    assert.equal(m.huntSupplies.length,8);
    assert.equal(m.supplies.length,m.huntSupplies.length);
    assert.deepEqual(new Set(m.huntSupplies.map(s=>s.kind)),new Set(['shield','ammo']));
  }
  assert.ok(starts.size>20);
  assert.deepEqual(hunt(7).snapshot(),hunt(7).snapshot());
});

test('the Hunt clock keeps running and scattered supplies work after restore',()=>{
  const saved=hunt(65537).checkpoint();
  saved.tick=game.ROUND-1;
  const match=game.createDuel(campus,saved);
  assert.deepEqual(match.snapshot().huntSupplies,saved.huntSupplies);
  for(const kind of ['shield','ammo']) {
    const s=saved.huntSupplies.find(s=>s.kind===kind);
    Object.assign(match.peek()[0],{x:s.x,y:s.y+campus.eye,z:s.z,hp:60,ammo:1});
    match.step();
    const m=match.snapshot();
    assert.equal(m.winner,null);
    assert.equal(m.ticksLeft,null);
    assert.equal(m.supplies[s.id][1],0);
    if(kind==='shield')assert.equal(m.players[0].hp,100);
    else assert.equal(m.players[0].ammo,game.WEAPONS[3].mag);
  }
  assert.equal(match.status().tick,game.ROUND+1);
});

// Put the shooter and target in a clear lane for a lethal exchange using
// normal aiming, projectile travel and hit registration.
function engage(match,id,fire=true,returnFire=false) {
  const commands=[];
  for(const seat of [0,id]) {
    const x=cx,z=cz+(seat?-10:10),yaw=seat?Math.PI:0;
    Object.assign(match.peek()[seat],{x,y:walker.floor([x,z])+campus.eye,z,yaw,ads:1,weapon:3});
    commands[seat]={yaw,pitch:0,aim:true,fire:seat?returnFire:fire};
  }
  match.step(commands);
}

test('Hunt only ends at the seventh elimination and no defeated guard returns',()=>{
  const match=hunt(94);
  for(let i=1;i<=7;i++) {
    engage(match,i);
    const m=match.snapshot();
    assert.equal(m.winner,i===7?0:null);
    assert.deepEqual(m.teamScores,[i,0]);
    assert.equal(m.players[0].score,i);
    for(const p of m.players.slice(1,i+1))assert.ok(p.respawn && p.hp===0 && p.deaths===1);
    assert.equal(match.throwFrom(i),false);
    for(let j=0;j<=game.RESPAWN;j++)match.step();
    if(i===7)assert.deepEqual(match.snapshot(),m);
  }
});

test('a lethal hit on the hunter ends the run even when the final guard falls on the same tick',()=>{
  for(const trade of [false,true]) {
    const match=hunt(96);
    if(trade)for(const p of match.peek().slice(2))Object.assign(p,{hp:0,respawn:1});
    engage(match,1,trade,true);
    const m=match.snapshot();
    assert.equal(m.winner,1);
    assert.equal(m.players[0].hp,0);
    assert.equal(m.players[1].hp,trade?0:100);
    match.step();
    assert.deepEqual(match.snapshot(),m);
  }
});

test('Hunt guards cannot hurt teammates and the normal teams format keeps its clock',()=>{
  const match=hunt(128);
  const input=[];
  for(const id of [1,2]) {
    const z=cz+(id===1?10:-10);
    Object.assign(match.peek()[id],{x:cx,y:walker.floor([cx,z])+campus.eye,z,yaw:0,weapon:3,ads:1});
  }
  input[1]={yaw:0,pitch:0,aim:true,fire:true};
  match.step(input);
  assert.equal(match.peek()[1].shots,1);
  assert.equal(match.peek()[2].hp,100);
  assert.deepEqual(match.snapshot().teamScores,[0,0]);
  const normal=game.createDuel(campus,null,seats,'teams',[],128).snapshot();
  assert.equal(normal.hunt,undefined);
  assert.equal(normal.huntSupplies,undefined);
  assert.equal(normal.ticksLeft,game.ROUND);
  assert.deepEqual(normal.players.map(p=>p.team),[0,1,0,1,0,1,0,1]);
});
