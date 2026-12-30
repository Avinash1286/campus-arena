'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,WEAPONS,layout,closest,sight,shotRay}=require('../server/duel');
const motion=require('../src/arena/movement');
const {stepMove,GRAVITY,METERS_PER_UNIT,TICK_RATE:hz,feet,contact}=motion;
const flat={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
  places:[{name:'Basketball court',anchor:[0,0,0]}]};
const close=(a,b,tol=1e-7)=>assert.ok(Math.abs(a-b)<tol,a+' vs '+b);

test('a jump follows the scale-adjusted ballistic arc at fixed 60 Hz',()=>{
  const game=createDuel(flat),p=game.peek()[0],start=p.y;
  const speed=Math.sqrt(12*GRAVITY);
  close(GRAVITY*METERS_PER_UNIT,9.81);
  for(let n=1;n<54;n++){
    game.step([{jump:n===1}]);
    const t=n/hz;
    close(game.peek()[0].y,start+speed*t-GRAVITY*t*t/2);
    close(game.peek()[0].vy,speed-GRAVITY*t);
  }
  game.step();
  assert.equal(game.peek()[0].grounded,true);
  close(game.peek()[0].y,start);
});

test('traction, braking and slide friction bound motion without instant reversal',()=>{
  const {walker}=layout(flat);
  let p=createDuel(flat).peek()[0];
  const initial=stepMove(walker,flat,p,{forward:1,sprint:true});
  assert.ok(initial.vz<0 && initial.vz>-2);
  for(let k=0;k<60;k++)p=stepMove(walker,flat,p,{forward:1,sprint:true});
  close(p.vz,-46);
  assert.ok(stepMove(walker,flat,p,{forward:-1}).vz<0);
  const original=feet(p,flat);
  for(let k=1;k<=30;k++) {
    p=stepMove(walker,flat,p,{yaw:Math.PI/2,right:1,duck:true});
    assert.ok(p.slide>0);
    close(p.vz,-46+k*.61*GRAVITY/hz);
    close(p.vx,0);
    close(feet(p,flat),original);
  }
  p=stepMove(walker,flat,p,{duck:false});
  assert.equal(p.slide,0);
});

test('body contact removes closing speed, preserves tangential momentum and cannot push through walls',()=>{
  const {walker}=layout(flat);
  const [a,b]=createDuel(flat).peek();
  Object.assign(a,{x:0,z:0,vx:8,vz:7});
  Object.assign(b,{x:3,z:0,vx:-6,vz:-4});
  assert.ok(contact(walker,flat,a,b));
  close(a.vx,1);close(b.vx,1);
  close(a.vz,7);close(b.vz,-4);
  close(b.x-a.x,3.58);
  const wall={...flat,boxes:[[6,0,.5,6,1,0]],cover:[13]};
  a.x=0;b.x=3;
  contact(layout(wall).walker,wall,a,b);
  assert.ok(b.x<=3.0001);
  close(b.x-a.x,3.58);
  a.respawn=25;
  assert.equal(contact(walker,flat,a,b),false);
});

test('a stationary player pushed off a low fence on rejoin falls in prediction and on the server',()=>{
  const world={...flat,boxes:[[0,0,.175,8,1,0]],cover:[4.15]};
  const {walker}=layout(world),game=createDuel(world);
  const [a,b]=game.peek();
  // Both capsules rest on the rail before the returning seat becomes solid.
  Object.assign(a,{x:-2.6,z:0,y:world.eye+4.15});
  Object.assign(b,{x:-.6,z:0,y:world.eye+4.15});
  game.setAway(0,true);
  game.step();
  game.setAway(0,false);
  let local={...game.peek()[0]};
  const remote=game.peek()[1],before={...remote};
  assert.ok(contact(walker,world,local,remote,true));
  assert.deepEqual(remote,before);
  game.step();
  assert.equal(local.grounded,false);
  assert.equal(game.peek()[0].grounded,false);
  assert.equal(game.peek()[1].grounded,true);
  for(let i=0;i<24;i++){
    local=stepMove(walker,world,local);
    game.step();
    close(local.y,game.peek()[0].y);
  }
  assert.ok(local.grounded && game.peek()[0].grounded);
  close(feet(local,world),walker.floor([local.x,local.z]));
  close(feet(game.peek()[1],world),4.15);
});

test('optics ease along the collision-limited shoulder path to the eye and back',()=>{
  const wall={...flat,boxes:[[0,52,12,.2,1,0]],cover:[30]};
  for (const world of [flat,wall]) {
    const {walker}=layout(world),p=createDuel(world).peek()[0];
    for (const weapon of [0,1,3,5]) {
      const view=ads=>motion.camera(walker,world,{...p,weapon,ads},true);
      const hip=view(0);
      if (world===wall) assert.ok(hip.distance>6 && hip.z<51);
      else close(hip.distance,Math.hypot(4.3,3.6,18));
      const mid=view(.36);
      for (const k of ['x','y','z']) close(mid[k],(hip[k]+p[k])/2);
      // Cover less than 0.1% of the path in either end's first 1% of aim.
      assert.ok(view(.0072).distance>hip.distance*.999);
      assert.ok(view(.7128).distance<hip.distance*.001);
      const path=[0,.18,.36,.54,.72].map(ads=>view(ads).distance);
      assert.ok(path.slice(1).every((d,i)=>d<path[i]));
      assert.equal(path.at(-1),0);
      assert.equal(view(1).distance,0);
    }
  }
  // The pump and pistol still tighten the over-shoulder view.
  for (const weapon of [2,4]) {
    const p={...createDuel(flat).peek()[0],weapon,ads:1};
    const v=motion.camera(layout(flat).walker,flat,p,true);
    close(v.x-p.x,2.7);close(v.y-p.y,2.1);close(v.z-p.z,11);
  }
});

test('third-person optic shots and pings use the eye ray and cannot bypass thin cover',()=>{
  const wall={...flat,boxes:[[0,30,1.5,.025,1,0]],cover:[20]};
  for (const weapon of [0,1,3,5]) for (const world of [flat,wall]) {
    const game=createDuel(world,null,[0,1],'solo',[weapon]),{walker}=layout(world);
    // The fifth aim tick reaches .75. Fire before the zoom animation finishes.
    for (let tick=1;tick<=7;tick++) {
      game.step([{aim:true,third:true,fire:tick===5}]);
      const players=game.peek(),p=players[0],dir=sight(world,p,true,players,0);
      const mark=third=>motion.mark(walker,world,p,0,{yaw:0,pitch:0,third},tick);
      if (world===wall) {
        close(mark(true).z,30.025);
        close(closest(world,p,dir,players,0).point.z,30.025);
      }
      if (p.ads>=.72) {
        assert.deepEqual(dir,motion.direction(p.yaw,p.pitch));
        assert.deepEqual(mark(true),mark(false));
      }
    }
    assert.equal(game.peek()[1].hp,world===wall ? 100 : Math.max(0,100-WEAPONS[weapon].critical));
    let distance=0;
    for (let tick=0;tick<6;tick++) {
      game.step([{third:true}]);
      const v=motion.camera(walker,world,game.peek()[0],true);
      assert.ok(v.distance>=distance);
      distance=v.distance;
    }
    close(distance,Math.hypot(4.3,3.6,18));
  }
});

test('a fast projectile sweeps thin cover, falls with gravity and travels before impact',()=>{
  const game=createDuel(flat),shooter=game.peek()[0];
  game.step([{fire:true,yaw:1.51,pitch:.15}]);
  const first=game.checkpoint().flights[0];
  assert.ok(first);
  assert.ok(Math.hypot(first.x-shooter.x,first.y-shooter.y,first.z-shooter.z)<40);
  const dir=shotRay(game.peek()[0],motion.direction(1.51,.15),0);
  for(let j=0;j<11;j++)game.step();
  const arc=game.checkpoint().flights[0],t=12/hz;
  close(arc.y,shooter.y+dir[1]*WEAPONS[0].speed*t-GRAVITY*t*t/2);
  close(arc.vy,dir[1]*WEAPONS[0].speed-GRAVITY*t);
  const blocked=createDuel({...flat,boxes:[[0,-4,6,.025,1,0]],cover:[15]});
  blocked.step([{fire:true}]);
  assert.equal(blocked.snapshot().events.length,1);
  blocked.step();
  const event=blocked.snapshot().events.find(e=>e.end);
  assert.ok(event);
  close(event.end[2],-4,.0626);
  assert.deepEqual(event.hits,[]);
  assert.equal(blocked.peek()[1].hp,100);
});

test('head and body volumes stay distinct when crouching, with falloff and six independent magazines',()=>{
  const {players}=createDuel(flat).snapshot();
  const [a,b]=players;
  const head=closest(flat,a,[0,0,-1],players,0);
  assert.equal(head.critical,true);
  assert.equal(closest(flat,{...a,y:a.y-3},[0,0,-1],players,0).critical,false);
  assert.equal(closest(flat,{...a,x:1.4},[0,0,-1],players,0).id,-1);
  b.crouch=1;b.y-=3.25;
  assert.equal(closest(flat,a,[0,0,-1],players,0).id,-1);
  assert.equal(closest(flat,{...a,y:b.y},[0,0,-1],players,0).critical,true);
  assert.equal(new Set(WEAPONS.map(w=>w.kind)).size,6);
  for (const [i,gun] of WEAPONS.entries()) {
    const game=createDuel(flat);
    for(let j=0;j<20;j++)game.step([{weapon:i,aim:true}]);
    game.step([{weapon:i,aim:true,fire:true}]);
    assert.equal(game.peek()[0].ammo,gun.mag-1);
    const state=game.checkpoint();
    assert.equal(state.flights.length,gun.pellets);
    game.step([{weapon:i,reload:true}]);
    assert.equal(game.peek()[0].reload,gun.reload);
    for(let j=0;j<gun.reload;j++)game.step();
    assert.equal(game.peek()[0].ammo,gun.mag);
  }
});
