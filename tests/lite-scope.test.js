'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync(require.resolve('../src/arena/map-view.js'),'utf8');

async function setup() {
  const noop=()=>{},gradient=()=>({addColorStop:noop});
  const calls={rays:0,poses:0,tiles:0,shadows:0,marks:0};
  const context={setTransform:noop,save:noop,restore:noop,fill:noop,drawImage:noop,translate:noop,
    beginPath:noop,arc:noop,clip:noop,rotate:noop,scale:noop,fillRect:noop,
    createLinearGradient:gradient,createRadialGradient:gradient,
    getImageData:()=>({data:new Uint8ClampedArray(4)}),ellipse:()=>calls.marks++};
  const software={begin:noop,figure:noop,show:noop,pose:()=>++calls.tiles,shadow:()=>calls.shadows++};
  const create=runInNewContext(source+'\ncreateMapView',{
    createSoftwareView:async()=>software,performance:{now:()=>0},
    ArenaMotion:{trace(walker,world,eye,dir,r){calls.rays++;return eye.x>0 ? 0 : r;}},
    ArenaFire:{flash:()=>1,profiles:[{radius:1}]},
    ArenaPose:{character(p){calls.poses++;return {tip:[p.x,p.y,p.z]};}},
    ModelSpace:{hex:()=>[1,1,1]},Image:class{async decode(){this.naturalWidth=1536;}},
    document:{createElement:()=>({getContext:()=>context})}
  });
  const canvas={clientWidth:800,clientHeight:360,dataset:{},getContext:()=>context};
  const view=create(canvas,{}, {floor:()=>.7});
  await view.ready;
  const me={x:0,y:10.7,z:0,yaw:0,pitch:0,hp:100,weapon:3,grounded:true,crouch:0,ads:1};
  const fx={view:me,id:0,steps:[],flashes:[],debris:[],colors:['#abc123','#def456'],zoom:6,
    optic:{amount:1,x:0,y:0,radius:.37,peripheral:1}};
  return {me,fx,calls,draw:rival=>view.draw(me,[null,rival],fx)};
}

test('Lite scope shares cover rays across projections until either endpoint moves',async()=>{
  const {me,fx,calls,draw}=await setup();
  const mark={x:0,y:10.7,z:-40,kind:'mark',age:.1,life:2,power:1,normal:[0,0,1]};
  fx.debris.push(mark);
  draw();
  assert.equal(calls.rays,1);
  assert.equal(calls.marks,2);
  me.yaw=.03;draw();
  assert.equal(calls.rays,1);
  assert.equal(calls.marks,4);
  mark.x=.2;draw();
  assert.equal(calls.rays,2);
  assert.equal(calls.marks,6);
  me.x=.1;draw();
  assert.equal(calls.rays,3);
  assert.equal(calls.marks,6,'a wall must hide the mark in both views');
});

test('Lite skips offscreen shadow tiles and solves a visible muzzle once per frame',async()=>{
  const {me,fx,calls,draw}=await setup();
  const rival={...me,z:90,weapon:0};
  draw(rival);
  assert.equal(calls.tiles,0);
  assert.equal(calls.shadows,0);
  rival.z=-120;fx.flashes[1]=1;
  draw(rival);
  assert.equal(calls.shadows,2);
  assert.equal(calls.poses,1);
  rival.x=1;draw(rival);
  assert.equal(calls.poses,2);
});
