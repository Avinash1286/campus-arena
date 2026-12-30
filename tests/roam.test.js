'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeWalker}=require('../src/walk/core.js');
const {create,camera}=require('../src/arena/roam.js');
const motion=require('../src/arena/movement.js');
const world=require('../dist/arena/world.json');
const walker=makeWalker(world);

test('free roam starts inside the gate with the whole avatar in view and a clear path ahead',()=>{
  const model=create(world,walker),p=model.mine;
  assert.ok(walker.clear([p.x,p.z])>10);
  assert.ok(Math.abs(motion.feet(p,world)-walker.floor([p.x,p.z]))<1e-6);
  const view=camera(walker,world,p,true);
  assert.equal(view.distance,26);
  const [dx,dy,dz]=motion.direction(p.yaw,p.pitch);
  assert.ok((p.x-view.x)*dx+(p.z-view.z)*dz>0);
  for(const h of [-world.eye,1.4]) {
    const depth=(p.x-view.x)*dx+(p.z-view.z)*dz+(p.y+h-view.y)*dy;
    const y=((p.y+h-view.y)-depth*dy)/Math.cos(p.pitch);
    assert.ok(Math.abs(y/depth*1.395)<.88,'head and boots must fit in the default view');
  }
  for (let i=0;i<3*motion.TICK_RATE;i++) model.step({forward:1,yaw:p.yaw,sprint:true});
  assert.ok(Math.hypot(model.mine.x-p.x,model.mine.z-p.z)>120);
  assert.ok(model.mine.grounded);
});

test('free roam interpolates the local walker, ignores all weapon inputs and outlasts a round',()=>{
  const model=create(world,walker);
  const walk={forward:1,sprint:true,yaw:.26,pitch:-.1};
  for(let i=0;i<35;i++) model.step(walk);
  const {cmd,previous,p}=model.step({...walk,jump:true,fire:true,reload:true,aim:true,weapon:3});
  assert.equal(p.grounded,false);
  assert.ok(p.vy>0 && p.y>previous.y);
  assert.deepEqual(Object.keys(cmd).sort(),['duck','forward','jump','pitch','right','sprint','yaw']);
  const {me,players}=model.sample(0,0,.5,.84,-.52);
  assert.equal(players.length,1);
  assert.equal(players[0],me);
  assert.equal(me.yaw,.84);
  assert.equal(me.pitch,-.52);
  assert.ok(Math.abs(me.y-(previous.y+p.y)/2)<1e-7);
  for(let i=0;i<181*motion.TICK_RATE;i++) model.step({fire:true,weapon:4});
  assert.ok(model.mine.grounded);
  assert.equal(model.mine.shots,0);
  assert.equal(model.mine.ads,0);
  assert.equal(model.mine.hp,100);
  assert.ok(model.step({jump:true}).p.vy>0);
});

test('roam camera shortens against walls, clears the floor and returns to the eye in first person',()=>{
  const area={radius:2.5,eye:10,boxes:[[0,12,20,1,1,0]],cover:[45],discs:[],floors:[],lawns:[]};
  const floor=makeWalker(area),me={x:0,y:10.7,z:0,yaw:0,pitch:0};
  const cam=camera(floor,area,me,true);
  assert.ok(cam.z>8 && cam.z<10);
  assert.deepEqual(camera(floor,area,me,false),{...me,distance:0});
  const up=camera(floor,area,{...me,yaw:Math.PI,pitch:1.25},true);
  assert.ok(up.y>1.8 && up.y<3);
  const close=camera(floor,area,{...me,z:9},true);
  assert.ok(close.distance>=0 && close.distance<1);
});
