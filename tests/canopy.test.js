'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const {createArenaCanopy,createArenaFrustum}=runInNewContext(
  readFileSync(require.resolve('../src/arena/renderer.js'),'utf8')+
  '\n({createArenaCanopy,createArenaFrustum})');

test('frustum box tests match all four original camera planes at any zoom',()=>{
  const f=createArenaFrustum();
  for(let i=0;i<2000;i++) {
    const s=Math.sin(i),c=Math.cos(i),u=Math.sin(i*.19),v=Math.cos(i*.19);
    const basis=[c,0,s,-s*u,v,c*u,s*v,u,-c*v];
    const fx=i%5+.28,fy=i%13+.55;
    f.set(basis,fx,fy);
    const [x,y,z]=[0,1,2].map(k=>Math.cos(i*.13+k)*80);
    const w=i%23,h=i%6,d=i%19;
    const visible=[fx,-fx,fy,-fy].every((scale,j)=>{
      const [a,b,c]=[0,1,2].map(k=>basis[6+k]+scale*basis[(j<2?0:3)+k]);
      return x*a+y*b+z*c+w*Math.abs(a)+h*Math.abs(b)+d*Math.abs(c)>=0;
    });
    assert.equal(f.intersects(x,y,z,w,h,d),visible);
  }
});

test('canopy batches preserve edge leaves, partial tails and order without re-uploading unchanged views',()=>{
  const bytes=new ArrayBuffer(8+65*16),xyz=new Int16Array(bytes,8);
  for(let i=0;i<65;i++) {
    // Visible, behind, out of range, straddling the view edge, partial.
    const [x,z]=[[0,-135],[0,65],[0,-150],[16,-10],[2,-55]][i>>4];
    xyz.set([x*32,0,z*32],i*8);
    xyz[i*8+7]=i;
  }
  const frustum=createArenaFrustum(),update=createArenaCanopy(bytes,135);
  const uploads=[],eye=[759,0,512];
  function upload(packed,size) {
    uploads.push(Array.from({length:size/16},(_,i)=>packed[i*16+14]));
  }
  frustum.set([1,0,0,0,1,0,0,0,-1],1,1);
  assert.equal(update(eye,frustum,upload),33);
  const ids=Array.from({length:65},(_,i)=>i);
  assert.deepEqual(uploads[0],[...ids.slice(0,16),...ids.slice(48)]);
  assert.equal(update(eye,frustum,upload),33);
  assert.equal(uploads.length,1);
  frustum.set([-1,0,0,0,1,0,0,0,1],1,1);
  assert.equal(update(eye,frustum,upload),16);
  assert.deepEqual(uploads[1],ids.slice(16,32));
  assert.equal(update([0,0,0],frustum,upload),0);
  assert.equal(update(eye,frustum,upload),16);
  assert.deepEqual(uploads[2],uploads[1]);
});

test('alternating the wide and magnified frusta reuses each view’s foliage buffer',()=>{
  const bytes=new ArrayBuffer(8+32*16),xyz=new Int16Array(bytes,8);
  for(let i=0;i<32;i++)xyz.set([(i<16?0:36)*32,0,-60*32],i*8);
  const eye=[759,0,512],main=createArenaFrustum(),scope=createArenaFrustum();
  const update=createArenaCanopy(bytes,135),uploads=[];
  const upload=(packed,size)=>uploads.push(size/16);
  for(const yaw of [0,.001,.002]) {
    const c=Math.cos(yaw),s=Math.sin(yaw),basis=[c,0,s,0,1,0,s,0,-c];
    main.set(basis,1,1);scope.set(basis,6,6);
    assert.equal(update(eye,main,upload),32);
    assert.equal(update(eye,scope,upload,true),16);
  }
  assert.deepEqual(uploads,[32,16]);
  assert.equal(update([0,0,0],scope,upload,true),0);
  assert.equal(update(eye,main,upload),32);
  assert.equal(update(eye,scope,upload,true),16);
  assert.deepEqual(uploads,[32,16,16]);
});
