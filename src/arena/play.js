'use strict';

// The network always owns shield, pulses and scores. Predict only walking and aim.
function createPlay(send, leave) {
  const $ = id => document.getElementById(id);
  const game = $('game'), scene = $('scene'), overlay = $('overlay');
  let renderer, walker, world, active, round, latest, authority, mine, rival, prevRival;
  let yaw = 0, pitch = 0, seq = 0, pending = [], arrived, menu = false;
  let anim, lastFrame, lastSend, touch = matchMedia('(pointer: coarse)').matches;
  let hit = -1000, hurt = -1000, shot = -1000, enemyShot = -1000, tagged = -2000;
  let trigger = false, tap = false, reload = false, drag, stick, moveX = 0, moveZ = 0;
  const keys = new Set();
  const clamp = (x,a,b) => Math.min(b,Math.max(a,x));
  const wrap = a => Math.atan2(Math.sin(a),Math.cos(a));
  const newCanvas = () => {
    const canvas = document.createElement('canvas');
    scene.replaceChildren(canvas);
    return canvas;
  };
  function lite() {
    renderer?.dispose();
    renderer = createMapView(newCanvas(),world,walker);
    return 'Lite';
  }
  async function init(quality) {
    if (!world) {
      const r = await fetch('world.json');
      if (!r.ok) throw Error('Missing game world');
      world = await r.json();
      walker = makeWalker(world);
    }
    if (renderer) { renderer.dispose(); renderer = null; }
    if (quality === 'lite') return lite();
    const canvas = newCanvas();
    try {
      const gl = canvas.getContext('webgl2',{alpha:false,antialias:false,powerPreference:'high-performance'});
      if (!gl) return lite();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const software = ext && /swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
      if (software && quality === 'auto') return lite();
      renderer = await createRenderer(canvas);
      canvas.addEventListener('webglcontextlost', e => {
        e.preventDefault();
        if (canvas.isConnected) lite();
      });
      return '3D';
    } catch (err) {
      console.warn('Using Lite graphics', err);
      return lite();
    }
  }
  function clearInput() {
    keys.clear();
    moveX = moveZ = 0;
    drag = stick = null;
    trigger = tap = reload = false;
    $('pad').firstElementChild.style.transform = '';
  }
  function unlock() {
    if (document.pointerLockElement === game) document.exitPointerLock();
  }
  function lock() {
    if (document.pointerLockElement || !game.requestPointerLock) return;
    try { game.requestPointerLock()?.catch(() => {}); } catch {}
  }
  function toggleMenu(value) {
    menu = value;
    clearInput();
    overlay.hidden = !value;
    if (value) {
      unlock();
      $('headline').textContent = 'Duel menu';
      $('detail').textContent = 'The round continues while the menu is open.';
      $('resume').hidden = false;
    }
  }
  $('menu').onclick = () => toggleMenu(true);
  $('resume').onclick = () => { toggleMenu(false); if (!touch) lock(); };
  $('exit').onclick = leave;
  $('ammo').onclick = () => { reload = true; };
  addEventListener('blur',clearInput);
  document.addEventListener('visibilitychange',clearInput);
  document.addEventListener('pointerlockchange',clearInput);
  addEventListener('keydown', e => {
    if (!active || menu) return;
    if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.code === 'KeyR' && !e.repeat) reload = true;
    if (e.code === 'Space' && !e.repeat) tap = true;
  });
  addEventListener('keyup',e => keys.delete(e.code));
  function aim(x,y) {
    if (!active || menu || latest.phase !== 'play' || mine.respawn) return;
    yaw = wrap(yaw+x);
    pitch = clamp(pitch-y,-1.2,1.2);
  }
  document.addEventListener('mousemove', e => {
    if (document.pointerLockElement === game) aim(e.movementX*.0023,e.movementY*.0023);
  });
  function push(e) {
    const pad = $('pad'), rect = pad.getBoundingClientRect();
    const x = (e.clientX-rect.x)/rect.width-.5, y = (e.clientY-rect.y)/rect.height-.5;
    const scale = Math.max(Math.hypot(x,y),.31);
    moveX = x/scale;
    moveZ = -y/scale;
    pad.firstElementChild.style.transform = 'translate('+moveX*66+'%,'+(-moveZ*66)+'%)';
  }
  game.addEventListener('contextmenu', e => e.preventDefault());
  game.addEventListener('pointerdown',e => {
    if (menu || !active || e.button !== 0) return;
    touch = e.pointerType !== 'mouse';
    const button = e.target.closest('button');
    if (button && button.id !== 'fire') return;
    if (e.target.closest('#pad')) {
      stick = e.pointerId;
      push(e);
    } else if (button) {
      trigger = tap = true;
    } else if (touch || !document.pointerLockElement) {
      drag = {id:e.pointerId,x:e.clientX,y:e.clientY};
      if (!touch) { lock(); trigger = tap = true; }
    } else trigger = tap = true;
    if (!document.pointerLockElement) e.target.setPointerCapture?.(e.pointerId);
  });
  game.addEventListener('pointermove',e => {
    if (e.pointerId === stick) push(e);
    if (drag?.id === e.pointerId && !document.pointerLockElement) {
      const speed = touch ? 3/Math.min(innerWidth,innerHeight) : .004;
      aim((e.clientX-drag.x)*speed,(e.clientY-drag.y)*speed);
      drag.x=e.clientX; drag.y=e.clientY;
    }
  });
  for (const name of ['pointerup','pointercancel']) game.addEventListener(name,e => {
    if (stick === e.pointerId) {
      stick = null; moveX = moveZ = 0; $('pad').firstElementChild.style.transform = '';
    }
    if (drag?.id === e.pointerId) drag = null;
    if (e.pointerType === 'mouse' || e.target === $('fire')) trigger = false;
  });

  function control() {
    const held = code => Number(keys.has(code));
    const forward = clamp(held('KeyW')+held('ArrowUp')-held('KeyS')-held('ArrowDown')+moveZ,-1,1);
    const right = clamp(held('KeyD')-held('KeyA')+moveX,-1,1);
    aim((held('ArrowRight')-held('ArrowLeft'))*.055,0);
    const input = {type:'input',round,seq:++seq,forward,right,yaw,pitch,
      sprint:!!(held('ShiftLeft')||held('ShiftRight')||Math.hypot(moveX,moveZ)>.94),
      fire:!menu && (trigger || tap || !!held('Space')),reload};
    tap = reload = false;
    send(input);
    if (mine.respawn) return;
    pending.push(input);
    if (pending.length>12) pending.shift();
    mine = stepMove(walker,world,mine,input);
  }
  function update(msg,id) {
    if (msg.phase === 'lobby' || msg.phase === 'end') { hide(); return; }
    const now = performance.now(), p = msg.match.players[id], other = msg.match.players[1-id];
    if (!active || round !== msg.round) {
      clearInput();
      active = true;
      game.hidden = false;
      document.body.classList.add('playing');
      round = msg.round;
      seq = 0; pending = [];
      yaw = p.yaw; pitch = p.pitch;
      menu = false; overlay.hidden = true;
      lastFrame = lastSend = now;
      $('playerName').textContent = msg.peers[id].name;
      $('enemyName').textContent = msg.peers[1-id].name;
      authority = p; rival = other;
      cancelAnimationFrame(anim);
      anim = requestAnimationFrame(draw);
    }
    if (msg.phase === 'paused') {
      clearInput(); unlock(); overlay.hidden = false;
      $('headline').textContent = 'Duel paused';
      $('detail').textContent = 'Waiting for reconnection · '+Math.ceil(msg.wait/1000)+'s';
      $('resume').hidden = true;
      menu = true;
    }
    if (authority.shots !== p.shots) shot = now;
    if (rival.shots !== other.shots) enemyShot = now;
    if (authority.hits !== p.hits) hit = now;
    if (p.hp < authority.hp) hurt = now;
    if (p.score > authority.score) tagged = now;
    if (authority.respawn && !p.respawn) {
      yaw = p.yaw; pitch = p.pitch; clearInput(); pending = [];
    }
    pending = pending.filter(x => x.seq > msg.ack);
    mine = p.respawn ? p : pending.reduce((v,i) => stepMove(walker,world,v,i),p);
    prevRival = !other.respawn && !rival.respawn ? rival : other;
    rival = other; authority = p; latest = msg; arrived = now;
    const seconds = Math.ceil(msg.match.ticksLeft/30);
    $('time').textContent = Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    $('scoreA').textContent = p.score;
    $('scoreB').textContent = other.score;
    $('hp').textContent = p.hp;
    $('bar').value = p.hp;
    $('mag').textContent = p.ammo;
    $('charge').textContent = p.reload ? 'Reloading' : 'Pulse';
  }

  function draw(now) {
    if (!active) return;
    const dt = now-lastFrame;
    lastFrame = now;
    if (latest.phase === 'play' && now-lastSend >= 1000/30-1) {
      control();
      lastSend = Math.max(lastSend+1000/30, now-16);
    }
    const ratio = clamp((now-arrived)/66,0,1);
    const bot = {...rival};
    for (const k of ['x','y','z']) bot[k] = prevRival[k]+(rival[k]-prevRival[k])*ratio;
    bot.yaw = prevRival.yaw+wrap(rival.yaw-prevRival.yaw)*ratio;
    const fade = start => clamp(1-(now-start)/180,0,1);
    const fx = {now,fire:fade(shot),enemyFire:fade(enemyShot),damage:fade(hurt),hit:fade(hit),low:dt>65};
    renderer.draw({...mine,yaw,pitch},bot,fx);
    $('hit').style.opacity = fx.hit;
    $('wash').style.opacity = fx.damage;
    const counting = latest.phase === 'countdown';
    $('banner').textContent = counting ? Math.max(1,Math.ceil(latest.wait/1000)) :
      mine.respawn ? 'Respawn in '+Math.ceil(mine.respawn/30) :
      now-tagged < 1200 ? 'Tag +1' : '';
    $('hint').textContent = counting ? 'First to 5 tags' : mine.respawn ? '' :
      mine.reload ? 'Reloading…' : mine.protection ? 'Protected until you fire · '+Math.ceil(mine.protection/30)+'s' :
      bot.protection ? 'Opponent protected' : touch && !menu && latest.match.tick < 150 ?
      'Drag to aim · Tap ammo to reload' : !touch && !document.pointerLockElement && !menu ?
      'Click to aim · Hold to fire · R to reload' : '';
    anim = requestAnimationFrame(draw);
  }
  function hide() {
    if (!active) return;
    active = false;
    clearInput(); unlock(); cancelAnimationFrame(anim);
    document.body.classList.remove('playing');
    game.hidden = true;
  }
  function dispose() {
    hide();
    renderer?.dispose(); renderer = null;
    scene.replaceChildren();
  }
  return {init,update,hide,dispose};
}
