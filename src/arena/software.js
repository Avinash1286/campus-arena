'use strict';

// The original texture atlas is baked at midday. Use the same sun directions
// and sky colours as the 3D renderer for the other four conditions. The lift
// in the darker channels keeps surface detail visible in shadow.
const liteDaylight=(()=>{
  const profiles={
    morning: {sun:[1.9,.63],rim:[252,214,181],dome:[69,143,212],
      gain:[1.1,.95,.82],lift:[0,5,16],cloud:[252,235,220],haze:1.65,shade:93},
    overcast:{sun:[.25,.36],rim:[209,219,227],dome:[107,133,158],
      gain:[.78,.83,.89],lift:[19,22,24],cloud:[201,210,218],haze:2.35,shade:36},
    golden:  {sun:[-3.4,-1.03],rim:[255,166,99],dome:[69,84,150],
      gain:[1.14,.79,.55],lift:[4,4,18],cloud:[251,176,124],haze:1.8,shade:109},
    night:   {sun:[.67,-.74],rim:[48,66,99],dome:[6,13,33],
      gain:[.32,.43,.58],lift:[3,8,17],cloud:[51,67,103],haze:2.1,shade:58}
  };
  for(const [key,light] of Object.entries(profiles)) {
    // Three small lookup tables are shared with the software rasterizer.
    const table=light.table=new Uint8ClampedArray(768);
    for(let c=0;c<3;c++)for(let v=0;v<256;v++)
      table[c*256+v]=v*light.gain[c]+light.lift[c];
    light.night=key==='night';
    light.cloudy=key==='overcast';
    light.angle=Math.atan2(-light.sun[0],-light.sun[1]);
  }
  return ()=>{
    const key=globalThis.ArenaDaylight?.current;
    return Object.hasOwn(profiles,key)?profiles[key]:null;
  };
})();

// The panorama is indexed by azimuth and sine of elevation. Retain the
// existing cloud and mountain detail and place the light in world space.
// Rebuild it only when the preset changes, never while panning.
function lightPanorama(pixels,light) {
  const {sun:[x,z],rim,dome,cloud,night,cloudy}=light;
  const {min,max,imul}=Math;
  const inv=1/Math.hypot(x,1,z),azimuth=new Float32Array(2048);
  for(let col=0;col<2048;col++) {
    const a=(col/1024-1)*Math.PI;
    azimuth[col]=(x*Math.sin(a)-z*Math.cos(a))*inv;
  }
  for(let row=0,k=0;row<512;row++) {
    const v=max(0,1-row/510),arc=Math.sqrt(1-v*v);
    const t=min(1,v*1.3)**.55,clear=255-195*t;
    const cloudScale=1/max(28,255-clear),valley=min(1,max(0,(.19-v)*13));
    const r=rim[0]+t*(dome[0]-rim[0]),g=rim[1]+t*(dome[1]-rim[1]),b=rim[2]+t*(dome[2]-rim[2]);
    for(let col=0;col<2048;col++,k+=4) {
      // Mountain silhouettes are cooler than the sky at low elevations.
      // Fade the mask continuously at compressed texture edges.
      const hill=valley*min(1,max(0,(198-pixels[k+1])*.02));
      const cover=min(1,max(0,(pixels[k]-clear)*cloudScale));
      const gap=max(0,1-v*inv-arc*azimuth[col]);
      const halo=cloudy?0:(night?51:92)/(1+gap*83)+(gap<.00024?220:0);
      // Only the brightest stars survive thin cloud. Seed in panorama space
      // so distant lights stay in place while the camera moves.
      const star=night && v>.16 && ((imul((k>>2)^(k>>9),0x9e3779b1)>>>16)<36)?(1-cover)*123:0;
      pixels[k]=(r+(cloud[0]-r)*cover+halo+star)*(1-hill)+rim[0]*.43*hill;
      pixels[k+1]=(g+(cloud[1]-g)*cover+halo*(night?1.1:.82)+star)*(1-hill)+rim[1]*.58*hill;
      pixels[k+2]=(b+(cloud[2]-b)*cover+halo*(night?1.3:.52)+star)*(1-hill)+rim[2]*.70*hill;
    }
  }
}

// A single low-resolution light map keeps night shading independent of the
// lamp count. The lamp locations follow the full campus renderer.
function liteLampMap(map) {
  map.fill(0);
  for(const [x,z] of [[686,860],[491,508],[811,423],[879,342],[884,332],[1124,714],
    [1252,482],[1261,463],[1269,444],[1277,429],[712,857],[734,855],[749,837],
    [497,448],[805,430],[859,381],[1004,202],[1210,537],[912,217],[631,599],[1174,370],[1282,356]]) {
    for(let j=(z>>1)-19;j<=(z>>1)+19;j++)for(let i=(x>>1)-19;i<=(x>>1)+19;i++) {
      const d=Math.max(0,1-((i*2-x)**2+(j*2-z)**2)/1444);
      const index=j*768+i;
      map[index]=Math.min(206,map[index]+d*d*d*172);
    }
  }
}

// Both renderers use gzip. The static package also delta-codes a few large
// byte streams. Restore them in place, without a second full mesh allocation.
async function unpackArenaAsset(name) {
  const r=await fetch(name);
  if(!r.ok)throw Error('Missing '+name);
  const bytes=await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const delta=/-d([14])-\w+\.bin$/.exec(name);
  if(delta) {
    const data=new Uint8Array(bytes),stride=Number(delta[1]);
    for(let i=stride;i<data.length;i++)data[i]+=data[i-stride];
  }
  return bytes;
}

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
    unpackArenaAsset('lite.bin'),
    image('ground.webp',2560,1024),image('ridge.webp',2048,512)
  ]);
  const [tag,batches,count]=new Uint32Array(bytes,0,3);
  if(tag!==0x31534c41 || bytes.byteLength!==(16+batches*32+count*24))throw Error('Invalid software mesh');
  // The draw loop trusts each batch's first triangle and length.
  const chunks=new Float32Array(bytes,16,batches*8);
  const ranges=new Float32Array(batches);
  let next=0;
  for(let i=0;i<chunks.length;i+=8) {
    const size=chunks[i+1];
    if(chunks[i]!==next || !Number.isInteger(size) || size<1)throw Error('Invalid software batch');
    ranges[i/8]=chunks[i+6];
    next+=size;
  }
  if(next!==count)throw Error('Incomplete software mesh');
  const renderer=instance.exports;
  const maxPixels=1024*600,capacity=72,tileSize=192*192*4;
  const map=65536,tris=map+batches*32,floor=tris+count*24,sky=floor+2560*1024*4;
  const palette=sky+2048*512*4,lamps=palette+768;
  const frame=lamps+768*512,tiles=frame+8*maxPixels;
  // Magnified sights alternate two projections every frame. Cache them
  // independently so a stationary sight never evicts the peripheral view.
  // Both views still use one WASM buffer for the moving scene.
  const main={},sight={};
  let heap,view=main;
  function reserve(end) {
    const memory=renderer.memory;
    const extra=end-memory.buffer.byteLength;
    if(extra>0)memory.grow(Math.ceil(extra/65536));
    heap=new Uint8Array(memory.buffer);
    // Growing memory detaches the canvas pixel view, even during a draw.
    main.image=sight.image=null;
  }
  // Reserve poses eight at a time. Unused animation slots stay unallocated.
  reserve(Math.max(floor+count*24,tiles+8*tileSize));
  heap.set(new Uint8Array(bytes,16,32*batches),map);
  heap.set(new Uint8Array(bytes,16+32*batches),floor);
  renderer.prepare(floor,tris,count);
  // Reuse the packed mesh's scratch space. Copy one decoded texture at a
  // time so neither ImageData needs to survive the other canvas readback.
  function upload(img,offset,light) {
    const surface=document.createElement('canvas');
    const width=surface.width=img.naturalWidth,height=surface.height=img.naturalHeight;
    const g=surface.getContext('2d',{willReadFrequently:true});
    g.drawImage(img,0,0);
    const data=g.getImageData(0,0,width,height).data;
    if(light)lightPanorama(data,light);
    heap.set(data,offset);
    surface.width=1;
  }
  upload(ground,floor);
  let lighting,hasLamps=false;
  function relight(light) {
    lighting=light;
    main.pose=sight.pose=null;
    upload(ridge,sky,light);
    if(light)heap.set(light.table,palette);
    if(light?.night && !hasLamps) {
      liteLampMap(heap.subarray(lamps,frame));
      hasLamps=true;
    }
    const rim=light?.rim;
    renderer.daylight?.(light?palette:0,light?.night?lamps:0,
      rim?rim[0]|rim[1]<<8|rim[2]<<16:0,light?.haze??1,light?.shade??100,
      -(light?.sun[0]??-1.12),-(light?.sun[1]??.57));
  }
  relight(liteDaylight());
  let compact=false;
  function begin(eye,w,h,f,S,C,U,V,reduceDetail=false,optical=false) {
    if(!Number.isInteger(w) || !Number.isInteger(h) || w<1 || h<1 || w*h>maxPixels)
      throw Error('Invalid software framebuffer dimensions');
    const light=liteDaylight();
    if(light!==lighting)relight(light);
    // Reducing pixels alone cannot reduce triangle setup. On slow phones
    // shorten the three smallest detail tiers from lite.py, leaving the
    // larger faces (buildings and cover) at their full draw distances.
    if(compact!==reduceDetail) {
      const table=new Float32Array(heap.buffer,map,batches*8);
      for(let i=0;i<batches;i++) {
        const reach=ranges[i];
        if(reach<=156)table[8*i+6]=reduceDetail?reach*.55:reach;
      }
      compact=reduceDetail;
      main.pose=sight.pose=null;
    }
    // Cached older rasterizers cannot switch cameras without redrawing.
    const previousView=view;
    view=optical && renderer.camera?sight:main;
    if(w!==view.width || h!==view.height) {
      view.width=w;view.height=h;
      view.image=view.pose=view.backup=null;
    }
    const pose=[eye.x,eye.y,eye.z,S,C,U,V,f];
    const size=4*w*h;
    const switched=view!==previousView;
    if(view.pose && pose.every((p,i)=>switched?p===view.pose[i]:Math.abs(p-view.pose[i])<.000001)) {
      if(view.cached) {
        if(switched)renderer.camera(frame,frame+size,w,h,f,eye.x,eye.y,eye.z,S,C,U,V);
        heap.set(view.backup,frame);
        return;
      }
      // Cap the extra lens copy at 1 MiB. Oversized optics still render
      // at their full resolution and do not invalidate the main view.
      view.cached=view===main || 2*size<=1048576;
    } else {view.pose=pose;view.cached=false;}
    const base=Math.min(eye.y-.65,walker.floor([eye.x,eye.z]));
    renderer.render(frame,frame+size,w,h,floor,sky,f,eye.x,eye.y,eye.z,base,S,C,U,V,map,batches,tris);
    // Keep the pristine landscape only once aim holds for two frames.
    // Adjacent color and depth spans can be restored with a single copy.
    if(view.cached) {
      view.pose=pose;
      if(!view.backup)view.backup=new Uint8Array(2*size);
      view.backup.set(heap.subarray(frame,frame+2*size));
    }
  }
  function show(g) {
    const {width,height}=view;
    view.image??=new ImageData(new Uint8ClampedArray(heap.buffer,frame,width*height*4),width,height);
    g.putImageData(view.image,0,0);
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
