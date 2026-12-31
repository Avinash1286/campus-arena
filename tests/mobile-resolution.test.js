'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync(require.resolve('../src/arena/renderer.js'),'utf8');
const createScale=runInNewContext(source+'\ncreateArenaMobileScale');

function phone(pixels=1380000) {
  const sample=createScale();
  const initial=sample(pixels,1000,true);
  let scale=initial;
  function run(frames,dt,active=true) {
    for(let i=0;i<frames;i++)scale=sample(pixels,dt,active);
    return scale;
  }
  return {initial,run};
}

test('mobile Auto starts near 720p without shrinking smaller drawing buffers',()=>{
  assert.equal(phone(640*360).initial,1);
  assert.equal(phone(1280*720).initial,1);
  const {initial,run}=phone();
  assert.equal(Math.round(initial**2*1380000),1280*720);
  assert.equal(run(120,21),initial);
});

test('slow phones react in half a second, bounded by the existing resolution floor',()=>{
  for(const dt of [1000/15,1000/30,25]) {
    const {initial,run}=phone();
    assert.equal(run(Math.ceil(500/dt)-1,dt),initial);
    // The accumulated frame interval may round just shy of 500 ms.
    assert.equal(run(2,dt),initial*.88);
    assert.equal(run(200,dt),.59);
  }
  const {initial,run}=phone();
  for(let i=0;i<10;i++) {
    run(1,1000/60);
    run(1,1000/30);
  }
  assert.equal(run(1,1000/60),initial*.88);
});

test('one-off stalls, a hidden page and a paused camera cannot lower the scale',()=>{
  const {initial,run}=phone();
  run(1,380);
  assert.equal(run(28,16),initial);
  run(10,40);
  run(1,800);
  assert.equal(run(10,40),initial);
  assert.equal(run(50,40,false),initial);
  assert.equal(run(10,40),initial);
});

test('recovery requires sustained headroom at both 60 Hz and 120 Hz',()=>{
  for(const hz of [60,120]) {
    const {run}=phone();
    const low=run(10,50);
    assert.equal(run(hz*2,1000/hz),low);
    assert.equal(run(hz*2,1000/hz),low+.055);
    assert.equal(run(hz*40,1000/hz),1);
  }
});
