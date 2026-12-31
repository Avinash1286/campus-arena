'use strict';

// Run against build:arena. No microphone, voice server or cloud account required.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter,once}=require('node:events');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright-core');
const {createServer}=require('../tools/serve-arena');
const {openSpeech}=require('../server/sarvam');

let server,browser,origin;
before(async()=>{
  server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || process.env.CHROME ||
      ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync),
    chromiumSandbox:true,args:['--disable-3d-apis','--mute-audio']
  });
});
after(async()=>{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
});

// Install before the game captures either browser API. Keep the callbacks
// controllable so the test can deliver a late result after cancellation.
function fakeVoice() {
  Object.defineProperty(document,'fullscreenEnabled',{value:false});
  const probe=window.voiceProbe={starts:0,mics:0,sockets:[],sent:[],active:null};
  if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{
    probe.mics++;
    throw Error('Unexpected real microphone request');
  };
  class Source extends EventTarget {
    emit(e) {
      this.dispatchEvent(e);
      this['on'+e.type]?.(e);
    }
  }
  class Recognition extends Source {
    start() {
      if(probe.active)throw Error('Duplicate listening session');
      probe.starts++;
      probe.active=probe.last=this;
      queueMicrotask(()=>{if(probe.active===this)this.emit(new Event('start'));});
    }
    abort() {this.stop();}
    stop() {
      if(probe.active!==this)return;
      probe.active=null;
      queueMicrotask(()=>this.emit(new Event('end')));
    }
    result(text,final=true) {
      const item=Object.assign([{transcript:text,confidence:.97}],{isFinal:final});
      this.emit(Object.assign(new Event('result'),{resultIndex:0,results:[item]}));
      if(final)this.stop();
    }
  }
  window.SpeechRecognition=window.webkitSpeechRecognition=Recognition;
  const Native=window.WebSocket;
  class Socket extends Source {
    constructor(url,protocols) {
      super();
      this.url=new URL(url,location.href).href;
      if(new URL(this.url).host!==location.host)throw Error('Unexpected external socket');
      if([protocols].flat().join(',')!=='arena-roam-v1')return new Native(url,protocols);
      this.protocol='arena-roam-v1';
      this.readyState=Native.CONNECTING;
      this.bufferedAmount=0;
      probe.sockets.push(this);
      setTimeout(()=>{
        if(this.readyState!==Native.CONNECTING)return;
        this.readyState=Native.OPEN;
        this.emit(new Event('open'));
      },0);
    }
    send(data) {
      if(this.readyState!==Native.OPEN)throw Error('Voice request on a closed socket');
      probe.sent.push(JSON.parse(data));
    }
    reply(data) {this.emit(new MessageEvent('message',{data:JSON.stringify(data)}));}
    close() {
      if(this.readyState===Native.CLOSED)return;
      this.readyState=Native.CLOSED;
      queueMicrotask(()=>this.emit(new CloseEvent('close',{code:1000,wasClean:true})));
    }
  }
  for(const key of ['CONNECTING','OPEN','CLOSING','CLOSED'])Socket[key]=Socket.prototype[key]=Native[key];
  window.WebSocket=Socket;
}

async function open(t,phone=false,live=false) {
  const page=await browser.newPage({isMobile:phone,hasTouch:phone,serviceWorkers:'block',
    viewport:phone?{width:740,height:360}:{width:1200,height:720}});
  const errors=[];
  page.setDefaultTimeout(16000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('websocket',()=>errors.push('Opened a real socket'));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin)return route.continue();
    errors.push('Unexpected request to '+url.origin);
    return route.abort();
  });
  t.after(async()=>{
    const mics=await page.evaluate(()=>window.voiceProbe?.mics);
    await page.close();
    assert.equal(mics,0);
    assert.deepEqual(errors,[]);
  });
  await page.addInitScript(fakeVoice);
  await page.goto(origin);
  if(live)await page.evaluate(()=>{document.documentElement.dataset.voice='live';});
  await page.selectOption('#quality','lite');
  const activate=id=>phone?page.tap(id):page.click(id);
  await activate('#roam');
  await page.waitForSelector('#game[data-phase=play]');
  await page.waitForSelector('#localTalk:visible');
  assert.match(await page.innerText('#localName'),/Tara/i);
  assert.deepEqual(await usage(page),{starts:0,sockets:0,asks:[]});
  return page;
}

const usage=page=>page.evaluate(()=>({
  starts:voiceProbe.starts,sockets:voiceProbe.sockets.length,
  asks:voiceProbe.sent.filter(m=>m.type==='ask')
}));
const listening=(page,active)=>page.waitForFunction(value=>!!voiceProbe.active===value,active);
async function checkAsk(page,text) {
  await page.waitForFunction(()=>voiceProbe.sent.some(m=>m.type==='ask'));
  const {asks}=await usage(page);
  assert.equal(typeof asks[0].audio,'boolean');
  assert.deepEqual(asks,[{type:'ask',npc:'tara',text,audio:asks[0].audio}]);
}
async function reply(page,text) {
  await page.evaluate(text=>{
    const socket=voiceProbe.sockets.at(-1);
    socket.reply({type:'caption',text});
    socket.reply({type:'done'});
  },text);
  await page.locator('#localChat').getByText(text,{exact:false}).waitFor();
}

test('stopping near Tara starts one live greeting and keeps its socket for a natural follow-up',async t=>{
  const page=await open(t,true,true);
  await page.waitForFunction(()=>voiceProbe.sent.length);
  const offered=await page.evaluate(()=>voiceProbe.sent);
  assert.deepEqual(offered,[{type:'greet',npc:'tara',audio:true,day:'midday',approach:'standing'}]);
  assert.deepEqual(await usage(page),{starts:0,sockets:1,asks:[]});
  await reply(page,'I have two shortcuts. How attached are you to punctuality?');
  await page.tap('#localType');
  await page.fill('#localText','Take the scenic one.');
  await page.tap('#localSend');
  await checkAsk(page,'Take the scenic one.');
  assert.equal((await usage(page)).sockets,1);
  await reply(page,'Excellent. You can admire the same tree three times.');
  await page.tap('#menu');await page.tap('#resume');
  await page.waitForTimeout(1450);
  assert.equal(await page.evaluate(()=>voiceProbe.sent.length),2);
});

test('talking first preempts the automatic call and a late greeting cannot replace a typed draft',async t=>{
  const page=await open(t,false,true);
  await page.keyboard.press('Tab');
  await listening(page,true);
  await page.waitForTimeout(1400);
  assert.deepEqual(await usage(page),{starts:1,sockets:0,asks:[]});
  await page.keyboard.press('Tab');
  await page.click('#menu');await page.click('#resume');
  await page.waitForFunction(()=>voiceProbe.sent.some(m=>m.type==='greet'));
  await page.keyboard.press('Enter');
  await page.fill('#localText','My draft');
  await page.evaluate(()=>voiceProbe.sockets[0].reply({type:'caption',text:'Too late'}));
  assert.equal(await page.inputValue('#localText'),'My draft');
  assert.doesNotMatch(await page.textContent('#localChat'),/Too late/);
  assert.ok(await page.evaluate(()=>voiceProbe.sockets[0].readyState===WebSocket.CLOSED));
});

test('Tab near Tara sends only the final transcript and shows the returned caption',async t=>{
  const page=await open(t);
  await page.keyboard.press('Tab');
  await listening(page,true);
  await page.evaluate(()=>voiceProbe.active.result('Where is',false));
  assert.deepEqual((await usage(page)).asks,[]);
  const text='Where is the library?';
  await page.evaluate(text=>voiceProbe.active.result(text),text);
  await checkAsk(page,text);
  await reply(page,'Follow the path beyond the main gate.');
  await page.click('#menu');
  await page.click('#exit');
  await page.waitForSelector('#home:visible');
  await page.waitForFunction(()=>voiceProbe.sockets.every(s=>s.readyState===WebSocket.CLOSED));
  assert.equal(await page.isVisible('#localChat'),false);
});

test('streamed WAV chunks play before done, join on the audio clock and stop on interruption',async t=>{
  // Feed synthetic 24 kHz mono PCM through the server's real WAV framing.
  const frames=[],provider=new EventEmitter();
  provider.send=provider.close=provider.terminate=()=>{};
  const speech=openSpeech({key:'test',speaker:'shubh',connect:()=>provider,
    voice:bytes=>frames.push(bytes.toString('base64'))});
  t.after(speech.close);
  const result=speech.speak('Follow me.');
  provider.emit('open');
  const send=event=>provider.emit('message',Buffer.from(JSON.stringify(event)),false);
  for(const seconds of [.5,3,.75]) {
    const pcm=Buffer.alloc(24000*2*seconds);
    pcm.writeInt16LE(100);
    send({type:'audio',data:{content_type:'audio/pcm',audio:pcm.toString('base64')}});
  }
  send({type:'event',data:{event_type:'final'}});
  await result;

  const page=await open(t);
  await page.keyboard.press('Enter');
  await page.fill('#localText','Which way?');
  await page.keyboard.press('Enter');
  await checkAsk(page,'Which way?');
  await page.evaluate(frames=>{
    // Let Chromium decode and play on its real (muted) audio device.
    const clips=voiceProbe.clips=[],start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args) {
      start.apply(this,args);
      if(args.length!==1 || this.buffer.numberOfChannels!==1)return;
      const clip={time:args[0],duration:this.buffer.duration,ended:false,stopped:false};
      clips.push(clip);
      this.addEventListener('ended',()=>{clip.ended=true;});
      const stop=this.stop;
      this.stop=(...args)=>{clip.stopped=true;stop.apply(this,args);};
    };
    const socket=voiceProbe.sockets.at(-1);
    socket.reply({type:'caption',text:'Follow me.'});
    for(const frame of frames) {
      const data=Uint8Array.from(atob(frame),c=>c.charCodeAt(0)).buffer;
      socket.emit(new MessageEvent('message',{data}));
    }
  },frames);
  await page.waitForFunction(()=>voiceProbe.clips[0]?.ended);
  const clips=await page.evaluate(()=>voiceProbe.clips);
  assert.deepEqual(clips.map(c=>c.duration),[.5,3,.75]);
  assert.equal(clips[1].time,clips[0].time+clips[0].duration);
  assert.equal(clips[2].time,clips[1].time+clips[1].duration);
  assert.deepEqual(clips.map(c=>c.ended),[true,false,false]);
  assert.equal(await page.evaluate(()=>{
    voiceProbe.sockets.at(-1).reply({type:'done'});
    return voiceProbe.clips.some(c=>c.stopped);
  }),false);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#localText:focus');
  assert.deepEqual(await page.evaluate(()=>voiceProbe.clips.map(c=>c.stopped)),[false,true,true]);
});

test('Enter lets a nearby player type without starting recognition, then leaving cancels the turn',async t=>{
  const page=await open(t);
  await page.keyboard.press('Enter');
  const entry=page.locator('#localText');
  await entry.waitFor();
  assert.ok(await entry.evaluate(el=>el===document.activeElement));
  const text='Where can I study?';
  await page.keyboard.type(text);
  assert.equal(await entry.inputValue(),text);
  assert.deepEqual((await usage(page)).asks,[]);
  await page.keyboard.press('Enter');
  await checkAsk(page,text);
  assert.equal((await usage(page)).starts,0);
  await page.click('#menu');
  await page.waitForFunction(()=>voiceProbe.sent.some(m=>m.type==='cancel') ||
    voiceProbe.sockets.every(s=>s.readyState===WebSocket.CLOSED));
  await page.click('#exit');
  await page.waitForSelector('#home:visible');
  await page.evaluate(()=>voiceProbe.sockets.at(-1).reply({type:'caption',text:'Late answer'}));
  assert.equal(await page.isVisible('#localChat'),false);
});

test('denying the mic while pointer locked opens text entry and ignores late voice results',async t=>{
  const page=await open(t);
  await page.mouse.click(600,320);
  await page.waitForFunction(()=>document.pointerLockElement===document.getElementById('game'));
  await page.keyboard.press('Tab');
  await listening(page,true);
  await page.evaluate(()=>{
    const rec=voiceProbe.active;
    rec.emit(Object.assign(new Event('error'),{error:'not-allowed'}));
    rec.stop();
  });
  await listening(page,false);
  await page.waitForSelector('#localText:focus');
  assert.match(await page.innerText('#localStatus'),/blocked/i);
  const text='Which way to the court?';
  await page.keyboard.type(text);
  await page.evaluate(()=>voiceProbe.last.result('Discard this late transcript'));
  assert.equal(await page.inputValue('#localText'),text);
  assert.deepEqual(await usage(page),{starts:1,sockets:0,asks:[]});
  await page.keyboard.press('Enter');
  await checkAsk(page,text);
});

test('Tab, the menu and walking out of range release recognition and ignore stale speech',async t=>{
  const page=await open(t);
  for(const cancel of ['Tab','menu','distance']) {
    await page.keyboard.press('Tab');
    await listening(page,true);
    if(cancel==='Tab')await page.keyboard.press('Tab');
    else if(cancel==='menu')await page.click('#menu');
    else {
      // Spawn is just within range. Walk away using real gameplay input.
      await page.keyboard.down('s');
      try {await page.waitForSelector('#localTalk',{state:'hidden'});}
      finally {await page.keyboard.up('s');}
    }
    await listening(page,false);
    await page.evaluate(()=>voiceProbe.last.result('Discard me'));
    if(cancel==='menu') {
      // Observe the end of the same keydown so a fast frame cannot hide a race.
      await page.evaluate(()=>window.addEventListener('keydown',()=>{
        voiceProbe.readyOnResume=!document.getElementById('localChat').hidden;
      },{once:true}));
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(()=>voiceProbe.readyOnResume),true);
    }
  }
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await page.isVisible('#localText'),false);
  const {starts,asks}=await usage(page);
  assert.equal(starts,3);
  assert.deepEqual(asks,[]);
});

test('landscape touch can talk to Tara, then battle Tab opens scores without voice',async t=>{
  const page=await open(t,true);
  await page.tap('#localType');
  await page.fill('#localText','Discard this draft');
  await page.tap('#localCancel');
  await page.waitForSelector('#localText',{state:'hidden'});
  assert.deepEqual(await usage(page),{starts:0,sockets:0,asks:[]});
  await page.tap('#localTalk');
  await listening(page,true);
  const text='What is nearby?';
  await page.evaluate(text=>voiceProbe.active.result(text),text);
  await checkAsk(page,text);
  await reply(page,'You are by the main gate.');
  await page.tap('#menu');
  await page.tap('#exit');
  const beforeBattle=await usage(page);
  await page.tap('#practice');
  await page.waitForSelector('#ready:enabled');
  await page.selectOption('#botCount','1');
  await page.tap('#ready');
  await page.waitForSelector('#game[data-phase=play]');
  assert.equal(await page.isVisible('#localChat'),false);
  await page.keyboard.down('Tab');
  try {await page.waitForSelector('#table:visible');}
  finally {await page.keyboard.up('Tab');}
  await page.keyboard.press('Enter');
  assert.equal(await page.isVisible('#localText'),false);
  assert.deepEqual(await usage(page),beforeBattle);
});
