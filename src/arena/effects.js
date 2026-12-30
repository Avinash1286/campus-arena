'use strict';

// Visual debris never enters the authoritative game. Brass and chips use the
// same scale, gravity, walkable surfaces and cover as the projectile solver.
function createDebris(walker,world,sound) {
  const {GRAVITY,direction,trace}=ArenaMotion;
  let list=[],lastDrop=0;
  function add(p) {
    if (list.length>150) list.shift();
    list.push(p);
  }
  function brass(p,slot,i,now) {
    const local=slot===i;
    const s=Math.sin(p.yaw),c=Math.cos(p.yaw);
    const reach=local?2.39:2,side=local?1.12:.81;
    const vel=7.6+Math.random()*3.7;
    const delay=p.weapon===2?282:p.weapon===3?190:24;
    const [nx,ny,nz]=direction(p.yaw,p.pitch);
    const x=p.x+nx*reach+c*side,z=p.z+nz*reach+s*side,y=p.y+ny*reach-.884;
    const xz=Math.hypot(x-p.x,z-p.z);
    if(trace(walker,world,p,[(x-p.x)/xz,0,(z-p.z)/xz],xz)<xz-.04) return;
    add({kind:p.weapon===2?'shell':'case',x,y,z,
      vx:vel*c-2.5*s+p.vx,vy:5.7+Math.random()*3+p.vy,vz:vel*s+2.5*c+p.vz,
      spin:27+Math.random()*13,angle:p.yaw,when:now+delay,life:1.71,local,bounces:0});
  }
  function impact(pos,source,hit,now) {
    const count=hit?8:6;
    const x=source.x-pos.x,y=source.y-pos.y,z=source.z-pos.z;
    const d=Math.max(.1,Math.hypot(x,y,z));
    for(let k=0;k<count;k++) {
      const speed=3+Math.random()*9;
      const r=Math.random()*Math.PI*2,thrust=4+Math.random()*7;
      add({kind:hit?'tag':k%3?'spark':'chip',
        x:pos.x+x*.126/d,y:pos.y+y*.126/d,z:pos.z+z*.126/d,
        vx:x*thrust/d+Math.sin(r)*speed,vy:y*thrust/d+Math.random()*12-2,vz:z*thrust/d+Math.cos(r)*speed,
        spin:19+Math.random()*14,angle:r,when:now,life:.115+Math.random()*.316,bounces:0});
    }
    if (!hit) add({kind:'dust',x:pos.x+.26*x/d,y:pos.y+.26*y/d,z:pos.z+.26*z/d,
      vx:x/d,vy:1.229,vz:z/d,spin:.47,angle:.318,when:now,life:.6});
  }
  function update(now,dt) {
    const t=Math.min(.08333,dt*.001);
    let n=0;
    for(const b of list) {
      const age=(now-b.when)*.001;
      if (age>b.life) continue;
      list[n++]=b;b.age=age;
      if (age<=0 || b.settled) continue;
      const brass=b.kind==='case'||b.kind==='shell';
      const step=Math.min(t,age),g=b.kind==='dust'?0:GRAVITY;
      let dx=b.vx*step,dz=b.vz*step;
      const len=Math.hypot(dx,dz);
      if (brass && len>.002 && trace(walker,world,b,[dx/len,0,dz/len],len+.056)<len+.051) {
        b.vx*=-.37;b.vz*=-.37;
        dx*=0;dz*=0;
      }
      b.x+=dx;b.z+=dz;b.angle+=step*b.spin;
      b.y+=b.vy*step-g*step*step*.5;
      b.vy-=g*step;
      const floor=brass?walker.floor([b.x,b.z])+.055:.74;
      if(b.y<floor && b.vy<0) {
        const speed=-b.vy;
        if(brass && b.local && !b.bounces && now-lastDrop>146) {
          sound.play('case',.062+Math.min(.053,speed*.0015),.74+Math.random()*.45,b);
          lastDrop=now;
        }
        b.bounces++;
        b.y=floor;b.vy=speed*.34;
        b.vx*=.57;b.vz*=.57;b.spin*=.55;
        if (speed<2.4 || b.bounces>=4) b.settled=true;
      }
    }
    list.length=n;
    return list;
  }
  return {brass,impact,update};
}

// Both renderers use the same floor-relative hard cases. Construct the
// chamfered shell, recessed labels and lid hardware once per supply type.
const ArenaCases=(()=>{
  function paint(rgb,light=1) {
    const channel=n=>Math.min(255,Math.round((n&255)*light));
    const r=channel(rgb>>16),g=channel(rgb>>8),b=channel(rgb);
    return {r:r/255,g:g/255,b:b/255,rgba:0xff000000|(b<<16)|(g<<8)|r,css:'rgb('+r+','+g+','+b+')'};
  }
  function build(shield) {
    const faces=[],angle=shield?.16:-.16,c=Math.cos(angle),s=Math.sin(angle);
    const turn=([x,y,z])=>[x*c-z*s,y,x*s+z*c];
    const accent=shield?0x79ffce:0xffc451,body=shield?0x22655f:0x85552d;
    const trim=shield?0x3ab996:0xe49539,dark=0x14262e,steel=0x9fb6b9;
    const lamp=Array.from({length:16},(_,i)=>paint(accent,1+i*.085));
    function panel(points,normal,rgb,detail=false,lit=false,light=1) {
      const corners=points.map(turn),[nx,ny,nz]=turn(normal);
      const [x,y,z]=corners[0];
      faces.push({corners,nx,ny,nz,plane:x*nx+y*ny+z*nz,color:paint(rgb,light),detail,lit});
    }
    function ring(x,y,z) {
      const r=.21;
      return [[r-x,y,-z],[x-r,y,-z],[x,y,r-z],[x,y,z-r],
        [x-r,y,z],[r-x,y,z],[-x,y,z-r],[-x,y,r-z]];
    }
    let lower=ring(1.92,0,1.48);
    function band(x,y,z,color) {
      const upper=ring(x,y,z);
      for(let i=0;i<8;i++) {
        const j=(i+1)%8,a=lower[i],b=upper[i],d=lower[j];
        const dx=d[0]-a[0],dz=d[2]-a[2],h=b[1]-a[1];
        const nx=h*dz,ny=(b[2]-a[2])*dx-(b[0]-a[0])*dz,nz=-h*dx;
        const sun=Math.max(0,(-1.12*nx+ny+.57*nz)/Math.hypot(nx,ny,nz));
        panel([a,b,upper[j],d],[nx,ny,nz],color,false,false,.78+.29*sun);
      }
      lower=upper;
    }
    band(1.92,.19,1.48,dark);
    band(1.83,.28,1.4,0x52646a);
    band(1.83,1.57,1.4,body);
    band(1.93,1.7,1.49,0x0b161e);
    band(1.93,2.07,1.49,trim);
    band(1.74,2.26,1.3,accent);
    const up=[0,1,0];
    for(const ids of [[0,1,2,7],[7,2,3,6],[6,3,4,5]])panel(ids.map(i=>lower[i]),up,dark);
    // A short pulse lights a lens set into the lid. The markings
    // themselves stay at a fixed brightness from every approach.
    function mark(rect,size) {
      if(shield) {
        rect(0,0,size,size*.31,accent,.046);
        rect(0,0,size*.31,size,accent,.046);
      } else {
        for(const i of [-1,0,1])rect(i*size*.35,0,size*.21,size*.91,accent,.046);
      }
    }
    function top(u,v,w,h,color,lift,detail=false,lit=false) {
      const y=2.26+lift,x=w/2,z=h/2;
      panel([[u-x,y,v-z],[u+x,y,v-z],[u+x,y,v+z],[u-x,y,v+z]],up,color,detail,lit);
    }
    top(0,0,2.1,2.06,0x203942,.015,true);
    mark(top,1.73);
    for(const sign of [-1,1]) {
      top(sign*1.32,0,.22,2.43,0x4a6067,.035,true);
      for(const end of [-1,1])top(sign*1.32,end*.91,.14,.25,steel,.055,true);
      top(0,sign*1.131,.94,.12,accent,.038,true,true);
    }
    for(const side of [false,true])for(const sign of [-1,1]) {
      const normal=side?[sign,0,0]:[0,0,sign];
      function rect(u,v,w,h,color,lift,detail=false,lit=false) {
        const n=sign*((side?1.83:1.4)+lift);
        const p=(x,y)=>side?[n,v+y+.92,u+x]:[u+x,v+y+.92,n];
        panel([p(-w/2,-h/2),p(w/2,-h/2),p(w/2,h/2),p(-w/2,h/2)],normal,color,detail,lit);
      }
      rect(0,0,1.62,1.18,dark,.018);
      mark(rect,1.01);
      rect(0,.965,.91,.19,dark,.113,true);
      rect(0,.965,.67,.093,accent,.14,true,true);
      for(const end of [-1,1]) {
        const u=end*(side?.97:1.32);
        rect(u,0,.22,1.28,0x12202a,.037,true);
        rect(u,.48,.29,.32,steel,.067,true);
        rect(u,.49,.17,.105,0x31414a,.082,true);
        rect(u,.965,.28,.35,dark,.122,true);
      }
    }
    return {faces,lamp};
  }
  const shield=build(true),ammo=build(false);
  function draw(item,ex,ey,ez,fx,emit) {
    const x=ex-item.x,y=ey-item.y,z=ez-item.z;
    const close=x*x+y*y+z*z<72*72*fx.zoom*fx.zoom;
    const mesh=item.kind==='shield'?shield:ammo;
    const glow=mesh.lamp[Math.round(7.5+7.5*Math.sin((fx.elapsed||0)*.005+item.x))];
    for(const face of mesh.faces) {
      if((face.detail && !close) || face.nx*x+face.ny*y+face.nz*z<=face.plane)continue;
      emit(item,face.corners,face.lit?glow:face.color);
    }
  }
  return {draw,paint};
})();

// Both views cull by the same world-space center, radius and range. The
// larger grenade bounds also include its trail and the expanding blast.
function eachEffectMesh(fx,visit) {
  if(fx.supplies)for(const item of fx.supplies)visit(item,ArenaCases,1.14,3,220);
  if(typeof ArenaOrdnance==='undefined')return;
  if(fx.grenades)for(const item of fx.grenades)visit(item,ArenaOrdnance,0,5,220);
  if(fx.blasts)for(const item of fx.blasts)visit(item,ArenaOrdnance,0,22,290);
}

// One buffer for solid props, then translucent splinters, smoke and tracers.
// The depth test stays active. A muzzle behind a wall cannot light up a
// player's reticle on the other side.
function createEffects(gl,{program,resource,view}) {
  const {add,sub,scale,unit,cross,mix,dot}=ModelSpace;
  const shader=program(view+`
    layout(location=0) in vec3 position;
    layout(location=1) in vec4 tint;
    layout(location=2) in vec3 uv;
    out vec4 color;
    out vec3 field;
    void main(){
      gl_Position=project((position-eye)*basis);
      color=tint;
      field=uv;
    }`,`
    in vec4 color;
    in vec3 field;
    out vec4 pixel;
    void main(){
      if(field.z<-.5){pixel=color;return;}
      vec2 q=field.xy;
      float r=length(q);
      float a=color.a;
      vec3 rgb=color.rgb;
      if(field.z>1.5){
        float rays=pow(abs(sin(5.*atan(q.y,q.x)+r*.847)),5.);
        float glow=exp(-r*r*7.)*.76;
        float light=(1.-smoothstep(.0,.92,r))*(.19+rays*.86);
        a*=min(1.,glow+light);
        rgb=mix(color.rgb,vec3(1.,1.,.93),glow);
      } else if(field.z>.5) {
        a*=max(0.,1.-r*r);
      } else {
        a*=1.-smoothstep(.56,1.,abs(q.y));
        rgb+=vec3(.126)*smoothstep(.51,.88,1.-abs(q.y-.23));
      }
      pixel=vec4(rgb,a);
    }`);
  const array=resource('VertexArray'),vbo=resource('Buffer');
  gl.bindVertexArray(array);gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
  const packed=new Float32Array(60*640);
  gl.bufferData(gl.ARRAY_BUFFER,packed.byteLength,gl.DYNAMIC_DRAW);
  for(const [i,n,offset] of [[0,3,0],[1,4,3],[2,3,7]]) {
    gl.vertexAttribPointer(i,n,gl.FLOAT,false,40,offset*4);gl.enableVertexAttribArray(i);
  }
  const UV=[[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]];
  let cursor=0,eye,right,up,camera;
  function quad(p,a,b,c,alpha,shape=0) {
    if (cursor+60>packed.length || alpha<.001) return;
    for(const [u,v] of UV) {
      for(let j=0;j<3;j++) packed[cursor++]=p[j]+a[j]*u+b[j]*v;
      packed[cursor++]=c[0];packed[cursor++]=c[1];packed[cursor++]=c[2];
      packed[cursor++]=alpha;packed[cursor++]=u;packed[cursor++]=v;packed[cursor++]=shape;
    }
  }
  function circle(p,r,c,a,shape=1) {
    quad(p,scale(right,r),scale(up,r),c,a,shape);
  }
  function edge(from,to,r,c,a) {
    const dir=sub(to,from),side=unit(cross(dir,sub(eye,from)));
    quad(mix(from,to,.5),scale(dir,.5),scale(side,r),c,a);
  }
  function flash(p,k,factor=1) {
    if (k<=0) return;
    circle(p,factor*(.46+.97*k),[1,.48,.135],k,2);
    circle(p,factor*(.093+.214*k),[1,1,.84],k);
  }
  function start(v) {
    cursor=0;camera=v;eye=v.eye;right=v.basis.slice(0,3);up=v.basis.slice(3,6);
  }
  function flush(v,opaque=false) {
    if (!cursor) return;
    gl.useProgram(shader.p);
    gl.uniform3fv(shader.at('eye'),v.eye);
    gl.uniformMatrix3fv(shader.at('basis'),false,v.basis);
    gl.uniform2fv(shader.at('focal'),v.focal);
    gl.bindVertexArray(array);gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER,0,packed,0,cursor);
    if(!opaque) {
      gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
    }
    gl.drawArrays(gl.TRIANGLES,0,cursor/10);
    if(!opaque) {gl.depthMask(true);gl.disable(gl.BLEND);}
    cursor=0;
  }
  const order=[0,1,2,0,2,3];
  function solidPanel(item,points,tint) {
    if(cursor+60>packed.length)flush(camera,true);
    for(const i of order) {
      const p=points[i];
      packed[cursor++]=item.x+p[0];packed[cursor++]=item.y+p[1];packed[cursor++]=item.z+p[2];
      packed[cursor++]=tint.r;packed[cursor++]=tint.g;packed[cursor++]=tint.b;
      packed[cursor++]=1;packed[cursor++]=0;packed[cursor++]=0;packed[cursor++]=-1;
    }
  }
  function draw(fx,tips,view) {
    start(view);
    const {basis,focal}=view;
    eachEffectMesh(fx,(item,mesh,height,radius,range)=>{
      const x=item.x-eye[0],y=item.y+height-eye[1],z=item.z-eye[2];
      const d=x*basis[6]+y*basis[7]+z*basis[8];
      if(d< -radius || d>range*fx.zoom ||
         Math.abs(x*basis[0]+z*basis[2])*focal[0]>d+radius*(1+focal[0]) ||
         Math.abs(x*basis[3]+y*basis[4]+z*basis[5])*focal[1]>d+radius*(1+focal[1]))return;
      mesh.draw(item,eye[0],eye[1],eye[2],fx,solidPanel);
    });
    flush(view,true);
    for(const [i,tip] of tips.entries()) if (tip) {
      const gap=fx.now-(fx.flashes[i]??-900);
      flash(tip,1-gap/76,1.4);
    }
    if(typeof ArenaOrdnance!=='undefined' && (fx.grenades?.length || fx.blasts?.length)) {
      ArenaOrdnance.lights(fx,eye,circle,edge);
    }
    const teamColor=t=>t===0?[.73,.99,.26]:t===1?[1,.456,.18]:[1,.931,.66];
    if (fx.objectives) {
      for (const a of fx.objectives.zones) {
        const c=teamColor(a.owner),y=a.y+.29;
        const alpha=.68+.16*Math.sin(fx.elapsed*.005);
        for (let j=0;j<64;j++) {
          const theta=Math.PI*2*(j+.5)/64;
          const x=Math.cos(theta),z=Math.sin(theta),r=a.radius;
          const tangent=[-z*r*.0494,0,x*r*.0494];
          quad([a.x+r*x,y,a.z+r*z],tangent,[x*.45,0,z*.45],c,alpha);
          quad([a.x+r*x,y+.8,a.z+r*z],tangent,[0,1,0],c,alpha*.32);
        }
      }
      for (const b of fx.objectives.badges) {
        const cy=b.y+2.15+Math.sin(fx.elapsed*.004)*.39;
        const turn=fx.elapsed*.0021+b.x;
        quad([b.x,cy,b.z],[Math.sin(turn)*.836,0,Math.cos(turn)*.836],[0,1.07,0],teamColor(b.team),.97);
      }
      for (const flag of fx.objectives.flags) {
        if (flag.carrier!==-1) continue;
        const {x,y,z}=flag;
        const c=teamColor(flag.team);
        edge([x,y,z],[x,y+9.5,z],.138,[.89,.94,.91],1);
        for(let j=0;j<8;j++) {
          const flutter=Math.sin(fx.elapsed*.005-j*.7);
          quad([x+j*.5+.25,y+7.62+j*flutter*.04,z+flutter*.37],[.27,0,0],[0,1.975,0],c,.96);
        }
      }
    }
    for(const b of fx.debris||[]) {
      if(b.age<=0) continue;
      const p=[b.x,b.y,b.z],k=1-b.age/b.life;
      const dim=Math.max(1,Math.hypot(...sub(eye,p))*.023);
      if (b.kind==='case'||b.kind==='shell') {
        const d=[Math.cos(b.angle)*.109,Math.sin(b.angle)*.117,.052];
        edge(sub(p,d),add(p,d),.044,b.kind==='case'?[.876,.647,.216]:[.711,.155,.08],Math.min(1,k*6));
        edge(add(p,scale(d,.57)),add(p,d),.051,[1,.83,.455],Math.min(1,k*6));
      } else if (b.kind==='dust') {
        circle(p,.25+b.age*3,[.71,.66,.56],.35*k);
      } else {
        const tint=b.kind==='tag'?[.332,.994,1]:b.kind==='chip'?[.619,.597,.513]:[1,.694,.236];
        const back=sub(p,scale([b.vx,b.vy,b.vz],.024));
        edge(back,p,.055*dim,tint,k);
        circle(p,.12*dim,tint,k*.69);
      }
    }
    for(const trail of fx.trails) {
      const t=(fx.now-trail.when)*.001;
      if (t>.138) continue;
      const p=[trail.to.x,trail.to.y,trail.to.z];
      const h=trail.hit;
      const start=tips[trail.who] || [trail.from.x,trail.from.y-.37,trail.from.z];
      const dx=sub(p,start),distance=Math.hypot(...dx);
      const front=mix(start,p,Math.min(.99,Math.max(.1,t*7)));
      const tint=h?[.317,.984,1]:[1,.784,.341];
      edge(front,p,Math.min(.085,.024+.00038*distance),tint,.57-t*4.2);
      circle(add(p,scale(unit(sub(eye,p)),.088)),(h?1.5:.91)*(1-t*5),tint,.756-t*5,2);
    }
    flush(view);
  }
  function muzzle(p,k,aspect) {
    if (!k) return;
    const view={eye:[0,0,0],basis:[1,0,0,0,1,0,0,0,1],focal:[1.415/Math.max(1,aspect),1.415*Math.min(1,aspect)]};
    start(view);flash(add(p,[0,.025,.096]),k,.739);flush(view);
  }
  return {draw,muzzle};
}
