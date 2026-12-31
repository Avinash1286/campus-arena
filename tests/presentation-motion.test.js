'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,TICK_RATE}=require('../server/duel');
const {GRAVITY}=require('../src/arena/movement');
const prediction=require('../src/arena/predict');

const ms=1000/TICK_RATE;
const world={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
  places:[{name:'Basketball court',anchor:[0,0,0]}]};
const [self,rival]=createDuel(world).snapshot().players;
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b);

function fixture() {
  const model=prediction.create(world,0);
  function update(tick,pose) {
    const players=[self,{...rival,...pose}];
    model.update({round:1,ack:0,match:{tick,players}},tick*ms);
  }
  function sample(tick,step=1) {
    const {players,viewTick}=model.sample(tick*ms,step*ms,1,0,0);
    return {p:players[1],viewTick};
  }
  return {sample,update};
}

test('remote feet stay planted until the actual jump tick between sparse snapshots',()=>{
  const {sample,update}=fixture();
  const impulse=Math.sqrt(2*GRAVITY*6);
  const height=s=>rival.y+s*(impulse-.5*GRAVITY*s);
  const launch=8,flight=(12-launch)/TICK_RATE;
  update(0,{});
  update(12,{grounded:false,y:height(flight),vy:impulse-GRAVITY*flight});
  let planted=false,air=false;
  for(let n=12;n<=16;n+=.5) {
    const {p,viewTick}=sample(n,.5);
    const s=(viewTick-launch)/TICK_RATE;
    if(s<0) {
      planted=true;
      assert.equal(p.grounded,true);
      close(p.vy,0);
      close(p.y,rival.y);
    } else {
      air=true;
      assert.equal(p.grounded,false);
      close(p.vy,impulse-GRAVITY*s);
      close(p.y,height(s));
    }
  }
  assert.ok(planted && air);
});

test('a landing does not plant the feet or stop the fall several frames early',()=>{
  const {sample,update}=fixture();
  const landing=9/TICK_RATE,vy=-11;
  const height=s=>rival.y-(landing-s)*(vy-.5*GRAVITY*(landing+s));
  update(0,{grounded:false,vy,y:height(0)});
  update(12,{});
  let falling=false,landed=false;
  for(let n=12;n<18;n+=.5) {
    const {p,viewTick}=sample(n,.5),s=viewTick/TICK_RATE;
    if(s<landing) {
      falling=true;
      assert.equal(p.grounded,false);
      close(p.vy,vy-GRAVITY*s);
      close(p.y,height(s));
    } else {
      landed=true;
      assert.equal(p.grounded,true);
      close(p.vy,0);
      close(p.y,rival.y);
    }
  }
  assert.ok(falling && landed);
});

test('opponent stride velocity follows the interpolated movement clock during braking',()=>{
  const {sample,update}=fixture();
  update(0,{vx:21,vz:-18});
  update(12,{x:2.6,z:rival.z-2.4,vx:5,vz:-6});
  const {p,viewTick}=sample(12);
  const s=viewTick/TICK_RATE;
  close(p.vx,21-80*s);
  close(p.vz,-18+60*s);
  close(p.x,21*s-40*s*s);
  close(p.z,rival.z-18*s+30*s*s);
});

test('a prediction miss greater than twelve units eases back, but a new spawn never glides',()=>{
  const {sample,update}=fixture();
  update(0,{vx:46});
  let old;
  for(let n=0;n<32;n++)old=sample(n).p;
  // The rival hit an obstacle or another player and turned while packets stalled.
  update(32,{x:-12,vx:-46});
  const corrected=sample(32).p;
  assert.ok(old.x>11 && corrected.x<old.x && old.x-corrected.x<3);
  for(let n=33;n<=70;n++) {
    if(n%3===0)update(n,{x:-12});
    const {p}=sample(n);
    if(n===70)close(p.x,-12);
  }
  update(71,{x:99});
  close(sample(71).p.x,99);
  update(72,{deaths:1,respawn:1,x:99});
  assert.equal(sample(72).p.respawn,1);
  update(73,{deaths:1,x:93});
  close(sample(73).p.x,93);
});
