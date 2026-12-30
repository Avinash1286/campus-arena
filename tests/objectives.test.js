'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,TICK_RATE,ROUND,layout,WEAPONS,rules}=require('../server/duel.js');
const {Room}=require('../server/rooms.js');
const campus=require('../dist/arena/world.json');
const flat={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
  places:[{name:'Basketball court',anchor:[0,0,0]}]};
const gameFor=(mode,ids=[0,1])=>createDuel(flat,null,ids,mode);
const move=(game,i,{x,z})=>Object.assign(game.peek()[i],{x,z,y:10.7,vx:0,vy:0,vz:0});
function run(game,n,inputs) {
  for(let t=0;t<n;t++)game.step(inputs);
  return game.snapshot();
}

test('all formats have balanced teams, reachable starts and deterministic state recovery',()=>{
  const {walker}=layout(campus);
  for(const mode of rules.MODES) {
    const ids=Array.from({length:8},(_,i)=>i),game=createDuel(campus,null,ids,mode.key);
    const group=game.peek();
    for(const [i,p] of group.entries()) {
      assert.equal(p.team,mode.key==='solo'?-1:i%2);
      assert.ok(walker.clear([p.x,p.z])>0);
    }
    const controls=group.map((p,i)=>({yaw:p.yaw,forward:.362,weapon:i%WEAPONS.length,fire:i%3!==0}));
    const halfway=run(game,122,controls);
    assert.equal(halfway.mode,mode.key);
    for(const point of [...(halfway.objectives?.zones||[]),...(halfway.objectives?.flags||[])])
      assert.ok(walker.clear([point.x,point.z])>1);
    const copy=createDuel(campus,JSON.parse(JSON.stringify(game.checkpoint())));
    assert.deepEqual(run(copy,95,controls),run(game,95,controls));
  }
  assert.equal(gameFor('unexpected').snapshot().mode,'solo');
  assert.deepEqual(gameFor('teams',[0,2,5]).peek().map(p=>p?.team),[0,undefined,1,undefined,undefined,0]);
});

test('team tags count, fire passes through allies, and no one can move the shared goal',()=>{
  const game=gameFor('teams',[0,1,2]);
  move(game,2,{x:0,z:12});
  const state=run(game,24,[{fire:true}]);
  assert.equal(state.players[2].hp,100);
  assert.ok(state.players[1].respawn);
  assert.equal(state.players[0].score,1);
  assert.deepEqual(state.teamScores,[1,0]);
  const saved=game.checkpoint();saved.teamScores=[11,5];
  saved.players[1]={...gameFor('teams').peek()[1]};
  saved.players[0].cooldown=0;
  const match=createDuel(flat,saved);
  const end=run(match,26,[{fire:true,points:999,team:1}]);
  assert.deepEqual(end.teamScores,[12,5]);
  assert.equal(end.winner,0);
  assert.ok(rules.won(end,2));
  assert.equal(rules.won(end,1),false);
});

test('three posts require uninterrupted control and cannot pay out while contested',()=>{
  const game=gameFor('posts');
  const b=game.markers.zones[1];
  move(game,0,b);move(game,1,{x:90,z:90});
  run(game,TICK_RATE*2-1);
  assert.equal(b.owner,-1);
  game.step();assert.equal(b.owner,0);
  assert.deepEqual(run(game,119).teamScores,[1,0]);
  move(game,1,b);
  const tied=run(game,160);
  assert.equal(b.contested,true);
  assert.deepEqual(tied.teamScores,[1,0]);
  move(game,0,{x:-82,z:52});
  run(game,120);assert.equal(b.owner,1);
});

test('a moving zone scores only for a sole occupant team, and moves on the clock',()=>{
  const game=gameFor('shift'),center=game.markers.zones[0];
  move(game,0,center);
  assert.deepEqual(run(game,60).teamScores,[1,0]);
  move(game,1,center);
  const hold=run(game,80);
  assert.deepEqual(hold.teamScores,[1,0]);
  assert.ok(hold.objectives.zones[0].contested);
  const moved=run(game,25*TICK_RATE-140);
  assert.notEqual(moved.objectives.zones[0].x,center.x);
  assert.equal(moved.objectives.next,50*TICK_RATE);
  const copy=createDuel(flat,game.checkpoint());
  assert.deepEqual(run(copy,180),run(game,180));
});

test('badges can be collected, recovered by an ally or expire, once each',()=>{
  for(const which of ['collect','recover','expire']){
    const game=gameFor('collect',[0,1,2,3]);
    const result=run(game,24,[{fire:true}]);
    assert.deepEqual(result.teamScores,[0,0]);
    assert.equal(result.objectives.badges.length,1);
    const badge=result.objectives.badges[0];
    if(which!=='expire')move(game,which==='collect'?0:3,badge);
    const end=run(game,which==='expire'?1201:4);
    assert.deepEqual(end.teamScores,which==='collect'?[1,0]:[0,0]);
    assert.equal(end.objectives.badges.length,0);
  }
});

test('flag runs need the home flag, and a dropped flag can be returned or time out',()=>{
  const game=gameFor('flags'),[home,away]=game.markers.flags;
  const original={...home};
  move(game,0,away);game.step();
  assert.equal(away.carrier,0);
  move(game,1,home);game.step();assert.equal(home.carrier,1);
  move(game,1,{x:11,z:5});move(game,0,original);game.step();
  assert.deepEqual(game.snapshot().teamScores,[0,0]);
  game.setAway(1,true);game.step();
  assert.equal(home.carrier,-1);assert.equal(home.home,false);
  move(game,0,home);game.step();assert.equal(home.home,true);
  move(game,0,original);game.step();
  assert.deepEqual(game.snapshot().teamScores,[1,0]);assert.equal(away.home,true);
  move(game,0,away);game.step();game.setAway(0,true);game.step();
  run(game,12*TICK_RATE);
  assert.equal(away.home,true);
  assert.equal(away.carrier,-1);
});

test('team timers, winners and disconnects use team ownership across gaps in seat numbers',()=>{
  const game=gameFor('flags');
  const restored={...game.checkpoint(),tick:ROUND-1,teamScores:[2,2]};
  assert.equal(run(createDuel(flat,restored),1).winner,-1);
  const room=new Room('ABCDEFGH',flat,0,8,'teams');
  for(const i of [0,1,2]) {
    room.enter(()=>{},'Player '+i,null,0,'token'+i);
    room.command(i,{type:'loaded'},0);
  }
  for(const i of [0,1,2])room.command(i,{type:'ready',value:true},1);
  room.advance(3002);assert.equal(room.phase,'play');
  room.disconnect(1,3200);
  assert.equal(room.phase,'paused');
  const again=room.enter(()=>{},'ignored','token1',3500);
  assert.ok(again.restored);
  room.command(again.id,{type:'loaded'},3600);
  assert.equal(room.phase,'countdown');
  room.advance(6650);
  assert.equal(room.phase,'play');
  room.remove(1,6700);
  assert.equal(room.phase,'lobby');
});
