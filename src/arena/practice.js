'use strict';

// Sample the static walking obstacles once on load. Eye-level visibility
// alone misses low walls and gaps too narrow for a player. The movement
// integrator remains authoritative, including contact with other players.
function practiceRoute(map,{cx,cz},clamp) {
  const step=4,pad=map.radius+.45;
  const bounds=map.outline || [];
  const x0=Math.min(cx-120,...bounds.map(p=>p[0]))-12;
  const z0=Math.min(cz-120,...bounds.map(p=>p[1]))-12;
  const width=Math.ceil((Math.max(cx+220,...bounds.map(p=>p[0]))+12-x0)/step);
  const height=Math.ceil((Math.max(cz+120,...bounds.map(p=>p[1]))+12-z0)/step);
  const wall=new Uint8Array(width*height);
  for(const [x,z,w,d,c=1,s=0] of [...map.boxes,...map.discs]) {
    const a=Math.abs(w*c)+Math.abs((d??w)*s)+pad;
    const b=Math.abs(w*s)+Math.abs((d??w)*c)+pad;
    for(let u=Math.max(0,Math.ceil((x-x0-a)/step));u<width && u<=(x-x0+a)/step;u++) {
      for(let v=Math.max(0,Math.ceil((z-z0-b)/step));v<height && v<=(z-z0+b)/step;v++) {
        const dx=x0+u*step-x,dz=z0+v*step-z;
        const du=Math.max(0,Math.abs(dx*c+dz*s)-w);
        const dv=Math.max(0,Math.abs(dz*c-dx*s)-d);
        if(d===undefined ? dx*dx+dz*dz<(w+pad)**2 : du*du+dv*dv<pad*pad) wall[u+v*width]=1;
      }
    }
  }
  // A closed border keeps the four neighbour lookups inside the grid.
  wall.fill(1,0,width);wall.fill(1,-width);
  for(let k=0;k<wall.length;k+=width) wall[k]=wall[k+width-1]=1;
  const cell=p=>clamp(Math.round((p.x-x0)/step),1,width-2)+
    width*clamp(Math.round((p.z-z0)/step),1,height-2);
  const row=k=>Math.floor(k/width);
  function clear(from,to) {
    const dx=to%width-from%width,dz=row(to)-row(from);
    const n=Math.max(Math.abs(dx),Math.abs(dz));
    let prev=from;
    for(let i=1;i<=n;i++) {
      const k=from+Math.round(dx*i/n)+width*Math.round(dz*i/n);
      if(wall[k])return false;
      if(Math.abs(k-prev)>1 && (k-prev)%width &&
        (wall[prev+Math.sign(dx)] || wall[prev+Math.sign(dz)*width]))return false;
      prev=k;
    }
    return true;
  }
  // Reuse bounded scratch space. Only one bot plans on any given tick.
  const queue=new Int32Array(8192),parent=new Int32Array(wall.length);
  const steps=[1,width,-1,-width];
  return (start,end)=>{
    const from=cell(start),to=cell(end);
    if(clear(from,to)) return end;
    let best=from,gap=Infinity,n=1;
    queue[0]=parent[from]=from;
    for(let j=0;j<n && n<=queue.length-4;j++) {
      const k=queue[j],d=(to%width-k%width)**2+(row(to)-row(k))**2;
      if(d<gap) {best=k;gap=d;}
      if(!d)break;
      for(const delta of steps) {
        const next=k+delta;
        if(!wall[next] && !parent[next]) {
          parent[next]=k;queue[n++]=next;
        }
      }
    }
    // Skip intermediate corners that have a straight, walkable approach.
    while(best!==from && !clear(from,best)) best=parent[best];
    for(let j=0;j<n;j++)parent[queue[j]]=0;
    return best===to || best===from ? end : {x:x0+best%width*step,z:z0+row(best)*step};
  };
}
if (typeof module!=='undefined')module.exports={practiceRoute};

// Offline practice uses the exact same match rules. Bots only turn, move and
// operate the weapon controls. They never supply hits or modify player state.
function practiceChannel() {
  const {mix,wrap,clamp,trace}=ArenaMotion;
  const session=Math.random().toString(36).slice(2,10);
  const soloWeapons=[0,1,0,2,4,5,3,2],teamWeapons=[0,1,0,0,2,2,5,5];
  const names=['You','Mica','Onyx','Sol','Reef','Kite','Alba','Dash'];
  let map,walker,route,patrol,bases,players,game,agents,peers,deadline,last,interval,input;
  // Rendering can advance several input steps between two simulation timers.
  // Preserve short taps and their aim until the corresponding step runs.
  const queued=[];
  let mark=null;
  let mode='solo',round=0,phase='lobby',count=4,strength=1,stopped=false,ack=0,worldReady,loaded=false;
  const visible=(a,b)=>{
    const d=Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
    const axis=[(b.x-a.x)/d,(b.y-a.y)/d,(b.z-a.z)/d];
    return trace(walker,map,a,axis,d)>=d-.05;
  };
  // In large Pro flag games the defenders can stop an entire wave in
  // the open court. Push together, then fall back when a flag is taken.
  const pushFlags=()=>mode==='flags' && strength===2 && count>=6;
  function destination(p,i,tick) {
    const {markers}=game,slot=i>>1;
    if (mark?.until>tick && p.team===players[0].team && mode==='teams') return mark;
    if(mode==='flags') {
      const home=markers.flags[p.team],rival=markers.flags[1-p.team];
      // The flag moves with its thief. Carriers run to the original base,
      // leaving intercepts to defenders unless playing one-on-one.
      if(rival.carrier===i) return home.home || count>=4 ? bases[p.team] : home;
      if(!home.home && (slot<2 || rival.carrier>=0)) return home;
      if(rival.carrier>=0) return slot===1 ? home : rival;
      if(slot===1 && count>=6 && !pushFlags()) return {...home,z:home.z+(p.team?14:-14)};
      return rival;
    }
    if(mode==='posts' || mode==='shift') {
      const zones=markers.zones;
      const available=zones.filter(z=>z.owner!==p.team || z.contested);
      if(!available.length)available.push(...zones);
      if(p.team===0)available.reverse();
      const zone=available[slot%available.length];
      // Keep a little separation inside the ring, even when defending it.
      const angle=i*2.4+tick*(p.team?1:-1)/(160+7*i),r=zone.radius*(.35+.06*(i%3));
      return {x:zone.x+r*Math.cos(angle),z:zone.z+r*Math.sin(angle)};
    }
    if(mode==='collect' && markers.badges.length) {
      const value=o=>Math.hypot(o.x-p.x,o.z-p.z)+(o.team===p.team?24:0);
      return markers.badges.reduce((a,b)=>value(a)<value(b)?a:b);
    }
    return null;
  }
  function plan(agent,p,i,tick) {
    const original=agent.enemy;
    let best=-Infinity;
    agent.enemy=-1;
    for(let j=0;j<players.length;j++) {
      const t=players[j];
      if(j===i || t.respawn || t.protection || t.away || (p.team>=0 && p.team===t.team)) continue;
      const range=Math.hypot(t.x-p.x,t.z-p.z),sight=visible(p,t);
      const attention=j===0 && tick<300 && count>=4 && strength<2 ? 82:0;
      const carrier=game.markers.flags[p.team]?.carrier===j;
      const priority=carrier ? (pushFlags()?8:75) : 0;
      const score=(sight?700:0)-range+(j===original?19:0)+priority-attention;
      if(score>best) {best=score;agent.enemy=j;agent.sight=sight;}
    }
    const enemy=players[agent.enemy],seen=enemy && agent.sight;
    // Acquisition delays apply again after a shield, corner or target switch.
    if(seen && (!agent.seen || original!==agent.enemy)) {
      agent.react=tick+36-13*strength+i%5;
      agent.trackAt=tick;
    }
    agent.seen=!!seen;
    agent.goal=destination(p,i,tick);
    // Move across the court and reload between fights. Never hunt down a
    // player during their spawn shield.
    const target=agent.goal || enemy || patrol[(i+Math.floor(tick/105))%patrol.length];
    agent.path=route(p,target);
    agent.detour=agent.path!==target;
  }
  function strategy(i,tick) {
    const agent=agents[i],p=players[i];
    if(p.respawn) {agent.seen=false;agent.path=null;agent.enemy=-1;return null;}
    if(tick%14===(i-1)*2)plan(agent,p,i,tick);
    // Turn for home as soon as the flag changes hands. Once a plan is
    // available follow its waypoints, keeping fire off for a full sprint.
    const running=pushFlags() && game.markers.flags[1-p.team].carrier===i;
    const target=running && agent.goal!==bases[p.team] ? bases[p.team] : agent.path;
    const enemy=running ? null : players[agent.enemy];
    if(!target)return null;
    const seen=agent.seen && enemy && !enemy.respawn && !enemy.protection;
    // Re-sample the opponent instead of matching every direction change.
    // Player poses are immutable across simulation ticks.
    if(seen && tick>=agent.trackAt) {
      agent.track=enemy;
      agent.trackAt=tick+8-strength*3;
    }
    const time=tick/60,track=seen?agent.track:target;
    const angle=Math.atan2(track.x-p.x,p.z-track.z);
    const gap=Math.hypot(track.x-p.x,p.z-track.z);
    const walkAngle=Math.atan2(target.x-p.x,p.z-target.z);
    const aimError=(.142-strength*.051)*Math.sin(time*2.5+i*4.1);
    const turn=.052+strength*.019;
    const yaw=wrap(p.yaw+clamp(wrap(angle+aimError-p.yaw),-turn,turn));
    const pitch=mix(p.pitch,seen?Math.atan2(track.y-p.y-1.82,gap):0,.16);
    const shooting=seen && tick>=agent.react && tick>=218-strength*66+i*4 &&
      (tick-agent.react)%108<19+strength*14 && Math.abs(wrap(yaw-angle))<.12 && (p.cooldown>1 || visible(p,enemy));
    const distance=Math.hypot(target.x-p.x,target.z-p.z);
    const thrust=clamp((distance-1)/6,0,1);
    const duel=seen && !agent.goal && !agent.detour && gap<100;
    return {yaw,pitch,fire:!!shooting,
      forward:duel ? gap<32 ? -.62 : .25 : Math.cos(walkAngle-yaw)*thrust,
      right:duel ? Math.sin(time*1.9+i*1.4)*.9 : Math.sin(walkAngle-yaw)*thrust,
      aim:seen && gap>140 && !agent.goal,sprint:!seen && distance>16,
      reload:!seen && p.ammo<ArenaGame.WEAPONS[p.weapon].mag*.4,
      weapon:(p.team<0?soloWeapons:teamWeapons)[i]};
  }
  function configure() {
    peers=names.slice(0,count).map((name,id)=>({name,connected:true,loaded:id!==0 || loaded,ready:id!==0}));
  }
  function publish() {
    if (stopped) return;
    channel.receive({type:'state',practice:true,phase,round,mode,peers,capacity:count,ack,
      marks:mark && mark.until>game.status().tick ? [mark] : [],
      wait:Math.max(0,deadline-performance.now())||0,match:game?.snapshot() || null});
  }
  function advance() {
    if (!game || stopped || phase==='end') return;
    const now=performance.now();
    if (phase==='countdown') {
      if (now<deadline) {
        if (now-last>100) {publish();last=now;}
        return;
      }
      phase='play';last=now-17;
    }
    const dt=1000/ArenaGame.TICK_RATE;
    if (now-last>8*dt) last=now-8*dt;
    let refresh=false;
    while (now-last>=dt) {
      last+=dt;
      players=game.peek();
      const {tick}=game.status();
      if(queued.length)input=queued.shift();
      const commands=players.map((p,i)=>i ? strategy(i,tick) : input);
      game.step(commands);
      if (input) {ack=input.seq;input={...input,jump:false,reload:false,fire:false};}
      refresh=true;
      if (game.status().winner!==null) {phase='end';break;}
    }
    if (refresh) publish();
  }
  const channel={
    get stats(){return {label:'Practice',rtt:0,jitter:0,rate:60};},
    open(enter) {
      mode=ArenaRules.find(enter.mode).key;
      names[0]=enter.name || 'Lime';
      configure();
      worldReady=fetch('world.json').then(r=>r.json()).then(data=>{
        map=data;
        const layout=ArenaGame.layout(map);
        walker=layout.walker;route=practiceRoute(map,layout,clamp);
        patrol=layout.pads.slice(0,4).map(([x,z])=>({x,z}));
      }).catch(()=>channel.lost());
      channel.receive({type:'welcome',id:0,code:'',practice:true});
      publish();
    },
    async send(data) {
      if (data.type==='loaded') {
        await worldReady;
        loaded=peers[0].loaded=!!map;publish();
      }
      if (data.type==='setup' && !game) {
        count=clamp(+data.count,2,8);strength=clamp(+data.strength,0,2);
        configure();publish();
      }
      if (data.type==='ready' && loaded && (phase==='lobby' || phase==='end')) {
        round++;ack=0;input=mark=null;queued.length=0;
        phase='countdown';
        agents=peers.map(()=>({enemy:-1}));
        game=ArenaGame.createDuel(map,null,peers.map((p,i)=>i),mode,[data.weapon],ArenaGame.seedFor(session,round));
        bases=game.markers.flags.map(f=>({...f}));
        last=performance.now();deadline=last+3000;
        publish();
        clearInterval(interval);
        interval=setInterval(advance,8);
      }
      if (phase==='play' && data.round===round && (data.type==='throw' || data.type==='pingMark')) {
        const p=game.peek()[0],{tick}=game.status();
        if (!p?.hp || p.respawn) return;
        if (data.type==='throw') {
          if (data.life===p.deaths) game.throwFrom(0,data);
        } else if (p.team>=0 && (!mark || tick>=mark.until-306)) {
          mark=ArenaMotion.mark(walker,map,p,0,data,tick);
        }
        publish();
      }
      if (data.type==='input' && data.round===round) {
        // Cap backlog at 100 ms on a device recovering from a long stall.
        if(queued.length===6) {
          const previous=queued.shift();
          if(previous.fire || previous.jump || previous.reload) {
            const next=queued[0];
            queued[0]={...next,fire:next.fire||previous.fire,reload:next.reload||previous.reload,
              jump:next.jump||previous.jump,yaw:previous.yaw,pitch:previous.pitch};
          }
        }
        queued.push(data);
      }
    },
    close(){stopped=true;clearInterval(interval);}
  };
  return channel;
}
