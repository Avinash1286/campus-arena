'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaMotion=require('../src/arena/movement.js');
const source=readFileSync(require.resolve('../src/arena/map-view.js'),'utf8');

// Record the sprite rectangle sent to each backend. The actual WASM depth
// buffer and sprite sampling are exercised separately in raster.test.js.
async function scene(depth,wall=false) {
  const world={eye:10,boxes:wall?[[0,-12,10,1,1,0]]:[],cover:[24],outline:[],discs:[],floors:[]};
  const walker={floor:()=>.7},noop=()=>{},gradient={addColorStop:noop};
  const figures=[],flashes=[];
  const canvas={clientWidth:640,clientHeight:360,dataset:{},getContext:()=>ctx};
  let x,y,sx,sy;
  const ctx={
    setTransform:noop,beginPath:noop,moveTo:noop,lineTo:noop,ellipse:noop,fill:noop,
    fillRect:noop,save:noop,restore:noop,createLinearGradient:()=>gradient,
    createRadialGradient(a,b){flashes.push([a,b]);return gradient;},
    translate(a,b){x=a+canvas.width/2;y=b+canvas.height/2;},
    scale(a,b){sx=a;sy=b;},
    drawImage(tile,a,b,w,h){figures.push([x+a*sx,y+b*sy,w*sx,h*sy]);}
  };
  const software={begin:noop,show:noop,shadow:noop,pose:()=>1,
    figure(tile,left,top,w,h){figures.push([left,top,w,h]);}};
  const tile={drawImage:noop,getImageData:()=>({data:new Uint8ClampedArray(4)}),putImageData:noop};
  const create=runInNewContext(source+'\ncreateMapView',{
    ArenaMotion,performance:{now:()=>0},ModelSpace:{hex:()=>[1,1,1]},
    ArenaPose:{character:p=>({tip:[p.x,p.y-1,p.z+1]})},
    Image:class {async decode(){this.naturalWidth=this.src==='players.webp'?1536:0;}},
    document:{createElement:()=>({getContext:()=>tile})},
    createSoftwareView:async()=>depth?software:null
  });
  const view=create(canvas,world,walker);
  await view.ready;
  const me={x:0,y:10.7,z:0,yaw:0,pitch:0,crouch:0,grounded:true,hp:100};
  function draw(third,rival) {
    figures.length=flashes.length=0;
    const camera=ArenaMotion.camera(walker,world,me,third);
    view.draw(me,rival?[me,rival]:[me],{view:camera,id:0,third,zoom:1,now:100,
      flashes:[null,100],colors:['#bce858','#ff8354'],steps:[],debris:[]});
    return camera;
  }
  return {me,draw,figures,flashes,canvas};
}

for(const depth of [true,false]) {
  const backend=depth?'depth':'canvas';
  test(`Lite ${backend} anchors the shoulder sprite to the boots below and the eyes above`,async()=>{
    const {me,draw,figures,canvas}=await scene(depth);
    for(const crouch of [0,1])for(const pitch of [-1.31,-.65,0,.65,1,1.31]) {
      Object.assign(me,{pitch,crouch,y:10.7-3.25*crouch});
      const eye=draw(true);
      // Crouching while looking straight up can press the camera into
      // the ground, where the game switches to first person.
      if(eye.distance<6) {
        assert.equal(figures.length,0);
        continue;
      }
      assert.equal(figures.length,1);
      const [left,top,w,h]=figures[0];
      assert.ok(w>0 && h>0);
      // The baked atlas spans 13.36 units with the centre 5.6 above the boots.
      const anchor=pitch>0?10-3.25*crouch:0;
      const dy=.7+anchor-eye.y,forward=eye.z-me.z;
      const u=Math.sin(pitch),v=Math.cos(pitch);
      const scale=canvas.height*.675/(forward*v+dy*u);
      const x=canvas.width/2+(me.x-eye.x)*scale;
      const y=canvas.height/2+(forward*u-dy*v)*scale;
      assert.ok(Math.abs(left+w/2-x)<.01,`horizontal anchor at pitch ${pitch}`);
      assert.ok(Math.abs(top+h*(.5+(5.6-anchor)/13.36)-y)<.01,`vertical anchor at pitch ${pitch}`);
    }
  });

  test(`Lite ${backend} hides muzzle flashes behind cover but keeps visible shots`,async()=>{
    const {me,draw,flashes}=await scene(depth,true);
    for(const third of [false,true]) {
      draw(third,{...me,z:-24});
      assert.equal(flashes.length,0);
      draw(third,{...me,z:-8});
      assert.equal(flashes.length,1);
    }
  });
}
