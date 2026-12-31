'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaMotion=require('../src/arena/movement.js');
const ArenaGame=require('../server/duel.js');
const {makeWalker}=require('../src/walk/core.js');
const source=readFileSync(require.resolve('../src/arena/effects.js'),'utf8');
const createDebris=runInNewContext('Math.random=()=>.5;\n'+source+'\ncreateDebris',{ArenaMotion,ArenaGame});
const player={x:0,y:10.7,z:0,yaw:0,pitch:0,weapon:0,shots:1,vx:0,vy:0,vz:0};

function fixture() {
  const world={eye:10,radius:2.5,boxes:[[0,-12,12,1,1,0]],discs:[],floors:[],cover:[21]};
  const sounds=[];
  const debris=createDebris(makeWalker(world),world,{play:cue=>sounds.push(cue)});
  return {debris,sounds};
}

test('A skipped frame and duplicate timestamp preserve chip, dust and case motion',()=>{
  const a=fixture().debris,b=fixture().debris;
  for(const d of [a,b]) {
    d.impact({x:0,y:8,z:-11},player,false,1000);
    d.brass(player,0,0,1000);
  }
  for(let time=1010;time<=1180;time+=10)a.update(time,10);
  const smooth=a.update(1180,0),stalled=b.update(1180,100);
  assert.equal(stalled.length,smooth.length);
  for(const kind of ['case','chip','dust']) {
    const p=stalled.find(item=>item.kind===kind),q=smooth.find(item=>item.kind===kind);
    assert.ok(p && q,kind);
    for(const field of ['x','y','z','vx','vy','vz','angle'])
      assert.ok(Math.abs(p[field]-q[field])<1e-8,kind+' '+field);
    if(kind==='dust')assert.ok(p.vz>0 && p.vz<1.4);
  }
  const snapshot=structuredClone(stalled);
  assert.deepEqual(structuredClone(b.update(1180,16)),snapshot);
});

test('Catching up after a stall preserves bounces and leaves spent brass resting flat without stale audio',()=>{
  const {debris,sounds}=fixture();
  debris.brass(player,0,0,1000);
  const [b]=debris.update(1024,24);
  debris.update(1934,100);
  assert.equal(b.bounces,1);
  assert.ok(b.y>.8 && b.y<2);
  assert.deepEqual(sounds,[]);
  debris.update(2460,100);
  assert.ok(b.settled);
  assert.ok(Math.abs(b.y-.755)<.01);
  assert.ok(Math.abs(Math.sin(b.angle))<1e-8);
  assert.deepEqual([b.vx,b.vy,b.vz,b.spin],[0,0,0,0]);
  assert.deepEqual(sounds,[]);
});
