'use strict';

// Sample frame time in half-second windows so even a very slow phone can
// reduce its drawing buffer promptly. Recover in smaller, less frequent
// steps. Input, layout, simulation and the HUD stay at their original scale.
function createArenaMobileScale() {
  let scale,elapsed=0,frames=0,fast=0;
  return (pixels,dt,active)=>{
    if(scale===undefined) {
      // Start near 720p, preserving native detail on smaller displays.
      scale=Math.min(1,Math.sqrt(921600/pixels));
      return scale;
    }
    if(!active || !(dt>0 && dt<450)) {
      elapsed=frames=fast=0;
      return scale;
    }
    // Limit the weight of a single shader compile or collection pause.
    elapsed+=Math.min(dt,80);
    frames++;
    if(elapsed>=500) {
      const average=elapsed/frames;
      fast=average<18.5 ? fast+elapsed : 0;
      if(average>24)scale=Math.max(.59,scale*.88);
      else if(fast>=3000) {scale=Math.min(1,scale+.055);fast=0;}
      elapsed=frames=0;
    }
    return scale;
  };
}

// A plane's signed coefficients measure centre distance. Their absolute
// values project a box's half extents. Reuse both for scenery and foliage.
function createArenaFrustum() {
  const planes=new Float64Array(24);
  function set(basis,fx,fy) {
    for(let i=0;i<4;i++) {
      const scale=(i<2?fx:fy)*(i%2?-1:1),axis=i<2?0:3;
      for(let k=0;k<3;k++) {
        const value=basis[k+6]+scale*basis[k+axis];
        planes[6*i+k]=value;
        planes[6*i+k+3]=Math.abs(value);
      }
    }
  }
  function intersects(x,y,z,w,h,d) {
    for(let j=0;j<24;j+=6) {
      if(x*planes[j]+y*planes[j+1]+z*planes[j+2]+
         w*planes[j+3]+h*planes[j+4]+d*planes[j+5]<0)return false;
    }
    return true;
  }
  return {set,intersects};
}

// Keep adjacent twigs in their original depth order. Most batches are far
// outside the shader's reach or behind the viewer, even in a dense grove.
function createArenaCanopy(bytes,reach) {
  const source=new Uint8Array(bytes,8),xyz=new Int16Array(bytes,8);
  const batch=16,step=batch*16,groups=Math.ceil(source.length/step);
  const boxes=new Float32Array(groups*6);
  // Each camera retains only its visibility bits and count. The bounds and
  // upload scratch space are shared since WebGL copies the data on upload.
  const cameras=[0,1].map(()=>({visible:new Uint8Array(groups),count:0}));
  const packed=new Uint8Array(source.length);
  for(let i=0;i<groups;i++) {
    const start=i*batch*8,end=Math.min(start+batch*8,xyz.length);
    for(let k=0;k<3;k++) {
      let lo=Infinity,hi=-Infinity;
      for(let j=start+k;j<end;j+=8) {
        lo=Math.min(lo,xyz[j]);hi=Math.max(hi,xyz[j]);
      }
      const unit=k===1?128:32,offset=k===0?759:k===1?0:512;
      boxes[i*6+k]=offset+(lo+hi)/(2*unit);
      boxes[i*6+k+3]=(hi-lo)/(2*unit);
    }
  }
  // Two signed byte axes scaled by 1/28 plus wind displacement < 10
  // per axis. The shader still applies exact distance fade and animation.
  const range=(reach+.01)**2;
  return function update(eye,frustum,upload,objective=false) {
    const camera=cameras[+objective],visible=camera.visible;
    let changed=false;
    for(let i=0,j=0;i<groups;i++,j+=6) {
      const x=boxes[j]-eye[0],y=boxes[j+1]-eye[1],z=boxes[j+2]-eye[2];
      const w=boxes[j+3],h=boxes[j+4],d=boxes[j+5];
      const open=Math.max(0,Math.abs(x)-w)**2+Math.max(0,Math.abs(z)-d)**2<=range &&
        frustum.intersects(x,y,z,w+10,h+10,d+10);
      if(visible[i]!==+open) {visible[i]=+open;changed=true;}
    }
    if(changed) {
      let size=0;
      for(let i=0;i<groups;) {
        if(!visible[i]) {i++;continue;}
        const start=i*step;
        while(i<groups && visible[i])i++;
        const end=Math.min(i*step,source.length);
        packed.set(source.subarray(start,end),size);
        size+=end-start;
      }
      if(size)upload(packed,size);
      camera.count=size/16;
    }
    return camera.count;
  };
}

// Campus geometry is shared by the static sun pass and the view from the player.
// arena/mesh.py keeps positions to 1/1024 of a plan unit so decals stay separated.
async function createRenderer(canvas,quality='auto',roaming=false) {
  const tileNames=['materials/plaster.jpg','materials/brick.jpg','materials/tarmac.jpg',
    'materials/concrete.jpg','materials/grass.jpg','materials/slate.jpg','materials/stone.jpg'];
  const handheld=matchMedia('(pointer:coarse)').matches;
  let mobileScale=handheld && quality==='auto' ? createArenaMobileScale() : null;
  const tileSize=handheld && quality!=='native' ? 512 : 1024;
  const [bytes,lightBytes,leafBytes,meshes,...tiles]=await Promise.all([
    unpackArenaAsset('campus.bin'),unpackArenaAsset('daylight.bin'),unpackArenaAsset('canopy.bin'),prepareArenaMeshes(roaming),
    ...tileNames.map(async name=>createImageBitmap(await (await fetch(name)).blob(),
      {resizeWidth:tileSize,resizeHeight:tileSize,resizeQuality:'high'}))
  ]);
  const [tag, chunks, points, indices] = new Uint32Array(bytes, 0, 4);
  if (tag !== 0x32524143 || bytes.byteLength !== 16 + 36 * chunks + 19 * points + 4 * indices) {
    throw Error('Invalid campus mesh');
  }
  // Only the culling bounds need to survive the GPU upload. A subarray
  // would keep the entire decompressed mesh alive for the whole match.
  const boxes = new Float32Array(bytes, 16, chunks * 9).slice();
  let cursor = 16 + boxes.byteLength;
  function decode(source, array, start, step, unit) {
    const n = array.length / step, src = new Uint8Array(source, cursor, n * 4);
    let value = 0;
    for (let i = 0; i < n; i++) {
      value += src[i] | (src[i+n] << 8) | (src[i+2*n] << 16) | (src[i+3*n] << 24);
      array[start + i * step] = value * unit;
    }
    cursor += 4 * n;
  }
  const position = new Float32Array(points * 3), elements = new Uint32Array(indices);
  for (let k = 0; k < 3; k++) decode(bytes, position, k, 3, 1/1024);
  const colors = new Uint8Array(bytes, cursor, points * 3);
  cursor += colors.byteLength;
  const surface=new Uint8Array(bytes,cursor,points*4);
  cursor+=surface.byteLength;
  decode(bytes, elements, 0, 1, 1);

  const gl = canvas.getContext('webgl2', {alpha:false, antialias:!mobileScale, powerPreference:'high-performance'});
  if (!gl) throw Error('WebGL 2 unavailable');
  const owned = [];
  function resource(type) {
    const item = gl['create' + type]();
    owned.push(() => gl['delete' + type](item));
    return item;
  }
  function dispose() {
    gl.bindVertexArray(null);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (const release of owned.splice(0)) release();
  }
  function program(vertex, fragment) {
    const p = resource('Program');
    for (const [stage, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(stage);
      gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + source);
      gl.compileShader(shader);
      gl.attachShader(p, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const msg = gl.getAttachedShaders(p).map(s => gl.getShaderInfoLog(s)).join(' ') + gl.getProgramInfoLog(p);
      dispose();
      throw Error('Renderer setup failed: ' + msg);
    }
    const uniforms = {};
    return {p, at: key => uniforms[key] ??= gl.getUniformLocation(p, key)};
  }
  function attrib(i, data, type = gl.FLOAT, length=3) {
    gl.bindBuffer(gl.ARRAY_BUFFER, resource('Buffer'));
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.vertexAttribPointer(i, length, type, type === gl.UNSIGNED_BYTE, 0, 0);
    gl.enableVertexAttribArray(i);
  }
  const map = resource('VertexArray');
  gl.bindVertexArray(map);
  attrib(0, position);
  attrib(1, colors, gl.UNSIGNED_BYTE);
  attrib(2,surface,gl.UNSIGNED_BYTE,4);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, resource('Buffer'));
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, elements, gl.STATIC_DRAW);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  const view = `
    uniform vec3 eye;
    uniform mat3 basis;
    uniform vec2 focal;
    vec4 project(vec3 p) {
      return vec4(p.xy * focal, p.z * 1.00025 - .90011, p.z);
    }`;
  // Slopes with Y = 1 project shadows directly onto the ground plane.
  // Direct, ambient and bounce are linear irradiances. Sky stops are sRGB.
  const skies = {
    morning: {
      sun:[1.9,1,.63], directLight:[2.04,1.49,.98], skyLight:[.4,.56,.78], bounceTint:[.42,.34,.25],
      horizon:[.99,.84,.71], zenith:[.27,.56,.83], haze:[.84,.83,.82], mist:2.35, cloudCover:.05, lamps:0
    },
    midday: {
      sun:[-.54,1,.39], directLight:[1.61,1.42,1.17], skyLight:[.46,.586,.762], bounceTint:[.63,.52,.39],
      horizon:[.84,.91,.98], zenith:[.18,.46,.75], haze:[.75,.815,.87], mist:1.15, cloudCover:0, lamps:0
    },
    overcast: {
      sun:[.25,1,.36], directLight:[.09,.098,.11], skyLight:[.825,.90,.99], bounceTint:[.33,.3,.26],
      horizon:[.82,.86,.89], zenith:[.42,.52,.62], haze:[.77,.805,.84], mist:3.4, cloudCover:1, lamps:0
    },
    golden: {
      sun:[-3.4,1,-1.03], directLight:[2.75,1.18,.38], skyLight:[.4,.367,.49], bounceTint:[.74,.37,.16],
      horizon:[1,.65,.39], zenith:[.27,.33,.59], haze:[.837,.622,.531], mist:2.05, cloudCover:.035, lamps:.15
    },
    night: {
      sun:[.67,1,-.74], directLight:[.085,.15,.28], skyLight:[.065,.124,.242], bounceTint:[.035,.049,.079],
      horizon:[.19,.26,.39], zenith:[.024,.05,.13], haze:[.108,.163,.256], mist:2.61, cloudCover:-.065, lamps:1
    }
  };
  const light = `
    uniform vec3 sun, directLight, skyLight, bounceTint;
    uniform vec3 horizon, zenith, haze;
    uniform float mist, cloudCover, lamps;
    vec3 sunView(vec3 p) {
      // Keep the tallest buildings inside the map, even for the long evening shadows.
      vec2 span=vec2(770.,540.)+abs(sun.xz)*66.;
      return vec3((p.xz - sun.xz * (p.y-56.) - vec2(760.,512.)) / span, -p.y / 128.);
    }`;

  // One stationary shadow map. Linear comparison filtering softens the edges.
  const shadow = program(light + `
    layout(location=0) in vec3 pos;
    void main(){ gl_Position = vec4(sunView(pos), 1.); }`, 'void main(){}');
  const shade = resource('Texture'), fb = resource('Framebuffer');
  const size = Math.min(handheld ? 2048 : quality==='native'?4096:3072,gl.getParameter(gl.MAX_TEXTURE_SIZE));
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, shade);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
  for (const [k,v] of [[gl.TEXTURE_MIN_FILTER,gl.LINEAR], [gl.TEXTURE_MAG_FILTER,gl.LINEAR],
       [gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE],
       [gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE]]) gl.texParameteri(gl.TEXTURE_2D,k,v);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shade, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    dispose();
    throw Error('Shadow map unavailable');
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  function drawSunMap() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, size, size);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(shadow.p);
    gl.bindVertexArray(map);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.3, 2);
    gl.drawElements(gl.TRIANGLES, indices, gl.UNSIGNED_INT, 0);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Repeating grain with mip levels keeps the asphalt and cloud edges stable on movement.
  const grain = new Uint8Array(256 * 256);
  let seed = 731;
  for (let i = 0; i < grain.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    grain[i] = seed >>> 24;
  }
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, resource('Texture'));
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, grain);
  gl.generateMipmap(gl.TEXTURE_2D);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const sky = program(view + `
    out vec3 ray;
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
      ray = basis * vec3(p / focal, 1.);
      gl_Position = vec4(p,1.,1.);
    }`, light + `
    in vec3 ray; out vec4 pixel;
    uniform sampler2D grain;
    uniform float skySeconds;
    float noise(vec2 p){return textureLod(grain,p/256.,0.).r;}
    void main(){
      vec3 d = normalize(ray);
      float y = max(0.,d.y);
      vec3 sky = mix(horizon,zenith,smoothstep(0.,.89,pow(y,.65)));
      float sunDot = max(0.,dot(d,normalize(sun)));
      bool moon = lamps>.5;
      vec3 glow=moon?vec3(.38,.61,1.):directLight*.63;
      float halo=pow(sunDot,12.);
      sky+=glow*(.17*halo+.42*pow(sunDot,430.));
      if (moon) {
        // Stereographic coordinates anchor the stars to the sky, including overhead.
        vec2 field=140.*d.xz/(1.+y);
        float star=noise(floor(field)+.5);
        vec2 delta=fract(field)-.5;
        sky+=smoothstep(.989,1.,star)*smoothstep(.14,.52,y)*exp(-48.*dot(delta,delta))*.58;
      }
      vec2 p=d.xz/(y+.12)*2.+skySeconds*vec2(.009,.003);
      float cloud=noise(p)*.44+noise(p*2.7)*.27+noise(p*6.)*.15+noise(p*15.)*.09+noise(p*35.)*.05;
      float cover=smoothstep(.51,.75,cloud+cloudCover*.26)*smoothstep(.045,.26,y);
      vec3 cloudTone=mix(haze*.82,horizon*.82+glow*.27,smoothstep(.42,.73,cloud));
      sky=mix(sky,cloudTone,cover*.89);
      float disc=smoothstep(.99967,.99987,sunDot);
      sky+=glow*disc*(1.-.94*cover)*(1.-cloudCover);
      if (y<.18) {
        vec2 v = d.xz;
        float ridge = .027+.087*noise(v*6.)+.036*noise(v*18.)+.011*noise(v*81.);
        sky = mix(sky,haze*vec3(.65,.75,.79),smoothstep(-.003,.003,ridge-d.y)*.64);
        float hill = .014+.064*noise(v*11.)+.012*noise(v*52.);
        sky = mix(sky,haze*vec3(.49,.645,.68),smoothstep(-.002,.002,hill-d.y)*.71);
      }
      pixel=vec4(sky,1.);
    }`);

  const tex=(slot,type)=>{
    const t=resource('Texture');
    gl.activeTexture(gl.TEXTURE0+slot);
    gl.bindTexture(type,t);
    gl.texParameteri(type,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(type,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    return t;
  };
  // Surface samples are diffuse photographs. Fresnel, specular and weathering
  // are evaluated in the shader so highlights move with the viewer.
  const array=gl.TEXTURE_2D_ARRAY;
  tex(2,array);
  gl.texStorage3D(array,1+Math.log2(tileSize),gl.SRGB8_ALPHA8,tileSize,tileSize,tiles.length);
  for (const [i,bitmap] of tiles.entries()) {
    gl.texSubImage3D(array,0,0,0,i,tileSize,tileSize,1,gl.RGBA,gl.UNSIGNED_BYTE,bitmap);
    bitmap.close();
  }
  gl.generateMipmap(array);
  gl.texParameteri(array,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  const aniso=gl.getExtension('EXT_texture_filter_anisotropic');
  if (aniso) gl.texParameterf(array,aniso.TEXTURE_MAX_ANISOTROPY_EXT,
    Math.min(handheld?2:4,gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));

  tex(3,gl.TEXTURE_3D);
  let [nx,nz,ny]=new Uint32Array(lightBytes,0,3),grid=new Uint8Array(lightBytes,12);
  if (nx>gl.getParameter(gl.MAX_3D_TEXTURE_SIZE)) {
    const small=new Uint8Array(nx*nz*ny);
    for (let i=0;i<ny*nz;i+=2) for (let x=0;x<nx;x+=2) {
      const j=(i*nx+x)*4;
      small.set(grid.subarray(j,j+4),i*nx+2*x);
    }
    grid=small;nx/=2;nz/=2;
  }
  gl.texImage3D(gl.TEXTURE_3D,0,gl.RGBA8,nx,nz,ny,0,gl.RGBA,gl.UNSIGNED_BYTE,grid);
  for (const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D,k,gl.CLAMP_TO_EDGE);
  // A single overhead colour and height pass allows reflective windows to
  // sample nearby buildings and tree crowns without drawing the scene twice.
  const roof=program(`
    layout(location=0) in vec3 p;
    layout(location=1) in vec3 tint;
    out vec4 roof;
    void main(){
      roof=vec4(tint,clamp((p.y+8.)/128.,0.,1.));
      gl_Position=vec4(p.xz/vec2(760.,512.)-1.,-p.y/130.,1.);
    }`,`in vec4 roof;out vec4 pixel;void main(){pixel=roof;}`);
  const height=tex(4,gl.TEXTURE_2D);
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,1536,1024);
  const topBuffer=resource('Framebuffer'),depth=resource('Renderbuffer');
  gl.bindRenderbuffer(gl.RENDERBUFFER,depth);
  gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,1536,1024);
  gl.bindFramebuffer(gl.FRAMEBUFFER,topBuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,height,0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
  gl.viewport(0,0,1536,1024);gl.clear(gl.DEPTH_BUFFER_BIT|gl.COLOR_BUFFER_BIT);
  gl.useProgram(roof.p);gl.drawElements(gl.TRIANGLES,indices,gl.UNSIGNED_INT,0);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  // The same pools of light as the campus walk. A small top-down texture
  // keeps night lighting a single lookup regardless of the number of lamps.
  function prepareLamps() {
    const pad=document.createElement('canvas');
    pad.width=384;pad.height=256;
    const ctx=pad.getContext('2d');
    ctx.scale(.25,.25);
    ctx.globalCompositeOperation='lighter';
    function pool(x,z,r,cool=false) {
      const gradient=ctx.createRadialGradient(x,z,0,x,z,r);
      gradient.addColorStop(0,cool?'#99cadc':'#ffc27b');
      gradient.addColorStop(.43,cool?'#405665':'#855125');
      gradient.addColorStop(1,'#000000');
      ctx.fillStyle=gradient;
      ctx.fillRect(x-r,z-r,2*r,2*r);
    }
    for(const [x,z] of [[686,860],[491,508],[811,423],[878,342],[884,332],[877,341],
        [882,331],[1124,714],[1252,482],[1261,463],[1269,444],[1277,429]]) pool(x,z,30,x>1200);
    for(const [x,z] of [[712,857],[734,855],[749,837],[497,448],[805,430],[859,381],
        [1004,202],[1210,537],[912,217],[631,599],[1174,370],[1282,356]]) pool(x,z,39);
    tex(8,gl.TEXTURE_2D);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,pad);
  }
  prepareLamps();
  // Only the players move. A smaller orthographic shadow pass follows the
  // camera. Snap it to whole texels so a slow strafe cannot shimmer.
  const moving=program(light+`
    layout(location=0) in vec3 pos;
    layout(location=3) in float bone;
    uniform mat4 bones[24];
    uniform vec3 nearSun;
    void main() {
      vec3 p=(bones[int(bone)]*vec4(pos,1.)).xyz;
      gl_Position=vec4((p.xz-sun.xz*p.y-nearSun.xy)*nearSun.z*2.,-p.y/128.,1.);
    }`,'void main(){}');
  const subsize=Math.min(handheld?768:quality==='native'?2048:1280,gl.getParameter(gl.MAX_TEXTURE_SIZE));
  const shadowSpan=handheld?148:194;
  const dynamic=tex(5,gl.TEXTURE_2D);
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT24,subsize,subsize);
  for (const [k,v] of [[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE]])gl.texParameteri(gl.TEXTURE_2D,k,v);
  const playerBuffer=resource('Framebuffer');
  gl.bindFramebuffer(gl.FRAMEBUFFER,playerBuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,dynamic,0);
  gl.drawBuffers([gl.NONE]);gl.readBuffer(gl.NONE);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) {
    dispose();throw Error('Player shadow map unavailable');
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  const lighting=light+`
    uniform highp sampler2DShadow shade;
    uniform highp sampler3D probes;
    uniform float bounceGain;
    uniform sampler2D roofMap;
    uniform sampler2D lampMap;
    uniform sampler2D grain;
    uniform vec3 eye;
    uniform vec4 flashPoint;
    uniform vec4 pulse[2];
    mat2 spin(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
    vec4 probeAt(vec3 pos) {
      vec3 q=vec3((pos.xz-vec2(128.,112.))*.25,sqrt(4.41+2.*max(0.,pos.y-1.15))-2.1);
      return texture(probes,(q+.5)/vec3(320.,208.,11.));
    }
    vec3 indirect(vec3 p,vec3 n) {
      vec4 lightSample=probeAt(p+n*2.25);
      float access=.16+.84*lightSample.w;
      // The precomputed sky access is direction independent. The RGB probe
      // records a sunny afternoon, so use only its diffuse component at dusk.
      vec3 open=skyLight*(access*(.68+.26*n.y)+.057)+vec3(.011);
      open+=bounceGain*lightSample.rgb*bounceTint*(.77-.31*n.y);
      if (lamps>0.) {
        vec3 pool=texture(lampMap,p.xz/vec2(1536.,1024.)).rgb;
        open+=pool*lamps*(1.-smoothstep(6.,31.,p.y))*(.68+.32*n.y);
      }
      return open;
    }
    float exposureAt(vec3 p,vec3 n) {
      vec3 uv=sunView(p+n*.38)*.5+.5;
      vec2 texel=1./vec2(textureSize(shade,0));
      float total=0.;
      for(int i=0;i<4;i++) {
        vec2 off=vec2(float(i&1),float(i>>1))-.5;
        total+=texture(shade,uv+vec3(off*texel*1.35,-.00022));
      }
      return total*.25;
    }
    vec3 reflected(vec3 p,vec3 r) {
      vec3 sky=mix(horizon*horizon,zenith*zenith,smoothstep(.03,.68,r.y));
      vec3 c=mix(skyLight*vec3(.21,.19,.158),sky,smoothstep(-.15,.105,r.y));
      float stride=3.2;
      for(int i=0;i<16;i++) {
        vec3 q=p+r*stride;
        vec2 uv=q.xz/vec2(1520.,1024.);
        vec4 seen=textureLod(roofMap,uv,0.);
        if(seen.w*128.-8.>q.y){
          c=mix(c,pow(seen.rgb,vec3(2.2))*(skyLight+.25*directLight)*(.76+.23*r.y),.78);
          break;
        }
        stride=stride*1.175+1.8;
      }
      return c;
    }
    vec3 hot(vec3 p,vec3 n) {
      if(flashPoint.w<=0. && pulse[0].w<=0.)return vec3(0.);
      vec3 d=flashPoint.xyz-p;
      float local=flashPoint.w*max(0.,dot(n,d))*inversesqrt(.025+dot(d,d))*13./(2.+dot(d,d));
      // Light only the nearby, facing side of a surface. The overhead
      // depth field catches intervening walls along the path to the flash.
      for(int i=0;i<2;i++) {
        if (pulse[i].w<=0.)break;
        vec3 delta=pulse[i].xyz-p;
        float d2=dot(delta,delta);
        if(d2>=1600. || dot(delta,n)<=0.)continue;
        float energy=pulse[i].w*(1.-smoothstep(360.,1600.,d2))/(9.+d2);
        if(energy<.008)continue;
        float lit=1.;
        for(int j=1;j<8;j++) {
          vec3 q=mix(p+n*.45,pulse[i].xyz,float(j)*.125);
          float h=textureLod(roofMap,q.xz/vec2(1520.,1024.),0.).a*128.-8.;
          if(h>q.y+.9){lit=0.;break;}
        }
        local+=lit*energy*dot(n,delta)*inversesqrt(d2+.25);
      }
      return vec3(1.,.44,.1)*local;
    }
    vec3 film(vec3 x){
      x=max(vec3(0.),x);
      vec3 curve=(x*(2.32*x+.145))/(x*(2.1*x+.98)+.13);
      return pow(clamp(curve,0.,1.),vec3(.45455));
    }
    vec3 fog(vec3 color,float dist,vec3 view){
      float amount=1.-exp(-dist*dist*.000001*mist);
      float scatter=pow(max(0.,dot(view,normalize(sun))),5.);
      return mix(color,mix(haze,horizon,scatter),amount);
    }
  `;
  // A single pan can cover several overlapping walls, trees and terrain
  // surfaces. Determine the nearest opaque triangle before doing the
  // material, lighting and shadow work. Both passes must project identically.
  const geometry=view+`
    invariant gl_Position;
    layout(location=0) in vec3 pos;
    vec4 campusPosition(){return project((pos-eye)*basis);}
  `;
  const depthOnly=program(geometry+'void main(){gl_Position=campusPosition();}','void main(){}');
  const scene=program(geometry+`
    layout(location=1) in vec3 tint;
    layout(location=2) in vec4 surface;
    out vec3 point,base,soft;
    flat out vec2 material;
    out vec2 spinAngle;
    void main() {
      point=pos;base=tint;
      material=vec2(round(surface.x*255.),surface.z);
      float angle=surface.y*1.56466;
      spinAngle=vec2(cos(angle),sin(angle));
      soft=vec3(0.);
      if(surface.w>0.){
        vec2 st=(surface.zw*255.-1.)/127.-1.;
        soft=vec3(st.x,1.-abs(st.x)-abs(st.y),st.y);
        if(soft.y<0.)soft.xz=(1.-abs(soft.zx))*mix(vec2(-1.),vec2(1.),step(vec2(0.),soft.xz));
      }
      gl_Position=campusPosition();
    }`,lighting+`
    uniform highp sampler2DArray textures;
    uniform highp sampler2DShadow figures;
    uniform vec3 nearSun;
    uniform vec4 contact[8];
    uniform int count;
    in vec3 point,base,soft;
    in vec2 spinAngle;
    flat in vec2 material;
    out vec4 pixel;
    float noise(vec2 p){return texture(grain,p/256.).r;}
    void main(){
      int m=int(material.x);
      vec3 V=normalize(eye-point);
      float dist=length(eye-point);
      vec3 n=normalize(cross(dFdx(point),dFdy(point)));
      if(dot(soft,soft)>.12)n=normalize(soft)*sign(dot(soft,n));
      if(dot(n,V)<0.)n=-n;
      vec3 L=normalize(sun);
      bool level=abs(n.y)>.63;
      vec2 plan=level?point.xz:vec2(dot(point.xz,normalize(vec2(-n.z,n.x))),point.y);
      vec3 T=level?vec3(1,0,0):normalize(vec3(-n.z,0,n.x));
      vec3 B=level?vec3(0,0,1):vec3(0,1,0);
      if(level)plan=mat2(spinAngle.x,-spinAngle.y,spinAngle.y,spinAngle.x)*plan;
      // Curved surfaces need a stable world-space projection. An interpolated
      // tangent would drag the texture when rounding a tree trunk or shrub.
      if (m==6 || m==13) plan=vec2(.843*point.x+.52*point.z,point.y+.227*point.z-.16*point.x);
      float patina=noise(plan*.05)*.59+noise(plan*.015)*.41;
      float fleck=noise(plan*2.24);
      float dirt=noise(plan*vec2(.29,.014));
      float fine=noise(plan*8.)-.5;
      float rough=.82, gloss=.012;
      vec3 albedo=pow(max(base,vec3(.012)),vec3(2.2));
      const vec2 UV[7]=vec2[](vec2(6.6,5.8),vec2(11.4,6.9),vec2(11.,10.),vec2(14,13),
                               vec2(13,6),vec2(7.3,9),vec2(10,11));
      const vec3 MEAN[7]=vec3[](vec3(.695,.673,.595),vec3(.138,.029,.0155),vec3(.437,.423,.394),
        vec3(.505,.405,.268),vec3(.356,.269,.072),vec3(.405,.407,.387),vec3(.203,.179,.136));
      int layer=m==1?0:m==2?1:m==3||m==16?2:m==4?3:m==5?4:m==12?5:m==11?6:-1;
      if(layer>=0) {
        vec2 uv=plan/UV[layer];
        if(!level)uv.y=-uv.y;
        vec3 tex=texture(textures,vec3(uv,layer)).rgb;
        float grainWeight=1.;
        if(layer!=1 && layer<5) {
          vec2 off=vec2(plan.y,-plan.x)/UV[layer]*.73+vec2(.37,.18);
          tex=mix(tex,texture(textures,vec3(off,layer)).rgb,smoothstep(.39,.63,patina));
        }
        vec3 relative=clamp(tex/MEAN[layer],vec3(.18),vec3(3.));
        if(m==5) albedo=mix(albedo,vec3(.14,.17,.042),.44)*(.6+.58*patina);
        if(m==4) albedo*=vec3(.74,.74,.71);
        if(m==3) albedo*=.76;
        if(m==1) {
          albedo*=vec3(.95,.94,.93);
          albedo*=1.-.18*smoothstep(.51,.83,dirt)-.23*(1.-smoothstep(.4,8.,point.y));
        }
        if(m==16) {
          grainWeight=.74;
          rough=.47+.3*patina;
          gloss=.065;
          albedo*=.82+.20*patina;
        }
        albedo*=mix(vec3(1.),relative,grainWeight*(1.-.45*smoothstep(175.,480.,dist)));
        if(dist<156.){
          vec2 e=vec2(.002,0.);
          float v=texture(textures,vec3(uv,layer)).g;
          vec2 d=v-vec2(texture(textures,vec3(uv+e,layer)).g,texture(textures,vec3(uv+e.yx,layer)).g);
          float r=(1.-smoothstep(70.,156.,dist))*(m==2?2.9:.66);
          n=normalize(n+(T*d.x+B*d.y)*r);
        }
      }
      if(m==6 || m==13) {
        float leaf=noise(plan*.72)*.45+fleck*.26+patina*.29;
        if (m==6) {
          albedo=mix(albedo,vec3(.12,.155,.026),.35)*mix(.46,1.23,smoothstep(.24,.78,leaf));
          n=normalize(n+vec3(fleck-.5,leaf-.45,fine)*.58);
        } else {
          float grain=.46*noise(plan*vec2(3.8,.21))+.54*noise(plan*vec2(12.,.6));
          albedo*=.34+1.27*grain;
          n=normalize(n+vec3(.43,.03,-.68)*(grain-.5));
        }
      }
      if(m==8||m==9) {rough=.38;gloss=.086;}
      if(m==7||m==15) {rough=.17;gloss=.29;}
      albedo*=.905+.135*patina+.054*fine;
      float nl=max(0.,dot(n,L));
      float light=nl>.0?exposureAt(point,n):0.;
      vec2 uvShadow=(point.xz-sun.xz*point.y-nearSun.xy)*nearSun.z;
      float shadeMix=1.-smoothstep(.422,.496,max(abs(uvShadow.x),abs(uvShadow.y)));
      if(shadeMix>0. && light>0.) {
        vec3 proj=vec3(uvShadow+.5,.5-point.y/256.-.00037);
        float movingShadow=texture(figures,proj);
        light*=1.-.985*shadeMix*(1.-movingShadow);
      }
      float dark=1.;
      if (n.y>.4 && dist<210.) {
        for (int i=0;i<8;i++){
          if(i>=count)break;
          vec3 q=point-contact[i].xyz;
          if (dot(q.xz,q.xz)>1400. || q.y>1.75)continue;
          float above=clamp(-q.y,0.,12.);
          dark*=1.-.64*exp(-.136*dot(q.xz,q.xz)-.41*above);
          if (shadeMix<1.) {
            vec2 local=q.xz+sun.xz*above;
            float along=clamp(-dot(local,sun.xz)/dot(sun.xz,sun.xz),0.,contact[i].w);
            float span=length(local+sun.xz*along);
            light*=1.-(1.-shadeMix)*.77*(1.-smoothstep(.4,2.1+above*.23,span));
          }
        }
      }
      vec3 H=normalize(L+V);
      vec3 R=reflect(-V,n);
      float nv=max(.001,dot(n,V));
      float edge=pow(1.-nv,5.);
      vec3 daylight=directLight*light;
      vec3 color=albedo*(indirect(point,n)*dark+daylight*nl+hot(point,n));
      float spec=pow(max(0.,dot(n,H)),mix(260.,7.,rough))*(gloss+.08*edge);
      color+=spec*daylight;
      if(m==7 || m==15){
        vec3 env=reflected(point,R);
        vec3 behind=mix(vec3(.014,.027,.041),vec3(.128,.12,.094),step(.87,material.y))*(1.-.8*lamps);
        // Connected windows share a baked seed. The inner shade moves
        // behind the glass as the view angle changes. Skip vehicle glass.
        if(m==7 && lamps>0. && material.y>.62 && abs(n.y)<.22 && point.y>4.) {
          vec2 room=fract(plan/vec2(17.,18.)-vec2(dot(V,T),V.y)*.16/max(.35,nv));
          float shade=.22+.78*smoothstep(.08,.15,room.x)*(.65+.35*room.y);
          vec3 bulb=mix(vec3(1.,.51,.21),vec3(.72,.82,.89),step(.89,material.y));
          behind+=bulb*shade*lamps;
        }
        color=mix(behind,env*vec3(.66,.87,1.),.32+.55*edge)+spec*daylight;
      } else if(m==16 || m==9 || m==8) {
        color+=skyLight*(.038+.147*edge)*(1.-rough)*light;
      }
      if (lamps>0. && point.z>851. && point.z<861. && point.x>677. && point.x<747.) {
        float height=point.y-32.5;
        float crest=1.-smoothstep(2.,12.,distance(point.xy,vec2(686.5,21.)));
        color+=lamps*(.29*exp(-.086*height*height)+crest)*albedo*vec3(1.95,1.07,.42);
      }
      pixel=vec4(fog(film(color),dist,-V),1.);
    }`);
  const bouncedPasses=[],pulsePasses=[],pulseData=new Float32Array(8);
  let illuminated=false;
  function transientLights(cam,players,fx,poses) {
    // Roaming visitors never emit a weapon flash. Keep the reset path for
    // a renderer that has just returned from a combat view.
    if(fx.roam && !illuminated)return;
    // Pick the two strongest sources from this point of view. Costs nothing
    // in uniform uploads when there is no explosion or remote muzzle flash.
    let primary=0,secondary=0;
    pulseData.fill(0);
    function offer(x,y,z,energy) {
      const d=(cam.x-x)**2+(cam.y-y)**2+(cam.z-z)**2;
      if (d>90000) return;
      const value=energy/(180+d);
      if (value<=secondary) return;
      let dest=4;
      if (value>primary) {
        pulseData.copyWithin(4,0,4);secondary=primary;primary=value;dest=0;
      } else secondary=value;
      pulseData.set([x,y,z,energy],dest);
    }
    for (const b of fx.blasts||[]) if (b.age<.44) {
      const fade=1-b.age/.44;
      offer(b.x,b.y+1.7,b.z,510*fade*fade);
    }
    for (let i=0;i<players.length;i++) {
      const p=players[i],dt=fx.now-(fx.flashes[i]??-1000);
      if(i===fx.id || !p || p.npc || p.away || p.respawn || p.equip || dt>=90)continue;
      const k=ArenaFire.flash(p.weapon,dt,fx.dt);
      if(!k)continue;
      const energy=28*k*ArenaFire.profiles[p.weapon].light;
      const tip=poses[i]?.tip;
      if(tip)offer(tip[0],tip[1],tip[2],energy);
      else {
        // Distant players outside the moving shadow map do not have a
        // pose yet. Estimate their flash without solving an extra skeleton.
        const reach=ArenaGear.designs[p.weapon].barrel+1.4,len=reach*Math.cos(p.pitch);
        offer(p.x+len*Math.sin(p.yaw),p.y-.62+reach*Math.sin(p.pitch),p.z-len*Math.cos(p.yaw),energy);
      }
    }
    if (!illuminated && !primary) return;
    for(const [p,where] of pulsePasses) {
      gl.useProgram(p);gl.uniform4fv(where,pulseData);
    }
    illuminated=primary>0;
  }
  const sunPasses=[shadow,moving];
  let daylight, bounceEnabled=true;
  function selectSky() {
    const key=globalThis.ArenaDaylight?.current;
    const setting=Object.hasOwn(skies,key)?skies[key]:skies.midday;
    if (setting===daylight) return;
    daylight=setting;
    for (const shader of sunPasses) {
      gl.useProgram(shader.p);
      for (const [name,value] of Object.entries(setting)) {
        const where=shader.at(name);
        if(where===null) continue;
        if(typeof value==='number')gl.uniform1f(where,value);
        else gl.uniform3fv(where,value);
      }
    }
    drawSunMap();
  }
  function setLighting(shader) {
    sunPasses.push(shader);
    gl.useProgram(shader.p);
    const pulses=shader.at('pulse[0]');
    if (pulses!==null) pulsePasses.push([shader.p,pulses]);
    const gain=shader.at('bounceGain');
    if (gain!==null) {
      bouncedPasses.push([shader.p,gain]);
      gl.uniform1f(gain,1);
    }
    for(const [name,index] of [['shade',0],['grain',1],['textures',2],['probes',3],['roofMap',4],['figures',5],['lampMap',8]]) {
      gl.uniform1i(shader.at(name),index);
    }
  }
  setLighting(sky);setLighting(scene);
  // Bounding-box tests against the four view planes. Combine adjacent ranges.
  const multi = gl.getExtension('WEBGL_multi_draw');
  const counts = new Int32Array(chunks), offsets = new Int32Array(chunks);
  const frustum=createArenaFrustum();
  function drawRanges(n) {
    if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES,counts,0,gl.UNSIGNED_INT,offsets,0,n);
    else for (let i=0;i<n;i++) gl.drawElements(gl.TRIANGLES,counts[i],gl.UNSIGNED_INT,offsets[i]);
  }
  function drawCampus(eye, basis, fx, fy) {
    frustum.set(basis,fx,fy);
    let n = 0;
    for (let i=0; i<boxes.length; i+=9) {
      const x=boxes[i+2]-eye[0], y=boxes[i+3]-eye[1], z=boxes[i+4]-eye[2];
      const w=boxes[i+5], h=boxes[i+6], d=boxes[i+7];
      const range=boxes[i+8];
      if (Math.max(0,Math.abs(x)-w)**2 + Math.max(0,Math.abs(z)-d)**2 > range*range) continue;
      if(!frustum.intersects(x,y,z,w,h,d))continue;
      const start=boxes[i]*4;
      if (n && offsets[n-1]+counts[n-1]*4 === start) counts[n-1]+=boxes[i+1];
      else {offsets[n]=start; counts[n++]=boxes[i+1];}
    }
    if (!n) return;
    gl.bindVertexArray(map);
    gl.useProgram(depthOnly.p);
    gl.uniform3fv(depthOnly.at('eye'),eye);
    gl.uniformMatrix3fv(depthOnly.at('basis'),false,basis);
    gl.uniform2f(depthOnly.at('focal'),fx,fy);
    gl.colorMask(false,false,false,false);
    drawRanges(n);
    gl.colorMask(true,true,true,true);
    gl.useProgram(scene.p);
    drawRanges(n);
  }


  // The original model provides the planting and the broad shadow shapes.
  // A small cluster of shaded leaves breaks up close outlines. All branches
  // share one mipmapped mask, generated once without an image download.
  function foliage() {
    const [header,instances]=new Uint32Array(leafBytes,0,2);
    if(header!==0x3146454c || leafBytes.byteLength!==8+instances*16) throw Error('Invalid leaf buffer');
    const sprig=document.createElement('canvas');
    sprig.width=sprig.height=256;
    const g=sprig.getContext('2d');
    g.translate(128,128);g.lineCap='round';
    for (let j=0;j<5;j++) {
      g.save();
      g.rotate(j*2.4);
      const h=101+11*Math.cos(3.7*j);
      g.lineWidth=2.4;g.strokeStyle='#655038';
      g.beginPath();g.moveTo(0,0);g.lineTo(0,-h);g.stroke();
      for(let i=0;i<8;i++) {
        g.save();
        g.translate(0,-(i+1)*h/9);
        g.rotate((i%2?1:-1)*(.51+.83*(1-i/8))+.24*Math.sin(1.6*i+7*j));
        const length=29+6*Math.cos(i*14+j*.1);
        g.scale(length/30,.91*length/30);
        const t=132+Math.round(52*Math.cos(3.4*i+j));
        g.fillStyle='rgb('+t+','+(t+7)+','+(t-18)+')';
        g.beginPath();g.moveTo(0,0);g.quadraticCurveTo(-14,-12,1,-30);
        g.quadraticCurveTo(13,-8,0,0);g.fill();
        g.lineWidth=1;g.strokeStyle='#c5d193';
        g.beginPath();g.moveTo(0,0);g.lineTo(1,-27);g.stroke();g.restore();
      }
      g.restore();
    }
    tex(6,gl.TEXTURE_2D);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,sprig);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    const reach=handheld?135:264,update=createArenaCanopy(leafBytes,reach);
    // The narrow and peripheral frusta rarely see the same leaves. Keep a
    // buffer for each so a pan doesn't invalidate both on every frame.
    function layer() {
      const vao=resource('VertexArray'),branches=resource('Buffer');
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER,branches);
      for (const [i,n,type,offset] of [[0,3,gl.SHORT,0],[1,3,gl.BYTE,6],[2,3,gl.BYTE,9],[3,4,gl.UNSIGNED_BYTE,12]]) {
        gl.vertexAttribPointer(i,n,type,i===3,16,offset);
        gl.vertexAttribDivisor(i,1);
        gl.enableVertexAttribArray(i);
      }
      function upload(packed,size) {
        gl.bindBuffer(gl.ARRAY_BUFFER,branches);
        gl.bufferData(gl.ARRAY_BUFFER,packed,gl.DYNAMIC_DRAW,0,size);
      }
      return {vao,upload};
    }
    const main=layer(),scope=roaming?null:layer();
    const twigs=program(view+`
      layout(location=0) in vec3 packedPos;
      layout(location=1) in vec3 across;
      layout(location=2) in vec3 along;
      layout(location=3) in vec4 tint;
      uniform float wind,reach;
      out vec2 uv;
      out vec3 point,base;
      flat out vec3 normal;
      void main(){
        vec3 p=packedPos/vec3(32.,128.,32.)+vec3(759.,0.,512.);
        float d=length(p-eye);
        if (d>reach) {gl_Position=vec4(2.,2.,2.,1.);return;}
        uv=vec2(gl_VertexID&1,gl_VertexID>>1);
        vec2 q=uv*2.-1.;
        float fade=1.-smoothstep(reach*.69,reach,d);
        float wave=sin(wind*1.23+p.x*.087+p.z*.029)+.32*sin(wind*3.4+tint.w*6.28);
        vec3 drift=wave*vec3(.135,.066,.038)*(.47+dot(q,q)*.31);
        point=p+((across*q.x+along*q.y)/28.+drift)*fade;
        normal=normalize(cross(across,along));
        base=pow(tint.xyz,vec3(2.2));
        gl_Position=project((point-eye)*basis);
      }`,lighting+`
      in vec3 point,base;
      flat in vec3 normal;
      in vec2 uv;
      uniform sampler2D mask;
      out vec4 pixel;
      void main(){
        vec4 leaf=texture(mask,uv);
        if (leaf.a<.405) discard;
        vec3 v=normalize(eye-point);
        vec3 n=normal*sign(dot(normal,v));
        vec3 L=normalize(sun);
        vec3 tint=mix(base,vec3(.122,.175,.025),.36);
        float light=exposureAt(point,n);
        float nl=.35+.65*max(dot(n,L),0.);
        float transmission=.63*pow(max(0.,dot(-v,L)),3.);
        vec3 lit=indirect(point,n)+light*directLight*(vec3(.84,.9,.94)*nl+vec3(.55,.86,.3)*transmission);
        vec3 c=tint*(lit+hot(point,n))*leaf.rgb*2.15;
        pixel=vec4(fog(film(c),length(eye-point),-v),1.);
      }`);
    setLighting(twigs);
    gl.uniform1i(twigs.at('mask'),6);
    gl.uniform1f(twigs.at('reach'),reach);
    return (eye,basis,fx,fy,flash,time,objective)=>{
      const {vao,upload}=objective?scope:main;
      const count=update(eye,frustum,upload,objective);
      gl.bindVertexArray(vao);
      gl.useProgram(twigs.p);
      gl.uniform3fv(twigs.at('eye'),eye);
      gl.uniformMatrix3fv(twigs.at('basis'),false,basis);
      gl.uniform2f(twigs.at('focal'),fx,fy);
      gl.uniform4fv(twigs.at('flashPoint'),flash);
      gl.uniform1f(twigs.at('wind'),time*.001);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);
    };
  }
  const drawLeaves=foliage();

  const maxBuffer=gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
  const actor=createModels(gl,{program,resource,view,lighting,setLighting},meshes);
  // The optic has a separate square camera at the eye. Clip its frustum
  // to the rear glass instead of zooming the entire canvas. Both views
  // share this frame's player poses, lighting, scene and shadow textures.
  function makeOptic() {
    // The coating is opaque. Write a conservative near-depth disc into
    // the peripheral view and a matching exterior ring into the objective.
    // Early depth testing skips terrain and sky shading that cannot be seen.
    const mask=program(`
      uniform vec2 centre,extent,radii;
      void main(){
        float a=float(gl_VertexID>>1)*(6.28318530718/32.);
        vec2 p=vec2(cos(a),sin(a))*radii[gl_VertexID&1];
        gl_Position=vec4(centre+extent*p,-1.,1.);
      }`,`out vec4 pixel; void main(){pixel=vec4(0.,0.,0.,1.);}`);
    function cover(o,w,h,span,size) {
      const unit=Math.min(w,h),through=!!size;
      gl.useProgram(mask.p);
      gl.bindVertexArray(null);
      if(through) {
        // The distortion moves samples toward the shot axis by at most
        // 2.2%. Retain bilinear neighbours and circumscribe the 32-gon.
        const radius=(1.039*o.radius+.022*Math.hypot(o.x,o.y))/span;
        gl.uniform2f(mask.at('centre'),2*o.x/span,-2*o.y/span);
        gl.uniform2f(mask.at('extent'),2,2);
        gl.uniform2f(mask.at('radii'),(radius+2/size)*1.005,2);
      } else {
        gl.uniform2f(mask.at('centre'),2*o.x*unit/w,-2*o.y*unit/h);
        gl.uniform2f(mask.at('extent'),2*unit/w,2*unit/h);
        gl.uniform2f(mask.at('radii'),0,Math.max(0,o.radius-2/unit));
      }
      gl.drawArrays(gl.TRIANGLE_STRIP,0,66);
    }
    const lens=program(`
      uniform vec2 centre,extent;
      out vec2 lensUV;
      void main(){
        vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
        lensUV=p;
        gl_Position=vec4(centre+extent*p,0.,1.);
      }`,`
      uniform sampler2D opticalImage;
      uniform vec4 windowInGlass;
      uniform float power,rectangular,coating;
      in vec2 lensUV;
      out vec4 pixel;
      void main(){
        vec2 q=lensUV*1.04;
        float r=length(q);
        if(rectangular>.5) {
          // Distance from the axis to a rounded square. The flat edge
          // must reach exactly 1 so no pixels escape the sight window.
          const float straight=.868;
          vec2 a=abs(q)-straight;
          r=length(max(a,0.))+min(max(a.x,a.y),0.)+straight;
        }
        if(r>1.039)discard;
        // The image remains centred on the actual shot ray as the weapon is
        // raised. Optical distortion falls to zero near the aiming point.
        vec2 axis=q*windowInGlass.z+windowInGlass.xy;
        float edge=r*r;
        vec2 at=axis*(1.-.0185*edge*edge)+.5;
        vec3 image=texture(opticalImage,at*windowInGlass.w).rgb;
        float rim=smoothstep(.73,1.,r);
        image*=mix(vec3(1.),vec3(.925,1.,1.028),.5+.4*edge);
        image*=1.-.038*edge-.39*rim*rim;
        float glint=smoothstep(.43,.99,dot(q,vec2(-.638,.77)));
        image+=vec3(.035,.122,.169)*glint*(.36+.64*rim);
        image+=vec3(.111,.062,.144)*smoothstep(.61,1.,-q.y)*edge;
        float reflection=.09+.28*max(0.,dot(q,vec2(-.79,.61)))+.069*max(0.,-q.y);
        vec3 steel=vec3(.148,.185,.215)*reflection;
        float groove=smoothstep(.993,1.,r)*(1.-smoothstep(1.003,1.011,r));
        steel+=vec3(.42,.54,.58)*groove*(.12+glint);
        steel+=vec3(.095,.132,.148)*smoothstep(1.025,1.037,r)*(.15+glint);
        image=mix(image,steel,smoothstep(.989,1.001,r));
        // Briefly catch the muzzle light on the coating.
        image+=vec3(.34,.161,.051)*power*edge*(.29+.49*rim);
        image=mix(vec3(.032,.067,.084)+vec3(.061,.13,.174)*glint,image,coating);
        pixel=vec4(image,1.);
      }`);
    // Size the texture once per WebGL context. During a raise or recoil the
    // used viewport can shrink, avoiding any allocation on the input path.
    const lensSize=Math.min(maxBuffer,gl.getParameter(gl.MAX_TEXTURE_SIZE),handheld?672:quality==='native'?1640:1152,
      Math.max(320,Math.ceil(Math.min(canvas.clientWidth||innerWidth,canvas.clientHeight||innerHeight)*
        (devicePixelRatio||1)*.92/64)*64));
    const glass=tex(7,gl.TEXTURE_2D);
    for (const t of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,t,gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,lensSize,lensSize);
    const glassDepth=resource('Renderbuffer'),through=resource('Framebuffer');
    gl.bindRenderbuffer(gl.RENDERBUFFER,glassDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,lensSize,lensSize);
    gl.bindFramebuffer(gl.FRAMEBUFFER,through);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,glass,0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,glassDepth);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE){
      dispose();throw Error('Optical sight buffer unavailable');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.useProgram(lens.p);gl.uniform1i(lens.at('opticalImage'),7);
    function showGlass(o,span,portion,w,h,fire) {
      const unit=Math.min(w,h);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(lens.p);
      gl.bindVertexArray(null);
      gl.uniform2f(lens.at('centre'),2*o.x*unit/w,-2*o.y*unit/h);
      gl.uniform2f(lens.at('extent'),2.08*o.radius*unit/w,2.08*o.radius*unit/h);
      gl.uniform4f(lens.at('windowInGlass'),o.x/span,-o.y/span,o.radius/span,portion);
      gl.uniform1f(lens.at('power'),fire);
      gl.uniform1f(lens.at('coating'),Math.min(1,o.amount*4.6));
      gl.uniform1f(lens.at('rectangular'),+o.square);
      gl.drawArrays(gl.TRIANGLES,0,3);
      gl.enable(gl.DEPTH_TEST);
    }
    return {lensSize,through,showGlass,cover,discardDepth:[gl.DEPTH_ATTACHMENT]};
  }
  // Exploration never renders an optic. Avoid allocating its second color
  // and depth targets, especially on devices with limited graphics memory.
  const optic=roaming?null:makeOptic();
  const floorShadows=new Float32Array(32);
  function frame(yaw,pitch) {
    const s=Math.sin(yaw),c=Math.cos(yaw),u=Math.sin(pitch),v=Math.cos(pitch);
    return [c,0,s,-s*u,v,c*u,s*v,u,-c*v];
  }
  let last=0,slow=0,fast=0,scale=1;
  function draw(me,players,fx) {
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if (!w || !h || !owned.length) return;
    selectSky();
    // Reuse the same sun, sky visibility and shadow maps for a fair
    // comparison. G changes just the indirect energy from nearby surfaces.
    if ((fx.bounce!==false)!==bounceEnabled) {
      bounceEnabled=fx.bounce!==false;
      for(const [p,gain] of bouncedPasses) {
        gl.useProgram(p);gl.uniform1f(gain,+bounceEnabled);
      }
    }
    const dt=fx.now-last;last=fx.now;
    // A slow frame must never change the set of buildings we draw. Adjust
    // resolution only after sustained load, keeping the CSS viewport fixed.
    const cap=quality==='native' ? 16600000 : handheld ? 1380000 : 3000000;
    const base=Math.min(devicePixelRatio || 1,Math.sqrt(cap/(w*h)),maxBuffer/Math.max(w,h));
    if (mobileScale) scale=mobileScale(w*h*base*base,dt,fx.dt!==0 && !document.hidden);
    else if (quality==='auto' && dt>0 && dt<450) {
      slow=dt>29?slow+1:Math.max(0,slow-1);
      fast=dt<19?fast+1:0;
      if (slow>28) {scale=Math.max(.59,scale*.88);slow=fast=0;}
      if (fast>300) {scale=Math.min(1,scale+.055);slow=fast=0;}
    }
    const ratio=base*scale;
    const W=Math.max(1,Math.round(w*ratio)),H=Math.max(1,Math.round(h*ratio));
    if (canvas.width!==W) canvas.width=W;
    if (canvas.height!==H) canvas.height=H;
    const cam=fx.view,eye=[cam.x,cam.y,cam.z],basis=frame(cam.yaw,cam.pitch);
    const snap=v=>Math.round(v*subsize/shadowSpan)*shadowSpan/subsize;
    const [sx,,sz]=daylight.sun;
    const origin=[snap(cam.x-sx*cam.y),snap(cam.z-sz*cam.y),1/shadowSpan,sx,sz];
    gl.bindFramebuffer(gl.FRAMEBUFFER,playerBuffer);
    gl.viewport(0,0,subsize,subsize);gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(moving.p);gl.uniform3f(moving.at('nearSun'),origin[0],origin[1],origin[2]);
    gl.enable(gl.POLYGON_OFFSET_FILL);gl.polygonOffset(1.,1.);
    const poses=actor.shadows(players,fx,moving,origin);
    fx.poses=poses;
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.viewport(0,0,W,H);gl.clear(gl.DEPTH_BUFFER_BIT);
    const unitFocal=1.395*Math.max(.66,Math.min(1,w/h));
    transientLights(cam,players,fx,poses);
    const tip=poses[fx.id]?.tip;
    const pulse=fx.fire && !me.equip && tip ?
      ArenaFire.flash(me.weapon,fx.now-fx.flashes[fx.id],fx.dt) : 0;
    const flash=pulse?[...tip,pulse*ArenaFire.profiles[me.weapon].light]:[0,0,0,0];
    gl.useProgram(sky.p);
    gl.uniform1f(sky.at('skySeconds'),reducedMotion.matches?0:fx.elapsed*.001);
    gl.useProgram(scene.p);
    gl.uniform3fv(scene.at('eye'),eye);
    gl.uniform4fv(scene.at('flashPoint'),flash);
    let n=0;
    for (const p of players) if (p && (!p.npc || fx.roam) && !p.away && !p.respawn && n<8) {
      floorShadows.set([p.x,p.y-10+3.25*p.crouch,p.z,10.5-3.25*p.crouch],n++*4);
    }
    gl.uniform3f(scene.at('nearSun'),origin[0],origin[1],origin[2]);
    gl.uniform4fv(scene.at('contact[0]'),floorShadows);
    gl.uniform1i(scene.at('count'),n);
    function pass(fx,fX,fy,objective) {
      for(const shader of [sky,scene]) {
        gl.useProgram(shader.p);
        gl.uniformMatrix3fv(shader.at('basis'),false,basis);
        gl.uniform2f(shader.at('focal'),fX,fy);
      }
      drawCampus(eye,basis,fX,fy);
      drawLeaves(eye,basis,fX,fy,flash,fx.elapsed,objective);
      gl.useProgram(sky.p);gl.bindVertexArray(null);gl.drawArrays(gl.TRIANGLES,0,3);
      actor.draw(me,players,fx,{eye,basis,focal:[fX,fy],flash,aspect:w/h,objective});
    }
    const o=fx.optic,fy=unitFocal*(o?o.peripheral:fx.zoom);
    if(o && optic)optic.cover(o,w,h);
    pass(o?{...fx,zoom:o.peripheral}:fx,fy*h/w,fy,false);
    if(o && optic) {
      const {lensSize,through,showGlass}=optic;
      // Include the centre of the viewport even while the glass is still
      // off axis. The rendered pixels subtend the exact requested angle.
      const span=2*(Math.max(Math.abs(o.x),Math.abs(o.y))+1.054*o.radius);
      const power=unitFocal*h/Math.min(w,h)*fx.zoom/span;
      const size=Math.min(lensSize,Math.max(96,Math.ceil(Math.min(W,H)*span*(fx.low?.8:1.17))));
      gl.bindFramebuffer(gl.FRAMEBUFFER,through);
      gl.viewport(0,0,size,size);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      if(!o.square)optic.cover(o,w,h,span,size);
      pass(fx,power,power,true);
      gl.invalidateFramebuffer(gl.FRAMEBUFFER,optic.discardDepth);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.viewport(0,0,W,H);
      showGlass(o,span,size/lensSize,w,h,pulse);
    }
  }
  function reset() {
    last=slow=fast=0;scale=1;
    if(mobileScale)mobileScale=createArenaMobileScale();
  }
  return {draw,dispose,reset,lost:()=>gl.isContextLost()};
}
