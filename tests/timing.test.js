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
  const inputs=[],keys={},elements={},sounds=[],pointer={},events={};
  const navigation={radar:0,compass:0};
  const canvas=new Proxy({drawImage(){navigation.radar++;}},{get:(obj,key)=>obj[key]??noop});
  const element=()=>({dataset:{},classList:{add:noop,remove:noop,toggle:noop,contains:()=>false},
    style:{setProperty:noop},firstElementChild:{style:{}},getContext:()=>canvas,
    focus:noop,addEventListener:noop,setAttribute:noop,append:noop,replaceChildren:noop});
  const document={body:element(),getElementById:id=>elements[id]??=(id==='game'?
    {...element(),addEventListener:(name,fn)=>{pointer[name]=fn;}}:element()),
    addEventListener:(name,fn)=>{events[name]=fn;},createElement:element,createElementNS:element,
    elementFromPoint:()=>({closest:()=>elements.aim})};
  const create=runInNewContext(script+'\ncreatePlay',{
    ArenaGame,ArenaMotion,ArenaPrediction,ArenaRules,ArenaGear,ArenaPose,clearTimeout,
    innerWidth:1280,innerHeight:720,
    document,
    fetch:async()=>({ok:true,json:async()=>world}),matchMedia:()=>({matches:false}),
    performance:{now:()=>now},addEventListener:(name,fn)=>{keys[name]=fn;},
    requestAnimationFrame:fn=>{frame=fn;},cancelAnimationFrame:noop,
    createArenaMarkers:()=>({draw:noop,radar:noop,bearing(){navigation.compass++;}}),
    createMapView:()=>({ready:Promise.resolve(),draw:(me,players,fx)=>{elements.lastFrame={me,players,fx};}}),
    createDebris:()=>({brass:noop,impact:noop,update:noop})
  });
  const sound={listen:noop,setWorld:noop,step:noop,play:name=>sounds.push(name),
    drawWeapon:slot=>sounds.push('draw '+slot),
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
  const release=code=>keys.keyup({code});
  function finger(type,id,x,y,button='fire') {
    const target={closest:selector=>selector==='button'?elements[button]:null};
    pointer['pointer'+type]({pointerType:'touch',pointerId:id,clientX:x,clientY:y,target,button:0});
  }
  function mouse(type,x,y,button=2) {
    const target={closest:()=>null};
    pointer['pointer'+type]({pointerType:'mouse',pointerId:1,clientX:x,clientY:y,target,button});
    if(type==='up')keys.mouseup({button});
  }
  const chord=down=>down ? pointer.mousedown({button:0,buttons:3,target:{closest:()=>null}}) :
    keys.mouseup({button:0,buttons:2});
  function unlockMouse() {document.pointerLockElement=null;events.pointerlockchange();}
  function lockMouse() {
    document.pointerLockElement=elements.game;
    events.pointerlockchange();
    return (movementX,movementY)=>events.mousemove({movementX,movementY});
  }
  return {draw,press,release,receive,sounds,inputs,elements,finger,navigation,mouse,lockMouse,unlockMouse,chord};
}

async function scopedSession() {
  const game=ArenaGame.createDuel(world);
  Object.assign(game.peek()[0],ArenaGame.freshArms(3));
  const f=await session(game);
  f.elements.fire.getBoundingClientRect=()=>({left:570,top:210,width:60,height:60});
  return f;
}

test('holding Aim tracks immediately outside the Fire path without latching or firing on release',async()=>{
  const f=await scopedSession();
  f.finger('down',2,540,185,'aim');
  f.draw(67);f.draw(51);
  const before=f.elements.lastFrame.me.yaw;
  assert.equal(f.elements.lastFrame.fx.zoom,6);
  const count=f.inputs.length;
  f.finger('move',2,520,185,'aim');
  f.draw(4);
  const after=f.elements.lastFrame;
  assert.equal(f.inputs.length,count,'tracking should not need another input tick');
  assert.ok(Math.abs(ArenaMotion.wrap(after.fx.view.yaw-before)+20*3/720/6**.86)<1e-8);
  f.finger('move',2,600,240,'aim');
  f.draw(42);
  f.finger('up',2,540,185,'aim');
  f.draw(20);
  assert.equal(f.inputs.at(-1).aim,false);
  assert.ok(f.inputs.every(c=>!c.fire));
});

test('sliding from Aim to Fire in small steps preserves the line of sight until the trigger',async()=>{
  const f=await scopedSession();
  const before=f.elements.lastFrame.me.yaw;
  f.finger('down',2,540,185,'aim');
  for(const d of [.1,.25,.5,1]) {
    f.finger('move',2,540+60*d,185+55*d,'aim');
    f.draw(17);
    assert.equal(f.inputs.at(-1).yaw,before);
    assert.equal(f.inputs.at(-1).fire,d===1);
  }
  f.finger('move',2,580,240,'aim');f.draw(17);
  assert.notEqual(f.inputs.at(-1).yaw,before);
});

test('scope responds between 60 Hz ticks with or without mouse lock and keeps the same full-zoom sensitivity',async()=>{
  const f=await scopedSession();
  f.mouse('down',440,300);
  f.draw(8);
  assert.equal(f.inputs.length,0);
  assert.ok(Math.abs(f.elements.lastFrame.me.ads-.15*8*60/1000)<1e-8);
  f.draw(51);f.draw(59);
  const before=f.elements.lastFrame.fx.view;
  assert.equal(f.elements.lastFrame.fx.zoom,6);
  f.mouse('move',453,300);f.draw(4);
  const unlocked=f.elements.lastFrame.fx.view;
  assert.ok(Math.abs(ArenaMotion.wrap(unlocked.yaw-before.yaw)-13*.004/6**.86)<1e-8);
  const move=f.lockMouse();
  f.mouse('move',467,300);move(14,0);f.draw(4);
  const locked=f.elements.lastFrame.fx.view;
  assert.ok(Math.abs(ArenaMotion.wrap(locked.yaw-unlocked.yaw)-14*.0022/6**.86)<1e-8);
  f.mouse('up',467,300);f.draw(17);
  assert.ok(f.inputs.every(c=>!c.fire));
  assert.equal(f.inputs.at(-1).aim,false);
});

test('iron sight magnification reaches the weapon pose without a second smoothing delay',async()=>{
  const game=ArenaGame.createDuel(world);
  Object.assign(game.peek()[0],ArenaGame.freshArms(4));
  const f=await session(game);
  f.mouse('down',440,300);
  f.draw(68);f.draw(50);
  assert.equal(f.elements.lastFrame.me.ads,1);
  assert.equal(f.elements.lastFrame.fx.zoom,ArenaGame.WEAPONS[4].zoom);
  f.mouse('up',440,300);
  f.draw(55);f.draw(50);
  assert.equal(f.elements.lastFrame.me.ads,0);
  assert.equal(f.elements.lastFrame.fx.zoom,1);
});

test('a fast left click during a scoped sweep fires once at the press angle even if both buttons are released',async()=>{
  const f=await scopedSession();
  f.mouse('down',440,300);
  const move=f.lockMouse();
  f.draw(60);f.draw(60);
  const initial=f.elements.lastFrame.fx.view;
  move(32,-15);
  f.chord(true);
  move(84,32);
  f.chord(false);
  f.mouse('up',440,300);
  f.draw(84);
  const shots=f.inputs.filter(c=>c.fire),scale=.0022/6**.86;
  assert.equal(shots.length,1);
  assert.ok(shots[0].aim);
  assert.ok(Math.abs(ArenaMotion.wrap(shots[0].yaw-initial.yaw)-32*scale)<1e-8);
  assert.ok(Math.abs(shots[0].pitch-initial.pitch-15*scale)<1e-8);
  assert.ok(Math.abs(ArenaMotion.wrap(f.inputs.at(-1).yaw-initial.yaw)-116*scale)<1e-8);
  assert.equal(f.inputs.at(-1).aim,false);
});

test('acquiring mouse lock preserves only the initial tap and cancellation or lock loss clears pending shots',async()=>{
  for (const end of ['up','cancel','unlock']) {
    const f=await session(),initial=f.elements.lastFrame.fx.view;
    f.mouse('down',440,300,0);
    const move=f.lockMouse();
    move(57,33);
    if (end==='unlock') f.unlockMouse();
    else f.mouse(end,440,300,0);
    for(let i=0;i<4;i++)f.draw(84);
    const shots=f.inputs.filter(c=>c.fire);
    assert.equal(shots.length,end==='up'?1:0,end);
    if(shots.length)assert.equal(shots[0].yaw,initial.yaw);
  }
});

test('stationary navigation reuses both canvases, walking redraws the radar and looking redraws both',async()=>{
  const f=await session();
  f.draw(80);f.draw(80);
  assert.deepEqual(f.navigation,{radar:1,compass:1});
  f.press('KeyW');f.draw(80);
  assert.deepEqual(f.navigation,{radar:2,compass:1});
  f.finger('down',1,600,240,null);
  f.finger('move',1,662,240,null);
  f.finger('up',1,662,240,null);
  f.draw(80);
  assert.deepEqual(f.navigation,{radar:3,compass:2});
});

test('a tap shorter than a frame fires once at the initial bearing, not the end of the drag',async()=>{
  const f=await session();
  f.draw(17);
  const initial=f.inputs.at(-1);
  f.finger('down',1,600,240);
  f.finger('move',1,662,210);
  f.finger('up',1,662,210);
  f.draw(84);
  const shots=f.inputs.filter(c=>c.fire);
  assert.equal(shots.length,1);
  assert.equal(shots[0].yaw,initial.yaw);
  assert.equal(shots[0].pitch,initial.pitch);
  assert.ok(Math.abs(f.inputs.at(-1).yaw-initial.yaw)>.1);
  assert.equal(f.inputs.at(-1).fire,false);
});

test('cancelling a slide onto Fire before the next frame discards the queued shot and aim',async()=>{
  const f=await session();
  f.elements.fire.getBoundingClientRect=()=>({left:570,top:210,width:60,height:60});
  f.finger('down',2,540,185,'aim');
  f.finger('move',2,600,240,'aim');
  f.finger('cancel',2,600,240,'aim');
  f.draw(84);
  assert.equal(f.inputs.length,5);
  assert.ok(f.inputs.every(c=>!c.fire && !c.aim));
});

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
  assert.deepEqual(f.sounds,['draw 5','jump']);
  for(let i=0;i<17;i++)game.step();
  game.peek()[1].ammo--;
  game.step([null,{reload:true}]);f.receive(300);f.receive(0);
  assert.deepEqual(f.sounds,['draw 5','jump','belt']);
  game.throwFrom(1,{yaw:Math.PI,pitch:.1});f.receive(17);f.receive(0);
  assert.deepEqual(f.sounds.slice(-2),['pinpull','toss']);
  for(let i=0;i<ArenaGame.FRAG_FUSE;i++)game.step();
  f.receive(2200);f.receive(0);
  assert.equal(f.sounds.filter(k=>k==='shock').length,1);
  assert.equal(f.sounds.filter(k=>k==='pinpull').length,1);
});

test('distinct handling follows the chosen weapon and a switch cancels local reload foley',async()=>{
  for (const slot of ArenaGame.WEAPONS.keys()) {
    const game=ArenaGame.createDuel(world);
    Object.assign(game.peek()[0],ArenaGame.freshArms((slot+1)%6),{ammo:1,reload:45});
    const f=await session(game);
    f.press('Digit'+(slot+1));f.draw(18);
    assert.deepEqual(f.sounds.slice(0,2),['cancel','draw '+slot]);
  }
});

test('ammo case pickup cancels a pending reload and does not repeat its chime',async()=>{
  const game=ArenaGame.createDuel(world),f=await session(game);
  const site=ArenaGame.layout(world).supplies.find(s=>s.kind==='ammo');
  Object.assign(game.peek()[0],{x:site.x,y:site.y+world.eye,z:site.z,ammo:2,reload:42});
  game.step();f.receive(17);f.receive(0);
  assert.deepEqual(f.sounds,['cancel','pickup']);
});

test('each firearm sends the same burst and aim at 30, 60 and 144 frames per second',async()=>{
  const peaks=[];
  for(let weapon=0;weapon<ArenaGame.WEAPONS.length;weapon++) {
    const traces=[];
    for(const hz of [30,60,144]) {
      const game=ArenaGame.createDuel(world);
      Object.assign(game.peek()[0],ArenaGame.freshArms(weapon));
      const f=await session(game);
      f.press('KeyF');
      for(let i=0;i<hz;i++)f.draw(1000/hz);
      assert.ok(f.inputs.length>=59);
      const trace=f.inputs.slice(0,59).map(p=>[p.fire,p.pitch]);
      assert.ok(trace[0][0] && trace[0][1]===0,'first round must hit the unperturbed sight line');
      assert.ok(trace[1][1]>.004 && trace[2][1]<trace[1][1]);
      if(!traces.length)peaks.push(trace[1][1]);
      else assert.deepEqual(trace,traces[0],ArenaGame.WEAPONS[weapon].name+' at '+hz+' Hz');
      traces.push(trace);
    }
  }
  assert.ok(peaks[2]>peaks[0] && peaks[0]>peaks[1],'different weapons carry different impulses');
});

test('only confirmed hits show damage, with one total for a burst and no replay on retries',async()=>{
  const game=ArenaGame.createDuel(world);
  const f=await session(game);
  f.press('KeyF');f.draw(17);
  assert.equal(f.elements.damage.style.opacity,0);
  let sent=0;
  for(let i=0;i<27;i++){
    game.step([f.inputs[sent++]]);
    f.receive(0,'play',sent);
    f.receive(0,'play',sent);
    f.draw(17);
    const taken=100-game.peek()[1].hp;
    if(taken>0)assert.equal(f.elements.damage.textContent,String(taken));
  }
  assert.equal(f.elements.damage.textContent,'100');
  assert.ok(f.elements.damage.style.opacity>0);
  for(let i=0;i<6;i++)f.draw(100);
  assert.equal(f.elements.damage.style.opacity,0);
});

test('a death does not send stale controls and clears recoil on return',async()=>{
  const game=ArenaGame.createDuel(world);
  const f=await session(game);
  f.press('KeyF');f.draw(17);
  assert.equal(f.inputs[0].life,0);
  Object.assign(game.peek()[0],{deaths:1,hp:0,respawn:1});
  f.receive(17);f.draw(83);
  assert.equal(f.inputs.length,1);
  game.step();f.receive(0);f.draw(17);
  const command=f.inputs.at(-1);
  assert.equal(command.life,1);
  assert.equal(command.pitch,0);
  assert.equal(command.yaw,game.peek()[0].yaw);
  assert.ok(!command.fire && !command.pulses.length);
});

test('released countdown taps cannot fire or jump, but held movement starts immediately',async()=>{
  const f=await session();
  f.receive(0,'countdown');
  f.press('KeyW');
  for(const key of ['Space','KeyF','KeyR']){f.press(key);f.release(key);}
  f.receive(17,'play');f.draw(17);
  const cmd=f.inputs[0];
  assert.ok(!cmd.fire && !cmd.jump && !cmd.reload && !cmd.pulses.length);
  assert.equal(cmd.forward,1);
});

test('a short remote muzzle flash gets one visible frame on slow devices',async()=>{
  const game=ArenaGame.createDuel(world);
  Object.assign(game.peek()[1],ArenaGame.freshArms(1));
  const f=await session(game);
  game.step([null,{fire:true,pitch:.8}]);
  f.receive(1);f.draw(66);
  const first=f.elements.lastFrame.fx;
  assert.equal(first.flashes[1],first.now);
  f.draw(66);
  const next=f.elements.lastFrame.fx;
  assert.equal(next.now-next.flashes[1],66);
});
