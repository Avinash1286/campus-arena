'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeWalker}=require('../src/walk/core.js');
const {people,create}=require('../src/arena/locals.js');
const {build,distances,cell}=require('../src/arena/navigation.js');
const roam=require('../src/arena/roam.js');
const world=require('../dist/arena/world.json');
const walker=makeWalker(world),gate=roam.create(world,walker).mine;
const away={x:0,y:world.eye+.7,z:0};

test('campus locals and their stops are reachable on foot from the Free roam gate',()=>{
  const locals=create(world,walker);
  assert.equal(locals.nearest(gate)?.id,'tara');
  assert.equal(new Set(people.map(p=>p.id)).size,7);
  assert.equal(new Set(people.map(p=>p.color)).size,7);
  assert.equal(new Set(people.map(p=>p.emotion)).size,7);
  const nav=build(world,walker,gate.x,gate.z),steps=distances(nav,gate);
  for(const p of locals.actors) {
    assert.ok(p.npc && p.name && p.place && !p.talking);
    assert.match(p.color,/^#[a-f0-9]{6}$/i);
    for(const [x,z] of p.route) {
      const k=cell(nav,{x,z});
      assert.ok(steps[k]<65535,p.name);
      // A distant nearest cell could still be on the other side of a wall.
      const u=nav.x0+k%nav.width*nav.step,v=nav.z0+Math.floor(k/nav.width)*nav.step;
      assert.ok(Math.hypot(u-x,v-z)<nav.step,p.name);
      const [a,b]=walker.move([u,v],x-u,z-v);
      assert.ok(Math.hypot(a-x,b-z)<.01,p.name);
    }
  }
});

test('Krishna stays beside the white Automation entrance, Rohan on court and Maya by the canteen',()=>{
  const locals=create(world,walker);
  // Entrance viewpoint and door centres from the campus building plans.
  const visitor={x:1028.28,y:10.7,z:817.66};
  const sites=[['krishna',1044.72,824.98,16],['rohan',361,447,27],['maya',1243.54,465.28,22]];
  for(let frame=0;frame<450;frame++) {
    locals.update(away,50);
    assert.equal(locals.nearest(visitor)?.id,'krishna');
    for(const [id,x,z,r] of sites) {
      const p=locals.actors.find(actor=>actor.id===id);
      assert.ok(Math.hypot(p.x-x,p.z-z)<r,id);
    }
  }
});

test('locals walk every leg, stop to rest and stay grounded at variable frame rates',()=>{
  const locals=create(world,walker);
  const visits=locals.actors.map(()=>new Set());
  for(let frame=0;frame<800;frame++) {
    const dt=[16,33,80][frame%3];
    const before=locals.actors.map(p=>[p.x,p.z]);
    locals.update(away,dt);
    locals.actors.forEach((p,i)=>{
      const [x,z]=before[i];
      assert.ok(Math.hypot(p.x-x,p.z-z)<=p.pace*dt/1000+1e-6,p.name);
      assert.ok(walker.clearAtLeast([p.x,p.z],1),p.name);
      assert.equal(p.y,walker.floor([p.x,p.z])+world.eye);
      if(!p.vx && !p.vz)p.route.forEach(([u,v],stop)=>{
        if(Math.hypot(p.x-u,p.z-v)<.05)visits[i].add(stop);
      });
    });
  }
  locals.actors.forEach((p,i)=>assert.equal(visits[i].size,p.route.length,p.name));
});

test('an approaching visitor gets attention, conversation holds the speaker and departure resumes the walk',()=>{
  const locals=create(world,walker),tara=locals.nearest(gate);
  const [x,z]=tara.route[0],visitor={x:x-9,z,y:tara.y-2};
  const other=create(world,walker);
  for(let i=0;i<50;i++)locals.update(visitor,20);
  assert.ok(Math.abs(tara.yaw+Math.PI/2)<.001 && tara.pitch<0);
  assert.equal(tara.talking,false);
  for(let i=0;i<100;i++)locals.update(visitor,60,tara.id);
  assert.deepEqual([tara.x,tara.z,tara.vx,tara.vz],[x,z,0,0]);
  assert.deepEqual(locals.actors.filter(p=>p.talking),[tara]);
  assert.equal(other.nearest(gate).talking,false);
  assert.equal(locals.nearest(away),null);
  for(let i=0;i<100;i++)locals.update(away,60,null);
  assert.equal(tara.talking,false);
  assert.ok(Math.hypot(tara.x-x,tara.z-z)>5);
  assert.equal(other.nearest(gate).z,z);
});

test('a wall blocks nearby conversation, while facing away does not',()=>{
  const area={radius:2.5,eye:10,boxes:[[723,782,16,1,1,0]],cover:[45],discs:[],floors:[]};
  const locals=create(area,makeWalker(area));
  const visitor={x:723,y:10.7,z:788,yaw:Math.PI};
  assert.equal(locals.nearest(visitor),null);
  locals.update(visitor,16,'tara');
  assert.ok(!locals.actors.some(p=>p.talking));
  assert.equal(locals.nearest({...visitor,z:759,yaw:0})?.id,'tara');
  assert.equal(locals.nearest({...visitor,z:751}),null);
});
