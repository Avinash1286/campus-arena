'use strict';

// One gapless bank, decoded once after a player gesture. The mixer lives
// across matches, while the ambience, reflections and voices belong to a map.
function createArenaSound() {
  let context,master,bank,cues,promise,ambience,listener,world,walker,muted=false;
  let echo,nextProbe=0,magazine=[],lastDraw,latch,stopSpeech;
  const reflections=[],voices=new Set();
  const nextReport=new Float64Array(9);
  const SPEED_OF_SOUND=343/ArenaMotion.METERS_PER_UNIT;
  const MASTER=.68,SPATIAL_LIMIT=36,VOICE_LIMIT=48;
  // Seconds from the cue start to just before each recorded transient.
  // Pull the automatic tails down before the following shot so the player
  // can distinguish the rhythm as well as a confirmed hit during a burst.
  const reports=[
    {lead:.005,level:.75,hold:.047,tail:.76,send:.64}, // Kestrel
    {lead:.007,level:.66,hold:.028,tail:.57,send:.43}, // Swift
    {lead:0,level:.82,hold:.075,tail:.92,send:.88},    // Breaker
    {lead:.01,level:.77,hold:.071,tail:.91,send:.87},  // Lynx
    {lead:.009,level:.91,hold:.03,tail:.8,send:.5},    // Finch
    {lead:.009,level:.73,hold:.046,tail:.49,send:.58} // Bison
  ];
  const leadIn={vest:.029,stone:.011,impact:.007};
  // Select a short mechanical gesture from the recorded handling cues.
  // Keep the initial contact and latch, without the rest of the reload.
  const draws=[
    {name:'equip',    lead:.036, span:.22, rate:1.01, level:.45}, // Kestrel
    {name:'smallDraw',lead:.056, span:.24, rate:1.25, level:.36}, // Swift
    {name:'rack',     lead:.057, span:.26, rate:.98,  level:.51}, // Breaker
    {name:'bolt',     lead:.399, span:.59, rate:1.5,  level:.47}, // Lynx
    {name:'smallDraw',lead:.055, span:.25, rate:.88,  level:.35}, // Finch
    {name:'belt',     lead:1.02, span:.32, rate:.91,  level:.37}  // Bison
  ];
  let volume=100;
  try {
    muted=localStorage.getItem('arena-quiet')==='1';
    const level=Number(localStorage.getItem('arena-volume'));
    if (level>=1 && level<=100) volume=level;
  } catch {}
  const paused=()=>context?.state!=='running' && !context?.startRendering;
  const gain=()=>MASTER*volume/100;
  function setVolume(value) {
    if (!Number.isFinite(value)) return;
    volume=Math.max(1,Math.min(100,Math.round(value)));
    try {localStorage.setItem('arena-volume',String(volume));} catch {}
    if (master && !muted && !document.hidden) master.gain.setTargetAtTime(gain(),context.currentTime,.019);
  }

  function mixer() {
    const Audio=window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    // A browser may disallow audio entirely. Gameplay still works.
    try {
      context=new Audio({latencyHint:'interactive'});
      master=context.createGain();
      master.gain.value=gain();
      const limiter=context.createDynamicsCompressor();
      limiter.threshold.value=-11;limiter.knee.value=10;limiter.ratio.value=8;
      limiter.attack.value=.001;limiter.release.value=.18;
      // The compressor can overshoot on simultaneous reports. Round off
      // peaks above .75 and leave quieter samples unchanged.
      const ceiling=context.createWaveShaper();
      ceiling.curve=Float32Array.from({length:2049},(_,i)=>{
        const x=i/1024-1;
        return Math.abs(x)<.75?x:Math.sign(x)*(.75+.23*Math.tanh((Math.abs(x)-.75)/.23));
      });
      master.connect(limiter).connect(ceiling).connect(context.destination);
    } catch {
      context?.close().catch(()=>{});
      context=master=null;
    }
  }
  function unlock() {
    if (muted || document.hidden) return;
    if (context?.state==='closed') {
      clear();context=master=null;
    }
    if (!context) mixer();
    if (!context) return;
    if (context.state!=='running') context.resume().catch(()=>{});
    if (bank) startAir();
    if (!promise) {
      const get=async url=>{
        const response=await fetch(url);
        if (!response.ok) throw new Error('Missing '+url);
        return response;
      };
      promise=Promise.all([
        get('soundbank.mp3').then(r=>r.arrayBuffer()).then(b=>context.decodeAudioData(b)),
        get('cues.json').then(r=>r.json())
      ]).then(([b,c])=>{
        if (!c.air || c.air[0]+c.air[1]>b.duration) throw new Error('Incomplete sound bank');
        bank=b;cues=c;startAir();
      }).catch(()=>{promise=null;});
    }
    return promise;
  }

  function startAir() {
    if (!context || !world || ambience || !bank || muted || document.hidden) return;
    const [start,length]=cues.air;
    const src=context.createBufferSource(),level=context.createGain();
    src.buffer=bank;src.loop=true;
    src.loopStart=start;src.loopEnd=start+length;
    level.gain.value=.076;
    src.connect(level).connect(master);
    src.start(0,start);
    ambience={src,level};
    // Downmix the send before panning each return towards its own wall.
    echo=context.createGain();
    echo.channelCount=1;echo.channelCountMode='explicit';
    for (const [time,pan,gain] of [[.059,-.6,.23],[.112,.6,.15],[.172,-.25,.085]]) {
      const delay=context.createDelay(.25);delay.delayTime.value=time;
      const low=context.createBiquadFilter();low.frequency.value=2300;
      const level=context.createGain();level.gain.value=gain;
      const stereo=context.createStereoPanner?.() || context.createGain();
      if (stereo.pan) stereo.pan.value=pan;
      echo.connect(delay).connect(low).connect(stereo).connect(level).connect(master);
      reflections.push({delay,level,low,stereo});
    }
    nextProbe=0;
  }
  function clear(keepResult=false) {
    stopSpeech?.();
    nextReport.fill(0);
    magazine=[];lastDraw=null;
    for (const v of voices) {
      // rooms.js starts the result cue immediately before hiding the game.
      if (keepResult && (v.name==='win' || v.name==='loss')) continue;
      stop(v);
    }
    if (ambience) {
      ambience.src.stop();ambience.src.disconnect();ambience.level.disconnect();
      ambience=null;
      echo.disconnect();echo=null;
      for (const r of reflections) for (const node of Object.values(r)) node.disconnect();
      reflections.length=0;
    }
  }
  // Six ear-height rays estimate the earliest left, right and diffuse returns.
  // This is separate from the straight-line travel time of a distant report.
  function listen(p) {
    listener=p;
    if (!echo || !walker || context.currentTime<nextProbe) return;
    const now=context.currentTime;
    nextProbe=now+.225;
    const spans=[176,176,176];
    for(let i=0;i<6;i++) {
      const a=p.yaw+i*Math.PI/3;
      const d=ArenaMotion.trace(walker,world,p,[Math.sin(a),0,-Math.cos(a)],176);
      const channel=i===0 || i===3?2:i<3?1:0;
      spans[channel]=Math.min(spans[channel],d);
    }
    for(const [i,r] of reflections.entries()) {
      const gap=spans[i];
      const t=ArenaMotion.clamp(gap*2/SPEED_OF_SOUND+.011+i*.008,.018,.208);
      const proximity=1-gap/176;
      r.delay.delayTime.setTargetAtTime(t,now,.13);
      r.low.frequency.setTargetAtTime(1550+proximity*1980,now,.13);
      r.level.gain.setTargetAtTime((.049+.188*proximity)*(i===2?.66:1),now,.108);
    }
  }

  // Stereo recordings can favor an ear even straight ahead. Treat each
  // remote event as a mono point source, with equal-power gains and up to
  // 0.63 ms of extra travel to the far ear. Keep local cues in stereo.
  function spatialize(src,nodes,x,z,dist,blocked) {
    const cos=Math.cos(listener.yaw),sin=Math.sin(listener.yaw);
    const side=(cos*x+sin*z)/dist,behind=Math.max(0,(cos*z-sin*x)/dist);
    const low=context.createBiquadFilter();
    low.channelCount=1;low.channelCountMode='explicit';
    low.frequency.value=blocked?880:Math.max(1850,18200/(1+dist/160+behind*2));
    src.connect(low);
    nodes.push(low);
    if (Math.abs(side)<.01) return low;
    const stereo=context.createChannelMerger(2);
    nodes.push(stereo);
    for(let i=0;i<2;i++) {
      const ear=context.createGain(),lateral=i?side:-side;
      ear.gain.value=Math.sqrt(1+.84*lateral);
      nodes.push(ear);
      let input=low;
      if (lateral<0) {
        const lag=context.createDelay(.001);
        lag.delayTime.value=-lateral*.00063;
        input=input.connect(lag);
        nodes.push(lag);
      }
      input.connect(ear).connect(stereo,0,i);
    }
    return stereo;
  }

  function release(v) {
    voices.delete(v);
    if (v.src===lastDraw) lastDraw=null;
    v.src.onended=null;
    for (const node of v.nodes) node.disconnect();
  }
  function stop(v) {
    v.src.stop();
    release(v);
  }
  // Seven automatic weapons can fill the budget in well under a second.
  // Reserve local feedback and prefer a new transient over a quiet tail.
  function reserve(positional,level,now) {
    if (voices.size<(positional?SPATIAL_LIMIT:VOICE_LIMIT)) return true;
    let victim,remote=0,lowest=positional?level:Infinity;
    for (const v of voices) {
      if (v.positional) remote++;
      else if (positional) continue;
      const remaining=ArenaMotion.clamp((v.end-now)/v.duration,0,1);
      const priority=(v.positional?0:1)+v.level*remaining*remaining;
      if (priority<lowest) {lowest=priority;victim=v;}
    }
    if (remote<SPATIAL_LIMIT && voices.size<VOICE_LIMIT) return true;
    if (!victim) return false;
    stop(victim);
    return true;
  }
  function play(name,level=1,rate=1,at=null,reflection=0,delay=0,shape=null) {
    if (!context || muted || document.hidden || (at && !listener)) return;
    if (!shape?.buffer && (!bank || paused() || !cues[name])) return;
    const now=context.currentTime;
    let x,z,dist,blocked;
    if (at) {
      x=at.x-listener.x;z=at.z-listener.z;
      const y=at.y-listener.y;
      dist=Math.max(.1,Math.hypot(x,y,z));
      blocked=walker && ArenaMotion.trace(walker,world,listener,[x/dist,y/dist,z/dist],dist)<dist-.5;
      level*=Math.min(1,35/(dist+8))*(blocked?.35:1);
      delay+=Math.min(dist/SPEED_OF_SOUND,.26);
    }
    if (!reserve(!!at,level,now)) return;
    const [start,length]=shape?.buffer ? [0,shape.buffer.duration] : cues[name],src=context.createBufferSource();
    const skip=shape?.lead ?? leadIn[name] ?? 0;
    const span=Math.min(length-skip,shape?.span ?? length),duration=span/rate;
    src.buffer=shape?.buffer || bank;src.playbackRate.value=rate;
    const gain=context.createGain(),nodes=[src,gain];
    gain.gain.value=level;
    if(shape?.hold)gain.gain.setTargetAtTime(level*shape.tail,now+delay+shape.hold/rate,.017);
    if(shape?.span)gain.gain.setTargetAtTime(0,now+delay+duration-.018,.003);
    const node=at?spatialize(src,nodes,x,z,dist,blocked):src;
    node.connect(gain).connect(master);
    if (reflection>0 && echo) {
      const send=context.createGain();
      send.gain.value=reflection;
      gain.connect(send).connect(echo);
      nodes.push(send);
    }
    const voice={src,nodes,name,level,positional:!!at,end:now+delay+duration,duration};
    voices.add(voice);
    src.onended=()=>release(voice);
    src.start(now+delay,start+skip,span);
    return src;
  }
  // A first loadout click can precede both the audio context resuming and
  // the MP3 download. Emit a short two-part metal catch immediately through
  // the same mixer. No queued previews can spill into the next selection.
  function initialLatch() {
    if (latch) return latch;
    const rate=context.sampleRate;
    latch=context.createBuffer(1,Math.ceil(rate*.11),rate);
    const pcm=latch.getChannelData(0);
    for(const [at,level] of [[0,.6],[.046,.96]]) {
      const offset=Math.round(at*rate);
      for(let i=offset;i<pcm.length;i++) {
        const t=(i-offset)/rate;
        const metal=Math.sin(10960*t)+.48*Math.sin(21471*t);
        pcm[i]+=level*(.47*(Math.random()*2-1)*Math.exp(-355*t)+.24*metal*Math.exp(-132*t));
      }
    }
    return latch;
  }
  function drawWeapon(slot,pos=null) {
    const cue=draws[slot];
    if (!cue || muted || document.hidden || !context || context.state==='closed' || (world && paused())) return;
    if (!pos && lastDraw) {
      for(const voice of voices) if(voice.src===lastDraw) stop(voice);
      lastDraw=null;
    }
    if (!pos && (!bank || paused())) {
      lastDraw=play('latch',.45,cue.rate,null,0,0,{buffer:initialLatch()});
      return;
    }
    const src=play(cue.name,cue.level*(pos ? .65 : 1),cue.rate,pos,.12,0,cue);
    if(!pos)lastDraw=src;
  }
  function cancelMagazine() {
    for (const v of voices) if (magazine.includes(v.src)) stop(v);
    magazine=[];
  }
  function magazineChange(slot) {
    cancelMagazine();
    const length=ArenaGame.WEAPONS[slot].reload/60;
    // Separate the ejection and seating sounds. Pitch stays natural on
    // longer swaps, and a weapon change cancels queued mechanical noises.
    if(slot===2) {
      magazine=[play('reload',.28,1.09,null,.12,.045),play('rack',.38,.98,null,.19,length-.54)];
    } else if(slot===5) {
      magazine=[play('out',.36,.88,null,.11,.02),play('belt',.46,.95,null,.14,.62),
        play('rack',.33,.84,null,.14,length-.66)];
    } else {
      const speed=[1,1.08,1,.92,1.13][slot];
      magazine=[play('out',.39,speed,null,.09,.015),
        play('into',.46,speed,null,.13,length*.51)];
      if(slot===3)magazine.push(play('bolt',.24,1.56,null,.14,length-.78));
    }
  }
  function sync() {
    if (muted || document.hidden) clear();
    else {unlock();startAir();}
    if (master) master.gain.setTargetAtTime(muted || document.hidden?0:gain(),context.currentTime,.019);
  }
  function toggle() {
    muted=!muted;
    try {localStorage.setItem('arena-quiet',muted?'1':'0');} catch {}
    sync();
    if (!muted) play('click',.25);
  }
  document.addEventListener('visibilitychange',()=>{if (context || document.hidden) sync();});
  window.addEventListener?.('pagehide',()=>stopSpeech?.());

  function createSpeechStream(signal) {
    stopSpeech?.();
    const pending=new Set();
    let queue=Promise.resolve(),until=0;
    function cancel() {
      signal.removeEventListener('abort',cancel);
      stopSpeech=null;
      for (const stop of pending) stop();
    }
    stopSpeech=cancel;
    if (signal.aborted) cancel();
    else signal.addEventListener('abort',cancel,{once:true});
    const active=()=>stopSpeech===cancel && !muted && !document.hidden && !paused();

    // Serialize decoding and scheduling, never playback. Each message is a
    // complete WAV (or legacy MP3), so the browser can resample to our mixer.
    return function enqueue(bytes) {
      if (!active()) return Promise.resolve();
      return new Promise(resolve=>{
        let source;
        function finish() {
          if (!pending.delete(stop)) return;
          if (source) {source.onended=null;source.disconnect();}
          resolve();
        }
        function stop() {
          if (source) source.stop();
          finish();
        }
        pending.add(stop);
        queue=queue.then(async()=>{
          if (!active()) return finish();
          const clip=await context.decodeAudioData(bytes);
          if (!active()) return finish();
          source=context.createBufferSource();
          source.buffer=clip;
          source.connect(master);
          source.onended=finish;
          // Buffer briefly on startup or underrun, then join sample to sample.
          const now=context.currentTime,start=until>now?until:now+.035;
          source.start(start);
          until=start+clip.duration;
        }).catch(finish);
      });
    };
  }
  return {unlock,createSpeechStream,play,drawWeapon,toggle,setVolume,get volume(){return volume;},magazineChange,cancelMagazine,get muted(){return muted;},
    setWorld(map,w){clear(!map);world=map;walker=w;listener=null;startAir();},
    listen,
    shot(slot,pos,source=pos ? -1 : 8) {
      const report=reports[slot],gun=ArenaGame.WEAPONS[slot];
      // A single render frame or late network reply can contain several
      // shots from one player. Preserve the rhythm without delaying others.
      let delay=0;
      if (source>=0 && source<nextReport.length && bank && !paused() && !muted && !document.hidden) {
        const now=context.currentTime;
        delay=Math.max(0,nextReport[source]-now);
        if (delay>.19) return;
        nextReport[source]=now+delay+Math.min(.072,gun.interval/60*.82);
      }
      const src=play(gun.key,report.level,.972+Math.random()*.055,pos,report.send,delay,report);
      // Match the audible clacks to the animated pump and bolt. Skip
      // mechanisms if the associated report was dropped from the mix.
      if(!src)return;
      if(slot===2)play('rack',.31,.99,pos,.13,.145+delay);
      if(slot===3)play('bolt',.27,1.7,pos,.135,.068+delay);
    },
    step(pos,grass,sprint,index) {
      play((grass?'grass':'step')+index%4,sprint?.24:.16,.91+Math.random()*.18,pos,.26);
    }};
}
