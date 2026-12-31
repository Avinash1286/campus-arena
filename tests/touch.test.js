'use strict';

// Run against the local arena build with node --test tests/touch.test.js.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {existsSync} = require('node:fs');
const {chromium} = require('playwright-core');
const {WebSocket} = require('ws');
const {createServer} = require('../tools/serve-arena.js');
const {attachMultiplayer} = require('../server/multiplayer.js');
const {VERSION} = require('../server/rooms.js');
const {WEAPONS} = require('../server/duel.js');
const world = require('../dist/arena/world.json');

const notched = {width:740, height:360, left:35, right:35, top:24, bottom:21};
const compact = {width:568, height:320, left:0, right:0, top:0, bottom:0};
const short = {...notched, height:260};
const narrow = {...compact, height:265};

async function resize(page, cdp, {width, height, ...insets}) {
  await page.setViewportSize({width, height});
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {insets});
  await page.waitForFunction(([w,h]) => innerWidth === w && innerHeight === h, [width,height]);
}

// A center tap alone misses intersections near the edges of the controls.
async function checkLayout(page, screen, selector, count = selector.split(',').length) {
  const rects = await page.locator(selector).evaluateAll(els => els.map(el => {
    const box = el.getBoundingClientRect();
    const center = document.elementFromPoint(box.x + box.width/2, box.y + box.height/2);
    return {name:el.id || el.getAttribute('aria-label'), ...box.toJSON(),
      target:el.matches('#game button,#game input,#pad'), reachable:el.contains(center)};
  }));
  assert.equal(rects.length, count);
  const {width, height, left, right, top, bottom} = screen;
  for (const [i, a] of rects.entries()) {
    if (a.target || (height < 310 && ['ready','leave','copy'].includes(a.name))) {
      assert.ok(a.width >= 44 && a.height >= 44, a.name + ' touch area is smaller than 44px');
      assert.ok(a.reachable, a.name + ' is obscured');
    }
    assert.ok(a.width && a.height && a.left >= left && a.right <= width-right &&
      a.top >= top && a.bottom <= height-bottom, a.name + ' outside safe area ' + JSON.stringify(a));
    for (const b of rects.slice(0, i)) {
      assert.ok(a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom,
        a.name + ' overlaps ' + b.name + ' at ' + width + '×' + height);
    }
  }
}

// Fill the scoreboard without bots firing at the phone during gestures.
async function joinPeer(origin, code, peers) {
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', {origin});
  peers.push(ws);
  const signal = AbortSignal.timeout(20000);
  await once(ws, 'open', {signal});
  ws.send(JSON.stringify({type:'enter', version:VERSION, code}));
  const [welcome] = await once(ws, 'message', {signal});
  assert.equal(JSON.parse(welcome).type, 'welcome');
  ws.send(JSON.stringify({type:'loaded'}));
  ws.send(JSON.stringify({type:'ready', value:true}));
}

// Coordinate taps exercise browser hit-testing even when another element
// covers the target. Locator.tap() waits for that obstruction to go away.
async function tapAt(page, selector, fromTop) {
  const {x,y,width,height} = await page.locator(selector).boundingBox();
  await page.touchscreen.tap(x + width/2, y + (fromTop ?? height/2));
}

async function holdSwitch(page, cdp) {
  const button = page.locator('#nextGun');
  const {x,y,width,height} = await button.boundingBox();
  // Observe the timer on the page so protocol latency is excluded.
  const timing = await button.evaluateHandle(el => {
    const result = {};
    el.addEventListener('pointerdown', () => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        if (el.getAttribute('aria-expanded') === 'true') {
          observer.disconnect();
          result.elapsed = performance.now() - start;
        }
      });
      observer.observe(el, {attributes:true, attributeFilter:['aria-expanded']});
    }, {once:true, capture:true});
    return result;
  });
  await cdp.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{x:x+width/2,y:y+height/2}]});
  try {
    await page.locator('#guns').waitFor();
  } finally {
    await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  }
  const {elapsed} = await timing.jsonValue();
  await timing.dispose();
  assert.ok(elapsed >= 295, 'drawer opened before the 300 ms hold');
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#guns').isVisible(), true);
}

async function checkLynx(page, hud) {
  const state = () => page.evaluate(selector => {
    // The timed tutorial may have expired. A populated hint exercises the
    // scope rule independently of the ordinary #hint:empty hiding rule.
    const prompt = document.createTextNode('Drag to aim');
    document.querySelector('#hint').append(prompt);
    const visibility = ['compass','objective','hint'].map(id => getComputedStyle(document.getElementById(id)).visibility);
    prompt.remove();
    const controls = [...document.querySelectorAll(selector)].filter(el => el.matches('button,#pad')).map(el => {
      const {x,y,width,height} = el.getBoundingClientRect();
      return [el.id,x,y,width,height];
    });
    return {controls,visibility};
  }, hud);
  const toggle = async active => {
    await tapAt(page, '#aim');
    await page.waitForFunction(on => document.querySelector('#game[data-phase=play]')?.classList.contains('scoping') === on &&
      Number(getComputedStyle(document.querySelector('#scopeMask')).opacity) === Number(on), active);
  };
  const before = await state();
  assert.deepEqual(before.visibility, ['visible','visible','visible']);
  await toggle(true);
  const aimed = await state();
  assert.deepEqual(aimed.visibility, ['hidden','hidden','hidden']);
  assert.deepEqual(aimed.controls, before.controls);
  const sight = await page.locator('#scopeMask svg').evaluate(svg => {
    const {x,y,width,height} = svg.getBoundingClientRect();
    const {stroke,vectorEffect} = getComputedStyle(svg.querySelector('#etch path'));
    return {stroke,vectorEffect,width,height,dx:x+width/2-innerWidth/2,dy:y+height/2-innerHeight/2};
  });
  assert.equal(sight.stroke, 'rgb(16, 22, 23)');
  assert.equal(sight.vectorEffect, 'non-scaling-stroke');
  assert.ok(sight.width > short.height*.6 && sight.height === sight.width);
  assert.ok(Math.hypot(sight.dx,sight.dy) < .5, 'Lynx reticle moved off the aim point');
  await tapAt(page, '#scores');
  await page.locator('#table').waitFor();
  await tapAt(page, '#table');
  await page.locator('#table').waitFor({state:'hidden'});
  assert.equal(await page.getAttribute('#aim', 'aria-pressed'), 'true');
  await toggle(false);
  assert.deepEqual(await state(), before);
  await toggle(true);
  await tapAt(page, '#menu');
  await page.locator('#overlay').waitFor();
}

test('landscape touch controls, scoreboard and six-weapon drawer in a full room', async t => {
  const server = createServer(), peers = [], errors = [];
  attachMultiplayer(server, world);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  t.after(async () => {
    for (const ws of peers) ws.terminate();
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  });
  browser = await chromium.launch({
    executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    chromiumSandbox:true, args:['--disable-3d-apis']
  });
  const page = await browser.newPage({viewport:{width:360,height:740}, hasTouch:true, isMobile:true});
  const cdp = await page.context().newCDPSession(page);
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(e.message));
  // Keep the browser chrome and the fullscreen retry button in the match menu.
  await page.addInitScript(() => {
    Element.prototype.requestFullscreen = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  });
  await page.goto(origin);
  await page.locator('#rotate').waitFor();
  await resize(page, cdp, notched);
  await page.locator('#rotate').waitFor({state:'hidden'});
  await checkLayout(page, notched, '#format,#screenToggle,#volume,#nick,#enter,#hunt,#practice,#roam,#loadout,#help,#timeOfDay,#quality');
  await page.selectOption('#format', 'collect');
  await page.tap('#enter');
  await page.locator('#ready:enabled').waitFor();
  const lobby = '#format,#screenToggle,#volume,#scope,#copy,#ready,#leave,#seats,#help,#quality';
  await checkLayout(page, notched, lobby);
  const code = new URL(await page.inputValue('#shareLink')).hash.slice(6);
  await Promise.all(Array.from({length:7}, () => joinPeer(origin, code, peers)));
  await page.waitForFunction(() => document.querySelectorAll('#seats [data-ready=true]').length === 7);
  await resize(page, cdp, compact);
  await checkLayout(page, compact, lobby);
  for (const screen of [narrow, short]) {
    await resize(page, cdp, screen);
    await checkLayout(page, screen, '#scope,#copy,#status,#ready,#leave,#seats');
  }
  await resize(page, cdp, notched);
  await page.tap('#ready');
  // The transparent ping target sits exactly over the radar.
  const hud = '#ping,#net,#pad,#shield,#scores,#objective,#compass,#cross,#hint,#menu,#view,#jump,#aim,#duck,#fire,#ammo,#nextGun,#toss';
  await page.locator('#hint').waitFor();
  await checkLayout(page, notched, hud);
  await page.locator('#game[data-phase=play]').waitFor();
  await page.tap('#fire');
  await page.waitForFunction(() => +document.querySelector('#mag').textContent < 24);
  // The bottom of Fire previously covered the top edge of Reload.
  await tapAt(page, '#ammo', 4);
  await page.waitForFunction(() => document.querySelector('#mag').textContent === '24');
  await holdSwitch(page, cdp);
  await checkLayout(page, notched, '#guns button', 6);
  // A fresh backdrop tap dismisses without activating the menu underneath.
  await tapAt(page, '#menu');
  assert.equal(await page.locator('#guns').isVisible(), false);
  assert.equal(await page.locator('#overlay').isVisible(), false);
  assert.equal(await page.textContent('#charge'), 'Kestrel');

  // Browser chrome can leave less height than the device's nominal size.
  for (const screen of [narrow, short]) {
    await resize(page, cdp, screen);
    await checkLayout(page, screen, hud);
    await tapAt(page, '#scores');
    await page.locator('#table').waitFor();
    await checkLayout(page, screen, '#table');
    assert.ok(await page.locator('#table').evaluate(el => el.scrollHeight <= el.clientHeight));
    await tapAt(page, '#aim');
    assert.equal(await page.isVisible('#table'), false);
    assert.equal(await page.getAttribute('#aim', 'aria-pressed'), 'false');
  }
  await resize(page, cdp, compact);
  await checkLayout(page, compact, hud);
  await page.tap('#scores');
  await page.locator('#table').waitFor();
  assert.equal(await page.locator('#table > div').count(), 9);
  // Tap the same physical point with the scoreboard open and closed.
  await tapAt(page, '#aim');
  assert.equal(await page.locator('#table').isVisible(), false);
  assert.equal(await page.getAttribute('#aim', 'aria-pressed'), 'false');
  await tapAt(page, '#aim');
  assert.equal(await page.getAttribute('#aim', 'aria-pressed'), 'true');

  const equipped = name => page.waitForFunction(name => document.querySelector('#charge').textContent === name &&
    document.querySelector('#guns [aria-pressed=true]')?.getAttribute('aria-label') === name, name);
  await page.tap('#nextGun');
  await equipped('Swift');
  assert.equal(await page.getAttribute('#nextGun', 'aria-expanded'), 'false');
  assert.equal(await page.locator('#guns').isVisible(), false);
  await holdSwitch(page, cdp);
  const choices = await page.locator('#guns button').evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-label')));
  assert.deepEqual(choices, WEAPONS.map(g => g.name));
  await checkLayout(page, compact, '#guns button', 6);
  await page.getByRole('button', {name:'Bison'}).tap();
  await equipped('Bison');
  assert.equal(await page.getAttribute('#nextGun', 'aria-expanded'), 'false');
  assert.equal(await page.locator('#guns').isVisible(), false);
  await page.tap('#nextGun');
  await equipped('Kestrel');

  await holdSwitch(page, cdp);
  await page.getByRole('button', {name:'Lynx'}).tap();
  await equipped('Lynx');
  await resize(page, cdp, short);
  await checkLynx(page, hud);
  await resize(page, cdp, compact);
  const settings='#fullscreen,#resume,#camera,#mute,#instructions,#exit,#sensitivity,#loudness';
  await checkLayout(page, compact, settings);
  await resize(page, cdp, notched);
  await checkLayout(page, notched, settings);
  // Reproduce the extra 3D setting on this deliberately GPU-less machine.
  await page.locator('#bounce').evaluate(el=>{el.hidden=false;});
  await checkLayout(page, notched, settings+',#bounce');
  await resize(page, cdp, short);
  await checkLayout(page, short, settings);
  const slider = await page.locator('#sensitivity').boundingBox();
  await page.touchscreen.tap(slider.x + slider.width * .8, slider.y + slider.height / 2);
  assert.ok(Number(await page.inputValue('#sensitivity')) > 100);

  // Scroll with a finger in the gutter, without clicking a button or
  // relying on Playwright's automatic scroll-into-view before a tap.
  const panel = page.locator('#overlay .actions');
  const box = await panel.boundingBox();
  const swipe = (type, y) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints:y ? [{x:box.x + box.width/2, y:box.y + y}] : []
  });
  await swipe('touchStart', 180);
  for (const y of [155, 130, 105, 80]) await swipe('touchMove', y);
  await swipe('touchEnd');
  await page.waitForFunction(() => {
    const el = document.querySelector('#overlay .actions');
    return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  });
  await checkLayout(page, short, '#exit,#bounce');
  await resize(page, cdp, compact);
  await checkLayout(page, compact, settings+',#bounce');
  await page.tap('#exit');
  await page.locator('#home').waitFor();
  assert.deepEqual(errors, []);
});

test('landscape Free roam keeps navigation, jump and crouch reachable and pauses on rotation',async t=>{
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  t.after(async()=>{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  });
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    chromiumSandbox:true,args:['--disable-3d-apis']
  });
  const page=await browser.newPage({viewport:{width:844,height:390},hasTouch:true,isMobile:true});
  const cdp=await page.context().newCDPSession(page);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('websocket',()=>errors.push('Unexpected room connection'));
  const capture=async name=>{
    if(!process.env.ARENA_CAPTURES) return;
    require('node:fs').mkdirSync(process.env.ARENA_CAPTURES,{recursive:true});
    await page.screenshot({path:require('node:path').join(process.env.ARENA_CAPTURES,name+'.png')});
  };
  page.setDefaultTimeout(20000);
  await page.addInitScript(()=>{
    localStorage.setItem('arena-quiet','1');
    Element.prototype.requestFullscreen=async()=>{throw new DOMException('Denied','NotAllowedError');};
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  const layout='#screenToggle,#volume,#format,#nick,#enter,#changeMode,#hunt,#practice,#roam,#loadout,#help,#timeOfDay,#quality';
  await capture('mobile-home');
  for (const screen of [notched,compact,narrow,short]) {
    await resize(page,cdp,screen);
    await capture('mobile-home-'+screen.height);
    await checkLayout(page,screen,layout);
  }
  await page.tap('#changeMode');
  await page.tap('#enter');
  await page.waitForSelector('#error');
  for (const screen of [short,narrow]) {
    await resize(page,cdp,screen);
    await checkLayout(page,screen,layout+',#error');
    await capture('mobile-alert-'+screen.height);
  }
  await page.tap('#changeMode');
  const cutout={...notched,left:59,right:0};
  await resize(page,cdp,cutout);
  await page.tap('#help');
  await checkLayout(page,cutout,'#guide');
  await capture('mobile-guide-cutout');
  await page.tap('#guideClose');
  await resize(page,cdp,notched);
  await page.tap('#roam');
  await page.waitForSelector('#game[data-phase=play]');
  await page.waitForSelector('#hint');
  await checkLayout(page,notched,'#radar,#compass,#hint,#jump,#duck,#pad,#view,#menu');
  assert.equal(await page.textContent('#view'),'3P');
  assert.equal(await page.isVisible('#fire'),false);
  await page.tap('#view');
  assert.equal(await page.textContent('#view'),'1P');
  await page.tap('#view');
  await page.tap('#duck');
  assert.equal(await page.getAttribute('#duck','aria-pressed'),'true');
  await page.tap('#duck');
  await page.tap('#jump');
  for (const screen of [compact,narrow,short,notched]) {
    await resize(page,cdp,screen);
    await checkLayout(page,screen,'#compass,#radar,#pad,#jump,#duck,#menu,#view');
  }
  await capture('mobile-roam');
  await page.tap('#menu');
  await capture('mobile-menu');
  await checkLayout(page,notched,'#fullscreen,#resume,#camera,#mute,#instructions,#exit,#sensitivity,#loudness');
  await page.tap('#instructions');
  assert.ok(await page.isVisible('.roamHelp .touchHelp'));
  await page.tap('#guideClose');
  await page.tap('#resume');
  await page.setViewportSize({width:390,height:844});
  await page.waitForSelector('#rotate');
  assert.equal(await page.textContent('#rotateLeave'),'Leave free roam');
  assert.ok(await page.locator('#game').evaluate(game=>game.inert));
  await page.tap('#rotateLeave');
  await resize(page,cdp,compact);
  await page.waitForSelector('#home');
  assert.equal(await page.isVisible('#game'),false);
  assert.equal(await page.getAttribute('#roam','aria-busy'),'false');
  assert.deepEqual(errors,[]);
});
