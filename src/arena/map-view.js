'use strict';

// Low-cost perspective view for browsers without WebGL. Extrude the same
// collision shapes used for tagging. No model download or GPU required.
function createMapView(canvas, world, walker, roam=false) {
  const screen = canvas.getContext('2d', {alpha:false,willReadFrequently:true});
  let g=screen,glass,lens,solids;
  // Only the canvas fallback needs the extra prism geometry.
  function solid(shape) {
    const [x,z,w,d=w,c=1,s=0] = shape;
    const corner = (u,v) => [x+c*u-s*v, z+s*u+c*v];
    const top = ArenaMotion.arenaBlockTop(walker, world, shape);
    const points = shape.length === 3
      ? Array.from({length: 8}, (_, i) => corner(w*Math.cos(i*Math.PI/4), w*Math.sin(i*Math.PI/4)))
      : [corner(-w,-d), corner(w,-d), corner(w,d), corner(-w,d)];
    return {x,z,w,d,c,s,top,points,r:Math.hypot(w,d),
      base: Math.min(.7, walker.floor(shape), top),
      hoop: shape.length===3 && x===361 && (z===363 || z===529),
      building: shape.length === 6 && Math.min(w,d) >= 8, step: shape.length === 7};
  }
  let W,H,f,S,C,U,V,eye,light;
  const colors=new Map();
  function surface(color) {
    if(!light || color[0]!=='#' || color.length!==7)return color;
    if(colors.has(color))return colors.get(color);
    const rgb=parseInt(color.slice(1),16),lut=light.table;
    const lit='rgb('+lut[rgb>>16]+','+lut[256+((rgb>>8)&255)]+','+lut[512+(rgb&255)]+')';
    colors.set(color,lit);
    return lit;
  }
  const baseBudget=304000,normalFloor=121000;
  let pixelBudget=baseBudget,cost=8,slow=0,fast=0;

  function project(x,y,z,out=[]) {
    const dx=x-eye.x, dz=z-eye.z, dy=y-eye.y, forward=dx*S-dz*C;
    out[0]=(C*dx+S*dz)*f;
    out[1]=(forward*U-dy*V)*f;
    out[2]=forward*V+dy*U;
    return out;
  }
  // Clip polygons to the camera plane before perspective division.
  function face(color, vertices) {
    let a=vertices[vertices.length-1];
    g.beginPath();
    for (const b of vertices) {
      if ((a[2] < .45) !== (b[2] < .45)) {
        const t=(.45-a[2])/(b[2]-a[2]);
        g.lineTo((a[0]+t*(b[0]-a[0]))/.45, (a[1]+t*(b[1]-a[1]))/.45);
      }
      if (b[2] >= .45) g.lineTo(b[0]/b[2], b[1]/b[2]);
      a=b;
    }
    g.fillStyle=surface(color); g.fill();
  }

  function ground() {
    const horizon=f*U/V;
    const sky=g.createLinearGradient(0,horizon-H*.65,0,horizon);
    sky.addColorStop(0,light?'rgb('+light.dome+')':'#388ea8');
    sky.addColorStop(1,light?'rgb('+light.rim+')':'#fef6d3');
    g.fillStyle=sky; g.fillRect(-W/2,-H/2,W,H);
    if(light && !light.cloudy) {
      const [x,z]=light.sun;
      const [a,b,d]=project(eye.x+x,eye.y+1,eye.z+z);
      if(d>.1)glow(a/d,b/d,Math.min(H*.4,f*.18*Math.hypot(x,1,z)/d),
        light.night?'#a1c2ff':'#ffdf9d',.92);
    }
    // Two wrapping ridgelines above the skyline of the valley.
    for (const layer of [0,1]) {
      g.beginPath(); g.moveTo(-W/2,horizon);
      for (let x=-W/2;x<=W/2+18;x+=18) {
        const a=eye.yaw+Math.atan(x*V/f)+layer;
        g.lineTo(x,horizon-f*(.14-layer*.055+.04*Math.sin(6*a)+.018*Math.cos(23*a)));
      }
      g.lineTo(W/2,horizon);
      g.fillStyle=surface(layer?'#93b6ac':'#b9cbbd'); g.fill();
    }
    const floor=g.createLinearGradient(0,horizon,0,horizon+H*.5);
    floor.addColorStop(0,surface('#95b7a2')); floor.addColorStop(1,surface('#587968'));
    g.fillStyle=floor; g.fillRect(-W/2,horizon,W,H/2-horizon);
    let plane=.7;
    const floorPoint=(x,z)=>project(x, Math.min(plane,eye.y-1), z);
    const panel=(x,z,w,d,color)=>face(color,[floorPoint(x,z),floorPoint(x+w,z),
      floorPoint(x+w,z+d),floorPoint(x,z+d)]);
    for (let i=-6;i<=6;i++) {
      panel(24*(Math.round(eye.x/24)+i),eye.z-150,.22,300,'#436e5b');
      panel(eye.x-150,24*(Math.round(eye.z/24)+i),300,.22,'#436e5b');
    }
    for (const area of world.lawns || []) {
      face('#7fa765',area.path.map(([x,z])=>project(x,area.top,z)));
    }
    // Court paint follows the model's court dimensions.
    if (Math.hypot(eye.x-361,eye.z-446)>320) return;
    plane=walker.floor([361,446]);
    const ring=(z,r,color)=>face(color,Array.from({length:40},(_,i)=>
      floorPoint(361+Math.cos(i*Math.PI/20)*r,z+Math.sin(i*Math.PI/20)*r)));
    panel(318,363,86,166,'#b85739');
    panel(320,366,82,160,'#fff2c0');
    panel(321,367,80,158,'#307979');
    panel(321,445.6,80,.8,'#fff2c0');
    for (const z of [398,446,494]) {
      const r=z===446?10:13;
      ring(z,r+.8,'#fff2c0');ring(z,r,'#307979');
      if (z!==446) {
        const begin=z===398?367:494;
        panel(347.4,begin,27.2,31,'#fff2c0');
        panel(348,begin+.6,26,29.8,'#246269');
      }
    }
  }

  function prism(block) {
    const {points,top,base,building,step}=block;
    const roof=points.map(([x,z])=>project(x,top,z));
    for (let i=0;i<points.length;i++) {
      const j=(i+1)%points.length, [x,z]=points[i], [bx,bz]=points[j];
      const dx=bx-x,dz=bz-z;
      if ((eye.x-x)*dz <= (eye.z-z)*dx) continue;
      const sun=light?dz*light.sun[0]-dx*light.sun[1]>0:dx-dz>0;
      const wall = building ? (sun?'#ea956b':'#ab5749') :
        step ? '#798780' : (sun?'#42666a':'#244750');
      face(wall,[project(x,base,z),project(bx,base,bz),roof[j],roof[i]]);
      const width=Math.hypot(dx,dz);
      function strip(color,y,h,a=0,b=1) {
        const p=(u,v)=>project(x+dx*u,v,z+dz*u);
        face(color,[p(a,y),p(b,y),p(b,y+h),p(a,y+h)]);
      }
      if (building) {
        strip('#f4e7c4',top-2,2);
        for (let y=5;y+7<top;y+=13) {
          // Merge tiny distant windows into one band on slower devices.
          const bays=block.dist>180*180 ? 1 : Math.ceil(width / 10);
          for (let k=0;k<bays;k++) {
            const lamp=light?.night && Math.floor(Math.abs(x+z)+k*3+y)%5<2;
            strip(lamp?'rgb(237,180,106)':sun?'#27565a':'#173b43',y,7,(k+.14)/bays,(k+.87)/bays);
          }
          strip(sun?'#ffdbb4':'#d99972',y-1,1);
        }
      } else if (!step && width>3 && block.dist<160*160) {
        strip('#98e3c7',top-1,.55);
        strip('#173d45',top-1.6,.5);
        for (let k=1;k<width/12;k++) strip('#172f36',base,top-base,12*k/width,Math.min(1,(12*k+.45)/width));
      }
    }
    if (eye.y>top) face(step?'#e6d6b9':'#69948f',roof);
    if (block.hoop) {
      const sign=block.z<446?1:-1,back=block.z+10*sign;
      const board=(w,y,h,color)=>face(color, [[-w,y],[w,y],[w,y+h],[-w,y+h]]
        .map(([x,y])=>project(block.x+x,y,back)));
      const arm=(a,b,low,high)=>face('#5d7e8c',[project(block.x,low,a),project(block.x,high,b),
        project(block.x,high+.55,b),project(block.x,low+.55,a)]);
      arm(block.z,back,16.38,19.17);arm(block.z,back,20.45,25.68);
      board(5.5,19,6.85,'#23434c');board(5.22,19.3,6.27,'#aec0c4');
      board(1.9,20.28,3.02,'#fffaf0');board(1.66,20.52,2.54,'#aec0c4');
      for (let j=0;j<12;j++) {
        const rim=(r,t)=>project(block.x+r*Math.cos(t*Math.PI/6),20.2,back+sign*2+r*Math.sin(t*Math.PI/6));
        face('#f16e43',[rim(1.53,j),rim(1.53,j+1),rim(1.3,j+1),rim(1.3,j)]);
      }
    }
  }

  function glow(x,y,r,color,k) {
    g.save();g.globalAlpha=k;
    const light=g.createRadialGradient(x,y,0,x,y,r);
    light.addColorStop(0,'#fff');light.addColorStop(.24,color);light.addColorStop(.63,color+'54');light.addColorStop(1,color+'00');
    g.fillStyle=light;g.fillRect(x-r,y-r,r*2,r*2);
    g.restore();
    return light;
  }
  function flare(x,y,r,k,angle) {
    g.save();g.translate(x,y);g.rotate(angle);
    const light=glow(0,0,r,'#ff9232',k*.53);
    if(k>.15 && r>3) {
      // Stretch one radial gradient in three directions for a soft-edged
      // plume. Sharing the stops avoids extra allocations on a busy frame.
      g.globalAlpha=k;g.fillStyle=light;
      for(let j=0;j<3;j++) {
        g.rotate(1.058);g.save();g.scale(1.09-.11*j,.29);
        g.fillRect(-r,-r,r*2,r*2);g.restore();
      }
    }
    g.restore();
  }

  let playersAtlas,gear,unarmed,visitors,atlasReady;
  function sheet(src) {
    const image=new Image();
    image.src=src;
    return image;
  }
  // Decode only the sheets for the requested mode. A reused renderer may
  // also switch modes, so never substitute a combat tile while loading.
  function playerSheet(free) {
    if(free)return unarmed ||= sheet('roam.webp?v=3');
    if(!playersAtlas) {
      playersAtlas=sheet('players.webp?v=3');
      gear=sheet('gear.webp');
    }
    return playersAtlas;
  }
  let atlas=playerSheet(roam);
  let software,poseIndex=0,scratch;
  const ready=Promise.all([atlas.decode(),gear?.decode(),
    createSoftwareView(walker).then(view=>{software=view;canvas.dataset.renderer=view?'depth':'canvas';})
      .catch(error=>{canvas.dataset.renderer='canvas';console.warn('Using basic canvas view',error);})
  ]);
  // The atlas is baked from the full 3D models. Keep at most 72 tinted tiles
  // so character animations cost a single draw per visible player, even on
  // devices with no GPU context.
  const cache=new Map();
  function tile(col,row,tone,visitor) {
    let source=atlas;
    if(visitor) {
      // Only load the smaller civilian sheet when a visitor is first in
      // range. Keep an unarmed silhouette through a slow or failed decode.
      visitors ||= sheet('locals.webp');
      if(visitors.complete && visitors.naturalWidth===960 && visitors.naturalHeight===3072) {
        source=visitors;
        row=(ArenaPeople.tiedHair.has(visitor.id)?8:0)+(visitor.talking?7:row%7);
      }
    }
    const key=(source===visitors?'v':atlas===unarmed?'r':'')+col+':'+row+tone;
    if(cache.has(key))return cache.get(key);
    // WASM copies the tinted bytes into its own cache. Reuse the same
    // readback canvas there, replacing transparent pixels as well.
    const tile=scratch || document.createElement('canvas');
    if(!scratch)tile.width=tile.height=192;
    const ctx=tile.getContext('2d',{willReadFrequently:true});
    if(software && !scratch) {
      scratch=tile;
      ctx.globalCompositeOperation='copy';
    }
    if(source===visitors && col>4) {
      // Use the mirrored side of the same stride on the opposite heading.
      ctx.setTransform(-1,0,0,1,192,0);
      ctx.drawImage(source,(8-col)*192,row*192,192,192,0,0,192,192);
      ctx.resetTransform();
    } else ctx.drawImage(source,col*192,row*192,192,192,0,0,192,192);
    const pixels=ctx.getImageData(0,0,192,192);
    const paint=ModelSpace.hex(tone.slice(1)),a=pixels.data;
    for(let j=0;j<a.length;j+=4) {
      if(!a[j+3]) continue;
      const f=(a[j]+a[j+2])*.5,lum=f-a[j+1];
      if(lum>=24 && Math.abs(a[j]-a[j+2])<=59) {
        const white=a[j+1]*.46;
        for(let k=0;k<3;k++) a[j+k]=white+paint[k]*(f-white)*1.083;
      }
      // Use a weaker response than the world so team colours remain distinct.
      if(light)for(let k=0;k<3;k++)a[j+k]=.45*a[j+k]+.55*light.table[256*k+a[j+k]];
    }
    let sprite;
    if(software) sprite=software.pose(poseIndex++%72,pixels.data);
    else {ctx.putImageData(pixels,0,0);sprite=tile;}
    if (cache.size>71) cache.delete(cache.keys().next().value);
    cache.set(key,sprite);
    return sprite;
  }
  function rowOf(p,step) {
    const free=atlas===unarmed,duck=p.crouch>.48,moving=step?.weight>(p.npc ? .085 : .21);
    if(p.slide)return 9;
    if(duck && (!free || !moving))return 7;
    if(!p.grounded)return 8;
    if(!free && p.reload)return 10;
    if(!moving)return free || !p.weapon?0:10+p.weapon;
    // Reverse the order of the same contact poses while backpedalling.
    // The smoothed direction prevents a brief correction flipping the feet.
    const reverse=step.dirX!==undefined ?
      step.dirX*Math.sin(p.yaw)-step.dirZ*Math.cos(p.yaw)<-.1 :
      p.vx*Math.sin(p.yaw)-p.vz*Math.cos(p.yaw)<-1;
    const rows=duck?4:6,index=Math.floor(step.total*rows/2)%rows;
    const first=duck?16:free && (p.sprint || step.sprint>.5)?10:1;
    return first+(reverse?(rows-index)%rows:index);
  }
  function person(p,fx,i) {
    const floor=p.y-10+3.25*p.crouch;
    const [x,y,d]=project(p.x,floor+5.6,p.z);
    if(d<=.45 || !atlasReady || (p.npc && (atlas!==unarmed || d>(fx.low?210:375))))return;
    // Skip atlas readback and tinting when the entire sprite is outside.
    // Shadows and muzzle flashes have their own visibility checks.
    if((software || p.npc) && i!==fx.id &&
        (Math.abs(x)>W*.5*d+6.68*f || Math.abs(y)>H*.5*d+6.68*f))return;
    const dx=p.x-eye.x,dz=p.z-eye.z;
    const angle=p.yaw-Math.atan2(dx,-dz);
    const direction=i===fx.id?0:(Math.round(angle*4/Math.PI)+16)%8;
    const step=fx.steps[i];
    const row=rowOf(p,step);
    const swatch=tile(direction,row,p.npc && p.color || fx.colors[i],p.npc && p);
    let cx=x/d,cy=y/d,sx=f/d,sy=sx;
    if(i===fx.id) {
      // At steep angles the shoulder camera can be close to the torso.
      // Anchor the boots when looking down and the eyes when looking up.
      // Keep the atlas readable even if one end crosses the near plane.
      const [,fy,fd]=project(p.x,floor,p.z),[,hy,hd]=project(p.x,p.y,p.z);
      const body=p.crouch>.48 || p.slide ? 6.75 : 10;
      const far=Math.max(fd,hd),unit=f/far;
      const height=Math.min(fd,hd)>.45 ? (fy/fd-hy/hd)/body : unit*1.25;
      sy=Math.min(unit*1.25,Math.max(unit*.72,height));
      sx=Math.sqrt(unit*sy);
      cx=x/far;
      cy=fd>=hd ? fy/fd-5.6*sy : hy/hd+(body-5.6)*sy;
    }
    // A subtle breathing and speaking motion keeps a stopped visitor
    // alive without allocating extra cached animation frames.
    let landing=step?.land||0;
    if(p.npc && !fx.low) {
      const phase=(fx.elapsed||0)*.0044+i*2.4;
      const talking=step?.speaking??Number(!!p.talking);
      landing+=.033*Math.sin(phase*.57)+.103*talking*Math.sin(phase*1.94);
    }
    if(software) {
      software.figure(swatch,W/2+cx-6.68*sx,H/2+cy-(6.68-landing)*sy,
        sx*13.36,sy*(13.36-landing),d,p.protection);
      return;
    }
    g.save();
    g.translate(cx,cy);
    g.scale(sx,sy);
    g.fillStyle='#102a3359';
    g.beginPath();g.ellipse(.35,5.62,2.39,.42,0,0,Math.PI*2);g.fill();
    if (p.protection) {
      g.beginPath();g.ellipse(0,0,3.6,6.4,0,0,Math.PI*2);
      g.fillStyle='#46edff24';g.fill();g.strokeStyle='#aeffff';g.lineWidth=.137;g.stroke();
    }
    g.drawImage(swatch,-6.68,-6.68+landing,13.36,13.36-landing);
    g.restore();
    spark(p,fx,i);
  }
  function occluded(x,y,z) {
    const dx=x-eye.x,dy=y-eye.y,dz=z-eye.z,r=Math.hypot(dx,dy,dz);
    return ArenaMotion.trace(walker,world,eye,[dx/r,dy/r,dz/r],r)<r-.33;
  }
  // Both projections share the same eye and static cover. A turn alone
  // cannot change which wall lies between the eye and an impact. Moving
  // particles, camera bob and recoil invalidate the ray at either end.
  const cover=new WeakMap(),muzzles=[];
  function hidden(point) {
    const {x,y,z}=point;
    let ray=cover.get(point);
    if(ray && ray.x===x && ray.y===y && ray.z===z &&
       ray.ex===eye.x && ray.ey===eye.y && ray.ez===eye.z)return ray.blocked;
    if(!ray)cover.set(point,ray={});
    ray.x=x;ray.y=y;ray.z=z;
    ray.ex=eye.x;ray.ey=eye.y;ray.ez=eye.z;
    return ray.blocked=occluded(x,y,z);
  }
  const corners=[[],[],[],[]];
  function solidPanel(item,points,tint) {
    for(let i=0;i<4;i++) {
      const p=points[i];
      project(item.x+p[0],item.y+p[1],item.z+p[2],corners[i]);
    }
    if(software?.panel) {
      const [a,b,c,d]=corners;
      software.panel(a[0],a[1],a[2],b[0],b[1],b[2],c[0],c[1],c[2],d[0],d[1],d[2],tint.rgba);
    } else face(tint.css,corners);
  }
  function meshes(fx,queue) {
    if(typeof eachEffectMesh==='undefined')return;
    eachEffectMesh(fx,(item,mesh,height,radius,range)=>{
      const [x,y,d]=project(item.x,item.y+height,item.z);
      if(d< -radius || d>range*fx.zoom ||
         Math.abs(x)>(d+radius)*W/2+radius*f || Math.abs(y)>(d+radius)*H/2+radius*f)return;
      if(!software?.panel && occluded(item.x,item.y+height,item.z))return;
      if(queue) {
        const dx=item.x-eye.x,dz=item.z-eye.z;
        queue.push({dist:dx*dx+dz*dz,item,mesh});
      } else mesh.draw(item,eye.x,eye.y,eye.z,fx,solidPanel);
    });
  }
  function spark(p,fx,i) {
    if(atlas===unarmed || p.equip || fx.flashes[i]==null)return;
    const k=ArenaFire.flash(p.weapon,fx.now-fx.flashes[i],fx.dt);
    if(!k)return;
    // A second projection does not require solving the same full-body pose.
    const tip=muzzles[i]??=ArenaPose.character(p,fx,i).tip;
    const [tx,ty,tz]=project(...tip);
    if(tz<.45 || Math.abs(tx/tz)>W/2+24 || Math.abs(ty/tz)>H/2+24 || occluded(...tip))return;
    const r=ArenaFire.profiles[p.weapon].radius*f/tz*(.59+.41*k);
    flare(tx/tz,ty/tz,Math.min(H*.18,r),k,(p.shots||0)*2.4);
  }

  // Rear sight centres in the hip tiles, relative to (348,104). The last
  // two measurements are the aimed tile's inner radius and its projected
  // radius at the start of the live optic, all in 520-high atlas units.
  const sights=[
    {x:225,y:116,bore:38,entry:43}, {x:177,y:103,bore:24,entry:26}, null,
    {x:288,y:127,bore:60,entry:76}, null, {x:246,y:112,bore:39,entry:46}
  ];
  // Rear notch projected from the Breaker and Finch hip poses. While
  // aiming, recoil on these two sights is along the optical axis.
  const irons={2:{x:231,y:184,kick:.044},4:{x:136,y:103,kick:.036}};
  // Store the tip in baked sprite coordinates. The exact same transforms
  // then apply to the sprite and its flash as the weapon recoils and sways.
  const tips=[];
  function bakedTip(weapon,pose) {
    const key=weapon*4+pose;
    if(tips[key])return tips[key];
    const p={weapon,ads:+(pose===1),equip:0,reload:0};
    const fx={id:0,now:1400,elapsed:0,land:0,swayX:0,swayY:0,bob:0,
      steps:[],kick:pose===3?.62:0,flashes:pose===3?[1361]:[]};
    const {tip:[x,y,z],focal}=ArenaPose.first(p,fx,1460/650);
    const unit=focal[1]*260/z;
    return tips[key]={x:x*unit,y:-y*unit,unit};
  }
  function first(me,fx) {
    const scale=Math.min(1,W/H)*H/520;
    const swing=ArenaPose.animate(me,fx,fx.id);
    const aim=me.ads,hip=1-aim;
    const iron=irons[me.weapon];
    const lift=aim>0 && (iron || (ArenaPose.optic && aim<=.44 && sights[me.weapon]));
    const pose=aim>.62?1:swing.handling>.64?2:lift && aim>=.25?1:!lift && fx.fire>.54?3:0;
    const sprint=fx.steps[fx.id]?.sprint||0;
    const x=(fx.bob*7-70*fx.swayX-8*fx.kick-36*sprint)*hip;
    const y=(fx.bob*4+49*fx.swayY-8*fx.kick*(pose===3?.1:1)+fx.land*45+31*sprint)*hip;
    g.save();
    g.scale(scale,scale);
    g.translate(x+24*swing.dip,y+swing.swap*138+69*swing.dip);
    g.rotate((.022*fx.bob+.171*sprint-.119*fx.swayX)*hip-.024*fx.kick*(iron?hip:1)+.106*swing.dip);
    if (aim && iron && pose!==2) {
      // Translate both tiles about the same rear notch. The time curve
      // matches the arm raise in the 3D rig, including its eased finish.
      const a=Math.max(0,Math.min(1,(aim-.18)/.69));
      const t=hip*(1-a*a*(3-2*a))/(1+aim*.24)-(pose===1?0:1);
      g.translate(iron.x*t,iron.y*t);
      if(pose===1) {
        const kick=1+iron.kick*fx.kick*aim;
        g.scale(kick,kick);
      }
    } else if (lift && pose!==2) {
      // Keep the bore on one path when the sprite turns towards the eye.
      // At .44 aim about a third of the initial offset remains.
      const t=(pose===1?1:0)-1.5*aim;
      g.translate(lift.x*t,lift.y*t);
      if (pose===1) g.scale(lift.entry/lift.bore,lift.entry/lift.bore);
    } else if(pose===0) g.translate(-132*aim,-83*aim);
    g.drawImage(gear,936*pose,416*me.weapon,936,416,-348,-104,936,416);
    if(fx.fire && !me.equip && pose!==2) {
      const k=ArenaFire.flash(me.weapon,fx.now-fx.flashes[fx.id],fx.dt);
      if(k) {
        const tip=bakedTip(me.weapon,pose);
        const r=tip.unit*ArenaFire.profiles[me.weapon].radius*.72*(1-.47*aim)*(.59+.41*k);
        flare(tip.x,tip.y,r,k*(1-.82*aim),(me.shots||0)*2.4);
      }
    }
    g.restore();
  }
  function traces(fx) {
    for(const trail of fx.trails||[]) {
      const head=ArenaFire.streak(trail,fx.now);
      if(!head)continue;
      const {x,y,z}=trail.to,[a,b,d]=project(x,y,z);
      if(d<2.7 || Math.abs(a/d)>W/2+8 || Math.abs(b/d)>H/2+8 || hidden(trail.to))continue;
      const tint=trail.hit?(trail.critical?'#ffac3f':'#bbff52'):'#ffbf5b';
      const aim=trail.who===fx.id && !fx.third && fx.actors?.[fx.id]?.ads>.5;
      if(!fx.low && !aim) {
        const [u,v,w]=project(head.x,head.y,head.z);
        if(w>1.3 && !occluded(head.x,head.y,head.z) &&
           !occluded((x+head.x)/2,(y+head.y)/2,(z+head.z)/2)) {
          g.save();g.globalAlpha=head.alpha;
          g.strokeStyle='#ffe2a3';g.lineWidth=Math.max(.8,Math.min(2.6,head.power*f*.11/d));
          g.beginPath();g.moveTo(u/w,v/w);g.lineTo(a/d,b/d);g.stroke();g.restore();
        }
      }
      const size=Math.min(H*.046,head.power*f/d*(trail.hit?1.76:1.17));
      glow(a/d,b/d,Math.max(1.25,size)*(.52+.48*head.k),tint,.86*head.k);
    }
  }
  function particles(fx) {
    traces(fx);
    for(const b of fx.debris) {
      if (b.age<=0) continue;
      const [x,y,d]=project(b.x,b.y,b.z);
      if(d<.54 || d>235*fx.zoom || Math.abs(x/d)>W/2 || Math.abs(y/d)>H/2)continue;
      const k=1-b.age/b.life,caseShot=b.kind==='case'||b.kind==='shell';
      if(b.kind==='mark') {
        const [nx,ny,nz]=b.normal,dx=eye.x-b.x,dy=eye.y-b.y,dz=eye.z-b.z;
        const facing=dx*nx+dy*ny+dz*nz;
        const radius=.215*b.power*f/d;
        if(facing<=0 || radius<.54 || d>120*fx.zoom || hidden(b))continue;
        g.save();g.globalAlpha=Math.min(.89,k*4);
        const angle=Math.atan2((nx*S-nz*C)*U-ny*V,nx*C+nz*S);
        g.fillStyle='#241e19';g.beginPath();
        g.ellipse(x/d,y/d,radius*facing/Math.hypot(dx,dy,dz),radius,angle,0,Math.PI*2);
        g.fill();g.restore();
        continue;
      }
      if (hidden(b)) continue;
      g.save();
      g.translate(x/d,y/d);g.rotate(b.angle);g.globalAlpha=k;
      const scale=Math.max(1.25,f/d*.107);
      if(b.kind==='dust') {
        const r=Math.min(H*.08,(.3+b.age*4.8)*b.power*f/d);
        g.fillStyle=b.soft?'#84552745':'#ffeed43b';g.beginPath();g.arc(0,0,r,0,Math.PI*2);g.fill();
      } else if (caseShot) {
        g.fillStyle=b.kind==='case'?'#ce954d':'#a63222';g.fillRect(-scale,-.45*scale,scale*2,scale);
        g.fillStyle='#ffde76';g.fillRect(-scale,-.45*scale,scale*2,scale*.33);
      } else {
        g.fillStyle=b.kind==='tag'?'#bbff52':b.kind==='critical'?'#ffac3f':
          b.kind==='soil'?'#5b421f':b.kind==='chip'?'#aea897':'#ffd262';
        g.fillRect(-scale,-scale*.4,scale*2,scale*.8);
      }
      g.restore();
    }
  }

  // The WASM shadow pass uses a bounded footprint around a point five
  // units down the sun vector. Reject complete misses before decoding
  // and tinting a 192px pose tile. Shadows can enter the view even when
  // their owner is offscreen, so test the footprint, not the actor.
  let offsetX,offsetZ,reach;
  function shadowVisible(p,ground) {
    const dx=p.x+offsetX-eye.x,dz=p.z+offsetZ-eye.z,dy=ground-eye.y;
    const forward=dx*S-dz*C,far=forward*V+dy*U+reach;
    if(far<=0 || dy>.01)return false;
    // Allow a pixel of integer scanline rounding at all four edges.
    return (Math.abs(dx*C+dz*S)-reach)*f<=(W/2+1)*far &&
      (Math.abs(forward*U-dy*V)-reach*Math.abs(U))*f<=(H/2+1)*far;
  }
  function landscape(players,fx) {
    const me=eye;
    g.setTransform(1,0,0,1,W/2,H/2);
    if(software) {
      software.begin(me,W,H,f,S,C,U,V,!!(fx.mobile && fx.low && pixelBudget<=normalFloor),g===lens);
      if(atlasReady)for(const [i,p] of players.entries()) {
        if(!p || p.respawn || p.away || (p.npc && atlas!==unarmed) ||
           (p.x-eye.x)**2+(p.z-eye.z)**2>165*165)continue;
        const ground=walker.floor([p.x,p.z]);
        if(!shadowVisible(p,ground))continue;
        const direction=(Math.round((p.yaw-(light?.angle??2.04))*4/Math.PI)+16)%8;
        const profile=tile(direction,rowOf(p,fx.steps[i]),p.npc && p.color || fx.colors[i],p.npc && p);
        software.shadow(profile,p.x,ground,p.z,Math.min(0,ground-(p.y-10+3.25*p.crouch))*14.37);
      }
      if(software.panel)meshes(fx);
      const active=(p,i)=>p && !p.respawn && !p.away && (!p.npc || atlas===unarmed) &&
        (i!==fx.id || (fx.third && me.distance>=6));
      for(const [i,p] of players.entries())if(active(p,i))person(p,fx,i);
      software.show(g);
      // A cached older WASM module can still use the canvas painter.
      if(!software.panel)meshes(fx);
      for(const [i,p] of players.entries())if(active(p,i))spark(p,fx,i);
    } else basic(players,fx,me);
    particles(fx);
  }

  // Replace the baked sight tunnel with the live image, keeping the gun,
  // adjusters and outer housing together as one continuous silhouette.
  function sight(self,players,fx) {
    const o=fx.optic,unit=Math.min(W,H),r=o.radius*unit,x=o.x*unit,y=o.y*unit;
    const mag=fx.zoom/o.peripheral;
    // Both cameras share the same optical axis even as the weapon sways.
    // Round outwards to keep minor movements from reallocating the buffer.
    const w=Math.min(W,32*Math.ceil((Math.abs(x)+r+1)/16));
    const h=Math.min(H,32*Math.ceil((Math.abs(y)+r+1)/16));
    if (!glass) {
      glass=document.createElement('canvas');
      lens=glass.getContext('2d',{alpha:false,willReadFrequently:true});
    }
    if (glass.width!==w) glass.width=w;
    if (glass.height!==h) glass.height=h;
    // A 6x crop can be just 30 pixels wide on a phone. Keep long sights
    // sharp even when the main buffer shrinks, unless frames are too slow.
    const sharp=mag>=3 || (pixelBudget>=baseBudget && o.amount>=.96);
    if (!fx.low && sharp) {
      const width=W,height=H,peripheral=f;
      W=w;H=h;g=lens;f=peripheral*mag;
      try { landscape(players,fx); }
      finally { W=width;H=height;g=screen;f=peripheral; }
    } else {
      // On slow devices use a fresh crop before the weapon is drawn.
      // No pixel readback or second traversal of the campus is needed.
      lens.setTransform(1,0,0,1,0,0);
      lens.drawImage(canvas,(W-w/mag)/2,(H-h/mag)/2,w/mag,h/mag,0,0,w,h);
    }
    g.save();
    g.translate(x,y);
    const scale=r/sights[self.weapon].bore;
    g.drawImage(gear,936,416*self.weapon,936,416,-348*scale,-104*scale,936*scale,416*scale);
    function rim(a) {
      g.beginPath();
      if (!o.square) g.arc(0,0,a,0,2*Math.PI);
      else if (g.roundRect) g.roundRect(-a,-a,2*a,2*a,a*.14);
      else g.rect(-a,-a,2*a,2*a);
    }
    const edge=g.createLinearGradient(-r,-r,r,r);
    edge.addColorStop(0,'#131c22');edge.addColorStop(.38,'#77848b');
    edge.addColorStop(.68,'#253037');edge.addColorStop(1,'#a1adb3');
    rim(r*1.055);g.fillStyle=edge;g.fill();
    rim(r*1.032);g.fillStyle='#10171c';g.fill();
    rim(r);g.clip();
    g.drawImage(glass,-w/2-x,-h/2-y);
    if(fx.fire) {
      const k=ArenaFire.flash(self.weapon,fx.now-fx.flashes[fx.id],fx.dt);
      const flare=g.createRadialGradient(0,0,r*.63,0,0,r);
      flare.addColorStop(0,'#ffa14200');flare.addColorStop(1,'#ffa14299');
      g.save();g.globalAlpha=k;g.fillStyle=flare;g.fillRect(-r,-r,r*2,r*2);g.restore();
    }
    if(!fx.mobile || !fx.low) {
      const shade=g.createRadialGradient(0,0,r*.6,0,0,r);
      shade.addColorStop(0,'#00141b00');shade.addColorStop(.81,'#0955631b');
      shade.addColorStop(1,'#07192266');
      g.fillStyle=shade;g.fillRect(-r,-r,2*r,2*r);
    }
    g.restore();
  }

  function draw(self,players,fx) {
    const started=performance.now();
    const next=typeof liteDaylight==='function'?liteDaylight():null;
    if(light!==next) {
      light=next;cache.clear();colors.clear();
      offsetX=-5*(light?.sun[0]??-1.12);offsetZ=-5*(light?.sun[1]??.57);
      reach=.05+Math.max(14,1.6*Math.hypot(offsetX,offsetZ)+2);
    }
    const w=canvas.clientWidth,h=canvas.clientHeight;
    const k=Math.min(1,1024/w,600/h,Math.sqrt(pixelBudget/Math.max(1,w*h)));
    W=Math.max(1,Math.round(w*k)); H=Math.max(1,Math.round(h*k));
    if (canvas.width!==W || canvas.height!==H) { canvas.width=W; canvas.height=H; }
    atlas=playerSheet(fx.roam??roam);
    atlasReady=atlas.naturalWidth && atlas.complete!==false;
    const me=fx.view,held=atlas!==unarmed && self.hp>0 && (!fx.third || me.distance<6)
      && gear.naturalWidth && gear.complete!==false;
    const optic=atlas!==unarmed && sights[self.weapon] ? fx.optic : null;
    eye=me; f=(optic?optic.peripheral:fx.zoom)*H*.675*Math.min(1,Math.max(.62,W/H));
    S=Math.sin(me.yaw); C=Math.cos(me.yaw); U=Math.sin(me.pitch); V=Math.cos(me.pitch);
    muzzles.length=0;
    landscape(players,fx);
    if (held && optic?.amount>0 && optic.radius>0) sight(self,players,fx);
    else if (held && !(self.weapon===3 && self.ads>.88)) first(self,fx);
    // Change the internal drawing buffer only. HUD and input coordinates
    // stay at native CSS size while a slower browser finds a stable budget.
    cost+=.10*(Math.min(60,performance.now()-started)-cost);
    // A phone can miss frames even when rendering alone takes less than
    // 12 ms. Only go below the usual floor after sustained frame pressure.
    const strained=fx.mobile && fx.low;
    const recovering=fx.mobile && !fx.low && pixelBudget<normalFloor;
    slow=cost>(strained?8:12.5)?slow+1:Math.max(0,slow-1);
    fast=!strained && cost<(recovering?12:6.4)?fast+1:0;
    // At 15 FPS, waiting twelve frames at each budget can cost almost a
    // whole fight. Start from the actual framebuffer size on small screens.
    const overloaded=strained && cost>24;
    if(slow>=(overloaded?6:12)) {
      const floor=strained?78000:Math.min(pixelBudget,normalFloor);
      pixelBudget=Math.max(floor,overloaded?Math.min(pixelBudget,W*H)*.62:pixelBudget*.76);
      slow=fast=0;
    }
    if(fast>=(recovering?90:300)) {
      pixelBudget=Math.min(recovering?normalFloor:590000,pixelBudget*1.18);
      slow=fast=0;
    }
  }
  function basic(players,fx,me) {
    ground();
    solids ??= [...world.boxes.slice(0,world.boxes.length-world.outline.length),
      ...world.discs, ...world.floors].map(solid);
    const visible=[];
    for (const b of solids) {
      const dx=b.x-me.x,dz=b.z-me.z,forward=dx*S-dz*C;
      if (forward+b.r<0 || forward-b.r>440) continue;
      if (Math.abs(dx*C+dz*S)>Math.max(0,forward)*W/(2*f)+b.r*2+Math.abs(b.top-me.y)) continue;
      // Nearest surface keeps an opponent behind a wall hidden even on long faces.
      const du=Math.max(0,Math.abs(dx*b.c+dz*b.s)-b.w);
      const dv=Math.max(0,Math.abs(dz*b.c-dx*b.s)-b.d);
      b.dist=du*du+dv*dv;
      visible.push(b);
    }
    for (const [i,p] of players.entries()) {
      if (!p || p.respawn || p.away || (i===fx.id && (!fx.third || me.distance<6))) continue;
      const dx=p.x-me.x,dz=p.z-me.z;
      if (dx*S-dz*C<440) visible.push({dist:dx*dx+dz*dz,player:p,i});
    }
    meshes(fx,visible);
    visible.sort((a,b)=>b.dist-a.dist);
    for (const b of visible) {
      if (b.player) person(b.player,fx,b.i);
      else if (b.mesh) b.mesh.draw(b.item,me.x,me.y,me.z,fx,solidPanel);
      else prism(b);
    }
  }
  return {draw,ready,lost:()=>!!screen.isContextLost?.(),
    reset(){pixelBudget=baseBudget;cost=8;slow=fast=0;},
    dispose(){cache.clear();software=glass=lens=scratch=solids=null;}};
}
