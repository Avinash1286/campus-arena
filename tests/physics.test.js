'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,WEAPONS,layout,closest,shotRay}=require('../server/duel');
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
