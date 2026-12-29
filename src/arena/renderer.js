'use strict';

// Campus geometry is shared by the static sun pass and the view from the player.
// arena/mesh.py keeps positions to 1/1024 of a plan unit so decals stay separated.
async function createRenderer(canvas) {
  const response = await fetch('campus.bin');
  if (!response.ok) throw Error('Campus mesh failed to load');
  const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const [tag, chunks, points, indices] = new Uint32Array(bytes, 0, 4);
  if (tag !== 0x31524143 || bytes.byteLength !== 16 + 36 * chunks + 15 * points + 4 * indices) {
    throw Error('Invalid campus mesh');
  }
  const boxes = new Float32Array(bytes, 16, chunks * 9);
  let cursor = 16 + boxes.byteLength;
  function decode(array, start, step, unit) {
    const n = array.length / step, src = new Uint8Array(bytes, cursor, n * 4);
    let value = 0;
    for (let i = 0; i < n; i++) {
      value += src[i] | (src[i+n] << 8) | (src[i+2*n] << 16) | (src[i+3*n] << 24);
      array[start + i * step] = value * unit;
    }
    cursor += 4 * n;
  }
  const position = new Float32Array(points * 3), elements = new Uint32Array(indices);
  for (let k = 0; k < 3; k++) decode(position, k, 3, 1/1024);
  const colors = new Uint8Array(bytes, cursor, points * 3);
  cursor += colors.byteLength;
  decode(elements, 0, 1, 1);

  const gl = canvas.getContext('webgl2', {alpha:false, antialias:false, powerPreference:'high-performance'});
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
  function attrib(i, data, type = gl.FLOAT) {
    gl.bindBuffer(gl.ARRAY_BUFFER, resource('Buffer'));
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.vertexAttribPointer(i, 3, type, type === gl.UNSIGNED_BYTE, 0, 0);
    gl.enableVertexAttribArray(i);
  }
  const map = resource('VertexArray');
  gl.bindVertexArray(map);
  attrib(0, position);
  attrib(1, colors, gl.UNSIGNED_BYTE);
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
  const light = `
    const vec3 sun = vec3(-.64, 1., .42);
    vec3 sunView(vec3 p) {
      return vec3((p.xz - sun.xz * p.y - vec2(760.,512.)) / vec2(770.,540.), -p.y / 128.);
    }`;

  // One stationary shadow map. Linear comparison filtering softens the edges.
  const shadow = program(light + `
    layout(location=0) in vec3 pos;
    void main(){ gl_Position = vec4(sunView(pos), 1.); }`, 'void main(){}');
  const shade = resource('Texture'), fb = resource('Framebuffer');
  const size = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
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
  gl.viewport(0, 0, size, size);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.useProgram(shadow.p);
  gl.enable(gl.POLYGON_OFFSET_FILL);
  gl.polygonOffset(1.3, 2);
  gl.drawElements(gl.TRIANGLES, indices, gl.UNSIGNED_INT, 0);
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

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
  const sky = program(view + `
    out vec3 ray;
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
      ray = basis * vec3(p / focal, 1.);
      gl_Position = vec4(p,1.,1.);
    }`, light + `
    in vec3 ray; out vec4 pixel;
    uniform sampler2D grain;
    float noise(vec2 p){return textureLod(grain,p/256.,0.).r;}
    void main(){
      vec3 d = normalize(ray);
      float y = max(0.,d.y);
      vec3 sky = mix(vec3(.92,.957,.94), vec3(.23,.63,.84), smoothstep(0.,.84,pow(y,.62)));
      vec2 p = d.xz / (y+.12) * 2.;
      float cloud = noise(p) * .52 + noise(p*2.5) * .32 + noise(p*6.) * .16;
      sky = mix(sky,vec3(.99,.99,.98),smoothstep(.51,.77,cloud)*smoothstep(0.,.27,y)*.82);
      float sunDot = max(0.,dot(d,normalize(sun)));
      sky += vec3(.98,.83,.56) * (.18*pow(sunDot,12.) + .75*pow(sunDot,900.));
      if (y<.18) {
        vec2 v = d.xz;
        float ridge = .027+.087*noise(v*6.)+.036*noise(v*18.)+.011*noise(v*81.);
        sky = mix(sky,vec3(.61,.77,.78),smoothstep(-.003,.003,ridge-d.y)*.56);
        float hill = .014+.064*noise(v*11.)+.012*noise(v*52.);
        sky = mix(sky,vec3(.54,.72,.72),smoothstep(-.002,.002,hill-d.y)*.68);
      }
      pixel=vec4(sky,1.);
    }`);
  const scene = program(view + `
    layout(location=0) in vec3 pos;
    layout(location=1) in vec3 tint;
    out vec3 point, base;
    void main() {
      point = pos;
      base = tint;
      gl_Position = project((pos-eye) * basis);
    }`, light + `
    uniform vec3 eye;
    uniform highp sampler2DShadow shade;
    uniform sampler2D grain;
    uniform vec3 shadowAt;
    in vec3 point, base;
    out vec4 pixel;
    void main() {
      vec3 n = normalize(cross(dFdx(point),dFdy(point)));
      vec3 toEye = eye - point;
      float distance2 = dot(toEye,toEye);
      float facing = max(dot(n, normalize(sun)),0.);
      vec3 uv = sunView(point + n*.33)*.5+.5;
      float lit = texture(shade,uv);
      vec3 color = base;
      vec2 plane = abs(n.y) > .6 ? point.xz : vec2(dot(point.xz,vec2(-n.z,n.x)),point.y);
      float grit = texture(grain, plane*.011).r-.5;
      float patina = texture(grain, plane*.00061).r-.5;
      color *= 1. + grit*.065 + patina*.053;
      // Blue reflection on the dark glass, warmer masonry and cool shaded walls.
      if (base.b > base.r*1.21 && base.b < .52 && base.g > .18 && abs(n.y)<.4) {
        vec3 ref=reflect(-normalize(toEye),n);
        color = mix(color,vec3(.45,.75,.84),smoothstep(-.24,.63,ref.y)*.62);
      }
      if (base.r > base.g*1.43 && base.g<.52 && abs(n.y)<.07) {
        vec2 brick = plane / vec2(2.45,1.);
        brick.x += step(.5,fract(brick.y*.5))*.5;
        vec2 seam = abs(fract(brick)-.5);
        color += .058 * smoothstep(.422,.50,max(seam.x,seam.y))*(1.-smoothstep(4500.,30000.,distance2));
      }
      vec3 fill = vec3(.60,.72,.82) + .092 * n.y;
      vec3 direct = vec3(.56,.45,.31) * facing * lit;
      color = color*(fill+direct) + vec3(.006,.026,.036)*(1.-lit);
      // Foot contact grounds the moving rival independently of the static map.
      vec3 delta = (point - shadowAt)*vec3(.29,1.,.34);
      color *= 1.-.46*max(0.,1.-dot(delta,delta));
      float mist = 1.-exp(-distance2 * .00000162);
      pixel = vec4(mix(color,vec3(.78,.88,.89),mist),1.);
    }`);
  for (const shader of [scene, sky]) {
    gl.useProgram(shader.p);
    gl.uniform1i(shader.at('grain'), 1);
  }
  gl.useProgram(scene.p);
  gl.uniform1i(scene.at('shade'), 0);

  // Bounding-box tests against the four view planes. Combine adjacent ranges.
  const multi = gl.getExtension('WEBGL_multi_draw');
  const counts = new Int32Array(chunks), offsets = new Int32Array(chunks);
  function drawCampus(eye, basis, fx, fy, low) {
    const planes = [fx,-fx,fy,-fy].map((scale,i) => {
      const j = i < 2 ? 0 : 3;
      return [0,1,2].map(k => basis[6+k]+scale*basis[j+k]);
    });
    let n = 0;
    next: for (let i=0; i<boxes.length; i+=9) {
      const x=boxes[i+2]-eye[0], y=boxes[i+3]-eye[1], z=boxes[i+4]-eye[2];
      const w=boxes[i+5], h=boxes[i+6], d=boxes[i+7];
      const range=boxes[i+8]*(low ? .7 : 1);
      if (Math.max(0,Math.abs(x)-w)**2 + Math.max(0,Math.abs(z)-d)**2 > range*range) continue;
      for (const [a,b,c] of planes) {
        if (x*a+y*b+z*c + w*Math.abs(a)+h*Math.abs(b)+d*Math.abs(c)<0) continue next;
      }
      const start=boxes[i]*4;
      if (n && offsets[n-1]+counts[n-1]*4 === start) counts[n-1]+=boxes[i+1];
      else {offsets[n]=start; counts[n++]=boxes[i+1];}
    }
    gl.bindVertexArray(map);
    if (multi && n) multi.multiDrawElementsWEBGL(gl.TRIANGLES,counts,0,gl.UNSIGNED_INT,offsets,0,n);
    else for (let i=0;i<n;i++) gl.drawElements(gl.TRIANGLES,counts[i],gl.UNSIGNED_INT,offsets[i]);
  }

  // The moving models share a chamfered block mesh. A joint supplies a local
  // frame for every plate, so an arm or the whole blaster moves as a unit.
  const actor = program(view + `
    layout(location=0) in vec3 pos;
    layout(location=1) in vec3 origin;
    layout(location=2) in mat3 frame;
    layout(location=5) in vec4 paint;
    uniform mat3 axes;
    uniform vec3 anchor;
    uniform bool hand;
    out vec3 relative;
    flat out vec4 base;
    void main(){
      vec3 p = anchor + axes*(origin + frame*pos);
      relative = hand ? p : (p-eye)*basis;
      base = paint;
      gl_Position = project(relative);
    }`, `
    in vec3 relative;
    flat in vec4 base;
    uniform float flash;
    out vec4 pixel;
    void main() {
      vec3 n = normalize(cross(dFdx(relative),dFdy(relative)));
      vec3 v = normalize(-relative);
      vec3 l = normalize(vec3(-.6,.84,-.32));
      float d = max(0.,dot(n,l)), rim = 1.-abs(dot(v,n));
      float shine = pow(max(0.,dot(n,normalize(l+v))),28.);
      vec3 color = base.rgb*(vec3(.55,.63,.68)+d*vec3(.61,.52,.44));
      color += vec3(.15,.22,.25)*rim*rim + .25*shine;
      color = mix(color,base.rgb,base.a);
      pixel = vec4(mix(color,vec3(1.,.86,.56),flash),1.);
    }`);
  const shape = [], octagon = [[-.68,-1],[.68,-1],[1,-.68],[1,.68],[.68,1],[-.68,1],[-1,.68],[-1,-.68]];
  const rings = [[-.5,.42],[-.42,.5],[.42,.5],[.5,.42]].map(([z,r])=>octagon.map(([x,y])=>[x*r,y*r,z]));
  for (let i=0;i<8;i++) {
    const j=(i+1)%8;
    for (let k=0;k<3;k++) {
      const a=rings[k], b=rings[k+1];
      shape.push(...a[i],...b[i],...b[j],...a[i],...b[j],...a[j]);
    }
    for (const k of [0,3]) shape.push(0,0,rings[k][i][2],...rings[k][i],...rings[k][j]);
  }
  const parts = resource('VertexArray'), instances = resource('Buffer');
  const data = new Float32Array(128*16);
  gl.bindVertexArray(parts);
  attrib(0,new Float32Array(shape));
  gl.bindBuffer(gl.ARRAY_BUFFER,instances);
  gl.bufferData(gl.ARRAY_BUFFER,data.byteLength,gl.STREAM_DRAW);
  for (let i=1;i<=5;i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i,i===5?4:3,gl.FLOAT,false,64,(i-1)*12);
    gl.vertexAttribDivisor(i,1);
  }
  const charcoal=[.055,.112,.15,0], steel=[.19,.30,.34,0], white=[.91,.94,.88,0];
  const coral=[1,.31,.085,.49], gold=[1,.7,.16,1], glow=[.74,1,.29,1], teal=[.04,.43,.43,0];
  const identity = [1,0,0, 0,1,0, 0,0,1];
  let count=0;
  function block(p,w,h,d,color,axes=identity) {
    const at=count++*16;
    data.set(p,at);
    for(let i=0;i<9;i++) data[at+3+i]=axes[i]*(i<3?w:i<6?h:d);
    data.set(color,at+12);
  }
  function join(a,b,w,h,color) {
    const dx=b[0]-a[0],dy=b[1]-a[1],dz=b[2]-a[2],d=Math.hypot(dx,dy,dz);
    if (d<.001) return;
    const r=Math.hypot(dx,dz), c=r?dz/r:1, s=r?dx/r:0;
    block([(a[0]+b[0])*.5,(a[1]+b[1])*.5,(a[2]+b[2])*.5],w,h,d,color,
      [c,0,-s, -s*dy/d,r/d,-c*dy/d, dx/d,dy/d,dz/d]);
  }
  function flush(anchor,axes,hand,flash=0) {
    gl.useProgram(actor.p);
    gl.uniform3fv(actor.at('anchor'),anchor);
    gl.uniformMatrix3fv(actor.at('axes'),false,axes);
    gl.uniform1i(actor.at('hand'),hand?1:0);
    gl.uniform1f(actor.at('flash'),flash);
    gl.bindVertexArray(parts);
    gl.bindBuffer(gl.ARRAY_BUFFER,instances);
    gl.bufferSubData(gl.ARRAY_BUFFER,0,data,0,count*16);
    gl.drawArraysInstanced(gl.TRIANGLES,0,shape.length/3,count);
    count=0;
  }
  function frame(yaw,pitch=0) {
    const s=Math.sin(yaw),c=Math.cos(yaw),u=Math.sin(pitch),v=Math.cos(pitch);
    return [c,0,s, -s*u,v,c*u, s*v,u,-c*v];
  }
  // A translucent scan line and a brighter rim make a protected rival distinct.
  const shield = program(view + `
    layout(location=0) in vec3 pos;
    uniform vec3 center;
    out vec3 normal, rel;
    void main(){
      normal=pos;
      rel=center+pos*vec3(4.8,7.,4.8)-eye;
      gl_Position=project(rel*basis);
    }`, `
    uniform float clock;
    in vec3 normal,rel;
    out vec4 pixel;
    void main() {
      float facing=dot(normalize(normal),-normalize(rel));
      if(facing<0.) discard;
      float scan=smoothstep(.925,.99,sin(normal.y*27.-clock*5.));
      float edge=pow(1.-facing,3.);
      pixel=vec4(.45,.95,1.,.07+.66*edge+.18*scan);
    }`);
  const shell=resource('VertexArray'), sphere=[];
  function polar(i,j) {
    const a=i*Math.PI/16,b=(j-8)*Math.PI/16;
    return [Math.cos(a)*Math.cos(b),Math.sin(b),Math.sin(a)*Math.cos(b)];
  }
  for(let i=0;i<32;i++) for(let j=0;j<16;j++) {
    sphere.push(...polar(i,j),...polar(i+1,j),...polar(i,j+1),
      ...polar(i+1,j),...polar(i+1,j+1),...polar(i,j+1));
  }
  gl.bindVertexArray(shell);
  attrib(0,new Float32Array(sphere));

  let stride=0, step=0;
  function rival(p,fx,dt) {
    const speed=Math.min(1,Math.hypot(p.vx,p.vz)/34);
    stride+=dt*speed*13;
    const foot=[p.x,p.y-10,p.z], axes=frame(p.yaw);
    const lift=.28*speed*Math.abs(Math.sin(stride)), chest=7.7+lift;
    const aim=Math.min(1,Math.max(-1,p.pitch)), fire=fx.enemyFire;
    const reach=3.5*Math.cos(aim)-.5*fire, height=chest+.55+3.5*Math.sin(aim);
    // Flexible under-suit, contrasting protective shell, chest cell and twin fins.
    block([0,5.62+lift,0],2.65,1.45,1.87,charcoal);
    block([0,6.28+lift,0],2.42,.52,1.89,white);
    block([0,chest,0],3.14,2.72,2.05,coral);
    block([0,chest+.1,1.02],2.3,1.66,.52,charcoal);
    block([0,chest+.13,1.3],1.42,.36,.17,gold);
    block([0,chest-.18,-1.05],2.42,2.42,.83,charcoal);
    for(const sign of [-1,1]) {
      const travel=Math.sin(stride)*sign*speed, rise=Math.max(0,Math.cos(stride)*sign)*speed;
      const hip=[sign*.77,5.67+lift,0], knee=[sign*.94,3.06+.75*rise,.54+travel*.8];
      const ankle=[sign*.94,.87+1.26*rise,travel*2.12];
      join(hip,knee,1.16,1.25,charcoal);
      join(knee,ankle,1.11,1.1,coral);
      block(knee,1.21,1.24,1.36,steel);
      block([ankle[0],ankle[1]-.28,ankle[2]+.31],1.31,1.17,2,charcoal);
      block([ankle[0],ankle[1]+.15,ankle[2]+.61],1.22,.5,1.24,white);
      block([sign*.68,chest,-1.52],.31,1.64,.19,gold);
      const shoulder=[sign*1.88,chest+.44,.12];
      const elbow=[sign*2.05,chest-1+.66*aim,1.03];
      const hand=[sign>0?.72:.09,height-.32,reach-(sign>0?1.65:.52)];
      join(shoulder,elbow,.98,1.04,charcoal);
      block(shoulder,1.28,1.52,1.73,coral);
      block([sign*1.88,chest+.85,.12],1.32,.25,1.81,gold);
      join(elbow,hand,1.02,1.15,white);
      block(hand,.94,.97,1.1,charcoal);
    }
    // Helmet with dark wraparound visor, continuous luminous face strip, ear pieces.
    block([0,chest+2.65,.12],2.55,2.66,2.42,coral);
    block([0,chest+2.62,.61],2.67,1.26,1.96,charcoal);
    block([0,chest+2.69,1.59],1.97,.23,.12,gold);
    block([0,chest+3.88,.1],.48,.21,1.87,white);
    for(const sign of [-1,1]) block([sign*1.28,chest+2.52,-.04],.44,1.29,1.05,white);
    const muzzle=[.61,height+.76*Math.sin(aim),reach+.76*Math.cos(aim)];
    join([.64,chest+.6,.77],muzzle,1.02,1.02,charcoal);
    block(muzzle,.83,.79,.62,fire>.05?gold:coral);
    flush(foot,axes,false,.68*fx.hit);
    if(fire>.05) {
      const end=[.61,muzzle[1]+Math.sin(p.pitch)*320,muzzle[2]+Math.cos(p.pitch)*320];
      join(muzzle,end,.14*fire,.14*fire,gold);
      block(muzzle,1.53*fire,1.4*fire,2.61*fire,gold);
      flush(foot,axes,false);
    }
    if(p.protection>0) {
      gl.useProgram(shield.p);
      gl.uniform3f(shield.at('center'),p.x,p.y-4,p.z);
      gl.uniform1f(shield.at('clock'),fx.now*.001);
      gl.bindVertexArray(shell);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.TRIANGLES,0,sphere.length/3);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
  }

  function blaster(p,fx,dt,aspect) {
    const speed=Math.min(1,Math.hypot(p.vx,p.vz)/40), t=fx.now*.001;
    step+=dt*speed*11;
    const recoil=fx.fire*fx.fire, tilt=p.reload>0?Math.sin(Math.min(1,p.reload/45)*Math.PI):0;
    const x=Math.min(1.07,.98*aspect) + Math.sin(step)*.052*speed + .009*Math.sin(t*1.54);
    const y=-1.04 + Math.cos(step*2)*.032*speed + .01*Math.cos(t*1.74) - tilt*.33;
    const origin=[x,y,1.48-.16*recoil], angle=.14+.28*tilt, pitch=.055+.065*recoil+.28*tilt;
    const c=Math.cos(angle),s=Math.sin(angle),u=Math.sin(pitch),v=Math.cos(pitch);
    const axes=[c,0,s, s*u,v,-c*u, -s*v,u,c*v];
    // Gloves, wrist guard and a forward support grip.
    join([-.98,-.72,.16],[-.31,-.36,1.26],.43,.41,charcoal);
    join([-.68,-.55,.68],[-.46,-.43,1.03],.46,.46,teal);
    block([-.32,-.22,1.31],.26,.36,.44,charcoal);
    for(let i=0;i<4;i++) block([-.31,-.08,1.16+.10*i],.23,.21,.086,steel);
    block([0,-.38,.21],.32,.65,.41,charcoal);
    block([.13,-.27,.13],.51,.48,.44,steel);
    // Twin ceramic side panels, exposed charge chamber and nickel muzzle fins.
    block([0,0,.8],.58,.54,2.16,charcoal);
    block([0,.02,1.68],.46,.44,1.08,steel);
    block([0,.028,2.24],.5,.46,.31,charcoal);
    block([0,.028,2.15],.51,.47,.09,glow);
    block([0,.02,2.44],.32,.34,.19,teal);
    block([0,.02,.18],.68,.61,.78,teal);
    for(const sign of [-1,1]) {
      block([sign*.285,.075,.68],.145,.46,1.45,white);
      block([sign*.321,.01,1.36],.082,.32,.64,teal);
      block([sign*.352,.032,.86],.033,.077,.74,glow);
      block([sign*.19,.18,1.74],.19,.23,.79,white);
      block([sign*.15,.325,.42],.115,.087,.77,steel);
    }
    for(let i=0;i<5;i++) {
      block([0,.284,1.43+i*.117],.225,.049,.057,charcoal);
      block([-.357,.211,.36+i*.10],.025,.114,.047,steel);
    }
    block([0,.273,1.02],.19,.12,.61,glow);
    block([0,.06,-.213],.53,.42,.122,charcoal);
    block([0,.082,-.281],.37,.18,.017,steel);
    for(let i=0;i<5;i++) block([-.134+i*.067,.082,-.298],.046,.112,.018,
      p.ammo>i*4 && !p.reload?glow:charcoal);
    // Open reflex sight. The central aiming mark remains part of the HUD.
    block([0,.374,.21],.427,.093,.355,charcoal);
    for(const sign of [-1,1]) {
      block([sign*.178,.47,.18],.055,.205,.182,charcoal);
      block([sign*.178,.527,.076],.047,.061,.035,glow);
    }
    block([0,.56,.186],.368,.062,.176,steel);
    flush(origin,axes,true,.09*fx.fire);
    if (fx.fire>.04) {
      const tip=origin.map((v,i)=>v+axes[6+i]*2.61);
      const power=fx.fire;
      join(tip,[0,0,50],.042*power,.042*power,glow);
      for(let i=0;i<6;i++) {
        const a=i*Math.PI/3 + t*4;
        join(tip,[tip[0]+.29*Math.cos(a)*power,tip[1]+.29*Math.sin(a)*power,
          tip[2]+(.57+.2*(i%2))*power],.065*power,.07*power,glow);
      }
      block(tip,.29*power,.31*power,.67*power,[.98,1,.83,1]);
      flush([0,0,0],identity,true);
    }
  }

  let last=0, slow=0, fast=0, quality=1;
  function draw(me,other,fx) {
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if (!w || !h || !owned.length) return;
    const elapsed=fx.now-last;
    last=fx.now;
    const dt=Math.min(.08,Math.max(0,elapsed*.001));
    if(elapsed>0 && elapsed<2000) {
      slow=elapsed>28?slow+(elapsed>100?4:1):Math.max(0,slow-1);
      fast=elapsed<19?fast+1:0;
      if(slow>8) {quality=Math.max(.55,quality-.13); slow=0;}
      if(fast>145) {quality=Math.min(1,quality+.08); fast=0;}
    }
    const ratio=Math.min(window.devicePixelRatio || 1,1.5,Math.sqrt((fx.low?320000:1550000)/(w*h)))*quality;
    const W=Math.max(1,Math.round(w*ratio)), H=Math.max(1,Math.round(h*ratio));
    if(canvas.width!==W) canvas.width=W;
    if(canvas.height!==H) canvas.height=H;
    gl.viewport(0,0,W,H);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    const eye=[me.x,me.y,me.z], basis=frame(me.yaw,me.pitch);
    const fy=1.35*Math.max(.62,Math.min(1,w/h)), fX=fy*h/w;
    for(const shader of [actor,shield,sky,scene]) {
      gl.useProgram(shader.p);
      gl.uniform3fv(shader.at('eye'),eye);
      gl.uniformMatrix3fv(shader.at('basis'),false,basis);
      gl.uniform2f(shader.at('focal'),fX,fy);
    }
    const active=other && other.respawn<=0 && other.hp>0;
    gl.uniform3fv(scene.at('shadowAt'),active?[other.x,other.y-10,other.z]:[0,-100,0]);
    drawCampus(eye,basis,fX,fy,fx.low||quality<.7);
    gl.useProgram(sky.p);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES,0,3);
    if(active) rival(other,fx,dt);
    if(me.respawn<=0 && me.hp>0) {
      gl.clear(gl.DEPTH_BUFFER_BIT);
      blaster(me,fx,dt,w/h);
    }
  }
  return {draw,dispose};
}
