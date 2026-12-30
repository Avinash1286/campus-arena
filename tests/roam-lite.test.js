'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=['effects','map-view'].map(file=>readFileSync(require.resolve('../src/arena/'+file+'.js'),'utf8')).join('\n');

test('Free roam sheet has eight directions and twenty transparent pose rows',()=>{
  const bytes=readFileSync(require.resolve('../assets/arena/roam.webp'));
  assert.equal(bytes.toString('ascii',8,16),'WEBPVP8X');
  assert.ok(bytes[20]&16,'atlas must have an alpha channel');
  assert.deepEqual([bytes.readUIntLE(24,3)+1,bytes.readUIntLE(27,3)+1],[8*192,20*192]);
});

// Follow a baked tile through tinting, the shared pose cache and either
// drawing backend. A stray muzzle flash, sight or weapon rig fails the test.
async function scene(depth,roam=true,pending=false) {
  const noop=()=>{},loaded=[],shadows=[],figures=[],guns=[];
  const ctx={setTransform:noop,beginPath:noop,moveTo:noop,lineTo:noop,ellipse:noop,
    fill:noop,fillRect:noop,save:noop,restore:noop,translate:noop,rotate:noop,
    scale:noop,createLinearGradient:()=>({addColorStop:noop}),
    drawImage(tile){if(tile.src)guns.push(tile.src);else figures.push(tile.pose);}};
  const canvas={clientWidth:640,clientHeight:360,dataset:{},getContext:()=>ctx};
  const software={begin:noop,show:noop,pose:(i,data)=>data.pose,
    shadow:pose=>shadows.push(pose),figure:pose=>figures.push(pose)};
  const context={
    Image:class {
      set src(path){this.path=path;this.complete=!pending;this.naturalWidth=1536;loaded.push(path);}
      get src(){return this.path;}
      async decode(){this.complete=true;}
    },
    document:{createElement(){
      const tile={getContext:()=>({
        drawImage(img,x,y){tile.pose=[img.src,x/192,y/192];},
        getImageData:()=>({data:{pose:tile.pose,length:0}}),putImageData:noop
      })};
      return tile;
    }},
    performance:{now:()=>0},ModelSpace:{hex:()=>[1,1,1]},
    ArenaPose:{animate:()=>({handling:0,swap:0,dip:0})},
    createSoftwareView:async()=>depth?software:null
  };
  const world={boxes:[],outline:[],discs:[],floors:[]},walker={floor:()=>.7};
  const create=runInNewContext(source+'\ncreateMapView',context);
  const view=create(canvas,world,walker,roam);
  await view.ready;
  function draw({free=roam,third=true,distance=24,pose={},step={}}={}) {
    figures.length=shadows.length=guns.length=0;
    const me={x:0,y:10.7,z:-24,yaw:0,hp:100,grounded:true,weapon:0,ads:0,crouch:0,...pose};
    me.y-=me.crouch*3.25;
    view.draw(me,[me],{id:0,third,roam:free,zoom:1,view:{x:0,y:10.7,z:0,yaw:0,pitch:0,distance},
      colors:['#bce858'],now:500,steps:[step],debris:[],bob:0,swayX:0,swayY:0,kick:0,land:0,
      flashes:free?[500]:[],fire:+free,optic:free?{amount:1,radius:.2,peripheral:1}:null});
  }
  return {draw,loaded,figures,shadows,guns};
}

for(const depth of [true,false]) {
  const backend=depth?'depth':'canvas';
  test('Free roam '+backend+' uses only unarmed poses for the avatar and its shadow',async()=>{
    const {draw,loaded,figures,shadows,guns}=await scene(depth);
    assert.deepEqual(loaded,['roam.webp?v=3']);
    function check(row,pose={},step={}) {
      draw({pose,step});
      assert.deepEqual(figures,[['roam.webp?v=3',0,row]]);
      assert.deepEqual(shadows,depth?[['roam.webp?v=3',5,row]]:[]);
      assert.deepEqual(guns,[]);
    }
    check(0);check(7,{crouch:1});check(8,{grounded:false});check(9,{slide:26,crouch:1});
    for(let i=0;i<6;i++){
      const step={weight:1,total:(i+.1)/3};
      check(1+i,{},step);
      check(10+i,{sprint:true},step);
      check(1+(6-i)%6,{vz:18,vx:0},step);
      check(10+(6-i)%6,{sprint:true,vx:0,vz:24},step);
    }
    for(let i=0;i<4;i++){
      check(16+i,{crouch:1},{weight:.5,total:(i+.1)/2});
      check(16+(4-i)%4,{crouch:1},{weight:.5,total:(i+.1)/2,dirX:0,dirZ:1});
    }
    for(const third of [true,false]){
      draw({third,distance:0});
      assert.deepEqual(figures,[]);
      assert.deepEqual(guns,[]);
      assert.deepEqual(shadows,depth?[['roam.webp?v=3',5,0]]:[]);
    }
    assert.deepEqual(loaded,['roam.webp?v=3']);
  });
  test('Lite '+backend+' keeps combat and Free roam cache entries separate',async()=>{
    const {draw,loaded,figures,guns}=await scene(depth,false);
    assert.deepEqual(loaded,['players.webp?v=3','gear.webp']);
    draw({pose:{vx:0,vz:18},step:{weight:1,total:.4}});
    assert.deepEqual(figures,[['players.webp?v=3',0,6]]);
    for(const free of [false,true,false]){
      draw({free});
      assert.deepEqual(figures,[[free?'roam.webp?v=3':'players.webp?v=3',0,0]]);
      draw({free,third:false,distance:0});
      assert.deepEqual(guns,free?[]:['gear.webp']);
    }
    assert.deepEqual(loaded,['players.webp?v=3','gear.webp','roam.webp?v=3']);
  });
  test('Lite '+backend+' hides the armed avatar during an unarmed sheet download',async()=>{
    const {draw,figures,guns,shadows}=await scene(depth,false,true);
    draw();
    assert.deepEqual(figures,[['players.webp?v=3',0,0]]);
    draw({free:true});
    assert.deepEqual(figures,[]);
    assert.deepEqual(shadows,[]);
    assert.deepEqual(guns,[]);
  });
}
