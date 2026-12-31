'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {compileFunction}=require('node:vm');
const game=require('../server/duel.js');
const motion=require('../src/arena/movement.js');
const navigation=require('../src/arena/navigation.js');
const campus=require('../dist/arena/world.json');

const channelFactory=compileFunction(
  readFileSync(require.resolve('../src/arena/practice.js'),'utf8')+'\nreturn practiceChannel(loadWorld);',
  ['ArenaGame','ArenaMotion','ArenaRules','performance','setInterval','clearInterval','fetch','ArenaNavigation','loadWorld']);
const hz=game.TICK_RATE;

// Drive the real offline channel, including the three-second countdown.
// Only the clock, map request and interval scheduler are local substitutes.
async function practice(mode,bots,strength=1,world=campus,session='TRAINING',loadWorld) {
  let now=0,timer,state,match,traces=0,moves=0;
  const api={...game,
    // Use a fixed session across skill comparisons. A different lane is
    // expected to change how quickly an opponent first becomes visible.
    seedFor:(_,round)=>game.seedFor(session,round),
    createDuel(...args){return match=game.createDuel(...args);},
    layout(map) {
      const layout=game.layout(map),walker=layout.walker;
      return {...layout,walker:{...walker,move(...args){moves++;return walker.move(...args);}}};
    }};
  const sensing={...motion,trace(...args){traces++;return motion.trace(...args);}};
  const channel=channelFactory(api,sensing,game.rules,{now:()=>now},fn=>timer=fn,
    ()=>{timer=null;},async()=>({ok:true,json:()=>world}),navigation,loadWorld);
  channel.receive=msg=>{if(msg.type==='state')state=msg;};
  channel.open({mode,name:'Rookie'});
  await channel.send({type:'loaded'});
  await channel.send({type:'setup',count:bots+1,strength});
  await channel.send({type:'ready'});
  assert.equal(state.phase,'countdown');
  now=3000;
  return {
    channel,get match(){return match;},get state(){return state;},
    async rematch() {
      await channel.send({type:'ready'});
      now+=3000;
    },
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

test('connected walk cells exclude the outside, enclosed pockets and obstacles without breaking short routes',()=>{
  const map={radius:2.5,eye:10,
    outline:[[-80,-80],[80,-80],[80,80],[20,80],[20,30],[-20,30],[-20,80],[-80,80]],
    boxes:[[0,0,1,100,1,0],[38,-33,8,5,1,0]],discs:[[42,10,5]],floors:[]};
  const {makeWalker}=require('../src/walk/core');
  const nav=navigation.build(map,makeWalker(map),36,30);
  const {width,x0,z0,step,wall}=nav;
  const at=(x,z)=>Math.round((x-x0)/step)+Math.round((z-z0)/step)*width;
  for(const [x,z] of [[-48,0],[8,52],[38,-33],[42,10],[80,42]])assert.equal(wall[at(x,z)],1);
  const origin={x:40,z:36},start=at(40,36),d=new Uint16Array(wall.length),queue=new Int32Array(wall.length);
  assert.equal(navigation.cell(nav,origin),start);
  assert.equal(wall[navigation.cell(nav,{x:42,z:10})],0);
  assert.equal(navigation.distances(nav,origin,3,d,queue),d);
  assert.deepEqual([d[start],d[start+3],d[start+4]],[0,3,65535]);
  assert.equal(queue.indexOf(-1),d.filter(n=>n<=3).length);
  navigation.distances(nav,{x:56,z:36},4,d,queue);
  assert.deepEqual([d[start],d[start+4],d[at(-48,0)]],[4,0,65535]);
  navigation.distances(nav,origin,0,d,queue);
  assert.deepEqual([queue[0],queue[1]],[start,-1]);
  wall.fill(1);
  navigation.distances(nav,origin,4,d,queue);
  assert.equal(queue[0],-1);
});

test('Practice bots cross the campus in either direction and find an opponent beyond multiple buildings',async()=>{
  const layout=game.layout(campus),nav=layout.spawns.nav;
  const west={x:193,z:544},east={x:1101,z:280};
  const floor=point=>layout.walker.floor([point.x,point.z])+campus.eye;
  const d=navigation.distances(nav,west);
  assert.ok(d[navigation.cell(nav,east)]>200);
  assert.ok(d[navigation.cell(nav,east)]<65535);
  assert.ok(d.filter(n=>n<65535).length>12000,'the connected play area reaches the outer streets');
  for(const [start,end] of [[west,east],[east,west]]) {
    const sim=await practice('solo',1);
    const [player,bot]=sim.match.peek();
    Object.assign(bot,start,{y:floor(start),yaw:0});
    Object.assign(player,end,{y:floor(end)});
    // The bot must not hit through the intervening buildings.
    assert.equal(sim.advance(hz).players[1].shots,0);
    for(let s=1;s<60 && !sim.state.match.players[1].score;s++)sim.advance(hz);
    assert.equal(sim.state.match.players[1].score,1);
    assert.equal(sim.state.match.players[0].deaths,1);
    sim.channel.close();
  }
});

test('Practice reuses the renderer world across rematches while rotating starts and resetting controls',async()=>{
  let loads=0;
  // The fallback fetch returns a map without a campus layout, so an
  // accidental second request cannot silently satisfy these assertions.
  const sim=await practice('solo',3,1,null,'REPLAY',async()=>{loads++;return campus;});
  const visited=new Set();
  for(let round=1;round<=4;round++) {
    if(round>1)await sim.rematch();
    const {match,phase,ack}=sim.state;
    assert.equal(phase,'countdown');
    assert.equal(sim.state.round,round);
    assert.equal(ack,0);
    assert.equal(match.tick,0);
    assert.equal(match.players[0].score,0);
    assert.ok(Number.isInteger(match.area));
    visited.add(match.area);
    assert.equal(sim.advance(1).players[0].shots,0);
    await sim.channel.send({type:'input',seq:1,round,fire:true});
    await sim.channel.send({type:'input',seq:2,round,fire:true});
    sim.match.peek()[0].score=game.rules.find('solo').goal;
    sim.advance(1);
    assert.equal(sim.state.phase,'end');
    assert.equal(sim.state.ack,1);
  }
  assert.equal(visited.size,4);
  assert.equal(loads,1);
  sim.channel.close();
});

test('Practice ignores late map completion after leaving and reports failed map requests',async()=>{
  for(const cancel of [false,true]) {
    let finish,lost=0,states=0;
    const fetch=(path,options)=>{
      assert.equal(path,'world.json?v=4');
      assert.equal(options.cache,'no-cache');
      return new Promise(resolve=>{finish=resolve;});
    };
    const channel=channelFactory(game,motion,game.rules,{now:()=>0},setInterval,clearInterval,fetch,navigation);
    channel.receive=msg=>{if(msg.type==='state')states++;};
    channel.lost=()=>{lost++;};
    channel.open({mode:'solo'});
    const pending=channel.send({type:'loaded'});
    if(cancel)channel.close();
    finish({ok:cancel,json:()=>campus});
    await pending;
    assert.equal(lost,cancel?0:1);
    assert.equal(states,1);
    channel.close();
  }
});

test('Practice acknowledges discarded commands and preserves the new facing through a respawn',async()=>{
  const sim=await practice('solo',1);
  const command=seq=>sim.channel.send({type:'input',round:1,seq,forward:1,yaw:1,pitch:.5,fire:true});
  await command(1);
  sim.advance(1);
  assert.equal(sim.state.ack,1);
  const player=sim.match.peek()[0];
  player.hp=0;player.deaths++;player.respawn=2;
  for(let i=2;i<=4;i++)await command(i);
  sim.advance(1);
  assert.equal(sim.state.ack,4);
  for(let i=5;i<=7;i++)await command(i);
  const spawn=sim.advance(1).players[0];
  assert.equal(sim.state.ack,7);
  assert.equal(spawn.protection,game.PROTECT);
  const idle=sim.advance(6).players[0];
  for(const key of ['x','z','yaw','pitch','shots'])assert.equal(idle[key],spawn[key],key);
  await command(8);
  assert.equal(sim.advance(1).players[0].yaw,1);
  assert.equal(sim.state.ack,8);
  sim.channel.close();
});

test('Practice and online rules give every seat identical openings and simultaneous returns',async()=>{
  const openings=new Set(),returns=new Set();
  const sector=p=>Math.floor(p.x/100)+','+Math.floor(p.z/100);
  for(const {key} of game.rules.MODES)for(const bots of [1,7]) {
    const session='CAMPUS'+key+bots;
    const sim=await practice(key,bots,1,campus,session);
    const seats=Array.from({length:bots+1},(_,i)=>i);
    const online=game.createDuel(campus,null,seats,key,[],game.seedFor(session,1));
    assert.deepEqual(sim.state.match.players,online.snapshot().players,key+' opening');
    assert.deepEqual(sim.state.match.objectives,online.snapshot().objectives,key+' objectives');
    openings.add(sector(sim.state.match.players[0]));
    for(const match of [online,sim.match])for(const p of match.peek()) {
      p.hp=0;p.deaths++;p.respawn=1;
    }
    online.step();
    const after=sim.advance(1);
    assert.deepEqual(after.players,online.snapshot().players,key+' simultaneous return');
    returns.add(sector(after.players[0]));
    for(const [i,p] of after.players.entries()) {
      assert.equal(p.protection,game.PROTECT);
      for(const other of after.players.slice(0,i))
        assert.ok(Math.hypot(p.x-other.x,p.z-other.z)>=12,key+' placed two players together');
    }
    sim.channel.close();
  }
  // Equal placement logic alone would miss a regression where both modes
  // restrict the human player to the same few spots around the court.
  assert.ok(openings.size>=6 && returns.size>=6,'Practice must rotate its human seat around campus');
});

test('a bot chooses a shorter walk around cover instead of getting stuck chasing a nearby rival',async()=>{
  const map={radius:2.5,eye:10,places:[{name:'Basketball court',anchor:[0,0,0]}],
    boxes:[[0,0,1,65,1,0,40],[-44,0,1,8,1,0,40]],discs:[],floors:[]};
  const sim=await practice('solo',2,1,map);
  // Both rivals are hidden. The closer rival across the tall eastern
  // divider needs a much longer detour than the one to the west.
  const [east,bot,west]=sim.match.peek();
  for(const [p,x] of [[east,12],[bot,-12],[west,-74]])Object.assign(p,{x,z:0,y:10.7,yaw:0});
  const result=sim.advance(hz/2).players[1];
  assert.ok(result.x<-20 && Math.abs(result.z)<8);
  assert.equal(result.shots,0);
  sim.channel.close();
});

test('a strafing bot eases its turn and crosses its preferred range without a hard reversal',async()=>{
  const map={radius:2.5,eye:10,places:[{name:'Basketball court',anchor:[0,0,0]}],
    boxes:[],discs:[],floors:[]};
  for(const skill of [0,1,2])for(const gap of [31.8,32.2]) {
    const sim=await practice('solo',1,skill,map);
    const [player,bot]=sim.match.peek();
    Object.assign(player,{x:0,z:-gap,y:10.7});
    Object.assign(bot,{x:0,z:0,y:10.7,yaw:0});
    const first=sim.advance(1).players[1],second=sim.advance(1).players[1];
    // Initial sight adjustments should continue into the next tick and
    // decelerate as the bot settles on a stationary target.
    const turn=Math.abs(first.yaw),follow=Math.abs(second.yaw-first.yaw);
    assert.ok(follow>turn*.25 && follow<turn);
    const forward=first.vx*Math.sin(first.yaw)-first.vz*Math.cos(first.yaw);
    assert.equal(Math.sign(forward),Math.sign(gap-32));
    assert.ok(Math.abs(forward)<.05*Math.hypot(first.vx,first.vz),'mostly lateral near preferred range');
    sim.channel.close();
  }
});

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

test('a lone practice bot searches around a solid wall for a player waiting in cover',async()=>{
  const map={radius:2.5,eye:10,places:[{name:'Basketball court',anchor:[0,0,0]}],
    boxes:[[0,0,1,41,1,0,40]],discs:[],floors:[]};
  const sim=await practice('solo',1,1,map);
  const [player,bot]=sim.match.peek();
  Object.assign(player,{x:14,z:0,y:10.7});
  Object.assign(bot,{x:-14,z:0,y:10.7});
  const early=sim.advance(hz).players[1];
  assert.equal(early.shots,0);
  assert.ok(Math.abs(early.z)>20,'move toward the end of the wall');
  for(let second=1;second<15 && !sim.state.match.players[1].score;second++)sim.advance(hz);
  assert.equal(sim.state.match.players[1].score,1);
  sim.channel.close();
});

test('a bot investigates the last sighting without tracking silent movement behind a wall',async()=>{
  const map={radius:2.5,eye:10,places:[{name:'Basketball court',anchor:[0,0,0]}],
    boxes:[[0,0,1,110,1,0,40]],discs:[],floors:[]};
  async function search(z) {
    const sim=await practice('solo',1,1,map);
    const [player,bot]=sim.match.peek();
    Object.assign(player,{x:-12,z:30,y:10.7});
    Object.assign(bot,{x:-12,z:-35,y:10.7});
    sim.advance(1);
    // Move the player out of view between two planning turns. No movement
    // or shooting commands are sent, so neither position gives an audio cue.
    Object.assign(sim.match.peek()[0],{x:12,z});
    const track=[];
    for(let i=0;i<4;i++)track.push(sim.advance(hz/2).players[1]);
    assert.ok(track[2].z>8,'search in the direction of the last sighting');
    assert.equal(track.at(-1).shots,0);
    sim.channel.close();
    return track;
  }
  assert.deepEqual(await search(-40),await search(40));
});

test('Casual permits a longer opening than Normal and Pro, and respects respawn shields',async()=>{
  // Compare reaction times on a shared clear lane. Campus openings require
  // a search first, and the time to round a wall can exceed the skill delay.
  const map={radius:2.5,eye:10,places:[{name:'Basketball court',anchor:[0,0,0]}],
    boxes:[],discs:[],floors:[]};
  const first=[];
  for(const skill of [0,1,2]) {
    const sim=await practice('solo',1,skill,map);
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

// Bases can rotate or move to a different street on the next round.
function flagLane([a,b]) {
  const x=a.x,z=a.z,dx=b.x-x,dz=b.z-z,length=Math.hypot(dx,dz);
  const {walker}=game.layout(campus),yaw=Math.atan2(dx,-dz);
  function place(p,progress,offset=0) {
    for(const side of [offset,-offset,offset/2,-offset/2]) {
      const px=x+dx*progress-dz/length*side,pz=z+dz*progress+dx/length*side;
      if(!walker.clearAtLeast([px,pz],0))continue;
      return Object.assign(p,{x:px,z:pz,y:walker.floor([px,pz])+campus.eye,yaw,vx:0,vz:0});
    }
    assert.fail('the base approach is obstructed');
  }
  return {length,place,progress:p=>((p.x-x)*dx+(p.z-z)*dz)/(length*length)};
}

test('when both flags are stolen the carrier heads home while a teammate intercepts',async()=>{
  const sim=await practice('flags',3,0);
  const [lime,ember]=sim.match.markers.flags;
  const lane=flagLane([lime,ember]);
  sim.match.setAway(2,true);
  lane.place(sim.match.peek()[0],1);
  lane.place(sim.match.peek()[1],0);
  lane.place(sim.match.peek()[3],.9);
  sim.advance(1);
  assert.equal(lime.carrier,1);
  assert.equal(ember.carrier,0);
  lane.place(sim.match.peek()[0],.17,12);
  const {players}=sim.advance(Math.round(hz*lane.length/39));
  assert.ok(lane.progress(players[1])>.5,'carrier returned to its own half');
  assert.ok(lane.progress(players[3])<.5,'teammate went after the thief');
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
  const lane=flagLane([lime,ember]);
  lane.place(defender,.42,12);
  lane.place(runner,0);
  const goal={x:ember.x,z:ember.z};
  sim.advance(1);
  assert.equal(lime.carrier,1);
  const running=sim.advance(hz);
  assert.equal(running.players[1].sprint,true);
  assert.equal(running.players[1].shots,0);
  let result=running;
  while(!result.teamScores[1] && result.tick<hz*(lane.length/46+.8))result=sim.advance(3);
  assert.equal(result.teamScores[1],1);
  assert.equal(result.players[1].points,1);
  assert.ok(Math.hypot(result.players[1].x-goal.x,result.players[1].z-goal.z)<12);
  assert.equal(lime.home,true);
  sim.channel.close();
});
