'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright-core');
const {WebSocket}=require('ws');
const {createServer}=require('../tools/serve-arena');
const {attachMultiplayer}=require('../server/multiplayer');
const {VERSION}=require('../server/rooms');
const world=require('../dist/arena/world.json');

// Deliver real browser touches. A synthesized PointerEvent or locator.click()
// cannot reproduce the missing click when the other thumb is still down.
async function fingers(page) {
  const session=await page.context().newCDPSession(page),held=new Map();
  await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const send=(type,touchPoints)=>session.send('Input.dispatchTouchEvent',{type,touchPoints});
  let serial=0;
  async function down(target,dy=0) {
    const box=typeof target==='string' ? await page.locator(target).boundingBox() : target;
    assert.ok(box,'touch target must be visible');
    const point={id:++serial,x:box.x+(box.width||0)/2,y:box.y+(box.height||0)/2+dy};
    held.set(point.id,point);
    await send('touchStart',[...held.values()]);
    return point;
  }
  async function move(point,dx,dy=0) {
    point.x+=dx;point.y+=dy;
    await send('touchMove',[...held.values()]);
  }
  async function up(point) {
    held.delete(point.id);
    // An empty list releases every contact, including the stick.
    await send('touchEnd',[point]);
  }
  return {down,move,up,tap:async target=>up(await down(target)),
    cancel:()=>{held.clear();return send('touchCancel',[]);}};
}

test('moving thumbs can scope, track, fire, switch and use team controls independently',async t=>{
  const server=createServer(),sockets=attachMultiplayer(server,world);
  let browser,peer;
  t.after(async()=>{
    peer?.terminate();
    await browser?.close();
    for (const ws of sockets.clients) ws.terminate();
    await new Promise(resolve=>server.close(resolve));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    chromiumSandbox:true,args:['--disable-3d-apis','--disable-gpu']
  });
  const page=await browser.newPage({viewport:{width:740,height:360},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(20000);
  const errors=[],actions=[],inputs=[];
  let socket;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('websocket',ws=>{
    socket=ws;
    ws.on('framesent',({payload})=>{
      const m=JSON.parse(payload);
      if (m.type==='input') inputs.push(m);
      if (m.type==='pingMark' || m.type==='throw') actions.push(m.type);
    });
  });
  const next=async predicate=>{
    const {payload}=await socket.waitForEvent('framesent',{predicate:frame=>{
      const msg=JSON.parse(frame.payload);
      return msg.type==='input' && predicate(msg);
    }});
    return JSON.parse(payload);
  };
  const {down,move,up,tap,cancel}=await fingers(page);
  await page.goto(origin);
  await page.selectOption('#quality','lite');
  await page.selectOption('#format','teams');
  await page.selectOption('#capacity','2');
  await page.tap('#loadout');
  await page.locator('#weaponList button').nth(3).tap();
  await page.tap('#equip');
  await page.tap('#enter');
  await page.locator('#ready:enabled').waitFor();
  // A stationary rival leaves the gestures uninterrupted by respawns.
  const code=new URL(await page.inputValue('#shareLink')).hash.slice(6);
  peer=new WebSocket(origin.replace('http:','ws:')+'/ws',{origin});
  const signal=AbortSignal.timeout(20000);
  await once(peer,'open',{signal});
  peer.send(JSON.stringify({type:'enter',version:VERSION,code}));
  await once(peer,'message',{signal});
  peer.send(JSON.stringify({type:'loaded'}));
  peer.send(JSON.stringify({type:'ready',value:true}));
  await page.tap('#ready');
  await page.locator('#game[data-phase=play]').waitFor();

  const pad=await down('#pad',-28);
  const turned=(a,b)=>Math.sin(a.yaw-b.yaw)>.04;
  // Hold Aim and track with the same thumb while moving. Crossing Fire
  // after steering must not fire, or toggle the sight on release over Aim.
  const trackingStart=inputs.length,thumb=await down('#aim');
  await page.waitForFunction(()=>+document.querySelector('#scopeMask').style.opacity>.95);
  const startHeading=await next(m=>m.forward>.8 && m.aim);
  await move(thumb,-48);
  const leftHeading=await next(m=>m.forward>.8 && m.aim && turned(startHeading,m));
  const trigger=await page.locator('#fire').boundingBox();
  const across=trigger.x+trigger.width/2-thumb.x,downBy=trigger.y+trigger.height/2-thumb.y;
  await move(thumb,across,downBy);
  await next(m=>m.aim && turned(m,leftHeading));
  await move(thumb,48-across,-downBy);
  await up(thumb);
  await next(m=>m.forward>.8 && !m.aim);
  assert.equal(await page.getAttribute('#aim','aria-pressed'),'false');
  assert.ok(inputs.slice(trackingStart).every(m=>!m.fire));
  await tap('#aim');
  assert.equal(await page.getAttribute('#aim','aria-pressed'),'true');
  await page.waitForFunction(()=>+document.querySelector('#scopeMask').style.opacity>.95);
  const initial=await next(m=>m.forward>.8 && m.aim);
  const look=await down({x:312,y:176}),fire=await down('#fire');
  await move(look,50);
  const following=await next(m=>m.forward>.8 && m.aim && turned(m,initial));
  await up(fire);
  await move(look,36);
  const tracked=await next(m=>turned(m,following));
  await up(look);
  // A dedicated look contact takes priority, even as Fire drifts. A fourth
  // finger can jump while the stick is steering diagonally.
  const firing=await down('#fire');
  await move(firing,-38);
  const aimed=await next(m=>turned(tracked,m));
  const tracking=await down({x:312,y:176});
  await move(tracking,45);
  const sight=await next(m=>m.forward>.8 && m.aim && turned(m,aimed));
  await move(firing,-64);
  await move(pad,16);
  const diagonal=await next(m=>m.forward>.8 && m.right>.35 && m.aim);
  const sameAim=(a,b)=>Math.abs(Math.atan2(Math.sin(a.yaw-b.yaw),Math.cos(a.yaw-b.yaw)))<.001;
  assert.ok(sameAim(diagonal,sight),'Fire drift and stick movement must not steer a held look');
  const jump=m=>m.jump || m.pulses?.some(p=>p[1]&2);
  const jumping=next(m=>m.forward>.8 && m.right>.35 && m.aim && jump(m));
  await tap('#jump');
  assert.ok(sameAim(await jumping,sight));
  await move(pad,-16);
  await next(m=>m.forward>.8 && Math.abs(m.right)<.02 && m.aim);
  // Continue steering with the very same Fire finger. Its previous drift
  // was leftward, so using the old grab point would turn the wrong way.
  await up(tracking);
  await move(firing,40);
  await next(m=>m.forward>.8 && m.aim && turned(m,sight));
  await up(firing);
  await page.waitForFunction(()=>+document.querySelector('#mag').textContent<8);
  await tap('#ammo');
  await page.waitForFunction(()=>document.querySelector('#mag').textContent==='8');
  await tap('#duck');
  await tap('#view');
  await next(m=>m.forward>.8 && m.duck && m.third);
  await tap('#duck');
  const beforeJump=inputs.length;
  await tap('#jump');
  await tap('#ping');
  await tap('#toss');
  await page.locator('#toss[aria-disabled=true]').waitFor();
  await next(m=>m.forward>.8 && !m.duck);
  assert.ok(inputs.slice(beforeJump).some(jump));
  assert.deepEqual(actions,['pingMark','throw']);

  await tap('#nextGun');
  await next(m=>m.weapon===4 && !m.aim);
  const hold=await down('#nextGun');
  await page.locator('#guns').waitFor();
  await up(hold);
  await tap('#guns button[aria-label="Bison"]');
  await next(m=>m.forward>.8 && m.weapon===5);
  assert.equal(await page.isVisible('#guns'),false);
  await tap('#scores');
  assert.equal(await page.isVisible('#table'),true);
  await tap('#scores');
  assert.equal(await page.isVisible('#table'),false);

  // Opening the menu cancels a pending button and stops movement. Lifting
  // the old fingers cannot click through the overlay or reactivate aim.
  const oldLook=await down({x:312,y:176}),oldFire=await down('#fire');
  const pending=await down('#aim');
  await tap('#menu');
  await page.locator('#overlay').waitFor();
  await up(pending);
  await up(oldLook);
  await up(oldFire);
  await up(pad);
  assert.ok(await page.isVisible('#overlay'));
  await page.tap('#resume');
  const resumed=await next(m=>!m.forward && !m.right && !m.aim && !m.fire);
  // Cancel an active stick, look, trigger and pending HUD tap together.
  // Watch past the weapon cooldown to catch a stuck automatic trigger.
  await down('#pad',-28);
  const drag=await down({x:312,y:176});
  await down('#fire');
  await down('#aim');
  await move(drag,55);
  await next(m=>m.forward>.8 && turned(m,resumed));
  await cancel();
  const stopped=await next(m=>!m.forward && !m.right && !m.fire && !m.aim);
  await next(m=>m.seq>=stopped.seq+15);
  for(const m of inputs.filter(m=>m.seq>stopped.seq)) {
    assert.ok(!m.forward && !m.right && !m.fire && !m.aim && sameAim(m,stopped));
    assert.ok(!m.pulses?.some(p=>p[0]>stopped.seq && (p[1]&1)));
  }
  const slideOff=await down('#aim');
  await move(slideOff,-96);
  await up(slideOff);
  assert.equal(await page.getAttribute('#aim','aria-pressed'),'false');
  // A normal primary tap may also generate a browser click. Each physical
  // press must toggle once, including two successive presses.
  await page.tap('#aim');
  assert.equal(await page.getAttribute('#aim','aria-pressed'),'true');
  await page.tap('#aim');
  assert.equal(await page.getAttribute('#aim','aria-pressed'),'false');
  // Just two thumbs. The path from Aim to Fire should preserve the
  // crosshair until the thumb actually starts tracking on the trigger.
  const slowPhone=await page.context().newCDPSession(page);
  await slowPhone.send('Emulation.setCPUThrottlingRate',{rate:4});
  const left=await down('#pad',-28);
  const before=await next(m=>m.forward>.8 && !m.aim && !m.fire);
  const right=await down('#aim');
  assert.ok(sameAim(before,await next(m=>m.forward>.8 && m.aim && !m.fire)));
  const fireBox=await page.locator('#fire').boundingBox();
  const dx=fireBox.x+fireBox.width/2-right.x,dy=fireBox.y+fireBox.height/2-right.y;
  const fired=next(m=>m.forward>.8 && m.aim && m.fire);
  await move(right,dx,dy);
  assert.ok(sameAim(before,await fired));
  await move(right,-48);
  await next(m=>m.forward>.8 && m.fire && m.aim && turned(before,m));
  await up(right);
  await next(m=>m.forward>.8 && !m.fire && !m.aim);
  assert.equal(await page.getAttribute('#aim','aria-pressed'),'false');
  await up(left);
  await next(m=>!m.forward && !m.right && !m.fire && !m.aim);
  await slowPhone.send('Emulation.setCPUThrottlingRate',{rate:1});
  await page.tap('#menu');
  await page.tap('#exit');
  await page.locator('#home').waitFor();
  assert.deepEqual(errors,[]);
});
