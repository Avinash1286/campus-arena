'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {getEventListeners}=require('node:events');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const script=readFileSync(require.resolve('../src/arena/sound.js'),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

async function fixture() {
  const sources=[];
  const node=()=>({connect(dest){this.output=dest;return dest;},disconnect(){this.output=null;}});
  const master={...node(),gain:{setTargetAtTime(){}}};
  const context={
    state:'running',currentTime:1,destination:{},
    createGain:()=>master,
    createDynamicsCompressor:()=>({...node(),threshold:{},knee:{},ratio:{},attack:{},release:{}}),
    createWaveShaper:node,
    async decodeAudioData(bytes) {
      if (!bytes.byteLength) throw Error('Bad audio');
      return {duration:.25,bytes};
    },
    createBufferSource() {
      return {...node(),start(time){this.time=time;sources.push(this);},stop(){this.stopped=true;}};
    }
  };
  const window=new EventTarget(),document=new EventTarget();
  window.AudioContext=function(){return context;};
  const sound=runInNewContext(script+'\ncreateArenaSound()',{
    window,document,ArenaMotion:{METERS_PER_UNIT:1},fetch:async()=>({ok:false})
  });
  await sound.unlock();
  const abort=new AbortController();
  const enqueue=sound.createSpeechStream(abort.signal);
  return {sound,abort,enqueue,sources,master,context,window,document};
}

test('speech schedules adjacent chunks in order before the first ends, with per-chunk completion',async()=>{
  const {enqueue,sources,master,context}=await fixture();
  const first=new ArrayBuffer(100),second=new ArrayBuffer(200);
  const ended=[];
  const a=enqueue(first).then(()=>ended.push(1));
  const b=enqueue(second).then(()=>ended.push(2));
  await flush();
  assert.deepEqual(ended,[]);
  assert.equal(sources.length,2);
  const [one,two]=sources;
  assert.equal(one.buffer.bytes,first);
  assert.equal(two.buffer.bytes,second);
  assert.equal(one.output,master);
  assert.ok(one.time>context.currentTime && one.time<context.currentTime+.1);
  assert.equal(two.time,one.time+one.buffer.duration);
  one.onended();
  await a;
  assert.equal(one.output,null);
  assert.deepEqual(ended,[1]);
  two.onended();
  await b;
  assert.deepEqual(ended,[1,2]);
  context.currentTime=3;
  await enqueue(new ArrayBuffer(0)); // A decode error must not break the queue.
  const c=enqueue(new ArrayBuffer(300));
  await flush();
  assert.ok(sources[2].time>context.currentTime);
  sources[2].onended();
  await c;
});

for (const reason of ['abort','mute','hide','pagehide','leave','replace']) {
  test('speech stops playing and scheduled sources, drops late decodes on '+reason,async()=>{
    const {sound,abort,enqueue,sources,context,document,window}=await fixture();
    const playing=enqueue(new ArrayBuffer(100)),scheduled=enqueue(new ArrayBuffer(200));
    await flush();
    let finishDecode;
    context.decodeAudioData=()=>new Promise(resolve=>{finishDecode=resolve;});
    const decoding=enqueue(new ArrayBuffer(300)),queued=enqueue(new ArrayBuffer(400));
    await flush();
    switch (reason) {
      case 'abort':abort.abort();break;
      case 'mute':sound.toggle();sound.toggle();break;
      case 'hide':
        document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));
        document.hidden=false;document.dispatchEvent(new Event('visibilitychange'));break;
      case 'pagehide':window.dispatchEvent(new Event('pagehide'));break;
      case 'leave':sound.setWorld(null,null);break;
      case 'replace':sound.createSpeechStream(new AbortController().signal);break;
    }
    await Promise.all([playing,scheduled,decoding,queued]);
    assert.equal(getEventListeners(abort.signal,'abort').length,0);
    finishDecode({duration:.25});
    await enqueue(new ArrayBuffer(500));
    await flush();
    assert.equal(sources.length,2);
    assert.ok(sources.every(s=>s.stopped && !s.output && !s.onended));
  });
}
