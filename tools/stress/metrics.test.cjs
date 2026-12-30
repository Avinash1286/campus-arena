'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pct,Histogram,combine,metrics,counts,grade}=require('./metrics.cjs');
const {options}=require('./run.cjs');
test('the runner only accepts bounded tests on its own loopback deployment',()=>{
  assert.equal(options([]).backend,'worker');
  assert.equal(options(['--rooms=1','--jobs=4']).jobs,1);
  assert.equal(options(['--rooms=25','--jobs=3']).jobs,3);
  for (const arg of ['--target=example','--url=http://127.0.0.1','--port=3001','--jobs=57','--rooms=0','--seconds=-1',
    '--seconds=10000','--backend=example','--seats=9','--profile=true','--http=0','--constructor=test','--delay=NaN']) {
    assert.throws(()=>options([arg]));
  }
  assert.throws(()=>options(['--http','--backend=node']));
  assert.throws(()=>options(['--profile','--backend=node']));
  assert.equal(options([]).light,false);
  assert.equal(options(['--light']).light,true);
  assert.throws(()=>options(['--scenario=drill','--seconds=90']));
});
test('aggregation uses population percentiles and combines histograms before grading',()=>{
  const h=new Histogram(),extra=new Histogram();
  for(let i=0;i<95;i++)h.add(32.5);
  for(let i=0;i<4;i++)extra.add(124.9);
  extra.add(5555);
  h.merge(extra.dump());
  assert.deepEqual(h.summary(),{n:100,avg:91.42,p50:33,p95:33,p99:125,max:5555});
  assert.equal(pct([3,1,5,4,2],.95),5);
});
function sample({seats=8,hz=18,gap=62,latency=24,errors=0,skipped=0}={}) {
  const h=metrics();
  for(let i=0;i<1000;i++){h.rtt.add(latency);h.gap.add(gap);h.ack.add(latency+20);h.generatorLag.add(1);}
  return {seats:Array.from({length:seats},()=>({hz,states:hz*30,activeMs:30000,tickHz:59.94})),
    counters:{...counts(),playSteps:seats*1800,replies:1000,failed:errors,skipped},cpu:15,reasons:{},
    metrics:Object.fromEntries(Object.entries(h).map(([k,v])=>[k,v.dump()]))};
}
test('a failed client generator is separated from network failures',()=>{
  const result=combine([sample({seats:8}),sample({seats:8})]);
  assert.equal(result.active,16);
  assert.equal(result.hz.mean,18);
  assert.deepEqual(grade(result,30),[]);
  assert.deepEqual(grade(combine([sample({skipped:110})]),30),['generator']);
  assert.deepEqual(grade(combine([sample({gap:100,latency:150,hz:14,errors:1})]),30),
    ['update rate','update gap','latency','errors']);
});
test('a good average cannot hide a starved room or simulated clock stall',()=>{
  const slow=sample({seats:2,hz:7});
  slow.seats[0].tickHz=42;
  const result=combine([sample({seats:12,hz:22}),slow]);
  assert(result.hz.mean>=15);
  assert.deepEqual(grade(result,30),['update rate','tick rate']);
  const disconnected=sample();
  disconnected.counters.unexpectedClose++;
  assert.deepEqual(grade(combine([disconnected]),30),['connection or state']);
});
test('light clients keep the wire payload and trigger timing of the full predictor',()=>{
  const world=require('../../dist/arena/world.json');
  const game=require('../../server/duel');
  const match=game.createDuel(world).snapshot();
  const full=require('../../src/arena/predict').create(world,0);
  const fast=require('./light.cjs').create(world,0);
  const start=structuredClone(match);
  for(let i=0;i<300;i++){
    if(i%5===0) {
      const packet={match:{...match,tick:i},ack:Math.max(0,i-3),round:1};
      full.update(packet,i*1000/60);fast.update(packet,i*1000/60);
    }
    const input={forward:1,right:.1,fire:i%2===0,aim:true,reload:i===50,weapon:Math.floor(i/100),
      jump:i%65===0,yaw:0,pitch:0,third:i>=180};
    const a=fast.step(input),b=full.step(input);
    assert.deepEqual(a.cmd,b.cmd);
    assert.equal(a.fired,b.fired);
  }
  assert.deepEqual(match,start);
});
test('reports keep generator-limited and failed trials out of capacity medians',()=>{
  const {summarize,csv,family}=require('./summarize.cjs');
  const group='Full rooms',mode='flags';
  const example=(result,rttP95)=>({result,rttP95,group,mode,rooms:2,seats:8,players:16,resets:1,lost:0});
  const values=[example('Miss',261),example('Pass',85),example('Generator',720),example('Aborted',null)];
  const [result]=summarize(values);
  assert.equal(result.rtt,173);
  assert.equal(result.passes,1);
  assert.equal(result.completed,2);
  assert.equal(result.resets,2);
  assert.equal(result.generator,1);
  assert.equal(result.aborted,1);
  assert.equal(csv([{x:'A,B',y:'s"1'},{x:null,y:0}]),'x,y\r\n"A,B","s""1"\r\n,0\r\n');
  assert.equal(family(options([])),'Full rooms');
  assert.equal(family(options(['--rooms=2','--mode=solo','--seats=2'])),'Duels');
  assert.equal(family(options(['--seconds=600'])),'Endurance');
  assert.equal(family(options(['--profile'])),'D1 timings');
});
test('each suite consists only of valid loopback settings',()=>{
  for(const tests of Object.values(require('./suite.cjs').sets)) {
    assert(tests.length>0);
    for(const args of tests)assert.equal(options(args).out,'');
  }
});
