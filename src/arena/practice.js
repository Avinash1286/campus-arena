'use strict';

// The same connected floor cells validate spawns and guide bots. A sight
// line can pass over a low wall that still blocks a runner.
function practiceRoute(map,layout) {
  const nav=typeof ArenaNavigation!=='undefined'?ArenaNavigation:require('./navigation.js');
  const grid=layout.spawns.nav || nav.grid(map,layout.cx,layout.cz);
  const {wall,width,x0,z0,step}=grid;
  const row=k=>Math.floor(k/width);
  const point=k=>({x:x0+k%width*step,z:z0+row(k)*step});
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
  // Cache a reverse field per recent destination. Several bots can pursue
  // one objective from different streets without repeating a map search.
  const queue=new Int32Array(wall.length),fields=[];
  let cursor=0;
  function distances(to,from) {
    let field;
    for(const saved of fields)if(saved.to===to) {field=saved;break;}
    if(field) {
      if(field.full || field.d[from]!==65535)return field.d;
    } else {
      if(fields.length<8)fields.push({d:new Uint16Array(wall.length)});
      field=fields[cursor++%8];
      field.to=to;
      // Most fights need only nearby streets. Leave room for a corner or
      // two, then expand to the whole campus for a long detour or pursuit.
      const span=Math.abs(from%width-to%width)+Math.abs(row(from)-row(to));
      if(span<105) {
        field.full=false;
        nav.distances(grid,point(to),Math.max(48,span*1.25+10),field.d,queue);
        if(field.d[from]!==65535)return field.d;
      }
    }
    field.full=true;
    return nav.distances(grid,point(to),Infinity,field.d,queue);
  }
  const steps=[1,-1,width,-width],path=new Int32Array(64);
  function route(start,end) {
    const from=nav.cell(grid,start),to=nav.cell(grid,end);
    if(from<0 || to<0 || clear(from,to))return end;
    const d=distances(to,from);
    if(d[from]===65535)return end;
    // Walk downhill then look back along the route for the longest clear
    // stretch. A shorter bend in the grid may be hidden behind a corner
    // while a point farther down the same street is directly reachable.
    let k=from,n=0;
    while(n<path.length && k!==to) {
      for(let j=0;j<4;j++) {
        const next=k+steps[j];
        if(d[next]<d[k]) {k=next;break;}
      }
      path[n++]=k;
    }
    while(n>1 && !clear(from,path[n-1]))n--;
    const best=path[n-1];
    return best===to ? end : point(best);
  }
  // Rank unseen rivals by their walking distance. All comparisons from
  // this position share one field, even across opposite sides of a wall.
  route.range=(start,end)=>{
    const from=nav.cell(grid,start),to=nav.cell(grid,end);
    if(from<0 || to<0)return Infinity;
    return distances(from,to)[to]*step;
  };
  return route;
}
if (typeof module!=='undefined')module.exports={practiceRoute};

// Offline practice uses the exact same match rules. Bots only turn, move and
// operate the weapon controls. They never supply hits or modify player state.
function practiceChannel(loadWorld=async()=>{
  const response=await fetch(ArenaGame.WORLD_FILE,{cache:'no-cache'});
  if(!response.ok)throw Error('Missing game world');
  return response.json();
}) {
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
  // In large Pro flag games the defenders can stop an entire wave on
  // open ground. Push together, then fall back when a flag is taken.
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
      if(slot===1 && count>=6 && !pushFlags()) {
        const dx=rival.x-home.x,dz=rival.z-home.z,scale=14/Math.max(1,Math.hypot(dx,dz));
        return {x:home.x+dx*scale,z:home.z+dz*scale};
      }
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
    const original=agent.enemy,hidden=[];
    let best=-Infinity;
    agent.enemy=-1;
    agent.goal=destination(p,i,tick);
    for(let j=0;j<players.length;j++) {
      const t=players[j];
      if(j===i || t.respawn || t.protection || t.away || (p.team>=0 && p.team===t.team)) continue;
      const range=Math.hypot(t.x-p.x,t.z-p.z),sight=visible(p,t);
      const attention=j===0 && tick<300 && count>=4 && strength<2 ? 82:0;
      const carrier=game.markers.flags[p.team]?.carrier===j;
      const priority=carrier ? (pushFlags()?8:75) : 0;
      const bias=(j===original?19:0)+priority-attention;
      if(!sight && !agent.goal && count>2)hidden.push({j,bias});
      const score=(sight?700:0)-range+bias;
      if(score>best) {best=score;agent.enemy=j;agent.sight=sight;}
    }
    if(hidden.length>1 && !agent.sight) {
      best=-Infinity;
      for(const {j,bias} of hidden) {
        const score=bias-route.range(p,players[j]);
        if(score>best) {best=score;agent.enemy=j;}
      }
    }
    const enemy=players[agent.enemy],seen=enemy && agent.sight;
    // Acquisition delays apply again after a shield, corner or target switch.
    if(seen && (!agent.seen || original!==agent.enemy)) {
      agent.react=tick+36-13*strength+i%5;
      agent.trackAt=tick;
    }
    agent.seen=!!seen;
    // Investigate the last contact for a moment after a corner. A hidden
    // opponent changing direction should not turn the bot in lockstep.
    if(seen || original!==agent.enemy || tick>=agent.searchAt) {
      agent.trail=enemy;
      agent.searchAt=tick+70-strength*14;
    }
    // Patrol this round's opening area between fights. Never hunt down a
    // player during their spawn shield.
    const target=agent.goal || (enemy && agent.trail) || patrol[(i+Math.floor(tick/105))%patrol.length];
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
    const seen=agent.seen && enemy && !enemy.respawn && !enemy.protection && !enemy.away;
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
    const thrust=clamp((distance-1)/(agent.detour?4:6),0,1);
    const duel=seen && !agent.goal && !agent.detour && gap<100;
    return {yaw,pitch,fire:!!shooting,
      forward:duel ? gap<32 ? -.62 : .25 : Math.cos(walkAngle-yaw)*thrust,
      right:duel ? Math.sin(time*1.9+i*1.4)*.9 : Math.sin(walkAngle-yaw)*thrust,
      aim:seen && gap>140 && !agent.goal,sprint:!seen && distance>(agent.detour?8:16),
      reload:!seen && p.ammo<ArenaGame.WEAPONS[p.weapon].mag*.4,
      weapon:(p.team<0?soloWeapons:teamWeapons)[i]};
  }
  function configure() {
    peers=names.slice(0,count).map((name,id)=>({name,connected:true,loaded:id!==0 || loaded,ready:id!==0}));
  }
  async function prepareWorld() {
    // Share the renderer's world object so its cached layout and baked
    // spawn index survive rematches and switching in or out of Practice.
    const data=await loadWorld();
    if(stopped)return;
    const layout=ArenaGame.layout(data);
    walker=layout.walker;
    route=practiceRoute(data,layout);
    map=data;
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
      if(players[0].respawn) {
        // Acknowledge commands from the previous life without carrying a
        // held direction, camera angle or trigger onto the next spawn.
        if(queued.length)ack=queued[queued.length-1].seq;
        queued.length=0;
        input=null;
      } else if(queued.length)input=queued.shift();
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
      worldReady=prepareWorld().catch(()=>{if(!stopped)channel.lost();});
      channel.receive({type:'welcome',id:0,code:'',practice:true});
      publish();
    },
    async send(data) {
      if(stopped)return;
      if (data.type==='loaded') {
        await worldReady;
        if(stopped || !map)return;
        loaded=peers[0].loaded=true;publish();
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
        patrol=game.peek().map(({x,z})=>({x,z}));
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
