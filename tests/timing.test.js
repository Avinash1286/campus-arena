'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaGame=require('../server/duel');
const ArenaMotion=require('../src/arena/movement');
const ArenaPrediction=require('../src/arena/predict');
const ArenaRules=require('../src/arena/rules');
const world={eye:10,radius:2.5,boxes:[],discs:[],roads:[],floors:[],lawns:[]};
const script=readFileSync(require.resolve('../src/arena/play.js'),'utf8');
const models=readFileSync(require.resolve('../src/arena/models.js'),'utf8');
const {ArenaGear,ArenaPose}=runInNewContext(models+'\n({ArenaGear,ArenaPose})',{ArenaGame});
const noop=()=>{};

// Advance the real input, prediction and event handlers on independent clocks.
// Rendering is inert. The audio tests inspect the mixer after these calls.
async function session(game=ArenaGame.createDuel(world)) {
  let frame,now=1000;
  const inputs=[],keys={},elements={},sounds=[];
  const canvas=new Proxy({},{get:()=>noop});
  const element=()=>({dataset:{},classList:{add:noop,remove:noop,toggle:noop},
    style:{setProperty:noop},firstElementChild:{style:{}},getContext:()=>canvas,
    focus:noop,addEventListener:noop,setAttribute:noop,append:noop,replaceChildren:noop});
  const create=runInNewContext(script+'\ncreatePlay',{
    ArenaGame,ArenaMotion,ArenaPrediction,ArenaRules,ArenaGear,ArenaPose,clearTimeout,
    innerWidth:1280,innerHeight:720,
    document:{body:element(),getElementById:id=>elements[id]??=element(),
      addEventListener:noop,createElement:element,createElementNS:element},
    fetch:async()=>({ok:true,json:async()=>world}),matchMedia:()=>({matches:false}),
    performance:{now:()=>now},addEventListener:(name,fn)=>{keys[name]=fn;},
    requestAnimationFrame:fn=>{frame=fn;},cancelAnimationFrame:noop,
    createArenaMarkers:()=>({draw:noop,radar:noop}),createMapView:()=>({ready:Promise.resolve(),draw:noop}),
    createDebris:()=>({brass:noop,impact:noop,update:noop})
  });
  const sound={listen:noop,setWorld:noop,step:noop,play:name=>sounds.push(name),
    shot:(slot,pos,source)=>sounds.push('shot '+slot+' '+(pos?source:'local')),
    cancelMagazine:()=>sounds.push('cancel'),magazineChange:()=>sounds.push('reload')};
  const play=create(cmd=>inputs.push(cmd),noop,sound,noop);
  await play.init('lite');
  const peers=game.peek().map((_,i)=>({name:'Player '+i}));
  function receive(ms,phase='play',ack=0) {
    now+=ms;
    play.update({phase,round:1,ack,wait:1000,peers,match:game.snapshot()},0);
  }
  const draw=ms=>frame(now+=ms);
  const press=code=>keys.keydown({code,preventDefault:noop});
  receive(0);draw(0);sounds.length=0;
  return {draw,press,receive,sounds,inputs};
}

test('one jump has one takeoff sound across a five-tick frame',async()=>{
  const f=await session();
  f.press('Space');f.draw(84);
  assert.equal(f.inputs.length,5);
  assert.equal(f.inputs.filter(c=>c.jump).length,1);
  assert.deepEqual(f.sounds,['jump']);
});

test('a delayed burst retains each trigger and its source exactly once',async()=>{
  const game=ArenaGame.createDuel(world);
  for(const p of game.peek()) Object.assign(p,ArenaGame.freshArms(1));
  const f=await session(game);
  f.press('KeyF');f.draw(84);
  for(const cmd of f.inputs) game.step([{...cmd,pitch:1},{fire:true,pitch:1}]);
  f.receive(40,'play',5);f.receive(40,'play',5);
  assert.deepEqual(f.sounds,['shot 1 local','shot 1 local','shot 1 1','shot 1 1']);
});

test('an unpredicted shot uses the gun at firing time and groups nearby pellet impacts',async()=>{
  const game=ArenaGame.createDuel(world);
  Object.assign(game.peek()[0],ArenaGame.freshArms(2));
  const f=await session(game);
  game.step([{fire:true,pitch:-1.1}]);
  game.step([{weapon:5}]);
  assert.equal(game.peek()[0].weapon,5);
  assert.ok(game.snapshot().events.filter(e=>e.end).length>1);
  f.receive(50);
  assert.deepEqual(f.sounds,['shot 2 local','stone']);
});

test('pellets crossing a tick boundary produce one hit cue per target and shot',async()=>{
  for(const shooter of [0,1]) {
    const game=ArenaGame.createDuel(world),players=game.peek();
    // Put the near and far sides of the target on either side of a tick of flight.
    players[1-shooter].z=0;
    Object.assign(players[shooter],ArenaGame.freshArms(2),{z:shooter?-29.6:29.6});
    const f=await session(game);
    game.step(players.map((_,i)=>({fire:i===shooter,pitch:-.03})));
    game.step();
    assert.deepEqual(game.snapshot().events.filter(e=>e.hits?.length).map(e=>e.at),[1,2]);
    f.receive(50);
    assert.equal(f.sounds.filter(n=>n===(shooter?'vest':'impact')).length,1);
  }
});

test('cosmetic pellet contacts cannot evict a full room of muzzle events',()=>{
  const seats=Array.from({length:8},(_,i)=>i);
  const game=ArenaGame.createDuel(world,null,seats);
  for(const p of game.peek()) Object.assign(p,ArenaGame.freshArms(2));
  game.step(seats.map(()=>({fire:true,pitch:-1.1})));
  const {events}=game.snapshot();
  assert.deepEqual(events.filter(e=>!e.end).map(e=>e.by),seats);
  assert.ok(events.every((e,i)=>!i || events[i-1].id<e.id));
});

test('pausing for a reconnect cancels a pending magazine change',async()=>{
  const game=ArenaGame.createDuel(world);
  Object.assign(game.peek()[0],ArenaGame.freshArms(5),{ammo:1});
  const f=await session(game);
  f.press('KeyF');f.draw(17);
  game.step(f.inputs);
  assert.equal(f.sounds.at(-1),'reload');
  f.receive(17,'paused',1);
  assert.equal(f.sounds.at(-1),'cancel');
});

test('a spent grenade is silent on repeated keyboard and network messages',async()=>{
  const game=ArenaGame.createDuel(world),f=await session(game);
  f.press('KeyT');f.press('KeyT');
  assert.deepEqual(f.sounds,['pinpull','toss']);
  assert.equal(f.inputs.length,1);
  assert.ok(game.throwFrom(0,f.inputs[0]));
  f.receive(20);f.receive(20);f.press('KeyT');
  assert.deepEqual(f.sounds,['pinpull','toss']);
  for(let i=0;i<ArenaGame.FRAG_FUSE;i++) {
    game.step();f.receive(17);f.receive(0);
  }
  assert.equal(f.sounds.filter(k=>k==='pinpull').length,1);
  assert.equal(f.sounds.filter(k=>k==='shock').length,1);
  assert.ok(f.sounds.filter(k=>k==='bounce').length>=2);
  assert.equal(f.inputs.length,1);
});

test('remote swap, reload, jump, toss and blast are heard once per action',async()=>{
  const game=ArenaGame.createDuel(world),f=await session(game);
  game.step([null,{weapon:5,jump:true}]);f.receive(17);f.receive(0);
  assert.deepEqual(f.sounds,['belt','jump']);
  for(let i=0;i<17;i++)game.step();
  game.peek()[1].ammo--;
  game.step([null,{reload:true}]);f.receive(300);f.receive(0);
  assert.deepEqual(f.sounds,['belt','jump','belt']);
  game.throwFrom(1,{yaw:Math.PI,pitch:.1});f.receive(17);f.receive(0);
  assert.deepEqual(f.sounds.slice(-2),['pinpull','toss']);
  for(let i=0;i<ArenaGame.FRAG_FUSE;i++)game.step();
  f.receive(2200);f.receive(0);
  assert.equal(f.sounds.filter(k=>k==='shock').length,1);
  assert.equal(f.sounds.filter(k=>k==='pinpull').length,1);
});

test('distinct handling follows the chosen weapon and a switch cancels local reload foley',async()=>{
  for (const [slot,clip] of ['equip','smallDraw','rack','bolt','smallDraw','belt'].entries()) {
    const game=ArenaGame.createDuel(world);
    Object.assign(game.peek()[0],ArenaGame.freshArms((slot+1)%6),{ammo:1,reload:45});
    const f=await session(game);
    f.press('Digit'+(slot+1));f.draw(18);
    assert.deepEqual(f.sounds.slice(0,2),['cancel',clip]);
  }
});

test('ammo case pickup cancels a pending reload and does not repeat its chime',async()=>{
  const game=ArenaGame.createDuel(world),f=await session(game);
  const site=ArenaGame.layout(world).supplies.find(s=>s.kind==='ammo');
  Object.assign(game.peek()[0],{x:site.x,y:site.y+world.eye,z:site.z,ammo:2,reload:42});
  game.step();f.receive(17);f.receive(0);
  assert.deepEqual(f.sounds,['cancel','pickup']);
});
