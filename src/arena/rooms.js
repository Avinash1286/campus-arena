'use strict';

(() => {
  const $=id=>document.getElementById(id);
  const hosted=document.documentElement.dataset.transport==='http';
  const sound=createArenaSound();
  createArenaLoadout(sound);
  const play=createPlay(message=>transport?.send(message),()=>leave(),sound,()=>transport?.stats);
  const display=arenaDisplay(play.clear,()=>leave());
  let transport,room,state,preparing,graphics,retrySince,retryTimer,copyTimer;
  let roaming=false;
  function stored(key,value) {
    try {
      if (value===undefined) return sessionStorage.getItem(key);
      if (value===null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key,value);
    } catch {}
  }
  const format=$('format');
  for (const mode of ArenaRules.MODES) format.add(new Option(mode.title,mode.key));
  const pendingMode=new Option('Room mode','');
  pendingMode.hidden=pendingMode.disabled=true;
  format.add(pendingMode);
  let preferredMode=ArenaRules.find(stored('mode')).key;
  const brief={
    solo:'Everyone competes. First to 5 eliminations wins.',
    teams:'Two teams compete for 12 eliminations.',
    posts:'Hold the three marked spots to earn points.',
    shift:'Stay in the moving zone to earn points.',
    collect:'Collect badges dropped by the other team.',
    flags:'Steal the other team’s flag and bring it home.'
  };
  function setFormat(key) {
    const mode=ArenaRules.find(key);
    format.value=key===null?'':mode.key;
    const description=key===null?'Join the room to see the game mode and objective.':
      mode.title+' · First to '+mode.goal+' '+mode.unit+'. '+mode.tip;
    $('modeGuide').textContent=description;
    $('modeBrief').textContent=key===null?'Paste an invite link or type the room code.':brief[mode.key];
    format.title=description;
  }
  format.onchange=()=>{preferredMode=format.value;stored('mode',preferredMode);setFormat(preferredMode);};
  setFormat(preferredMode);
  $('nick').value=stored('nick')||'';
  $('quality').value=stored('graphics')||'auto';
  $('quality').onchange=()=>stored('graphics',$('quality').value);
  // The same world is needed for every mode. On the static release, use
  // the time spent in the launcher to fetch it behind the visible artwork.
  if (document.documentElement.dataset.socket && !navigator.connection?.saveData) {
    play.worldData('low').catch(()=>{});
  }
  $('guideClose').onclick=()=>$('guide').close();
  $('help').onclick=$('instructions').onclick=()=>$('guide').showModal();
  $('guide').onclick=e=>{if(e.target===$('guide')) $('guide').close();};
  const updateSound=()=>{
    $('volume').setAttribute('aria-pressed',String(sound.muted));
    $('volume').setAttribute('aria-label',sound.muted?'Enable sound':'Mute sound');
    $('mute').textContent=sound.muted?'Sound off':'Sound on';
    $('loudness').value=String(sound.volume);
    $('volumeValue').textContent=sound.volume+'%';
  };
  $('loudness').oninput=()=>{
    sound.setVolume(Number($('loudness').value));
    if (sound.muted) sound.toggle();
    updateSound();
  };
  $('mute').onclick=$('volume').onclick=()=>{sound.toggle();updateSound();};
  updateSound();
  const codeOf=raw=>{
    const code=raw.match(/(?:#join=|\?room=)([a-z0-9-]+)/i)?.[1] || raw;
    return code.replace(/[\s-]/g,'').toUpperCase();
  };
  function page(join) {
    $('codeField').hidden=!join;
    $('sizeField').hidden=join;
    format.disabled=join;
    setFormat(join?null:preferredMode);
    $('enterLabel').textContent=join?'Join match':'Create room';
    $('modeLabel').textContent=join?'Back':'Join room';
    $('hostHint').textContent=join?'Enter with code':'Invite your friends';
    $('joinHint').textContent=join?'Create a room':"Use a friend's code";
    $('entry').classList.toggle('joining',join);
    $('error').hidden=true;
  }
  function inviteFromURL() {
    const code=new URLSearchParams(location.hash.slice(1)).get('join') ||
      new URLSearchParams(location.search).get('room');
    if (code && !room && !roaming) {$('joinCode').value=codeOf(code);page(true);}
  }
  inviteFromURL();
  $('entry').inert=false;
  window.addEventListener('hashchange',inviteFromURL);
  const seats=Array.from({length:8},()=>{
    const slot=document.createElement('div'),name=document.createElement('span'),status=document.createElement('b');
    slot.append(name,status);$('seats').append(slot);
    return {slot,name,status};
  });
  function error(message) {
    $('error').textContent=message;
    $('error').hidden=false;
  }
  function busy(waiting) {
    format.disabled=waiting || !$('codeField').hidden;
    for(const key of ['enter','changeMode','nick','joinCode','capacity','practice','hunt']) $(key).disabled=waiting;
    $('roam').disabled=waiting && !roaming;
    $('enterLabel').textContent=waiting && !roaming?'Connecting…':$('codeField').hidden?'Create room':'Join match';
  }
  function setRoaming(value) {
    roaming=value;
    document.body.classList.toggle('roaming',value);
    $('roam').setAttribute('aria-busy',String(value));
    $('roamLabel').textContent=value?'Loading campus…  ·  Cancel':'Free roam';
    $('roam').title=value?'Cancel loading':'Explore the campus in third person';
    $('exit').textContent=$('rotateLeave').textContent=value?'Leave free roam':'Leave room';
    $('menu').setAttribute('aria-label',value?'Free roam menu':'Match menu');
    $('lookLabel').textContent=value?'Look speed':'Aim speed';
    $('radar').setAttribute('aria-label',value?'Campus map':'Nearby activity');
  }
  function leave(message='') {
    const wasRoaming=roaming,local=wasRoaming || room?.practice;
    clearTimeout(retryTimer);clearTimeout(copyTimer);
    const active=transport;
    transport=preparing=null;
    active?.close(!message);
    if (room && !message && room.code) {
      stored('seat:'+room.code,null);
      // The user can leave between retries, with no transport to close.
      if (hosted && !active) ArenaNetwork.forgetRejoin(room.code);
    }
    retrySince=room=state=graphics=null;
    play.dispose();display.leave();
    if (wasRoaming) setRoaming(false);
    document.body.classList.remove('inRoom');
    document.body.classList.remove('hunting');
    $('home').hidden=false;
    $('lobby').hidden=true;
    $('quality').disabled=false;
    $('loadout').disabled=false;
    $('shareLink').hidden=true;
    $('copyLabel').textContent='Copy link';
    if (!message && !local) {
      history.replaceState(null,'',location.pathname);
      $('joinCode').value='';
    }
    page((local || !!message) && !$('codeField').hidden);
    if (local) inviteFromURL();
    if (message) error(message);
    busy(false);
    $('nick').blur();
    if (wasRoaming) $('roam').focus({preventScroll:true});
  }
  $('leave').onclick=()=>leave();
  $('copy').onclick=async ()=>{
    const input=$('shareLink');
    let copied=false;
    try {await navigator.clipboard.writeText(input.value);copied=true;}
    catch {
      input.hidden=false;input.select();
      try {copied=document.execCommand('copy');} catch {}
    }
    $('copyLabel').textContent=copied?'Copied!':'Select link';
    if (copied) {input.hidden=true;sound.play('click',.23);}
    clearTimeout(copyTimer);
    copyTimer=setTimeout(()=>{$('copyLabel').textContent='Copy link';},2200);
  };
  $('shareLink').onclick=e=>e.target.select();
  $('shareLink').onblur=()=>{$('shareLink').hidden=true;};
  $('changeMode').onclick=()=>{
    if ($('codeField').hidden) {page(true);$('joinCode').focus();}
    else {page(false);history.replaceState(null,'',location.pathname);}
  };
  $('nick').oninput=$('joinCode').oninput=()=>{$('error').hidden=true;};
  function enter(practice,hunt=false) {
    if (transport || roaming) return;
    const name=$('nick').value.trim(),code=codeOf($('joinCode').value);
    const create=$('codeField').hidden || practice;
    if (!create && !/^[A-Z2-9]{8}$/.test(code)) {
      $('joinCode').focus();return error('Enter an eight-character room code or paste an invite link.');
    }
    display.enter();sound.unlock();
    stored('nick',name);$('error').hidden=true;
    busy(true);graphics=null;
    // Overlap a cold map request with room entry. A rejected join must
    // never start a renderer or take a seat just to preload a level.
    if (!practice) play.worldData().catch(()=>{});
    connect({type:'enter',version:ArenaWire.VERSION,create,name,code,capacity:+$('capacity').value,mode:preferredMode,...(hunt?{hunt:true}:{}),
      token:create?null:stored('seat:'+code)},practice);
  }
  $('entry').onsubmit=e=>{e.preventDefault();enter(false);};
  $('practice').onclick=()=>enter(true);
  $('hunt').onclick=()=>enter(true,true);
  $('roam').onclick=async()=>{
    if (transport || room) return;
    if (roaming) return leave();
    setRoaming(true);
    display.enter();sound.unlock();
    $('error').hidden=true;
    $('quality').disabled=$('loadout').disabled=true;
    busy(true);
    const loading=preparing=play.init($('quality').value,true);
    try {
      await loading;
      if (preparing!==loading) return;
      if ($('guide').open) $('guide').close();
      play.roam();
    } catch {
      if (preparing===loading) leave('Map loading failed. Try Lite graphics or reload the page.');
    }
  };
  $('ready').onclick=()=>{
    if (state && room) {
      display.enter();sound.unlock();sound.play('click',.26);
      $('ready').disabled=true;
      $('loadout').disabled=true;
      transport.send({type:'ready',value:!state.peers[room.id].ready,weapon:+$('loadout').dataset.slot || 0});
    }
  };
  $('botCount').onchange=$('skill').onchange=()=>{
    if (room?.practice) transport.send({type:'setup',count:+$('botCount').value+1,strength:+$('skill').value});
  };

  function result(player,mode) {
    const tags=mode.unit==='tags',value=tags?player.score:player.points;
    const unit=tags?'tag':mode.key==='flags'?'flag':mode.key==='collect'?'badge':'pt';
    return value+' '+unit+(value===1?'':'s');
  }
  function lobby(msg) {
    const me=msg.peers[room.id],finished=msg.phase==='end',m=msg.match;
    const mode=ArenaRules.find(msg.mode),teams=ArenaRules.team(mode.key);
    const hunt=room.hunt;
    const assigned=m?.players.map(p=>p?.team) || (hunt?msg.peers.map((_,i)=>i?1:0):ArenaRules.assignment(msg.peers,mode.key));
    const localTeam=teams?ArenaRules.TEAM_NAMES[assigned[room.id]]:'';
    const count=msg.peers.filter(Boolean).length;
    const waiting=msg.peers.some(p=>p && !p.connected);
    const title=finished ? m.winner===-1?'Draw':ArenaRules.won(m,room.id)?'Victory':'Match over' :
      room.practice ? 'Practice' : msg.capacity===2 ? 'Duel room' : 'Match room';
    $('lobby').classList.toggle('duel',!room.practice && msg.capacity===2);
    $('lobbyTitle').textContent=hunt?(finished?(m.winner===0?'Campus cleared':'Hunt over'):'Campus Hunt'):title;
    $('roomMode').textContent=hunt?'Solo  /  One life  /  '+(graphics || 'Loading'):(room.practice?'Offline':count+' / '+msg.capacity+' players')+'  ·  '+
      (teams?localTeam:msg.capacity===2?'Duel':mode.title)+'  ·  '+(graphics || 'Loading');
    const label=peer=>!peer?'Open':!peer.connected?'Offline':!peer.loaded?'Loading':peer.ready?'Ready':'Waiting';
    const ids=msg.peers.map((_,i)=>i).filter(i=>msg.peers[i]);
    if (finished) ids.sort((a,b)=>m.players[b].points-m.players[a].points ||
      m.players[b].score-m.players[a].score || m.players[a].deaths-m.players[b].deaths || a-b);
    else ids.sort((a,b)=>Number(b===room.id)-Number(a===room.id));
    for (let i=0;i<8;i++) {
      const {slot,name,status}=seats[i],id=ids[i],peer=msg.peers[id];
      slot.className=peer ? id===room.id?'mine':'' : i>=msg.capacity?'locked':'open';
      slot.style.setProperty('--tone',(teams?ArenaRules.TEAM_COLORS[assigned[id]]:ARENA_COLORS[id]) || '#9ca');
      const voted=finished && !room.practice && peer?.ready;
      name.textContent=peer ? (voted?'✓ ':'')+peer.name+(id===room.id?' (you)':'') : 'Open seat';
      name.title=name.textContent+(teams && peer && !hunt?' · '+ArenaRules.TEAM_NAMES[assigned[id]]:'');
      status.textContent=!peer?'':hunt && id!==room.id?(finished?(m.players[id].hp?'Survived':'Out'):'Bot'):finished?result(m.players[id],mode):label(peer);
      status.dataset.ready=finished?!!voted:!!peer?.ready;
    }
    $('loadout').disabled=!!me.ready;
    $('ready').disabled=!me.loaded;
    $('ready').textContent=!me.loaded?'Loading map…':hunt?(finished?'Hunt again':'Start hunt'):me.ready?'Cancel ready':finished?'Rematch':room.practice?'Start practice':'Ready up';
    const summary=finished && (m.winner===-1?'Draw':teams?
      ArenaRules.TEAM_NAMES[m.winner]+' wins '+m.teamScores[m.winner]+'–'+m.teamScores[1-m.winner]:
      msg.peers[m.winner]?.name+' wins with '+m.players[m.winner]?.score+' tags');
    const brief=(teams?localTeam+' team · ':'')+'First to '+mode.goal+' '+mode.unit+'. '+mode.tip;
    const statusText=hunt ? (finished ? 'You defeated '+m.players.slice(1).filter(p=>!p.hp).length+' of 7 bots. '+(m.winner===0?'You survived the hunt!':'Try a new route or a different weapon.') :
      'Defeat all 7 bots before they take you out. They search for you and follow sounds. No time limit or respawns.') :
      finished ? summary+'. '+(room.practice?'Play again to start a fresh round.':
      msg.peers.filter(p=>p?.ready).length+' of '+count+' ready for a rematch.') :
      room.practice ? brief :
      count===1?'Copy the link and send it to friends. You can start with just two players.':
      waiting?'Waiting for a player to reconnect. Their seat is reserved for 20 seconds.':
      me.ready?'Waiting for everyone to ready up.':brief;
    if ($('status').textContent!==statusText) $('status').textContent=statusText;
    $('setup').hidden=!room.practice || finished;
  }

  async function welcome(msg,channel) {
    room=msg;
    $('home').hidden=true;$('lobby').hidden=false;
    $('ready').disabled=true;
    $('ready').textContent='Loading map…';
    document.body.classList.add('inRoom');
    document.body.classList.toggle('hunting',!!room.hunt);
    if (room.hunt) $('modeGuide').textContent='Campus Hunt · You have one life. Defeat all seven bots to win. They search the campus and investigate nearby movement and gunfire.';
    $('leave').textContent=$('exit').textContent=$('rotateLeave').textContent=room.hunt?'Leave hunt':'Leave room';
    $('botCountField').hidden=!!room.hunt;
    $('huntCount').hidden=!room.hunt;
    $('quality').disabled=true;
    $('invite').hidden=!!room.practice;
    $('scope').hidden=true;
    if (!room.practice) {
      stored('seat:'+room.code,room.token);
      const fragment='#join='+room.code;
      history.replaceState(null,'',location.pathname+fragment);
      $('code').textContent=room.code.slice(0,4)+'-'+room.code.slice(4);
      const url=new URL(location.pathname+fragment,room.inviteOrigin || location.origin);
      $('shareLink').value=url.href;
      const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
      const preview=url.hostname.endsWith('--preview.chatgpt.site');
      const lan=!hosted && url.protocol==='http:';
      $('scope').hidden=!(loopback || preview || lan);
      $('scope').textContent=loopback?'This device only. Use npm run lan for Wi-Fi invites.':
        preview?'This preview is private to its owner.':'Connect both devices to the same network.';
    } else {
      $('botCount').value=room.hunt?'7':'3';$('skill').value=room.hunt?'0':'1';
    }
    try {
      if (!graphics) {
        const loading=preparing=play.init($('quality').value);
        const result=await loading;
        if (loading!==preparing || channel!==transport) return;
        graphics=result;
      }
      channel.send({type:'loaded'});
    } catch (e) {
      if (channel===transport) {
        channel.close(true);
        leave('Map loading failed. Try Lite graphics or reload the page.');
      }
    }
  }
  function connect(enter,practice=false) {
    const channel=transport=practice ? practiceChannel(play.worldData) : hosted ? ArenaNetwork.edge() : ArenaNetwork.socket();
    channel.receive=msg=>{
      if (channel!==transport) return;
      if (msg.type==='error') return leave(msg.message);
      if (msg.type==='welcome') return welcome(msg,channel);
      if (msg.type!=='state' || !room) return;
      // A welcome alone does not mean the server received our loaded command.
      if (msg.peers[room.id]?.loaded) retrySince=null;
      if (!room.hunt && format.value!==msg.mode) setFormat(msg.mode);
      const ended=msg.phase==='end' && state?.phase==='play';
      if (state && state.phase==='lobby' && msg.peers.filter(Boolean).length>state.peers.filter(Boolean).length) sound.play('chime',.23);
      state=msg;
      if (msg.phase==='lobby' || msg.phase==='end') lobby(msg);
      else if ($('arsenal').open) $('arsenal').close();
      if (graphics) play.update(msg,room.id);
      if (ended) sound.play(msg.match.winner===-1?'chime':ArenaRules.won(msg.match,room.id)?'win':'loss',.53);
    };
    channel.lost=()=>{
      if (transport!==channel) return;
      channel.close(false);transport=null;
      if (!room || practice) return leave('Could not reach the game. Check the connection and try again.');
      play.hide();
      retrySince ??= Date.now();
      if (Date.now()-retrySince>19000) return leave('Connection lost. Rejoin using the invite link.');
      $('status').textContent='Connection interrupted. Reconnecting…';
      $('ready').disabled=true;
      retryTimer=setTimeout(()=>connect({type:'enter',version:ArenaWire.VERSION,code:room.code,token:room.token,name:$('nick').value}),650);
    };
    channel.open(enter);
  }
})();
