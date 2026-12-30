'use strict';

// Request both permissions directly from a gesture. Some mobile browsers
// support neither API. The portrait gate still applies in that case.
function arenaDisplay(clear,leave) {
  const $=id=>document.getElementById(id),page=document.documentElement;
  const touch=matchMedia('(any-pointer: coarse)');
  const standalone=matchMedia('(display-mode: standalone)'),fullscreen=matchMedia('(display-mode: fullscreen)');
  const element=()=>document.fullscreenElement || document.webkitFullscreenElement;
  const full=()=>!!(element() || fullscreen.matches || standalone.matches || navigator.standalone);
  const request=()=>document.fullscreenEnabled===undefined ?
    document.webkitFullscreenEnabled && page.webkitRequestFullscreen :
    document.fullscreenEnabled && page.requestFullscreen;
  // A tablet's browser controls or keyboard can make its viewport phone-sized.
  const phone=()=>touch.matches && Math.min(innerWidth,innerHeight)<=600 &&
    Math.min(screen.width || innerWidth,screen.height || innerHeight)<=600;
  let playing=false,denied=false,gated=false,owned=false,asking=null,lock=null;
  const content=['game','header','main','footer'].map(id=>$(id) || document.querySelector(id));
  function check() {
    const mobile=phone(),portrait=mobile && innerHeight>=innerWidth;
    const available=mobile && !full() && !!request();
    const block=portrait || (playing && available && !denied && (!asking || gated));
    // Leaving fullscreen can drop the lock even if the user entered it.
    if (!mobile || available) unlock();
    if (block!==gated) {
      clear();
      if (block && $('guide').open) $('guide').close();
      if (block && $('arsenal')?.open) $('arsenal').close();
      for(const el of content) el.inert=block;
      gated=block;
      $('rotate').hidden=!block;
      document.body.classList.toggle('rotating',block);
    }
    $('fullscreen').hidden=!available;
    $('fullscreen').disabled=!!asking;
    if (!block) return;
    $('rotateTitle').textContent=portrait?'Rotate your phone':'Return to fullscreen';
    $('rotateText').textContent=portrait ? 'Turn your phone sideways to play Campus Arena.' :
      'Your room is still open. Tap below to keep playing.';
    $('rotateLeave').hidden=!playing;
    $('expand').hidden=!available || (portrait && denied);
    $('expand').disabled=!!asking;
  }
  async function landscape() {
    if (lock || !phone() || !screen.orientation?.lock) return;
    // unlock() cancels a pending lock as well as an established one.
    const attempt=lock={};
    try {await screen.orientation.lock('landscape');}
    catch {if (lock===attempt) lock=null;}
  }
  function unlock() {
    if (!lock) return;
    lock=null;
    try {screen.orientation.unlock();} catch {}
  }
  function release() {
    if (!owned) return;
    owned=false;
    if (element()!==page) return;
    try {(document.exitFullscreen || document.webkitExitFullscreen).call(document)?.catch(()=>{});} catch {}
  }
  function finish(attempt,accepted) {
    if (attempt!==asking) return;
    asking=null;
    owned=accepted && element()===page;
    if (attempt.cancelled) release();
    else {
      denied=!accepted;
      if (accepted) landscape();
    }
    check();
  }
  function expand() {
    if (!phone()) return;
    if (asking) {asking.cancelled=false;return;}
    const method=request();
    if (full() || !method) return landscape();
    const attempt=asking={};
    try {
      // Legacy WebKit reports success or failure only through events.
      const result=method.call(page,{navigationUI:'hide'});
      if (result?.then) result.then(()=>finish(attempt,full()),()=>finish(attempt,false));
      else if (full()) finish(attempt,true);
      else attempt.events=true;
    } catch {finish(attempt,false);}
    check();
  }
  function enter() {
    if (!playing && !denied) expand();
    playing=true;
    check();
  }
  function exit() {
    playing=denied=false;
    if (asking) asking.cancelled=true;
    unlock();release();check();
  }
  $('expand').onclick=$('fullscreen').onclick=expand;
  $('rotateLeave').onclick=leave;
  $('resume').addEventListener('click',()=>{if (!denied && !gated) expand();});
  for (const evt of ['fullscreenchange','webkitfullscreenchange']) document.addEventListener(evt,()=>{
    if (asking && element()===page) return finish(asking,true);
    if (element()!==page && owned) {owned=false;unlock();}
    if (full()) denied=false;
    check();
  });
  for (const evt of ['fullscreenerror','webkitfullscreenerror']) document.addEventListener(evt,()=>{
    // A promise rejection may also queue an error event after a new request.
    if (asking?.events) finish(asking,false);
  });
  // Re-read the layout viewport on mobile resize notifications. A keyboard
  // or pinch zoom can shrink the visual viewport without rotating the phone.
  window.visualViewport?.addEventListener?.('resize',check);
  screen.orientation?.addEventListener?.('change',check);
  for (const query of [touch,standalone,fullscreen]) query.addEventListener?.('change',check);
  window.addEventListener('resize',check);
  window.addEventListener('orientationchange',check);
  document.addEventListener('visibilitychange',check);
  check();
  return {enter,leave:exit};
}
