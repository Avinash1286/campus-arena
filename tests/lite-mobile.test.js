'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=name=>readFileSync(require.resolve('../src/arena/'+name+'.js'),'utf8');

async function scene() {
  const noop=()=>{},passes=[],tiles=[],figures=[];
  let clock=0,cost=0;
  const software={
    begin(eye,w,h,f,s,c,u,v,compact){passes.push({pixels:w*h,compact});},
    show:noop,shadow:noop,pose:i=>i,figure:i=>figures.push(i)
  };
  const create=runInNewContext(source('map-view')+'\ncreateMapView',{
    Image:class {async decode(){this.naturalWidth=1536;}},
    performance:{now:()=>clock+=cost},
    ModelSpace:{hex:()=>[1,1,1]},
    document:{createElement(){
      const ctx={drawImage:noop,getImageData:()=>({data:new Uint8ClampedArray(4)})};
      tiles.push(ctx);
      return {getContext:()=>ctx};
    }},
    createSoftwareView:async()=>software
  });
  const canvas={clientWidth:860,clientHeight:390,dataset:{},getContext:()=>({setTransform:noop})};
  const view=create(canvas,{}, {floor:()=>0},true);
  await view.ready;
  const eye={x:0,y:10,z:0,yaw:0,pitch:0};
  function draw(n,ms,mobile,low,rival) {
    cost=ms;
    for(let i=0;i<n;i++)view.draw(eye,[null,rival],{
      id:0,view:eye,zoom:1,steps:[],colors:[null,'#ff8354'],debris:[],mobile,low
    });
    return passes.at(-1);
  }
  return {draw,tiles,figures};
}

test('only sustained phone load lowers the Lite floor, then detail and pixels recover',async()=>{
  const {draw}=await scene();
  const start=draw(1,4,true,false);
  assert.deepEqual(draw(5,40,true,true),start,'one short stall lowered detail');
  const low=draw(100,18,true,true);
  assert.equal(low.compact,true);
  assert.ok(Math.abs(low.pixels-78000)<500);
  assert.equal(draw(1,7,true,false).compact,false);
  assert.ok(Math.abs(draw(290,7,true,false).pixels-121000)<500);
  const desktop=await scene();
  const regular=desktop.draw(100,18,false,true);
  assert.ok(Math.abs(regular.pixels-121000)<500);
  assert.equal(regular.compact,false);
  const phone=await scene();
  assert.deepEqual(phone.draw(100,10,true,false),start);
  assert.equal(phone.draw(100,10,true,true).compact,true);
});

test('Lite skips fully offscreen sprites and reuses one canvas for visible poses',async()=>{
  const {draw,tiles,figures}=await scene();
  const rival={x:500,y:10,z:-200,yaw:0,crouch:0,grounded:true};
  draw(1,1,true,true,rival);
  assert.equal(tiles.length,0);
  // The centre is just outside the screen, but part of the sprite is visible.
  rival.x=329;
  draw(1,1,true,true,rival);
  rival.crouch=1;
  draw(1,1,true,true,rival);
  assert.deepEqual(figures,[0,1]);
  assert.equal(tiles.length,1);
  assert.equal(tiles[0].globalCompositeOperation,'copy');
});

test('Lite restores full mesh ranges and invalidates cached scenery on detail changes',async()=>{
  const ranges=[52,95,156,245,385,750],n=ranges.length;
  const bytes=new ArrayBuffer(16+n*(32+24));
  new Uint32Array(bytes).set([0x31534c41,n,n]);
  const chunks=new Float32Array(bytes,16,n*8);
  for(let i=0;i<n;i++)chunks.set([i,1,0,0,0,8,ranges[i],0],8*i);
  const calls=[],memory=new WebAssembly.Memory({initial:1});
  const exports={memory,prepare(){},render(...args){
    const table=new Float32Array(memory.buffer,args[15],n*8);
    calls.push(ranges.map((_,i)=>table[8*i+6]));
  }};
  const create=runInNewContext(source('software')+'\ncreateSoftwareView',{
    WebAssembly:{instantiate:async()=>({instance:{exports}})},DecompressionStream:class {},
    fetch:async()=>({ok:true,arrayBuffer:()=>bytes,body:{pipeThrough(){}}}),
    Response:class {arrayBuffer(){return bytes;}},
    Image:class {async decode(){
      [this.naturalWidth,this.naturalHeight]=this.src==='ground.webp'?[2560,1024]:[2048,512];
    }},
    document:{createElement:()=>({getContext:()=>({drawImage(){},getImageData:()=>({data:[]})})})}
  });
  const view=await create({floor:()=>0});
  for(const compact of [false,false,false,true,true,true,false])
    view.begin({x:0,y:10,z:0},16,12,8,0,1,0,1,compact);
  assert.equal(calls.length,5);
  assert.deepEqual(calls[0],ranges);
  assert.ok(calls[2].slice(0,3).every((r,i)=>r>0 && r<ranges[i]));
  assert.deepEqual(calls[2].slice(3),ranges.slice(3));
  assert.deepEqual(calls.at(-1),ranges);
});
