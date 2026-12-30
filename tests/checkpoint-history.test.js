'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pack,unpack}=require('../server/checkpoint.js');

function roundTrip(history,codec) {
  const state={base:83,seats:[],match:{tick:220,history}};
  const before=structuredClone(state);
  const packed=pack(state,codec);
  assert.equal(packed.codec,codec ?? 2);
  assert.deepEqual(state,before);
  const stored=JSON.parse(JSON.stringify(packed));
  const copy=structuredClone(stored);
  const restored=unpack(stored);
  assert.deepEqual(stored,copy);
  assert.deepEqual(restored,before);
  return {stored:stored.match.history,restored:restored.match.history};
}

test('existing codec 1 rows and repeated poses survive migration in either direction',()=>{
  // Literal journal data keeps this test independent of the current writer.
  const a=[-18123,75,20401,0,3],b=[22400,130,-9480,9,4],c=[22412,121,-9490,9,4];
  const legacy=[[a,b],1,[1,c],[null,1],[a,null]];
  const history=unpack({base:83,codec:1,seats:[],match:{history:legacy}}).match.history;
  assert.deepEqual(history,[[a,b],[a,b],[a,c],[null,c],[a,null]]);
  const {restored}=roundTrip(history);
  assert.notEqual(restored[0],restored[1]);
  assert.notEqual(restored[0][0],restored[1][0]);
  assert.notEqual(restored[1][0],restored[2][0]);
  assert.deepEqual(roundTrip(restored,1).stored,legacy);
});

test('signed pose deltas preserve every component at and beyond packing limits',()=>{
  const origin=[-18627,407,9820,0,2];
  const history=[];
  for(const dx of [-64,-63,-1,0,1,63,64])
    for(const dz of [-64,-63,-1,0,1,63,64])
      for(const dy of [-128,-127,-2,-1,0,1,2,127,128])
        history.push([origin.slice()],[[origin[0]+dx,origin[1]+dy,origin[2]+dz,0,2]]);
  roundTrip(history,2);
});

test('a life change, crouch, large jump or missing pose resets the correct seat only',()=>{
  const poses=[
    [501,64,-135,0,1],[502,63,-136,0,1],[502,63,-136,0,2],
    [502,63,-136,7,2],[502,63,-136,64,2],[502,704,-136,64,2],
    [500,589,-135,64,2],null,[18602,-41,7810,0,3],[18603,-42,7811,0,3]
  ];
  const history=poses.map((pose,t)=>[pose,[5000-t,90+t,-3080+t,0,0]]);
  roundTrip(history,1);
  roundTrip(history,2);
});

test('eight moving players fit in less than half the legacy rewind bytes without drift',()=>{
  const history=Array.from({length:22},(_,t)=>Array.from({length:8},(_,i)=>[
    15920+700*i+(i-4)*t,75+2*t*(21-t),-18996+i*600-(i+1)*t,0,i%3
  ]));
  const legacy=roundTrip(history,1);
  const current=roundTrip(legacy.restored);
  assert.ok(JSON.stringify(current.stored).length*2<JSON.stringify(legacy.stored).length);
  // Rolling off the first tick must leave the new first row self-contained.
  roundTrip(current.restored.slice(1),2);
});
