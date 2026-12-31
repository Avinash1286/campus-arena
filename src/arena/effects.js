'use strict';

// One exposure curve per weapon, shared by the light cast on the world,
// first- and third-person flashes and the software renderer.
const ArenaFire=(()=>{
  const profiles=[
    {ms:58,radius:1.44,light:1.19,impact:1},   // Kestrel
    {ms:39,radius:1.02,light:.86,impact:.75},  // Swift
    {ms:86,radius:2.02,light:2.1,impact:.8},   // Breaker, per pellet
    {ms:79,radius:1.86,light:1.91,impact:1.6}, // Lynx
    {ms:47,radius:.84,light:.77,impact:.94},   // Finch
    {ms:62,radius:1.58,light:1.42,impact:1.13} // Bison
  ];
  function flash(gun,age,frameMs=0) {
    const ms=profiles[gun].ms,t=age/ms;
    if(!(t>=0 && t<1))return 0;
    const level=(1-t)*(1-.59*t);
    if(frameMs<=0)return level;
    // Average (1-t)(1-.59t) over this frame's exposure, including the
    // dark part after the pulse ends. A 15 Hz Swift burst then carries
    // the same light per second as a 144 Hz burst.
    const span=frameMs/ms,x=Math.min(1-t,span);
    return (level+(.59*t-.795)*x+(.59/3)*x*x)*x/span;
  }
  // A streak is the last part of a confirmed flight. Anchor it to the
  // sampled shot, never to the shooter's current (possibly turning) pose.
  function streak(trail,now) {
    const age=now-trail.when;
    if(age<0 || age>=84)return;
    const {from,to}=trail;
    const dx=from.x-to.x,dy=from.y-to.y,dz=from.z-to.z;
    const distance=Math.hypot(dx,dy,dz);
    if(distance<4)return;
    const power=profiles[trail.gun??from.weapon??0].impact;
    const k=1-age/84;
    const t=Math.min(1-3/distance,(48+28*power)/distance)*k;
    // Stop at the contact. A very close shot should not extend the
    // visible segment backwards into the viewing camera.
    const side=Math.min(.48,distance*.012)*t,yaw=from.yaw||0;
    return {x:to.x+t*dx+side*Math.cos(yaw),
      y:to.y+t*dy-.72*t,z:to.z+t*dz+side*Math.sin(yaw),
      power,k,alpha:k*.54*(trail.gun===2?.59:1)};
  }
  return {profiles,flash,streak};
})();

// Visual debris never enters the authoritative game. Brass and chips use the
// same scale, gravity, walkable surfaces and cover as the projectile solver.
function createDebris(walker,world,sound) {
  const {GRAVITY,direction,trace,pointAt}=ArenaMotion;
  const list=[],shots=[],pending=[];
  let lastDrop=0;
  function add(p) {
    if(list.length>=150)list.shift();
    list.push(p);
  }
  // Keep a bounded history of shot origins. Several shots can be in
  // flight while a player sprints, turns or equips a different weapon.
  function origin(slot,shot) {
    const sample=shots[slot]?.[shot%16];
    return sample?.shot===shot ? sample : null;
  }
  function brass(p,slot,i,now) {
    const source={shot:p.shots,weapon:p.weapon,x:p.x,y:p.y,z:p.z,yaw:p.yaw,pitch:p.pitch,
      vx:p.vx,vy:p.vy,vz:p.vz};
    const history=shots[slot] ||= [];
    history[p.shots%16]=source;
    // Keep ballistic origins at trigger time but release the spent case
    // from the current weapon position when its action actually cycles.
    const delay=p.weapon===2?282:p.weapon===3?190:24;
    if(pending.length>=32)pending.shift();
    pending.push({source,slot,local:slot===i,when:now+delay});
  }
  function eject(p,local,when) {
    const s=Math.sin(p.yaw),c=Math.cos(p.yaw);
    const reach=local?2.39:2,side=local?1.12:.81;
    const vel=7.6+Math.random()*3.7;
    const [nx,ny,nz]=direction(p.yaw,p.pitch);
    const dx=nx*reach+c*side,dy=ny*reach-.884,dz=nz*reach+s*side;
    const dist=Math.hypot(dx,dy,dz);
    if(trace(walker,world,p,[dx/dist,dy/dist,dz/dist],dist,.056)<dist)return;
    add({kind:p.weapon===2?'shell':'case',x:p.x+dx,y:p.y+dy,z:p.z+dz,
      vx:vel*c-2.5*s+p.vx,vy:5.7+Math.random()*3+p.vy,vz:vel*s+2.5*c+p.vz,
      spin:27+Math.random()*13,angle:p.yaw,when,life:1.71,local,bounces:0});
  }
  // The packet rounds contact coordinates to 1/16 of a plan unit. Probe a
  // short segment ending just past the contact to recover the actual plane.
  // An uncertain contact can throw chips, but must not leave a floating mark.
  function surface(pos,incoming) {
    const face={},start=pointAt(pos,incoming,-.68);
    const d=trace(walker,world,start,incoming,1.36,0,face);
    if(Math.abs(d-.68)>.31)return;
    const point=pointAt(start,incoming,d);
    const normal=ArenaGame.surfaceNormal(point,face.block,0);
    const incidence=-(normal[0]*incoming[0]+normal[1]*incoming[1]+normal[2]*incoming[2]);
    if(incidence<.02)return;
    const shape=face.block?.shape;
    const soft=normal[1]===1 && world.lawns?.some(lawn=>Math.abs(lawn.top-point.y)<.001);
    const thin=!!shape && (shape.length===3 ? shape[2]<1.2 : Math.min(shape[2],shape[3])<.66);
    return {point,normal,soft,thin};
  }
  function impact(pos,source,hit,now,gun=source.weapon,critical=false) {
    const power=ArenaFire.profiles[gun??0].impact;
    const x=pos.x-source.x,y=pos.y-source.y,z=pos.z-source.z;
    const d=Math.hypot(x,y,z);
    if(!d)return;
    const incoming=[x/d,y/d,z/d],face=hit?null:surface(pos,incoming);
    const normal=face?.normal || incoming.map(n=>-n);
    const [nx,ny,nz]=normal;
    const start=pointAt(face?.point||pos,normal,.087);
    // Reflect the tangential component into the outgoing spray. Cast each
    // chip into the exposed hemisphere instead of spraying through walls.
    const dot=x/d*nx+y/d*ny+z/d*nz;
    const speed=hit?0:8*power;
    const count=hit?critical?10:7:gun===2?4:6;
    const lift=hit?0:Math.max(0,1-Math.abs(ny))*3;
    // A chip only travels a few units. Solve the fall to its local plane
    // once, instead of querying terrain polygons per chip on every frame.
    const floor=face?.normal[1]===1 ? face.point.y : walker.floor([start.x,start.z]);
    const drop=2*GRAVITY*Math.max(0,start.y-floor);
    for(let k=0;k<count;k++) {
      const r=Math.random()*Math.PI*2,spread=3+Math.random()*8;
      let vx=Math.sin(r)*spread,vy=(Math.random()-.5)*15+lift,vz=Math.cos(r)*spread;
      const thrust=(3+Math.random()*7)*power-(vx*nx+vy*ny+vz*nz);
      vx+=nx*thrust+speed*(x/d-nx*dot);
      vy+=ny*thrust+speed*(y/d-ny*dot);
      vz+=nz*thrust+speed*(z/d-nz*dot);
      const kind=hit?(critical?'critical':'tag'):face?.soft?'soil':face?.thin || k%3===0?'spark':'chip';
      const fade=(hit?.1:.14)+Math.random()*(hit?.117:.16);
      const life=Math.min(fade,(vy+Math.sqrt(vy*vy+drop))/GRAVITY);
      if(life>0)add({kind,x:start.x,y:start.y,z:start.z,vx,vy,vz,spin:19+Math.random()*14,
        angle:r,when:now,life});
    }
    if(hit)return;
    add({kind:'dust',...start,vx:nx*1.4,vy:ny*1.4+.98,vz:nz*1.4,
      spin:.47,angle:.318,when:now,life:gun===2?.27:.44,power,soft:face?.soft});
    if(face && !face.soft && !face.thin) {
      add({kind:'mark',...pointAt(face.point,normal,.045),normal,power,settled:true,when:now,life:2.4});
    }
  }
  // Sweep the full 3D path. Consume only the time up to each bounce,
  // so a slower display does not pause the case at walls and ledges.
  const face={},ray=[0,0,0];
  function stepCase(b,remaining,now,lag) {
    for(let i=0;i<3 && remaining>.00001;i++) {
      const mid=b.vy-.5*GRAVITY*remaining;
      const speed=Math.hypot(b.vx,mid,b.vz);
      if(speed<.00001) {
        // A vertical arc can return to the same height across its apex.
        b.vy-=GRAVITY*remaining;b.angle+=b.spin*remaining;
        break;
      }
      ray[0]=b.vx/speed;ray[1]=mid/speed;ray[2]=b.vz/speed;
      const full=speed*remaining,d=trace(walker,world,b,ray,full,.055,face);
      const t=d/speed;
      b.x+=ray[0]*d;b.y+=ray[1]*d;b.z+=ray[2]*d;
      b.vy-=GRAVITY*t;b.angle+=b.spin*t;
      if(d>=full)break;
      remaining-=t;
      const [nx,ny,nz]=ArenaGame.surfaceNormal(b,face.block,.055);
      const inward=-(b.vx*nx+b.vy*ny+b.vz*nz);
      b.x+=nx*.003;b.y+=ny*.003;b.z+=nz*.003;
      if(inward<=0)continue;
      if(b.local && !b.bounces && now-lastDrop>146 && lag+remaining<.12) {
        sound.play('case',.062+Math.min(.053,inward*.0015),.74+Math.random()*.45,b);
        lastDrop=now;
      }
      // Preserve 62% of tangential speed and 34% along the normal.
      const impulse=.96*inward;
      b.vx=b.vx*.62+nx*impulse;b.vy=b.vy*.62+ny*impulse;b.vz=b.vz*.62+nz*impulse;
      b.spin*=.55;b.bounces++;
      if(ny>.75 && (inward<2.4 || b.bounces>=4)) {
        b.settled=true;
        b.vx=b.vy=b.vz=b.spin=0;
        b.angle=Math.round(b.angle/Math.PI)*Math.PI;
        break;
      }
    }
  }
  function update(now,_dt,players) {
    let n=0;
    for(const event of pending) {
      const {source,slot,when}=event;
      if(when>now) {pending[n++]=event;continue;}
      const p=players?players[slot]:source;
      if(!p || p.away || p.respawn || p.weapon!==source.weapon || p.equip)continue;
      eject(p,event.local,when);
    }
    pending.length=n;
    n=0;
    for(const b of list) {
      // The display clamps its frame delta. Use the same clock for motion
      // and fading, including delayed ejections and frames lost to a stall.
      const previous=b.age||0,age=Math.max(previous,(now-b.when)*.001);
      if(age>b.life)continue;
      list[n++]=b;b.age=age;
      if(age===previous || b.settled)continue;
      const step=age-previous;
      if(b.kind==='case'||b.kind==='shell') {
        // Short sweeps follow the arc around ledges. The 1.71 s lifetime
        // bounds catch-up, and only recent contacts should make a sound.
        const count=Math.ceil(step*48),slice=step/count;
        for(let i=count-1;i>=0 && !b.settled;i--)stepCase(b,slice,now,i*slice);
        continue;
      }
      b.angle+=step*b.spin;
      if(b.kind==='dust') {
        // Air resistance dissipates the outward puff, leaving a gentle rise.
        const drag=Math.exp(-5*step),drift=(1-drag)/5;
        b.x+=b.vx*drift;b.y+=.98*step+(b.vy-.98)*drift;b.z+=b.vz*drift;
        b.vx*=drag;b.vy=.98+(b.vy-.98)*drag;b.vz*=drag;
        continue;
      }
      b.x+=b.vx*step;b.y+=(b.vy-.5*GRAVITY*step)*step;b.z+=b.vz*step;
      b.vy-=GRAVITY*step;
    }
    list.length=n;
    return list;
  }
  return {brass,origin,impact,update};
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


// Solid objectives share the same depth tests as hard cases. Draw the facing
// side of each medal, with a metal edge so it is readable even edge-on.
const ArenaTrophies=(()=>{
  const {paint}=ArenaCases;
  const palette=rgb=>Array.from({length:17},(_,n)=>paint(rgb,.62+n*.035));
  const cloth=[palette(0xc3f848),palette(0xff8537)];
  const steel=palette(0xbdcdd7),edge=palette(0x576978);
  const dark=paint(0x12252e),seam=paint(0x25353e);
  const level=x=>Math.max(0,Math.min(16,Math.round(x)));
  const corners=[[-.78,-.61],[-.42,-1.026],[.42,-1.026],[.78,-.61],
    [.78,.777],[.557,1.012],[-.557,1.012],[-.78,.777]];
  function medal(item,ex,ey,ez,fx,emit) {
    const t=fx.elapsed||0,turn=t*.0021+item.x,c=Math.cos(turn),s=Math.sin(turn);
    const dx=ex-item.x,dz=ez-item.z,h=2.15+.39*Math.sin(t*.004);
    const side=dx*c-dz*s>0?1:-1;
    const near=dx*dx+dz*dz<86*86*fx.zoom*fx.zoom;
    const color=cloth[item.team],lit=level(9+4*side*(-c-.51*s));
    const point=(u,v,z)=>[u*s+z*c,h+v,u*c-z*s];
    const face=(p,q,r,v,color)=>emit(item,[p,q,r,v],color);
    const ring=(scale,z)=>corners.map(([x,y])=>point(x*scale,y*scale,z*side));
    const a=ring(1,-.115),b=ring(1,.115),d=ring(.9,.193),e=ring(.75,.196);
    for(let i=0;i<8;i++){
      const j=(i+1)%8,k=level(lit*.4+1.5+5*Math.cos(turn+i*.79));
      face(a[i],a[j],b[j],b[i],edge[k]);
      face(b[i],b[j],d[j],d[i],steel[level(k+2)]);
      face(d[i],d[j],e[j],e[i],color[lit]);
    }
    for(const [u,v,w,x] of [[0,1,2,3],[0,3,4,7],[7,4,5,6]])face(e[u],e[v],e[w],e[x],dark);
    function glyph(x,y,w,h,bias,col) {
      const p=(i,j)=>point(side*(x+w*i+bias*j),y+h*j,.211*side);
      face(p(-1,-1),p(1,-1),p(1,1),p(-1,1),col);
    }
    for(let j=-1;j<=1;j++)glyph(j*.262,-.03,.086,.321,.107,color[14]);
    if(near) {
      glyph(0,.534,.205,.071,0,steel[lit]);
      glyph(0,.534,.142,.033,0,dark);
      glyph(0,-.52,.255,.024,0,steel[lit]);
    }
  }

  function banner(item,ex,ey,ez,fx,emit) {
    const held=item.carrier!==-1,person=held && fx.actors?.[item.carrier];
    if(held && !person)return;
    const t=fx.elapsed||0,color=cloth[item.team];
    const close=(ex-item.x)**2+(ez-item.z)**2<91*91*fx.zoom*fx.zoom;
    let base=[0,0,0],height=9.69,width=4.95,drop=3.32,tilt=0,head=.12;
    if(held) {
      const id=item.carrier,p=person;
      const spine=(fx.poses?.[id]||ArenaPose.character(p,fx,id)).body[1];
      const root=ModelSpace.point(spine,[-.671,1.88,-1.086]);
      base=[root[0]-p.x,root[1]-p.y,root[2]-p.z];
      height=5.27;width=2.83;drop=1.68;tilt=.104;
      // The pole sits on the left webbing. The fabric trails behind the
      // shoulder, regardless of which side of the player the camera is on.
      head=p.yaw+Math.PI-.54;
    }
    const x=Math.cos(head),z=Math.sin(head);
    const p=(u,v,d=0)=>[base[0]+x*(u+tilt*v)-z*d,base[1]+v,base[2]+z*(u+tilt*v)+x*d];
    const rod=(lo,hi,r,albedo)=>{
      const n=close?6:4;
      const rim=(y,k)=>p(r*Math.cos(k*2*Math.PI/n),y,r*Math.sin(k*2*Math.PI/n));
      for(let k=0;k<n;k++){
        const a=k*2*Math.PI/n+head+Math.PI/n;
        const l=level(7+7*(-Math.cos(a)+Math.sin(a)*.51));
        emit(item,[rim(lo,k),rim(lo,k+1),rim(hi,k+1),rim(hi,k)],albedo[l]);
      }
      emit(item,[p(-r*.63,hi,-r*.63),p(r*.63,hi,-r*.63),p(r*.63,hi,r*.63),p(-r*.63,hi,r*.63)],albedo[13]);
    };
    if(!held) {
      rod(0,.189,1.11,edge);rod(.19,.44,.833,color);rod(.45,.88,.365,edge);
      // The flag is a pickup, so the camera can pass through it. Leave
      // its stand and radar marker visible during a close crossing. Use the
      // entire cloth envelope so a gust cannot toggle it over the sight.
      const dx=ex-item.x,dy=ey-item.y,dz=ez-item.z;
      const along=Math.max(0,Math.min(width,dx*x+dz*z));
      const above=Math.max(0,dy-height,height-drop-1-dy);
      const clearance=2.55+1.15*(fx.zoom-1);
      if((dx-along*x)**2+(dz-along*z)**2+above**2<clearance**2)return;
    }
    const radius=held?.078:.122;
    rod(held?0:.88,height,radius,steel);
    rod(height-.15,height+.081,radius*1.55,edge);
    rod(height+.081,height+.19,radius*1.31,color);
    const y=height-.294;
    if(close) {
      rod(y-.127,y+.024,radius*1.31,edge);
      rod(y-drop,y-drop+.149,radius*1.31,edge);
    }
    // Sample both sides of a continuous sheet. Its free edge rolls in a
    // travelling wave while the hoist stays pinned to the mast. Integrating
    // each strip's direction keeps the apparent cloth length stable.
    const count=close?16:8,step=width/count;
    const wind=t*(held?.0071:.0053)+item.team*2;
    const rows=close?[0,.035,.097,.903,.965,1]:[0,.09,.91,1];
    let prev=null,u=.027,d=0;
    for(let k=0;k<=count;k++) {
      const r=k/count,a=.108+.39*Math.sin(wind-8.75*r)+.15*Math.cos(13.5*r-wind*1.52);
      if(k){u+=step*Math.cos(a);d+=step*Math.sin(a);}
      const wave=Math.sin(6*r-wind);
      const row=rows.map(v=>{
        const vert=y-drop*(v+.085*r*r+.034*r*wave);
        const axial=u+.081*r*Math.sin(6.2*v+wind-4.7*r);
        // Woven, forward-slanted identification bars at the hoist.
        const skew=Math.max(0,1-Math.abs(.29-r)*3)*(.5-v)*width*.117;
        return p(axial+skew,vert,d+r*drop*.037*Math.cos(wind-5.3*r+4.9*v));
      });
      if(prev){
        const lit=level(10+9*Math.sin(a)-3*r);
        for(let j=1;j<rows.length;j++){
          const border=j===1 || j===rows.length-1;
          const bar=close ? k===3 || k===5 || k===7 : k===2 || k===3;
          const tone=border ? seam : close && (j===2 || j===4) ? color[lit] :
            k===1 ? dark : bar ? seam : color[lit];
          emit(item,[prev[j-1],row[j-1],row[j],prev[j]],tone);
        }
      }
      prev=row;
    }
  }
  return {medal:{draw:medal},banner:{draw:banner}};
})();

// Both views cull by the same world-space center, radius and range. The
// larger grenade bounds also include its trail and the expanding blast.
function eachEffectMesh(fx,visit) {
  if(fx.supplies)for(const item of fx.supplies)visit(item,ArenaCases,1.14,3,220);
  if(fx.objectives) {
    for(const b of fx.objectives.badges||[])visit(b,ArenaTrophies.medal,2.15,1.83,220);
    for(const f of fx.objectives.flags||[]) {
      if(f.carrier===-1)visit(f,ArenaTrophies.banner,5,7.5,300);
      else {
        // Render using the interpolated pose. The server's last known flag
        // coordinates can be several steps behind a moving carrier.
        const p=fx.actors?.[f.carrier];
        if(!p || p.away || p.respawn || (f.carrier===fx.id && (!fx.third || fx.view?.distance<=6)))continue;
        visit({...f,x:p.x,y:p.y,z:p.z},ArenaTrophies.banner,0,6.76,225);
      }
    }
  }
  if(typeof ArenaOrdnance==='undefined')return;
  if(fx.grenades)for(const item of fx.grenades)visit(item,ArenaOrdnance,0,5,220);
  if(fx.blasts)for(const item of fx.blasts)visit(item,ArenaOrdnance,0,22,290);
}

// One buffer for solid props, then translucent splinters, smoke and tracers.
// The depth test stays active. A muzzle behind a wall cannot light up a
// player's reticle on the other side.
function createEffects(gl,{program,resource,view}) {
  const {add,sub,scale,unit,cross,mix}=ModelSpace;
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
      if(field.z>3.5){
        // A small bevel and dark centre sit flat on the struck plane.
        float edge=r+.055*sin(q.x*19.)*sin(q.y*17.);
        rgb=mix(rgb,vec3(.89,.83,.72),smoothstep(.39,.71,edge));
        a*=1.-smoothstep(.52,.98,edge);
      } else if(field.z>2.5){
        // Hot core, uneven lobes and a rapidly fading amber fringe.
        float lobe=.5+.5*cos(6.*atan(q.y,q.x+.00001)+r*3.);
        float flare=r*(1.55-.59*lobe*lobe);
        rgb=mix(color.rgb,vec3(1.,1.,.86),1.-smoothstep(.11,.68,flare));
        a*=1.-smoothstep(.04,1.,flare);
      } else if(field.z>1.5){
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
    if(alpha<.001)return;
    if(cursor+60>packed.length)flush(camera);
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
  function flash(p,k,player,first=false) {
    if(k<=0 || player.equip || player.respawn)return;
    const slot=player.weapon,aim=first?player.ads:0;
    // Keep the sight picture clear. The lens coating carries the flash
    // while aiming with glass, iron sights get only a dim peripheral puff.
    const energy=k*(1-.82*aim);
    const angle=(player.shots||0)*2.39996+slot;
    const r=ArenaFire.profiles[slot].radius*(.59+.41*k)*(first?.72*(1-.47*aim):1);
    const a=add(scale(right,r*Math.cos(angle)),scale(up,r*Math.sin(angle)));
    const b=add(scale(up,r*Math.cos(angle)),scale(right,-r*Math.sin(angle)));
    circle(p,r*1.22,[1,.45,.12],.24*energy);
    quad(p,a,b,[1,.37,.05],energy,3);
    circle(p,r*.21,[1,1,.82],energy);
    if(!first) {
      const axis=ArenaMotion.direction(player.yaw,player.pitch);
      edge(p,add(p,scale(axis,1.43*r)),r*.24,[1,.73,.28],energy*.83);
    }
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
      const p=fx.actors[i],gap=fx.now-(fx.flashes[i]??-900);
      if(gap<90)flash(tip,ArenaFire.flash(p.weapon,gap,fx.dt),p);
    }
    if(typeof ArenaOrdnance!=='undefined' && (fx.grenades?.length || fx.blasts?.length)) {
      ArenaOrdnance.lights(fx,eye,circle,edge);
    }
    const teamColor=t=>t===0?[.73,.99,.26]:t===1?[1,.456,.18]:[1,.931,.66];
    if (fx.objectives) {
      for (const a of fx.objectives.zones||[]) {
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
    }
    for(const trail of fx.trails) {
      const head=ArenaFire.streak(trail,fx.now);
      if(!head)continue;
      const p=[trail.to.x,trail.to.y,trail.to.z];
      const tint=!trail.hit?[1,.78,.35]:trail.critical?[1,.63,.18]:[.65,1,.37];
      const aiming=trail.who===fx.id && !fx.third && fx.actors[fx.id]?.ads>.5;
      if(!aiming) {
        const length=Math.hypot(head.x-p[0],head.y-p[1],head.z-p[2]);
        const width=(.032+.00049*length)*head.power;
        edge([head.x,head.y,head.z],p,width,[1,.86,.55],head.alpha);
      }
      const toward=sub(eye,p),dist=Math.hypot(...toward);
      if(dist<2.7)continue;
      const size=Math.min(.071*dist/fx.zoom,head.power*(trail.hit?1.76:1.17));
      circle(add(p,scale(toward,.088/dist)),size*(.52+.48*head.k),tint,.86*head.k,2);
    }
    for(const b of fx.debris||[]) {
      if(b.age<=0)continue;
      const dx=b.x-eye[0],dy=b.y-eye[1],dz=b.z-eye[2];
      const depth=dx*basis[6]+dy*basis[7]+dz*basis[8];
      if(depth<.45 || depth>235*fx.zoom ||
         Math.abs(dx*basis[0]+dz*basis[2])*focal[0]>depth+2*focal[0] ||
         Math.abs(dx*basis[3]+dy*basis[4]+dz*basis[5])*focal[1]>depth+2*focal[1])continue;
      const p=[b.x,b.y,b.z],k=1-b.age/b.life;
      const dim=Math.max(1,depth*.021/fx.zoom);
      if (b.kind==='case'||b.kind==='shell') {
        const d=[Math.cos(b.angle)*.109,Math.sin(b.angle)*.117,.052];
        edge(sub(p,d),add(p,d),.044,b.kind==='case'?[.876,.647,.216]:[.711,.155,.08],Math.min(1,k*6));
        edge(add(p,scale(d,.57)),add(p,d),.051,[1,.83,.455],Math.min(1,k*6));
      } else if(b.kind==='mark') {
        if(depth>120*fx.zoom || b.normal[0]*dx+b.normal[1]*dy+b.normal[2]*dz>0)continue;
        const n=b.normal,r=.215*b.power;
        const a=scale(unit(cross(Math.abs(n[1])>.98?right:ModelSpace.UP,n)),r);
        quad(p,a,cross(n,a),[.078,.064,.052],.92*Math.min(1,4*k),4);
      } else if(b.kind==='dust') {
        if(depth<2.9)continue;
        const r=Math.min(depth*.125/fx.zoom,(.3+b.age*4.8)*b.power);
        circle(p,r,b.soft?[.46,.37,.18]:[.79,.74,.67],.39*k);
      } else {
        const tint=b.kind==='tag'?[.65,1,.37]:b.kind==='critical'?[1,.63,.18]:
          b.kind==='chip'?[.64,.61,.54]:b.kind==='soil'?[.36,.27,.13]:[1,.79,.31];
        const back=sub(p,scale([b.vx,b.vy,b.vz],Math.min(.036,b.age)));
        edge(back,p,.052*dim,tint,k);
        if(!fx.low)circle(p,.108*dim,tint,k*.72);
      }
    }
    flush(view);
  }
  function muzzle(p,k,aspect,focal,player,fx) {
    if(!k || fx.optic)return;
    const intensity=ArenaFire.flash(player.weapon,fx.now-fx.flashes[fx.id],fx.dt);
    if(!intensity)return;
    const view={eye:[0,0,0],basis:[1,0,0,0,1,0,0,0,1],focal:focal||[1.415/Math.max(1,aspect),1.415*Math.min(1,aspect)]};
    start(view);flash(add(p,[0,.025,.096]),intensity,player,true);flush(view);
  }
  return {draw,muzzle};
}
