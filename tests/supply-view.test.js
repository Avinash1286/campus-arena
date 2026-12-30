'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaMotion=require('../src/arena/movement.js');
const source=['effects','map-view'].map(name=>readFileSync(require.resolve('../src/arena/'+name+'.js'),'utf8')).join('\n');
const noop=()=>{},eye=[0,6,0],basis=[1,0,0,0,1,0,0,0,-1],focal=[1.35*360/640,1.35];
const shield={id:0,kind:'shield',x:-3,y:.7,z:-18},ammo={id:1,kind:'ammo',x:3,y:2.4,z:-18};
function frame(supplies,extra={}) {
  return {view:{x:0,y:6,z:0,yaw:0,pitch:0},id:0,third:false,zoom:1,elapsed:1800,
    now:1800,flashes:[],debris:[],trails:[],supplies,...extra};
}

// Capture the actual packed WebGL draw calls and the projected panels passed
// to the software depth buffer. raster.test.js checks per-pixel clipping.
async function scene(backend='depth',ordnance) {
  const panels=[],colors=[],draws=[];
  const software={begin:noop,show:noop};
  if(backend==='depth')software.panel=(...args)=>panels.push(args);
  const context={ArenaMotion,ModelSpace:{scale:(p,k)=>p.map(x=>x*k)},performance:{now:()=>0},
    Image:class {async decode(){}},createSoftwareView:async()=>backend==='canvas'?null:software};
  if(ordnance)context.ArenaOrdnance=ordnance;
  const {createEffects,createMapView}=runInNewContext(source+'\n({createEffects,createMapView})',context);
  const ctx={setTransform:noop,beginPath:noop,moveTo:noop,lineTo:noop,fillRect:noop,
    createLinearGradient:()=>({addColorStop:noop}),fill(){colors.push(this.fillStyle);}};
  const canvas={clientWidth:640,clientHeight:360,dataset:{},getContext:()=>ctx};
  const world={eye:10,boxes:[[0,-12,10,1,1,0]],cover:[24],outline:[],discs:[],floors:[]};
  const lite=createMapView(canvas,world,{floor:()=>.7});
  await lite.ready;
  let data,capacity,writes=true;
  const gl={bindVertexArray:noop,bindBuffer:noop,vertexAttribPointer:noop,enableVertexAttribArray:noop,
    useProgram:noop,uniform3fv:noop,uniformMatrix3fv:noop,uniform2fv:noop,blendFunc:noop,enable:noop,disable:noop,
    bufferData(target,bytes){capacity=bytes;},
    bufferSubData(target,offset,packed,start,count){
      assert.ok(offset+count*4<=capacity);
      data=packed.slice(start,start+count);
    },
    depthMask(on){writes=on;},
    drawArrays(mode,start,count){
      assert.equal(count*10,data.length);
      draws.push({data,writes});
    }};
  const gpu=createEffects(gl,{resource:noop,program:()=>({at:noop}),view:''});
  function draw(fx) {
    panels.length=colors.length=draws.length=0;
    lite.draw({hp:0},[],fx);
    gpu.draw(fx,[],{eye,basis,focal});
    assert.ok(writes,'depth writes restored for the next frame');
  }
  return {draw,panels,colors,draws};
}

test('WebGL and Lite share the same grounded supply panels and colored markings',async()=>{
  const {draw,panels,draws}=await scene();
  for(const item of [shield,ammo]) {
    draw(frame([item]));
    assert.equal(draws.length,1);
    const [{data,writes}]=draws;
    assert.ok(writes);
    assert.equal(data.length,panels.length*60);
    const accent=item===shield?0xffceff79:0xff51c4ff;
    assert.ok(panels.some(p=>(p[12]>>>0)===accent));
    let floor=Infinity,top=-Infinity;
    for(const [i,panel] of panels.entries()) {
      for(const [j,corner] of [0,1,2,0,2,3].entries()) {
        const k=i*60+j*10;
        const [x,y,z]=data.subarray(k,k+3);
        floor=Math.min(floor,y);top=Math.max(top,y);
        for(const [axis,value] of [x*243,(6-y)*243,-z].entries()) {
          assert.ok(Math.abs(value-panel[corner*3+axis])<.001);
        }
        const rgba=data.subarray(k+3,k+7).reduce((c,v,a)=>c|(Math.round(v*255)<<(a*8)),0);
        assert.equal(rgba,panel[12]);
        assert.ok(data[k+9]<0,'solid shader branch');
      }
    }
    assert.ok(Math.abs(floor-item.y)<.001 && top-floor>2.25 && top-floor<2.35);
  }
  draw(frame([{...ammo,z:15},{...shield,z:-230},{...ammo,x:240}]));
  assert.equal(panels.length+draws.length,0);
  draw(frame([]));
  assert.equal(panels.length+draws.length,0);
});

for(const backend of ['canvas','cached'])test('Supply markers respect cover on '+backend+' fallback',async()=>{
  const {draw,colors}=await scene(backend);
  draw(frame([shield,ammo]));
  assert.ok(!colors.some(c=>c.startsWith('rgb(')));
  draw(frame([{...shield,z:-8},{...ammo,z:-8}]));
  assert.ok(colors.includes('rgb(121,255,206)'));
  assert.ok(colors.includes('rgb(255,196,81)'));
});

test('Solid props can span batches and leave room for translucent grenade lights',async()=>{
  const ordnance={
    draw(item,x,y,z,fx,emit){
      emit(item,[[-1,0,0],[1,0,0],[1,1,0],[-1,1,0]],{r:1,g:1,b:1,rgba:-1});
    },
    lights(fx,eye,circle){circle([0,2,-10],1,[1,.5,0],.6);}
  };
  const {draw,panels,draws}=await scene('depth',ordnance);
  const supplies=Array(36).fill(shield);
  draw(frame(supplies));
  const n=panels.length;
  assert.ok(draws.length>1);
  const item={x:0,y:2,z:-10};
  draw(frame(supplies,{grenades:[item],blasts:[item]}));
  assert.equal(panels.length,n+2);
  assert.equal(draws.filter(d=>d.writes).reduce((sum,d)=>sum+d.data.length,0),panels.length*60);
  assert.equal(draws.at(-1).writes,false);
  assert.equal(draws.at(-1).data.length,60);
});

test('badges and flag cloth use the same solid team panels on WebGL and Lite',async()=>{
  const {draw,panels,draws}=await scene();
  const prop={x:0,y:.7,z:-17,carrier:-1};
  for(const kind of ['badges','flags']) {
    const colors=[];
    for(const team of [0,1]) {
      draw(frame([],{objectives:{[kind]:[{...prop,team}]}}));
      assert.ok(panels.length>20);
      assert.equal(draws.length,1);
      const [{data,writes}]=draws;
      assert.ok(writes && data.every(Number.isFinite));
      assert.equal(data.length,panels.length*60);
      const shades=new Set();
      for(const [i,panel] of panels.entries()){
        const k=i*60;
        const rgba=data.subarray(k+3,k+7).reduce((c,v,a)=>c|(Math.round(v*255)<<(a*8)),0);
        assert.equal(rgba,panel[12]);
        assert.equal(rgba>>>24,255);
        assert.ok(data[k+9]<0);
        shades.add(rgba);
      }
      colors.push(shades);
    }
    assert.notDeepEqual(colors[0],colors[1]);
    const near=panels.length;
    draw(frame([],{low:true,objectives:{[kind]:[{...prop,z:-114,team:1}]}}));
    assert.ok(panels.length>0 && panels.length<near);
    draw(frame([],{objectives:{[kind]:[{...prop,z:24,team:1}]}}));
    assert.equal(draws.length+panels.length,0);
  }
  draw(frame([],{objectives:{badges:Array.from({length:24},(_,i)=>({...prop,team:i%2}))}}));
  assert.equal(draws.reduce((total,d)=>total+d.data.length,0),panels.length*60);
});
