'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeWalker}=require('../src/walk/core');
const {camera,trace}=require('../src/arena/movement');
const {createDuel}=require('../server/duel');
const campus=require('../dist/arena/world.json');

const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-7,actual+' vs '+expected);
const flat={radius:2.5,eye:10,boxes:[],discs:[],floors:[]};
const down=[0,-1,0],east=[1,0,0];

test('campus shots and camera sweeps land on the lawn, terrace, paved path and sunken lawn',()=>{
  const walker=makeWalker(campus);
  // The camera at (741,796) overlaps the higher terrace only 0.2 units away.
  for(const [x,z,top,cameraTop=top] of [[741,796,2.72,3.24],[800,780,2.72],
    [750,810,3.24],[900,805,3.24],[904,730,-1.25]]) {
    close(walker.floor([x,z]),top);
    const o={x,y:top+10,z};
    close(trace(walker,campus,o,down,40),10);
    close(trace(walker,campus,o,down,9.5),9.5);
    close(trace(walker,campus,o,down,40,1.1),o.y-cameraTop-1.1);
  }
});

test('the shoulder camera clears rendered overhangs and trunks without altering movement or shot geometry',()=>{
  const geometry={...campus,cameraGrid:null},walker=makeWalker(campus);
  // Anchor the camera sweeps to the scenery itself. The first pair crosses
  // ground-level trunks and the second pair crosses elevated geometry.
  for(const [x,z,yaw] of [[1065,176,0],[605,336,Math.PI],[881,220,Math.PI/2],[1249,428,-Math.PI/2]]) {
    const p={x,y:walker.floor([x,z])+campus.eye,z,yaw,pitch:0};
    const view=camera(walker,campus,p,true),unclipped=camera(walker,geometry,p,true);
    assert.ok(view.distance>6 && view.distance<unclipped.distance-1);
    const dir=[(view.x-p.x)/view.distance,(view.y-p.y)/view.distance,(view.z-p.z)/view.distance];
    close(trace(walker,campus,p,dir,30),trace(walker,geometry,p,dir,30));
    close(camera(walker,campus,p,false).distance,0);
  }
});

test('level and sloping shots hit the first face of a thin raised lawn',()=>{
  const world={...flat,lawns:[{top:3,path:[[40,-1],[40.1,-1],[40.1,1],[40,1]]}]};
  const walker=makeWalker(world),o={x:35,y:2,z:0};
  close(trace(walker,world,o,east,20),5);
  close(trace(walker,world,o,east,20,1.1),3.9);
  close(trace(walker,world,{...o,y:3.1},east,20),20);
  close(trace(walker,world,{...o,y:5},[.8,-.6,0],20),6.25);
  // The ray meets the top on the lawn but crosses road height well beyond it.
  close(trace(walker,world,{...o,y:6.78},[.8,-.6,0],20),6.3);
  close(trace(walker,world,{...o,z:2},east,20),20);
});

test('a shot inside the basin clears road level until it hits the bank or basin floor',()=>{
  const world={...flat,sunk:[{top:-2,path:[[-5,-5],[5,-5],[5,5],[-5,5]]}]};
  const walker=makeWalker(world),o={x:0,y:0,z:0};
  close(trace(walker,world,o,east,20),5);
  close(trace(walker,world,o,east,20,.5),4.5);
  close(trace(walker,world,o,down,20),2);
  close(trace(walker,world,o,[0,1,0],20),20);
  close(trace(walker,world,{...o,y:4},[.8,-.6,0],20),6.25);
  close(trace(walker,world,{...o,x:8,y:4},down,20),3.3);
});

test('a fired round reports the lawn impact and leaves no flight below the surface',()=>{
  const world={...flat,places:[{name:'Basketball court',anchor:[0,0,0]}],
    lawns:[{top:3.25,path:[[-20,18],[20,18],[20,55],[-20,55]]}]};
  const duel=createDuel(world);
  duel.step([{fire:true,pitch:-1.2}]);
  const impact=duel.snapshot().events.find(e=>e.end);
  assert.equal(impact.end[1],3.25);
  assert.deepEqual(impact.hits,[]);
  assert.equal(duel.checkpoint().flights.length,0);
});

test('the shoulder camera clears the raised ground when aiming steeply up',()=>{
  const world={...flat,lawns:[{top:3,path:[[-20,-20],[20,-20],[20,20],[-20,20]]}]};
  const walker=makeWalker(world),p={x:0,y:13,z:0,yaw:0,pitch:1.3};
  const view=camera(walker,world,p,true);
  const drop=18*Math.sin(p.pitch)-3.6,length=Math.hypot(4.3,drop,18*Math.cos(p.pitch));
  close(view.distance,(p.y-3-1.1)*length/drop-.65);
  assert.ok(view.y>walker.floor([view.x,view.z])+1.1);
});
