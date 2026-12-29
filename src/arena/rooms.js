'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const hosted = document.documentElement.dataset.transport === 'http';
  const play = createPlay(message => transport?.send(message), () => leave());
  let transport, room, state, preparing, graphics, retrySince, retryTimer, copyTimer;
  const stored = (key, value) => {
    try {
      if (value === undefined) return sessionStorage.getItem(key);
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key,value);
    } catch {}
  };
  $('nick').value = stored('nick') || '';
  $('quality').value = stored('graphics') || 'auto';
  $('quality').onchange = () => stored('graphics',$('quality').value);
  const codeOf = raw => {
    const code = raw.match(/(?:#join=|\?room=)([a-z0-9-]+)/i)?.[1] || raw;
    return code.replace(/[\s-]/g,'').toUpperCase();
  };
  function page(join) {
    $('codeField').hidden = !join;
    $('enterLabel').textContent = join ? 'Join duel' : 'Create room';
    $('modeLabel').textContent = join ? 'Back' : 'Join room';
    $('error').hidden = true;
  }
  function inviteFromURL() {
    const code = new URLSearchParams(location.hash.slice(1)).get('join') ||
      new URLSearchParams(location.search).get('room');
    if (code && !room) {
      $('joinCode').value = codeOf(code);
      page(true);
    }
  }
  inviteFromURL();
  window.addEventListener('hashchange',inviteFromURL);
  function displayError(message) {
    $('error').hidden = false;
    $('error').textContent = message;
  }
  function busy(waiting) {
    $('enter').disabled = $('changeMode').disabled = waiting;
    $('nick').disabled = $('joinCode').disabled = waiting;
    $('enterLabel').textContent = waiting ? 'Connecting…' : $('codeField').hidden ? 'Create room' : 'Join duel';
  }
  function leave(message = '') {
    clearTimeout(retryTimer);
    clearTimeout(copyTimer);
    const active = transport;
    transport = null;
    active?.close(!message);
    if (room && !message) stored('seat:'+room.code,null);
    retrySince = room = state = null;
    play.dispose();
    document.body.classList.remove('inRoom');
    $('home').hidden = false;
    $('lobby').hidden = true;
    $('quality').disabled = false;
    $('shareLink').hidden = true;
    $('copyLabel').textContent = 'Copy link';
    if (!message) {
      history.replaceState(null,'',location.pathname);
      $('joinCode').value = '';
      page(false);
    } else displayError(message);
    busy(false);
  }
  $('leave').onclick = () => leave();
  $('copy').onclick = async () => {
    const input = $('shareLink');
    let copied = false;
    try {
      await navigator.clipboard.writeText(input.value);
      copied = true;
    } catch {
      input.hidden = false;
      input.select();
      try { copied = document.execCommand('copy'); } catch {}
    }
    $('copyLabel').textContent = copied ? 'Copied!' : 'Select link';
    if (copied) input.hidden = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { $('copyLabel').textContent = 'Copy link'; },2200);
  };
  $('shareLink').onclick = e => e.target.select();
  $('changeMode').onclick = () => {
    if ($('codeField').hidden) { page(true); $('joinCode').focus(); }
    else { page(false); history.replaceState(null,'',location.pathname); }
  };
  $('entry').onsubmit = e => {
    e.preventDefault();
    if (transport) return;
    const name = $('nick').value.trim(), code = codeOf($('joinCode').value);
    const create = $('codeField').hidden;
    if (!create && !/^[A-Z2-9]{8}$/.test(code)) return displayError('Enter the 8-character room code or paste an invite link.');
    stored('nick',name);
    $('error').hidden = true;
    busy(true);
    graphics = null;
    connect({type:'enter',version:1,create,name,code,token:create ? null : stored('seat:'+code)});
  };
  $('ready').onclick = () => {
    if (state && room) {
      $('ready').disabled = true;
      transport.send({type:'ready',value:!state.peers[room.id].ready});
    }
  };

  function lobby(msg) {
    const me = msg.peers[room.id], rival = msg.peers[1-room.id];
    const finished = msg.phase === 'end', m = msg.match;
    $('lobbyTitle').textContent = !finished ? 'Duel room' : m.winner === -1 ? 'Draw' : m.winner === room.id ? 'Victory' : 'Defeat';
    const label = peer => !peer ? 'Open' : !peer.connected ? 'Offline' : !peer.loaded ? 'Loading' : peer.ready ? 'Ready' : 'Waiting';
    $('me').textContent = me.name+' (you)';
    $('rival').textContent = rival?.name || 'Waiting for a friend';
    $('myStatus').textContent = label(me);
    $('theirStatus').textContent = label(rival);
    $('myStatus').dataset.ready = me.ready;
    $('theirStatus').dataset.ready = !!rival?.ready;
    $('ready').disabled = !me.loaded;
    $('ready').textContent = !me.loaded ? 'Loading map…' : me.ready ? 'Cancel ready' : finished ? 'Rematch' : 'Ready up';
    $('status').textContent = finished ?
      'Final score  '+m.players[room.id].score+' – '+m.players[1-room.id].score+'  ·  Both players can choose Rematch.' :
      !rival ? 'Send your link to a friend. First to 5 tags or highest score after 3 minutes wins.' :
      !rival.connected ? 'Seat reserved for reconnection.' :
      me.ready ? 'Waiting for your opponent to ready up.' : 'Ready up to start. Four pulse hits score a tag.';
  }

  async function welcome(msg, channel) {
    room = msg;
    retrySince = 0;
    stored('seat:'+room.code,room.token);
    const fragment = '#join='+room.code;
    history.replaceState(null,'',location.pathname+fragment);
    $('home').hidden = true;
    $('lobby').hidden = false;
    document.body.classList.add('inRoom');
    $('quality').disabled = true;
    $('code').textContent = room.code.slice(0,4)+'-'+room.code.slice(4);
    const url = new URL(location.pathname+fragment,room.inviteOrigin || location.origin);
    $('shareLink').value = url.href;
    const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    const preview = url.hostname.endsWith('--preview.chatgpt.site');
    const lan = !hosted && url.protocol === 'http:';
    $('scope').hidden = !(loopback || preview || lan);
    $('scope').textContent = loopback ? 'This link works on this computer. Use npm run lan to play over Wi-Fi.' :
      preview ? 'This private preview link only works for its owner.' : 'Connect both devices to the same network.';
    try {
      if (!graphics) {
        const loading = preparing = play.init($('quality').value);
        const result = await loading;
        if (loading !== preparing || channel !== transport) return;
        graphics = result;
        $('roomMode').textContent = '1v1  /  Pulse tag  /  '+result;
      }
      channel.send({type:'loaded'});
    } catch { if (channel === transport) leave('Map loading failed. Try again with Lite graphics.'); }
  }
  function connect(enter) {
    const channel = transport = hosted ? httpChannel() : socketChannel();
    channel.receive = msg => {
      if (channel !== transport) return;
      if (msg.type === 'error') return leave(msg.message);
      if (msg.type === 'welcome') return welcome(msg,channel);
      if (msg.type !== 'state' || !room) return;
      state = msg;
      if (msg.phase === 'lobby' || msg.phase === 'end') lobby(msg);
      if (graphics) play.update(msg,room.id);
    };
    channel.lost = () => {
      if (transport !== channel) return;
      channel.close(false);
      transport = null;
      if (!room) return leave('Could not reach the room server. Check your connection and try again.');
      play.hide();
      retrySince ||= Date.now();
      if (Date.now()-retrySince > 19_000) return leave('Connection lost. Rejoin using the invite link.');
      $('status').textContent = 'Connection interrupted. Reconnecting…';
      $('ready').disabled = true;
      retryTimer = setTimeout(() => connect({type:'enter',version:1,code:room.code,token:room.token,name:$('nick').value}),700);
    };
    channel.open(enter);
  }
  function socketChannel() {
    let ws, timeout;
    const channel = {
      open(enter) {
        const url = new URL('/ws',location.href);
        url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(url);
        timeout = setTimeout(() => channel.lost(),10000);
        ws.onopen = () => { clearTimeout(timeout); channel.send(enter); };
        ws.onmessage = e => channel.receive(JSON.parse(e.data));
        ws.onclose = () => channel.lost();
      },
      send(data) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); },
      close(leaving) {
        clearTimeout(timeout);
        ws.onclose = null;
        if (leaving) channel.send({type:'leave'});
        ws.close();
      }
    };
    return channel;
  }

  // Workers use an authoritative shared D1 checkpoint instead of process-local sockets.
  // At most one request per browser is in flight. Group inputs and keep taps on slow links.
  function httpChannel() {
    let stopped = false, running = false, timer, credentials = {}, queue = [], failures = 0;
    const post = (messages, keepalive=false) => fetch('/api/duel', {
      method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',keepalive,
      signal:AbortSignal.timeout(5500),body:JSON.stringify({...credentials,messages})
    });
    async function poll() {
      if (running || stopped) return;
      running = true;
      const sent = queue.splice(0,32);
      const started = performance.now();
      try {
        const result = await post(sent);
        if (!result.ok) {
          if (![409,503].includes(result.status) || ++failures > 6) throw Error();
          queue.unshift(...sent);
        } else {
          const {messages} = await result.json();
          failures = 0;
          for (const msg of messages) {
            if (msg.type === 'welcome') credentials = {code:msg.code,token:msg.token};
            channel.receive(msg);
          }
        }
      } catch { if (!stopped) channel.lost(); return; }
      finally { running = false; }
      const delay = failures ? 120 : queue.length || ['play','countdown'].includes(state?.phase) ? 65 : 390;
      if (!stopped) timer = setTimeout(poll,Math.max(2,delay-(performance.now()-started)));
    }
    const channel = {
      open(enter) { queue.push(enter); poll(); },
      send(data) {
        if (stopped) return;
        if (data.type === 'input' && queue.at(-1)?.type === 'input') {
          const previous = queue.pop();
          data = {...data,fire:data.fire || previous.fire,reload:data.reload || previous.reload};
        }
        queue.push(data);
        if (!running && data.type !== 'input') { clearTimeout(timer); poll(); }
      },
      close(leaving) {
        stopped = true;
        clearTimeout(timer);
        if (leaving && credentials.token) post([{type:'leave'}],true).catch(()=>{});
      }
    };
    return channel;
  }
})();
