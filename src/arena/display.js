'use strict';

// Request both permissions directly from a gesture. Some mobile browsers
// support neither API. The portrait gate still applies in that case.
function arenaDisplay(clear,leave) {
  const $=id=>document.getElementById(id),page=document.documentElement;
  const touch=matchMedia('(any-pointer: coarse)');
  const standalone=matchMedia('(display-mode: standalone)'),fullscreen=matchMedia('(display-mode: fullscreen)');
  const header=$('screenToggle'),menu=$('fullscreen'),status=$('screenStatus');
  const toggles=[header,menu].filter(Boolean);
  const element=()=>document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement;
  const full=()=>!!(element() || fullscreen.matches || standalone.matches || navigator.standalone);
  function request() {
    if (document.fullscreenEnabled===false) return;
    if (typeof page.requestFullscreen==='function') return page.requestFullscreen;
    if (document.webkitFullscreenEnabled!==false)
      return page.webkitRequestFullscreen || page.webkitRequestFullScreen;
  }
  const dismiss=()=>document.exitFullscreen || document.webkitExitFullscreen || document.webkitCancelFullScreen;
  // A tablet's browser controls or keyboard can make its viewport phone-sized.
  const phone=()=>touch.matches && Math.min(innerWidth,innerHeight)<=600 &&
    Math.min(screen.width || innerWidth,screen.height || innerHeight)<=600;
  let playing=false,denied=false,gated=false,owned=false,asking=null,lock=null,toast;
  const content=['game','header','main','footer'].map(id=>$(id) || document.querySelector(id));
  function notice(message='') {
    if (!status) return;
    clearTimeout(toast);
    status.hidden=!message;
    status.textContent=message;
    if (message) toast=setTimeout(()=>{status.hidden=true;},4000);
  }
  function check() {
    const mobile=phone(),portrait=mobile && innerHeight>=innerWidth;
    const active=full(),available=!active && typeof request()==='function';
    // F11, installed apps and another element's fullscreen session cannot
    // be closed by the page. Respect external changes without trapping Esc.
    const visible=active ? element()===page && typeof dismiss()==='function' : available;
    for (const button of toggles) {
      button.hidden=!visible;
      button.disabled=!!asking;
      button.setAttribute('aria-pressed',String(active));
    }
    if (header) {
      header.title=active?'Exit fullscreen':'Enter fullscreen';
      header.setAttribute('aria-label',header.title);
    }
    menu.textContent=active?'Exit fullscreen':'Go fullscreen';
    const block=portrait || (playing && mobile && available && !denied && (!asking || gated));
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
    if (!block) return;
    $('rotateTitle').textContent=portrait?'Rotate your phone':'Return to fullscreen';
    $('rotateText').textContent=portrait ? 'Turn your phone sideways to play Campus Arena.' :
      'Tap below to keep playing.';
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
    if (owned && !asking && element()===page) begin(true,true);
  }
  const changed=attempt=>attempt.exiting ? element()!==page : element()===page;
  function finish(attempt,accepted) {
    if (attempt!==asking) return;
    clearTimeout(attempt.timeout);
    asking=null;
    if (attempt.exiting) {
      if (accepted || attempt.temporary) owned=false;
      if (accepted) {
        // Explicitly returning to a window is a valid choice for this
        // match. The phone gate still applies after an external exit.
        denied=!attempt.temporary && !attempt.cancelled && phone();
        unlock();
      } else notice('Could not exit fullscreen. Try your browser controls.');
    } else if (accepted && attempt.cancelled) {
      owned=true;
      release();
    } else if (!attempt.cancelled) {
      owned=accepted && attempt.temporary;
      denied=!accepted;
      if (accepted) landscape();
      else notice('Fullscreen unavailable. You can still play.');
    }
    check();
    // Disabling a focused button during the request can drop keyboard
    // focus. Restore it only if the user hasn't moved to another control.
    if (attempt.focus && !attempt.cancelled && document.activeElement===document.body)
      attempt.focus.focus({preventScroll:true});
  }
  function begin(exiting,temporary) {
    const method=exiting?dismiss():request();
    if (typeof method!=='function') {
      notice('Fullscreen unavailable. You can still play.');
      return check();
    }
    notice();
    const focus=toggles.find(button=>button===document.activeElement);
    const attempt=asking={exiting,temporary,focus};
    try {
      const result=exiting ? method.call(document) : method===page.requestFullscreen ?
        method.call(page,{navigationUI:'hide'}) : method.call(page);
      if (result?.then) result.then(()=>finish(attempt,changed(attempt)),()=>finish(attempt,false));
      else if (asking===attempt) {
        if (changed(attempt)) return finish(attempt,true);
        // Legacy WebKit has no promise. Recover if it silently ignores a request.
        attempt.events=true;
        attempt.timeout=setTimeout(()=>finish(attempt,changed(attempt)),4000);
      }
    } catch {finish(attempt,false);}
    check();
  }
  function expand() {
    if (!phone()) return;
    if (asking) {
      if (!asking.exiting) asking.cancelled=false;
      return;
    }
    if (full() || !request()) return landscape();
    begin(false,true);
  }
  function toggle() {
    const exiting=full();
    if (asking || (exiting && element()!==page)) return;
    // Header and desktop choices survive leaving a room. A phone's
    // in-match retry has the same lifetime as automatic fullscreen.
    begin(exiting,!exiting && playing && phone());
  }
  function enter() {
    if (!playing && !denied) expand();
    playing=true;
    check();
  }
  function exit() {
    playing=denied=false;
    if (asking?.temporary || asking?.exiting) asking.cancelled=true;
    notice();
    unlock();release();check();
  }
  $('expand').onclick=expand;
  for (const button of toggles) button.onclick=toggle;
  $('rotateLeave').onclick=leave;
  $('resume').addEventListener('click',()=>{if (!denied && !gated) expand();});
  for (const evt of ['fullscreenchange','webkitfullscreenchange']) document.addEventListener(evt,()=>{
    if (asking && changed(asking)) return finish(asking,true);
    if (element()!==page && owned) {owned=false;unlock();}
    if (element()===page) denied=false;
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
