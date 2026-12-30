'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaMotion=require('../src/arena/movement.js');
const ArenaGame=require('../server/duel.js');
const {makeWalker}=require('../src/walk/core.js');
const source=['effects','models'].map(name=>
  readFileSync(require.resolve('../src/arena/'+name+'.js'),'utf8')).join('\n');
const {createDebris,createEffects,ArenaFire,ArenaPose}=runInNewContext(
  source+'\n({createDebris,createEffects,ArenaFire,ArenaPose})',{ArenaMotion,ArenaGame});
const me={x:0,y:10.7,z:0,yaw:0,pitch:0,weapon:0,shots:1,vx:0,vy:0,vz:0,ads:0,equip:0,reload:0};
function fixture(extra={}) {
  const world={eye:10,radius:2.5,boxes:[],discs:[],floors:[],...extra};
  const sounds=[];
  const debris=createDebris(makeWalker(world),world,{play:(...args)=>sounds.push(args)});
  return {debris,sounds};
}

test('A delayed contact uses its own muzzle sample even after the shooter turns or switches guns',()=>{
  const {debris}=fixture();
  const p={...me};
  debris.brass(p,0,0,0);
  Object.assign(p,{x:20,yaw:Math.PI/2,shots:2,weapon:5});
  debris.brass(p,0,0,100);
  debris.brass({...p,shots:1},1,0,110);
  const from=debris.origin(0,1);
  assert.equal(from.x,0);
  assert.equal(debris.origin(0,2).weapon,5);
  assert.equal(debris.origin(1,1).x,20);
  const trail={from,to:{x:0,y:9.7,z:-320},when:180};
  const early=ArenaFire.streak(trail,180),late=ArenaFire.streak(trail,210);
  assert.ok(early.z<-220 && early.z>late.z && late.z>-320);
  assert.ok(early.alpha>late.alpha && late.alpha>0);
  assert.equal(ArenaFire.streak(trail,179),undefined);
  assert.equal(ArenaFire.streak(trail,300),undefined);
  debris.brass({...p,shots:17},0,0,1080);
  assert.equal(debris.origin(0,1),null);
  assert.equal(debris.origin(0,17).x,20);
});

test('Only solid surfaces receive a temporary mark and fragments leave the contact plane',()=>{
  const {debris}=fixture({boxes:[[7,-12,12,1,1,0]],cover:[21]});
  const contact={x:9,y:8,z:-11.025};
  debris.impact(contact,me,false,1000,3);
  const particles=debris.update(1004,4);
  const mark=particles.find(p=>p.kind==='mark');
  assert.ok(mark.z> -11 && mark.z< -10.9);
  assert.ok(mark.normal[2]>.99);
  assert.ok(particles.every(b=>b===mark || (b.z>mark.z && b.vz>0)));
  assert.equal(debris.update(1500,16).length,1);
  assert.equal(debris.update(3500,16).length,0);
  debris.impact({x:7,y:5,z:-8},me,false,3600);
  assert.ok(debris.update(3610,10).every(b=>b.kind!=='mark'),'no floating mark away from cover');
  const lawn=fixture({lawns:[{path:[[-8,-9],[8,-9],[8,1],[-8,1]],top:2.72}]}).debris;
  lawn.impact({x:1,y:2.71,z:-5},me,false,1000);
  assert.ok(lawn.update(1005,5).every(b=>b.kind==='soil' || b.soft));
});

test('Critical tags and body tags stay distinct and never leave a mark on the scenery',()=>{
  const {debris}=fixture();
  for(const critical of [false,true]){
    debris.impact({x:0,y:8,z:-100},me,true,1000,0,critical);
    const particles=debris.update(1020,20);
    assert.ok(particles.length>1);
    assert.ok(particles.every(p=>p.kind===(critical?'critical':'tag')));
    assert.equal(debris.update(1250,16).length,0);
  }
  for(let i=0;i<64;i++)debris.impact({x:0,y:8,z:-100},me,true,2000);
  assert.ok(debris.update(2000,1).length<=150);
});

test('A delayed ejection follows the moving carrier without moving the fired shot',()=>{
  const {debris}=fixture();
  const p={...me,weapon:2};
  debris.brass(p,1,0,100);
  Object.assign(p,{x:8,yaw:Math.PI/2,vx:28});
  assert.equal(debris.update(375,16,[me,p]).length,0);
  const [shell]=debris.update(382,7,[me,p]);
  assert.equal(shell.kind,'shell');
  assert.equal(shell.x,10);
  assert.ok(Math.abs(shell.z-.81)<1e-6);
  assert.equal(shell.vx,25.5);
  assert.equal(debris.origin(1,1).x,0);
  for(const change of [{weapon:4},{equip:6},{respawn:12},{away:true}]) {
    const {debris}=fixture();
    debris.brass(p,0,0,0);
    assert.equal(debris.update(286,12,[{...p,...change}]).length,0);
  }
});

test('The case follows gravity, collides with the raised floor and never repeats the initial drop cue',()=>{
  const {debris,sounds}=fixture({floors:[[0,0,40,40,1,0,3.5]]});
  debris.brass(me,0,0,1000);
  const [b]=debris.update(1024,24),y=b.y,v=b.vy;
  debris.update(1044,20);
  assert.ok(Math.abs(b.y-(y+v*.02-.5*ArenaMotion.GRAVITY*.02**2))<1e-6);
  for(let now=1064;now<2700;now+=20){
    debris.update(now,20);
    assert.ok(b.y>=3.55);
  }
  assert.ok(b.settled);
  assert.ok(Math.abs(b.y-3.555)<.01);
  assert.equal(sounds.length,1);
  assert.equal(sounds[0][0],'case');
});

test('A glancing case bounces off thin cover and keeps travelling during a slow frame',()=>{
  const {debris}=fixture({boxes:[[2.05,-2,.05,4,1,0]],cover:[23]});
  debris.brass(me,0,0,1000);
  const [b]=debris.update(1024,24);
  Object.assign(b,{vx:20,vy:0,vz:-4});
  const {x,z}=b;
  debris.update(1104,80);
  assert.equal(b.bounces,1);
  assert.ok(b.x<1.8 && b.x>x);
  assert.ok(Math.abs(b.vx+6.8)<1e-6);
  assert.ok(Math.abs(b.vz+2.48)<1e-6);
  assert.ok(b.z<z-.24);
});

// Inspect the packed quads. Keep the scoped pass free of first-person
// flashes and ensure a crowded volley can never overrun the shared VBO.
function renderer() {
  const noop=()=>{},batches=[];
  let size=0,data,writes=true;
  const gl={bindVertexArray:noop,bindBuffer:noop,vertexAttribPointer:noop,enableVertexAttribArray:noop,
    useProgram:noop,uniform3fv:noop,uniformMatrix3fv:noop,uniform2fv:noop,blendFunc:noop,enable:noop,disable:noop,
    bufferData(target,bytes){size=bytes;},
    bufferSubData(target,offset,packed,start,count){
      assert.ok(count*4+offset<=size);
      data=packed.slice(start,start+count);
    },
    depthMask(value){writes=value;},
    drawArrays(mode,start,count){
      assert.equal(data.length,count*10);
      assert.ok(data.every(Number.isFinite));
      assert.ok(!writes);
      batches.push(data);
    }};
  const effects=createEffects(gl,{resource:noop,program:()=>({at:noop}),view:''});
  return {effects,batches,get writes(){return writes;}};
}

test('Six distinct flashes fully decay between shots and leave centred optics unobstructed',()=>{
  const gpu=renderer(),durations=new Set();
  for(const [weapon,gun] of ArenaGame.WEAPONS.entries()){
    const player={...me,weapon};
    const {ms}=ArenaFire.profiles[weapon];
    durations.add(ms);
    assert.ok(ms<gun.interval*1000/60);
    assert.equal(ArenaFire.flash(weapon,0),1);
    assert.equal(ArenaFire.flash(weapon,ms),0);
    const fx={now:200,elapsed:200,id:0,flashes:[200],steps:[],bob:0,kick:gun.kick,swayX:0,swayY:0};
    const {tip,focal}=ArenaPose.first(player,fx,16/9);
    const shot=()=>gpu.effects.muzzle(tip,1,16/9,focal,player,fx);
    shot();
    assert.equal(gpu.batches.length,1);
    assert.ok(gpu.writes);
    fx.now+=ms;shot();
    player.ads=1;fx.now=200;fx.optic=ArenaPose.optic(player,fx,16/9);
    if(fx.optic)shot();
    assert.equal(gpu.batches.length,1);
    gpu.batches.length=0;
  }
  assert.equal(durations.size,6);
});

test('Slow frames keep a distinct first flash and preserve total exposure at each frame rate',()=>{
  for(const [slot,weapon] of ArenaGame.WEAPONS.entries()){
    const {ms}=ArenaFire.profiles[slot];
    const ideal=ms*(.5-.59/6);
    for(const hz of [10,15,20,30,60,90,120,144,240]) {
      const dt=1000/hz;
      const first=ArenaFire.flash(slot,0,dt);
      assert.ok(first>.15 && first<=1,weapon.name+' at '+hz+' Hz');
      if(slot===1 && hz<=15)assert.ok(first<.25);
      let light=0;
      for(let t=0;t<ms;t+=dt)light+=dt*ArenaFire.flash(slot,t,dt);
      assert.ok(Math.abs(light-ideal)<1e-6,weapon.name+' at '+hz+' Hz');
    }
  }
});

test('Local and remote Swift flashes both use the measured display time',()=>{
  const gpu=renderer(),player={...me,weapon:1};
  const view={eye:[0,10,0],basis:[1,0,0,0,1,0,0,0,-1],focal:[.74,1.36]};
  for(const dt of [1000/15,1000/144]) {
    const fx={id:0,now:100,dt,zoom:1,flashes:[100,100],actors:[player,player],trails:[]};
    gpu.effects.muzzle([0,0,4],1,16/9,null,player,fx);
    gpu.effects.draw(fx,[null,[0,10,-44]],view);
    assert.equal(gpu.batches.length,2);
    for(const batch of gpu.batches) {
      const alpha=Math.max(...batch.filter((v,i)=>i%10===6));
      assert.ok(Math.abs(alpha-ArenaFire.flash(1,0,dt))<1e-6);
    }
    gpu.batches.length=0;
  }
});

test('Busy effects preserve depth state and keep every batch inside the reserved buffer',()=>{
  const gpu=renderer(),p={...me,z:-44};
  const {debris}=fixture({boxes:[[0,-50,35,1,1,0]],cover:[29]});
  for(let shot=1;shot<=24;shot++)debris.impact({x:0,y:7,z:-49},me,false,0,0);
  const fx={id:0,now:12,elapsed:12,zoom:1,actors:Array(8).fill(p),flashes:Array(8).fill(0),
    trails:Array(32).fill({from:me,to:{x:0,y:7,z:-49},who:0,when:0}),
    objectives:{zones:Array(3).fill({x:0,y:.7,z:-44,radius:10})},debris:debris.update(12,12)};
  const view={eye:[0,10,0],basis:[1,0,0,0,1,0,0,0,-1],focal:[.74,1.36]};
  gpu.effects.draw(fx,Array(8).fill([0,9,-40]),view);
  assert.ok(gpu.batches.length>1);
  assert.ok(gpu.writes);
});
