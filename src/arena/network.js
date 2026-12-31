'use strict';

const ArenaNetwork=(()=>{
  function meter(label) {
    let rtt=null, jitter=0, rate=0, samples=0, start=performance.now();
    return {tick(sent) {
      const now=performance.now();
      if (sent!==undefined) {
        const elapsed=Math.max(0,now-sent);
        jitter=jitter*.84+Math.abs(elapsed-(rtt ?? elapsed))*.16;
        rtt=rtt===null ? elapsed : rtt*.8+elapsed*.2;
      }
      if (++samples && now-start>=1000) {rate=samples*1000/(now-start);samples=0;start=now;}
    },get stats(){return {label,rtt,jitter,rate};}};
  }
  function merge(previous,input) {
    if (!previous || previous.round!==input.round || previous.life!==input.life) return input;
    return {...input,fire:input.fire || previous.fire,reload:input.reload || previous.reload,
      jump:input.jump || previous.jump};
  }
  function socket() {
    let ws,timeout,ping,last=0,next;
    const clock=meter('Socket');
    const write=data=>{
      if (ws.readyState===WebSocket.OPEN && ws.bufferedAmount<8192) ws.send(JSON.stringify(data));
    };
    const channel={
      get stats(){return clock.stats;},
      open(enter) {
        // Only the split deployment sets this value, together with its CSP.
        // Local servers and the headless load harness keep their own origin.
        const endpoint=globalThis.document?.documentElement?.dataset?.socket;
        const url=new URL(endpoint || '/ws',location.href);
        if (!endpoint) url.protocol=location.protocol==='https:'?'wss:':'ws:';
        ws=new WebSocket(url);
        timeout=setTimeout(()=>channel.lost(),10000);
        ws.onopen=()=>{
          clearTimeout(timeout);write({...enter,compact:true});
          const measure=()=>write({type:'ping',sent:performance.now()});
          measure();ping=setInterval(measure,1600);
        };
        ws.onmessage=e=>{
          const m=ArenaWire.expand(JSON.parse(e.data));
          if (m.type==='pong') return clock.tick(m.sent);
          if (m.type==='state') clock.tick();
          channel.receive(m);
        };
        ws.onclose=()=>channel.lost();
      },
      send(data) {
        if (data.type!=='input') return write(data);
        next=merge(next,data);
        const now=performance.now();
        if (now-last<29 && !data.jump && !data.reload && !(data.fire && now-last>12)) return;
        if (now-last<10) return;
        write(next);last=now;next=null;
      },
      close(leaving) {
        clearTimeout(timeout);clearInterval(ping);
        ws.onclose=null;
        if (leaving) write({type:'leave'});
        ws.close();
      }
    };
    return channel;
  }
  // Some hosted environments allow a persistent same-origin connection.
  // The first join and all room changes still work over HTTP. The stream
  // carries ordered request IDs so a late reply cannot overwrite a new one.
  function inputStream(failed,healthy) {
    if (typeof WebSocket==='undefined') return null;
    let socket;
    try {
      const url=new URL('/api/duel/stream',location.href);
      url.protocol=url.protocol==='https:' ? 'wss:' : 'ws:';
      socket=new WebSocket(url);
    } catch {return null;}
    let index=0,closed=false,replies=0;
    const waiting=new Map();
    const close=(intentional=false)=>{
      if (closed) return;
      closed=true;clearTimeout(openTimer);
      for(const finish of waiting.values()) finish(null);
      waiting.clear();
      socket.onclose=socket.onerror=socket.onmessage=null;
      try {socket.close();} catch {}
      if (intentional!==true) failed(replies);
    };
    const openTimer=setTimeout(close,3500);
    socket.onopen=()=>clearTimeout(openTimer);
    socket.onerror=socket.onclose=close;
    socket.onmessage=e=>{
      try {
        const data=JSON.parse(e.data);
        if(!Number.isInteger(data.status) || !Array.isArray(data.messages))return close();
        const finish=waiting.get(data.id);
        if (!finish) return;
        waiting.delete(data.id);
        if(data.status===200 && ++replies===5)healthy();
        finish({ok:data.status===200,status:data.status,json:async()=>data});
      } catch {close();}
    };
    return {
      close:()=>close(true),
      get active(){return !closed && socket.readyState===1;},
      request(session,messages) {
        if (!this.active || socket.bufferedAmount>8192) return null;
        return new Promise(resolve=>{
          const id=++index;
          const timer=setTimeout(close,1200);
          waiting.set(id,value=>{clearTimeout(timer);resolve(value);});
          try {socket.send(JSON.stringify({...session,messages,id}));}
          catch {close();}
        });
      }
    };
  }
  // A welcome can get lost after the server has rotated the seat token.
  // Keep the matching request ID over a refresh and in memory when the
  // browser blocks storage. A different seat must get a fresh ID.
  let rejoin;
  function rejoinId(code,token) {
    if (rejoin?.code===code && rejoin.token===token) return rejoin.id;
    let saved;
    try {saved=JSON.parse(sessionStorage.getItem('rejoin:'+code));} catch {}
    const id=saved?.token===token && /^[0-9a-f-]{36}$/.test(saved.id) ? saved.id : crypto.randomUUID();
    rejoin={code,token,id};
    try {sessionStorage.setItem('rejoin:'+code,JSON.stringify({token,id}));} catch {}
    return id;
  }
  function forgetRejoin(code) {
    if (!code) return;
    if (rejoin?.code===code) rejoin=null;
    try {sessionStorage.removeItem('rejoin:'+code);} catch {}
  }
  // Pipeline motion deltas and reject stale responses. Keep lobby operations
  // serial, and reserve a fourth in-flight request for a trigger or jump edge.
  function edge() {
    let stopped=false,timer,credentials={},pending=null,control=[],revision=0,failures=0;
    let started=-1e5, inflight=0, phase='lobby', block=false, urgent=false, nextTry=0;
    let previousFire=false,lastWeapon=-1,stream,roster=8,triggerAt=-1e5;
    const clock=meter('Edge'),retried=new WeakSet();
    let reconnectTimer,reconnects=0,rejoining;
    let rescueAt=Infinity,rescuing=false,acked=0;
    // Keep the current seat and round over HTTP while a new socket opens.
    // Spread retries across the room. A blocked socket should settle into
    // an inexpensive probe, not trigger a second welcome or fresh token.
    function connectStream(seat) {
      if(stopped)return;
      stream=inputStream(replies=>{
        if(stopped)return;
        const pause=Math.min(30000,(replies?480:1800)*2**Math.min(6,reconnects++));
        reconnectTimer=setTimeout(()=>connectStream(seat),pause+(seat||0)*59);
      },()=>{reconnects=0;});
    }
    const http=(messages,keepalive=false)=>fetch('/api/duel',{
      method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',keepalive,
      signal:AbortSignal.timeout(5200),body:JSON.stringify({...credentials,messages})
    });
    const playAction=m=>m?.type==='throw' || m?.type==='pingMark';
    function retryAction(action) {
      if (stopped || phase!=='play' || retried.has(action)) return;
      retried.add(action);
      control.unshift(action);
      nextTry=performance.now()+52;
    }
    async function post(messages,keepalive=false) {
      if (!keepalive && stream?.active && (!messages.length || messages[0].type==='input' || playAction(messages[0]))) {
        const response=await stream.request(credentials,messages);
        if (response || stopped) return response;
        // The next prediction already carries every unacknowledged tap in
        // its live window. Drain superseded movement before sending that
        // prediction, so old HTTP retries cannot occupy every slot.
        const old=messages[0];
        if (pending && (!old || (old.type==='input' && old.round===pending.round &&
          old.seq<pending.seq && Array.isArray(old.pulses) && Array.isArray(pending.pulses)))) return null;
      }
      return http(messages,keepalive);
    }
    function schedule(immediate=false) {
      clearTimeout(timer);
      if (stopped || block) return;
      // A small match can take advantage of 30 updates/s with a warm
      // stream. Share the room write budget as more players join. Ease off
      // before the three outstanding updates can form a request queue.
      const {rtt,jitter}=clock.stats;
      const base=roster>5 ? roster*7 : roster>3 ? 40 : 34;
      const cadence=stream?.active ? base : Math.max(52,base+12);
      const gap=phase==='play' ? Math.max(cadence,Math.min(160,((rtt||120)+Math.min(100,jitter))/2.75)) :
        phase==='countdown' ? 110 : phase==='paused' ? 330 : 580;
      const now=performance.now();
      const due=immediate || control.length ? 0 : started+(urgent ? 10 : gap);
      const delay=Math.max(nextTry,due)-now;
      if (delay>1) { timer=setTimeout(schedule.bind(null,false),delay);return; }
      const fast=playAction(control[0]);
      const limit=phase==='play' && (!control.length || fast) ? (urgent || fast?4:3) : 1;
      if (inflight>=limit) {
        // A full pipeline can otherwise outlive a pending pulse. Send one
        // current prediction over HTTP per reply gap, on the same seat.
        if (phase!=='play' || (control.length && !fast) || rescuing || !Number.isFinite(rescueAt) ||
            !pending?.pulses?.some(p=>p[0]>acked)) return;
        if (now+1<rescueAt) {timer=setTimeout(schedule,rescueAt-now);return;}
        flush(true);return;
      }
      flush();
    }
    async function flush(rescue=false) {
      if (rescue) {rescuing=true;rescueAt=Infinity;}
      // Never wait for three outstanding movement replies before a throw.
      // Gameplay commands carry the round and a life or tick to limit retries.
      const fast=playAction(control[0]);
      const commands=rescue?[]:control.splice(0,fast?1:10);
      const serial=commands.length && !fast;
      if (serial) block=true;
      const data=commands.length ? commands : pending ? [pending] : [];
      if (!commands.length) pending=null;
      started=performance.now();urgent=false;
      const sent=started;
      let answered=false;
      inflight++;
      if (!block) schedule();
      try {
        const result=await (rescue ? http(data) : post(data));
        if (stopped || !result) return;
        answered=true;
        if (!result.ok) {
          if (rescue) return;
          if (fast && [409,503].includes(result.status)) return retryAction(data[0]);
          if (![409,503].includes(result.status) || ++failures>4) throw Error();
          if (commands.length) control.unshift(...commands);
          else if (data.length) pending=pending ? merge(data[0],pending) : data[0];
          nextTry=performance.now()+75;
          return;
        }
        const {messages}=await result.json();
        if (stopped) return;
        failures=0;
        for (const packet of messages) {
          const msg=ArenaWire.expand(packet);
          if (msg.type==='welcome') {
            credentials={code:msg.code,token:msg.token};
            if (msg.stream) connectStream(msg.id);
            forgetRejoin(msg.code);
            rejoining=null;
          }
          if (msg.type==='state') {
            if (msg.revision<=revision) continue;
            revision=msg.revision;phase=msg.phase;
            acked=msg.ack || 0;rescueAt=performance.now()+430;
            if (msg.peers) roster=msg.peers.filter(p=>p?.connected).length;
            if (phase!=='play') {pending=null;previousFire=false;triggerAt=-1e5;}
            clock.tick(sent);
          }
          channel.receive(msg);
        }
      } catch {
        // A lost HTTP response may have committed. Retry this exact action
        // once. Round, life and view tick stay bound to the original press.
        if (rescue) return;
        if (fast && !answered) retryAction(data[0]);
        else if (!stopped && (serial || ++failures>=2 || !credentials.token)) channel.lost();
      } finally {
        if (rescue) rescuing=false;
        inflight--;if (serial) block=false;
        schedule();
      }
    }
    const channel={
      get stats(){return {...clock.stats,stream:!!stream?.active};},
      open(enter){
        const {code,token}=enter;
        if (token && !enter.create) {
          rejoining=code;
          enter={...enter,rejoinId:rejoinId(code,token)};
        }
        control.push({...enter,compact:true});schedule(true);
      },
      send(data){
        if (stopped) return;
        if (data.type==='input') {
          pending=merge(pending,data);
          // The first trigger edge gets priority. Do not add an extra poll
          // to every already-paced automatic round in a crowded stream.
          const edge=data.fire && !previousFire;
          if (edge) {
            const now=performance.now();
            urgent ||= !stream?.active || now-triggerAt>95;
            triggerAt=now;
          }
          urgent ||= data.jump || data.reload || lastWeapon!==data.weapon;
          previousFire=data.fire;lastWeapon=data.weapon;
          if (urgent || (inflight>=3 && !rescuing && data.pulses?.length)) schedule();
        } else {control.push(data);schedule(true);}
      },
      close(leaving) {
        stopped=true;clearTimeout(timer);clearTimeout(reconnectTimer);stream?.close();
        if (leaving) forgetRejoin(rejoining);
        if (leaving && credentials.token) post([{type:'leave'}],true).catch(()=>{});
      }
    };
    return channel;
  }
  return {socket,edge,forgetRejoin};
})();
