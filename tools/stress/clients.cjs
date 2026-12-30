'use strict';
// Each process owns whole rooms. Only the local supervisor can start one.
// Run the same transport and 60 Hz input prediction as the game, without a GPU.
if (!process.send) throw Error('Run run.cjs to start local clients');
const fs=require('node:fs');
const path=require('node:path');
const WS=require('ws');
const {counts,metrics,round,windows}=require('./metrics.cjs');
let prediction=require('../../src/arena/predict');
const game=require('../../server/duel');
const wire=require('../../src/arena/wire');
const map=require('../../dist/arena/world.json');
const text=fs.readFileSync(path.join(__dirname,'../../src/arena/network.js'),'utf8');
const makeNetwork=new Function('ArenaWire','location','fetch','WebSocket',text+'\nreturn ArenaNetwork;');
const ms=1000/60, now=()=>performance.timeOrigin+performance.now();
const delay=n=>new Promise(r=>setTimeout(r,n));
const players=[],rooms=[], live=new Set();
let cfg,base,finishing=false,measuring=false,begin=Infinity,end=Infinity,loop,stats,dist,reasons,initialCpu;
let lastPing=0,rawCounts={},initErrors=[],socketFailures=0;
let intervals;
function timed(key,value){dist[key].add(value);intervals?.add(key,value);}
const playingNow=()=>players.filter(p=>p.playing).length;
function reason(s) {reasons[s]=(reasons[s]||0)+1;}
function failed(s) {stats.failed++;reason(s);}
function noteError(s) {
  if (finishing)return;
  if(measuring) {stats.protocol++;reason(s);}
  else if(initErrors.length<8)initErrors.push(s);
}
function raw(result) { rawCounts[result]=(rawCounts[result]||0)+1; }
function network(p) {
  // Binding the base here prevents a file or remote target from being supplied.
  const location={href:base+'/'};
  let seed=(103+319*p.key)>>>0;
  function latency() {
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    return Math.max(0,cfg.delay*.5+(seed/4294967296-.5)*cfg.jitter*2);
  }
  const delayed=fn=>cfg.delay||cfg.jitter ? setTimeout(fn,latency()) : fn();
  async function post(url,opts) {
    if(url!=='/api/duel')throw Error('Unexpected request');
    const sent=now(), count=measuring;
    if(count){stats.sent++; stats.http++;}
    try {
      if(cfg.delay||cfg.jitter)await delay(latency());
      const res=await fetch(base+url,{...opts,redirect:'error',headers:{...opts.headers,Origin:base}});
      const data=await res.json();
      if(cfg.delay||cfg.jitter)await delay(latency());
      if(count && measuring) {
        stats.replies++;
        if(!res.ok) failed('http'+res.status);
        else if(p.playing)timed('rtt',now()-sent);
      }
      raw('http'+res.status);
      return {ok:res.ok,status:res.status,json:async()=>data};
    } catch(e){
      if(count && measuring){stats.replies++;failed('fetch');}
      throw e;
    }
  }
  class WebSocket {
    static OPEN=1;
    constructor(url) {
      if (url.href!=='ws://127.0.0.1:'+cfg.port+(cfg.backend==='node'?'/ws':'/api/duel/stream'))throw Error('Non-local socket');
      const socket=this.socket=new WS(url,{origin:base,perMessageDeflate:false,followRedirects:false});
      live.add(socket);
      this.pending=new Map();
      this.aborted=()=>{if(!measuring || finishing || cfg.backend==='node')return;
        for(const sent of this.pending.values())if(sent>=begin){stats.replies++;failed('no reply before reset');}
        this.pending.clear();
      };
      socket.on('open',()=>this.onopen?.());
      socket.on('error',e=>{if(!finishing)raw('socketError');this.onerror?.(e);});
      socket.on('close',code=>{
        live.delete(socket);
        if (!finishing && !this.expected) {
          this.aborted();
          socketFailures++;
          if(measuring){stats.unexpectedClose++;reason('close'+code);}
        }
        this.onclose?.();
      });
      socket.on('message',bytes=>{
        const data=bytes.toString();
        delayed(()=>{
          if(finishing)return;
          const at=now();
          if(measuring)stats.bytes+=bytes.length;
          // Peek at the envelope without changing network.js or interpreting
          // every player twice. Both backends reply using this fixed order.
          if(cfg.backend==='worker'){
            const pair=/^\{"id":(\d+),"status":(\d+),/.exec(data);
            if(!pair)noteError('envelope');
            else {
              const id=Number(pair[1]),status=Number(pair[2]),sent=this.pending.get(id);
              this.pending.delete(id);
              raw('ws'+status);
              if(measuring && sent>=begin && sent<end) {
                stats.replies++;
                if(status!==200)failed('ws'+status);
                else timed('rtt',at-sent);
                if(at-sent>320) stats.late++;
              }
            }
          } else if(measuring && data.startsWith('{"type":"pong"')) {
            const elapsed=performance.now()-JSON.parse(data).sent;
            if(at-elapsed>=begin){stats.replies++;timed('rtt',elapsed);}
          }
          this.onmessage?.({data});
        });
      });
    }
    get readyState(){return this.socket.readyState;}
    get bufferedAmount(){return this.socket.bufferedAmount;}
    send(s) {
      const at=now();
      if(cfg.backend==='worker') {
        const id=Number(/,"id":(\d+)\}$/.exec(s)?.[1]);
        if(!Number.isInteger(id))noteError('outboundID');
        this.pending.set(id,at);
      }
      if(measuring){stats.sent++;stats.ws++;}
      delayed(()=>{if(this.socket.readyState===1)this.socket.send(s);});
    }
    close(){
      if (!finishing) {
        this.aborted();
        socketFailures++;
        if(measuring){stats.unexpectedClose++;reason('stream reset');}
      }
      this.expected=true;
      this.socket.close();
    }
  }
  return makeNetwork(wire,location,post,cfg.http?undefined:WebSocket);
}
function blank(p) {
  p.states=0;p.intervals=0;p.activeMs=0;p.elapsedTicks=0;p.elapsedMs=0;
  p.lastFresh=null;p.lastSample=null;
  p.eligible=0;p.ownShots=0;
  p.ackRing=Array(256);p.ackId=-1;
}
function state(p,m) {
  if(finishing)return;
  const at=now(), before=p.message;
  if(m.type==='error')return noteError('room error '+String(m.message).slice(0,65));
  if(m.type==='welcome') {
    p.id=m.id;
    if(p.room.code && m.code!==p.room.code)return noteError('wrong room');
    if(!p.room.code) {
      p.room.code=m.code;
      for(let i=1;i<cfg.seats;i++)addPlayer(p.room,i);
    }
    p.net.send({type:'loaded'});
    return;
  }
  if(m.type!=='state')return;
  p.message=m;
  if(m.phase==='lobby' && m.peers[p.id]?.loaded)p.loaded=true;
  if(m.phase==='end' && p.readyFor!==m.round) {
    p.readyFor=m.round;
    if(measuring){stats.ended++; if(!p.id)stats.rematches++;}
    setTimeout(()=>{if(!finishing)p.net.send({type:'ready',value:true,weapon:p.startWeapon});},60+p.index*5);
  }
  const same=before && before.round===m.round;
  const was=p.me;
  if(m.match && m.match.players[p.id]) {
    p.me=m.match.players[p.id];
    if(!same || !p.model) {
      p.model=prediction.create(map,p.id);
      p.lastFresh=null;p.lastSample=null;p.ackId=-1;
      p.reportMax=m.match.players.map(()=>0);p.lastBlast=0;p.threw=-1;
    }
    if(before?.match && same && m.match.tick<before.match.tick && measuring)stats.tickBack++;
    p.model.update(m,performance.now());
    if (measuring && same && was && before.phase==='play') {
      const shots=p.me.shots-was.shots;
      stats.shots+=shots;p.ownShots+=shots;
      stats.hits+=p.me.hits-was.hits;
      stats.deaths+=p.me.deaths-was.deaths;
      if(was.respawn && !p.me.respawn)stats.respawns++;
      if(was.weapon!==p.me.weapon) stats.swaps++;
      if(shots<0 || p.me.deaths<was.deaths) noteError('counter rollback');
      if(!p.id) {
        // One observer per room. Impact reports and muzzle flashes have
        // different event IDs. Check only the sequence of muzzle reports.
        for(const e of m.match.events)if(!e.end && e.id>p.eventCursor) {
          const n=p.reportMax[e.by];
          if(n && e.shot!==n+1) {
            if(e.shot<=n)stats.duplicateReport++;
            else stats.missedReport+=e.shot-n-1;
          }
          p.reportMax[e.by]=e.shot;
        }
        for(const b of m.match.blasts)if(b.id>p.lastBlast){stats.blasts++;p.lastBlast=b.id;}
      }
    }
    p.eventCursor=m.match.events.at(-1)?.id||p.eventCursor||0;
    if(!same)p.eventCursor=m.match.events.at(-1)?.id||0;
  }
  if(measuring && p.playing && m.phase!=='play') {
    p.activeMs+=at-p.playSince;
    p.lastFresh=null;p.lastSample=null;
  }
  if(m.phase==='play' && !p.playing){
    p.playSince=at;
    p.nextStep=at+p.key%13;
    p.firstPlay ||= at;
    p.iter=0;
  }
  p.playing=m.phase==='play';
  if(!measuring || !p.playing)return;
  if(m.peers.filter(x=>x?.connected).length!==cfg.seats)noteError('missing seat');
  if(m.ack>p.ackId) {
    p.ackId=m.ack;
    const e=p.ackRing[m.ack%256];
    if(e && e.id===m.ack && e.round===m.round)timed('ack',at-e.at);
  }
  const tick=m.match.tick;
  if(p.lastSample!==null && tick===p.lastSample){stats.stale++;return;}
  if(p.lastFresh!==null){
    timed('gap',at-p.lastFresh);
    p.elapsedMs+=at-p.lastFresh;
    p.elapsedTicks+=tick-p.lastSample;
    p.intervals++;
  }
  p.lastFresh=at;p.lastSample=tick;p.states++;
}
function addPlayer(room,index) {
  const p={key:room.number*cfg.seats+index,room,index,playing:false,readyFor:0,
    startWeapon:cfg.scenario==='drill'?5:index%6};
  players.push(p);
  room.seats.push(p);
  blank(p);
  const client=network(p),net=p.net=cfg.backend==='node'?client.socket():client.edge();
  net.receive=m=>{try{state(p,m);}catch(e){noteError('client '+e.message.slice(0,64));}};
  net.lost=()=>{if(!finishing){if(measuring){stats.lost++;reason('lost seat');}else noteError('lost during setup');}};
  net.open({type:'enter',create:!index,capacity:cfg.seats,version:wire.VERSION,
    name:'Test '+p.key,mode:room.mode,code:room.code});
}
function reset() {
  measuring=true; initialCpu=process.cpuUsage();
  stats=counts();dist=metrics();reasons={};
  if(cfg.seconds>=180)intervals=windows(begin);
  for(const p of players){blank(p);if(p.playing)p.playSince=begin;}
}
function actions(p,n) {
  const self=p.me, t=p.message.match.tick, seed=p.key*31, k=t+seed;
  if(cfg.scenario==='drill') {
    // All shots are aimed high. One scheduled click each second, with
    // time for the last acknowledgement. No respawn or weapon changes.
    const count=measuring ? Math.floor((n-begin-200-(seed%400))/1000) : -1;
    const fire=count>=p.eligible && n<end-2000 && !self.respawn;
    if(fire)p.eligible++;
    return {forward:0,right:(k%110<55?.68:-.68),yaw:Math.sin(k/195),pitch:1.24,weapon:5,
      jump:p.iter%181===23,fire,aim:true};
  }
  let target, distance=Infinity;
  const others=p.message.match.players;
  for(const other of others) {
    if (!other || other===self || other.respawn || other.away || (other.team!==-1 && other.team===self.team))continue;
    const dx=other.x-self.x,dz=other.z-self.z,d=dx*dx+dz*dz;
    if(d<distance){distance=d;target=other;}
  }
  distance=Math.sqrt(distance);
  const sway=(p.key%5+.9)*.004;
  const yaw=target?Math.atan2(target.x-self.x+Math.sin(k*.04)*sway*distance,
    self.z-target.z+Math.cos(k*.04)*sway*distance):self.yaw;
  const pitch=target?Math.max(-1.2,Math.min(1.2,Math.atan2(target.y-self.y-1.7,distance))):0;
  const weapon=(p.startWeapon+Math.floor(k/480))%6;
  const burst=(p.iter+seed)%142;
  const aim=burst<81, moving=k%310>246;
  const third=(p.key+Math.floor(t/400))%3===0;
  if(!self.respawn && self.grenades && p.threw!==self.deaths && t>58+(p.key%8)*9 && (self.deaths===0 || self.protection<60)) {
    p.threw=self.deaths;
    p.net.send({type:'throw',round:p.message.round,life:self.deaths,yaw,pitch:.07,third});
    if(measuring)stats.throws++;
  }
  if(self.team>=0 && !self.respawn && (p.iter+seed)%590===35) {
    p.net.send({type:'pingMark',round:p.message.round,viewTick:t,yaw,pitch,third});
    if(measuring)stats.marks++;
  }
  return {yaw,pitch,weapon,third,fire:aim && !!target,aim,forward:distance>28?.85:distance<12?-.75:.2,
    right:(k%132<66?.71:-.71),sprint:!aim && moving,duck:k%178>154,
    reload:(p.iter+seed)%371===147,jump:(p.iter+seed)%247===24};
}
function advance() {
  const time=now();
  if(finishing)return;
  if(!measuring && time>=begin)reset();
  if(time>=end)return finish();
  if(intervals?.due(time))intervals.take(time,stats,playingNow());
  for(const p of players) {
    if(!p.playing || p.nextStep>time)continue;
    const lag=time-p.nextStep;
    if(measuring)timed('generatorLag',lag);
    let steps=Math.floor(lag/ms)+1;
    if (steps>4){if(measuring)stats.skipped+=steps-4;p.nextStep+=(steps-4)*ms;steps=4;}
    for(let j=0;j<steps;j++) {
      const control=actions(p,time);
      const {cmd,fired,p:body}=p.model.step(control);
      p.iter++;p.nextStep+=ms;
      if(measuring){
        stats.playSteps++;
        if(fired)stats.localFire++;
        if(cmd.jump)stats.jump++;
      }
      if(!body.respawn && !body.away){
        if(measuring)p.ackRing[cmd.seq%256]={at:time,id:cmd.seq,round:cmd.round};
        p.net.send(cmd);
      }
    }
  }
  if(measuring && time-lastPing>5000) {
    lastPing=time;
    process.send({event:'sample',at:time,states:players.reduce((n,p)=>n+p.states,0),replies:stats.replies,
      failed:stats.failed,shots:stats.shots,play:playingNow(),
      rtt95:dist.rtt.pct(.95),gap95:dist.gap.pct(.95),resets:stats.unexpectedClose,skipped:stats.skipped,
      cpu:process.cpuUsage(initialCpu),rss:process.memoryUsage.rss()});
  }
  loop=setTimeout(advance,2);
}
async function finish() {
  measuring=false;
  intervals?.take(end,stats,playingNow());
  const cpu=process.cpuUsage(initialCpu);
  const seats=players.map(p=>{
    const active=p.activeMs+(p.playing ? end-p.playSince : 0);
    return {key:p.key,states:p.states,hz:round(1000*p.states/Math.max(active,1)),
      tickHz:round(p.elapsedTicks*1000/Math.max(p.elapsedMs,1)),activeMs:Math.round(active),
      shots:p.ownShots,eligible:p.eligible,mode:p.room.mode};
  });
  const report={event:'result',seats,initErrors,socketFailures,rawCounts,windows:intervals?.spans,
    cpu:round((cpu.user+cpu.system)/((end-begin)*10)),counters:stats,reasons,
    metrics:Object.fromEntries(Object.entries(dist).map(([k,v])=>[k,v.dump()]))};
  process.send(report);
  clearTimeout(loop);
}
async function stop() {
  if(finishing)return;
  finishing=true;clearTimeout(loop);
  for(const room of rooms) {
    for(const p of room.seats)p.net.close(true);
    await delay(22);
  }
  await delay(600);
  for(const s of live)s.terminate();
  process.send({event:'closed'},()=>process.exit(0));
}
process.on('message',async msg=>{
  if(msg.op==='start') {
    cfg=msg.config;
    if(cfg.light)prediction=require('./light.cjs');
    if(!Number.isInteger(cfg.port)||cfg.port<1||cfg.port>65535)throw Error('Invalid port');
    base='http://127.0.0.1:'+cfg.port;
    const choices=game.rules.MODES;
    for (const number of cfg.numbers) {
      const mode=cfg.mode==='mix'?choices[number%choices.length].key:cfg.mode;
      const room={seats:[],number,mode};rooms.push(room);
      addPlayer(room,0); await delay(65);
    }
    const start=now();
    while(!players.every(p=>p.loaded) || players.length!==rooms.length*cfg.seats) {
      if (initErrors.length || now()-start>30000)throw Error('Join failure '+initErrors.join(' '));
      await delay(30);
    }
    process.send({event:'ready',n:players.length});
  } else if(msg.op==='ready') {
    for(const p of players)p.net.send({type:'ready',value:true,weapon:p.startWeapon});
    loop=setTimeout(advance,1);
    const start=now();
    while (!players.every(p=>p.firstPlay)) {
      if (initErrors.length || now()-start>20000)throw Error('Start failure '+initErrors.join(' '));
      await delay(25);
    }
    process.send({event:'playing',n:players.length});
  } else if(msg.op==='measure') {
    begin=msg.begin;end=msg.end;
  } else if(msg.op==='close')await stop();
});
process.on('disconnect',()=>process.exit(0));
process.send({event:'spawned'});
