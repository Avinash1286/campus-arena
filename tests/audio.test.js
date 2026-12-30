'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {existsSync,readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {runInNewContext}=require('node:vm');
const ArenaGame=require('../server/duel.js');
const ArenaMotion=require('../src/arena/movement.js');
const cues=require('../assets/arena/cues.json');
const script=readFileSync(resolve(__dirname,'../src/arena/sound.js'),'utf8');
const listener={x:0,y:10,z:0,yaw:0};
const right={...listener,x:20};

// Use a deterministic audio clock to inspect pending sources without timers.
function fixture(storage=new Map()) {
  const nodes=[],sources=[],events={},requests=[],rays=[];
  const state={ok:true,resumes:0,decodes:0,opened:0};
  const param=()=>({value:0,setTargetAtTime(value){this.value=value;}});
  function node(kind,...params) {
    const n={kind,outputs:[],connect(dest){this.outputs.push(dest);return dest;},disconnect(){this.outputs=[];}};
    for (const key of params) n[key]=param();
    nodes.push(n);
    return n;
  }
  const context={
    currentTime:1,state:'suspended',destination:{},
    async resume(){state.resumes++;this.state='running';},
    async decodeAudioData(){state.decodes++;return {duration:cues.air[0]+cues.air[1]+.0625};},
    createGain:()=>node('gain','gain'),
    createDelay:()=>node('delay','delayTime'),
    createBiquadFilter:()=>node('filter','frequency'),
    createStereoPanner:()=>node('pan','pan'),
    createChannelMerger:()=>node('merge'),
    createWaveShaper:()=>node('ceiling'),
    createDynamicsCompressor:()=>node('limiter','threshold','knee','ratio','attack','release'),
    createBufferSource(){
      const src=node('source','playbackRate');
      src.start=(time,offset,duration)=>{Object.assign(src,{time,offset,duration});sources.push(src);};
      src.stop=()=>{src.stopped=true;};
      return src;
    }
  };
  const document={hidden:false,addEventListener(key,fn){events[key]=fn;}};
  const window={AudioContext:function(){state.opened++;return context;}};
  const sandbox={
    window,document,ArenaGame,
    ArenaMotion:{...ArenaMotion,trace(w,m,p,dir,d){rays.push(dir);return m.distance?.(dir)??d;}},
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value))},
    async fetch(url){requests.push(url);return {ok:state.ok,arrayBuffer:async()=>null,json:async()=>cues};}
  };
  const create=runInNewContext(script+'\ncreateArenaSound',sandbox);
  const hide=value=>{document.hidden=value;events.visibilitychange();};
  const active=()=>sources.filter(src=>!src.stopped && src.outputs.length);
  return {create,state,storage,window,nodes,sources,requests,rays,context,hide,active};
}

test('gesture gating, blocked audio, retry and one shared decode',async()=>{
  const f=fixture();
  f.storage.set('arena-quiet','1');
  const s=f.create();
  s.setWorld({},{});
  s.unlock();f.hide(true);f.hide(false);
  assert.equal(f.state.opened,0);
  const Audio=f.window.AudioContext;
  f.window.AudioContext=function(){throw Error('Audio unavailable');};
  assert.doesNotThrow(()=>s.toggle());
  f.window.AudioContext=Audio;
  f.state.ok=false;await s.unlock();
  assert.equal(f.active().length,0);
  f.state.ok=true;await Promise.all([s.unlock(),s.unlock(),s.unlock()]);
  assert.equal(f.state.opened,1);
  assert.equal(f.state.decodes,1);
  assert.equal(f.requests.length,4);
  const [air]=f.active();
  assert.ok(air.loop);
  assert.equal(air.loopStart,cues.air[0]);
  assert.equal(air.loopEnd,cues.air[0]+cues.air[1]);
});

test('muting, switching maps and backgrounding discard scheduled audio and echo graphs',async()=>{
  const f=fixture(),s=f.create();
  const loading=s.unlock();
  s.setWorld({},{});s.toggle();await loading;
  assert.equal(f.active().length,0);
  assert.equal(f.storage.get('arena-quiet'),'1');
  s.toggle();s.listen(listener);
  const pending=s.play('scout',.6,1,right,.8,.13);
  s.magazineChange(5);
  s.cancelMagazine();
  assert.equal(f.active().length,3); // air, unmute click, distant scout
  assert.ok(f.sources.slice(-3).every(src=>src.stopped));
  s.magazineChange(3);s.toggle();
  assert.ok(pending.stopped);
  assert.equal(f.active().length,0);
  assert.equal(f.nodes.filter(n=>n.outputs.length).length,3); // master, compressor, ceiling
  s.toggle();s.magazineChange(2);f.hide(true);
  assert.equal(f.active().length,0);
  assert.equal(s.play('click'),undefined);
  f.context.state='interrupted';f.hide(false);
  assert.equal(f.state.resumes,2);
  assert.equal(f.active().length,1);
  assert.ok(f.active()[0].loop);
  s.shot(3);const result=s.play('win');
  s.setWorld(null,null);
  assert.deepEqual(f.active(),[result]);
  result.onended();
  assert.equal(f.active().length,0);
  assert.equal(f.state.decodes,1);
});

test('a blocked resume cannot accumulate gameplay sounds on a frozen clock',async()=>{
  const f=fixture(),s=f.create();
  await s.unlock();s.setWorld({},{});s.listen(listener);
  f.hide(true);
  const resume=f.context.resume;
  f.context.state='suspended';
  f.context.resume=async()=>{throw Error('Gesture required');};
  f.hide(false);
  for(let i=0;i<16;i++) {
    s.shot(1,right,1);s.play('vest',.6);s.step(null,false,true,i);
  }
  assert.ok(f.active().every(src=>src.loop));
  f.context.resume=resume;
  await s.unlock();
  s.shot(1,right,1);
  const reports=f.active().filter(src=>!src.loop);
  assert.equal(reports.length,1);
  assert.equal(reports[0].time,f.context.currentTime+20*ArenaMotion.METERS_PER_UNIT/343);
});

test('retry after a closed context reuses the decoded bank without stale voices',async()=>{
  const old=fixture(),s=old.create();
  await s.unlock();s.setWorld({},{});s.magazineChange(5);
  old.context.state='closed';
  old.window.AudioContext=function(){throw Error('Device unavailable');};
  s.toggle();
  assert.doesNotThrow(()=>s.toggle());
  assert.equal(old.active().length,0);
  const next=fixture();
  old.window.AudioContext=next.window.AudioContext;
  await s.unlock();
  assert.equal(next.state.opened,1);
  assert.equal(old.requests.length,2);
  assert.equal(old.state.decodes+next.state.decodes,1);
  assert.equal(next.active().length,1);
  assert.ok(next.active()[0].loop);
  assert.ok(s.play('click'));
});

test('volume is local to a device and independent of mute and backgrounding',async()=>{
  const f=fixture(),s=f.create(),initial=s.volume;
  await s.unlock();
  const master=f.nodes.find(n=>n.kind==='gain').gain;
  s.setVolume(0);assert.equal(s.volume,1);
  s.setVolume(101);assert.equal(s.volume,100);
  const full=master.value;
  s.setVolume(37);
  assert.ok(master.value>0 && master.value<full);
  s.toggle();s.setVolume(48);
  assert.equal(master.value,0);
  assert.equal(s.muted,true);
  const next=fixture(f.storage).create();
  assert.equal(next.volume,48);
  assert.equal(next.muted,true);
  const other=fixture().create();
  assert.equal(other.volume,initial);
  assert.equal(other.muted,false);
  s.toggle();
  const restored=master.value;
  assert.ok(restored>0 && restored<full);
  f.hide(true);assert.equal(master.value,0);
  f.hide(false);assert.equal(master.value,restored);
});

test('wall probes are throttled and directional, travel and pitch use the bank clock',async()=>{
  const f=fixture(),s=f.create();
  await s.unlock();
  s.setWorld({distance:dir=>dir[0]<-.5?12:undefined},{});
  s.listen(listener);s.listen(listener);
  assert.equal(f.rays.length,6);
  const [leftEcho,rightEcho]=f.nodes.filter(n=>n.kind==='delay');
  assert.ok(leftEcho.delayTime.value<rightEcho.delayTime.value);
  assert.ok(leftEcho.outputs[0].frequency.value>rightEcho.outputs[0].frequency.value);
  f.context.currentTime+=.23;s.listen(listener);
  assert.equal(f.rays.length,12);
  const src=s.play('carbine',.65,1.2,right,.5,.08);
  assert.equal(src.time,f.context.currentTime+(.08+20/(343/ArenaMotion.METERS_PER_UNIT)));
  assert.equal(src.playbackRate.value,1.2);
  assert.deepEqual([src.offset,src.duration],cues.carbine);
  assert.equal(s.play('carbine',1,1,{...right,x:-20}).outputs[0].frequency.value,880);
});

test('batched reports are staggered per shooter and cannot spill into the next round',async()=>{
  const f=fixture(),s=f.create();
  await s.unlock();s.setWorld({},{});s.listen(listener);
  const now=f.context.currentTime;
  const reports=()=>f.active().filter(src=>src.offset===cues.compact[0]).map(src=>src.time);
  for(let i=0;i<8;i++)s.shot(1,right,0);
  const burst=reports();
  assert.equal(burst.length,4);
  for(let i=1;i<burst.length;i++)assert.ok(burst[i]-burst[i-1]>.04);
  assert.ok(burst.at(-1)-burst[0]<.2);
  s.shot(1,right,7);s.shot(1);s.shot(1);
  const [other,first,second]=reports().slice(burst.length);
  assert.equal(other,burst[0]);
  assert.equal(first,now);
  assert.ok(second-first>.04);
  s.setWorld({},{});s.listen(listener);
  s.shot(1,right,0);s.shot(1);
  assert.deepEqual(reports(),[burst[0],now]);
});

test('eight-player bursts retain nearby shots and local feedback under contention',async()=>{
  const f=fixture(),s=f.create();
  await s.unlock();s.setWorld({},{});s.listen(listener);
  for (let i=0;i<7;i++) for(let j=0;j<9;j++) s.shot(1,{...right,x:300+i});
  assert.equal(f.active().length,37); // 36 remote voices plus the loop
  assert.ok(s.play('scout',.68,1,right));
  assert.equal(s.play('case',.03,1,{...right,x:500}),undefined);
  // Exercise the voice limit independently of the per-shooter timing cap.
  for(let i=0;i<12;i++) s.play('compact',.53,1,null,.8);
  const hit=s.play('impact',.31);
  assert.ok(hit);
  assert.equal(f.active().length,49);
  f.context.currentTime+=.4;
  assert.ok(s.play('heavy',.61,1,right));
  assert.equal(f.active().length,49);
  assert.ok(!hit.stopped);
  s.setWorld(null,null);
  assert.equal(f.active().length,0);
});

const chromium=process.env.CHROMIUM || '/usr/bin/chromium';
test('Chromium renders the real bank with per-ear timing, attenuation and peak control',
  {skip:!existsSync(chromium) && 'set CHROMIUM to the local browser executable'},async t=>{
    const browser=await require('playwright-core').chromium.launch({executablePath:chromium,chromiumSandbox:true,headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage();
    await page.addScriptTag({content:script});
    const mp3=readFileSync(resolve(__dirname,'../assets/arena/soundbank.mp3'),'base64');
    const data=await page.evaluate(async ({mp3,cues,scale})=>{
      const bank=await new OfflineAudioContext(2,48000,48000).decodeAudioData(
        Uint8Array.from(atob(mp3),c=>c.charCodeAt(0)).buffer);
      window.fetch=async()=>({ok:true,arrayBuffer:async()=>bank,json:async()=>cues});
      window.ArenaMotion={METERS_PER_UNIT:scale,clamp:(x,a,b)=>Math.max(a,Math.min(x,b)),
        trace:(w,map,o,d,dist)=>map.blocked?1:dist};
      async function render(x,z,blocked=false,burst=false,yaw=0) {
        const ctx=new OfflineAudioContext(2,48000,48000);
        ctx.resume=async()=>{};
        ctx.decodeAudioData=async b=>b;
        window.AudioContext=function(){return ctx;};
        const sound=createArenaSound();
        await sound.unlock();
        if (blocked || burst) sound.setWorld({blocked},{});
        sound.listen({x:0,y:0,z:0,yaw});
        if (burst) {
          for (let i=0;i<8;i++) for (let j=0;j<5;j++) {
            sound.play('heavy',.61,1,i?{x,y:0,z}:null,.8,j*.1);
          }
          for (let j=0;j<5;j++) sound.play('vest',.6,1,null,0,j*.1);
        } else sound.play('heavy',.61,1,{x,y:0,z});
        const out=await ctx.startRendering();
        return [0,1].map(channel=>{
          const samples=out.getChannelData(channel);
          const peak=samples.reduce((max,v)=>Math.max(max,Math.abs(v)),0);
          const index=samples.findIndex(v=>Math.abs(v)===peak);
          const rms=Math.sqrt(samples.reduce((sum,v)=>sum+v*v,0)/samples.length);
          return {peak,index,rms};
        });
      }
      return {left:await render(-24,0),right:await render(24,0),front:await render(0,-24),
        turned:await render(24,0,false,false,Math.PI),far:await render(0,-200),
        blocked:await render(0,-24,true),burst:await render(0,-12,false,true)};
    },{mp3,cues,scale:ArenaMotion.METERS_PER_UNIT});
    for (const [near,far] of [data.left,data.right.reverse(),data.turned]) {
      assert.ok(near.rms>2*far.rms);
      assert.ok(Math.abs(far.index-near.index-30)<=2);
    }
    assert.ok(Math.abs(data.front[0].rms-data.front[1].rms)<.0001);
    assert.ok(data.far[0].rms<data.front[0].rms*.3);
    assert.ok(data.blocked[0].rms<data.front[0].rms*.6);
    assert.ok(data.burst.every(c=>c.peak>.5 && c.peak<.98));
  });
