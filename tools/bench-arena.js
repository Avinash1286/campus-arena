'use strict';

// Reproducible network experiment. No Internet access or server required. Run
// the browser transport against the Worker using an in-memory SQLite database
// and a virtual clock with injectable symmetric delay and independent jitter.
// Optional clients override delay, jitter and controls per player. A delay
// function receives elapsed play time in ms (-1 before play) and returns RTT.
// controls(step, previousDisplay, seat) can aim from the last rendered pose.
// onFrame(step, display, fired) observes local prediction. onState(state, ms)
// sees the snapshots accepted by the transport after stale replies are dropped.
const {DatabaseSync}=require('node:sqlite');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const wire=require('../src/arena/wire');
const world=require('../dist/arena/world.json'),prediction=require('../src/arena/predict');
const root=path.join(__dirname,'..');
const source=file=>fs.readFileSync(path.join(root,file),'utf8');
const quantile=(values,k=.95)=>values.slice().sort((a,b)=>a-b)[Math.floor((values.length-1)*k)];
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const rounded=v=>Math.round(100*v)/100;
async function experiment({delay=100,jitter=22,clients=[],players=clients.length||8,seconds=12}={}) {
  const {default:worker}=await import('../server/cloud-worker.js');
  const db=new DatabaseSync(':memory:');
  const journal=JSON.parse(source('drizzle/meta/_journal.json'));
  for(const {tag} of journal.entries) db.exec(source('drizzle/'+tag+'.sql'));
  const statements=new Map();
  const env={DB:{prepare(sql) {
    let q=statements.get(sql);
    if(!q)statements.set(sql,q=db.prepare(sql));
    return {bind:(...args)=>({
      first:()=>q.get(...args),run:()=>({meta:q.run(...args)})
    })};
  }}};
  const events=[],people=[],gaps=[],cost=[],samples=[],bytes=[],errors=[],distance=[],motion=[],remote=[];
  const saved=Date.now,start=1714270581000;
  let now=0,seed=1183,counter=0,matchAt=null,done=false;
  function random() {seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;}
  function after(callback,ms) {
    const at=now+Math.max(.01,ms);
    let index=events.findIndex(e=>e.at>at);
    if(index<0)index=events.length;
    const item={callback,at};
    events.splice(index,0,item);
    return item;
  }
  const sandbox={setTimeout:after,clearTimeout:item=>{if(item)item.skip=true;},
    AbortSignal:{timeout(){}},performance:{now:()=>now}};
  function transport({delay:rtt=delay,jitter:spread=jitter}) {
    function network() {
      const ms=typeof rtt==='function' ? rtt(matchAt===null ? -1 : now-matchAt) : rtt;
      return Math.max(1,ms/2+(random()*2-1)*spread);
    }
    return (url,options)=>new Promise(resolve=>{
      const sent=now;
      after(async()=>{
        const req=new Request('https://test.example'+url,options);
        const begin=performance.now();
        const res=await worker.fetch(req,env);
        const data=await res.text();
        if(matchAt && now>matchAt+300) {bytes.push(data.length);cost.push(performance.now()-begin);}
        after(()=>{
          const msg=JSON.parse(data);
          if(matchAt && now>matchAt+300) samples.push(now-sent);
          resolve({ok:res.ok,status:res.status,json:async()=>msg});
        },network());
      },network());
    });
  }
  const args=['src/arena/network.js'];
  if (fs.existsSync(path.join(root,'src/arena/wire.js')))args.unshift('src/arena/wire.js');
  const browser=new vm.Script(args.map(source).join('\n')+'\nArenaNetwork;');
  function join(index,code) {
    const client=clients[index]||{};
    const {edge}=browser.runInNewContext({...sandbox,fetch:transport(client)});
    const net=edge(),person={net,index,client,steps:0,jumps:0,taps:0,shots:0,snapshots:0};
    people.push(person);
    net.lost=()=>errors.push('connection lost');
    net.receive=message=>{
      if(message.type==='error') throw Error(message.message);
      if(message.type==='welcome') {
        person.id=message.id;
        if(index===0) for(let i=1;i<players;i++) after(()=>join(i,message.code),i*13);
        net.send({type:'loaded'});
        return;
      }
      if(message.type!=='state')return;
      if(message.phase==='lobby') {
        if(message.peers.filter(p=>p?.loaded).length===players && !person.ready) {
          person.ready=true;net.send({type:'ready',value:true});
        }
        return;
      }
      if(message.phase==='end') throw Error('unexpected score');
      if(!person.model)person.model=prediction.create(world,person.id);
      person.model.update(message,now);
      if(message.phase==='play') {
        if(matchAt===null)matchAt=now;
        if(person.last && now>matchAt+400)gaps.push(now-person.last);
        person.last=now;person.snapshots++;
        person.state=message;
        person.shots=message.match.players[person.id].shots;
        client.onState?.(message,now-matchAt);
      }
    };
    net.open({type:'enter',create:index===0,version:wire.VERSION,capacity:players,name:'Player '+index,code});
  }
  const ms=1000/60;
  function tick() {
    if(matchAt!==null && now-matchAt>1000*seconds) {
      done=true;return;
    }
    for(const person of people) {
      const {model,state,id,net,client}=person;
      if(!state)continue;
      const n=person.steps++,phase=n%120,sign=phase<60?1:-1;
      const fire=n%91===29 && n<60*seconds-60;
      const jump=n%201===52;
      const previous=person.display;
      const input=client.controls?.(n,previous,id) ??
        {forward:0,right:.59*sign,fire,jump,yaw:0,pitch:1.09,weapon:1};
      if(input.fire && !person.held)person.taps++;
      person.held=input.fire;
      const {cmd,fired}=model.step(input);
      net.send(cmd);
      const display=model.sample(now,ms,1,input.yaw,input.pitch);
      client.onFrame?.(n,display,fired);
      const self=display.me,rival=(id+1)%players;
      if(previous?.me.grounded && !self.grounded)person.jumps++;
      if(n>45) {
        distance.push(display.error);
        if ((phase%60)>16) {
          motion.push((self.x-previous.me.x)*sign);
          remote.push(Math.abs(display.players[rival].x-previous.players[rival].x));
        }
      }
      person.display=display;
    }
    after(tick,ms);
  }
  try {
    Date.now=()=>start+Math.round(now);
    join(0);tick();
    while(!done && events.length && now<1000*(seconds+14)) {
      const event=events.shift();
      now=event.at;
      if(!event.skip) {
        await event.callback();
        for(let k=0;k<6;k++)await Promise.resolve();
      }
      if (++counter>60000) throw Error('scheduler overflow');
    }
    assert.deepEqual(errors,[]);
    assert.ok(done);
    assert.equal(people.length,players);
    for(const p of people)assert.equal(p.state?.match.players.filter(Boolean).length,players);
    return {players,seconds,delay,jitter,medianRTT:rounded(quantile(samples,.5)),p95RTT:rounded(quantile(samples)),
      updatesPerSecond:rounded(mean(people.map(p=>p.snapshots))/seconds),p95Gap:rounded(quantile(gaps)),
      avgResponseBytes:Math.round(mean(bytes)),workerP95ms:rounded(quantile(cost)),
      simulationErrorP95:rounded(quantile(distance)),
      selfStepP05:rounded(quantile(motion,.05)),selfStepP95:rounded(quantile(motion)),
      remoteStepP05:rounded(quantile(remote,.05)),remoteStepP95:rounded(quantile(remote)),
      taps:people.map(p=>p.taps),roundsFired:people.map(p=>p.shots),jumps:people.map(p=>p.jumps)};
  } finally {
    Date.now=saved;
    for(const {net} of people)net.close(false);
    db.close();
  }
}
module.exports=experiment;
if(require.main===module)(async()=>{
  for (const [delay,jitter] of [[50,8],[160,26],[240,49]]) console.log(JSON.stringify(await experiment({delay,jitter})));
})().catch(e=>{console.error(e);process.exitCode=1;});
