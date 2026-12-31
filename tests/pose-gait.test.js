'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaGame=require('../server/duel.js');
const source=readFileSync(require.resolve('../src/arena/models.js'),'utf8');
const {ArenaPose}=runInNewContext(source+'\n({ArenaPose})',{ArenaGame});

function actor(roam=false) {
  const p={...ArenaGame.freshArms(0),x:0,y:10,z:0,vx:0,vy:0,vz:0,
    yaw:0,pitch:0,crouch:0,grounded:true};
  const gait={total:0,weight:0};
  const fx={id:0,steps:[gait],roam,now:500,elapsed:500,flashes:[]};
  function frame(yaw,dt=17) {
    p.yaw=yaw;
    ArenaPose.updateGait(gait,p,dt);
    return ArenaPose.character(p,fx,0);
  }
  return {p,gait,frame};
}

function same(a,b) {
  assert.equal(a.length,b.length);
  for(let i=0;i<a.length;i++)assert.ok(Math.abs(a[i]-b[i])<1e-7);
}

test('turns over planted boots cross the yaw seam without disturbing aim or sliding either sole',()=>{
  for(const roam of [false,true])for(const sign of [-1,1]) {
    const {frame}=actor(roam);
    const start=frame(sign*(Math.PI-.12)),yaw=sign*(-Math.PI+.12);
    const turn=frame(yaw),straight=actor(roam).frame(yaw);
    for(const foot of [9,12])same(start.body[foot],turn.body[foot]);
    same(turn.body[2],straight.body[2]);
    if(!roam)same(turn.gun[0],straight.gun[0]);
  }
});

test('a larger turn replants one foot at a time, including across low frame rates',()=>{
  for(const sign of [-1,1]) {
    const yaw=.56*sign,outer=sign>0?12:9,inner=sign>0?9:12;
    const {frame}=actor(),start=frame(0),end=actor().frame(yaw);
    const first=frame(yaw,85);
    assert.ok(first.body[outer][13]>.9);
    same(first.body[inner],start.body[inner]);
    frame(yaw,85);
    const second=frame(yaw,85);
    assert.ok(second.body[inner][13]>.9);
    same(second.body[outer],end.body[outer]);
    for(const dt of [17,53,100]) {
      const {frame}=actor();
      frame(0);
      let pose;
      for(let t=0;t<340;t+=dt) {
        pose=frame(yaw,Math.min(dt,340-t));
        assert.ok(pose.body.every(m=>m.every(Number.isFinite)));
        assert.ok(Math.min(pose.body[9][13],pose.body[12][13])<.602);
      }
      for(const boot of [9,12])same(pose.body[boot],end.body[boot]);
    }
  }
});

test('the recovering knee leads a jump and the opposite arm balances it in free roam',()=>{
  for(const total of [0,1]) {
    const {p,gait,frame}=actor(true);
    p.vz=-28;
    gait.total=total;
    frame(0);
    p.grounded=false;
    // Changing stride phase while airborne must not flip the lead.
    gait.total=1-total;
    let rig;
    for(let i=0;i<14;i++)rig=frame(0);
    const lead=rig.body[9+3*total],trail=rig.body[12-3*total];
    assert.ok(lead[13]>trail[13]+.5 && lead[14]<trail[14]-1);
    assert.ok(rig.hands[1-total][14]<rig.hands[total][14]-1);
  }
});
