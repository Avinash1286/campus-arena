'use strict';

// World-space objective beacons, visible player names and radar symbols.
function createArenaMarkers(canvas) {
  const g=canvas.getContext('2d');
  const {TEAM_NAMES,TEAM_COLORS}=ArenaRules;
  const color=side=>TEAM_COLORS[side] || '#fff4b9';
  const TAU=2*Math.PI;
  const circle=Array.from({length:45},(_,j)=>[Math.cos(j*TAU/44),Math.sin(j*TAU/44)]);
  const pingTone='#7feaff',cardinals=['N','NE','E','SE','S','SW','W','NW'];
  function locator(ctx,r) {
    ctx.beginPath();ctx.moveTo(0,-r);ctx.lineTo(r,0);ctx.lineTo(0,r);ctx.lineTo(-r,0);ctx.closePath();
    ctx.fillStyle='#071b23';ctx.fill();ctx.strokeStyle=pingTone;ctx.lineWidth=2.5;ctx.stroke();
    ctx.fillStyle=pingTone;ctx.fillRect(-r*.23,-r*.23,r*.46,r*.46);
  }
  function crate(ctx,kind) {
    ctx.fillStyle='#07161c';ctx.fillRect(-11,-10,22,20);
    if(kind==='shield') {
      ctx.fillStyle='#79ffce';ctx.fillRect(-8,-2.5,16,5);ctx.fillRect(-2.5,-8,5,16);
    } else {
      ctx.fillStyle='#ffc451';
      for(const x of [-8,-2,4])ctx.fillRect(x,-7,4,14);
    }
  }
  // The strip spans 160 degrees. Positive yaw turns east from north.
  // A mark outside it gets a left/right cue at the nearer edge.
  function bearing(canvas,yaw,marks=[],me) {
    const ctx=canvas.getContext('2d');
    ctx.setTransform(canvas.width/400,0,0,canvas.height/44,0,0);
    ctx.clearRect(0,0,400,44);
    const heading=(yaw*360/TAU%360+360)%360;
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='bold 22px monospace';
    for(let a=Math.ceil((heading-80)/5)*5;a<=heading+80;a+=5) {
      const x=200+(a-heading)*2.5,major=a%45===0;
      ctx.fillStyle=major?'#f7fff8':'#d7ececbb';
      const length=major?15:a%15===0?10:5;
      ctx.fillRect(Math.round(x)-1,42-length,2,length);
      if(major && Math.abs(x-200)>62 && x>17 && x<383) {
        ctx.fillText(cardinals[(a/45+8)%8],x,14);
      }
    }
    const side=cardinals[Math.round(heading/45)%8];
    const degree=String(Math.round(heading)%360).padStart(3,'0');
    ctx.fillStyle='#06181dee';ctx.fillRect(151,0,98,28);
    ctx.fillStyle='#c6fa56';ctx.fillText(side+' '+degree+'°',200,14);
    ctx.beginPath();ctx.moveTo(192,29);ctx.lineTo(208,29);ctx.lineTo(200,42);ctx.closePath();ctx.fill();
    for(const b of marks) {
      const dx=b.x-me.x,dz=b.z-me.z;
      if(dx*dx+dz*dz<.01)continue;
      const angle=Math.atan2(dx,-dz)-yaw;
      const delta=Math.atan2(Math.sin(angle),Math.cos(angle))*360/TAU;
      ctx.save();
      if(Math.abs(delta)<75) {
        ctx.translate(200+2.5*delta,35);locator(ctx,7);
      } else {
        const sign=Math.sign(delta);
        ctx.translate(200+sign*196,23);
        ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(-sign*15,-11);ctx.lineTo(-sign*15,11);
        ctx.closePath();ctx.fillStyle=pingTone;ctx.strokeStyle='#071b23';ctx.lineWidth=3;ctx.stroke();ctx.fill();
      }
      ctx.restore();
    }
  }
  function pin(ctx,x,y,label,tone,r) {
    ctx.fillStyle='#05141eef';ctx.strokeStyle=tone;ctx.lineWidth=2;
    ctx.beginPath();ctx.arc(x,y,r,0,TAU);ctx.fill();ctx.stroke();
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=tone;
    ctx.font='bold '+Math.round(r*1.18)+'px monospace';
    ctx.fillText(label,x,y+.5);
  }
  // Bounds use centre coordinates and half extents. At most three permanent
  // objectives need moving. Try the closest free edge before obscuring one.
  function free(boxes,x,y,w,h,start=0) {
    for(let i=start;i<boxes.length;i++) {
      const b=boxes[i];
      if(Math.abs(x-b.x)<w+b.w+2 && Math.abs(y-b.y)<h+b.h+2)return false;
    }
    return true;
  }
  function place(boxes,x,y,w,h,inside,strict=false) {
    if(strict && !inside(x,y))return null;
    const box={x,y,w,h};
    if(!free(boxes,x,y,w,h)) {
      let best=Infinity;
      function tryAt(a,b) {
        const cost=(a-x)**2+(b-y)**2;
        if(cost>=best || !inside(a,b) || !free(boxes,a,b,w,h))return;
        best=cost;box.x=a;box.y=b;
      }
      for(const b of boxes) {
        tryAt(x,b.y-b.h-h-2);tryAt(x,b.y+b.h+h+2);
        tryAt(b.x-b.w-w-2,y);tryAt(b.x+b.w+w+2,y);
      }
      if(strict && best===Infinity)return null;
    }
    boxes.push(box);
    return box;
  }
  function radar(ctx,me,markers,supplies=[],marks=[]) {
    const {zones=[],flags=[],badges=[]}=markers||{};
    if (!(zones.length || flags.length || badges.length || supplies.length || marks.length))return;
    // Keep the player arrow readable and separate distant pins that land on
    // the same point of the radar rim. A short stem retains the true bearing.
    const boxes=[{x:0,y:0,w:13,h:13}],pins=[];
    const inside=(x,y)=>x*x+y*y<=106*106;
    function pos(b,r,label,tone,icon) {
      const x=b.x-me.x,z=b.z-me.z,k=Math.min(1,106/Math.max(1,Math.hypot(x,z)));
      if(!r) {
        ctx.save();ctx.translate(x*k,z*k);ctx.rotate(me.yaw);
        ctx.fillStyle=color(b.team);ctx.fillRect(-6,-6,12,12);ctx.restore();return;
      }
      let p;
      // Moving a distant pin inward would make it look nearby. Spread
      // coincident bearings along the rim, retaining the distance limit.
      if(k<1) {
        const bearing=Math.atan2(z,x);
        for(let step=0;step<=16;step++) {
          const angle=bearing+(step%2?1:-1)*Math.ceil(step/2)*.08;
          const px=step?106*Math.cos(angle):x*k,py=step?106*Math.sin(angle):z*k;
          if(boxes.some(q=>Math.hypot(q.x-px,q.y-py)<q.w+r+2))continue;
          p={x:px,y:py,w:r+1,h:r+1};boxes.push(p);break;
        }
      }
      p??=place(boxes,x*k,z*k,r+1,r+1,inside);
      if(p.x!==x*k || p.y!==z*k) {
        ctx.strokeStyle=tone;ctx.lineWidth=2;ctx.beginPath();
        ctx.moveTo(x*k,z*k);ctx.lineTo(p.x,p.y);ctx.stroke();
      }
      pins.push({p,r,label,tone,icon});
    }
    // Anchor the middle post first so the outer two can spread to either side.
    const order=zones.length===3?[zones[1],zones[0],zones[2]]:zones;
    for(const b of order)pos(b,14,b.label[0],color(b.owner));
    for(const f of flags)pos(f,15,'⚑',color(f.team));
    for(const b of marks)pos(b,12,'',pingTone,'ping');
    for(const b of supplies) {
      // Cases are local landmarks. Reserve the rim for team directions.
      if((b.x-me.x)**2+(b.z-me.z)**2<=106**2)pos(b,11,'','#c5dfd4',b.kind);
    }
    for(const {p,r,label,tone,icon} of pins) {
      ctx.save();ctx.translate(p.x,p.y);ctx.rotate(me.yaw);
      if(icon==='ping')locator(ctx,r);
      else if(icon)crate(ctx,icon);
      else pin(ctx,0,0,label,tone,r);
      ctx.restore();
    }
    for(const b of badges)pos(b);
  }
  // Read actual control bounds only on resize. This includes the phone's
  // safe-area insets without duplicating the landscape CSS in the renderer.
  let layout;
  const chat=canvas.ownerDocument?.getElementById('localChat');
  // Replies and text entry can grow the chat upward without a viewport
  // resize. Re-measure on that change instead of reading layout each frame.
  if(chat && typeof ResizeObserver!=='undefined')
    new ResizeObserver(()=>{layout=undefined;}).observe(chat);
  function measure(W,H,teams,roaming) {
    const boxes=roaming?[]:[{x:0,y:0,w:14,h:14}];
    const find=id=>canvas.ownerDocument?.getElementById(id);
    const bounds=id=>find(id)?.getBoundingClientRect();
    const short=H<=520;
    let left=20-W/2;
    const right=(bounds('menu')?.right??W-20)-W/2;
    // The ammo and objective panels have zero-sized bounds in Free roam.
    const top=roaming?16-H/2:(bounds('objective')?.top??(short?56:88))+(short?22:26)-H/2;
    const bottom=roaming?H/2-16:Math.min(bounds('ammo')?.top??H,H-(short?68:92))-H/2-2;
    for(const id of ['radar','net','feed','compass','pad','fire','jump','aim','duck','toss','nextGun','hint',
      'duelScore','banner','menu','view','localChat']) {
      if(id==='localChat' && (!roaming || chat?.hidden))continue;
      const el=find(id);
      const rect=el?.getBoundingClientRect();
      if(!rect?.width || !rect.height)continue;
      if(id==='radar')left=rect.left-W/2;
      const w=rect.width/2,h=rect.height/2;
      boxes.push({x:rect.left+w-W/2,y:rect.top+h-H/2,w,h,el:id==='feed'||id==='hint'||id==='banner'?el:null});
    }
    return {W,H,boxes,left,right,top,bottom,teams,roaming,chatHidden:chat?.hidden};
  }
  // Cache text metrics by seat. A repeated nickname gets a seat suffix
  // that survives truncation, including on phone screens.
  const names=[];
  function nameplate(i,peers,compact) {
    const name=peers[i]?.name || 'Player '+(i+1);
    const duplicate=peers.some((peer,j)=>j!==i && peer?.name===name && (!peers[i]?.npc || peer.npc));
    const cached=names[i];
    if(cached && cached.name===name && cached.compact===compact && cached.duplicate===duplicate)return cached;
    const suffix=duplicate?' #'+(i+1):'';
    const limit=compact?90:126;
    let text=name+suffix,width=g.measureText(text).width;
    if(width>limit) {
      const chars=Array.from(name);
      do {
        chars.pop();
        text=chars.join('')+'…'+suffix;
        width=g.measureText(text).width;
      } while(width>limit && chars.length);
    }
    return names[i]={name,compact,duplicate,text,w:Math.ceil(width/2)+8};
  }
  // Trace to the actual eyes, not the empty space above a crouched player.
  function sight(walker,world,from,to) {
    const dx=to.x-from.x,dy=to.y-from.y,dz=to.z-from.z;
    const d=Math.hypot(dx,dy,dz);
    return d>.5 && ArenaMotion.trace(walker,world,from,[dx/d,dy/d,dz/d],d)>=d;
  }
  // Campus locals have their own names and clothing colours. Reuse the
  // projection and cover tests without adding peers to a network match.
  const roam={mode:'roam'};
  const accents=['#6cded0','#f4b77c','#a7bbff','#eda3d3','#bde38b','#f5db83','#80ceff'];
  function locals(me,players,fx,walker,world,quality='3d') {
    draw(me,players,fx,roam,players,quality,walker,world);
  }
  let visible=false;
  function draw(me,players,fx,match,peers,quality,walker,world) {
    const teams=!!match.teamScores,roaming=match===roam;
    const canSee=walker && world && !me.respawn && !me.away && me.hp!==0;
    if(!teams && !canSee) {
      if(visible) {
        g.setTransform(1,0,0,1,0,0);g.clearRect(0,0,canvas.width,canvas.height);visible=false;
      }
      return '';
    }
    const W=canvas.clientWidth,H=canvas.clientHeight;
    const ratio=Math.min(1.5,devicePixelRatio||1);
    if(canvas.width!==Math.round(W*ratio))canvas.width=Math.round(W*ratio);
    if(canvas.height!==Math.round(H*ratio))canvas.height=Math.round(H*ratio);
    g.setTransform(ratio,0,0,ratio,W*ratio/2,H*ratio/2);
    // Keep the overlay transparent until something actually draws. Even
    // team modes may have no visible tags, objectives or pings.
    if(visible)g.clearRect(-W/2,-H/2,W,H);
    visible=false;
    const {view,optic}=fx,lite=quality==='lite';
    const focal=H*(lite?.675:.6975)*Math.min(1,Math.max(lite?.62:.66,W/H));
    const unit=Math.min(W,H),cx=(optic?.x||0)*unit,cy=(optic?.y||0)*unit;
    const radius=(optic?.radius||0)*unit,square=optic?.square;
    // The solid housing extends beyond the clear opening. Reserve the rim
    // and the receiver below it so a label cannot sit on top of the gun.
    const outer=radius*(square?1.34:me.weapon===3?1.17:1.28);
    const stock=radius*(me.weapon===3?.42:.71);
    function boreDistance(dx,dy,r) {
      if(!square)return Math.hypot(dx,dy);
      const flat=r*(lite?.86:.868);
      return Math.min(dx,dy)>flat ? flat+Math.hypot(dx-flat,dy-flat) : Math.max(dx,dy);
    }
    function fits(through,x,y,w=0,h=0) {
      if(!optic)return true;
      const a=Math.abs(x-cx),b=Math.abs(y-cy);
      if(through)return boreDistance(a+w,b+h,radius)<=radius-1;
      if(y+h>=cy+radius && a-w<stock)return false;
      return boreDistance(Math.max(0,a-w),Math.max(0,b-h),outer)>=outer+1;
    }
    const c=Math.cos(view.yaw),s=Math.sin(view.yaw),u=Math.sin(view.pitch),v=Math.cos(view.pitch);
    const compact=H<=520 || W<=740;
    if(layout?.W!==W || layout.H!==H || layout.teams!==teams || layout.roaming!==roaming ||
        (roaming && layout.chatHidden!==chat?.hidden))
      layout=measure(W,H,teams,roaming);
    const boxes=layout.boxes.filter(b=>!b.el || b.el.firstChild);
    const badgeBoxes=[];
    function project(x,y,z,clamp=false,ringZoom=0) {
      const dx=x-view.x,dz=z-view.z,dy=y-view.y,along=s*dx-c*dz;
      const d=dy*u+along*v;
      if(d<=.5 && !clamp)return null;
      const a=(dx*c+dz*s)*focal/Math.max(.5,d);
      const b=(along*u-dy*v)*focal/Math.max(.5,d);
      if(ringZoom)return {x:a*ringZoom,y:b*ringZoom};
      const horizontal=W/2-42,vertical=H/2-(roaming?36:compact?81:112);
      if (d<=.5)return {x:(a>=0?1:-1)*horizontal,y:0,edge:true};
      let px=a*(fx.zoom??1),py=b*(fx.zoom??1),through=false;
      if(optic) {
        // Both views share the shot axis. The bore moves independently.
        // Invert the WebGL coating's small radial distortion near its edge.
        if(!lite)for(let i=0;i<2;i++) {
          const r=boreDistance(Math.abs(px-cx),Math.abs(py-cy),radius)/radius;
          if(r>=1)break;
          const scale=fx.zoom/(1-.0185*r**4);
          px=a*scale;py=b*scale;
        }
        // WebGL starts the raise with a dark reflection over the image.
        through=(lite || optic.amount*4.6>=.5) && fits(true,px,py);
        if(!through) {
          px=a*optic.peripheral;py=b*optic.peripheral;
          if(!fits(false,px,py))return null;
        }
      }
      const k=Math.max(1,Math.abs(px)/horizontal,Math.abs(py)/Math.max(vertical,40));
      if(k>1.4 && !clamp)return null;
      return {x:clamp?px/k:px,y:clamp?py/k:py,edge:k>1,through};
    }
    function label(b,dy,name,tone,stick,r) {
      const screen=project(b.x,b.y+dy,b.z,stick);
      if(!screen)return;
      let {x,y}=screen;
      if (!stick && screen.edge) return;
      const dist=Math.hypot(b.x-me.x,b.z-me.z);
      const distance=stick && dist>24 && !compact && fits(screen.through,x,y+7.5,21,r+8.5);
      const w=distance?21:r+1,h=r+1+(distance?7.5:0);
      // A pile of badges should read as a single pickup. Only a badge
      // that actually fits in the view can hide the others.
      if(!stick && !free(badgeBoxes,x,y,w,h))return;
      const left=layout.left+w,right=layout.right-w,top=layout.top+h,bottom=layout.bottom-h;
      const center=Math.max(top,Math.min(bottom,y+h-r-1));
      const box=place(boxes,Math.max(left,Math.min(right,x)),center,w,h,
        (a,b)=>a>=left && a<=right && b>=top && b<=bottom && fits(screen.through,a,b,w,h),!!optic);
      if(!box)return;
      if(!stick)badgeBoxes.push({x,y,w,h});
      visible=true;
      x=box.x;y=box.y-h+r+1;
      g.save();
      g.translate(x,y);
      g.globalAlpha=dist<12 && Math.abs(x)+Math.abs(y)<50?.32:.97;
      if(!name)locator(g,r);
      else pin(g,0,0,name,tone,r);
      if (distance) {
        const text=Math.round(.16*dist)+' m';
        g.fillStyle='#061419d6';g.fillRect(-21,r+1,42,15);
        g.textAlign='center';g.textBaseline='middle';g.font='bold 11px monospace';g.fillStyle='#fff';
        g.fillText(text,0,r+9);
      }
      g.restore();
    }
    // A segment can cross the entire sight even when both endpoints lie
    // outside it. Project the full ring into each clipped view separately.
    function ring(b,through=false) {
      visible=true;
      let zoom=0;
      if(optic) {
        g.save();
        zoom=through?fx.zoom:optic.peripheral;
        const r=through?radius:outer;
        g.beginPath();
        if(!through)g.rect(-W/2,-H/2,W,H);
        if(square) {
          if(g.roundRect)g.roundRect(cx-r,cy-r,2*r,2*r,r*.14);
          else g.rect(cx-r,cy-r,2*r,2*r);
        } else {
          g.moveTo(cx+r,cy);g.arc(cx,cy,r,0,TAU);
        }
        g.clip('evenodd');
        if(!through) {
          g.beginPath();g.rect(-W/2,-H/2,W,H);
          g.rect(cx-stock,cy+radius,2*stock,H);g.clip('evenodd');
        }
      }
      g.strokeStyle=color(b.owner);g.lineWidth=2.5;g.beginPath();
      let started=false;
      for(let j=0;j<circle.length;j++) {
        const point=circle[j],q=project(b.x+point[0]*b.radius,b.y+.35,b.z+point[1]*b.radius,false,zoom);
        if(!q) {started=false;continue;}
        if(started)g.lineTo(q.x,q.y);
        else g.moveTo(q.x,q.y);
        started=true;
      }
      g.stroke();
      if(optic)g.restore();
    }
    const {zones=[],flags=[],badges=[],next}=teams?match.objectives:{};
    const time=ms=>Math.max(0,Math.ceil(ms/60))+'s';
    let status=teams?TEAM_NAMES[me.team]+' team':'';
    if(match.mode==='posts')status='Claim the three posts';
    if(match.mode==='shift')status='Zone moves in '+time(next-match.tick);
    if(match.mode==='collect')status='Collect '+TEAM_NAMES[1-me.team]+' badges';
    for(const b of zones) {
      const within=!me.respawn && Math.abs(me.y-10+3.25*(me.crouch||0)-b.y)<5.6 &&
        Math.hypot(me.x-b.x,me.z-b.z)<=b.radius;
      if(within) {
        const action=b.contested?'Contested':b.claim===me.team && b.progress>0 && match.mode==='posts'?
          'Capturing '+Math.floor(b.progress/1.2)+'%':b.owner===me.team?'Holding':'Capturing';
        status=action+' · '+b.label+(next?' · '+time(next-match.tick):'');
      }
      if(lite) {
        ring(b);
        if(optic)ring(b,true);
      }
      if (!within) label(b,12,b.label[0],color(b.owner),true,compact?10:13);
    }
    for(const team of [1-me.team,me.team])for(const b of badges) {
      if(b.team!==team || Math.hypot(b.x-me.x,b.z-me.z)>180)continue;
      label(b,3.4+Math.sin(fx.elapsed*.004)*.39,b.team===me.team?'−':'+',color(b.team),false,10);
    }
    for(const b of flags) {
      if (b.carrier===fx.id) continue;
      if (b.carrier!==-1 && players[b.carrier]) {
        label(players[b.carrier],3.96,'⚑',color(b.team),true,13);
      } else label(b,10,'⚑',color(b.team),true,14);
    }
    if (flags.length) {
      const own=flags[me.team],enemy=flags[1-me.team];
      status=enemy.carrier===fx.id?(own.home?'Return to your flag':'Recover your own flag'):
        !own.home ? 'Recover your flag' : enemy.carrier!==-1?'Escort the flag':'Take the '+TEAM_NAMES[1-me.team]+' flag';
    }
    if(teams)for(const b of fx.marks||[])label(b,2.3,'',pingTone,true,compact?8:11);
    if(me.away || me.respawn || me.hp===0)return status;
    const tags=[];
    for(const [i,p] of players.entries()) {
      if(i===fx.id || !p || p.away || p.respawn || p.hp===0 || peers[i]?.connected===false)continue;
      if(roaming && (!p.npc || !p.name))continue;
      const ally=teams && p.team===me.team;
      // Fade by walking distance so switching cameras doesn't change who
      // can be identified. Only label locals within about twenty metres.
      const from=roaming?me:view,dx=p.x-from.x,dy=p.y-from.y,dz=p.z-from.z;
      // Distant enemies cannot receive a label even if visible in a scope.
      // Distant allies can still have a direction arrow.
      const max=roaming?125:optic?340:220;
      if(!ally && dx*dx+dy*dy+dz*dz>max*max)continue;
      const screen=project(p.x,p.y+(roaming?1.55:2.33),p.z);
      if(!screen || screen.edge)continue;
      const d=Math.hypot(dx,dy,dz);
      const range=roaming?125:screen.through?340:220;
      // The shoulder camera and the player's eyes must both clear cover.
      // A teammate behind a wall keeps only the familiar navigation arrow.
      const head=project(p.x,p.y,p.z);
      const show=canSee && d<range && head && head.through===screen.through &&
        sight(walker,world,view,p) && (!(view.distance || fx.third) || sight(walker,world,me,p));
      if(!ally && !show)continue;
      const tone=roaming?p.color||accents[(i-1)%accents.length]:fx.colors?.[i]||color(p.team);
      tags.push({i,screen,show,ally,d,range,tone,talking:roaming && p.talking});
    }
    if(!tags.length)return status;
    // Give the speaker first choice, then resolve overlaps front to back.
    tags.sort((a,b)=>Number(!!b.talking)-Number(!!a.talking) || a.d-b.d);
    g.save();
    g.font='bold '+(compact?11:13)+'px sans-serif';
    g.textAlign='center';g.textBaseline='middle';
    const h=compact?9:10;
    for(const {i,screen,show,ally,d,range,tone,talking} of tags) {
      const x=screen.x,y=!roaming && Math.abs(x)<22 && Math.abs(screen.y)<16?-16:screen.y;
      const alpha=Math.min(1,(range-d)/(range*.2));
      if(!roaming) {
        if(!fits(screen.through,x,y-3.5,7,4) || !free(boxes,x,y-3.5,7,4,1))continue;
        visible=true;
        g.globalAlpha=ally?1:alpha;
        boxes.push({x,y:y-3.5,w:7,h:4});
        g.fillStyle=tone;g.strokeStyle='#07151d';g.lineWidth=2;
        g.beginPath();g.moveTo(x-6,y-7);g.lineTo(x+6,y-7);g.lineTo(x,y);g.closePath();g.stroke();g.fill();
      }
      if(!show)continue;
      const plate=nameplate(i,peers,compact),w=plate.w+(talking?7:roaming?3:0);
      const cx=Math.min(layout.right-w,Math.max(layout.left+w,x));
      // Lift the plate just enough to keep the reticle clear at long range.
      let cy=y-(roaming?5:10)-h;
      if(!roaming && cy<h && Math.abs(cx)<w+16)cy=Math.min(cy,-h-16);
      if(cy-h<layout.top || cy+h>layout.bottom || Math.abs(cx-x)>w-6 ||
         !fits(screen.through,cx,cy,w,h) || !free(boxes,cx,cy,w,h))continue;
      boxes.push({x:cx,y:cy,w,h});
      visible=true;
      g.globalAlpha=alpha;
      g.fillStyle='#05151eee';
      g.beginPath();
      if(g.roundRect)g.roundRect(cx-w,cy-h,w*2,h*2,roaming?h:5);
      else g.rect(cx-w,cy-h,w*2,h*2);
      g.fill();
      g.fillStyle=tone;
      if(talking) {
        // Sound bars distinguish the speaker without relying on colour.
        g.fillRect(cx-w+7,cy-3,2,6);
        g.fillRect(cx-w+11,cy-5,2,10);
        g.fillRect(cx-w+15,cy-2,2,4);
      } else if(roaming) {
        g.beginPath();g.arc(cx-w+7,cy,2.5,0,TAU);g.fill();
      } else g.fillRect(cx-w+3,cy-h+4,2,h*2-8);
      g.fillStyle='#fff';g.fillText(plate.text,cx+(talking?7:roaming?3:1.5),cy+.5);
    }
    g.restore();
    return status;
  }
  return {draw,radar,bearing,locals};
}
