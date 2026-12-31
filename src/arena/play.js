'use strict';

const ARENA_COLORS=['#bce858','#ff8354','#91aaff','#ffc538','#5bdbff','#ef72c2','#44dfae','#c99aff'];
const GUN_ICONS=[
  'M2 12h14l9-3h14V6h12v4h20v3h17v-2h7v6H72v4H48l5 10-9 2-5-12h-6l-4 10h-8l4-12-8-2-13 5H2Z',
  'M6 11h19v-2h9V6h11v3h18v3h18v6H64v4H52l4 11H44l-2-11H33l-4 10H18l5-15H10v5H6Z',
  'M2 15h16l9-4h9V9h53V7h3v7H71v5H49v2H32v3H22l-7-5-13 6ZM51 16h39v2H51Z',
  'M2 13h23l6-3h5V8h-6V4h4v1h18V2h6v7h-8v2h23v2h18v-2h5v6H72v3H49v6h-9v-5h-7l-4 10h-8l4-12H14L2 23Z',
  'M24 7h51v8H59l-2 5H43l-3 11H23l6-17-5-2Zm21 8-1 4h11l1-4Z',
  'M2 9h14l8 4h4l3-6h9V4h11v3h17v3h10v3h14v-2h6v5H75v3h-9l4 12h-3l-6-12h-4v12H41V20h-6l-5 11h-9l6-13H15l-13 6Z'
];

function createPlay(send,leave,sound,stats) {
  const $=id=>document.getElementById(id);
  const {mix,clamp,wrap,trace,camera,feet,direction}=ArenaMotion,{WEAPONS,TICK_RATE}=ArenaGame;
  const game=$('game'),scene=$('scene'),overlay=$('overlay'),guide=$('guide');
  const stepMs=1000/TICK_RATE;
  const markers=createArenaMarkers($('markers'));
  let rendererType='3d',currentMode=ArenaRules.find('solo'),colors=ARENA_COLORS;
  let world,walker,renderer,active=false,model,latest,id,round,auth,session=0,roaming=false;
  let residents,chat;
  const handheld=matchMedia('(pointer:coarse)').matches;
  let yaw=0,pitch=0,slot=0,menu=false,third=false,touch=handheld;
  let aimLock=false,duckLock=false,sensitivity=1,lookKick=0,swayX=0,swayY=0;
  let trigger=false,tap=false,reload=false,jump=false,scope=false;
  let drag,stick,firePointer,moveX=0,moveZ=0,pickTimer,pickPointer,dismissPicker=false;
  let scopePointer,firstPress,jumpPointer,padRect,padDirty=false,sprinting=false;
  const pad=$('pad'),aimButton=$('aim'),fireButton=$('fire');
  let anim,lastFrame,acc=0,lastShot=0,lastEvent=0,lastTag=0,shownFeed='',shownScore='',nextHUD=0;
  let hit=-1e6,hurt=-1e6,hurtYaw=0,tagged=-1e6,fired=-1e6,tagName='',kick=0,land=0;
  let recovery=1,damageTarget=-1,damageAmount=0,damageCritical=false;
  let lastSupport,stepOffset=0,roamBoom,lowDetail=false;
  let zoom=0,lastBob=0,elapsed=0,lastCount=0,frameAverage=16,tablePinned=false;
  let flybyAt=0,objectiveAt=0;
  const stoneShots=new Int32Array(8),vestShots=new Int32Array(8),impactShots=new Int32Array(8);
  let debris,steps=[],flashes=[],trails=[],detection=[],geometry,showHint=0;
  const keys=new Set(),touchButtons=new Map();
  const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)');
  const diagnostics=document.createElement('output');
  diagnostics.id='diagnostics';
  diagnostics.setAttribute('aria-live','off');
  let frames=0,lastMeasure=0,cycleTicks=0,cycleRemaining=0;
  const put=(id,value)=>{const el=$(id),v=String(value);if(el.textContent!==v)el.textContent=v;};
  const glyphs=WEAPONS.map((gun,i)=>{
    const btn=document.createElement('button');
    btn.type='button';btn.title=gun.kind+' ('+(i+1)+')';btn.setAttribute('aria-label',gun.name);
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
    icon.setAttribute('viewBox','0 0 100 35');
    const path=document.createElementNS(icon.namespaceURI,'path');path.setAttribute('d',GUN_ICONS[i]);
    icon.append(path);
    const kind=document.createElement('small');kind.textContent=gun.kind;
    btn.append(icon,(i+1)+' '+gun.name,kind);
    btn.onclick=()=>choose(i);$('guns').append(btn);
    return btn;
  });
  const canvas=()=>{const el=document.createElement('canvas');scene.replaceChildren(el);return el;};
  // A quick return from the menu can reuse the exact scene, shader programs
  // and textures. Keep at most one complete renderer and release it before
  // creating a different one. No actors, input or match state are restored.
  let idleView,readyQuality;
  function releaseIdle() {
    if(!idleView)return;
    clearTimeout(idleView.timer);
    idleView.view.dispose();
    idleView=null;
  }
  function reuse(quality,explore) {
    if(!idleView)return false;
    const {view,target,mode,free,timer}=idleView;
    if(mode!==quality || free!==explore || view.lost?.()) {
      releaseIdle();
      return false;
    }
    clearTimeout(timer);
    idleView=null;
    scene.replaceChildren(target);
    renderer=view;
    readyQuality=quality;
    renderer.reset?.();
    return true;
  }
  function lite() {
    readyQuality=null;
    renderer?.dispose();
    rendererType='lite';$('bounce').hidden=true;
    renderer=createMapView(canvas(),world,walker,roaming);
    return renderer.ready.then(()=>'Lite');
  }
  // A practice round runs its room and renderer in the same page. Share
  // the map object so both use the same cached collision and spawn index.
  let loadingWorld;
  function worldData(priority='auto') {
    if(world)return Promise.resolve(world);
    if(loadingWorld)return loadingWorld;
    const file=ArenaGame.WORLD_FILE;
    const request=fetch(file,{cache:file.startsWith('assets/')?'default':'no-cache',priority}).then(async r=>{
      if(!r.ok)throw Error('Missing game world');
      const map=await r.json();
      if(map.outline && !map.spawnPlan?.areas?.length)throw Error('Refresh to load the new campus.');
      return map;
    }).catch(error=>{
      if(loadingWorld===request)loadingWorld=null;
      throw error;
    });
    return loadingWorld=request;
  }
  async function init(quality,explore=false) {
    const epoch=++session;
    roaming=explore;
    if (!world) {
      const map=await worldData();
      if (epoch!==session) return;
      walker=ArenaGame.layout(map).walker;world=map;
      geometry=makeRadar();
    }
    if (epoch!==session) return;
    if(reuse(quality,explore))return quality==='lite'?'Lite':quality==='native'?'Native':'3D';
    renderer?.dispose();renderer=null;
    readyQuality=null;
    if (quality==='lite') {
      const label=await lite();
      if(epoch===session && scene.firstElementChild?.dataset?.renderer==='depth')readyQuality=quality;
      return label;
    }
    const target=canvas();
    try {
      const gl=target.getContext('webgl2',{alpha:false,antialias:!(handheld && quality==='auto'),powerPreference:'high-performance'});
      if (!gl) return lite();
      const ext=gl.getExtension('WEBGL_debug_renderer_info');
      const software=ext && /swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
      if (software && quality==='auto') return lite();
      const current=await createRenderer(target,quality,roaming);
      if (epoch!==session) {current.dispose();return;}
      renderer=current;readyQuality=quality;rendererType='3d';$('bounce').hidden=false;
      target.addEventListener('webglcontextlost',e=>{
        e.preventDefault();
        if (idleView?.view===current)releaseIdle();
        else if (renderer===current && target.isConnected) lite();
      });
      return quality==='native'?'Native':'3D';
    } catch (e) {
      if (epoch!==session) return;
      console.warn('Using Lite graphics',e);
      return lite();
    }
  }

  const remembered=(key,initial)=>{
    try {return localStorage.getItem(key) ?? initial;} catch {return initial;}
  };
  function save(key,value) {try{localStorage.setItem(key,value);}catch{}}
  let bounce=remembered('arena-bounce','1')!=='0';
  function showBounce() {
    $('bounce').setAttribute('aria-pressed',String(bounce));
    put('bounceValue',bounce?'On':'Off');
  }
  $('bounce').onclick=()=>{
    if (rendererType!=='3d') return;
    bounce=!bounce;showBounce();save('arena-bounce',bounce?'1':'0');
  };
  showBounce();
  third=remembered('arena-view','1')==='3';
  function showMode() {
    put('view',third?'3P':'1P');
    put('camera',third?'Third person':'First person');
  }
  function changeMode() {
    third=!third;roamBoom=undefined;showMode();
    if (!roaming) save('arena-view',third?'3':'1');
    sound.play('click',.18);
  }
  showMode();
  $('sensitivity').value=remembered('arena-aim','100');
  $('sensitivity').oninput=()=>{
    sensitivity=+$('sensitivity').value/100;
    put('sensValue',Math.round(sensitivity*100)+'%');
    save('arena-aim',String($('sensitivity').value));
  };
  $('sensitivity').oninput();
  // A brief tap cycles the weapon. Holding the same control opens a larger
  // six-way selector without adding permanent buttons to the phone HUD.
  function closePicker() {
    clearTimeout(pickTimer);pickPointer=null;dismissPicker=false;
    game.classList.remove('picking');
    $('nextGun').setAttribute('aria-expanded','false');
  }
  function showScores(show,pin=false) {
    tablePinned=pin;$('table').hidden=!show;
    $('scores').setAttribute('aria-expanded',String(show));
  }
  function clear() {
    chat?.reset();
    closePicker();
    keys.clear();touchButtons.clear();moveX=moveZ=0;drag=stick=firePointer=null;
    tap=trigger=scope=reload=jump=false;duckLock=aimLock=false;
    scopePointer=firstPress=jumpPointer=padRect=null;
    sprinting=padDirty=false;
    pad.firstElementChild.style.transform='';
    pad.classList.remove('running','moving');
    fireButton.classList.remove('tracking','slideTarget');
    $('duck').setAttribute('aria-pressed','false');$('aim').setAttribute('aria-pressed','false');
    showScores(false);
  }
  function unlock() {if (document.pointerLockElement===game) document.exitPointerLock();}
  function lock() {
    if (document.pointerLockElement || !game.requestPointerLock) return;
    try {game.requestPointerLock()?.catch(()=>{});} catch {}
  }
  function presentMenu(value,paused=false) {
    menu=value;overlay.hidden=!value;
    for(const child of game.children||[]) if (child!==overlay) child.inert=value;
    if (value) {
      $('resume').hidden=paused;
      $(paused?'camera':'resume').focus({preventScroll:true});
    } else if (active) {
      game.focus({preventScroll:true});
      // Tab or Enter may arrive before the first frame after resuming.
      if (chat && !game.inert && !document.hidden) chat.update(residents.nearest(model.mine),model.mine);
    }
  }
  function toggleMenu(value) {
    if (!active || latest.phase==='paused') return;
    clear();
    if (value) {
      put('headline',roaming?'Free roam':'Match menu');
      put('detail',roaming?'Paused · Thapathali Campus':'The round continues while the menu is open.');
    }
    presentMenu(value);
    if (value) unlock();
  }
  function choose(i) {
    closePicker();
    if (active && !menu && !roaming && WEAPONS[i]) {
      slot=i;aimLock=false;$('aim').setAttribute('aria-pressed','false');
    }
  }
  function aim(x,y) {
    if ((!x && !y) || !active || menu || latest.phase!=='play' || auth.respawn) return;
    const rate=sensitivity/Math.pow(zoom || 1,.86);
    yaw=wrap(yaw+x*rate);pitch=clamp(pitch-y*rate,-1.29,1.29);
    swayX=clamp(swayX+x*rate,-.14,.14);swayY=clamp(swayY+y*rate,-.12,.12);
  }
  $('menu').onclick=()=>toggleMenu(true);
  $('resume').onclick=()=>{toggleMenu(false);if(!touch)lock();};
  $('view').onclick=$('camera').onclick=changeMode;
  $('exit').onclick=leave;
  $('ammo').onclick=()=>{reload=true;};
  $('nextGun').onpointerdown=e=>{
    if (e.button!==0 || !active || menu) return;
    clearTimeout(pickTimer);pickPointer=e.pointerId;
    pickTimer=setTimeout(()=>{
      if (!active || menu) return;
      showScores(false);
      game.classList.add('picking');
      $('nextGun').setAttribute('aria-expanded','true');
      sound.play('click',.18);
    },300);
  };
  $('nextGun').onclick=()=>{
    if (!game.classList.contains('picking')) choose((slot+1)%WEAPONS.length);
  };
  // Release after a long press can synthesize a click on the newly visible
  // backdrop. Dismiss only a fresh press that begins on the backdrop.
  $('guns').onpointerdown=e=>{
    dismissPicker=e.target===$('guns');
  };
  // Keep the backdrop in place through pointerup. Otherwise a synthesized
  // click on touch devices can activate a control underneath the selector.
  $('guns').onclick=e=>{
    if (dismissPicker && e.target===$('guns')) closePicker();
  };
  $('scores').onclick=()=>showScores(!tablePinned,!tablePinned);
  $('table').onclick=()=>showScores(false);
  $('aim').onclick=()=>{$('aim').setAttribute('aria-pressed',String(aimLock=!aimLock));};
  $('duck').onclick=()=>{$('duck').setAttribute('aria-pressed',String(duckLock=!duckLock));};
  $('toss').onclick=()=>action('throw');
  $('ping').onclick=()=>action('pingMark');
  $('jump').onpointerdown=e=>{jump=true;jumpPointer=e.pointerId;e.preventDefault();};
  // Browsers can omit click while another finger holds the stick. Handle
  // HUD taps once, on release over the original control. Leave menu
  // scrolling, mouse clicks and keyboard activation to the browser.
  const control='button,#guns,#table';
  game.addEventListener('touchstart',e=>{
    if (!active || menu || game.inert) return;
    for (const t of e.changedTouches) {
      const button=t.target.closest(control);
      if (!button || overlay.contains(button)) continue;
      e.preventDefault();
      // Aim supports a continuous slide to Fire. Its pointerup owns the tap.
      if (button!==fireButton && button!==aimButton && button.id!=='jump') touchButtons.set(t.identifier,button);
    }
  },{passive:false});
  for (const type of ['touchend','touchcancel']) game.addEventListener(type,e=>{
    for (const t of e.changedTouches) {
      const button=touchButtons.get(t.identifier);
      if (!button) continue;
      touchButtons.delete(t.identifier);
      if (type!=='touchend' || !active || menu || game.inert) continue;
      e.preventDefault();
      if (document.elementFromPoint(t.clientX,t.clientY)?.closest(control)===button) button.click();
    }
  },{passive:false});
  addEventListener('blur',clear);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)releaseIdle();
    clear();
    // Never replay a burst of old actions after a background tab wakes up.
    if (active) {lastFrame=performance.now();acc=0;}
  });
  document.addEventListener('pointerlockchange',()=>{
    if (document.pointerLockElement===game && drag?.scope) drag=null;
    if (active && !document.pointerLockElement && !menu && !touch) {clear();toggleMenu(true);}
  });
  addEventListener('keydown',e=>{
    if (!active || game.inert || guide.open || e.metaKey || e.altKey) return;
    if (!menu && chat?.key(e)) return;
    if (e.code==='Escape' && !document.pointerLockElement && !e.repeat) {
      e.preventDefault();toggleMenu(!menu);return;
    }
    if (menu) {
      if (e.code==='Tab') {
        const controls=Array.from(overlay.querySelectorAll('button,input,select')).filter(el=>!el.hidden && !el.disabled);
        const index=controls.indexOf(document.activeElement);
        e.preventDefault();
        controls[(index+(e.shiftKey ? -1 : 1)+controls.length)%controls.length]?.focus();
      }
      return;
    }
    if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Tab'].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code==='Space') {jump=true;jumpPointer=null;}
    if (e.code==='KeyV') changeMode();
    if (e.code==='KeyG') $('bounce').click();
    if (e.code==='KeyM') $('mute').click();
    if (roaming) return;
    if (e.code==='KeyT') action('throw');
    if (e.code==='KeyZ') action('pingMark');
    if (e.code==='KeyR') reload=true;
    if (e.code==='KeyF') tap=true;
    if (e.code==='KeyQ') choose((slot+1)%WEAPONS.length);
    if (e.code==='Tab') showScores(true,tablePinned);
    if (/^Digit[1-6]$/.test(e.code)) choose(+e.code.slice(-1)-1);
  });
  addEventListener('keyup',e=>{
    keys.delete(e.code);
    if (e.code==='Tab' && !tablePinned) showScores(false);
  });
  document.addEventListener('mousemove',e=>{
    if (document.pointerLockElement===game) aim(e.movementX*.0022,e.movementY*.0022);
  });
  let lastWheel=0;
  game.addEventListener('wheel',e=>{
    if (menu || performance.now()-lastWheel<120) return;
    lastWheel=performance.now();choose((slot+(e.deltaY>0?1:WEAPONS.length-1))%WEAPONS.length);
  });
  addEventListener('resize',()=>{padRect=null;});
  function push(e) {
    const rect=padRect||=pad.getBoundingClientRect();
    if(!rect.width || !rect.height)return;
    const x=(e.clientX-rect.x)/rect.width-.5,y=(e.clientY-rect.y)/rect.height-.5;
    // Radial dead zone and continuous analog travel. A little hysteresis
    // keeps a thumb near the sprint threshold from switching every frame.
    const radius=Math.hypot(x,y);
    const strength=clamp((radius-.05)/.26,0,1);
    const scale=radius ? strength*(.68+.32*strength)/radius : 0;
    moveX=x*scale;moveZ=-y*scale;
    sprinting=moveZ>.2 && radius>(sprinting ? .26 : .30);
    padDirty=true;
  }
  function drawPad() {
    padDirty=false;
    pad.firstElementChild.style.transform=stick==null?'':'translate3d('+moveX*66+'%,'+(-moveZ*66)+'%,0)';
    pad.classList.toggle('moving',stick!=null);
    pad.classList.toggle('running',sprinting && !aimLock && !scopePointer && !trigger && !duckLock);
  }
  function startFire(point) {
    trigger=true;
    if (point) firePointer=point;
    // Preserve a quick press between two slow frames. Subsequent rounds
    // track live aim, even if the first frame advances several ticks. A
    // chorded mouse press arrives via mousedown without a new pointer.
    firstPress??={id:point?.id,mouse:!point?.touch,yaw,pitch,weapon:slot,aim:aiming()};
    if (!point?.touch) return;
    fireButton.classList.add('tracking');
    padDirty=true;
  }
  game.addEventListener('contextmenu',e=>e.preventDefault());
  game.addEventListener('pointerdown',e=>{
    if (menu || !active || e.target.closest('#table') || (chat && e.target.closest('#localChat')) || game.classList.contains('picking')) return;
    const finger=e.pointerType!=='mouse';
    touch=finger;
    if (!touch && e.button===1) {e.preventDefault();action('pingMark');return;}
    if (!roaming && !touch && e.button===2) {
      if (!e.target.closest('button')) {
        scope=true;
        // Track the right drag until pointer lock takes over. Browsers
        // that refuse the lock must still allow aiming without shooting.
        if (!document.pointerLockElement && !drag) {
          drag={id:e.pointerId,x:e.clientX,y:e.clientY,scope:true};
          try {e.target.setPointerCapture?.(e.pointerId);} catch {}
        }
        lock();
      }
      return;
    }
    if (e.button!==0) return;
    const button=e.target.closest('button');
    if (finger && button===aimButton && !roaming) {
      if (scopePointer) return;
      const rect=fireButton.getBoundingClientRect();
      scopePointer={id:e.pointerId,x:e.clientX,y:e.clientY,touch:true,
        cx:rect.left+rect.width/2,cy:rect.top+rect.height/2,
        radius:rect.width*.53,firing:false,tracking:false};
      aimButton.setAttribute('aria-pressed','true');
      fireButton.classList.add('slideTarget');
      padDirty=true;
    } else if (button && button!==fireButton) return;
    else if (e.target.closest('#pad')) {
      if (stick!=null) return;
      padRect=null;stick=e.pointerId;push(e);
    } else {
      const point={id:e.pointerId,x:e.clientX,y:e.clientY,touch:finger};
      if (roaming) {
        if (!drag) drag=point;
        if (!touch) lock();
      } else if (button || !touch) {
        if (touch && firePointer) return;
        startFire(point);
        if (!touch && !document.pointerLockElement) lock();
      } else if (!drag) drag=point;
    }
    if (!document.pointerLockElement) {
      try {e.target.setPointerCapture?.(e.pointerId);} catch {}
    }
  });
  game.addEventListener('pointermove',e=>{
    if (e.pointerId===stick) return push(e);
    // Preserve direct slides to Fire. Dragging Aim in other directions
    // steers immediately and cannot accidentally fire or toggle on release.
    const s=scopePointer;
    if (s?.id===e.pointerId && !s.firing && !s.tracking) {
      if (!firePointer && Math.hypot(e.clientX-s.cx,e.clientY-s.cy)<=s.radius) {
        s.firing=true;
        startFire({id:e.pointerId,x:e.clientX,y:e.clientY,touch:true});
        return;
      }
      const dx=e.clientX-s.x,dy=e.clientY-s.y,length=Math.hypot(dx,dy);
      if (length<4) return;
      // Keep the sight still if this swipe points into the trigger.
      const tx=s.cx-s.x,ty=s.cy-s.y;
      if (!firePointer && dx*tx+dy*ty>0 && Math.abs(dx*ty-dy*tx)<=s.radius*length) return;
      s.tracking=true;
      fireButton.classList.remove('slideTarget');
    }
    // A separate looking finger keeps control while Fire is pressed.
    // Track both positions so releasing either never jumps the aim.
    const look=drag || (s?.tracking?s:null);
    const point=drag?.id===e.pointerId ? drag : firePointer?.id===e.pointerId ? firePointer :
      s?.tracking && s.id===e.pointerId ? s : null;
    if (point && !document.pointerLockElement) {
      if (!look || point===look) {
        const dx=e.clientX-point.x,dy=e.clientY-point.y;
        const speed=point.touch?3/Math.min(innerWidth,innerHeight):.004;
        aim(dx*speed,dy*speed);
      }
      point.x=e.clientX;point.y=e.clientY;
    }
  });
  // A mouse emits pointerdown only for the first button in a chord.
  // Listen for the additional buttons too, without duplicating a touch tap
  // or firing when the player is clicking a menu or the score table.
  game.addEventListener('mousedown',e=>{
    if (!active || menu || roaming || touch || game.classList.contains('picking') ||
        e.target.closest('button,#table,#pad')) return;
    if (e.button===2) scope=true;
    if (e.button===0 && (e.buttons&1) && (e.buttons&~1)) {startFire();lock();}
    if (e.button===1 && (e.buttons&~4)) {e.preventDefault();action('pingMark');}
  });
  addEventListener('mouseup',e=>{
    if (e.button===2) {scope=false;if (drag?.scope) drag=null;}
    if (e.button===0 && !touch) trigger=false;
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture']) game.addEventListener(name,e=>{
    if(name==='lostpointercapture' && e.pointerType==='mouse')return;
    if (pickPointer===e.pointerId) {clearTimeout(pickTimer);pickPointer=null;}
    const released=name==='pointerup';
    if (!released && e.pointerType==='mouse') {
      if (firstPress?.mouse) firstPress=null;
      scope=trigger=false;
    }
    if (jumpPointer===e.pointerId) {if(!released)jump=false;jumpPointer=null;}
    if (stick===e.pointerId) {stick=padRect=null;moveX=moveZ=0;sprinting=false;padDirty=true;}
    if (drag?.id===e.pointerId) {
      if (drag.scope) scope=false;
      drag=null;
    }
    if (scopePointer?.id===e.pointerId) {
      if (released && !scopePointer.firing && !scopePointer.tracking &&
          document.elementFromPoint(e.clientX,e.clientY)?.closest('button')===aimButton)
        aimLock=!aimLock;
      scopePointer=null;
      aimButton.setAttribute('aria-pressed',String(aimLock));
      fireButton.classList.remove('slideTarget');
      padDirty=true;
    }
    if (e.pointerId===firePointer?.id) {
      if (!released && firstPress?.id===e.pointerId) firstPress=null;
      firePointer=null;trigger=false;
      fireButton.classList.remove('tracking');
      padDirty=true;
    }
  });
  function aiming() {return scope || aimLock || !!scopePointer;}
  function input() {
    const held=key=>+keys.has(key);
    const forward=clamp(held('KeyW')+held('ArrowUp')-held('KeyS')-held('ArrowDown')+moveZ,-1,1);
    const right=clamp(held('KeyD')-held('KeyA')+moveX,-1,1);
    aim((held('ArrowRight')-held('ArrowLeft'))*.028,0);
    const press=firstPress;
    firstPress=jumpPointer=null;
    const command={forward,right,yaw:press?.yaw??yaw,pitch:clamp((press?.pitch??pitch)+lookKick,-1.31,1.31),weapon:press?.weapon??slot,
      sprint:!!(held('ShiftLeft')||held('ShiftRight')||sprinting),
      third,duck:!!(duckLock||held('KeyC')),aim:press?.aim??aiming(),fire:!menu && (trigger||tap||!!press||!!held('KeyF')),
      reload,jump};
    tap=reload=jump=false;
    return command;
  }
  function localFire(p,now) {
    fired=now;lastShot=p.shots;
    const strength=WEAPONS[p.weapon].kick;
    sound.shot(p.weapon);
    // Fast receiver movement, with a separate, smaller angular impulse.
    // A braced weapon transfers less motion to the player's line of sight.
    kick=Math.min(2.15,kick+1.08*strength);
    recovery=Math.exp(-stepMs/(42+17*strength));
    lookKick=Math.min(.065,lookKick+.014*strength*(1-.55*p.ads)*(1-.17*p.crouch));
    flashes[id]=now;debris.brass(p,id,id,now);
  }
  function tick(now) {
    // Recover aim on the 60 Hz input clock, including when a slow display
    // frame has to process several trigger edges. Render between ticks.
    lookKick*=recovery;
    const action=input(),{cmd,fired:shot,p,previous}=model.step(action);
    if (p.respawn || p.away) return;
    if (!roaming) send(cmd);
    if (shot && (p.shots>lastShot || now-fired>WEAPONS[p.weapon].interval*stepMs*1.4)) localFire(p,now);
    if (p.weapon!==previous.weapon) {sound.cancelMagazine();drawWeapon(p.weapon);}
    if (p.reload>previous.reload) sound.magazineChange(p.weapon);
    if (p.slide>previous.slide) sound.play('slide',.29);
    if (cmd.jump && !previous.jumpHeld && !p.grounded && p.vy>previous.vy) sound.play('jump',.32);
  }
  function names(msg,i) {return msg.peers[i]?.name||'Player';}
  function ranking(msg) {
    return msg.peers.map((_,i)=>i).filter(i=>msg.match.players[i]).sort((a,b)=>{
      const p=msg.match.players;
      return p[b].points-p[a].points || p[b].score-p[a].score || p[a].deaths-p[b].deaths || a-b;
    });
  }
  function scores(msg) {
    const {players}=msg.match;
    // The practice room can publish every simulation step. Avoid sorting
    // the board, formatting names and touching the DOM on movement alone.
    if(shownScore && players.length===shownScore.match.players.length &&
       msg.match.teamScores?.[0]===shownScore.match.teamScores?.[0] &&
       msg.match.teamScores?.[1]===shownScore.match.teamScores?.[1] &&
       players.every((p,i)=>{
         const q=shownScore.match.players[i];
         return p?.score===q?.score && p?.deaths===q?.deaths && p?.points===q?.points &&
           p?.away===q?.away && msg.peers[i]?.name===shownScore.peers[i]?.name;
       }))return;
    shownScore=msg;
    const order=ranking(msg),enemy=order.find(i=>i!==id);
    const {teamScores}=msg.match,team=players[id].team;
    put('scoreA',teamScores?teamScores[team]:players[id].score);
    put('scoreB',teamScores?teamScores[1-team]:players[enemy]?.score ?? 0);
    put('playerName',teamScores?ArenaRules.TEAM_NAMES[team]:names(msg,id));
    put('enemyName',teamScores?ArenaRules.TEAM_NAMES[1-team]:enemy===undefined?'Open':names(msg,enemy));
    if (msg.match.hunt) {
      const remaining=players.slice(1).filter(p=>p.hp>0).length;
      put('playerName','Defeated');put('scoreA',players.length-1-remaining);
      put('enemyName','Remaining');put('scoreB',remaining);
      put('objective',remaining===1?'Last bot':remaining+' bots left');
    }
    const body=$('table');body.replaceChildren();
    function row(rank,name,points,outs,mine,i,objective) {
      const div=document.createElement('div'),label=document.createElement('span');
      label.textContent=name;
      if (mine) div.className='mine';
      if (i!==undefined) label.style.setProperty('color',colors[i]);
      div.append(rank,label,Object.assign(document.createElement('b'),{textContent:points}),
        Object.assign(document.createElement('b'),{textContent:outs}));
      if (teamScores) div.append(Object.assign(document.createElement('b'),{textContent:objective}));
      body.append(div);
    }
    body.classList.toggle('team',!!teamScores);
    row('#','Player','Tags','Outs',false,undefined,'Pts');
    for(const [k,i] of order.entries()) row(String(k+1),names(msg,i)+(players[i].away?' · Offline':''),players[i].score,players[i].deaths,i===id,i,players[i].points);
    body.append(diagnostics);
  }
  let tossAt=-1e6,tossLife=-1,pingAt=-1e6,toastAt=-1e6,notice='',jolt=0;
  let supplies=[],snapshotTime=0,throwTimes=[];
  function action(type) {
    if (roaming || !active || menu || latest?.phase!=='play' || !auth?.hp || auth.respawn || auth.away ||
        (type==='pingMark' && latest.match.hunt)) return;
    const now=performance.now();
    const data={type,round,yaw,pitch:clamp(pitch+lookKick,-1.31,1.31),third};
    if (type==='throw') {
      if (!auth.grenades || (tossLife===auth.deaths && now-tossAt<800)) return;
      tossAt=throwTimes[id]=now;tossLife=data.life=auth.deaths;
      sound.play('pinpull',.44,1.19);
      sound.play('toss',.49,1,null,.22,.085);
    } else {
      if (auth.team<0 || now-pingAt<900) return;
      pingAt=now;data.viewTick=latest.match.tick;
    }
    send(data);
  }
  function drawWeapon(weapon,pos=null) {
    sound.drawWeapon(weapon,pos);
  }
  function confirmDamage(now,target,amount,critical) {
    if(target===id || !(amount>0))return;
    // Only add damage the room actually deducted. A scatter shot may
    // arrive in two pieces, and snapshots may carry the same event again.
    const same=target===damageTarget && now-hit<335;
    damageAmount=amount+(same ? damageAmount : 0);
    damageCritical=!!critical || (same && damageCritical);
    damageTarget=target;hit=now;
    put('damage',damageAmount);
    $('damage').classList.toggle('critical',damageCritical);
    $('hit').classList.toggle('critical',!!critical);
  }
  function receiveWorld(msg,now,first,mine) {
    const m=msg.match,prev=first?null:latest.match;
    if (!prev || m.tick!==prev.tick || msg.phase!==latest.phase) snapshotTime=now;
    const map=ArenaGame.layout(world);
    const cases=m.huntSupplies??map.spawns.area?.(m.area)?.supplies??map.supplies;
    supplies=cases.filter(s=>m.supplies?.[s.id]?.[0]<=m.tick);
    if (!prev || msg.phase!=='play') return;
    for (const [i,p] of m.players.entries()) {
      const old=prev.players[i];
      if (i===id || !p || p.away || p.respawn || !old || old.away || old.respawn || p.deaths!==old.deaths ||
          Math.hypot(p.x-mine.x,p.z-mine.z)>136) continue;
      if (p.weapon!==old.weapon) drawWeapon(p.weapon,p);
      if (p.reload>old.reload) {
        const name=p.weapon===5?'belt':p.weapon===2?'rack':'reload';
        sound.play(name,.26,p.weapon===4?1.13:.96,p,.12);
      }
      if (old.grounded && !p.grounded && p.vy>5) sound.play('jump',.26,1,p,.16);
    }
    for (const g of m.grenades||[]) {
      const before=prev.grenades?.find(b=>b.id===g.id);
      if (!before && g.by!==id && g.fuse>ArenaGame.FRAG_FUSE-20) {
        throwTimes[g.by]=now-(ArenaGame.FRAG_FUSE-g.fuse)*stepMs;
        const owner=m.players[g.by];
        if (owner) {
          sound.play('pinpull',.31,1.19,owner,.16);
          sound.play('toss',.41,1,owner,.22,.085);
        }
      }
      if (g.bounces>(before?.bounces||0)) sound.play('bounce',.42/Math.sqrt(g.bounces),.92+g.bounces*.057,g,.4);
    }
    for (const b of m.blasts||[]) {
      if (m.tick-b.at>24 || prev.blasts?.some(old=>old.id===b.id)) continue;
      sound.play('shock',1.08,.98+Math.random()*.04,b,.98);
      const gap=Math.hypot(b.x-mine.x,b.y-mine.y,b.z-mine.z);
      jolt=Math.max(jolt,clamp(1-gap/85,0,1));
      if (b.by===id && b.hits.some(([k])=>k!==id)) {
        for(const [target,amount] of b.hits)confirmDamage(now,target,amount,false);
        sound.play('impact',.35,.95);
      }
      if (b.hits.some(([k])=>k===id)) {
        hurt=now;hurtYaw=Math.atan2(b.x-mine.x,mine.z-b.z);sound.play('vest',.58,.89);
      }
    }
    for (const [i,s] of (m.supplies||[]).entries()) {
      if (s[0]<=m.tick || s[0]===prev.supplies?.[i]?.[0]) continue;
      const item=cases[i];
      if (!item) continue;
      if (s[1]===id) {
        toastAt=now;notice=item.kind==='ammo'?'Magazines full':'+'+s[2]+' shield';
        if (item.kind==='ammo') sound.cancelMagazine();
        sound.play('pickup',.44,item.kind==='ammo'?.92:1.12);
      } else if (Math.hypot(item.x-mine.x,item.z-mine.z)<65) {
        sound.play('pickup',.19,1,item);
      }
    }
    if (msg.marks?.some(mark=>!latest.marks?.some(old=>old.id===mark.id && old.until===mark.until))) {
      sound.play('pingmark',.46,1);
    }
  }
  // Animate between packets using the same collision sweep as the server.
  // Extrapolation is bounded, and a client never resolves a blast or a tag.
  function projectiles(fx,now) {
    const {grenades,blasts,tick}=latest.match;
    const ticks=latest.phase==='play'?clamp((now-snapshotTime)/stepMs,0,6):0;
    if (grenades?.length) fx.grenades=grenades.map(g=>{
      const p={...g},advance=Math.min(ticks,p.fuse-1),whole=Math.floor(advance);
      for (let i=0;i<whole;i++) ArenaGame.stepGrenade(walker,world,p);
      if (advance>whole) {
        const next={...p};
        ArenaGame.stepGrenade(walker,world,next);
        for (const key of ['x','y','z','fuse']) p[key]=mix(p[key],next[key],advance-whole);
      }
      return p;
    });
    if (blasts?.length) fx.blasts=blasts.map(b=>({...b,age:(tick-b.at+ticks)/TICK_RATE}));
  }
  function receiveEvents(msg,now) {
    const {players,events,feed,tick}=msg.match;
    for (const event of events) {
      if (event.id<=lastEvent) continue;
      lastEvent=event.id;
      const player=players[event.by];
      if (!player || tick-event.at>24) continue;
      if (!event.end) {
        if (event.by!==id) {
          sound.shot(event.gun,player,event.by);flashes[event.by]=now;
          debris.brass({...player,weapon:event.gun,shots:event.shot},event.by,id,now);
          detection[event.by]=now;
        } else if (event.shot>lastShot && now-fired>80)
          localFire({...player,weapon:event.gun,shots:event.shot},now);
        continue;
      }
      const [x,y,z]=event.end;
      const impact={x,y,z};
      const origin=debris.origin?.(event.by,event.shot)||player;
      // Audible near misses use the closest point of the incoming trail.
      if(event.by!==id && !auth.respawn && now-flybyAt>165 && !event.hits.some(([i])=>i===id)) {
        const dx=x-origin.x,dy=y-origin.y,dz=z-origin.z;
        const t=((auth.x-origin.x)*dx+(auth.y-origin.y)*dy+(auth.z-origin.z)*dz)/
          Math.max(.001,dx*dx+dy*dy+dz*dz);
        if(t>.03 && t<.998) {
          const pass={x:origin.x+t*dx,y:origin.y+t*dy,z:origin.z+t*dz};
          const distance=Math.hypot(pass.x-auth.x,pass.y-auth.y,pass.z-auth.z);
          if(distance<10) {
            sound.play('flyby',.29*(1-distance/11),.87+Math.random()*.25,pass,.07);
            flybyAt=now;
          }
        }
      }
      debris.impact(impact,origin,!!event.hits.length,now,event.gun,event.critical);
      if (event.shot>stoneShots[event.by] && !event.hits.length && Math.hypot(x-auth.x,y-auth.y,z-auth.z)<46) {
        stoneShots[event.by]=event.shot;sound.play('stone',.23,1,impact);
      }
      trails.push({from:origin,to:impact,when:now,who:event.by,hit:!!event.hits.length,gun:event.gun,critical:event.critical});
      if (trails.length>32) trails.shift();
      for (const [target,amount] of event.hits) {
        if (event.by===id) {
          confirmDamage(now,target,amount,event.critical);
          if (event.shot>impactShots[target]) {
            impactShots[target]=event.shot;sound.play('impact',.31,event.critical?1.44:1.05);
          }
        }
        if (target===id) {
          hurt=now;hurtYaw=Math.atan2(player.x-auth.x,auth.z-player.z);
          if (event.shot>vestShots[event.by]) {
            vestShots[event.by]=event.shot;sound.play('vest',.6,.89+Math.random()*.16);
          }
        }
      }
    }
    for (const f of feed) {
      if (f.id<=lastTag) continue;
      if (f.by===id && f.target!==id && tick-f.at<30) {tagName=names(msg,f.target);tagged=now;sound.play('chime',.37);}
    }
    if (feed.length) lastTag=feed.at(-1).id;
    const recent=feed.filter(f=>tick-f.at<225).slice(-3);
    const key=recent.map(f=>f.id+'-'+f.target).join();
    if (shownFeed===key) return;
    shownFeed=key;$('feed').replaceChildren();
    for(const f of recent) {
      const el=document.createElement('span');
      const side=i=>Object.assign(document.createElement(i===id?'strong':'b'),{textContent:names(msg,i)});
      el.append(side(f.by),Object.assign(document.createElement('i'),{textContent:(WEAPONS[f.gun]?.kind||'Grenade')+(f.critical?' ◎':'')}),side(f.target));
      $('feed').append(el);
    }
  }

  function begin(now) {
    clear();active=true;game.hidden=false;
    document.body.classList.add('playing');
    presentMenu(false);
    pingAt=tossAt=toastAt=-1e6;tossLife=-1;jolt=0;throwTimes=[];
    frames=0;lastMeasure=lastFrame=now;lastCount=0;acc=0;nextHUD=0;
    roamBoom=undefined;frameAverage=16;lowDetail=false;
    hit=hurt=tagged=fired=-1e6;lastSupport=undefined;stepOffset=0;
    shownFeed='';shownScore='';$('feed').replaceChildren();
    steps=[];flashes=[];trails=[];detection=[];supplies=[];
    stoneShots.fill(0);vestShots.fill(0);impactShots.fill(0);
    kick=lookKick=land=swayX=swayY=0;zoom=1;elapsed=0;lastBob=0;
    showHint=now+4200;put('hint','');
    showMode();
    debris=roaming?null:createDebris(walker,world,sound);
    sound.setWorld(world,walker);
    cancelAnimationFrame(anim);anim=requestAnimationFrame(draw);
  }

  function roam() {
    id=0;
    residents=ArenaLocals.create(world,walker);
    colors=[ARENA_COLORS[0],...residents.actors.map(p=>p.color)];
    chat=createConversation(sound,()=>keys.clear());
    model=ArenaRoam.create(world,walker);
    auth=model.mine;latest={phase:'play',match:{}};
    yaw=auth.yaw;pitch=auth.pitch;third=true;
    game.dataset.phase='play';
    game.classList.remove('ember');
    $('objective').hidden=$('ping').hidden=true;
    begin(performance.now());
  }

  function update(msg,playerId) {
    if (msg.phase==='lobby' || msg.phase==='end') {hide();return;}
    if (!msg.match?.players[playerId]) return;
    game.dataset.phase=msg.phase;
    const now=performance.now(),mine=msg.match.players[playerId];
    const beginning=!active || round!==msg.round;
    const first=beginning || (latest?.phase==='countdown' && msg.phase==='play');
    if (beginning) {
      round=msg.round;id=playerId;
      currentMode=ArenaRules.find(msg.match.mode);
      const team=!!msg.match.teamScores;
      colors=team?msg.match.players.map(p=>ArenaRules.TEAM_COLORS[p?.team]||'#aaa'):ARENA_COLORS;
      put('goal',msg.match.hunt?'One life':'First to '+currentMode.goal);
      $('objective').hidden=!team;
      $('ping').hidden=!team || !!msg.match.hunt;
      game.classList.toggle('ember',team && mine.team===1);
      model=ArenaPrediction.create(world,id,!!msg.practice);
      lastShot=mine.shots;
      lastEvent=msg.match.events.at(-1)?.id||0;
      lastTag=msg.match.feed.at(-1)?.id||0;
      begin(now);
    }
    if (first) showHint=now+4200;
    if (msg.phase==='paused') {
      put('headline','Match paused');
      put('detail','Waiting for reconnection · '+Math.ceil(msg.wait/1000)+'s');
      if (beginning || latest?.phase!=='paused') {
        sound.cancelMagazine();clear();presentMenu(true,true);unlock();
      }
    }
    if (msg.phase==='countdown') {
      const count=Math.ceil(msg.wait/1000);
      if (lastCount!==count) {lastCount=count;sound.play('click',.28,1.08);}
    } else if (first && msg.phase==='play') {
      // A released tap during countdown should not spend ammo, jump or
      // reload at the horn. A button still held down is read on tick one.
      tap=jump=reload=false;
      firstPress=jumpPointer=null;
      sound.play('chime',.27,1.3);
    }
    const fresh=model.update(msg,now);
    if (fresh) {
      yaw=mine.yaw;pitch=mine.pitch;slot=mine.weapon;
      lastShot=mine.shots;lookKick=kick=0;clear();sound.cancelMagazine();
      lastSupport=undefined;stepOffset=land=0;steps[id]=null;
      hit=fired=-1e6;damageTarget=-1;$('damage').style.opacity=0;
    }
    const goal=msg.match.objectives;
    if(!beginning && goal && now-objectiveAt>420) {
      const prev=latest.match.objectives;
      const take=goal.flags.some((flag,i)=>flag.carrier===id && prev.flags[i]?.carrier!==id);
      const gain=mine.points>auth.points && (currentMode.key==='collect' || currentMode.key==='flags');
      const captured=goal.zones.some((z,i)=>z.owner===mine.team && prev.zones[i]?.owner!==mine.team);
      if(take || gain || captured) {
        sound.play('score',gain?.29:.19,take?1.24:.98);objectiveAt=now;
      }
    }
    receiveWorld(msg,now,beginning,mine);
    auth=mine;latest=msg;
    if (first)put('banner',msg.phase==='countdown'?Math.max(1,Math.ceil(msg.wait/1000)):'');
    scores(msg);receiveEvents(msg,now);
    const seconds=msg.match.hunt?Math.floor(msg.match.tick/TICK_RATE):Math.ceil(msg.match.ticksLeft/TICK_RATE);
    put('time',Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'));
    put('hp',mine.hp);$('bar').value=mine.hp;
  }

  function makeRadar() {
    const map=document.createElement('canvas');map.width=1520;map.height=1024;
    const g=map.getContext('2d');
    g.fillStyle='#143435';
    g.fillRect(0,0,map.width,map.height);
    g.strokeStyle='#315756';
    for(const road of world.roads) {
      g.lineWidth=road.width;
      g.beginPath();
      for (const [x,z] of road.path) g.lineTo(x,z);
      g.stroke();
    }
    g.fillStyle='#598176';g.strokeStyle='#91a99a';g.lineWidth=1;
    for(const [x,z,w,d,c,s] of world.boxes) {
      g.setTransform(c,s,-s,c,x,z);g.fillRect(-w,-d,w*2,d*2);
      if (w>4 && d>4) g.strokeRect(-w,-d,w*2,d*2);
    }
    return map;
  }
  const radarCanvas=$('radar'),compass=$('compass');
  const radarState={dots:[],supplies:[]};
  let lastHeading;
  radarCanvas.addEventListener?.('contextrestored',()=>{radarState.map=null;});
  compass.addEventListener?.('contextrestored',()=>{lastHeading=undefined;});
  function radar(me,players,now) {
    // Evaluate visibility at every HUD tick, including shot expiry. Reuse
    // the existing canvas only when every visible input is identical.
    const state=radarState,dots=state.dots,marks=latest.marks||[];
    const goals=latest.match.objectives;
    const pins=!!(goals?.zones?.length || goals?.flags?.length || goals?.badges?.length || marks.length);
    // Supply locations come from the fixed map. Each snapshot filters the
    // same cases for pickups and respawns, so compare their ordered members.
    let changed=pins || state.pins || state.map!==geometry || state.x!==me.x ||
      state.z!==me.z || state.yaw!==me.yaw || state.color!==colors[id] ||
      state.supplies.length!==supplies.length || supplies.some((s,i)=>s!==state.supplies[i]);
    let count=0;
    for (let i=0;i<players.length;i++) {
      const p=players[i];
      if (!p || i===id || p.respawn || p.away) continue;
      const x=p.x-me.x,z=p.z-me.z,d=Math.hypot(x,z);
      const friend=me.team!==-1 && p.team===me.team;
      const ping=now-(detection[i] ?? -3000)<1400;
      if (p.npc ? d>120 : (!friend && !ping && d>48)) continue;
      const color=p.npc || latest.match.teamScores?colors[i]:'#ff8354';
      const dot=dots[count++]??={};
      if(dot.x!==x || dot.z!==z || dot.ping!==ping || dot.color!==color) {
        changed=true;
        dot.x=x;dot.z=z;dot.ping=ping;dot.color=color;
        dot.k=Math.min(1,112/Math.max(d,1));
      }
    }
    if(!changed && state.count===count)return;
    state.map=geometry;state.x=me.x;state.z=me.z;state.yaw=me.yaw;
    state.pins=pins;state.count=count;state.color=colors[id];state.supplies=supplies;
    const g=radarCanvas.getContext('2d');
    g.clearRect(0,0,256,256);g.save();g.translate(128,128);
    g.beginPath();g.arc(0,0,123,0,Math.PI*2);g.clip();
    g.fillStyle='#0b191a';g.fillRect(-128,-128,256,256);
    g.save();g.rotate(-me.yaw);g.globalAlpha=.83;
    g.drawImage(geometry,-me.x,-me.z);g.restore();
    g.fillStyle='#e6f6ff26';g.beginPath();g.moveTo(0,0);g.arc(0,0,124,-2.3,-.84);g.fill();
    g.strokeStyle='#e4f5ff4d';g.lineWidth=1.6;g.beginPath();g.arc(0,0,64,0,Math.PI*2);g.stroke();
    g.lineWidth=4;g.strokeStyle='#e2fefca3';g.beginPath();g.arc(0,0,121,0,Math.PI*2);g.stroke();
    g.save();g.rotate(-me.yaw);
    markers.radar(g,me,goals,supplies,marks);
    for (let i=0;i<count;i++) {
      const {x,z,k,ping,color}=dots[i];
      g.beginPath();g.arc(x*k,z*k,ping?8:5,0,Math.PI*2);
      g.fillStyle=color;g.fill();g.lineWidth=2;g.strokeStyle='#151719';g.stroke();
    }
    g.restore();
    g.beginPath();g.moveTo(0,-14);g.lineTo(10,11);g.lineTo(0,7);g.lineTo(-10,11);g.closePath();
    g.fillStyle=colors[id];g.fill();g.restore();
  }
  function navigation(me,players,now) {
    radar(me,players,now);
    const marks=latest.marks||[];
    if(me.yaw!==lastHeading || marks.length) {
      markers.bearing?.(compass,me.yaw,marks,me);
      lastHeading=marks.length?undefined:me.yaw;
    }
    nextHUD=now+70;
  }
  function surface(p) {
    const path=world.lawns;
    return path.some(lawn=>{
      let inside=false;
      for (let i=0,j=lawn.path.length-1;i<lawn.path.length;j=i++) {
        const [x,z]=lawn.path[i],[x1,z1]=lawn.path[j];
        if ((z>p.z)!==(z1>p.z) && p.x<(x1-x)*(p.z-z)/(z1-z)+x) inside=!inside;
      }
      return inside;
    });
  }
  function footsteps(players,dt) {
    for(const [i,p] of players.entries()) {
      if (!p || p.away || p.respawn) {steps[i]=null;continue;}
      const s=steps[i] ||= {x:p.x,z:p.z,total:0,foot:.5,index:0,weight:0};
      s.sprint=mix(s.sprint||0,p.sprint?1:0,1-Math.exp(-dt/103));
      if (s.wasAir && p.grounded && (s.sinceLanding??1000)>280) {
        s.land=clamp(-s.vertical*.021,.18,.78);
        s.sinceLanding=0;
        if (i===id) {
          land=clamp(-s.vertical*.012,.13,.46);
          sound.play('land',clamp(-s.vertical*.015,.18,.47),.93+Math.random()*.12);
        } else if (Math.hypot(p.x-auth.x,p.z-auth.z)<132) {
          sound.play('land',clamp(-s.vertical*.012,.15,.42),.93+Math.random()*.12,p,.18);
        }
      }
      s.sinceLanding=(s.sinceLanding??1000)+dt;
      s.wasAir=!p.grounded;s.vertical=p.vy;
      s.land=(s.land||0)*Math.exp(-dt/126);
      if(p.slide && !s.slide && i!==id) sound.play('slide',.25,1,p);
      s.slide=p.slide;
      s.glide=p.slide?Math.min(1,p.slide/6):Math.max(0,(s.glide||0)-dt/130);
      const dx=p.x-s.x,dz=p.z-s.z;
      let dist=Math.hypot(dx,dz);
      // Corrections and teleports aren't strides. Measure only grounded travel.
      if (!p.grounded || p.slide || dist>Math.max(4,dt*.08) || Math.hypot(p.vx,p.vz)<.6) dist=0;
      const stride=ArenaPose.stride(p);
      s.total+=dist/stride;
      s.foot+=dist/stride;s.x=p.x;s.z=p.z;
      s.weight=mix(s.weight,clamp(dist*1000/Math.max(dt,1)/27,0,1),1-Math.exp(-dt/85));
      ArenaPose.updateGait(s,p,dt);
      if (s.foot>=1) {
        s.foot%=1;
        if (p.crouch<.6 && (i===id || Math.hypot(p.x-auth.x,p.z-auth.z)<132)) {
          sound.step(i===id?null:p,surface(p),p.sprint,s.index++);
        }
      }
    }
  }
  let selectedGun,hitVisible=true,hurtVisible=true,crossScale,crossAlpha,lensAlpha,lensSize,glass;
  const number=$('damage'),wedge=$('wedge'),cross=$('cross'),etch=$('scopeMask');
  function hud(now,me,players,optic) {
    if (roaming) {
      put('hint',menu || now>=showHint || document.pointerLockElement ? '' :
        touch?'Left pad to move · Drag to look':'WASD to move · Click to look · V to switch view');
      if (now>=nextHUD)navigation(me,players,now);
      return;
    }
    const counting=latest.phase==='countdown',gun=WEAPONS[me.weapon];
    put('banner',counting ? Math.max(1,Math.ceil(latest.wait/1000)) :
      auth.respawn ? 'Respawn in '+Math.ceil(auth.respawn/TICK_RATE) :
      now-tagged<950 ? 'Tagged '+tagName : '');
    put('hint',counting ? (latest.match.hunt?'Campus Hunt · Defeat all 7 bots':currentMode.title+' · First to '+currentMode.goal+' '+currentMode.unit) : auth.respawn || menu ? '' :
      now-toastAt<1300 ? notice : me.reload ? 'Reloading…' : me.protection ? 'Protected until you fire · '+Math.ceil(me.protection/TICK_RATE)+'s' :
      touch && now<showHint ? 'Slide Aim to Fire · Drag to track' :
      !touch && now<showHint && !document.pointerLockElement ? 'Click to aim · Hold to fire · V to switch view' : '');
    const ready=!!auth.grenades && !auth.respawn && !(tossLife===auth.deaths && now-tossAt<800);
    if ($('toss').dataset.empty!==String(!ready)) {
      $('toss').dataset.empty=String(!ready);
      $('toss').setAttribute('aria-disabled',String(!ready));
      put('fragLeft',ready?1:0);
    }
    put('mag',Math.max(0,me.ammo));put('maxMag',' / '+gun.mag);
    put('charge',me.reload?'Reloading':gun.name);
    // Long cycle times survive weapon changes. Count down the longest
    // remaining wait without flashing the indicator on rapid-fire guns.
    const waiting=auth.respawn ? 0 : Math.max(me.reload,me.equip,me.cooldown);
    if (waiting>cycleRemaining) cycleTicks=waiting>=12 ? waiting : 0;
    if (waiting!==cycleRemaining) {
      $('ammo').style.setProperty('--cycle',cycleTicks ? String(waiting/cycleTicks) : '0');
      cycleRemaining=waiting;
    }
    if (++frames && now-lastMeasure>=600) {
      const fps=Math.round(frames*1000/(now-lastMeasure)),canvas=scene.firstElementChild;
      const link=stats();
      const resolution=canvas.width+'×'+canvas.height;
      const network=link?.rtt ? Math.round(link.rtt)+' ms · '+Math.round(link.rate)+'/s' : link?.label;
      const detail=[rendererType==='3d'?'3D':'Lite',resolution,fps+' FPS',network].join(' · ');
      if (diagnostics.textContent!==detail) diagnostics.textContent=detail;
      frames=0;lastMeasure=now;
    }
    if (now>=nextHUD) {
      navigation(me,players,now);
      const link=stats();
      put('net',link?.rtt?Math.round(link.rtt)+' ms':link?.label||'');
      if(selectedGun!==me.weapon) {
        for (const [i,btn] of glyphs.entries()) btn.setAttribute('aria-pressed',String(me.weapon===i));
        selectedGun=me.weapon;
      }
    }
    const age=Math.max(0,now-hit);
    // Write the final zero once. Hidden damage effects need no per-frame
    // opacity changes or rotations while the player moves the camera.
    if(hitVisible || age<510) {
      hitVisible=age<510;
      $('hit').style.opacity=clamp(1-age/185,0,1);
      const alpha=auth.respawn || counting || menu ? 0 : clamp((510-age)/215,0,1);
      number.style.opacity=alpha;
      if(alpha && !reduceMotion.matches) {
        const punch=Math.exp(-age/64);
        number.style.transform='translateY('+(-age*.026)+'px) scale('+(1+.19*punch)+')';
      }
    }
    if(hurtVisible || now-hurt<1100) {
      hurtVisible=now-hurt<1100;
      $('wash').style.opacity=clamp(1-(now-hurt)/340,0,1)*.86;
      wedge.style.opacity=clamp(1-(now-hurt)/1100,0,1);
      if(hurtVisible)wedge.style.transform='rotate('+(hurtYaw-yaw)+'rad)';
    }
    const scale=1+kick*.32-me.ads*.14;
    if(crossScale!==scale) {
      crossScale=scale;
      cross.style.transform='scale('+scale+')';
    }
    const lens=me.weapon===3 && optic ? clamp((optic.amount-.71)/.29,0,1) : 0;
    game.classList.toggle('scoping',lens>0 && !counting);
    if(lensAlpha!==lens)etch.style.opacity=lensAlpha=lens;
    if(lens) {
      const size=Math.max(0,optic.radius-Math.hypot(optic.x,optic.y))*200;
      if (size!==lensSize) {
        lensSize=size;
        etch.firstElementChild.style.width=etch.firstElementChild.style.height=size+'vmin';
      }
    }
    const through=!!optic && optic.amount>.49,alpha=auth.respawn?0:1;
    if(glass!==through) {
      glass=through;
      cross.classList.toggle('glass',through);
    }
    if(crossAlpha!==alpha)cross.style.opacity=crossAlpha=alpha;
  }
  function draw(now) {
    if (!active) return;
    if (padDirty)drawPad();
    const dt=roaming && (menu || game.inert) ? 0 : clamp(now-lastFrame,0,100);
    if (dt>0) {
      frameAverage=mix(frameAverage,dt,1-Math.exp(-dt/400));
      lowDetail=frameAverage>(lowDetail?32:38);
    }
    // Incoming reports can arrive between animation frames. Expose each
    // new flash once even on a display slower than the effect's duration.
    for(let i=0;i<flashes.length;i++) {
      if(!(flashes[i]>lastFrame && now-flashes[i]<100))continue;
      if(i===id && fired===flashes[i])fired=now;
      flashes[i]=now;
    }
    lastFrame=now;
    kick*=Math.exp(-dt/71);land*=Math.exp(-dt/115);
    if (latest.phase==='play') {
      acc+=dt;elapsed+=dt;
      while (acc>=stepMs) {tick(now);acc-=stepMs;}
    }
    const alpha=acc/stepMs;
    const {me,players}=model.sample(now,dt,alpha,yaw,clamp(pitch+lookKick*recovery**alpha,-1.31,1.31));
    if (!roaming && latest.phase==='play' && !me.away && !me.respawn) {
      // Movement interpolates the previous tick. Instead align the player's
      // sight with the latest input, even on displays faster than 60 Hz.
      // Sample just a fraction of the next pose without advancing the gun
      // clock, consuming inputs or changing the shot's actual accuracy.
      const current=model.mine,aim=aiming();
      me.ads=current.ads;
      if (alpha>0 && (aim && !current.reload && current.equip<=1 ? me.ads<1 : me.ads>0)) {
        const next={...current};
        ArenaGame.stepWeapon(next,{aim});
        me.ads=mix(me.ads,next.ads,alpha);
      }
    }
    if (roaming) {
      const near=residents.update(me,dt,chat.speaker);
      chat.update(menu || game.inert || document.hidden ? null : near,me);
      players.push(...residents.actors);
    }
    sound.listen(me);
    footsteps(players,dt);
    const step=steps[id];
    const bob=step ? Math.sin(Math.PI*(step.total-.5))*step.weight : 0;
    lastBob=mix(lastBob,bob,1-Math.exp(-dt/55));
    const magnification=roaming?1:WEAPONS[me.weapon].zoom;
    // The weapon pose already transitions over several ticks. A second
    // smoothing pass made iron sights and sensitivity trail the weapon.
    zoom=roaming || ArenaGear.designs[me.weapon].glass || me.equip || me.respawn ? 1 :
      1+me.ads*(magnification-1);
    const cam=roaming?ArenaRoam.camera(walker,world,me,third):camera(walker,world,me,third,me.ads);
    if (roaming && third) {
      // Pull in immediately to avoid clipping, ease back out when clear.
      // Only shorten the collision-tested ray. No lag on changes of aim.
      const limit=cam.distance;
      if (roamBoom===undefined || limit<=roamBoom || reduceMotion.matches) roamBoom=limit;
      else roamBoom=mix(roamBoom,limit,1-Math.exp(-dt/130));
      if (roamBoom<limit) {
        const ratio=roamBoom/limit;
        cam.x=mix(me.x,cam.x,ratio);cam.y=mix(me.y,cam.y,ratio);cam.z=mix(me.z,cam.z,ratio);
        cam.distance=roamBoom;
      }
    }
    const motion=reduceMotion.matches?.18:1;
    // Let the eye follow small terrain steps over a few frames. The feet,
    // physical body, jump arc and the fully aimed sight stay exact.
    const support=me.grounded && !me.respawn ? feet(me,world) : undefined;
    if(support!==undefined && lastSupport!==undefined && Math.abs(support-lastSupport)<=ArenaMotion.STEP_DOWN)
      stepOffset=clamp(stepOffset+lastSupport-support,-1.75,1.75)*Math.exp(-dt/68);
    else stepOffset=0;
    lastSupport=support;
    cam.y+=stepOffset*(1-me.ads);
    if (jolt>.001) {
      cam.y+=Math.sin(now*.149)*.31*jolt*motion;
      cam.pitch+=Math.cos(now*.093)*.014*jolt*motion;
      jolt*=Math.exp(-dt/118);
    }
    if (!third) cam.y+=(.063*lastBob-land)*(1-me.ads)*motion;
    const fx={now,dt,id,floor:walker.floor,roam:roaming,actors:players,view:cam,zoom,third:third && cam.distance>6,bounce,flashes,steps,colors,elapsed,objectives:latest.match.objectives,
      supplies,marks:latest.marks||[],grenades:[],blasts:[],throws:throwTimes.map(t=>now-t),
      swayX:swayX*motion,swayY:swayY*motion,land:land*motion,low:lowDetail,mobile:handheld,kick,bob:lastBob*motion,
      fire:clamp(1-(now-fired)/90,0,1),trails,debris:debris?.update(now,dt,players) || [],damage:clamp(1-(now-hurt)/290,0,1)};
    fx.optic=roaming?null:ArenaPose.optic(me,fx,innerWidth/Math.max(1,innerHeight));
    if(fx.optic)zoom=fx.zoom=1+fx.optic.amount*(magnification-1);
    if (!roaming) projectiles(fx,now);
    renderer.draw(me,players,fx);
    if (roaming) markers.locals(me,players,fx,walker,world,rendererType);
    const objective=!roaming && markers.draw(me,players,fx,latest.match,latest.peers,rendererType,walker,world);
    if (objective && !latest.match.hunt) put('objective',objective);
    hud(now,me,players,fx.optic);
    if (trails.length && now-trails[0].when>680) trails=trails.filter(t=>now-t.when<=680);
    swayX*=Math.exp(-dt/75);swayY*=Math.exp(-dt/75);
    anim=requestAnimationFrame(draw);
  }
  function hide() {
    if (!active) return;
    active=false;clear();unlock();cancelAnimationFrame(anim);
    chat?.dispose();chat=residents=null;
    sound.setWorld(null,null);
    document.body.classList.remove('playing');
    game.hidden=true;delete game.dataset.phase;game.classList.remove('scoping');
    if (guide.open) guide.close();
  }
  function dispose() {
    session++;loadingWorld=null;hide();
    if(renderer && readyQuality && !document.hidden && !renderer.lost?.() &&
       (globalThis.navigator?.deviceMemory ?? 4)>2) {
      releaseIdle();
      idleView={view:renderer,target:scene.firstElementChild,mode:readyQuality,free:roaming,
        timer:setTimeout(releaseIdle,10000)};
    } else renderer?.dispose();
    readyQuality=renderer=null;scene.replaceChildren();
    if (roaming) {
      roaming=false;third=remembered('arena-view','1')==='3';
      showMode();
    }
  }
  return {init,worldData,roam,update,hide,dispose,clear};
}
