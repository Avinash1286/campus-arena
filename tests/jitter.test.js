'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,TICK_RATE,WEAPONS}=require('../server/duel.js');
const {GRAVITY}=require('../src/arena/movement.js');
const prediction=require('../src/arena/predict.js');

const ms=1000/TICK_RATE;
const flat={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
  places:[{name:'Basketball court',anchor:[0,0,0]}]};
const close=(actual,expected,tolerance=1e-6)=>assert.ok(Math.abs(actual-expected)<tolerance,
  actual+' vs '+expected);

// Snapshot gaps in server ticks. The long gap in the burst trace is 600 ms.
const burst=[9,8,7,9,12,8,8,5,9,8,7,7,9,8,10,8,10,36,7,9];
for(const [label,gaps] of [['20 Hz',[3]],['12 Hz',[5]],['6 Hz',[10]],['4 Hz',[15]],['bursty',burst]]) {
  test('remote motion keeps advancing at 120 fps with '+label+' snapshots',()=>{
    const model=prediction.create(flat,0),[me,rival]=createDuel(flat).snapshot().players;
    let next=0,count=0,previous;
    for(let time=0;time<=510;time+=.5) {
      if(time===next) {
        const players=[me,{...rival,x:time*.6,vx:36}];
        model.update({round:1,match:{players,tick:time},ack:0},time*ms);
        next+=gaps[count++%gaps.length];
      }
      const sample=model.sample(time*ms,.5*ms,.5,0,0);
      const {players,viewTick,buffer}=sample;
      close(players[1].x,viewTick*.6);
      if(previous) {
        const step=viewTick-previous.viewTick;
        assert.ok(step>0 && step<=.701,'view advanced '+step+' ticks at '+time);
      }
      if(label==='20 Hz' && time>90) {
        close(buffer,45);
        close(time-viewTick,buffer/ms,.001);
      }
      previous=sample;
    }
  });
}

test('delayed snapshots arriving together cannot rewind the view or permanently inflate its buffer',()=>{
  const model=prediction.create(flat,0),[me,rival]=createDuel(flat).snapshot().players;
  const arrivals=new Map([[0,0],[11,8],[15,15],[28,23],[64,31],[65,49],[66,59],[67,41]]);
  let last=-1;
  for(let time=0;time<=300;time++) {
    const tick=time>=69 && time%3===0 ? time-7 : arrivals.get(time);
    if(tick!==undefined) {
      const players=[me,{...rival,x:tick*.5,vx:30}];
      model.update({round:1,match:{tick,players},ack:0},time*ms);
    }
    const {viewTick,players,buffer}=model.sample(time*ms,ms,1,0,0);
    assert.ok(viewTick>last && viewTick-last<=1.401);
    close(players[1].x,viewTick*.5);
    if(time===64) assert.ok(buffer>100);
    if(time===300) {
      close(buffer,45,.05);
      close(time-viewTick,7+45/ms,.01);
    }
    last=viewTick;
  }
});

test('an outage eases to a stop, respects a thin wall and timestamps shots on the rendered tick',()=>{
  const world={...flat,boxes:[[7,-40,.1,20,1,0]],cover:[22]};
  const model=prediction.create(world,0),match=createDuel(world).snapshot();
  const rival=match.players[1];
  Object.assign(rival,{vx:40,vz:12,vy:18,grounded:false});
  const initial=structuredClone(match);
  model.update({round:1,match,ack:0},0);
  let prev=0;
  for(let n=0;n<=90;n++) {
    const {players,viewTick}=model.sample(n*ms,ms,1,0,0);
    const p=players[1],lead=viewTick/TICK_RATE;
    assert.ok(viewTick>=prev && viewTick<=16);
    close(p.x,Math.min(40*lead,7-.1-world.radius));
    close(p.z,rival.z+12*lead);
    close(p.y,rival.y+18*lead-GRAVITY*lead*lead/2);
    if(n===25) {
      const {cmd,fired}=model.step({yaw:0,pitch:0,fire:true});
      assert.ok(fired);
      assert.equal(cmd.viewTick,Math.round(viewTick));
      assert.equal(cmd.pulses[0][4],cmd.viewTick);
    }
    prev=viewTick;
  }
  close(prev,16,.01);
  assert.deepEqual(match,initial);
});

test('a hidden turn is corrected over multiple frames, but a respawn or teleport snaps immediately',()=>{
  const model=prediction.create(flat,0),[me,rival]=createDuel(flat).snapshot().players;
  function update(tick,pose) {
    model.update({round:1,match:{tick,players:[me,{...rival,...pose}]},ack:0},tick*ms);
  }
  const sample=tick=>model.sample(tick*ms,ms,1,0,0).players[1];
  update(0,{vx:32});
  let old;
  for(let n=0;n<24;n++)old=sample(n);
  update(24,{x:2,vx:-18});
  assert.ok(old.x>6);
  assert.ok(Math.abs(sample(24).x-old.x)<1.14);
  update(25,{x:90});
  close(sample(25).x,90);
  update(26,{x:90,deaths:1,respawn:1});
  assert.equal(sample(26).respawn,1);
  update(27,{x:-30,deaths:1});
  close(sample(27).x,-30);
});

test('two sparse airborne poses retain the jump apex between equal-height endpoints',()=>{
  const model=prediction.create(flat,0),[me,rival]=createDuel(flat).snapshot().players;
  for(const tick of [0,12]) {
    const vy=GRAVITY*(6-tick)/TICK_RATE;
    const players=[me,{...rival,grounded:false,y:15,vy}];
    model.update({round:1,match:{tick,players},ack:0},tick*ms);
  }
  const {players,viewTick}=model.sample(12*ms,ms,1,0,0);
  assert.ok(viewTick>5 && viewTick<8 && players[1].y>15.25);
  close(players[1].vy,GRAVITY*(6-viewTick)/TICK_RATE);
  close(players[1].y,15+.5*GRAVITY*viewTick*(12-viewTick)/TICK_RATE**2);
});

test('input history trimmed during a stall is excluded from the server repeat count',()=>{
  const model=prediction.create(flat,0),match=createDuel(flat).snapshot();
  const [me,rival]=match.players;
  me.vx=28;
  model.update({round:1,match,ack:0},0);
  for(let i=0;i<60;i++)model.step({yaw:0,right:1});
  const players=[{...me,x:14},rival];
  model.update({round:1,match:{tick:30,players},ack:20,repeated:10},60*ms);
  const {me:p,error,queued}=model.sample(60*ms,ms,1,0,0);
  assert.equal(queued,36);
  close(error,0);
  close(p.x,28);
});

test('late ACKs avoid replaying movement twice while the trigger follows local cadence',()=>{
  const model=prediction.create(flat,0),match=createDuel(flat).snapshot();
  const [me,rival]=match.players;
  me.vx=28;
  model.update({match,round:1,ack:0},0);
  const delays=[5,11,8,14,6,7,15,10,9,7,15,6],errors=[],shots=[];
  const interval=WEAPONS[0].interval;
  for(let n=1;n<=360;n++) {
    const {fired}=model.step({yaw:0,right:1,pitch:0,fire:n<=10*interval});
    if(fired)shots.push(n);
    if(n%12===0 && n>=24) {
      // Constant velocity, snapshots at 5 Hz, six ticks in transit on the
      // way back. The server began moving eight ticks after the first input.
      const tick=n-6,ack=tick-delays[(n/12)%delays.length];
      const accepted=Math.min(10,Math.ceil(ack/interval));
      const players=[{...me,x:28*(tick-8)/TICK_RATE,shots:accepted,ammo:me.ammo-accepted},rival];
      model.update({match:{tick,players},round:1,ack},n*ms);
      errors.push(model.sample(n*ms,0,1,0,0).error);
    }
    const {me:p}=model.sample(n*ms,ms,1,0,0);
    assert.equal(p.shots,shots.length);
  }
  assert.deepEqual(shots,Array.from({length:10},(_,i)=>i*interval+1));
  assert.ok(errors.reduce((sum,error)=>sum+error,0)/errors.length<1.2);
  assert.ok(Math.max(...errors)<2.5);
});

test('a seven-unit correction is invisible on arrival and converges without crossing a wall',()=>{
  const wall={...flat,boxes:[[5,40,.1,16,1,0]],cover:[16]};
  const model=prediction.create(wall,0),match=createDuel(wall).snapshot();
  model.update({round:1,match,ack:0},0);
  const [me,rival]=match.players;
  const players=[{...me,x:-7,vx:28},rival];
  model.update({round:1,match:{tick:12,players},ack:0},12*ms);
  const arrived=model.sample(12*ms,0,1,0,0);
  close(arrived.error,7);
  close(arrived.me.x,0);
  let x=0;
  for(let n=13;n<=120;n++) {
    if(n<=36)model.step({right:1,yaw:0});
    const {me:p}=model.sample(n*ms,ms,1,0,0);
    assert.ok(p.x<=5-.1-wall.radius+1e-6);
    assert.ok(Math.abs(p.x-x)<.5);
    x=p.x;
  }
  close(x,5-.1-wall.radius);
  close(x,model.mine.x,.01);
});

test('local practice interpolates a bot smoothly across high refresh panels',()=>{
  for(const hz of [90,120,144,165]) {
    const model=prediction.create(flat,0,true);
    const [me,rival]=createDuel(flat).snapshot().players;
    const frame=1000/hz;
    let previous,last=-1;
    for(let i=0;i<=hz*3;i++) {
      const at=i*frame,tick=Math.floor(at/ms+1e-9);
      if(tick!==last) {
        model.update({round:1,match:{players:[me,{...rival,x:tick*.6,vx:36}],tick},ack:0},tick*ms);
        last=tick;
      }
      const sample=model.sample(at,frame,(at/ms)%1,0,0),x=sample.players[1].x;
      if(i>=hz) {
        close(sample.buffer,ms);
        assert.ok(x-previous>0 && Math.abs((x-previous)-36/hz)<.01,'jump or hold at '+hz+' Hz');
        assert.ok(sample.viewTick<=tick && at/ms-sample.viewTick<1.1);
      }
      previous=x;
    }
    const cmd=model.step({forward:1});
    assert.ok(cmd.p.vz<0,'local input should take effect immediately');
  }
});
