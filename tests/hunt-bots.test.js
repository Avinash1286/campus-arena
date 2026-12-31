'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {compileFunction}=require('node:vm');
const {readFileSync}=require('node:fs');
const game=require('../server/duel');
const motion=require('../src/arena/movement');
const navigation=require('../src/arena/navigation');
const campus=require('../dist/arena/world.json');
const create=compileFunction(readFileSync(require.resolve('../src/arena/practice.js'),'utf8')+
  '\nreturn practiceChannel(loadWorld);',
  ['ArenaGame','ArenaMotion','ArenaRules','ArenaNavigation','loadWorld','performance','setInterval','clearInterval']);

// Drive the same practice channel as a browser, replacing only wall time and
// the world request. A fixed seed makes a failure replayable.
async function hunt(seed,{world=campus,skill,arrange}={}) {
  let now=0,advance,match,state,welcome;
  const engine={...game,seedFor:(_,round)=>seed+31*(round-1),
    createDuel(...args){
      match=game.createDuel(...args);
      arrange?.(match.peek());
      return match;
    }};
  const channel=create(engine,motion,game.rules,navigation,async()=>world,
    {now:()=>now},fn=>advance=fn,()=>{advance=null;});
  channel.receive=msg=>{
    if(msg.type==='welcome')welcome=msg;
    if(msg.type==='state')state=msg;
  };
  channel.open({name:'Scout',mode:'flags',hunt:true});
  await channel.send({type:'loaded'});
  await channel.send({type:'setup',count:2,strength:skill});
  assert.equal(welcome.hunt,true);
  assert.equal(state.hunt,true);
  assert.equal(state.mode,'teams');
  assert.equal(state.capacity,8);
  assert.equal(state.peers.length,8);
  async function start() {
    await channel.send({type:'ready',weapon:4});
    now+=3000;
    assert.equal(state.match.hunt,true);
    assert.equal(state.match.players[0].weapon,4);
    assert.deepEqual(state.match.players.map(p=>p.team),[0,1,1,1,1,1,1,1]);
  }
  await start();
  return {channel,start,get state(){return state;},get players(){return match.peek();},
    step(ticks){
      const until=state.match.tick+ticks;
      while(state.phase!=='end' && state.match.tick<until) {
        const tick=state.match.tick;
        if(tick)now+=Math.min(6,until-tick)*1000/game.TICK_RATE;
        advance();
        assert.ok(state.match.tick>tick);
      }
      return state.match;
    }};
}

function firstShot(sim,seconds) {
  for(let i=0;i<seconds*5;i++) {
    const match=sim.step(12);
    if(match.players.slice(1).some(p=>p.shots))return match.tick;
  }
  assert.fail('No guard engaged the stationary player');
}

test('seven guards move out separately and find the player without a sound cue',async()=>{
  for(const seed of [1,7,42,136,915]) {
    const sim=await hunt(seed);
    const opening=sim.state.match.players;
    const moving=sim.step(120).players;
    assert.equal(moving[0].shots,0);
    assert.ok(moving.slice(1).every((p,i)=>p.hp && !p.shots &&
      Math.hypot(p.x-opening[i+1].x,p.z-opening[i+1].z)>2),'all guards search their own lanes');
    firstShot(sim,30);
    assert.equal(sim.state.match.players[0].shots,0);
    sim.channel.close();
  }
});

test('a lone remaining guard searches actively while eliminated teammates stay out',async()=>{
  for(const seed of [2,19,54]) {
    const sim=await hunt(seed);
    const remaining=1+seed%7;
    for(const [i,p] of sim.players.entries())if(i && i!==remaining)Object.assign(p,{hp:0,deaths:1,respawn:1});
    firstShot(sim,50);
    const result=sim.state.match.players;
    assert.ok(result[remaining].shots>0);
    assert.equal(result.filter(p=>p.hp).length,2);
    assert.ok(result.filter(p=>!p.hp).every(p=>p.respawn && !p.shots));
    Object.assign(sim.players[remaining],{hp:0,deaths:1,respawn:1});
    assert.equal(sim.step(1).winner,0);
    await sim.start();
    assert.ok(sim.players.every(p=>p.hp>0 && !p.shots && !p.respawn));
    sim.channel.close();
  }
});

const flat={radius:2.5,eye:10,places:[{name:'Basketball court',anchor:[0,0,0]}],
  boxes:[],discs:[],floors:[]};
test('Hunt defaults to casual reactions and accepts an explicit skill override',async()=>{
  const arrange=([human,bot,...others])=>{
    Object.assign(human,{x:0,z:-32});
    Object.assign(bot,{x:0,z:0,yaw:0});
    for(const p of others)Object.assign(p,{hp:0,respawn:1});
  };
  const times=[];
  for(const skill of [undefined,0,2]){
    const sim=await hunt(12,{world:flat,skill,arrange});
    times.push(firstShot(sim,8));
    sim.channel.close();
  }
  assert.equal(times[0],times[1]);
  assert.ok(times[0]>times[2]);
});

test('guards investigate a shot but cannot aim or shoot through a wall',async()=>{
  const world={...flat,boxes:[[0,0,1,100,1,0,35]]};
  async function path(z,fire) {
    const sim=await hunt(18,{world,arrange:([human,...guards])=>{
      Object.assign(human,{x:24,z:0});
      guards.forEach((p,i)=>Object.assign(p,{x:-25-i*12,z:0}));
    }});
    // The patrol circuit was fixed at the opening. Silently repositioning
    // behind the divider cannot signal the player's current location.
    sim.players[0].z=z;
    if(fire)await sim.channel.send({type:'input',seq:1,round:1,fire:true,yaw:Math.PI/2,pitch:0});
    const result=sim.step(105).players;
    assert.equal(result[0].shots,Number(fire));
    assert.ok(result.slice(1).every(p=>p.hp===100 && p.shots===0));
    sim.channel.close();
    return result.slice(1).map(p=>[p.x,p.z,p.yaw]);
  }
  const quiet=await path(-44,false);
  assert.deepEqual(await path(44,false),quiet);
  assert.notDeepEqual(await path(44,true),quiet);
});
