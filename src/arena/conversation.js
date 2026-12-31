'use strict';

// A conversation belongs to one visit to Free roam. Recognition is opt-in for
// each turn. Only the final transcript is sent to the voice gateway.
function createConversation(sound,stopMoving) {
  const $=id=>document.getElementById(id);
  const panel=$('localChat'),line=$('localLine'),status=$('localStatus'),talk=$('localTalk');
  const entry=$('localEntry'),input=$('localText'),buttons=$('localActions');
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  const hello=fetch('greetings.json').then(r=>r.ok?r.json():{}).catch(()=>({}));
  const greeted=new Set();
  let person,recognition,socket,waiting,timeout,welcome,playback,queue,spoken=false,caption='';
  function state(label,body='') {
    status.textContent=label;
    line.textContent=body;
    const listening=!!recognition;
    panel.classList.toggle('listening',listening);
    talk.querySelector('span').textContent=listening?'Stop':'Talk';
    talk.setAttribute('aria-pressed',String(listening));
  }
  function say(bytes) {
    const {signal}=playback;
    if(sound.muted || signal.aborted)return;
    spoken=true;
    queue=queue.then(()=>sound.speak(bytes,signal)).catch(()=>{}).then(()=>{
      if(!signal.aborted && queue===current)spoken=false;
    });
    const current=queue;
  }
  function closeSocket() {
    const ws=socket;
    socket=null;
    ws?.close();
  }
  function stopListening() {
    const rec=recognition;
    recognition=null;
    rec?.abort();
  }
  function interrupt() {
    clearTimeout(timeout);
    clearTimeout(welcome);
    stopListening();
    if(waiting)closeSocket();
    waiting=null;
    playback?.abort();
    playback=new AbortController();
    queue=Promise.resolve();
    spoken=false;
    caption='';
    if(document.activeElement===input)input.blur();
    input.value='';
    entry.hidden=true;
    buttons.hidden=false;
  }
  function reset() {
    interrupt();
    panel.hidden=true;
    person=null;
    state('');
  }
  function ready() {
    interrupt();
    if(person)state(person.place);
  }
  function update(next) {
    if(sound.muted && spoken){playback.abort();spoken=false;}
    if(next===person)return;
    reset();
    if(!next)return;
    person=next;
    panel.hidden=false;
    panel.style.setProperty('--person',person.color);
    $('localName').textContent=person.name;
    state(person.place);
    if(greeted.has(next.id))return;
    const signal=playback.signal;
    // Passing the edge of the interaction radius shouldn't trigger a greeting.
    // These clips are made once, with the same Polly voices as live replies.
    welcome=setTimeout(async()=>{
      const clip=(await hello)[next.id];
      if(!clip || signal.aborted || person!==next)return;
      greeted.add(next.id);
      state(next.place,clip.text);
      if(!sound.muted)say(Uint8Array.from(atob(clip.speech),c=>c.charCodeAt(0)).buffer);
    },650);
  }
  function fail(message) {
    interrupt();
    state('Conversation paused',message);
  }
  function send() {
    if(waiting && socket?.readyState===WebSocket.OPEN) {
      socket.send(JSON.stringify(waiting));
    }
  }
  function connect() {
    if(socket && socket.readyState<=WebSocket.OPEN)return;
    const host=document.documentElement.dataset.socket;
    const url=new URL(host || '/ws',location.href);
    if(!host)url.protocol=location.protocol==='https:'?'wss:':'ws:';
    const ws=socket=new WebSocket(url,'arena-roam-v1');
    ws.binaryType='arraybuffer';
    ws.onopen=()=>{if(socket===ws)send();};
    ws.onmessage=e=>{
      if(socket!==ws || !waiting)return;
      if(e.data instanceof ArrayBuffer){say(e.data);return;}
      let msg;
      try {msg=JSON.parse(e.data);} catch {return fail('I missed that. Try again.');}
      if(msg.type==='caption') {
        caption+=(caption?' ':'')+msg.text;
        state('Reply',caption);
      } else if(msg.type==='done') {
        waiting=null;
        clearTimeout(timeout);
        state(person.place,caption);
      } else if(msg.type==='error')fail(msg.message);
    };
    ws.onclose=()=>{
      if(socket!==ws)return;
      socket=null;
      if(waiting)fail('Couldn’t reach the voice service. Please try again.');
    };
  }
  function ask(text) {
    if(!person)return;
    interrupt();
    text=[...text.trim()].slice(0,240).join('');
    if(!text)return ready();
    waiting={type:'ask',npc:person.id,text,audio:!sound.muted};
    state('Thinking…',text);
    timeout=setTimeout(()=>fail('No reply yet. Please try again.'),22000);
    try {connect();send();} catch {fail('Voice service unavailable.');}
  }
  function type(label='Type a message') {
    if(!person)return;
    interrupt();
    stopMoving();
    state(label);
    entry.hidden=false;
    buttons.hidden=true;
    input.focus({preventScroll:true});
  }
  function listen() {
    if(!person)return;
    if(recognition)return ready();
    if(!Recognition)return type('Voice unavailable · type instead');
    interrupt();
    sound.unlock();
    try {
      const rec=recognition=new Recognition();
      rec.lang='en-IN';
      rec.interimResults=true;
      rec.continuous=false;
      state('Listening…','Speak now. Tap Stop to cancel.');
      rec.onresult=e=>{
        if(recognition!==rec)return;
        const result=e.results[e.resultIndex];
        if(!result?.[0])return;
        if(!result.isFinal)return state('Listening…',result[0].transcript);
        ask(result[0].transcript);
      };
      rec.onerror=e=>{
        if(recognition!==rec)return;
        if(e.error==='no-speech'){ready();state('I didn’t hear you. Try again.');}
        else type(e.error==='not-allowed'?'Mic blocked · type instead':'Voice unavailable · type instead');
      };
      rec.onend=()=>{if(recognition===rec)ready();};
      rec.start();
      timeout=setTimeout(()=>{if(recognition===rec)ready();},15000);
    } catch {type('Type a message');}
  }
  function key(e) {
    if(!person)return false;
    if(e.ctrlKey)return !entry.hidden;
    if(!entry.hidden) {
      if(e.isComposing)return true;
      if(e.code==='Escape' || e.code==='Tab'){e.preventDefault();ready();}
      else if(e.key==='Enter'){e.preventDefault();if(!e.repeat)ask(input.value);}
      return true;
    }
    if(e.code==='Tab' || e.key==='Enter') {
      e.preventDefault();
      if(!e.repeat)e.code==='Tab'?listen():type();
      return true;
    }
    return false;
  }
  talk.onclick=listen;
  $('localType').onclick=()=>type();
  $('localSend').onclick=()=>ask(input.value);
  $('localCancel').onclick=ready;
  function dispose() {
    reset();closeSocket();
    talk.onclick=$('localType').onclick=$('localSend').onclick=$('localCancel').onclick=null;
  }
  return {update,key,reset,dispose,get speaker(){return spoken?person?.id:null;}};
}
