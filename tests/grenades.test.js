'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const A=require('../server/duel');
const M=require('../src/arena/movement');
const flat={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
  places:[{name:'Basketball court',anchor:[0,0,0]}]};
const close=(a,b,tolerance=1e-7)=>assert.ok(Math.abs(a-b)<tolerance,a+' vs '+b);
const advance=(game,n)=>{for(let i=0;i<n;i++)game.step();};
const thrown=(x=0,y=10,z=4)=>({id:1,by:0,x,y,z,vx:0,vy:0,vz:-90,fuse:A.FRAG_FUSE,bounces:0});

test('launch spends once, inherits player velocity, removes protection and follows a 3D arc',()=>{
  const game=A.createDuel(flat),p=game.peek()[0];
  Object.assign(p,{vx:8,vz:-12,vy:7,protection:55});
  const aim={yaw:Math.PI/2,pitch:.21,life:0};
  assert.ok(game.throwFrom(0,aim));
  assert.equal(p.grenades,0);
  assert.equal(p.protection,0);
  assert.equal(game.throwFrom(0,aim),false);
  const origin=game.snapshot().grenades[0];
  assert.equal(origin.x,p.x);assert.equal(origin.z,p.z);
  close(origin.vx,8+Math.cos(.393)*90);
  close(origin.vy,7+Math.sin(.393)*90);close(origin.vz,-12);
  for(let i=1;i<=60;i++) {
    game.step();
    const g=game.snapshot().grenades[0],t=i/M.TICK_RATE;
    close(g.x,origin.x+t*origin.vx);
    close(g.z,origin.z+t*origin.vz);
    close(g.y,origin.y+t*origin.vy-M.GRAVITY*t*t/2);
    assert.equal(g.fuse,A.FRAG_FUSE-i);
  }
  assert.equal(origin.fuse,132);
});

test('the swept sphere cannot cross a thin wall, a rotated face, a post or an elevated ledge',()=>{
  const c=Math.SQRT1_2;
  for (const [shape,disc] of [[[0,0,10,.001,1,0,20]],[[0,0,10,.05,c,c,20]],[[0,0,.25],true]]) {
    const world={...flat,boxes:disc?[]:[shape],discs:disc?[shape]:[],cover:[20]};
    const g=thrown(0,9,1.25);
    g.vz=-200;
    A.stepGrenade(A.layout(world).walker,world,g);
    assert.equal(g.bounces,1);
    assert.ok(g.z>0 && Math.hypot(g.vx,g.vz)<200);
    if(shape[5])assert.ok(g.vx<-50 && g.x<0);
    else assert.ok(g.vz>0);
  }
  const world={...flat,boxes:[[0,4,5,5,1,0,4]]},g=thrown(0,5.2);
  g.vy=-100;g.vz=0;
  A.stepGrenade(A.layout(world).walker,world,g);
  assert.ok(g.y>=4.55 && g.vy>0 && g.vy<50);
  assert.equal(g.bounces,1);
});

test('a throw survives an exact midair checkpoint and tags on the 132nd tick only',()=>{
  const game=A.createDuel(flat);
  game.throwFrom(0,{yaw:0,pitch:-1});
  advance(game,55);
  const copy=A.createDuel(flat,JSON.parse(JSON.stringify(game.checkpoint())));
  advance(game,76);advance(copy,76);
  const before=game.snapshot();
  assert.equal(before.blasts.length,0);
  assert.equal(before.grenades[0].fuse,1);
  assert.ok(before.grenades[0].bounces>1 && before.grenades[0].y>=1.25);
  assert.ok(before.players[1].hp===100);
  game.step();copy.step();
  const after=game.snapshot();
  assert.deepEqual(copy.snapshot(),after);
  assert.equal(after.grenades.length,0);
  assert.equal(after.blasts.length,1);
  assert.deepEqual(after.blasts[0].hits,[[1,100]]);
  assert.ok(after.players[1].respawn);
  assert.equal(after.players[0].score,1);
  assert.equal(after.feed[0].gun,A.WEAPONS.length);
  advance(game,73);
  assert.equal(game.snapshot().blasts.length,0);
  assert.equal(game.peek()[0].score,1);
});

function burst(world,positions,mode='solo') {
  const roster=positions.map((_,i)=>i);
  const checkpoint=A.createDuel(world,null,roster,mode).checkpoint();
  for (const [i,[x,z,protection=0]] of positions.entries()) {
    Object.assign(checkpoint.players[i],{x,z,y:10.7,protection,grenades:i?1:0});
  }
  checkpoint.grenades=[{...thrown(0,1.252,0),vz:0,fuse:1}];
  checkpoint.eventId=1;
  const g=A.createDuel(world,checkpoint);
  g.step();return g;
}

test('blast range falls off and geometry shields part or all of the player',()=>{
  const wall=top=>({...flat,boxes:[[6,0,.15,9,1,0,top]]});
  const sites=[[-36,0],[12,0],[0,24],[0,-35],[-12,0,3]];
  const open=burst(flat,sites).peek(),low=burst(wall(3),sites).peek(),high=burst(wall(18),sites).peek();
  assert.ok(open[1].hp>0 && open[1].hp<open[2].hp && open[2].hp<100);
  assert.equal(open[3].hp,100);
  assert.equal(open[4].hp,100);
  assert.ok(low[1].hp>open[1].hp && low[1].hp<100);
  assert.equal(high[1].hp,100);
  assert.equal(high[2].hp,open[2].hp);
});

test('a burst can hit self and foes but never a teammate or award a self-tag',()=>{
  const game=burst(flat,[[0,-5],[-5,0],[0,5],[5,0]],'teams');
  const {players,feed,teamScores}=game.snapshot();
  assert.deepEqual(players.map(p=>p.hp),[0,0,100,0]);
  assert.equal(players[0].score,2);assert.equal(players[0].hits,2);
  assert.equal(players[0].deaths,1);
  assert.deepEqual(teamScores,[2,0]);
  assert.equal(new Set(feed.map(e=>e.id)).size,3);
  advance(game,A.RESPAWN);
  assert.equal(game.peek()[0].grenades,1);
  assert.equal(game.throwFrom(0,{life:0}),false);
  assert.equal(game.throwFrom(0,{life:1}),true);
});

test('a removed player leaves no orphaned projectile and old rooms migrate',()=>{
  const game=A.createDuel(flat),state=game.checkpoint();
  for(const p of state.players) delete p.grenades;
  delete state.grenades;delete state.blasts;
  const restored=A.createDuel(flat,state);
  assert.equal(restored.throwFrom(0),true);
  restored.drop(0);advance(restored,132);
  assert.deepEqual(restored.snapshot().grenades,[]);
  assert.deepEqual(restored.snapshot().blasts,[]);
  assert.equal(restored.peek()[1].hp,100);
});
