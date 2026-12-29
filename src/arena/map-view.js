'use strict';

// Low-cost perspective view for browsers without WebGL. Extrude the same
// collision shapes used for tagging. No model download or GPU required.
function createMapView(canvas, world, walker) {
  const g = canvas.getContext('2d', {alpha: false});
  const solids = [...world.boxes, ...world.discs, ...world.floors].map(shape => {
    const [x,z,w,d=w,c=1,s=0] = shape;
    const corner = (u,v) => [x+c*u-s*v, z+s*u+c*v];
    const top = arenaBlockTop(walker, world, shape);
    const points = shape.length === 3
      ? Array.from({length: 8}, (_, i) => corner(w*Math.cos(i*Math.PI/4), w*Math.sin(i*Math.PI/4)))
      : [corner(-w,-d), corner(w,-d), corner(w,d), corner(-w,d)];
    return {x,z,w,d,c,s,top,points,r:Math.hypot(w,d),
      base: Math.min(.7, walker.floor(shape), top),
      hoop: shape.length===3 && x===361 && (z===363 || z===529),
      building: shape.length === 6 && Math.min(w,d) >= 8, step: shape.length === 7};
  });
  let W,H,f,S,C,U,V,eye;

  function project(x,y,z) {
    const dx=x-eye.x, dz=z-eye.z, dy=y-eye.y, forward=dx*S-dz*C;
    return [(C*dx+S*dz)*f, (forward*U-dy*V)*f, forward*V+dy*U];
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
    g.fillStyle=color; g.fill();
  }

  function ground() {
    const horizon=f*U/V;
    const sky=g.createLinearGradient(0,horizon-H*.65,0,horizon);
    sky.addColorStop(0,'#388ea8'); sky.addColorStop(1,'#fef6d3');
    g.fillStyle=sky; g.fillRect(-W/2,-H/2,W,H);
    // Two wrapping ridgelines above the skyline of the valley.
    for (const layer of [0,1]) {
      g.beginPath(); g.moveTo(-W/2,horizon);
      for (let x=-W/2;x<=W/2+18;x+=18) {
        const a=eye.yaw+Math.atan(x*V/f)+layer;
        g.lineTo(x,horizon-f*(.14-layer*.055+.04*Math.sin(6*a)+.018*Math.cos(23*a)));
      }
      g.lineTo(W/2,horizon);
      g.fillStyle=layer?'#93b6ac':'#b9cbbd'; g.fill();
    }
    const floor=g.createLinearGradient(0,horizon,0,horizon+H*.5);
    floor.addColorStop(0,'#95b7a2'); floor.addColorStop(1,'#587968');
    g.fillStyle=floor; g.fillRect(-W/2,horizon,W,H/2-horizon);
    const floorPoint=(x,z)=>project(x, Math.min(.7,eye.y-1), z);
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
      const sun=dx-dz>0;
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
            strip(sun?'#27565a':'#173b43',y,7,(k+.14)/bays,(k+.87)/bays);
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
      const board=(w,y,h,color)=>face(color, [[-w,y],[w,y],[w,y+h],[-w,y+h]]
        .map(([x,y])=>project(block.x+x,y,block.z)));
      board(5,12,6.5,'#23434c'); board(4.6,12.4,5.7,'#fff2c0');
      board(2.1,12.4,3.6,'#23434c'); board(1.7,12.4,3.2,'#fff2c0');
      board(1.7,12.3,.65,'#ff703e');
    }
  }

  function plate(x,y,w,h,r,color) {
    g.beginPath(); g.roundRect(x,y,w,h,r); g.fillStyle=color; g.fill();
  }
  function glow(x,y,r,color) {
    const light=g.createRadialGradient(x,y,0,x,y,r);
    light.addColorStop(0,'#fff'); light.addColorStop(.22,color); light.addColorStop(1,color+'00');
    g.fillStyle=light;g.fillRect(x-r,y-r,r*2,r*2);
  }

  function robot(other,fx) {
    const [x,y,d]=project(other.x,other.y-4,other.z);
    if (d<=.45) return;
    g.save();
    g.translate(x/d,y/d);g.scale(f/d,f/d);
    const stride=Math.min(1,Math.hypot(other.vx,other.vz)/22)*Math.sin(fx.now*.016);
    const orange=fx.hit>.3?'#fffddc':'#ff6b23', dark='#15283b', light='#fff1bf';
    g.fillStyle='#102a3355'; g.beginPath();g.ellipse(0,5.9,3,.55,0,0,7);g.fill();
    if (other.protection) {
      g.beginPath();g.ellipse(0,0,4.4,7,0,0,7);
      g.fillStyle='#46edff44';g.fill();g.strokeStyle='#ccffff';g.lineWidth=.18;g.stroke();
    }
    for (const s of [-1,1]) {
      const foot=s*(1+.36*stride),lift=Math.max(0,s*stride);
      plate(foot-.7,1,1.4,5-lift,.33,dark);
      plate(foot-.6,2,1.2,2.4-lift,.25,orange);
      plate(foot-.7,5.35-lift,1.4,.37,.08,light);
      plate(2*s-.62,-2.25,1.24,3.65+s*stride,.47,dark);
      plate(2*s-.82,-2.52,1.64,1.88,.48,orange);
    }
    plate(-1.62,-2.65,3.24,4.85,.7,dark);
    plate(-1.57,-2.48,3.14,3.45,.55,orange);
    plate(-.82,-1.65,1.64,.48,.14,light);
    plate(-1.89,-6,3.78,3.58,1.25,dark);
    plate(-1.72,-5.85,3.44,3.21,1.1,orange);
    plate(-1.48,-5.05,2.96,1.64,.69,dark);
    for(const s of [-1,1]) plate(s*.65-.2,-4.7,.4,.87,.2,'#cdffff');
    if (fx.enemyFire>0) glow(-2,-.4,fx.enemyFire*4,'#ff9034');
    g.restore();
  }

  function blaster(me,fx) {
    g.save();
    const recoil=fx.fire||0, reload=Math.sin(Math.PI*me.reload/45);
    const scale=Math.min(W/800,H/550);
    const run=Math.min(1, Math.hypot(me.vx,me.vz)/26);
    g.translate(0,H/2); g.scale(scale,scale);
    g.translate(122+run*5*Math.sin(fx.now*.01),-124+66*reload+run*4*Math.sin(fx.now*.02));
    g.rotate(.49+.16*recoil+.45*reload);
    g.translate(12*recoil,0);
    const dark='#0b212e', accent=me.ammo?'#c6fa56':'#ff9c4b';
    plate(74,24,126,93,12,dark);
    plate(0,-24,136,48,11,dark);
    plate(11,-23,8,46,2,accent);
    plate(28,-33,138,64,11,'#50a692');
    plate(49,-50,194,108,17,dark);
    plate(55,-46,169,81,13,'#cfdfd0');
    plate(66,-44,105,10,3,'#faffdf');
    plate(85,-62,71,24,5,dark);
    plate(96,-58,48,6,3,accent);
    plate(79,-24,120,42,8,'#22404e');
    for(let i=0;i<5;i++) plate(88+17*i,-16,10,25,2,i<me.ammo/4?accent:dark);
    plate(172,-39,53,77,10,'#38625f');
    plate(183,-31,40,60,8,dark);
    if(recoil>0) glow(0,0,68*recoil,'#c6ff46');
    g.restore();
  }

  function draw(me,other,fx) {
    const k=Math.min(1,1100/canvas.clientWidth,760/canvas.clientHeight);
    W=Math.max(1,Math.round(canvas.clientWidth*k)); H=Math.max(1,Math.round(canvas.clientHeight*k));
    if (canvas.width!==W || canvas.height!==H) { canvas.width=W; canvas.height=H; }
    eye=me; f=H*.675*Math.min(1,Math.max(.62,W/H));
    S=Math.sin(me.yaw); C=Math.cos(me.yaw); U=Math.sin(me.pitch); V=Math.cos(me.pitch);
    g.setTransform(1,0,0,1,W/2,H/2);
    ground();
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
    visible.sort((a,b)=>b.dist-a.dist);
    let rival=other && other.hp>0 && !other.respawn && (other.x-me.x)*S-(other.z-me.z)*C<440;
    const dist=rival ? (other.x-me.x)**2+(other.z-me.z)**2 : 0;
    for (const block of visible) {
      if (rival && block.dist<dist) {robot(other,fx);rival=false;}
      prism(block);
    }
    if (rival) robot(other,fx);
    if (me.hp>0) blaster(me,fx);
  }
  return {draw, dispose() { solids.length=0; }};
}
