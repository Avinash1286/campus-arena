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
  async function move(point,dx) {
    point.x+=dx;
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

  await down('#pad',-28);
  await tap('#aim');
  assert.equal(await page.getAttribute('#aim','aria-pressed'),'true');
  await page.waitForFunction(()=>+document.querySelector('#scopeMask').style.opacity>.95);
  const initial=await next(m=>m.forward>.8 && m.aim);
  const look=await down({x:312,y:176}),fire=await down('#fire');
  const turned=(a,b)=>Math.sin(a.yaw-b.yaw)>.04;
  await move(look,50);
  const following=await next(m=>m.forward>.8 && m.aim && turned(m,initial));
  await up(fire);
  await move(look,36);
  const tracked=await next(m=>turned(m,following));
  await up(look);
  // With the looking finger lifted, dragging Fire must still steer.
  const firing=await down('#fire');
  await move(firing,-38);
  await next(m=>turned(tracked,m));
  await up(firing);
  await page.waitForFunction(()=>+document.querySelector('#mag').textContent<8);
  await tap('#ammo');
  await page.waitForFunction(()=>document.querySelector('#mag').textContent==='8');
  await tap('#duck');
  await tap('#view');
  await next(m=>m.forward>.8 && m.duck && m.third);
  await tap('#duck');
  await tap('#jump');
  await tap('#ping');
  await tap('#toss');
  await page.locator('#toss[aria-disabled=true]').waitFor();
  await next(m=>m.forward>.8 && !m.duck);
  assert.ok(inputs.some(m=>m.jump || m.pulses?.some(p=>p[1]&2)));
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
  const pending=await down('#aim');
  await tap('#menu');
  await page.locator('#overlay').waitFor();
  await up(pending);
  await cancel();
  await page.tap('#resume');
  await next(m=>!m.forward && !m.aim && !m.fire);
  await down('#aim');
  await cancel();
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
  await page.tap('#menu');
  await page.tap('#exit');
  await page.locator('#home').waitFor();
  assert.deepEqual(errors,[]);
});
