'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeWalker}=require('../src/walk/core');
const {stepMove,TICK_RATE,GRAVITY}=require('../src/arena/movement');
const flat={radius:2.5,eye:10,boxes:[],discs:[],floors:[]};
const walker=makeWalker(flat);
const start=Object.freeze({x:0,y:10.7,z:0,yaw:0,pitch:0,vx:0,vy:0,vz:0,grounded:true});
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} vs ${b}`);

test('a short run-up never shortens a jump or erases lateral momentum',()=>{
  let previous=0;
  for(const speed of [0,1,6,7.99,8,8.01,12,18,20,22,28,35,46]) {
    const next=stepMove(walker,flat,{...start,vz:-speed},{forward:1,sprint:true,jump:true});
    assert.ok(-next.vz>=previous-1e-8 && -next.vz<=46);
    close(next.vy,Math.sqrt(12*GRAVITY)-GRAVITY/TICK_RATE);
    assert.ok(!next.grounded && !next.sprint && !next.slide);
    previous=-next.vz;
  }
  const sideways={...start,vx:7};
  const walking=stepMove(walker,flat,sideways,{forward:1});
  const launch=stepMove(walker,flat,sideways,{forward:1,jump:true});
  close(launch.vx,walking.vx);
  assert.ok(Math.hypot(launch.vx,launch.vz)<=22);
  close(stepMove(walker,flat,start,{forward:.2,jump:true}).vz,-.2*28);
});

test('a released stick coasts under drag in flight and partial steering is weaker',()=>{
  let p=stepMove(walker,flat,{...start,vz:-46},{forward:1,sprint:true,jump:true});
  const light=stepMove(walker,flat,p,{right:.25});
  const hard=stepMove(walker,flat,p,{right:1});
  const passive=stepMove(walker,flat,p,{});
  const correction=q=>Math.hypot(q.vx-passive.vx,q.vz-passive.vz);
  close(correction(light)*4,correction(hard));
  for(let frame=1;frame<53;frame++) {
    p=stepMove(walker,flat,p,{jump:frame===15});
    assert.equal(p.grounded,false);
    close(p.vz,-46*Math.exp(-.045*frame/TICK_RATE));
    close(p.vy,Math.sqrt(12*GRAVITY)-GRAVITY*(frame+1)/TICK_RATE);
  }
  assert.equal(stepMove(walker,flat,p,{}).grounded,true);
});

test('a partial impact removes normal speed on the same tick and preserves the tangent',()=>{
  for(const angle of [0,.25,Math.PI/4,2.47]) {
    const c=Math.cos(angle),s=Math.sin(angle);
    const world={...flat,boxes:[[3.2*c,3.2*s,.5,30,c,s]]};
    const p={...start,vx:22.4*c-16.8*s,vz:22.4*s+16.8*c};
    const after=stepMove(makeWalker(world),world,p,{right:.8,forward:-.6,yaw:angle});
    close(after.x*c+after.z*s,.2);
    close(after.vx*c+after.vz*s,0);
    close(after.vz*c-after.vx*s,16.8);
  }
});

test('hitting two walls within the same tick cannot rebound or retain blocked speed',()=>{
  const world={...flat,boxes:[[3.2,0,.5,30,1,0],[0,3.1,30,.5,1,0]]};
  const after=stepMove(makeWalker(world),world,{...start,vx:22.4,vz:16.8},{right:.8,forward:-.6});
  close(after.x,.2);close(after.z,.1);
  close(after.vx,0);close(after.vz,0);
});
