'use strict';

// Coordinates use the same plan units and court anchor as the campus. The
// room, offline practice and a Worker replay all make the same choices.
const ArenaSpawns=(()=>{
  const node=typeof module!=='undefined';
  const {trace}=node?require('./movement.js'):ArenaMotion;
  const {TRACK}=node?require('./rules.js'):ArenaRules;
  function seedFor(code,round) {
    let value=0;
    for(const c of code) value=(Math.imul(31,value)+c.charCodeAt(0))>>>0;
    return ((value%1000003)+round*31)>>>0;
  }
  function noise(n) {
    n=Math.imul(n^(n>>>16),0x45d9f3b);
    n=Math.imul(n^(n>>>16),0x45d9f3b);
    return ((n^(n>>>16))>>>0)/4294967296;
  }
  function prepare(layout) {
    const {cx,cz,pads,walker}=layout;
    const ground=(x,z)=>{
      const y=walker.floor([x,z]);
      if(!walker.clearAtLeast([x,z],1.5))return false;
      for(const [dx,dz] of [[2,0],[-2,0],[0,2],[0,-2]])
        if(Math.abs(walker.floor([x+dx,z+dz])-y)>1.35)return false;
      return true;
    };
    const byPoint=new Map(pads.map(([x,z],i)=>[[x+','+z,i]]));
    const register=(u,v)=>{
      // Avoid every scheduled zone even if it is currently elsewhere.
      if(TRACK.some(([x,z])=>(u-x)**2+(v-z)**2<22**2) ||
          Math.hypot(u-15,v-28)<17 || Math.hypot(u+15,v+28)<17 ||
          Math.hypot(u,Math.abs(v)-69)<9)return -1;
      const x=cx+u,z=cz+v,key=x+','+z;
      if(byPoint.has(key))return byPoint.get(key);
      if(!ground(x,z))return -1;
      const i=pads.length;
      pads.push([x,z]);byPoint.set(key,i);
      return i;
    };
    // A duel opens on a clear lane, with equal approach distances. Larger
    // groups use a rotated ring or two mirrored, staggered team formations.
    const originalSize=pads.length;
    const lanes=[];
    for(const u of [-32,-25,-18,-8,0,8,18,25,32]) {
      for(const v of [46,52,58]) {
        const a=register(u,v),b=register(u,-v);
        if(a>=0 && b>=0) lanes.push([a,b]);
      }
    }
    const ring=[];
    for(let i=0;i<24;i++) {
      const a=i*Math.PI/12;
      const index=register(Math.round(47*Math.sin(a)),Math.round(50*Math.cos(a)));
      if(index>=0)ring.push(index);
    }
    const teams=[];
    for(const u of [-38,-31,-22,-15,-7,7,15,22,31,38]) {
      const v=50+Math.abs(u)%9;
      const a=register(u,v),b=register(-u,-v);
      if(a>=0 && b>=0)teams.push([a,b]);
    }
    // Walkable approach lanes close to the court. The back of a building
    // can be close in a straight line but several streets away on foot.
    const edges=[];
    for(const [u,v] of [[104,72],[-100,-53],[64,-48],[64,0],[76,32],[32,-112],
          [-60,100],[-80,100],[-96,76],[-72,-104],[68,-116],[-96,-100],[64,-16],
          [76,48],[16,96],[32,96],[52,96],[-40,96]]) {
      const i=register(u,v);
      if(i>=0)edges.push(i);
    }
    const safe=pads.flatMap(([x,z],i)=>i>=originalSize || ground(x,z)?[i]:[]);
    const candidates=[...new Set([...edges,...safe.filter(i=>i<originalSize),...ring])];
    return {lanes,ring,teams,candidates,safe};
  }
  function opening(layout,roster,team,seed) {
    const {lanes,ring,teams}=layout.spawns;
    const result=Array.from({length:Math.max(...roster)+1},(_,i)=>i);
    for (const [n,id] of roster.entries()) {
      let pad=(team?layout.split:0)+n;
      if(seed && team && teams.length>=8) {
        // Start each side in one of four spaced columns. Rotate who gets
        // each column without moving a team onto the opposing flag.
        const column=((n>>1)+Math.floor(seed/2))%4;
        const k=Math.floor(column*(teams.length-1)/4)+(seed%2);
        pad=teams[k][n%2];
      } else if(seed && !team && roster.length===2 && lanes.length) {
        pad=lanes[seed%lanes.length][n];
      } else if(seed && !team && ring.length>=16) {
        pad=ring[(seed+Math.round(n*ring.length/roster.length))%ring.length];
      }
      result[id]=pad;
    }
    return result;
  }

  function choose(layout,world,players,slot,lastPad,history,markers,tick,seed,sight) {
    const {walker,pads,cx,cz,spawns}=layout,old=players[slot];
    const rivals=[],occupied=[];
    for(const p of players) {
      if(!p || p===old || p.respawn || !p.hp)continue;
      occupied.push(p);
      if(!p.away && (p.team<0 || p.team!==old.team))rivals.push(p);
    }
    const priority=seed+slot*331+old.deaths*397+tick*11;
    let best=-Infinity,selected=-1;
    function rank(i) {
      const [x,z]=pads[i];
      // Do not put a new player on a flag, a fresh badge or an active post.
      if(layout.supplies.some(q=>(x-q.x)**2+(z-q.z)**2<8**2) ||
         markers.zones.some(q=>(x-q.x)**2+(z-q.z)**2<(q.radius+2)**2) ||
         markers.flags.some(q=>(x-q.x)**2+(z-q.z)**2<10**2) ||
         markers.badges.some(q=>(x-q.x)**2+(z-q.z)**2<8**2))return;
      const dead=Math.hypot(x-old.x,z-old.z);
      let spacing=Infinity;
      for(const p of occupied)spacing=Math.min(spacing,Math.hypot(x-p.x,z-p.z));
      if(spacing<12 || dead<14 || lastPad===i)return;
      let nearest=Infinity;
      for (const p of rivals) {
        const dx=x-p.x,dz=z-p.z;
        // Also account for the spot a sprinting opponent is about to reach.
        nearest=Math.min(nearest,Math.hypot(dx,dz),Math.hypot(dx-p.vx*.28,dz-p.vz*.28));
      }
      const side=(old.team===0?1:-1)*(z-cz);
      let score=Math.min(dead,68)*.36+Math.min(48,spacing)*.44+
        Math.min(100,nearest)*.47-Math.max(0,40-nearest)*5;
      if(old.team>=0)score+=Math.min(54,Math.max(-54,side))*.43;
      // Favor a nearby protected route over an isolated corner. Penalize
      // recent activity even when everyone was tagged on the same tick.
      score-=Math.max(0,Math.hypot(x-cx,z-cz)-85)*.39;
      for(const [used,when,who] of history) {
        if(tick-when>1500)continue;
        const [ux,uz]=pads[used];
        const distance=Math.hypot(x-ux,z-uz);
        if(distance<22)score-=(1-distance/22)*(who===slot?105:34)*(1-(tick-when)/1800);
      }
      score+=noise(priority+i*47)*16;
      // Visibility only lowers the score. Skip dominated choices entirely
      // and reuse the same enemy sight line across a simultaneous return.
      if(score<=best)return;
      const y=walker.floor([x,z])+world.eye;
      for (const p of rivals) {
        let costs=sight.get(p);
        if(!costs)sight.set(p,costs=[]);
        if(costs[i]===undefined) {
          const dx=x-p.x,dy=y-p.y,dz=z-p.z,dist=Math.hypot(dx,dy,dz);
          const line=trace(walker,world,p,[dx/dist,dy/dist,dz/dist],dist);
          const facing=(Math.sin(p.yaw)*dx-Math.cos(p.yaw)*dz)/dist;
          costs[i]=line<dist-1 ? 0 :
            12+Math.max(0,1-dist/144)*15+Math.max(0,facing-.29)*56*(1+p.ads*.5);
        }
        score-=costs[i];
        if(score<=best)return;
      }
      best=score;selected=i;
    }
    for(const i of spawns.candidates)rank(i);
    if(selected<0)for(const i of spawns.safe)rank(i);
    // A dense group of dropped badges can cover a whole court. Separation
    // and valid ground still take precedence over every scoring preference.
    if(selected<0)for(const i of spawns.safe) {
      const [x,z]=pads[i];
      let gap=Math.hypot(x-old.x,z-old.z);
      for(const p of occupied)gap=Math.min(gap,Math.hypot(x-p.x,z-p.z));
      if(gap>best){best=gap;selected=i;}
    }
    return selected<0?lastPad:selected;
  }
  return {prepare,opening,choose,seedFor};
})();
if(typeof module!=='undefined')module.exports=ArenaSpawns;
