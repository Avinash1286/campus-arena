'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaGame=require('../server/duel.js');
const source=readFileSync(require.resolve('../src/arena/models.js'),'utf8');
const effects={draw(){},muzzle(){assert.fail('Free roam muzzle flash');}};
const {ArenaPose,ArenaPeople,ModelSpace,createModels,buildArenaMeshes}=runInNewContext(
  source+'\n({ArenaPose,ArenaPeople,ModelSpace,createModels,buildArenaMeshes})',{ArenaGame,createEffects:()=>effects});
const {point,sub}=ModelSpace;
const pos=m=>m.slice(12,15);
const distance=(a,b)=>Math.hypot(...sub(a,b));

test('Free roam builds just the two body meshes and empty gloves for WebGL',()=>{
  const meshes=buildArenaMeshes(true);
  assert.equal(meshes.length,3);
  for(const mesh of meshes)assert.ok(mesh.vertices.length && mesh.indices.length);
  assert.ok(meshes[1].vertices.length<meshes[0].vertices.length);
  assert.equal(meshes[2].vertices.length,ArenaPeople.relaxedHands().vertices.length);
});

test('the current model worker serves both pre-NPC tabs and new Free roam tabs',()=>{
  class WorkerGlobalScope {}
  function receive(version) {
    let meshes;
    const self=Object.assign(new WorkerGlobalScope(),{
      name:'explorer',location:{href:'https://example.org/models.js?v='+version},
      postMessage(data){meshes=data;}
    });
    runInNewContext(source,{WorkerGlobalScope,self,URL});
    return meshes;
  }
  const legacy=receive(2),current=receive(3);
  assert.equal(legacy.length,3);
  assert.equal(current.length,5);
  assert.deepEqual(Array.from(legacy,m=>m.indices.length),Array.from(current.slice(0,3),m=>m.indices.length));
});

test('a new tab rebuilds Free roam models if a stale worker replies',async()=>{
  let terminated=false;
  class Worker {
    constructor(){queueMicrotask(()=>this.onmessage({data:buildArenaMeshes(true)}));}
    terminate(){terminated=true;}
  }
  const prepare=runInNewContext(source+'\nprepareArenaMeshes',{Worker,setTimeout,clearTimeout});
  const meshes=await prepare(true);
  assert.ok(terminated);
  assert.equal(meshes.length,5);
  assert.ok(meshes.every(m=>m.indices.length && m.vertices.length));
});

function sample(patch={},total=0,elapsed=0) {
  const p={x:0,y:10-3.25*(patch.crouch||0),z:0,vx:0,vz:0,vy:0,yaw:0,pitch:0,
    crouch:0,grounded:true,weapon:0,equip:0,reload:0,ads:0,...patch};
  const weight=Math.min(1,Math.hypot(p.vx,p.vz)/27);
  const fx={id:0,third:true,roam:true,elapsed,now:elapsed,view:{distance:14},colors:['#bce858'],
    steps:[{weight,total,sprint:+!!p.sprint,land:patch.land||0,glide:patch.glide}],flashes:[]};
  return {p,fx,...ArenaPose.character(p,fx,0)};
}

test('Free roam gloves meet the cuffs throughout the stride, crouch, slide and jump',()=>{
  const {vertices}=ArenaPeople.relaxedHands();
  const fingers=[[],[]];
  for(let k=0;k<vertices.length;k+=11)
    if(vertices[k+1]<-.7)fingers[vertices[k+10]].push(vertices.slice(k,k+3));
  assert.ok(fingers.every(tips=>tips.length>0));
  for(const motion of [{},{vz:-28},{vz:28},{vx:-28},{vz:-46,sprint:true},{crouch:1},
    {vx:-16.63,vz:6.89,crouch:.65},{vz:18,crouch:.65},
    {vx:14,crouch:1},{vz:-14,crouch:1},{vz:-36,crouch:1,slide:26},
    {grounded:false,vy:22},{grounded:false},{grounded:false,vy:-22},{land:.72}]) {
    for(let k=0;k<16;k++) {
      const {body,hands,gun,tip}=sample({...motion,pitch:1.32*Math.sin(k)},k/8,k*117);
      assert.equal(gun.length,0);
      assert.equal(tip,null);
      assert.equal(body.length,13);
      assert.equal(hands.length,2);
      assert.ok([...body,...hands].every(m=>m.every(Number.isFinite)));
      for(const [i,glove] of hands.entries()) {
        const shoulder=pos(body[3+2*i]),arm=body[4+2*i],elbow=pos(arm);
        assert.ok(Math.abs(distance(shoulder,elbow)-1.91)<1e-6);
        assert.ok(Math.abs(distance(elbow,pos(glove))-1.673)<1e-6);
        assert.ok(distance(point(arm,[0,-1.696,0]),pos(glove))<.03);
        assert.ok(glove[12]*(i?1:-1)>.5,'wrist crossed the body');
        const knee=pos(body[8+3*i]);
        for(const v of fingers[i]) {
          const q=point(glove,v);
          assert.ok(q[1]>.3,'fingers below ground');
          assert.ok(distance(q,knee)>.42,'fingers inside knee');
        }
      }
    }
  }
});

test('empty hands rest by the thighs, swing opposite the feet and fold up in a sprint',()=>{
  const idle=sample(),breath=sample({},0,570);
  for(const [i,h] of idle.hands.entries()) {
    assert.ok(h[13]<idle.body[0][13] && Math.abs(h[14])<.4);
    assert.ok(distance(pos(h),pos(breath.hands[i]))>.005);
    assert.deepEqual(pos(idle.body[9+3*i]),pos(breath.body[9+3*i]));
  }
  for(const vz of [-28,28])for(const step of [.5,1.5]) {
    const {body,hands}=sample({vz},step);
    for(const [i,h] of hands.entries())
      assert.ok(h[14]*body[9+3*i][14]<-1,'same-side hand and foot moved together');
  }
  const running=sample({vz:-46,sprint:true},.5);
  assert.ok(running.hands[1][13]>sample({vz:-28},.5).hands[1][13]+1);
  const flying=sample({grounded:false});
  assert.ok(flying.body[9][13]>1 && flying.body[12][13]>1);
  assert.ok(flying.hands[1][12]>idle.hands[1][12]+.6);
});

test('shoulders counter-rotate the belt and the hands oppose the feet over a full stride',()=>{
  for(const vz of [-28,28,-14,-46]) {
    for(let frame=0;frame<48;frame++) {
      const {body,hands}=sample({vz,sprint:vz===-46,crouch:vz===-14?1:0},frame/24);
      const feet=body[9][14]-body[12][14],arms=hands[0][14]-hands[1][14];
      assert.ok(feet*arms<.5,'same-side arm and foot leading together');
      const shoulders=body[3][14]-body[5][14],hips=body[7][14]-body[10][14];
      assert.ok(shoulders*hips<.004,'shoulders moving with the belt');
      // After each strike, weight transfers onto the supporting leg.
      if(frame===17)assert.ok(body[0][12]<0,'weight did not move left');
      if(frame===41)assert.ok(body[0][12]>0,'weight did not move right');
    }
  }
});

test('letting go of crouch mid-slide brings the trailing hand back over several frames',()=>{
  const arm=({hands,body})=>sub(pos(hands[0]),pos(body[3]));
  const start=arm(sample({crouch:1,slide:24}));
  let previous=start;
  for(let k=1;k<=8;k++) {
    const current=arm(sample({crouch:Math.max(0,1-k*.15),glide:Math.max(0,1-k/7.8)}));
    assert.ok(distance(current,previous)<.8,'arm snapped forward');
    previous=current;
  }
  assert.ok(distance(previous,start)>2);
  assert.deepEqual(previous,arm(sample()));
});

test('only the body and empty gloves reach the color and sun passes, even near a wall',()=>{
  const {p,fx}=sample({ads:1,reload:5});
  assert.equal(ArenaPose.first(p,fx,16/9),null);
  assert.equal(ArenaPose.optic(p,fx,16/9),null);
  // Observe the actual draw calls with stand-in geometry. The weapon,
  // magazine and sleeves are separate draws from the body and gloves.
  const calls=[];
  let bones=0;
  const gl=new Proxy({
    uniformMatrix4fv(name,transpose,data,offset,length){bones=length/16;},
    drawElements(){calls.push(bones);},
    clear(){assert.fail('Free roam cleared the scene depth for a weapon');}
  },{get:(obj,key)=>obj[key]??(()=>{})});
  const program=()=>({at:name=>name});
  const meshes=Array.from({length:2+2*(2+ArenaGame.WEAPONS.length)},()=>({indices:new Uint16Array(3)}));
  const models=createModels(gl,{program,resource(){},setLighting(){}},meshes);
  const view={eye:[0,10,14],basis:[1,0,0,0,1,0,0,0,-1],focal:[1,1],aspect:1};
  for(const [third,distance] of [[true,14],[true,3],[false,0]]) {
    const frame={...fx,third,view:{distance}};
    models.shadows([p],frame,program(),[0,0,1]);
    assert.deepEqual(calls.splice(0),[13,2]);
    models.draw(p,[p],frame,view);
    assert.deepEqual(calls.splice(0),distance>6?[13,2]:[]);
    assert.equal(models.first(p,frame,1),null);
  }
  // Actors outside the shadow map need one foot placement solve across both
  // color passes, even when the second view magnifies the actor.
  let checks=0;
  const frame={...fx,floor:()=>{checks++;return 0;}};
  frame.poses=models.shadows([p],frame,program(),[200,200,1]);
  assert.equal(checks,0);
  models.draw(p,[p],frame,view);
  models.draw(p,[p],frame,{...view,objective:true});
  assert.equal(checks,2);
  assert.deepEqual(calls.splice(0),[13,2,13,2]);
  models.shadows([p],{...fx,roam:false},program(),[0,0,1]);
  assert.deepEqual(calls,[13,5,3],'armed shadow was lost on return to combat');
});
