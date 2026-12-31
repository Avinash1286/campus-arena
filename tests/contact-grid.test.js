'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeWalker}=require('../src/walk/core');
const world=require('../dist/arena/world.json');

test('fine movement cells agree with full-square collision in campus geometry',()=>{
  const walker=makeWalker(world);
  let state=78219;
  const random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
  // Use the same ordered solver on the original square as the reference.
  // Include embedded starts, walls at oblique angles and wafer-thin fences.
  for(const b of [...world.boxes,...world.discs]) {
    const point=[b[0]+(b[2]+4)*(2*random()-1),b[1]+((b[3]??b[2])+4)*(2*random()-1)];
    const dx=8*random()-4,dz=8*random()-4;
    assert.deepEqual(walker.move(point,dx,dz),walker.move(point,dx,dz,null,false));
    const skip=shape=>shape===b;
    assert.deepEqual(walker.move(point,dx,dz,skip,true),walker.move(point,dx,dz,skip,false));
  }
});

test('a deep push can reach an obstacle beyond the initial fine cell',()=>{
  const walker=makeWalker({radius:2.5,boxes:[[0,0,14,20,1,0]],discs:[[17,0,1]],floors:[]});
  const start=[1,0];
  assert.equal(walker.contacts(start).discs.length,0);
  assert.equal(walker.near(start).discs.length,1);
  assert.deepEqual(walker.move(start,.1,0),walker.move(start,.1,0,null,false));
});
