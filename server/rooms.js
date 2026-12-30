'use strict';
const {createDuel, layout, seedFor, TICK_RATE, MAX_PLAYERS, WEAPONS, rules} = require('./duel');
const {mark}=require('../src/arena/movement.js');
const wire=require('../src/arena/wire.js');
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const GRACE = 20_000;
const {VERSION}=wire;
const MAX_PULSES=10, PULSE_WINDOW=42, INPUT_TIMEOUT=320;
const MARK_COOLDOWN=Math.round(.9*TICK_RATE);

function roomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => alphabet[byte % 32]).join('');
}
function nickname(value) {
  return typeof value==='string' ? [...value.normalize('NFC').replace(/[\p{C}]/gu,'').trim()].slice(0,18).join('') : '';
}
// The connection identifies the thrower. Accept only aim and the current
// round/life from the client, never a player ID, origin, velocity or fuse.
function aimOf({type,round,life,yaw,pitch,third,viewTick}) {
  if (!Number.isSafeInteger(round) || !Number.isFinite(yaw) || !Number.isFinite(pitch) ||
      Math.abs(yaw)>4 || Math.abs(pitch)>1.5) return null;
  const aim={type,round,yaw,pitch,third:third===true};
  if (type==='pingMark' && Number.isSafeInteger(viewTick)) aim.viewTick=viewTick;
  if (type==='throw') {
    if (!Number.isSafeInteger(life) || life<0) return null;
    aim.life=life;
  }
  return aim;
}
function inputOf(data) {
  if (!Number.isSafeInteger(data.seq) || data.seq<1 ||
      ![data.yaw,data.pitch,data.forward,data.right].every(Number.isFinite) ||
      Math.abs(data.yaw)>4 || Math.abs(data.pitch)>1.5 ||
      Math.abs(data.forward)>1 || Math.abs(data.right)>1) return null;
  const input={seq:data.seq,yaw:data.yaw,pitch:data.pitch,forward:data.forward,right:data.right,
    sprint:data.sprint===true,fire:data.fire===true,reload:data.reload===true,
    jump:data.jump===true,duck:data.duck===true,aim:data.aim===true,third:data.third===true};
  if (Number.isInteger(data.weapon) && WEAPONS[data.weapon]) input.weapon=data.weapon;
  if (data.life!==undefined) {
    if(!Number.isSafeInteger(data.life) || data.life<0)return null;
    input.life=data.life;
  }
  if (Number.isSafeInteger(data.viewTick)) input.viewTick=Math.max(0,data.viewTick);
  if (Number.isSafeInteger(data.seenEvent) && data.seenEvent>0) input.seenEvent=data.seenEvent;
  if (Array.isArray(data.pulses)) {
    input.pulses=[];
    if (data.pulses.length>MAX_PULSES)return null;
    let previous=0;
    for(const pulse of data.pulses) {
      if(!Array.isArray(pulse) || pulse.length!==6)return null;
      const [seq,bits,yaw,pitch,viewTick,weapon]=pulse;
      if(!Number.isSafeInteger(seq) || seq<=previous || seq>data.seq || data.seq-seq>PULSE_WINDOW ||
        !Number.isInteger(bits) || bits<1 || bits>15 ||
        !Number.isFinite(yaw) || Math.abs(yaw)>4 || !Number.isFinite(pitch) || Math.abs(pitch)>1.5 ||
        !Number.isSafeInteger(viewTick) || viewTick<0 || !Number.isInteger(weapon) || !WEAPONS[weapon])return null;
      input.pulses.push([seq,bits,yaw,pitch,viewTick,weapon]);previous=seq;
    }
  }
  return input;
}

function tickInput(seat,player,now,tick) {
  const input=seat?.input;
  // Never turn a freshly spawned player toward a previous death, or keep
  // running and firing because of a cached command during the countdown.
  if(seat && player && (player.respawn || player.away)) {
    seat.actions.length=0;
    if(input && input.seq>seat.ack) {seat.ack=input.seq;seat.ackTick=tick;}
    seat.input=null;
    return null;
  }
  if (!seat?.send || !seat.loaded || !input || now-seat.lastInput>INPUT_TIMEOUT) return null;
  const first=input.seq>seat.ack;
  const cmd={...input,jump:first && input.jump,reload:first && input.reload};
  let ack=input.seq;
  const actions=seat.actions;
  while (actions.length && tick>actions[0].deadline) actions.shift();
  const action=actions[0];
  if (action) {
    // Keep steering and looking live, but give each edge its own simulation
    // tick. A subsequent switch, crouch or reload cannot preempt this edge.
    cmd.weapon=action.weapon;
    const switching=player.weapon!==action.weapon;
    const rounds=switching ? player.mags[action.weapon] : player.ammo;
    const canReload=action.reload && rounds<WEAPONS[action.weapon].mag;
    if (((action.fire || canReload) && (switching || player.equip>1)) ||
        (action.fire && (player.cooldown>1 || player.reload>1))) {
      // stepWeapon decrements timers before checking the trigger. A late
      // weapon change can put the server a tick behind a valid reload.
      ack=action.seq-1;
    } else {
      actions.shift();
      cmd.fire=action.fire;
      cmd.reload=action.reload;
      cmd.jump=action.jump;
      if (action.fire) cmd.shot=action;
      if (action.jump) cmd.duck=action.duck;
      if (actions.length || cmd.weapon!==input.weapon || cmd.duck!==input.duck) ack=action.seq;
    }
  }
  if (ack>seat.ack) {
    seat.ack=ack;
    seat.ackTick=tick;
  }
  return cmd;
}

class Room {
  constructor(code,world,now,capacity=MAX_PLAYERS,mode='solo') {
    this.code=code;
    this.mode=rules.find(mode).key;
    this.world=world;
    this.capacity=Number.isInteger(capacity) && capacity>=2 && capacity<=MAX_PLAYERS ? capacity : MAX_PLAYERS;
    this.seats=[null,null];
    this.round=0;
    this.activity=now;
    this.reset();
  }
  reset() {
    this.match=null;
    this.phase='lobby';
    this.deadline=0;
    for (const seat of this.seats) if (seat) {
      seat.ready=false;
      delete seat.mark;
    }
  }
  get playing() {
    return this.phase==='play' || this.phase==='countdown' || this.phase==='paused';
  }
  get connected() {
    return this.seats.filter(s=>s?.send && s.loaded).length;
  }
  hasOpponents(loaded=true) {
    if (!this.match || !rules.team(this.mode))
      return loaded ? this.connected>=2 : this.seats.filter(Boolean).length>=2;
    const players=this.match.peek();
    return [0,1].every(team=>this.seats.some((seat,id)=>seat && players[id]?.team===team &&
      (!loaded || (seat.send && seat.loaded))));
  }
  enter(send,name,token,now,issued=crypto.randomUUID()) {
    let id=this.seats.findIndex(s=>s && s.token===token && !s.send && s.until>now);
    const restored=id>=0;
    if (!restored) {
      if (this.playing) return null;
      id=this.seats.indexOf(null);
      if (id===-1 && this.seats.length<this.capacity) id=this.seats.length;
      if (id<0) return null;
      if (this.phase==='end') this.reset();
    }
    const old=this.seats[id];
    const seat=this.seats[id]={
      name:old?.name || nickname(name) || ['Lime','Ember','Indigo','Amber','Ice','Blush','Jade','Dusk'][id],
      token:issued, send, until:0, ready:false, loaded:false,input:null,ack:0,lastInput:0,seen:now,actions:[],lastEdge:0,ackTick:0
    };
    this.activity=now;
    return {seat,id,restored};
  }
  remove(id,now=this.activity) {
    this.seats[id]=null;
    this.match?.drop(id);
    if (!this.hasOpponents(false) || this.phase==='end') this.reset();
    else if (this.playing && !this.hasOpponents()) this.pause(now);
    else this.startIfReady(now);
  }
  pause(now) {
    if (this.phase!=='paused') this.deadline=now+GRACE;
    this.phase='paused';
  }
  disconnect(id,now) {
    const seat=this.seats[id];
    if (!seat?.send) return;
    seat.send=null;
    seat.ready=false;
    delete seat.mark;
    seat.until=now+GRACE;
    if (this.playing) {
      this.match.setAway(id,true);
      if (!this.hasOpponents()) this.pause(now);
    }
    this.broadcast(now);
  }
  startIfReady(now) {
    const roster=this.seats.flatMap((seat,i)=>seat ? [i] : []);
    const resume=this.phase==='paused';
    if (!this.hasOpponents() || (!resume && (this.playing ||
      !roster.every(i=>this.seats[i].send && this.seats[i].loaded && this.seats[i].ready)))) return false;
    if (!resume) this.match=createDuel(this.world,null,roster,this.mode,
      this.seats.map(s=>s?.starter),seedFor(this.code,this.round+1));
    this.round++;
    this.phase='countdown';
    this.deadline=now+3000;
    for (const seat of this.seats) if (seat) {
      seat.input=null;seat.ack=0;seat.ready=false;delete seat.starter;
      if (!resume) delete seat.mark;
      seat.lastEdge=seat.ackTick=0;seat.actions=[];
    }
    return true;
  }
  command(id,data,now) {
    const seat=this.seats[id];
    if (!seat?.send) return;
    if (data.type==='pingMark' || data.type==='throw') {
      if (this.phase!=='play' || data.round!==this.round || !seat.loaded) return;
      const player=this.match.peek()[id],aim=aimOf(data);
      if (!aim || !player || player.away || player.respawn || !(player.hp>0)) return;
      if (aim.type==='throw') {
        if (aim.life===player.deaths && player.grenades>0) this.match.throwFrom(id,aim);
        return;
      }
      const tick=this.match.status().tick;
      if (aim.viewTick!==undefined && (aim.viewTick>tick || aim.viewTick<tick-PULSE_WINDOW)) return;
      if (player.team<0 || !rules.team(this.mode) || (seat.mark && tick<seat.mark.until-6*TICK_RATE+MARK_COOLDOWN)) return;
      const next=mark(layout(this.world).walker,this.world,player,id,aim,tick);
      if (next) seat.mark=next;
      return;
    }
    if (data.type==='input') {
      if (this.phase!=='play' || data.round!==this.round) return;
      const next=inputOf(data);
      if (!next || next.seq<=(seat.input?.seq || seat.ack)) return;
      const player=this.match.peek()[id];
      if(next.life!==undefined && next.life!==player?.deaths)return;
      // Never bring a deferred trigger back to life after controls timed out.
      const expired=now-seat.lastInput>INPUT_TIMEOUT;
      if (expired) seat.actions.length=0;
      if (next.pulses) {
        // Each edge is idempotent and remains attached to newer packets
        // until acknowledged. Late arrivals cannot fire a second round.
        // A full history can span PULSE_WINDOW intervals starting next tick.
        const deadline=this.match.status().tick+1+PULSE_WINDOW;
        next.jump=next.reload=next.fire=false;
        for(const [seq,bits,yaw,pitch,viewTick,weapon] of next.pulses) {
          if(seq<=seat.lastEdge || seq<=seat.ack)continue;
          if(seat.actions.length>=MAX_PULSES)break;
          seat.lastEdge=seq;
          if (!player || player.away || player.respawn || !(bits&7)) continue;
          // Only the originating packet tells us a crouch coincided with a jump.
          seat.actions.push({seq,yaw,pitch,viewTick,weapon,deadline,duck:seq===next.seq && next.duck,
            fire:!!(bits&1),jump:!!(bits&2),reload:!!(bits&4),third:!!(bits&8)});
        }
        next.pulses=[];
      } else if (!expired && seat.input && seat.input.seq>seat.ack) {
        next.fire ||= seat.input.fire;
        next.reload ||= seat.input.reload;
        next.jump ||= seat.input.jump;
      }
      seat.input=next;seat.lastInput=now;
      return;
    }
    if (data.type==='loaded') {
      seat.loaded=true;
      this.match?.setAway(id,false);
    } else if (data.type==='ready' && seat.loaded && !this.playing) {
      seat.ready=data.value===true;
      seat.starter=Number.isInteger(data.weapon) && WEAPONS[data.weapon] ? data.weapon : 0;
    } else return;
    this.activity=now;
    this.startIfReady(now);
    this.broadcast(now);
  }
  advance(now) {
    let changed=false;
    for (const [id,s] of this.seats.entries()) {
      if (s && !s.send && now>=s.until) {this.remove(id,now);changed=true;}
    }
    if (this.phase==='paused' && now>=this.deadline) {this.reset();changed=true;}
    if (this.phase==='countdown' && now>=this.deadline) {
      this.phase='play';this.deadline=0;changed=true;
    }
    if (this.phase==='play') {
      const current=this.match.status().tick, players=this.match.peek();
      const inputs=this.seats.map((s,i)=>{
        if (s?.mark && s.mark.until<=current+1) delete s.mark;
        return tickInput(s,players[i],now,current+1);
      });
      this.match.step(inputs);
      this.activity=now;
      const {tick,winner}=this.match.status();
      if (winner!==null) {this.phase='end';changed=true;}
      else if (tick%3===0) changed=true;
    }
    if (changed || (this.deadline && now-(this.lastBroadcast || 0)>120)) this.broadcast(now);
  }
  state(now) {
    // Fractional server clocks can produce 3000.0000000000005 at the
    // start of a countdown. The HUD rounds seconds up, so send whole ms.
    const wait=now<this.deadline ? Math.max(1,Math.round(this.deadline-now)) : 0;
    return {type:'state',phase:this.phase,wait,
      round:this.round,capacity:this.capacity,mode:this.mode,match:this.match?.snapshot() || null,
      peers:this.seats.map(s=>s && ({name:s.name,connected:!!s.send,ready:s.ready,loaded:s.loaded}))};
  }
  // Personalize after packing. Nothing private belongs on the shared
  // snapshot or in a compact player tuple that the other team can see.
  personalize(data,id) {
    const s=this.seats[id];
    const packet={...data,ack:s.ack,repeated:s.ackTick && data.match?Math.max(0,data.match.tick-s.ackTick):0};
    if (this.phase==='play' && rules.team(this.mode)) {
      const players=this.match.peek(),team=players[id]?.team;
      packet.marks=[];
      if (team>=0) for (let i=0;i<this.seats.length;i++) {
        const item=this.seats[i]?.mark;
        if (item && players[i]?.team===team) packet.marks.push(item);
      }
    }
    return packet;
  }
  broadcast(now) {
    this.lastBroadcast=now;
    if (this.polling) return;
    const msg=this.state(now);
    let packed;
    for (const [id,s] of this.seats.entries()) if (s?.send) {
      const data=s.compact ? wire.since(packed ||= wire.pack(msg),s.input?.seenEvent) : msg;
      s.send(this.personalize(data,id));
    }
  }
}
module.exports={Room,roomCode,TICK_RATE,MAX_PLAYERS,VERSION,nickname,inputOf,aimOf,wire};
