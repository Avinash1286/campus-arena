'use strict';

// One solid mesh for GPU, software depth and the canvas painter. Coordinates
// passed to emit() are offsets from the grenade or the center of the burst.
const ArenaOrdnance=(()=>{
  const {paint}=ArenaCases;
  const {GRAVITY,TICK_RATE}=ArenaMotion;
  const {ZERO,UP,FORWARD,add,sub,scale,dot,cross,unit,pose,vector}=ModelSpace;
  const turn=2*Math.PI,maxFuse=Math.round(2.2*TICK_RATE);
  const light=unit([-1.12,1,.57]);
  const shades=rgb=>Array.from({length:10},(_,i)=>paint(rgb,.66+i*.066));
  const armor=shades(0x375263),rim=shades(0x88a4a9),seam=shades(0x142630);
  const pulse=Array.from({length:16},(_,i)=>paint(0xff3418+i*0x0a07));
  const hot=paint(0xffeb9d),amber=paint(0xff8d32),red=paint(0xff1c18);
  const dust=[0xb97142,0xe69957,0xffc471,0x928574,0xb3a28d,0xcebea3].map(c=>paint(c));
  const chunk=paint(0x534d46);

  // Rings of ceramic armor surround the light pipe. The pale ribs on the
  // upper shell and the asymmetric end caps make the tumble legible.
  function shell(n,profile) {
    const vertices=[],faces=[];
    function panel(a,b,c,d,material) {
      const p=vertices[a],normal=unit(cross(sub(vertices[b],p),sub(vertices[d],p)));
      faces.push({a,b,c,d,normal,plane:dot(normal,p),material});
    }
    for(const [y,radius,material] of profile) {
      const k=vertices.length;
      for(let i=0;i<n;i++) {
        const angle=turn*i/n;
        vertices.push([radius*Math.cos(angle),y,radius*Math.sin(angle)]);
      }
      if(k)for(let i=0;i<n;i++) {
        const a=k+i,b=k+(i+1)%n;
        panel(a-n,a,b,b-n,material===armor && i%4===0 ? rim : material);
      }
    }
    const top=vertices.length-n;
    vertices.push([0,profile[0][0],0],[0,profile.at(-1)[0],0]);
    for(let i=0;i<n;i+=2) {
      const j=(i+2)%n;
      panel(top+n,i,i+1,j,seam);
      panel(top+n+1,top+j,top+i+1,top+i,null);
    }
    return {vertices,faces};
  }
  const near=shell(12,[[-.51,.174],[-.45,.306,rim],[-.30,.45,armor],[-.17,.51,seam],
    [-.13,.529,rim],[-.033,.545,red],[.033,.545,null],[.13,.529,red],[.17,.51,rim],
    [.325,.435,armor],[.397,.368,seam],[.452,.298,rim],[.465,.23,seam],[.51,.177,rim]]);
  const far=shell(8,[[-.46,.28],[-.16,.52,armor],[-.05,.54,red],[.05,.54,null],
    [.16,.52,red],[.4,.36,armor],[.51,.17,rim]]);
  const phase=fuse=>{
    const t=(maxFuse-fuse)/TICK_RATE;
    return .5+.5*Math.cos(11*t+4*t*t);
  };

  // Integrate angular speed between samples. Multiplying the new speed by
  // total flight time would abruptly rewind the shell on every rebound.
  const poses=new Map();
  function projectile(item) {
    const {id,by,vx,vy,vz,fuse,bounces}=item;
    const speed=Math.hypot(vx,vy,vz);
    let state=poses.get(id);
    if(!state || state.by!==by || fuse>state.fuse+6) {
      if(poses.size>=32)poses.delete(poses.keys().next().value);
      state={by,fuse:maxFuse,bounces,leg:bounces?fuse:maxFuse,heading:Math.atan2(vx,vz),spin:id*2.4};
      poses.set(id,state);
    }
    if(state.bounces!==bounces)state.leg=fuse;
    const rate=Math.min(18/(1+.31*bounces),speed*(bounces?1.25:.24));
    state.spin+=rate*(state.fuse-fuse)/TICK_RATE;
    state.fuse=fuse;state.bounces=bounces;
    state.tail=speed<13?0:Math.max(0,Math.min(.083,4.72/speed,(state.leg-fuse)/TICK_RATE));
    return state;
  }
  function strip(item,eye,a,b,w,h,color,emit) {
    const side=unit(cross(sub(b,a),sub(eye,a)));
    const p=scale(side,w),q=scale(side,h);
    emit(item,[sub(a,p),add(a,p),add(b,q),sub(b,q)],color);
  }
  function behind(g,t) {
    return [-g.vx*t,-g.vy*t-.5*GRAVITY*t*t,-g.vz*t];
  }
  // Launch originates at eye height. The first-person camera must clear
  // the shell before drawing it or the inside can fill the whole view.
  function launching(g,fx,range) {
    return g.by===fx.id && !fx.third && !g.bounces && g.fuse>maxFuse-10 && range<4.6;
  }
  function visibleTrail(g,fx,eye,tail) {
    return tail>0 && (g.by!==fx.id || fx.third ||
      Math.hypot(...sub(eye,behind(g,tail)))>=3.2*(fx.zoom||1));
  }
  function grenade(g,eye,range,fx,emit) {
    if(launching(g,fx,range))return;
    const {heading,spin,tail}=projectile(g);
    const matrix=pose(ZERO,heading,-spin,.31);
    if(visibleTrail(g,fx,eye,tail)) {
      const a=behind(g,tail*.46);
      strip(g,eye,behind(g,tail),a,.009,.047,red,emit);
      strip(g,eye,a,ZERO,.047,.081,amber,emit);
    }
    const mesh=range<52 && !fx.low ? near : far;
    const band=pulse[Math.round(phase(g.fuse)*15)];
    const vertices=mesh.vertices.map(v=>vector(matrix,v));
    for(const {a,b,c,d,normal,plane,material} of mesh.faces) {
      const n=vector(matrix,normal);
      if(dot(eye,n)<=plane)continue;
      const tone=Math.round(9*Math.max(0,dot(n,light)));
      const color=material===red?red:material?material[tone]:band;
      emit(g,[vertices[a],vertices[b],vertices[c],vertices[d]],color);
    }
  }

  // Event IDs rotate a reproducible spray. Every fragment follows the same
  // gravity as a projectile, even if a client misses the first few frames.
  const spoke=(a,r,y)=>[r*Math.cos(a),y,r*Math.sin(a)];
  const position=item=>[item.x,item.y,item.z];
  function blast(b,eye,range,fx,emit) {
    const t=b.age,angle=b.id*2.4;
    const front=unit(eye);
    const right=unit(cross(Math.abs(front[1])>.98?FORWARD:UP,front));
    const up=cross(front,right);
    const simple=fx.low || range>120;
    const draw=(color,p,q,r,s)=>emit(b,[p,q,r,s],color);
    // A broken pressure ring starts below the hot burst. Leave the
    // center open as the ring travels past a nearby camera.
    if(t<.43) {
      const r=.65+13*(1-Math.exp(-6*t)),w=.57*(1-t/.43);
      const count=simple?10:18;
      for(let i=0;i<count;i++) {
        const a=angle+turn*i/count,c=a+turn*(.69+.23*Math.sin(4*i))/count;
        const d=r+.23*Math.sin(i*2.4),h=w*(.39+.33*Math.cos(i*3));
        draw(t<.11?hot:amber,spoke(a,d,0),spoke(a,d+w,h),spoke(c,d+w*.17,h*.1),spoke(c,d,0));
      }
    }
    // Small faceted clouds separate as they rise. Shrinking the opaque
    // facets avoids a full-screen smoke card on the software renderer.
    for(let i=0;i<(simple?5:9);i++) {
      const age=t-.035*(i%4),life=.73+.12*(i%4);
      if(age<=0 || age>=life)continue;
      const k=age/life;
      const p=spoke(angle+i*2.4,(4+i%5)*(1-Math.exp(-6*age)),.1+age*(1+i%5));
      const r=Math.min(1.55+.24*(i%3),.048*range)*Math.sin(Math.PI*Math.sqrt(k));
      const spin=.54*Math.sin(i*3.2+angle)+k*(i%2?.32:-.32);
      const c=Math.cos(spin)*r,s=Math.sin(spin)*r;
      const x=add(scale(right,c),scale(up,s)),y=sub(scale(up,c),scale(right,s));
      const center=add(p,scale(front,r*.42)),count=simple?6:10;
      const ring=[];
      for(let j=0;j<count;j++) {
        const a=turn*j/count,radial=.93+.12*Math.sin(4*j+i*6.7);
        ring.push(add(add(p,scale(x,radial*Math.cos(a))),scale(y,radial*.82*Math.sin(a))));
      }
      const shade=age<.15+.02*(i%3)?0:3;
      for(let j=0;j<count;j+=2) {
        const light=Math.round(1+Math.sin(turn*(j+1)/count+spin));
        draw(dust[shade+light],center,ring[j],ring[j+1],ring[(j+2)%count]);
      }
    }
    if(t<.25) {
      const k=1-t/.25;
      const r=Math.min(.45+2.33*(1-Math.exp(-26*t)),range*.061)*Math.sqrt(k);
      const v=(a,s)=>add(scale(right,Math.cos(a)*s),scale(up,Math.sin(a)*s));
      for(let i=0;i<10;i++) {
        const a=angle+turn*i/10;
        draw(i%2?amber:hot,ZERO,v(a-.315,r*.71),v(a,r*(i%2?1.26:1.98)),v(a+.315,r*.71));
      }
    }
    for(let i=0;i<(simple?9:19);i++) {
      const a=angle+2.4*i,vy=12+i*7%23,speed=7+i*11%12;
      const path=s=>spoke(a,speed*s,s*(vy-.5*GRAVITY*s));
      const p=path(t);
      if(p[1]<-.52 || t<=0)continue;
      const width=Math.min(1,range*.052,6*(1.2-t));
      if(i%3) {
        const back=path(Math.max(0,t-.044));
        strip(b,eye,back,p,.015*width,.087*width,t<.21?hot:amber,emit);
      } else {
        // Dark, tumbling chips read against a sunlit sky after the flash.
        const spin=a+t*(14+i),c=Math.cos(spin),s=Math.sin(spin);
        const x=scale(add(scale(right,c),scale(up,s)),.19*width);
        const y=scale(sub(scale(up,c),scale(right,s)),.12*width);
        draw(chunk,sub(p,x),add(p,y),add(p,x),sub(p,y));
      }
    }
  }
  function draw(item,ex,ey,ez,fx,emit) {
    const eye=[ex-item.x,ey-item.y,ez-item.z];
    const range=Math.hypot(...eye)/(fx.zoom||1);
    if(item.fuse!==undefined)grenade(item,eye,range,fx,emit);
    else if(item.age>=0 && item.age<1.2)blast(item,eye,range,fx,emit);
  }

  // The blended WebGL pass adds a soft falloff around the solid details.
  // Depth testing still applies. Limit the apparent size near the camera.
  function lights(fx,eye,circle,edge) {
    const zoom=fx.zoom||1;
    for(const g of fx.grenades||[]) {
      const p=position(g),range=Math.hypot(...sub(p,eye))/zoom;
      if(range>220 || launching(g,fx,range))continue;
      const k=phase(g.fuse),r=Math.min(1.08+.47*k,.12*range);
      circle(p,r,[1,.047,.024],.29+.31*k);
      const {tail}=projectile(g);
      if(visibleTrail(g,fx,sub(eye,p),tail))edge(add(p,behind(g,tail)),p,.169,[1,.23,.064],.47);
    }
    for(const b of fx.blasts||[]) {
      const t=b.age;
      if(t<0 || t>=1.2)continue;
      const p=position(b),range=Math.hypot(...sub(p,eye))/zoom;
      if(range>290)continue;
      if(t<.39) {
        const k=1-t/.39,r=Math.min(2.5+12*(1-Math.exp(-18*t)),.29*range);
        circle(p,r,[1,.35,.042],.95*k,2);
        circle(p,r*.69,[1,.59,.18],.48*k);
      }
      for(let i=0;i<(fx.low?3:7);i++) {
        const q=spoke(b.id*2.4+i*2.4,(4+i%5)*(1-Math.exp(-6*t)),.1+t*(1+i%5));
        const r=Math.min(1.2+4*t,.085*range);
        circle(add(p,q),r,[.57,.51,.49],.34*(1-t/1.2));
      }
    }
  }
  return {draw,lights};
})();
