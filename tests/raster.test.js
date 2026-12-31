'use strict';

const {test,before}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {gzipSync}=require('node:zlib');
const vm=require('node:vm');
const source=name=>readFileSync(resolve(__dirname,'../src/arena',name),'utf8');
let wasm;
before(async()=>{
  const asc=await import('assemblyscript/asc');
  const result=await asc.compileString(source('raster.ts'),{runtime:'stub',noAssert:true,optimizeLevel:3});
  if(result.error)throw Error(result.stderr.toString());
  wasm=result.binary;
});

// Camera looks down -Z from (759, 2, 512). A wall occupies the upper half.
const wall=[
  [-4,2,-3, 4,2,-3, 4,6,-3],
  [-4,2,-3, 4,6,-3, -4,6,-3]
];
const brick=0xff223344,terrain=0xff615242,sky=0xffddccbb,red=0xff0000ff;
function mesh(triangles=wall) {
  const n=triangles.length,bytes=Buffer.alloc(48+24*n);
  bytes.write('ALS1');
  bytes.writeUInt32LE(1,4);bytes.writeUInt32LE(n,8);
  [0,n,759,2,510,12,200,0].forEach((x,i)=>bytes.writeFloatLE(x,16+4*i));
  triangles.forEach((coords,i)=>{
    const face=Buffer.alloc(24);
    coords.forEach((p,j)=>face.writeInt16LE(p*(j%3===1?256:32),2*j));
    face.writeUInt32LE(brick,20);
    face.forEach((b,j)=>bytes[48+j*n+i]=b);
  });
  return bytes;
}
function sprite(color=red) {
  return new Uint8ClampedArray(new Uint32Array(192*192).fill(color).buffer);
}

// Exercise the actual loader, pose cache and WebAssembly with synthetic textures.
async function load(bytes=mesh(),paint) {
  const walker={calls:0,floor(){this.calls++;return .7;}};
  const context={
    WebAssembly,DecompressionStream,Response,ArenaDaylight:{current:'midday'},
    fetch:async name=>new Response(name==='lite.bin'?gzipSync(bytes):wasm),
    Image:class {
      async decode() {
        [this.naturalWidth,this.naturalHeight]=this.src==='ground.webp'?[2560,1024]:[2048,512];
      }
    },
    ImageData:class {
      constructor(data,width,height) {Object.assign(this,{data,width,height});}
    },
    document:{createElement:()=>({getContext:()=>({
      drawImage(){},
      getImageData(x,y,w,h) {
        const pixels=new Uint32Array(w*h).fill(w===2560?terrain:sky);
        paint?.(pixels,w,h);
        return {data:new Uint8ClampedArray(pixels.buffer)};
      }
    })})}
  };
  const create=vm.runInNewContext(source('software.js')+'\ncreateSoftwareView',context);
  const view=await create(walker);
  function begin(w=16,h=12,f=8) {view.begin({x:759,y:2,z:512},w,h,f,0,1,0,1);}
  function show() {
    let out;
    view.show({putImageData({data,width,height}) {
      const p=new Uint32Array(data.buffer,data.byteOffset,width*height).slice();
      out={width,height,p,memory:data.buffer.byteLength,at:(x,y)=>p[x+width*y]};
    }});
    return out;
  }
  return {view,walker,begin,show,daylight:context.ArenaDaylight};
}

test('Lite re-lights a stationary camera, keeps occlusion and restores the original midday frame',async()=>{
  const {view,daylight,begin,show}=await load(mesh([
    [-3,2,-12, 3,2,-12, 3,5,-12],
    [-3,2,-12, 3,5,-12, -3,5,-12]
  ]));
  const tile=view.pose(0,sprite()),palette=[];
  for(const key of ['midday','morning','overcast','golden','night','midday']) {
    daylight.current=key;
    begin();
    const clean=show();
    palette.push([clean.at(8,1),clean.at(8,5),clean.at(8,7)]);
    begin();
    view.figure(tile,0,0,16,12,14,0);
    assert.equal(show().at(8,5),clean.at(8,5));
    begin();
    assert.deepEqual(show().p,clean.p);
  }
  assert.deepEqual(palette[0],[sky,brick,terrain]);
  assert.deepEqual(palette[5],palette[0]);
  for(let i=0;i<3;i++)assert.equal(new Set(palette.map(samples=>samples[i])).size,5);
  assert.ok((palette[3][2]&255)>(palette[0][2]&255),'warm terrain at sunset');
  assert.ok((palette[4][0]&255)<(palette[0][0]&255),'darker night sky');
});

test('Lite preserves wall occlusion and restores both buffers after animated overlays',async()=>{
  const {view,walker,begin,show}=await load();
  const tile=view.pose(0,sprite());
  begin();
  const clean=show();
  assert.equal(clean.at(8,4),brick);
  assert.equal(clean.at(8,7),terrain);
  view.figure(tile,0,0,16,12,4,0);
  assert.equal(show().at(8,4),brick);
  assert.equal(show().at(8,7),red);
  begin();
  view.figure(tile,0,0,16,12,1,0);
  assert.equal(show().at(8,4),red);
  begin();
  assert.deepEqual(show().p,clean.p);
  assert.equal(walker.calls,2);
  view.figure(tile,0,0,16,12,4,0);
  assert.equal(show().at(8,7),red);
  begin(12,16);
  assert.equal(show().height,16);
  assert.equal(show().at(6,7),brick);
  assert.equal(walker.calls,3);
  begin(12,16,6);
  assert.equal(walker.calls,4);
});

test('supply panels share wall, player and terrain depth without entering the scene cache',async()=>{
  const {view,begin,show}=await load();
  const tile=view.pose(0,sprite());
  begin();begin();
  const clean=show();
  const green=0xff41ff96;
  view.panel(-24,-20,4, 24,-20,4, 24,20,4, -24,20,4, green);
  assert.equal(show().at(8,4),brick);
  assert.equal(show().at(8,7),green);
  assert.equal(show().at(8,10),terrain);
  view.figure(tile,0,0,16,12,5,0);
  assert.equal(show().at(8,7),green);
  view.figure(tile,0,0,16,12,2,0);
  assert.equal(show().at(8,7),red);
  begin();
  assert.deepEqual(show().p,clean.p);
  view.panel(-16,-16,-1, 16,-16,2, 16,16,2, -16,16,-1, green);
  const clipped=show();
  assert.equal(clipped.at(2,4),brick);
  for(let y=0;y<12;y++)for(let x=8;x<15;x++)assert.equal(clipped.at(x,y),green);
});

test('one-pixel strips on a moving sight preserve both edges and the winning depth',async()=>{
  const {view,show}=await load();
  const tile=view.pose(0,sprite());
  for(const [width,height,sight] of [[33,19,false],[17,13,true]]) {
    for(const col of [0,1,width-2,width-1]) {
      const yaw=col*.017;
      view.begin({x:759,y:2,z:512},width,height,sight?48:12,
        Math.sin(yaw),Math.cos(yaw),0,1,false,sight);
      const left=col-width/2,right=left+1;
      view.panel(left,-24,1, right,-24,1, right,24,1, left,24,1, 0xfface518);
      view.figure(tile,0,0,width,height,1.2,0);
      const {at}=show();
      for(let y=0;y<height;y++)for(let x=0;x<width;x++)
        assert.equal(at(x,y),x===col?0xfface518:red);
    }
  }
});

test('Lite clips subpixel poses, refreshes detached views and keeps existing tile addresses',async()=>{
  const {view,begin,show}=await load();
  begin();
  const original=show();
  const first=view.pose(0,sprite());
  const last=view.pose(71,sprite(0xf9aa6611));
  view.figure(first,-1.5,-1.5,2,2,1,0);
  view.figure(last,14.8,10.8,1,1,1,0);
  const updated=show();
  assert.ok(updated.memory>original.memory);
  assert.equal(updated.at(0,0),red);
  assert.equal(updated.at(15,11),0xffaa6611);
  assert.equal(updated.p.filter((p,i)=>p!==original.p[i]).length,2);
  begin();
  view.figure(first,0,0,16,12,.3,0);
  assert.deepEqual(show().p,original.p);
  assert.throws(()=>view.pose(72,sprite()),/Invalid software pose/);
  assert.throws(()=>view.pose(0,new Uint8Array(1)),/Invalid software pose/);
  assert.throws(()=>begin(1024,601),/framebuffer/);
});

test('near-plane clipping keeps a straddling wall continuous and rejects geometry behind the eye',async()=>{
  const {begin,show}=await load(mesh([
    [-2,0,1, 2,0,-3, 2,4,-3],
    [-2,0,1, 2,4,-3, -2,4,1],
    [-4,0,2, 4,0,2, 0,6,2]
  ]));
  begin();
  const {at}=show();
  assert.equal(at(15,2),sky);
  for(let y=0;y<12;y++)for(let x=6;x<13;x++)assert.equal(at(x,y),brick);
});

test('a fully visible batch and a batch crossing the view planes cover the same samples',async()=>{
  const bytes=mesh([
    [-3,2,-12, 3,2,-12, 3,5,-12],
    [-3,2,-12, 3,5,-12, -3,5,-12]
  ]);
  bytes.writeFloatLE(500,32);
  bytes.writeFloatLE(5,36);
  const inside=await load(bytes);
  bytes.writeFloatLE(20,36);
  const crossing=await load(bytes);
  for(const [w,h,f] of [[16,12,8],[19,13,8],[13,17,9],[16,12,64000000]]) {
    inside.begin(w,h,f);crossing.begin(w,h,f);
    const result=inside.show();
    assert.deepEqual(result.p,crossing.show().p);
    if(w===16 && f===8) {
      for(let y=0;y<h;y++)for(let x=0;x<w;x++)
        assert.equal(result.at(x,y)===brick,x>=6 && x<10 && y>=4 && y<6);
    } else if(f>1e6) {
      // Stress the conversion of edges many millions of pixels off screen.
      for(let x=0;x<w;x++)assert.equal(result.at(x,5),brick);
    }
  }
});

test('a narrow court edge keeps its last covered pixel during a shallow turn',async()=>{
  // One triangle from the court. Its vertices round to the same screen
  // column but the incremental scanline edges still cover a sample.
  const x=-329.28125,low=2.3984375,high=14.80078125;
  const bytes=mesh([[x,low,-50.1875, x,high,-50.3125, x,low,-50.3125]]);
  bytes.writeFloatLE(430,24);
  bytes.writeFloatLE(9,28);
  bytes.writeFloatLE(462,32);
  const {view,show}=await load(bytes);
  const eye={x:357.7978698,y:14.31345443,z:502.5154036};
  const yaw=.429745657,pitch=-.000747468167;
  view.begin(eye,811,375,375*.675,Math.sin(yaw),Math.cos(yaw),Math.sin(pitch),Math.cos(pitch));
  assert.equal(show().at(588,232),brick);
});

test('Lite filters the campus and court texels independently and wraps the sky at the seam',async()=>{
  const {view,show}=await load(mesh(),(pixels,w,h)=>{
    if(w===2048) {
      for(let row=0;row<h;row++) {
        pixels.fill(red,row*w,row*w+64);
        pixels.fill(brick,(row+1)*w-64,(row+1)*w);
      }
      return;
    }
    for(const [x,y,base] of [[232,318,16],[1536,0,48]]) {
      const at=y*w+x;
      for(const [offset,delta] of [[0,0],[1,64],[w,32],[w+1,96]])
        pixels[at+offset]=0xff000000+(base+delta)*0x010101;
    }
  });
  // The central ray at row 10 lands four units ahead of the camera.
  for(const [x,z,expected] of [[232.5,322.5,0xff404040],[233.125,322.125,0xff606060],
                              [-1,322.5,0xff849782],[1534,322.5,0xff849782]]) {
    view.begin({x,y:2.7,z},16,12,8,0,1,0,1);
    assert.equal(show().at(8,10),expected);
  }
  // The view crosses column 2047 and finishes with a partial 16-pixel span.
  view.begin({x:233,y:2.7,z:322},19,12,128,0,-1,0,1);
  const {at}=show();
  assert.equal(at(0,0),brick);
  assert.equal(at(18,0),red);
});

test('shadows and shields respect the foreground and leave the cached scene clean',async()=>{
  const {view,begin,show}=await load();
  const solid=view.pose(0,sprite()),clear=view.pose(1,sprite(0));
  begin();
  begin();
  const clean=show();
  view.shadow(solid,759,.7,509.4,0);
  const shaded=show();
  assert.notEqual(shaded.at(8,10),terrain);
  assert.equal(shaded.at(8,4),brick);
  begin();
  assert.deepEqual(show().p,clean.p);
  view.figure(clear,0,0,16,12,4,1);
  const shield=show();
  assert.equal(shield.at(8,4),brick);
  assert.notEqual(shield.at(8,7),terrain);
  begin();
  assert.deepEqual(show().p,clean.p);
});

test('Lite refuses an out-of-range triangle batch before passing it to WebAssembly',async()=>{
  const bytes=mesh();
  bytes.writeFloatLE(9999999,20);
  await assert.rejects(load(bytes),/software mesh/);
});

test('stationary sights reuse both landscapes while moving overlays keep the correct camera and depth',async()=>{
  const {view,walker,show,daylight}=await load();
  const tile=view.pose(0,sprite());
  function draw(scope,actors) {
    const [w,h,f]=scope?[12,8,18]:[19,13,8];
    view.begin({x:759,y:2,z:512},w,h,f,0,1,0,1,false,scope);
    if(actors) {
      view.figure(tile,0,0,w,h,4,0);
      view.panel(-3,-2,2, 3,-2,2, 3,2,2, -3,2,2, 0xff117733);
      view.shadow(tile,759,.7,509.4,0);
    }
    return show().p;
  }
  const clean=[draw(false,false),draw(true,false)];
  const actors=[draw(false,true),draw(true,true)];
  assert.equal(walker.calls,4);
  // Growing WASM memory invalidates the canvas views of both cameras.
  view.pose(71,sprite());
  for(const scope of [false,true,false,true]){
    assert.deepEqual(draw(scope,true),actors[+scope]);
    assert.deepEqual(draw(scope,false),clean[+scope]);
  }
  assert.equal(walker.calls,4);
  daylight.current='night';
  for(const scope of [false,true])assert.notDeepEqual(draw(scope,false),clean[+scope]);
  assert.equal(walker.calls,6);
});
