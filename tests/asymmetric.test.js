'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const bench=require('../tools/bench-arena');
const {TICK_RATE,WEAPONS}=require('../server/duel');
const {GRAVITY}=require('../src/arena/movement');
const spawns=require('../src/arena/spawns');

const gun=WEAPONS[1];
const controls={weapon:1,aim:true,yaw:0,pitch:1.09,right:0,forward:0};
function courtLane(t) {
  // Normal starts hide rivals behind cover. Use the original court pads
  // for an 80-unit sight line and a clear eastbound run without pickups.
  t.mock.method(spawns,'roundArea',({cx,cz})=>({
    x:cx,z:cz,starts:[0,1,2],goals:[],supplies:[]
  }));
}
function client(delay,jitter,drive) {
  const replies=[],shots=[],events=new Map();
  let previousTick=-1;
  return {delay,jitter,controls:drive,replies,shots,events,
    onState({match,revision,ack},ms) {
      replies.push({ms,revision,ack,tick:match.tick,players:match.players});
      for (const event of match.events) events.set(event.id,event);
    },
    onFrame(n,{me,viewTick},fired) {
      if (fired) shots.push(n);
      assert.equal(me.shots,shots.length,'local shot count after reconciliation at frame '+n);
      assert.ok(viewTick>=previousTick,'opponent view went backwards at frame '+n);
      previousTick=viewTick;
    }
  };
}

test('a slow peer can stall and recover while rivals keep moving and firing through a reload',async t=>{
  courtLane(t);
  const start=42;
  const shooter=client(48,12,(n,display)=>{
    const input={...controls,fire:n>=start && n<270};
    if(n<start || n>=start+3*gun.interval)return input;
    // Lead the first three rounds using only the pose in the previous frame.
    // Send the rest high so that a respawn cannot interrupt the burst.
    const {me,players}=display,target=players[1];
    assert.ok(target.vx>25,'the rival is running across the sight line');
    const time=Math.hypot(target.x-me.x,target.z-me.z)/gun.speed;
    const x=target.x+target.vx*time-me.x,z=me.z-target.z-target.vz*time;
    return {...input,yaw:Math.atan2(x,z),
      pitch:Math.atan2(target.y-me.y+.5*GRAVITY*time*time,Math.hypot(x,z))};
  });
  const runner=client(146,38,n=>({...controls,aim:false,right:n%120<60?1:-1,
    fire:n>=start && n<start+24*gun.interval}));
  const resumed=240;
  const slow=client(ms=>ms>=2200 && ms<3200 ? 1800 : 340,55,n=>({...controls,
    fire:(n>=start && n<start+12*gun.interval) || (n>=resumed && n<resumed+4*gun.interval)}));
  const clients=[shooter,runner,slow];
  const result=await bench({clients,seconds:6});
  assert.deepEqual(result.taps,[1,1,2]);
  assert.deepEqual(result.roundsFired,clients.map(c=>c.shots.length));
  const events=[...shooter.events.values()];
  for (const [id,{shots,replies}] of clients.entries()) {
    const first=[gun.mag,24,12][id];
    assert.deepEqual(shots.slice(0,first),Array.from({length:first},(_,i)=>start+i*gun.interval));
    const accepted=events.filter(e=>e.by===id && !e.end);
    assert.deepEqual(accepted.map(e=>e.shot),shots.map((_,i)=>i+1));
    for(let i=1;i<accepted.length;i++) {
      const gap=accepted[i].at-accepted[i-1].at;
      assert.ok(gap>=(i===gun.mag ? gun.reload : gun.interval),
        'player '+id+' fired shot '+(i+1)+' after only '+gap+' ticks');
    }
    assert.ok(replies.every((r,i)=>!i || (r.revision>replies[i-1].revision && r.ack>=replies[i-1].ack)));
    assert.deepEqual(Array.from(replies.at(-1).players,p=>p.shots),result.roundsFired);
    assert.equal(replies.at(-1).players[id].ammo,gun.mag-shots.length%gun.mag);
  }
  assert.ok(shooter.shots.length>=gun.mag+8);
  assert.equal(runner.shots.length,24);
  assert.deepEqual(slow.shots.slice(12),Array.from({length:4},(_,i)=>resumed+i*gun.interval));
  assert.ok(slow.replies.at(-1).ack>slow.shots.at(-1));
  const hits=events.filter(e=>e.by===0 && e.hits?.length);
  assert.deepEqual(hits.map(e=>e.shot),[1,2,3]);
  assert.equal(runner.replies.at(-1).players[1].hp,100-3*gun.critical);
  for (const hit of hits) {
    const muzzle=events.find(e=>e.by===0 && e.shot===hit.shot && !e.end);
    assert.ok(hit.critical && hit.hits[0][0]===1 && hit.at-muzzle.at>=2);
  }
  // Find the actual gap in received snapshots, accounting for replies that
  // were already in flight at the start of the latency spike.
  const gaps=slow.replies.slice(1).map((r,i)=>[slow.replies[i].ms,r.ms]);
  const [from,to]=gaps.sort(([a,b],[c,d])=>(d-c)-(b-a))[0];
  assert.ok(to-from>600 && slow.replies.at(-1).ms>to+1000);
  const live=shooter.replies.filter(r=>r.ms>=from && r.ms<=to);
  assert.ok(live.length>14*(to-from)/1000);
  assert.ok(live.at(-1).tick-live[0].tick>=TICK_RATE*(to-from)/1000-8);
  assert.ok(live.at(-1).players[0].shots>live[0].players[0].shots);
  const positions=live.map(r=>r.players[1].x);
  assert.ok(Math.max(...positions)-Math.min(...positions)>4);
});

test('a moving rival stays hittable from a delayed rendered pose with finite flight time',async t=>{
  courtLane(t);
  const start=40;
  for(const [delay,spread] of [[146,38],[200,34]]) {
    const shooter=client(delay,spread,(n,display)=>{
      if(n<start || n>=start+3*gun.interval)return controls;
      const {me,players}=display,target=players[1];
      assert.ok(target.vx>25);
      const time=Math.hypot(target.x-me.x,target.z-me.z)/gun.speed;
      const x=target.x+target.vx*time-me.x,z=me.z-target.z-target.vz*time;
      return {...controls,fire:true,yaw:Math.atan2(x,z),
        pitch:Math.atan2(target.y-me.y+.5*GRAVITY*time*time,Math.hypot(x,z))};
    });
    const runner=client(48,12,n=>({...controls,aim:false,right:n<84?1:0}));
    const result=await bench({clients:[shooter,runner],seconds:2.5});
    assert.equal(result.roundsFired[0],3);
    const hits=[...runner.events.values()].filter(e=>e.by===0 && e.critical && e.hits?.length);
    assert.deepEqual(hits.map(e=>e.shot),[1,2,3],delay+' ms');
    assert.equal(runner.replies.at(-1).players[1].hp,100-3*gun.critical);
  }
});
