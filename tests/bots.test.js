'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {compileFunction}=require('node:vm');
const game=require('../server/duel.js');
const motion=require('../src/arena/movement.js');
const campus=require('../dist/arena/world.json');

const channelFactory=compileFunction(
  readFileSync(require.resolve('../src/arena/practice.js'),'utf8')+'\nreturn practiceChannel();',
  ['ArenaGame','ArenaMotion','ArenaRules','performance','setInterval','clearInterval','fetch']);
const hz=game.TICK_RATE;

// Drive the real offline channel, including the three-second countdown.
// Only the clock, map request and interval scheduler are local substitutes.
async function practice(mode,bots,strength=1,world=campus) {
  let now=0,timer,state,match,traces=0,moves=0;
  const api={...game,
    // Use a fixed session across skill comparisons. A different lane is
    // expected to change how quickly an opponent first becomes visible.
    seedFor:(_,round)=>game.seedFor('TRAINING',round),
    createDuel(...args){return match=game.createDuel(...args);},
    layout(map) {
      const layout=game.layout(map),walker=layout.walker;
      return {...layout,walker:{...walker,move(...args){moves++;return walker.move(...args);}}};
    }};
  const sensing={...motion,trace(...args){traces++;return motion.trace(...args);}};
  const channel=channelFactory(api,sensing,game.rules,{now:()=>now},fn=>timer=fn,
    ()=>{timer=null;},async()=>({json:()=>world}));
  channel.receive=msg=>{if(msg.type==='state')state=msg;};
  channel.open({mode,name:'Rookie'});
  await channel.send({type:'loaded'});
  await channel.send({type:'setup',count:bots+1,strength});
  await channel.send({type:'ready'});
  assert.equal(state.phase,'countdown');
  now=3000;
  return {
    match,channel,get state(){return state;},
    advance(ticks) {
      const end=state.match.tick+ticks;
      while(state.match.tick<end && state.phase!=='end') {
        const before=state.match.tick;
        const steps=Math.min(6,end-before);
        traces=moves=0;
        if(before)now+=steps*1000/hz;
        timer();
        // Bound planning work independently of machine speed. The engine's
        // regular collision and projectile tests are outside these counters.
        assert.ok(traces<=(bots*2+1)*steps,'excessive sight checks');
        assert.ok(moves<32*steps,'planning repeatedly invoked movement physics');
        assert.ok(state.match.tick>before);
      }
      return state.match;
    }
  };
}

for(const {key,title} of game.rules.MODES) for(const bots of [1,7]) {
  test(title+' with '+bots+' practice bot(s) moves and scores through the real rules',async()=>{
    const sim=await practice(key,bots);
    const start=sim.state.match.players;
    assert.equal(start.length,bots+1);
    const moved=new Set();
    let result;
    const horizon=key==='flags'?90:35;
    for(let second=0;second<horizon && sim.state.phase!=='end';second++) {
      result=sim.advance(hz);
      result.players.forEach((p,i)=>{
        if(Math.hypot(p.x-start[i].x,p.z-start[i].z)>4)moved.add(i);
      });
    }
    assert.equal(result.mode,key);
    assert.equal(result.players[0].shots,0);
    for(let i=1;i<=bots;i++)assert.ok(moved.has(i),'stationary bot '+i);
    assert.ok(result.players.some(p=>p.shots>0));
    assert.ok(key==='solo'?result.players.some(p=>p.score>0):result.teamScores.some(n=>n>0));
    sim.channel.close();
  });
}

test('a moving zone beyond a long low wall is reachable without a visible enemy',async()=>{
  const map={radius:2.5,eye:10,places:[{name:'Basketball court',anchor:[0,0,0]}],
    boxes:[[0,-23,42,1,1,0,5]],discs:[],floors:[]};
  const sim=await practice('shift',1,1,map);
  sim.match.setAway(0,true);
  let farthest=0;
  for(let i=0;i<60;i++) {
    const bot=sim.advance(hz/10).players[1];
    farthest=Math.max(farthest,Math.abs(bot.x));
  }
  assert.ok(farthest>42,'the bot went around the wall');
  assert.ok(sim.state.match.teamScores[1]>0);
  assert.equal(sim.state.match.players[1].shots,0);
  sim.channel.close();
});

test('Casual permits a longer opening than Normal and Pro, and respects respawn shields',async()=>{
  const first=[];
  for(const skill of [0,1,2]) {
    const sim=await practice('solo',1,skill);
    while(!sim.state.match.players[1].shots && sim.state.match.tick<6*hz)sim.advance(1);
    first.push(sim.state.match.tick);
    assert.ok(sim.state.match.players[1].shots);
    const shots=sim.state.match.players[1].shots;
    sim.match.peek()[0].protection=hz;
    assert.equal(sim.advance(hz).players[1].shots,shots);
    assert.equal(sim.advance(8).players[1].shots,shots,'react after protection ends');
    sim.channel.close();
  }
  assert.ok(first[0]>=3*hz && first[0]>first[1] && first[1]>first[2]);
});

test('when both flags are stolen the carrier heads home while a teammate intercepts',async()=>{
  const sim=await practice('flags',3,0);
  const {cx,cz}=game.layout(campus);
  const [lime,ember]=sim.match.markers.flags;
  const move=(i,x,z)=>Object.assign(sim.match.peek()[i],{x,z,vx:0,vz:0});
  sim.match.setAway(2,true);
  move(0,ember.x,ember.z);
  move(1,lime.x,lime.z);
  sim.advance(1);
  assert.equal(lime.carrier,1);
  assert.equal(ember.carrier,0);
  move(0,cx+34,cz+45);
  const {players}=sim.advance(hz*3.5);
  assert.ok(players[1].z<cz,'carrier returned to its own half');
  assert.ok(players[3].z>cz,'teammate went after the thief');
  sim.match.setAway(0,true);
  const result=sim.advance(4*hz);
  assert.equal(result.teamScores[1],1);
  assert.equal(result.players[1].points,1);
  sim.channel.close();
});

for (const bots of [5,7]) test('a Pro carrier prioritizes the run home with '+bots+' bots',async()=>{
  const sim=await practice('flags',bots,2);
  const [lime,ember]=sim.match.markers.flags;
  // Start with a live opponent in view. Other squad members are away so
  // a carrier cannot rely on a nearby teammate clearing the lane first.
  for(let i=2;i<=bots;i++)sim.match.setAway(i,true);
  const [defender,runner]=sim.match.peek();
  Object.assign(defender,{x:lime.x+12,z:lime.z-58,protection:0});
  Object.assign(runner,{x:lime.x,z:lime.z,yaw:0,protection:0});
  const goal={x:ember.x,z:ember.z};
  sim.advance(1);
  assert.equal(lime.carrier,1);
  const running=sim.advance(hz);
  assert.equal(running.players[1].sprint,true);
  assert.equal(running.players[1].shots,0);
  const result=sim.advance(hz*2.25);
  assert.equal(result.teamScores[1],1);
  assert.equal(result.players[1].points,1);
  assert.ok(Math.hypot(result.players[1].x-goal.x,result.players[1].z-goal.z)<12);
  assert.equal(lime.home,true);
  sim.channel.close();
});
