'use strict';

// The room, offline practice and a Worker replay all make the same choices.
// Keep the old pad numbers for in-flight checkpoints and small fixture maps.
const ArenaSpawns=(()=>{
  const node=typeof module!=='undefined';
  const {trace}=node?require('./movement.js'):ArenaMotion;
  const {TRACK}=node?require('./rules.js'):ArenaRules;
  const navigation=node?require('./navigation.js'):ArenaNavigation;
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
  function prepare(layout,world) {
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
    const plan=world.spawnPlan;
    if(!plan)return {lanes,ring,teams,candidates,safe,nav:plan===null?null:navigation.build(world,walker,cx,cz)};
    const {x0,z0,width,height,step,runs,sites}=plan;
    const wall=new Uint8Array(width*height);
    let k=0,blocked=1;
    for(const count of runs) {
      if(blocked)wall.fill(1,k,k+count);
      k+=count;blocked^=1;
    }
    const nav={x0,z0,width,height,step,wall};
    const point=i=>[x0+i%width*step,z0+Math.floor(i/width)*step];
    const ids=new Int32Array(wall.length).fill(-1),base=pads.length;
    for(const i of sites) {
      ids[i]=pads.length;
      pads.push(point(i));
    }
    const cache=[];
    function area(index) {
      const item=plan.areas[index];
      if(!item)return null;
      if(cache[index])return cache[index];
      function place(cell) {
        const [x,z]=point(cell);
        return {x,z,y:walker.floor([x,z])};
      }
      const starts=item.starts.map(cell=>ids[cell]);
      const goals=item.goals.map(place);
      const supplies=item.cases.map((cell,id)=>({...place(cell),id,kind:id&2?'ammo':'shield'}));
      const [a,b]=starts;
      const x=(pads[a][0]+pads[b][0])/2,z=(pads[a][1]+pads[b][1])/2;
      return cache[index]={index,starts,goals,supplies,x,z};
    }
    // Shared temporary arrays hold no match state. Each query fills a
    // fresh field even when multiple rooms use this same map in one Worker.
    const query={queue:new Int32Array(wall.length),steps:new Uint16Array(wall.length)};
    return {lanes,ring,teams,candidates,safe,nav,base,ids,area,query,plan};
  }
  function roundArea(layout,mode,seed,saved) {
    const {area,plan}=layout.spawns;
    if(!plan || !seed)return null;
    if(saved)return area(saved.area);
    const [first,count]=plan.ranges[mode==='collect'?'teams':mode];
    return area(first+seed%count);
  }
  function opening(layout,roster,team,seed,area) {
    const {lanes,ring,teams}=layout.spawns;
    const result=Array.from({length:Math.max(...roster)+1},(_,i)=>i);
    for (const [n,id] of roster.entries()) {
      if(area) {
        result[id]=area.starts[n];
        continue;
      }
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

  // Use a walkable route back to the action, never just straight-line
  // proximity. A building or a fenced courtyard can add a very long detour.
  function chooseCampus(layout,world,players,slot,lastPad,history,markers,tick,seed,sight,area,danger) {
    const {walker,pads,spawns}=layout,{nav,ids,query}=spawns;
    const old=players[slot],priority=seed+slot*331+old.deaths*397+tick*11;
    const occupied=[],rivals=[],friends=[];
    for(const p of players) {
      if(!p || p===old || p.respawn || !p.hp)continue;
      occupied.push(p);
      if(!p.away)(old.team<0 || p.team!==old.team?rivals:friends).push(p);
    }
    const {zones,flags,badges}=markers;
    const sq=(a,b)=>(a.x-b.x)**2+(a.z-b.z)**2;
    // Weight nearby activity without permanently following a single player.
    // On a wipe, the first returning player leads a new rotation, then each
    // additional seat immediately sees the already reserved positions.
    const near=(list,point)=>list.reduce((a,b)=>sq(a,point)<=sq(b,point)?a:b);
    let focus=old;
    if(flags.length)focus=area?.goals[old.team]||flags[old.team];
    else if(zones.length)focus=near(zones,old);
    else if(rivals.length) {
      const pick=noise(priority+18);
      focus=pick<.53 ? near(rivals,old) : rivals[Math.floor(noise(priority+41)*rivals.length)];
    } else if(friends.length)focus=near(friends,old);
    const path=navigation.distances(nav,focus,84,query.steps,query.queue);
    const {queue}=query,step=nav.step;
    const [lx,lz]=pads[lastPad]||[old.x,old.z];
    let best=-Infinity,selected=-1;
    function rank(cell,backup=false) {
      const i=ids[cell];
      if(i<0 || i===lastPad)return;
      const [x,z]=pads[i],distance=q=>(x-q.x)**2+(z-q.z)**2;
      const dead=distance(old),last=(lx-x)**2+(lz-z)**2;
      if(dead<24**2 || last<23**2)return;
      let gap=Infinity,nearest=Infinity,ally=Infinity;
      for(const p of occupied) {
        const d=distance(p);
        if(d<16**2)return;
        gap=Math.min(gap,d);
      }
      for(const p of rivals) {
        const d=Math.min(distance(p),(x-p.x-p.vx*.33)**2+(z-p.z-p.vz*.33)**2);
        if(d<38**2)return;
        nearest=Math.min(nearest,d);
      }
      for(const p of friends)ally=Math.min(ally,distance(p));
      if((area?.supplies||layout.supplies).some(q=>distance(q)<10**2) ||
          zones.some(q=>distance(q)<(q.radius+4)**2) ||
          flags.some(q=>distance(q)<15**2) ||
          badges.some(q=>distance(q)<10**2) ||
          area?.goals.some(q=>distance(q)<(flags.length?16:zones.length===1?23:18)**2) ||
          danger.some(g=>distance(g)<g.radius**2))return;
      // Randomize the ideal distance as well as the winning point. Bounded
      // noise lets several similarly good exits share successive spawns.
      const walk=path[cell]*step;
      const target=flags.length?57:zones.length?83:98+noise(priority+54)*69;
      let score=38*noise(priority+i*47)-Math.abs(walk-target)*.27-
        Math.max(0,walk-(zones.length||flags.length?153:210))*.74;
      score+=Math.min(Math.sqrt(gap),53)*.29+Math.min(Math.sqrt(nearest),91)*.48+
        Math.min(Math.sqrt(dead),87)*.25+Math.min(Math.sqrt(last),100)*.27;
      if(friends.length)score-=Math.max(0,Math.sqrt(ally)-104)*.13;
      if(flags.length) {
        // Stay on our side of the line between bases, even if a flag moves.
        const other=area?.goals[1-old.team]||flags[1-old.team];
        score-=Math.max(0,Math.sqrt(distance(focus))-Math.sqrt(distance(other))+12)*1.2;
      }
      if(score<=best)return;
      for(let j=history.length-1;j>=0;j--) {
        const [used,when,who,dx,dz]=history[j],age=tick-when;
        if(age>2700)break;
        const [ux,uz]=pads[used],d=(x-ux)**2+(z-uz)**2;
        if(!backup && who===slot && (used===i || age<900 && d<26**2))return;
        if(d<66**2)score-=(1-Math.sqrt(d)/66)*(who===slot?138:44)*(1-age/3000);
        if(dx!==undefined && age<1050 && (dx-x)**2+(dz-z)**2<42**2)score-=34*(1-age/1050);
        if(score<=best)return;
      }
      let y;
      // Visibility only lowers the score. Cache per enemy and candidate
      // for the entire wave, never across movement or independent rooms.
      for(const p of rivals) {
        let costs=sight.get(p);
        if(!costs)sight.set(p,costs=new Map());
        let cost=costs.get(i);
        if(cost===undefined) {
          y??=walker.floor([x,z])+world.eye;
          const dx=x-p.x,dy=y-p.y,dz=z-p.z,dist=Math.hypot(dx,dy,dz);
          const ray=[dx/dist,dy/dist,dz/dist];
          const facing=(Math.sin(p.yaw)*dx-Math.cos(p.yaw)*dz)/dist;
          const line=trace(walker,world,p,ray,dist);
          cost=line<dist-1 ? 0 :
            34+Math.max(0,1-dist/170)*23+Math.max(0,facing-.18)*98*(1+p.ads*.55);
          costs.set(i,cost);
        }
        score-=cost;
        if(score<=best)return;
      }
      best=score;selected=i;
    }
    // Stratified sampling changes the candidate set every life. Only scan
    // the full reachable pool in unusually crowded or hazardous situations.
    let n=0;
    while(n<queue.length && queue[n]!==-1)n++;
    const stride=Math.max(1,Math.floor(n/240));
    for(let j=0;j<n;j+=stride) {
      const k=j+Math.floor(noise(priority+31*j)*Math.min(stride,n-j));
      rank(queue[k]);
    }
    if(selected<0)for(let j=0;j<n;j++)rank(queue[j],true);
    if(selected<0) {
      // A complete local blockade still cannot force an overlap. Widen
      // the path budget instead of dropping the physical safety checks.
      navigation.distances(nav,focus,65534,query.steps,queue);
      for(const cell of queue) {
        if(cell<0)break;
        rank(cell,true);
      }
    }
    return selected;
  }

  // Keep a direct view of the closest opponent if there's enough space to
  // run. When behind cover, turn toward a viable way around it instead.
  function exitYaw(layout,me,other) {
    const yaw=Math.atan2(other.x-me.x,me.z-other.z);
    const {walker,spawns:{nav,query}}=layout;
    if(!query)return yaw;
    function reach(angle) {
      const dx=Math.sin(angle),dz=-Math.cos(angle);
      // A little extra clearance between samples protects thin corners.
      for(let d=2;d<=14;d+=2)
        if(!walker.clearAtLeast([me.x+dx*d,me.z+dz*d],.23))return d-2;
      return 14;
    }
    const direct=reach(yaw);
    if(direct===14)return yaw;
    const field=navigation.distances(nav,other,84,query.steps,query.queue);
    const start=field[navigation.cell(nav,me)];
    let best=direct*7,choice=yaw;
    for(let i=1;i<=8;i++)for(const sign of [-1,1]) {
      const angle=yaw+sign*i*Math.PI/8;
      const len=reach(angle);
      if(len*7-i*2+5<=best)continue;
      const x=me.x+Math.sin(angle)*len,z=me.z-Math.cos(angle)*len;
      const end=field[navigation.cell(nav,{x,z})];
      const progress=Math.max(-5,Math.min(5,start-end));
      const score=len*7-i*2+progress;
      if(score>best){best=score;choice=angle;}
    }
    // A narrow corner can sit between two of the coarse directions.
    // Refine locally first to avoid sending the player away from the fight.
    if(reach(choice)<14) {
      for(const fraction of [1,-1,2,-2,3,-3]) {
        const angle=choice+fraction*Math.PI/32;
        if(reach(angle)===14){choice=angle;break;}
      }
    }
    return Math.atan2(Math.sin(choice),Math.cos(choice));
  }
  function choose(layout,world,players,slot,lastPad,history,markers,tick,seed,sight,area,danger=[]) {
    if(layout.spawns.plan) {
      const candidate=chooseCampus(layout,world,players,slot,lastPad,history,markers,tick,seed,sight,area,danger);
      if(candidate>=0)return candidate;
    }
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
  return {prepare,roundArea,opening,choose,exitYaw,seedFor};
})();
if(typeof module!=='undefined')module.exports=ArenaSpawns;
