'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const game=require('../server/duel.js');
const {trace,GRAVITY}=require('../src/arena/movement.js');
const world=require('../dist/arena/world.json');
const {walker}=game.layout(world);
const ray=(x,y,z,axis,range,radius=0)=>trace(walker,world,{x,y,z},axis,range,radius);
const close=(got,want)=>assert.ok(Math.abs(got-want)<.01,`${got} vs ${want}`);
const step=g=>game.stepGrenade(walker,world,g);
const toss=(x,y,z,vy)=>({x,y,z,vx:0,vy,vz:0,bounces:0,fuse:game.FRAG_FUSE});

test('the playing slab and its surrounding pavers support a resting grenade',()=>{
  for(const [x,y] of [[361,1.27],[408,.93]]) {
    close(ray(x,6,446,[0,-1,0],8),6-y);
    const g=toss(x,4,446,-15);
    for(let i=0;i<100;i++)step(g);
    close(g.y,y+.55);
  }
});

test('both boards stop real throws while the space below and between the braces stays open',()=>{
  for(const sign of [-1,1]) {
    const board=446-73*sign;
    const toward=[0,0,-sign];
    assert.ok(ray(364,22,board+6*sign,toward,10)<6);
    assert.equal(ray(364,17,board+6*sign,toward,10),10);
    const midway=board-5*sign;
    for(const y of [17.77,20.5,23.06])assert.ok(ray(356,y,midway,[1,0,0],10)<5);
    assert.equal(ray(356,19,midway,[1,0,0],10),10);

    // Low trajectory from midcourt, aimed three units to the side of the post.
    const match=game.createDuel(world),p=match.peek()[0];
    Object.assign(p,{x:364,z:446,y:walker.floor([364,446])+world.eye});
    const v2=90**2,d=73,h=22-p.y;
    const angle=Math.atan((v2-Math.sqrt(v2*v2-GRAVITY*(GRAVITY*d*d+2*h*v2)))/(GRAVITY*d));
    assert.ok(match.throwFrom(0,{yaw:sign>0?0:Math.PI,pitch:angle-.183}));
    const g=match.snapshot().grenades[0];
    while(!g.bounces && g.fuse>0)step(g);
    assert.ok(g.vz*sign>0 && (g.z-board)*sign>.55 && Math.abs(g.y-22)<1);
  }
});

test('a grenade passes through each hoop bore and rebounds from both faces of the thin rim',()=>{
  for(const z of [375,517]) {
    assert.equal(ray(361,24,z,[0,-1,0],8,.55),8);
    const below=toss(362.43,18.7,z,90),above=toss(362.43,21.9,z,-100);
    step(below);
    step(above);
    assert.ok(below.y<20.1-.55 && below.vy<0 && below.bounces===1);
    assert.ok(above.y>20.3+.55 && above.vy>0 && above.bounces===1);
  }
});
