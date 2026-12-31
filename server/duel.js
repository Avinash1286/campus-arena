'use strict';

// The same rules run in Node, the Worker and offline practice. In an online
// match only the server can apply hits, change weapons or award a point.
const ArenaGame = (() => {
  const node=typeof module!=='undefined';
  const spawning=node ? require('../src/arena/spawns.js') : ArenaSpawns;
  const rules=node ? require('../src/arena/rules.js') : ArenaRules;
  const motion=node ? require('../src/arena/movement.js') : ArenaMotion;
  const walkerFactory=node ? require('../src/walk/core.js').makeWalker : makeWalker;
  const {stepMove,feet,trace,intersect,camera,direction,pointAt,TICK_RATE,clamp,GRAVITY}=motion;
  const GOAL=rules.find().goal, ROUND=180*TICK_RATE, RESPAWN=3*TICK_RATE, PROTECT=2*TICK_RATE;
  // The pose a player actually saw includes interpolation delay in addition
  // to both network legs. Limit rewind to 350 ms even on a stalled link.
  const REWIND=Math.round(.35*TICK_RATE), MAX_PLAYERS=8, MAX_TRAVEL=1400;
  const WEAPONS=[
    {name:'Kestrel',kind:'Carbine',key:'carbine',mag:24,damage:21,critical:25,interval:7,reload:86,range:420,
     speed:2380,spread:.0045,zoom:1.5,kick:1,pellets:1},
    {name:'Swift',kind:'SMG',key:'compact',mag:32,damage:17,critical:23,interval:4,reload:69,range:145,
     speed:1950,spread:.018,zoom:1.25,kick:.62,pellets:1},
    {name:'Breaker',kind:'Pump',key:'scatter',mag:6,damage:14,critical:17,interval:49,reload:122,range:70,
     speed:1720,spread:.085,zoom:1.18,kick:2.5,pellets:10},
    {name:'Lynx',kind:'Marksman',key:'scout',mag:8,damage:74,critical:112,interval:42,reload:112,range:900,
     speed:3140,spread:.015,zoom:6,kick:2.1,pellets:1},
    {name:'Finch',kind:'Pistol',key:'sidearm',mag:12,damage:33,critical:50,interval:13,reload:58,range:160,
     speed:1960,spread:.009,zoom:1.3,kick:.91,pellets:1},
    {name:'Bison',kind:'LMG',key:'heavy',mag:65,damage:18,critical:26,interval:6,reload:186,range:520,
     speed:2610,spread:.012,zoom:2,kick:1.09,pellets:1}
  ];
  const layouts=new WeakMap();
  function layout(world) {
    if (layouts.has(world)) return layouts.get(world);
    const walker=walkerFactory(world);
    const [cx, , cz]=world.places?.find(p=>p.name==='Basketball court')?.anchor || [361,0,447];
    const pads=[[0,40],[0,-40],[40,0],[-40,0],[32,24],[-32,-24],[32,-24],[-32,24],
      [54,58],[-40,61],[-39,-62],[54,-58],[0,66],[0,-66],[58,0],[-42,0],
      [65,33],[-38,-34],[36,-65],[32,65]].map(([x,z])=>[cx+x,cz+z]);
    const valid=pads.filter(([x,z],i)=>i<8 || walker.clear([x,z])>1);
    const split=valid.length;
    for (const [x,z] of [[0,47],[20,52],[-22,52],[34,46]]) {
      for (const sign of [1,-1]) valid.push([cx+x,cz+sign*z]);
    }
    const data={walker,cx,cz,pads:valid,split};
    // These paired ground sites stay off opening lanes and capture points.
    data.supplies=[];
    for (const [kind,u,v] of [['shield',24,-15],['ammo',29,1],['shield',37,77],['ammo',45,-67]]) {
      for (const side of [-1,1]) {
        const x=cx+side*u,z=cz+side*v;
        if(walker.clearAtLeast([x,z],2.4))data.supplies.push({id:data.supplies.length,x,y:walker.floor([x,z]),z,kind});
      }
    }
    data.spawns=spawning.prepare(data,world);
    layouts.set(world,data);
    return data;
  }
  function freshArms(weapon=0) {
    if (!Number.isInteger(weapon) || !WEAPONS[weapon]) weapon=0;
    return {weapon,mags:WEAPONS.map(w=>w.mag),ammo:WEAPONS[weapon].mag,cooldown:0,reload:0,
      equip:0,shots:0,heat:0,ads:0};
  }
  // This function also drives speculative muzzle effects. It cannot cause damage.
  function stepWeapon(p,input) {
    if (p.protection) p.protection--;
    if (p.cooldown) p.cooldown--;
    if (p.equip) p.equip--;
    p.heat=Math.max(0,p.heat-.043);
    p.ads=clamp(p.ads+(input?.aim===true && !p.equip && !p.reload ? .15 : -.18),0,1);
    if (p.reload && --p.reload===0) p.ammo=WEAPONS[p.weapon].mag;
    const slot=input?.weapon;
    if (Number.isInteger(slot) && slot>=0 && slot<WEAPONS.length && slot!==p.weapon) {
      p.mags[p.weapon]=p.ammo;
      p.weapon=slot; p.ammo=p.mags[slot]; p.equip=16;
      p.reload=0;p.heat=0;p.ads=0;
    }
    const gun=WEAPONS[p.weapon];
    if (!p.equip && !p.reload && (!p.ammo || (input?.reload===true && p.ammo<gun.mag))) {
      p.reload=gun.reload;
    }
    if (input?.fire!==true || p.cooldown || p.equip || p.reload || p.ammo<=0) return false;
    p.shots++;p.protection=0;
    p.cooldown=gun.interval;
    p.heat=Math.min(1.2,p.heat+.44);
    if (--p.ammo===0) p.reload=gun.reload;
    return true;
  }

  function closest(world,origin,dir,targets,exclude,reach=MAX_TRAVEL,team=-1,previous=null,ticksPerUnit=0) {
    let distance=reach, id=-1,critical=false;
    // Most short flight segments are nowhere near another player. Reject
    // only when the whole stride is outside the expanded segment bounds.
    const radius=Math.max(.887,world.radius*.74);
    const dx=dir[0]*reach,dz=dir[2]*reach;
    const x0=origin.x+Math.min(0,dx)-radius,x1=origin.x+Math.max(0,dx)+radius;
    const z0=origin.z+Math.min(0,dz)-radius,z1=origin.z+Math.max(0,dz)+radius;
    for (let j=0;j<targets.length;j++) {
      const t=targets[j];
      if (j===exclude || !t || (team>=0 && t.team===team) || t.away || t.respawn || t.protection || t.hp===0) continue;
      // Sweep a travelling round in the player's frame. The relative ray
      // stays unnormalized so its parameter is still world travel distance.
      const start=previous?.[j];
      const p=start && !start.protection && !start.respawn && !start.away ? start : t;
      if ((p.x<x0 && t.x<x0) || (p.x>x1 && t.x>x1) ||
          (p.z<z0 && t.z<z0) || (p.z>z1 && t.z>z1)) continue;
      const ray=p===t ? dir : [dir[0]-(t.x-p.x)*ticksPerUnit,
        dir[1]-(t.y-p.y)*ticksPerUnit,dir[2]-(t.z-p.z)*ticksPerUnit];
      const torso=[p.x,p.z,world.radius*.74],base=feet(p,world);
      // While crouching the shoulders move independently of the feet.
      // A body hit must enter both the upper and lower capped volumes.
      let body;
      if(p.crouch!==t.crouch) {
        const low=[ray[0],dir[1]-(feet(t,world)-base)*ticksPerUnit,ray[2]];
        body=Math.max(intersect(origin,ray,torso,p.y-.71,-Infinity),
          intersect(origin,low,torso,Infinity,base));
      } else body=intersect(origin,ray,torso,p.y-.71,base);
      const head=intersect(origin,ray,[p.x,p.z,.887],p.y+.948,p.y-.71);
      const near=Math.min(body,head);
      if (near<distance) {id=j;distance=near;critical=head<body;}
    }
    const barrier=trace(layout(world).walker,world,origin,dir,distance);
    if (barrier<distance) {id=-1;distance=barrier;}
    return {id,distance,critical:id>=0 && critical,point:pointAt(origin,dir,distance)};
  }
  // A shoulder camera converges on the reticle. The second test always originates
  // at the player's eye, so moving the camera around cover never bypasses a wall.
  function sight(world,p,third,targets,id) {
    const dir=direction(p.yaw,p.pitch);
    if (!third) return dir;
    const view=camera(layout(world).walker,world,p,true);
    if (!view.distance) return dir;
    const hit=closest(world,view,dir,targets,id,MAX_TRAVEL,p.team);
    // A point under the reticle may be in front of the eyes even before
    // the full diagonal camera offset has been travelled. Converge on a
    // close player, but do not let the shoulder camera shoot backwards.
    const target=targets[hit.id];
    const blocked=hit.id<0 ? hit.distance<=view.distance+1 :
      (target.x-p.x)*dir[0]+(target.z-p.z)*dir[2]<=0;
    const end=blocked ? pointAt(view,dir,view.distance+8) : hit.point;
    const offset=[end.x-p.x,end.y-p.y,end.z-p.z];
    const len=Math.hypot(...offset);
    return len>0 ? offset.map(v=>v/len) : dir;
  }
  function shotRay(p,axis,k) {
    const gun=WEAPONS[p.weapon];
    const aim=1-p.ads*(p.weapon===2 ? .22 : .92);
    const cone=gun.spread*aim*(p.grounded ? 1-.24*p.crouch : 1.75);
    const phi=p.shots*2.239+k*2.399963;
    const radius=cone*(gun.pellets>1 ? Math.sqrt(k/(gun.pellets-1)) : .25+.7*p.heat);
    const dx=Math.cos(phi)*radius,dy=Math.sin(phi)*radius;
    // Build an orthogonal basis around the actual line of fire. Using
    // world-up here would flatten the cone when looking up or down.
    const h=Math.hypot(axis[0],axis[2]);
    const rightX=h>1e-6 ? -axis[2]/h : Math.cos(p.yaw);
    const rightZ=h>1e-6 ? axis[0]/h : Math.sin(p.yaw);
    const x=axis[0]+rightX*dx-rightZ*axis[1]*dy;
    const y=axis[1]+h*dy;
    const z=axis[2]+rightZ*dx+rightX*axis[1]*dy;
    const len=Math.hypot(x,y,z);
    return [x/len,y/len,z/len];
  }

  const FRAG_RADIUS=.55, FRAG_FUSE=Math.round(TICK_RATE*2.2), FRAG_REACH=34;
  function surfaceNormal(g,block,radius=FRAG_RADIUS) {
    if (!block || g.y>=block.top+radius-.0001) return [0,1,0];
    if (g.y<=block.bottom-radius+.0001) return [0,-1,0];
    const [x,z,w,d,c,s]=block.shape,dx=g.x-x,dz=g.z-z;
    if (d===undefined) {
      const r=Math.hypot(dx,dz)||1;
      return [dx/r,0,dz/r];
    }
    // Transform back from the closest side of the oriented obstacle.
    const u=dx*c+dz*s,v=dz*c-dx*s;
    return Math.abs(u)-w>Math.abs(v)-d ? [c*Math.sign(u),0,s*Math.sign(u)] :
      [-s*Math.sign(v),0,c*Math.sign(v)];
  }
  // Sweep a sphere, consume just the time to contact, and integrate the
  // remaining fraction of the tick in the reflected direction. The last
  // few shallow rebounds turn into rolling friction before the fuse ends.
  function stepGrenade(walker,world,g) {
    let remaining=1/TICK_RATE;
    const face={};
    for (let n=0;n<4 && remaining>.00001;n++) {
      const mid=g.vy-GRAVITY*remaining*.5, speed=Math.hypot(g.vx,mid,g.vz);
      if (speed<.000001) break;
      const v=[g.vx/speed,mid/speed,g.vz/speed],full=speed*remaining;
      const dist=trace(walker,world,g,v,full,FRAG_RADIUS,face);
      g.x+=dist*v[0];g.y+=dist*v[1];g.z+=dist*v[2];
      g.vy-=GRAVITY*dist/speed;
      if (dist>=full) break;
      remaining-=dist/speed;
      const [nx,ny,nz]=surfaceNormal(g,face.block);
      g.x+=nx*.002;g.y+=ny*.002;g.z+=nz*.002;
      const vn=g.vx*nx+g.vy*ny+g.vz*nz;
      if (vn>=0) continue;
      const rolling=ny>0 && vn>-6;
      const drag=rolling ? .96 : .72,impulse=(rolling ? drag : drag+.43)*vn;
      g.vx=g.vx*drag-impulse*nx;
      g.vy=g.vy*drag-impulse*ny;
      g.vz=g.vz*drag-impulse*nz;
      if (!rolling && vn<-5) g.bounces++;
      if (rolling) {
        if (Math.hypot(g.vx,g.vz)<.85) g.vx=g.vz=0;
        // Carry horizontal motion to the next edge without penetrating
        // adjacent walls. Resume falling on the next fixed step.
        const horizontal=Math.hypot(g.vx,g.vz);
        if (horizontal) {
          const ray=[g.vx/horizontal,0,g.vz/horizontal];
          const slide=trace(walker,world,g,ray,horizontal*remaining,FRAG_RADIUS);
          g.x+=slide*ray[0];g.z+=slide*ray[2];
        }
        break;
      }
    }
    g.fuse--;
  }
  function splash(walker,world,g,p) {
    const dx=p.x-g.x,dz=p.z-g.z,leg=feet(p,world),span=p.y-leg;
    const dist=Math.hypot(dx,clamp(g.y,leg+1,p.y)-g.y,dz);
    if (dist>=FRAG_REACH) return 0;
    // Sample three heights. Low cover can intercept part of a blast,
    // while a solid wall between the burst and all three blocks it.
    let visible=0;
    for (const h of [.2,.59,.94]) {
      const dy=leg+span*h-g.y,len=Math.hypot(dx,dy,dz);
      if (len<.01 || trace(walker,world,g,[dx/len,dy/len,dz/len],len)>=len) visible++;
    }
    return Math.round(132*clamp((FRAG_REACH-dist)/(FRAG_REACH-4),0,1)*visible/3);
  }

  // Hunt covers the entire connected campus instead of one objective area.
  // Sample a different set of validated walkable cells on each run. Greedy
  // spacing keeps patrols apart without always choosing the same four corners.
  function huntArea(map,world,seed) {
    const {pads,walker,spawns:{base,plan}}=map;
    if(!plan || plan.sites.length<MAX_PLAYERS)return null;
    let state=seed>>>0;
    const random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
    const focus={x:plan.x0+plan.width*plan.step/2,z:plan.z0+plan.height*plan.step/2};
    const pool=[],size=Math.min(320,plan.sites.length);
    for(let i=0;i<size;i++) {
      const pad=base+Math.floor((i+random())*plan.sites.length/size);
      const [x,z]=pads[pad];
      pool.push({x,z,pad,gap:Infinity});
    }
    const starts=[],supplies=[];
    function take(q) {
      for(const other of pool) {
        other.gap=Math.min(other.gap,(q.x-other.x)**2+(q.z-other.z)**2);
      }
    }
    function sees(observer,t) {
      const {p}=observer;
      function visible(from) {
        return spawning.exposed(walker,world,from,t.x,t.y,t.z,false) ||
          spawning.exposed(walker,world,from,t.x,t.y,t.z,true);
      }
      if(visible(p))return true;
      // Check the crown and shoulders from the raised camera too. A
      // head can otherwise clear a hedge even when both eyes are hidden.
      const view=observer.view??=camera(walker,world,p,true);
      return view.distance>.1 && visible(view);
    }
    let player;
    for(let i=0;i<MAX_PLAYERS;i++) {
      for(const q of pool)q.rank=Math.min(260**2,q.gap)*(.8+.2*random());
      pool.sort((a,b)=>b.rank-a.rank);
      const pick=pool.find(q=>{
        if(q.gap<80**2 || q.exposed)return false;
        q.y=walker.floor([q.x,q.z])+world.eye;
        q.pitch=0;
        q.yaw=spawning.exitYaw(map,q,focus);
        if(!player)return true;
        q.exposed=sees(player,q) || sees({p:q},player.p);
        return !q.exposed;
      });
      // A custom tiny map may have no cover. Keep its normal formation.
      if(!pick)return null;
      if(!player)player={p:pick};
      starts.push(pick.pad);
      take(pick);
    }
    // Scatter recharge sites between patrols on the same reachable grid.
    for(let id=0;id<MAX_PLAYERS;id++) {
      const q=pool.reduce((a,b)=>a.gap>b.gap?a:b);
      if(q.gap<16**2)break;
      const {x,z}=q;
      supplies.push({id,x,z,y:walker.floor([x,z]),kind:id%2?'ammo':'shield'});
      take(q);
    }
    return {...focus,starts,supplies,goals:[]};
  }

  function createDuel(world,saved=null,roster=[0,1],format='solo',starters=[],seed=0,options={}) {
    // Only the local practice channel opts into this variation. Room inputs
    // cannot change the match rules or assign themselves to a specific team.
    const hunt=saved?.hunt===true || options.hunt===true;
    const mode=hunt ? 'teams' : rules.find(saved?.mode??format).key;
    const teams=rules.team(mode);
    const map=layout(world),{walker,cx,cz,pads}=map;
    seed=saved?.seed ?? seed;
    if(hunt)roster=Array.from({length:MAX_PLAYERS},(_,id)=>id);
    const area=hunt ? huntArea(map,world,seed) : spawning.roundArea(map,mode,seed,saved);
    const cases=area?.supplies??map.supplies;
    const pad=saved ? saved.pad.slice() : spawning.opening(map,roster,teams,seed,area);
    // Count opening seats too, so early respawns avoid every starting spot.
    const recent=saved?.recent?.slice() ?? (!saved && area ? roster.map(i=>[pad[i],0,i]) : []);
    function spawn(i,old) {
      const [x,z]=pads[pad[i]];
      const team=hunt ? (i===0?0:1) : teams ? old?.team ?? (roster.indexOf(i)%2) : -1;
      return {team,points:old?.points || 0,x,z,y:walker.floor([x,z])+world.eye,
        yaw:Math.atan2((area?.x??cx)-x,z-(area?.z??cz)),pitch:0,
        vx:0,vz:0,vy:0,grounded:true,grace:5,crouch:0,sprint:false,jumpHeld:false,slide:0,duckHeld:false,
        hp:100,grenades:1,respawn:0,protection:old ? PROTECT : 0,away:false,
        score:old?.score || 0,deaths:old?.deaths || 0,hits:old?.hits || 0,
        ...freshArms(old?.weapon ?? starters[i]),shots:old?.shots || 0};
    }
    const players=saved ? saved.players.map(p=>p && {grenades:1,...p,mags:[...p.mags]}) :
      pad.map((_,i)=>roster.includes(i) ? spawn(i) : null);
    if(!saved && area) {
      // Face an open route into the area. A start should never aim for
      // an opponent, even when there are only two players in the match.
      for(const i of roster)players[i].yaw=spawning.exitYaw(map,players[i],area);
    } else if(!saved && teams) {
      for (const p of players) if(p) p.yaw=p.team===0 ? 0 : Math.PI;
    } else if(!saved && roster.length===2) {
      for (const id of roster) {
        const p=players[id],other=players[roster[0]===id?roster[1]:roster[0]];
        p.yaw=Math.atan2(other.x-p.x,p.z-other.z);
      }
    }
    const goals=rules.objectives(mode,players,map,saved,TICK_RATE,area);
    let tick=saved?.tick || 0, winner=saved?.winner ?? null, eventId=saved?.eventId || 0;
    let events=saved?.events || [],feed=saved?.feed || [];
    let grenades=(saved?.grenades||[]).map(g=>({...g})),blasts=saved?.blasts?.slice()||[];
    function throwFrom(id,aim={}) {
      const p=players[id];
      if (winner!==null || !p || !p.hp || p.away || p.respawn || !p.grenades ||
          (aim.life!==undefined && aim.life!==p.deaths)) return false;
      const yaw=Number.isFinite(aim.yaw)?motion.wrap(aim.yaw):p.yaw;
      const pitch=Number.isFinite(aim.pitch)?clamp(aim.pitch,-1.32,1.32):p.pitch;
      const axis=sight(world,{...p,yaw,pitch},aim.third===true,players,id);
      const tilt=Math.asin(clamp(axis[1],-1,1));
      const [x,y,z]=direction(Math.atan2(axis[0],-axis[2]),Math.min(tilt+.183,1.48));
      p.grenades=0;
      p.protection=0;
      grenades.push({id:++eventId,by:id,x:p.x,y:p.y,z:p.z,vx:x*90+p.vx,vy:y*90+p.vy,vz:z*90+p.vz,
        fuse:FRAG_FUSE,bounces:0});
      return true;
    }
    function explosives(hits) {
      if (blasts.length && tick-blasts[0].at>72) blasts=blasts.filter(b=>tick-b.at<=72);
      if (!grenades.length) return;
      for (const g of grenades) {
        stepGrenade(walker,world,g);
        if (g.fuse>0) continue;
        const event={id:g.id,at:tick,by:g.by,gun:WEAPONS.length,critical:false,x:g.x,y:g.y,z:g.z,hits:[]};
        blasts.push(event);
        for (let target=0;target<players.length;target++) {
          const p=players[target];
          if (!p || !p.hp || p.respawn || p.protection || p.away ||
              (teams && target!==g.by && players[g.by].team===p.team)) continue;
          const amount=splash(walker,world,g,p);
          if (amount) hits.push({i:g.by,target,amount,event});
        }
      }
      grenades=grenades.filter(g=>g.fuse>0);
    }
    // The static cases come from the map. Only availability, collector
    // and amount travel over the wire. A case is awarded once per cycle.
    const supplies=cases.map((_,i)=>saved?.supplies?.[i] || [0,-1,0]);
    function pickups() {
      for (const s of cases) {
        if(tick<supplies[s.id][0])continue;
        const shield=s.kind==='shield';
        let best=5.3**2,id=-1;
        for(let i=0;i<players.length;i++) {
          const p=players[i];
          if(!p || !p.hp || p.protection || p.respawn || p.away || !p.grounded)continue;
          const d=(p.x-s.x)**2+(p.z-s.z)**2;
          if(d>=best || Math.abs(feet(p,world)-s.y)>2)continue;
          if(shield ? p.hp>=100 : WEAPONS.every((gun,j)=>(j===p.weapon?p.ammo:p.mags[j])===gun.mag))continue;
          best=d;id=i;
        }
        if(id<0)continue;
        const p=players[id];
        let amount=0;
        if(shield) {
          amount=Math.min(40,100-p.hp);
          p.hp+=amount;
        } else {
          for(const [i,gun] of WEAPONS.entries()) {
            amount+=gun.mag-(p.weapon===i?p.ammo:p.mags[i]);
            p.mags[i]=gun.mag;
          }
          p.ammo=WEAPONS[p.weapon].mag;
          p.reload=0;
        }
        supplies[s.id]=[tick+22*TICK_RATE,id,amount];
      }
    }
    const history=saved?.history || [];
    let flights=saved?.flights || [];
    const historyRow=p=>!p || p.respawn || p.away || p.protection ? null :
      [Math.round(p.x*64),Math.round(p.y*64),Math.round(p.z*64),Math.round(p.crouch*64),p.deaths];
    function savePose() {
      history.push(players.map(historyRow));
      if (history.length>REWIND+1) history.shift();
    }
    if (!saved) savePose();
    function targetsAt(seenTick) {
      if (!Number.isFinite(seenTick) || seenTick>=tick) return players;
      const back=clamp(tick-Math.round(seenTick),1,history.length);
      const poses=history[history.length-back];
      return players.map((p,i)=>{
        const h=poses?.[i];
        if (!h || !p || h[4]!==p.deaths || p.respawn || p.away || p.protection) return null;
        return {x:h[0]/64,y:h[1]/64,z:h[2]/64,crouch:h[3]/64,team:p.team};
      });
    }
    // Forecast once per wave, on copies. Use the real flight, bounce and
    // rolling physics so a rebound off a wall is treated as a hazard too.
    function unsafeSpots() {
      const danger=[];
      for(const g of grenades) {
        const copy={...g},radius=FRAG_REACH+5;
        danger.push({x:g.x,z:g.z,radius});
        for(let n=0;copy.fuse>0 && n<FRAG_FUSE;n++)stepGrenade(walker,world,copy);
        danger.push({x:copy.x,z:copy.z,radius});
      }
      return danger;
    }
    function revive(i,sightLines,danger) {
      const old=players[i];
      pad[i]=spawning.choose(map,world,players,i,pad[i],recent,goals.markers,tick,seed,sightLines,area,danger);
      recent.push([pad[i],tick,i,Math.round(old.x),Math.round(old.z)]);
      if(recent.length>32)recent.shift();
      players[i]=spawn(i,old);
    }
    function faceExit(i) {
      const me=players[i];
      if (area) {
        me.yaw=spawning.exitYaw(map,me,area);
        return;
      }
      // Retain the original court behavior for maps without a route grid.
      let close=Infinity,rival;
      for (const other of players) if (other && other!==me && (!teams || other.team!==me.team) && !other.respawn && !other.away) {
        const dist=Math.hypot(me.x-other.x,me.z-other.z);
        if (dist<close) {close=dist;rival=other;}
      }
      if(rival)me.yaw=spawning.exitYaw(map,me,rival);
    }
    function step(inputs=[]) {
      if (winner!==null) return;
      tick++;
      // stepMove replaces each active player. Keep the old poses until
      // rounds already in flight have traversed this tick.
      const before=flights.length ? players.slice() : null;
      const fired=[],returning=[];
      for (let i=0;i<players.length;i++) {
        const p=players[i];
        if (!p || p.away) continue;
        if (p.respawn) { if (!hunt && --p.respawn===0) returning.push(i); continue; }
        const moved=players[i]=stepMove(walker,world,p,inputs[i]);
        if (stepWeapon(moved,inputs[i])) fired.push(i);
      }
      // Finish movement first. Each placement immediately reserves its spot
      // against the other players due to return on this same simulation tick.
      if(returning.length) {
        const sightLines=new Map(),danger=unsafeSpots();
        for (const i of returning) {
          revive(i,sightLines,danger);
          // Later seats must test the actual camera angle of this player.
          if(area)faceExit(i);
        }
        if(!area)for(const i of returning)faceExit(i);
      }
      motion.resolveContacts(walker,world,players);
      // Round travel is finite. Integrate gravity in plan units and sweep
      // the full arc segment each tick so a fast round cannot skip thin cover.
      for (const i of fired) {
        const p=players[i],gun=WEAPONS[p.weapon];
        const command=inputs[i].shot || inputs[i];
        const seen=command.viewTick;
        const lag=Number.isFinite(seen) ? clamp(tick-Math.round(seen),0,REWIND) : 0;
        const aim=inputs[i].shot ? {...p,yaw:motion.wrap(command.yaw),pitch:clamp(command.pitch,-1.32,1.32)} : p;
        const axis=sight(world,aim,command.third===true,targetsAt(tick-lag),i);
        const muzzle={id:++eventId,at:tick,by:i,gun:p.weapon,shot:p.shots};
        events.push(muzzle);
        for (let k=0;k<gun.pellets;k++) {
          const ray=shotRay(aim,axis,k);
          flights.push({by:i,gun:p.weapon,shot:p.shots,lag,k,x:p.x,y:p.y,z:p.z,
            vx:ray[0]*gun.speed,vy:ray[1]*gun.speed,vz:ray[2]*gun.speed,dist:0});
        }
      }
      const hits=[],airborne=[],seenPoses=new Map(),grouped=new Map();
      function poses(lag) {
        if (!lag) return players;
        if (!seenPoses.has(lag)) seenPoses.set(lag,targetsAt(tick-lag));
        return seenPoses.get(lag);
      }
      for (const r of flights) {
        if (!players[r.by]) continue;
        const gun=WEAPONS[r.gun];
        const velocity=[r.vx,r.vy-GRAVITY/(2*TICK_RATE),r.vz];
        const length=Math.hypot(...velocity);
        const travel=Math.min(length/TICK_RATE,MAX_TRAVEL-r.dist);
        const ray=velocity.map(v=>v/length);
        // New shots originate after movement. Only older rounds span two
        // poses, both on the same lag-compensated timeline.
        const previous=r.dist>0 ? r.lag ? poses(r.lag+1) : before : null;
        const contact=closest(world,r,ray,poses(r.lag),r.by,travel,players[r.by].team,
          previous,TICK_RATE/length);
        r.dist+=contact.distance;
        if (contact.id<0 && contact.distance>=travel) {
          r.x=contact.point.x;r.y=contact.point.y;r.z=contact.point.z;
          r.vy-=GRAVITY/TICK_RATE;
          if (r.dist<MAX_TRAVEL) airborne.push(r);
          continue;
        }
        // Multiple pellets reaching one shield on this tick share a damage
        // confirmation. Keep only a few cosmetic scatter impacts per shot.
        if (contact.id<0 && r.k>2) continue;
        const key=r.by+'-'+r.shot+'-'+contact.id;
        const point=contact.point,damage=contact.critical ? gun.critical : gun.damage;
        if (contact.id>=0 && grouped.has(key)) {
          grouped.get(key).amount+=Math.round(damage*clamp(1-(r.dist-gun.range)/(2*gun.range),.55,1));
          continue;
        }
        const event={id:++eventId,at:tick,by:r.by,gun:r.gun,shot:r.shot,
          critical:contact.critical,end:[point.x,point.y,point.z].map(x=>Math.round(x*16)/16),hits:[]};
        events.push(event);
        if (contact.id>=0) {
          const falloff=clamp(1-(r.dist-gun.range)/(2*gun.range),.55,1);
          const hit={i:r.by,target:contact.id,amount:Math.round(damage*falloff),event};
          grouped.set(key,hit);hits.push(hit);
        }
      }
      flights=airborne;
      explosives(hits);
      for (const {i,target,amount,event} of hits) {
        const p=players[i], t=players[target];
        if (t.hp<=0) continue;
        if(i!==target) p.hits++;
        const dealt=Math.min(amount,t.hp);
        t.hp-=dealt;
        event.hits.push([target,dealt]);
        if (!t.hp) {
          const tagId=event.gun===WEAPONS.length ? ++eventId : event.id;
          if(i!==target) {
            p.score++;
            goals.tagged(i,target,tagId,tick);
          }
          t.deaths++;
          t.respawn=RESPAWN;
          t.vx=t.vy=t.vz=t.reload=t.cooldown=0;
          feed.push({id:tagId,at:tick,by:i,target,gun:event.gun,critical:event.critical});
        }
      }
      // All eight Swift magazines can discharge 48 rounds in 24 ticks.
      // Keep reports, damage and nearby debris on separate budgets, so a
      // wall of simultaneous pellet contacts can't displace other effects.
      if (events.length>24 || (events.length && tick-events[0].at>24)) {
        let reports=48,confirmed=48,cosmetic=24,write=events.length;
        for (let n=write-1;n>=0;n--) {
          const e=events[n];
          if (tick-e.at>24) break;
          if ((!e.end ? reports-- : e.hits.length ? confirmed-- : cosmetic--) > 0)
            events[--write]=e;
        }
        if (write) events=events.slice(write);
      }
      if (feed.length>MAX_PLAYERS) feed=feed.slice(-MAX_PLAYERS);
      pickups();
      goals.resolve(tick);
      savePose();
      // A simultaneous last exchange still requires the hunter to survive.
      // Team score and the usual three-minute clock cannot end the hunt.
      if(hunt)winner=!players[0].hp ? 1 : players.some(p=>p.team===1 && p.hp>0) ? null : 0;
      else winner=goals.result(tick>=ROUND);
    }
    function setAway(id,value) {
      const p=players[id];
      if (!p) return;
      if(value)goals.release(id,tick);
      p.away=value;
      p.vx=p.vz=0;
    }
    function drop(id) {
      goals.release(id,tick);
      players[id]=null;grenades=grenades.filter(g=>g.by!==id);flights=flights.filter(r=>r.by!==id);
    }
    function snapshot() {
      return {tick,ticksLeft:hunt?null:ROUND-tick,winner,...(hunt ? {hunt,huntSupplies:cases} : area && {area:area.index}),...goals.snapshot(),
        grenades:grenades.map(g=>({...g})),blasts:blasts.slice(),
        players:players.map(p=>p && {...p,mags:[...p.mags]}),supplies:supplies.slice(),events:events.slice(),feed:feed.slice()};
    }
    return {step,throwFrom,snapshot,setAway,drop,markers:goals.markers,status:()=>({tick,winner}),peek:()=>players,
      checkpoint:()=>({...snapshot(),seed,recent:recent.slice(),pad:pad.slice(),history:history.slice(),flights:flights.map(r=>({...r})),eventId})};
  }
  return {WORLD_FILE:'world.json?v=4',createDuel,layout,stepGrenade,surfaceNormal,FRAG_FUSE,FRAG_REACH,closest,sight,shotRay,stepWeapon,freshArms,seedFor:spawning.seedFor,
    rules,TICK_RATE,GOAL,ROUND,RESPAWN,PROTECT,REWIND,MAX_PLAYERS,WEAPONS};
})();
if (typeof module!=='undefined') module.exports=ArenaGame;
