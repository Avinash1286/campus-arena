'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {compileFunction}=require('node:vm');
const game=require('../server/duel');
const {Room}=require('../server/rooms');
const motion=require('../src/arena/movement');
const nav=require('../src/arena/navigation');
const campus=require('../dist/arena/world.json');
const {walker,spawns:{nav:grid}}=game.layout(campus);
const seats=[0,1,2,3,4,5,6,7];

function revive(match,ids) {
  for(const id of ids) {
    const p=match.peek()[id];
    p.hp=0;
    p.deaths++;
    p.respawn=1;
  }
  match.step();
}

function blocked(from,to,offset=0) {
  const x=to.x-from.x,y=to.y+offset-from.y,z=to.z-from.z,d=Math.hypot(x,y,z);
  return motion.trace(walker,campus,from,[x/d,y/d,z/d],d)<d-.05;
}

test('single returns and simultaneous waves stay out of enemy sight in all six modes',()=>{
  for(const {key} of game.rules.MODES)for(const seed of [4,731654,731686]) {
    const match=game.createDuel(campus,null,seats,key,[],seed);
    for(const returning of [[0],[1,3,5],seats]) {
      const before=match.snapshot().players;
      revive(match,returning);
      for(const i of returning) {
        const p=match.peek()[i],label=key+' '+seed+' seat '+i;
        assert.ok(p.grounded && walker.clearAtLeast([p.x,p.z],1.5),label);
        assert.ok(Math.hypot(p.x-before[i].x,p.z-before[i].z)>=36,label);
        for(const q of match.peek()) {
          if(q===p || (p.team>=0 && q.team===p.team))continue;
          assert.ok(Math.hypot(p.x-q.x,p.z-q.z)>=68,label+' too close');
          assert.ok(blocked(q,p) && blocked(q,p,-3) && blocked(q,p,1),label+' exposed');
          const camera=motion.camera(walker,campus,q,true);
          const x=p.x-camera.x,z=p.z-camera.z;
          if(x*Math.sin(q.yaw)-z*Math.cos(q.yaw)>.71*Math.hypot(x,z))
            assert.ok(blocked(camera,p) && blocked(camera,p,-3),label+' visible in shoulder view');
        }
      }
    }
  }
});

test('an open field still separates simultaneous returns when no cover exists',()=>{
  // Keep the connected grid, but remove every visual obstruction.
  const flat={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
    places:campus.places,spawnPlan:campus.spawnPlan};
  const match=game.createDuel(flat,null,seats,'solo',[],17);
  revive(match,seats);
  for(const [i,p] of match.peek().entries()) {
    assert.ok(p.hp>0 && p.protection===game.PROTECT);
    for(const q of match.peek().slice(0,i))assert.ok(Math.hypot(p.x-q.x,p.z-q.z)>=68);
  }
});

test('a duel requires a connected walk back to the action even when the opponent looks away',()=>{
  for(const seed of [7,19,92,170]) {
    const match=game.createDuel(campus,null,[0,1],'solo',[],seed);
    const rival=match.peek()[1];
    const routes=nav.distances(grid,rival),visited=new Set();
    for(let k=0;k<5;k++) {
      match.peek()[1].yaw=k*Math.PI/2;
      revive(match,[0]);
      const p=match.peek()[0],at=nav.cell(grid,p);
      assert.ok(routes[at]<65535 && routes[at]*grid.step>=116);
      assert.ok(blocked(rival,p) && blocked(rival,p,-3));
      assert.ok(!visited.has(at));
      visited.add(at);
    }
  }
});

test('practice and multiplayer use the same starts and covered returns for the same seed',async()=>{
  const factory=compileFunction(readFileSync(require.resolve('../src/arena/practice'),'utf8')+
    '\nreturn practiceChannel(loadWorld);',
    ['ArenaGame','ArenaMotion','ArenaRules','performance','setInterval','clearInterval','ArenaNavigation','loadWorld']);
  const code='TRAINING';
  for(const {key} of game.rules.MODES) {
    const room=new Room(code,campus,0,8,key);
    for(const i of seats)room.enter(()=>{},'Player '+i,null,0);
    for(const i of seats) {
      room.command(i,{type:'loaded'},0);
      room.command(i,{type:'ready',value:true},0);
    }
    let local;
    const api={...game,seedFor:(_,round)=>game.seedFor(code,round),
      createDuel(...args){return local=game.createDuel(...args);}};
    const practice=factory(api,motion,game.rules,{now:()=>0},()=>1,()=>{},nav,async()=>campus);
    practice.receive=()=>{};
    practice.open({mode:key});
    await practice.send({type:'loaded'});
    await practice.send({type:'setup',count:8,strength:1});
    await practice.send({type:'ready'});
    const poses=match=>match.peek().map(({x,y,z,yaw,team})=>[x,y,z,yaw,team]);
    assert.deepEqual(poses(local),poses(room.match),key+' opening');
    for(const ids of [[0],[1,2,4],seats]) {
      revive(local,ids);
      revive(room.match,ids);
      assert.deepEqual(poses(local),poses(room.match),key+' return');
    }
    practice.close();
  }
});
