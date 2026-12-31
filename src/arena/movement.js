'use strict';

// One plan unit is about 16 cm. This exact integrator is used by prediction,
// offline practice, the Node match server and the edge simulation.
const ArenaMotion = (() => {
  const TICK_RATE = 60, DT = 1 / TICK_RATE;
  const METERS_PER_UNIT=.16, GRAVITY=9.81/METERS_PER_UNIT;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const limit = (v, max = 1) => Number.isFinite(v) ? clamp(v, -max, max) : 0;
  const mix = (a,b,t) => a + (b-a)*t;
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const feet = (p, world) => p.y - world.eye + (p.crouch || 0) * 3.25;
  const direction = (yaw, pitch) => {
    const d = Math.cos(pitch);
    return [Math.sin(yaw)*d, Math.sin(pitch), -Math.cos(yaw)*d];
  };
  const maps = new WeakMap();
  // The steepest campus stairs descend 1.729 units per tread. Keep feet
  // planted there, but still fall from the 1.95-unit bank and taller drops.
  const CELL = 40, GROUND = .7, STEP_DOWN = 1.8, CONTACT=3.58;
  const inBounds=(area,x,z)=>x>=area.x0 && x<=area.x1 && z>=area.z0 && z<=area.z1;
  function terrain(walker, world) {
    if (maps.has(world)) return maps.get(world);
    const index = new Map(), heights = new Map();
    const shapes = [...world.boxes, ...world.discs, ...world.floors, ...(world.slabs||[])];
    const aerial=new Map();
    for (const obstacle of world.aerial||[]) {
      shapes.push(obstacle.shape);
      aerial.set(obstacle.shape,obstacle);
    }
    const levels=[{top:GROUND}];
    for (const {path,top} of [...(world.lawns || []), ...(world.sunk || [])]) {
      let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity;
      for (let i=0,j=path.length-1;i<path.length;j=i++) {
        const [x,z]=path[i],[a,b]=path[j];
        x0=Math.min(x0,x);x1=Math.max(x1,x);z0=Math.min(z0,z);z1=Math.max(z1,z);
        // Index each vertical bank as a zero-depth box. This catches level
        // shots and gives the camera the same clearance as on other walls.
        const len=Math.hypot(x-a,z-b);
        if (len) shapes.push([(x+a)/2,(z+b)/2,len/2,0,(x-a)/len,(z-b)/len,Math.max(top,GROUND)]);
      }
      levels.push({top,x0,x1,z0,z1});
    }
    const highestFirst=(a,b)=>b.top-a.top;
    levels.sort(highestFirst);
    const basins=levels.filter(level=>level.top<GROUND);
    shapes.forEach((shape,i) => {
      const [x,z,w,d=w,c=1,s=0] = shape;
      const over=aerial.get(shape);
      const top = over?.top ?? shape[6] ?? world.cover?.[i] ??
        walker.floor(shape) + world.eye * (w>=8 && d>=8 ? 5 : 1.25);
      heights.set(shape, top);
      const a = Math.abs(w*c)+Math.abs(d*s)+2, b = Math.abs(w*s)+Math.abs(d*c)+2;
      const block = {shape, top, bottom:over?.bottom??-100, seen:0};
      for (let u=Math.floor((x-a)/CELL);u<=Math.floor((x+a)/CELL);u++)
        for (let v=Math.floor((z-b)/CELL);v<=Math.floor((z+b)/CELL);v++) {
          const k = u*4096+v;
          if (!index.has(k)) index.set(k,[]);
          index.get(k).push(block);
        }
    });
    // Eye-level rays can skip the banks and other low cover in one step.
    for (const list of index.values()) list.sort(highestFirst);
    const grid=world.cameraGrid;
    let scenery;
    if(grid) {
      scenery=new Uint16Array(grid.width*grid.height);
      let cell=0;
      for(const value of grid.data) {
        cell+=Math.floor(value/65536);
        scenery[cell]=value&65535;
      }
    }
    const data = {index, heights, levels, basins, scenery, stamp:0};
    maps.set(world,data);
    return data;
  }
  function arenaBlockTop(walker,world,shape) {
    return terrain(walker,world).heights.get(shape);
  }
  function overlaps([x,z,w,d,c,s], px, pz, radius) {
    const a=px-x, b=pz-z;
    if (d === undefined) return a*a+b*b < (w+radius)**2;
    const dx=Math.max(0,Math.abs(a*c+b*s)-w), dz=Math.max(0,Math.abs(b*c-a*s)-d);
    return dx*dx+dz*dz < radius*radius;
  }
  // Walking and contact pushes can both leave a ledge or land on low cover.
  function moveBody(walker,world,p,base,dx,dz,motion) {
    const heights=base>2 ? terrain(walker,world).heights : null;
    const pass=heights ? shape=>heights.get(shape)<=base+.015 : null;
    const point=walker.move([p.x,p.z],dx,dz,pass,true);
    const [x,z]=point;
    // Measure residual velocity at contact, excluding travel before impact.
    // A tiny probe uses the same solver for flat walls and two-wall corners.
    if (motion) {
      let mx=x-p.x,mz=z-p.z;
      if (mx*mx+mz*mz>1e-12 && (dx-mx)**2+(dz-mz)**2>1e-12) {
        const scale=1024;
        const [u,v]=walker.move(point,dx/scale,dz/scale,pass,true);
        mx=(u-x)*scale;mz=(v-z)*scale;
        // Numerical separation from an overlap cannot add kinetic energy.
        const limit=dx*dx+dz*dz,actual=mx*mx+mz*mz;
        if(actual>limit) {
          const k=Math.sqrt(limit/actual);
          mx*=k;mz*=k;
        }
      }
      motion.vx=clamp(mx*TICK_RATE,-46,46);
      motion.vz=clamp(mz*TICK_RATE,-46,46);
    }
    let support=walker.floor(point);
    if (heights) {
      const near=walker.contacts ? walker.contacts(point) : walker.near(point);
      for (const group of [near.boxes,near.discs]) for (const shape of group) {
        const top=heights.get(shape);
        if (top>support && top<=base+.015 && overlaps(shape,x,z,world.radius-.002)) support=top;
      }
    }
    return [x,z,support];
  }
  function stepMove(walker,world,p,input) {
    const next = {...p};
    if (p.respawn || p.away) return next;
    const forward=limit(input?.forward), right=limit(input?.right);
    const length=Math.hypot(forward,right);
    const yaw=Number.isFinite(input?.yaw) ? wrap(input.yaw) : p.yaw;
    const pitch=Number.isFinite(input?.pitch) ? limit(input.pitch,1.32) : p.pitch;
    next.yaw=yaw; next.pitch=pitch;
    const duck=input?.duck===true,previousSpeed=Math.hypot(p.vx,p.vz);
    next.duckHeld=duck;
    const slideStart=duck && !p.duckHeld && p.sprint && previousSpeed>31;
    next.slide=p.grounded && duck && previousSpeed>14 ? (slideStart ? 54 : Math.max(0,(p.slide||0)-1)) : 0;
    const crouch=duck && p.grounded;
    next.crouch = clamp((p.crouch||0)+(crouch ? .135 : -.15),0,1);
    const sprint = input?.sprint === true && !input?.aim && !input?.fire && !crouch && forward > .2;
    next.sprint = sprint && p.grounded;
    const speed=(crouch ? 14 : input?.aim ? 18 : sprint ? 46 : 28) / Math.max(length,1);
    const sn=Math.sin(yaw), cs=Math.cos(yaw);
    // A bounded horizontal force retains momentum through turns. Braking
    // uses more traction than accelerating. With feet off the ground only a
    // small steering correction and drag remain.
    const targetX=(sn*forward+cs*right)*speed,targetZ=(sn*right-cs*forward)*speed;
    const changeX=targetX-p.vx,changeZ=targetZ-p.vz;
    const braking=changeX*p.vx+changeZ*p.vz<0;
    // Releasing the stick in flight leaves only drag. A small deflection
    // gives proportionally less steering than a full turn.
    const traction=p.grounded ? braking ? 1.73 : 1.33 : .075*Math.min(1,length);
    const accel=Math.min(1,traction*GRAVITY*DT/Math.max(.00001,Math.hypot(changeX,changeZ)));
    const drag=p.grounded?1:Math.exp(-.045*DT);
    let vx=(p.vx+changeX*accel)*drag;
    let vz=(p.vz+changeZ*accel)*drag;
    if (next.slide) {
      // Preserve momentum, with kinetic friction opposing travel. The camera
      // can turn independently, so spinning mid-slide never creates speed.
      const speed=Math.max(0,previousSpeed-.61*GRAVITY*DT);
      vx=p.vx*speed/previousSpeed;vz=p.vz*speed/previousSpeed;
    }
    if (p.grounded && length<.04 && vx*vx+vz*vz<.09) vx=vz=0;
    let vy=p.vy||0, base=feet(p,world);
    let grace=p.grounded ? 5 : Math.max(0,(p.grace||0)-1);
    if (input?.jump===true && !p.jumpHeld && grace && !crouch) {
      vy=Math.sqrt(2*GRAVITY*6);grace=0;
      // A ground push can supply up to a standing long jump's speed.
      // Top up the existing momentum instead of replacing it, avoiding
      // a shorter leap when the player takes a few steps first.
      if(p.grounded && length>0) {
        const desired=Math.hypot(targetX,targetZ);
        const push=Math.min(22,desired)-Math.hypot(vx,vz);
        if(push>0) {
          vx+=targetX*push/desired;vz+=targetZ*push/desired;
        }
      }
    }
    next.jumpHeld = input?.jump === true;
    next.grace = grace;
    // The movement capsule can clear low benches while airborne. Retain the
    // original walker for wall sliding, stairs, lawns and the outer boundary.
    if (!vx && !vz && !vy && p.grounded) {
      next.vx=next.vz=0; next.y=base+world.eye-3.25*next.crouch;
      return next;
    }
    const [x,z,support]=moveBody(walker,world,p,base,vx*DT,vz*DT,next);
    next.x=x; next.z=z;
    base+=vy*DT-.5*GRAVITY*DT*DT;
    vy-=GRAVITY*DT;
    next.grounded = base<=support+.001 || (p.grounded && vy<=0 && base-support<STEP_DOWN);
    if (next.grounded) {base=support;vy=0;}
    else {next.sprint=false;next.slide=0;}
    next.vy=vy;
    next.y=base+world.eye-3.25*next.crouch;
    return next;
  }

  // Intersect a ray with a capped cylinder or an oriented box, including rays
  // that start over the object and enter its top face.
  function intersect(o,dir,shape,top,bottom=-100,radius=0) {
    const w=shape[2],d=shape[3],dx=dir[0],dy=dir[1],dz=dir[2];
    const u=shape[0]-o.x, v=shape[1]-o.z;
    let a=0,b=Infinity;
    if (Math.abs(dy)<1e-8) {
      if (o.y>top+radius || o.y<bottom-radius) return Infinity;
    } else {
      const y0=(bottom-o.y-radius)/dy, y1=(top-o.y+radius)/dy;
      a=Math.max(a,Math.min(y0,y1));b=Math.max(y0,y1);
      if (b<0) return Infinity;
    }
    if (d===undefined) {
      const h=dx*dx+dz*dz, projection=u*dx+v*dz;
      const sq=u*u+v*v-(w+radius)**2;
      if (h<1e-10) return sq<=0 && a<=b ? a : Infinity;
      const discr=projection*projection-h*sq;
      if (discr<0) return Infinity;
      const root=Math.sqrt(discr);
      a=Math.max(a,(projection-root)/h);
      b=Math.min(b,(projection+root)/h);
    } else {
      const c=shape[4],s=shape[5];
      for (let k=0;k<2;k++) {
        const offset=k ? v*c-u*s : u*c+v*s;
        const velocity=k ? dz*c-dx*s : dx*c+dz*s;
        const half=(k ? d : w)+radius;
        if (Math.abs(velocity)<1e-8) {
          if (Math.abs(offset)>half) return Infinity;
        } else {
          const m=(offset-half)/velocity,n=(offset+half)/velocity;
          a=Math.max(a,Math.min(m,n)); b=Math.min(b,Math.max(m,n));
          if(a>b)return Infinity;
        }
      }
    }
    return a<=b ? a : Infinity;
  }
  // Traverse only cells crossed by this ray. A point on a grid line may lie
  // in either neighbour, so the index pads shape bounds by two plan units.
  function trace(walker,world,o,dir,max=1400,radius=0,face=null) {
    if (face) face.block=null;
    const map=terrain(walker,world), stamp=++map.stamp;
    const [dx,dy,dz]=dir, sx=dx<0?-1:1, sz=dz<0?-1:1;
    let ix=Math.floor(o.x/CELL), iz=Math.floor(o.z/CELL);
    const stepX=dx ? Math.abs(CELL/dx) : Infinity, stepZ=dz ? Math.abs(CELL/dz) : Infinity;
    let toX=dx ? ((ix+(dx>0?1:0))*CELL-o.x)/dx : Infinity;
    let toZ=dz ? ((iz+(dz>0?1:0))*CELL-o.z)/dz : Infinity;
    let dist=max;
    // Test horizontal faces from highest to lowest at their own crossing
    // points. The walker resolves concave paths, overlaps and holes in the
    // road. Most sight lines stay above every terrain level.
    const y=o.y-radius;
    if (y+Math.min(0,dy*dist)<=map.levels[0].top) {
      for (const level of map.levels) {
        const {top}=level;
        if (y>top && dy>=0) break;
        const t=y<=top ? 0 : (top-y)/dy;
        if (t>=dist) break;
        const x=o.x+t*dx,z=o.z+t*dz;
        if (top===GROUND) {
          // Outside a basin the road is solid without a polygon lookup.
          if (!map.basins.some(area=>inBounds(area,x,z))) {dist=t;break;}
        } else if (!inBounds(level,x,z)) continue;
        if (walker.floor([x,z])>=top) {dist=t;break;}
      }
    }
    for (let crossed=0;crossed<120;crossed++) {
      const list=map.index.get(ix*4096+iz);
      if (list) for (const block of list) {
        if (block.top+radius<Math.min(o.y,o.y+dy*dist)) break;
        if (block.seen===stamp) continue;
        block.seen=stamp;
        const hit=intersect(o,dir,block.shape,block.top,block.bottom,radius);
        if (hit<dist) {
          dist=hit;
          if (face) face.block=block;
        }
      }
      if (dist<=Math.min(toX,toZ)) break;
      if (toX<toZ) {ix+=sx;toX+=stepX;} else {iz+=sz;toZ+=stepZ;}
    }
    return dist;
  }
  function touching(world,a,b,limit) {
    if(!a || !b || a.respawn || b.respawn || a.away || b.away)return false;
    const x=b.x-a.x,z=b.z-a.z;
    return x*x+z*z<limit*limit && feet(a,world)<=b.y+.67 && feet(b,world)<=a.y+.67;
  }
  function impulse(p,x,z) {
    p.vx+=x;p.vz+=z;
    const speedSq=p.vx*p.vx+p.vz*p.vz;
    if(speedSq>46**2) {
      const k=46/Math.sqrt(speedSq);
      p.vx*=k;p.vz*=k;
    }
  }
  function push(walker,world,p,nx,nz,amount) {
    const base=feet(p,world);
    const [x,z,support]=moveBody(walker,world,p,base,amount*nx,amount*nz);
    const dx=x-p.x,dz=z-p.z,step=dx*nx+dz*nz;
    // A wall can absorb some of the transferred velocity. Its normal is
    // the part of the requested displacement the walker could not take.
    if(step<amount-1e-5) {
      const wx=amount*nx-dx,wz=amount*nz-dz;
      const into=(p.vx*wx+p.vz*wz)/(wx*wx+wz*wz);
      if(into>0) {p.vx-=into*wx;p.vz-=into*wz;}
    }
    p.x=x;p.z=z;
    // Even a motionless rejoining player can push someone off a rail.
    // Clear stale ground contact before stepMove's idle shortcut runs.
    if(p.grounded && base-support>=STEP_DOWN)p.grounded=false;
    else if(p.grounded || support>base)p.y+=support-base;
    return step;
  }
  // Equal-mass inelastic impact. Only positional separation accelerates
  // on repeat passes. Never scale the impulse or add bounce to a crowd.
  function separate(walker,world,a,b,local,scale) {
    const x=b.x-a.x,z=b.z-a.z;
    const d=Math.hypot(x,z),nx=d>.0001?x/d:1,nz=d>.0001?z/d:0;
    const gap=(CONTACT-d)*scale;
    const closing=Math.max(0,(a.vx-b.vx)*nx+(a.vz-b.vz)*nz)*.5;
    if(closing>0) {
      impulse(a,-nx*closing,-nz*closing);
      if(!local)impulse(b,nx*closing,nz*closing);
    }
    const left=push(walker,world,a,-nx,-nz,local?gap:gap*.5);
    if(local)return;
    const remaining=gap-left;
    if(remaining<=.0001)return;
    const shortfall=remaining-push(walker,world,b,nx,nz,remaining);
    if(shortfall>.0001)push(walker,world,a,-nx,-nz,shortfall);
    // The wall removed speed from one player. Resolve the residual closing
    // speed against that stationary surface without killing lateral motion.
    if(shortfall>.0001 || left<gap*.5-.0001) {
      const sign=shortfall>.0001?1:-1,p=sign===1?a:b;
      const into=Math.max(0,(p.vx*nx+p.vz*nz)*sign)*sign;
      p.vx-=into*nx;p.vz-=into*nz;
    }
  }
  // Prediction can resolve its own side without editing the remote snapshot.
  function contact(walker,world,a,b,local=false) {
    if(!touching(world,a,b,CONTACT))return false;
    separate(walker,world,a,b,local,1);
    return true;
  }
  function resolveContacts(walker,world,players) {
    // A later pair can push an earlier one together again. Sweep until the
    // remaining overlap is under a third of a millimetre. A bounded number
    // of passes also handles a physically impossible squeeze in a corner.
    const n=players.length;
    for(let pass=0;pass<32;pass++) {
      const limit=CONTACT-(pass?.002:1e-7);
      let hit=false;
      for(let i=0;i<n;i++)for(let j=i+1;j<n;j++) {
        const a=players[i],b=players[j];
        if(!touching(world,a,b,limit))continue;
        separate(walker,world,a,b,false,pass?1.65:1);
        hit=true;
      }
      if(!hit || n===2)break;
    }
  }
  function pointAt(p,d,t) {
    return {x:p.x+d[0]*t,y:p.y+d[1]*t,z:p.z+d[2]*t};
  }
  // A boom from the eye can pass just above a hedge while the camera is
  // looking straight through it at the player's back. Keep the upper
  // torso in view too. Both probes shorten the same boom, so rendering,
  // server-side reticle convergence and pings all agree on the eye point.
  function cameraLimit(walker,world,p,ray,length) {
    const limit=clamp(trace(walker,world,p,ray,length+1,1.1)-.65,0,length);
    if(limit<=.01)return limit;
    const drop=3.4-1.1*(p.crouch||0);
    const origin={x:p.x,y:p.y-drop,z:p.z};
    const dx=ray[0]*limit,dy=ray[1]*limit+drop,dz=ray[2]*limit;
    const span=Math.hypot(dx,dy,dz);
    const visible=trace(walker,world,origin,[dx/span,dy/span,dz/span],span,.65);
    const stop=visible<span ? Math.max(0,visible*limit/span-.5) : limit;
    if(!world.cameraGrid || stop<=.01)return stop;
    // Probe the wedge between eye, torso and camera for overhangs or
    // tree trunks outside the walking solids. Keep them out of shot rays.
    const {x0,z0,width,height,step}=world.cameraGrid;
    const {scenery}=terrain(walker,world);
    for(let t=step*.25;t<=stop;t+=step*.36) {
      const u=Math.floor((p.x+ray[0]*t-x0)/step),v=Math.floor((p.z+ray[2]*t-z0)/step);
      if(u<0 || u>=width || v<0 || v>=height)continue;
      const mask=scenery[v*width+u];
      if(!mask)continue;
      const y=p.y+ray[1]*t-4;
      const hi=Math.min(15,Math.floor((y+1.4)/2));
      const lo=Math.max(0,Math.floor((y+.6-drop*(1-t/stop))/2));
      if(hi>=lo && (((2<<hi)-(1<<lo))&mask))return Math.max(0,t-.85);
    }
    return stop;
  }
  function camera(walker, world, p, third, ads=p.ads??0) {
    const optic=p.weapon===0 || p.weapon===1 || p.weapon===3 || p.weapon===5;
    const t=optic ? clamp(1-ads/.72,0,1) : 1;
    if (!third || !t) return {...p, distance:0};
    const dir=direction(p.yaw,p.pitch),zoom=optic ? 0 : ads;
    const back=18-zoom*7, right=4.3-zoom*1.6;
    const offset=[Math.cos(p.yaw)*right-dir[0]*back,3.6-zoom*1.5-dir[1]*back,
                  Math.sin(p.yaw)*right-dir[2]*back];
    const len=Math.hypot(...offset), ray=offset.map(x=>x/len);
    // Ease along the already clipped shoulder path. Even against a wall the
    // camera starts moving immediately and follows the same path on release.
    const limit=cameraLimit(walker,world,p,ray,len);
    const dist=limit*t*t*(3-2*t);
    return {...p,...pointAt(p,ray,dist),distance:dist};
  }
  // Marks follow terrain and cover, never a client-supplied position or a
  // moving player's hit volume. Project a sky miss onto visible ground.
  function mark(walker,world,p,id,aim,tick) {
    if (!p || p.away || p.respawn || p.hp===0 || !Number.isFinite(aim?.yaw) ||
        !Number.isFinite(aim.pitch) || Math.abs(aim.yaw)>4 || Math.abs(aim.pitch)>1.5) return null;
    const reach=260,yaw=wrap(aim.yaw),pitch=clamp(aim.pitch,-1.32,1.32);
    let ray=direction(yaw,pitch);
    const view=aim.third===true && camera(walker,world,{...p,yaw,pitch},true);
    if (view && view.distance>0) {
      const d=trace(walker,world,view,ray,reach+view.distance);
      const target=pointAt(view,ray,d<=view.distance+1 ? view.distance+8 : d);
      const delta=[target.x-p.x,target.y-p.y,target.z-p.z],length=Math.hypot(...delta);
      if (length) ray=delta.map(v=>v/length);
    }
    const distance=trace(walker,world,p,ray,reach);
    let point=pointAt(p,ray,distance);
    if (distance===reach) {
      // Tracing back to the floor stops high angles from placing a ping
      // beyond the perimeter or inside a building behind the first wall.
      const dy=walker.floor([point.x,point.z])-p.y;
      const dx=point.x-p.x,dz=point.z-p.z;
      const scale=Math.min(1,Math.sqrt(reach*reach-dy*dy)/Math.hypot(dx,dz));
      const delta=[dx*scale,dy,dz*scale],length=Math.hypot(...delta);
      if (!length) return null;
      ray=delta.map(v=>v/length);
      point=pointAt(p,ray,trace(walker,world,p,ray,length));
    }
    // At the vertical edge of a raised path, floor() includes its top.
    if (point.y<walker.floor([point.x,point.z])-1e-6) point=pointAt(point,ray,-.001);
    return {id,...point,until:tick+6*TICK_RATE};
  }
  return {TICK_RATE, METERS_PER_UNIT, GRAVITY, STEP_DOWN, stepMove, contact, resolveContacts,
    arenaBlockTop, camera, cameraLimit, trace, direction, pointAt, mark, feet, intersect, mix, clamp, wrap};
})();
if (typeof module !== 'undefined') module.exports = ArenaMotion;
