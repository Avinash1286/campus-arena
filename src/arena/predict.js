'use strict';

// Local movement & gun presentation never wait for the network. Track a second
// timeline for opponents, sampling slightly behind live state to absorb jitter.
const ArenaPrediction = (() => {
  const node=typeof module!=='undefined';
  const M=node ? require('./movement.js') : ArenaMotion;
  const G=node ? require('../../server/duel.js') : ArenaGame;
  const {mix,clamp,wrap,stepMove}=M, ms=1000/G.TICK_RATE;
  const MOVE_HISTORY=36, WEAPON_HISTORY=72;
  const axes=['x','y','z'];
  const copy=p=>({...p,mags:p.mags.slice()});
  // A monotone cubic follows the endpoint velocities while keeping every
  // sample between the endpoints, including a reversal next to a wall.
  function hermite(a,b,va,vb,t,span) {
    const delta=b-a;
    if(Math.abs(delta)<1e-4)return mix(a,b,t);
    const k=span/(G.TICK_RATE*delta);
    let left=clamp(va*k,0,3),right=clamp(vb*k,0,3);
    const mag=Math.hypot(left,right);
    if(mag>3) {left*=3/mag;right*=3/mag;}
    return a+delta*(t*t*(3-2*t)+left*t*(1-t)**2-right*t*t*(1-t));
  }
  // A sparse pair can straddle takeoff or touchdown. Trace the airborne
  // endpoint to the grounded feet, backwards in time for a takeoff. This
  // keeps the landing animation and footsteps on the visible contact frame.
  function groundTransition(a,b,pose,t,seconds,world) {
    const launch=a.grounded,air=launch?b:a;
    const ground=M.feet(launch?a:b,world),height=M.feet(air,world)-ground;
    const speed=launch?-air.vy:air.vy;
    const squared=speed*speed+2*M.GRAVITY*height;
    // A different stair or support between packets may be inconsistent
    // with a single flight. Allow for rounding in the compact wire format.
    if(squared<-.25)return;
    const flight=(speed+Math.sqrt(Math.max(0,squared)))/M.GRAVITY;
    if(flight<=0 || flight>seconds+.002)return;
    const elapsed=(launch?1-t:t)*seconds;
    pose.grounded=elapsed>=flight;
    pose.vy=pose.grounded?0:(launch?-1:1)*(speed-M.GRAVITY*elapsed);
    const rise=pose.grounded?0:height+elapsed*(speed-.5*M.GRAVITY*elapsed);
    pose.y+=ground+rise-M.feet(pose,world);
  }
  const between=(a,b,t,span=0,world)=>{
    if (!a || !b || a.deaths!==b.deaths || a.away!==b.away || !!a.respawn!==!!b.respawn) return b;
    const value={...b};
    for (const key of ['x','y','z','crouch','ads','pitch']) value[key]=mix(a[key],b[key],t);
    // An optic belongs to one gun. Never flash the scope mask for the
    // first frame of a swap from a different weapon that was already aimed.
    if (a.weapon!==b.weapon) value.ads=b.ads;
    if(span>0 && t<1) {
      // Stride and lean use velocity. Follow the sampled pose instead of
      // switching direction as soon as the next packet becomes available.
      value.vx=mix(a.vx,b.vx,t);
      value.vz=mix(a.vz,b.vz,t);
      if(a.grounded!==b.grounded && span<=42)
        groundTransition(a,b,value,t,span/G.TICK_RATE,world);
    }
    if(span>1 && span<=42 && t>0 && t<1) {
      value.x=hermite(a.x,b.x,a.vx,b.vx,t,span);
      value.z=hermite(a.z,b.z,a.vz,b.vz,t,span);
      if(!a.grounded && !b.grounded && a.crouch===b.crouch) {
        // A monotone curve would flatten the apex of a jump. Restore
        // the arc only when both velocities describe the same flight.
        const seconds=span/G.TICK_RATE;
        if(Math.abs(a.vy-b.vy-M.GRAVITY*seconds)<.02) {
          value.y+=.5*M.GRAVITY*seconds*seconds*t*(1-t);
          value.vy=mix(a.vy,b.vy,t);
        } else value.y=hermite(a.y,b.y,a.vy,b.vy,t,span);
      }
    }
    value.yaw=a.yaw+wrap(b.yaw-a.yaw)*t;
    return value;
  };
  function create(world,id,practice=false) {
    const {walker}=G.layout(world);
    let current,last,authoritative,queue=[],track=[],clock=null;
    let visible=[],discontinuity=[],inputOrigin=null;
    let offset={x:0,y:0,z:0},seq=0,round=-1,period=practice ? ms : 50,jitter=0;
    let difference=0,serverTick=0,nextRoundAt=0;
    let impulses=[],seenEvent=0;
    function integrate(p,cmd,players) {
      if (p.respawn || p.away) return {p,fired:false};
      const next=stepMove(walker,world,p,cmd);
      next.mags=p.mags.slice();
      const fired=G.stepWeapon(next,cmd);
      for(let i=0;i<players.length;i++)
        if(i!==id)M.contact(walker,world,next,players[i],true);
      return {p:next,fired};
    }
    function update(msg,now) {
      const match=msg.match, incoming=match.players[id];
      if (msg.round===round && authoritative && match.tick<serverTick) return false;
      const changed=round!==msg.round;
      const fresh=changed || authoritative?.deaths!==incoming.deaths || !!authoritative?.respawn!==!!incoming.respawn;
      if (changed) {
        track=[];clock=null;seq=0;visible=[];discontinuity=[];seenEvent=0;
        period=practice ? ms : 50;jitter=0;
      }
      if (fresh) {
        queue=[];impulses=[];nextRoundAt=0;inputOrigin=null;
        offset={x:0,y:0,z:0};
        current=last=copy(incoming);
      }
      seenEvent=match.events?.at(-1)?.id ?? seenEvent;
      round=msg.round;
      authoritative=incoming;
      const elapsed=match.tick-serverTick;
      serverTick=match.tick;
      queue=queue.filter(i=>i.seq>msg.ack && !incoming.respawn);
      impulses=impulses.filter(e=>e[0]>msg.ack && !incoming.respawn);
      let corrected=copy(incoming);
      // If a state was sampled before the next input could be applied, some
      // ticks have already run on the previous controls. Replaying the entire
      // queue again would briefly double the player's speed on those frames.
      const repeated=msg.repeated||0;
      const omitted=Math.max(0,seq-msg.ack-queue.length);
      let skip=clamp(repeated-omitted,0,queue.length),late=0;
      if (!practice && msg.ack>0) {
        // ACKs attach input sequence numbers to simulation ticks. Follow
        // the average offset. An unusually late input has already
        // spent part of its replay window moving on the previous controls.
        const origin=serverTick-repeated-msg.ack;
        inputOrigin=inputOrigin===null || elapsed>G.TICK_RATE ? origin : mix(inputOrigin,origin,.12);
        late=Math.max(0,Math.round(origin-inputOrigin)-Math.max(0,omitted-repeated));
      }
      // A late snapshot may still need shots older than the movement window.
      // Replay their ammo and reload timers without moving the player again.
      const motionStart=queue.length-MOVE_HISTORY;
      for (let i=0;i<queue.length;i++) {
        const input=queue[i];
        if (!input.fire && !input.jump && !input.reload) {
          if (skip>0) {skip--;continue;}
          // Only shorten movement replay. Equip, cooldown and reload timers
          // still advance on the same local input clock.
          if (late>0) {late--;G.stepWeapon(corrected,input);continue;}
        }
        // Online fire edges have already passed the local interval check.
        // A delayed prior shot can leave cooldown on this snapshot, even
        // though the room will queue the next edge until the gun is ready.
        if (!practice && input.fire) corrected.cooldown=0;
        if (i<motionStart) G.stepWeapon(corrected,input);
        else corrected=integrate(corrected,input,match.players).p;
      }
      // Keep the next trigger on the same input clock through corrections.
      if (nextRoundAt) corrected.cooldown=Math.max(0,nextRoundAt-seq);
      difference=Math.hypot(current.x-corrected.x,current.y-corrected.y,current.z-corrected.z);
      // Do not drag the camera across a spawn or a major correction. Small
      // errors decay continuously instead of snapping on every network reply.
      const reset=fresh || difference>11;
      const previousStep=last;
      last=reset?corrected:{...corrected};
      for (const k of axes) {
        const delta=current[k]-corrected[k];
        offset[k]=reset ? 0 : clamp(offset[k]+delta,-11,11);
        if(!reset) last[k]=previousStep[k]-delta;
      }
      current=corrected;
      const previous=track.at(-1);
      if (previous && previous.tick===match.tick) track.pop();
      else if (previous && match.tick>1) {
        const time=clamp(now-previous.now,ms,320);
        jitter=mix(jitter,Math.abs(time-period),.16);
        period=mix(period,time,.16);
      }
      if(previous) match.players.forEach((p,i)=>{
        const old=previous.players[i];
        if(!old || !p || p.deaths!==old.deaths || p.away!==old.away || !!p.respawn!==!!old.respawn ||
           Math.hypot(p.x-old.x,p.z-old.z)>4+elapsed*46/G.TICK_RATE) {
          discontinuity[i]={tick:match.tick,player:p};
          visible[i]=null;
        }
      });
      track.push({tick:match.tick,now,players:match.players,playing:!msg.phase || msg.phase==='play'});
      if (track.length>18) track.shift();
      return fresh;
    }
    function step(controls) {
      const cmd={...controls,type:'input',round,life:current.deaths,seq:++seq,viewTick:Math.max(0,Math.round(clock??serverTick))};
      last=current;
      // Transmit actual trigger edges with their aim. Repeating a held state
      // through a slow network must never turn a single tap into a burst.
      if(!practice) {
        if(cmd.fire)cmd.sprint=false;
        if(seq<nextRoundAt)cmd.fire=false;
      }
      const move=integrate(current,cmd,track.at(-1).players);
      current=move.p;
      if (!practice) {
        if (seenEvent) cmd.seenEvent=seenEvent;
        cmd.fire=move.fired;
        // A reload pressed before this gun is equipped is ignored locally.
        // Only retransmit one that started, never a latent request on a swap.
        cmd.reload=!!cmd.reload && current.reload>last.reload && !move.fired;
        if(move.fired)nextRoundAt=seq+G.WEAPONS[current.weapon].interval;
        const bits=Number(move.fired)+2*Number(!!cmd.jump)+4*Number(!!cmd.reload);
        if (bits && !current.respawn) impulses.push([seq,bits+(cmd.third?8:0),cmd.yaw,cmd.pitch,cmd.viewTick,current.weapon]);
        while(impulses.length && seq-impulses[0][0]>36) impulses.shift();
        if (impulses.length>10) impulses.splice(0,impulses.length-10);
        cmd.pulses=impulses.slice();
      }
      if (!current.respawn) {
        queue.push(cmd);
        if (queue.length>(practice ? MOVE_HISTORY : WEAPON_HISTORY)) queue.shift();
      }
      return {cmd,fired:move.fired,p:current,previous:last};
    }
    // Clip presentation offsets and dead reckoning with the same capsule
    // and low-cover clearance as the simulation.
    function move(p,dx,dz) {
      const base=M.feet(p,world);
      const pass=base>2 ? shape=>M.arenaBlockTop(walker,world,shape)<=base+.015 : null;
      return walker.move([p.x,p.z],dx,dz,pass);
    }
    function sample(now,dt,alpha,yaw,pitch) {
      const newest=track.at(-1), gap=Math.max(0,now-newest.now);
      // One local tick lets 90/120/144 Hz displays interpolate bots
      // between 60 Hz steps. Player controls are still predicted immediately.
      const buffer=practice ? ms : clamp(period*.9+jitter*.8,30,145);
      const target=newest.tick+(gap-buffer)/ms;
      // Run in fractional ticks. Once the buffer runs dry, allow 100 ms
      // at full speed and then ease toward a finite prediction horizon.
      // Slow the view clock itself so shots retain the displayed pose's tick.
      if (!newest.playing) clock=newest.tick;
      else if (clock===null || newest.tick-clock>36) {
        clock=Math.max(track[0].tick,Math.min(newest.tick,target));
        visible=[];
      } else {
        const ticks=dt/ms,drift=target-clock-ticks;
        const advance=ticks*clamp(1+drift*.1,.75,1.4);
        if(practice) clock=Math.min(newest.tick,clock+advance);
        else {
          const normal=clamp(newest.tick+6-clock,0,advance);
          clock+=normal;
          if(advance>normal) clock+=(newest.tick+16-clock)*(1-Math.exp((normal-advance)/10));
        }
      }
      let j=0;
      while(j<track.length-1 && track[j].tick<clock) j++;
      const b=track[j],a=track[Math.max(0,j-1)];
      const t=clamp((clock-a.tick)/Math.max(1,b.tick-a.tick),0,1);
      const me=between(last,current,alpha);
      for (const k of axes) {
        const rate=k==='y' ? 65 : 143;
        const limit=dt*(k==='y'?.016:.0058+.0016*Math.max(0,Math.abs(offset[k])-1));
        offset[k]-=clamp(offset[k]*(1-Math.exp(-dt/rate)),-limit,limit);
        if(Math.abs(offset[k])<.0001) offset[k]=0;
        me[k]+=offset[k];
      }
      if (offset.x || offset.z)
        [me.x,me.z]=move(current,me.x-current.x,me.z-current.z);
      // A late correction can move the tick of touchdown by a few frames.
      // Keep the displayed feet above the terrain and do not trigger a
      // landing until the visually smoothed pose has actually reached it.
      const ground=walker.floor([me.x,me.z])+world.eye-me.crouch*3.25;
      me.y=Math.max(ground,me.y);
      if (me.grounded && me.y>Math.max(current.y,ground)+.126) me.grounded=false;
      if (me.vy<=0 && me.y<ground+.01) {me.grounded=true;me.vy=0;}
      me.yaw=yaw;me.pitch=pitch;
      const players=newest.players.map((active,i)=>{
        if (i===id) return me;
        if (!active || active.away || active.respawn) return active;
        if (clock<discontinuity[i]?.tick) return discontinuity[i].player;
        const remote=between(a.players[i],b.players[i],t,b.tick-a.tick,world);
        if (!remote || remote.deaths!==active.deaths || remote.respawn || remote.away) return active;
        if (practice) return remote;
        const lead=Math.max(0,clock-b.tick)/G.TICK_RATE;
        let {x,y,z,vy,grounded}=remote;
        if (lead) {
          const speed=Math.hypot(remote.vx,remote.vz);
          if(speed) {
            let travel=lead;
            // A braking player is less likely to coast all the way to
            // the horizon. Decay along the known direction, never reverse.
            const prior=a.players[i],span=b.tick-a.tick;
            if (prior?.grounded && grounded && span>0 && span<=18 && a.tick>=(discontinuity[i]?.tick??0)) {
              const loss=Math.hypot(prior.vx,prior.vz)-speed;
              if(loss>0) travel/=1+.5*lead*Math.min(1.73*M.GRAVITY,loss*G.TICK_RATE/span)/speed;
            }
            [x,z]=move(remote,remote.vx*travel,remote.vz*travel);
          }
          if(!grounded) {y+=vy*lead-.5*M.GRAVITY*lead*lead;vy-=M.GRAVITY*lead;}
        } else if(t>0 && t<1 && b.tick-a.tick>3) {
          const start=a.players[i];
          if (start) [x,z]=move(start,x-start.x,z-start.z);
        }
        // A turn or jump hidden by a burst can disagree with the last
        // extrapolation. Bound the visible correction, never a new spawn.
        const old=visible[i];
        if(old) {
          const distance=Math.hypot(x-old.x,z-old.z),limit=dt*.068;
          if(distance>limit) {
            // Long packet gaps can produce a large miss even without a
            // teleport. Recover proportionally until normal stride catches
            // up. A genuine discontinuity clears visible[] in update().
            const weight=Math.min(1-limit/distance,Math.exp(-dt/85));
            [x,z]=move({...remote,x,y,z},(old.x-x)*weight,(old.z-z)*weight);
          }
          y=old.y+clamp(y-old.y,-dt*.045,dt*.045);
        }
        const floor=walker.floor([x,z])+world.eye-remote.crouch*3.25;
        if (lead && y<=floor && vy<=0) {grounded=true;vy=0;}
        return visible[i]={...remote,x,y:Math.max(y,floor),z,vy,grounded};
      });
      return {me,players,viewTick:clock,error:difference,buffer,queued:Math.min(MOVE_HISTORY,queue.length)};
    }
    return {update,step,sample,get mine(){return current;}};
  }
  return {create};
})();
if (typeof module!=='undefined') module.exports=ArenaPrediction;
