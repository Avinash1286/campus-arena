'use strict';

// Low-memory software view for browsers without hardware WebGL. The build
// supplies a reduced, lit mesh from the same model. The original prism view
// remains available if the browser does not support the WebAssembly module.
async function createSoftwareView(walker) {
  if(typeof WebAssembly!=='object' || typeof DecompressionStream==='undefined')return null;
  const request=async name=>{
    const r=await fetch(name);
    if(!r.ok)throw Error('Missing '+name);
    return r;
  };
  async function image(name,width,height) {
    const img=new Image();
    img.src=name;
    await img.decode();
    if(img.naturalWidth!==width || img.naturalHeight!==height)throw Error('Bad resolution '+name);
    return img;
  }
  const [{instance},bytes,ground,ridge]=await Promise.all([
    request('raster.wasm').then(r=>r.arrayBuffer()).then(data=>WebAssembly.instantiate(data)),
    request('lite.bin').then(r=>new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()),
    image('ground.webp',2560,1024),image('ridge.webp',2048,512)
  ]);
  const [tag,batches,count]=new Uint32Array(bytes,0,3);
  if(tag!==0x31534c41 || bytes.byteLength!==(16+batches*32+count*24))throw Error('Invalid software mesh');
  // The draw loop trusts each batch's first triangle and length.
  const chunks=new Float32Array(bytes,16,batches*8);
  let next=0;
  for(let i=0;i<chunks.length;i+=8) {
    const size=chunks[i+1];
    if(chunks[i]!==next || !Number.isInteger(size) || size<1)throw Error('Invalid software batch');
    next+=size;
  }
  if(next!==count)throw Error('Incomplete software mesh');
  const renderer=instance.exports;
  const maxPixels=1024*600,capacity=72,tileSize=192*192*4;
  const map=65536,tris=map+batches*32,floor=tris+count*24,sky=floor+2560*1024*4;
  const frame=sky+2048*512*4,tiles=frame+8*maxPixels;
  let heap,imageData=null,previous=null,cached=false,backup=null;
  function reserve(end) {
    const memory=renderer.memory;
    const extra=end-memory.buffer.byteLength;
    if(extra>0)memory.grow(Math.ceil(extra/65536));
    heap=new Uint8Array(memory.buffer);
    // Growing memory detaches the canvas pixel view, even during a draw.
    imageData=null;
  }
  // Reserve poses eight at a time. Unused animation slots stay unallocated.
  reserve(Math.max(floor+count*24,tiles+8*tileSize));
  heap.set(new Uint8Array(bytes,16,32*batches),map);
  heap.set(new Uint8Array(bytes,16+32*batches),floor);
  renderer.prepare(floor,tris,count);
  // Reuse the packed mesh's scratch space. Copy one decoded texture at a
  // time so neither ImageData needs to survive the other canvas readback.
  function upload(img,offset) {
    const surface=document.createElement('canvas');
    const width=surface.width=img.naturalWidth,height=surface.height=img.naturalHeight;
    const g=surface.getContext('2d',{willReadFrequently:true});
    g.drawImage(img,0,0);
    heap.set(g.getImageData(0,0,width,height).data,offset);
    surface.width=1;
  }
  upload(ground,floor);upload(ridge,sky);
  let width=0,height=0;
  function begin(eye,w,h,f,S,C,U,V) {
    if(!Number.isInteger(w) || !Number.isInteger(h) || w<1 || h<1 || w*h>maxPixels)
      throw Error('Invalid software framebuffer dimensions');
    if(w!==width || h!==height) {
      width=w;height=h;
      imageData=previous=backup=null;
    }
    const pose=[eye.x,eye.y,eye.z,S,C,U,V,f];
    const size=4*w*h;
    if(previous && pose.every((p,i)=>Math.abs(p-previous[i])<.000001)) {
      if(cached) {
        heap.set(backup,frame);
        return;
      }
      cached=true;
    } else {previous=pose;cached=false;}
    const base=Math.min(eye.y-.65,walker.floor([eye.x,eye.z]));
    renderer.render(frame,frame+size,w,h,floor,sky,f,eye.x,eye.y,eye.z,base,S,C,U,V,map,batches,tris);
    // Keep the pristine landscape only once aim holds for two frames.
    // Adjacent color and depth spans can be restored with a single copy.
    if(cached) {
      if(!backup)backup=new Uint8Array(2*size);
      backup.set(heap.subarray(frame,frame+2*size));
    }
  }
  function show(g) {
    if(!imageData)
      imageData=new ImageData(new Uint8ClampedArray(heap.buffer,frame,width*height*4),width,height);
    g.putImageData(imageData,0,0);
  }
  function pose(index,bytes) {
    if(!Number.isInteger(index) || index<0 || index>=capacity || bytes.length!==tileSize)
      throw Error('Invalid software pose');
    const ptr=tiles+index*tileSize;
    if(ptr+tileSize>heap.length)reserve(tiles+(index+8-index%8)*tileSize);
    heap.set(bytes,ptr);
    return ptr;
  }
  return {begin,show,pose,shadow:renderer.shadow,figure:renderer.figure,panel:renderer.panel};
}
