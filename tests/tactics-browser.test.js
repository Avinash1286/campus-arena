'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {existsSync,mkdirSync}=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright-core');
const {createServer}=require('../tools/serve-arena');
const {attachMultiplayer}=require('../server/multiplayer');
const {FRAG_FUSE,TICK_RATE}=require('../server/duel');
const {expand}=require('../src/arena/wire');
const world=require('../dist/arena/world.json');
const compass=()=>document.getElementById('compass').toDataURL();

async function checkControls(page) {
  const radar=await page.locator('#radar').boundingBox();
  const ping=await page.locator('#ping').boundingBox();
  const toss=await page.locator('#toss').boundingBox();
  const {width,height}=page.viewportSize();
  assert.ok(radar && ping && toss);
  assert.deepEqual(ping,radar,'the radar must be the team ping target');
  assert.ok(toss.width>=40 && toss.height>=40 && toss.x>=0 && toss.y>=0 &&
    toss.x+toss.width<=width && toss.y+toss.height<=height);
  for (const [id,box] of [['ping',ping],['toss',toss]]) {
    const target=await page.evaluate(({x,y,width,height})=>
      document.elementFromPoint(x+width/2,y+height/2)?.closest('button')?.id,box);
    assert.equal(target,id);
  }
}

// Read the real browser socket in both directions. Keep frames so an update
// that arrives while another guest is rendering cannot race an assertion.
async function client(browser,errors,mobile=false) {
  const viewport=mobile?{width:568,height:320}:{width:960,height:540};
  const page=await browser.newPage({viewport,isMobile:mobile,hasTouch:mobile});
  page.setDefaultTimeout(20000);
  await page.addInitScript(phone=>{
    localStorage.setItem('arena-quiet','1');
    if (phone) Object.defineProperty(document,'fullscreenEnabled',{value:false});
  },mobile);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if (m.type()==='error') errors.push(m.text());});
  const sent=[],frames=[];
  let socket;
  page.on('websocket',ws=>{
    socket=ws;
    ws.on('socketerror',message=>errors.push(message));
    ws.on('framesent',({payload})=>{
      const m=JSON.parse(payload);
      if (m.type==='throw' || m.type==='pingMark') sent.push(m);
    });
    ws.on('framereceived',({payload})=>{
      const m=JSON.parse(payload);
      if (m.type==='state' && m.phase==='play') frames.push(expand(m));
      if (m.type==='error') errors.push(m.message);
    });
  });
  async function state(predicate) {
    if (!frames.some(predicate)) await socket.waitForEvent('framereceived',{
      predicate:()=>frames.some(predicate),timeout:12000
    });
    return frames.find(predicate);
  }
  const activate=selector=>mobile?page.tap(selector):page.click(selector);
  async function enter(link,name,host=false) {
    await page.goto(link);
    await page.selectOption('#quality','lite');
    await page.fill('#nick',name);
    if (host) {
      await page.selectOption('#format','teams');
      await page.selectOption('#capacity','3');
    }
    await activate('#enter');
    await page.locator('#ready:enabled').waitFor();
  }
  async function play() {
    await activate('#ready');
    await page.locator('#game[data-phase=play]').waitFor();
    await page.locator('#toss[aria-disabled=false]').waitFor({state:'attached'});
    assert.equal(await page.textContent('#fragLeft'),'1');
  }
  return {page,enter,play,frames,sent,state};
}

test('team pings stay private and each keyboard or touch throw bursts once after 2.2 seconds',async t=>{
  const server=createServer(),sockets=attachMultiplayer(server,world);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  t.after(async()=>{
    await browser?.close();
    for (const socket of sockets.clients) socket.terminate();
    await new Promise(resolve=>server.close(resolve));
  });
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    chromiumSandbox:true,args:['--disable-3d-apis','--disable-gpu','--disable-background-timer-throttling',
      '--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']
  });
  const errors=[];
  const players=await Promise.all([false,false,true].map(phone=>client(browser,errors,phone)));
  const [host,rival,mate]=players;
  await host.enter('http://127.0.0.1:'+server.address().port,'Host',true);
  const invite=await host.page.inputValue('#shareLink');
  // Join in order so the phone is on the host's team.
  await rival.enter(invite,'Rival');
  await mate.enter(invite,'Teammate');
  await Promise.all(players.map(p=>p.play()));
  assert.deepEqual(host.frames[0].match.players.map(p=>p.team),[0,1,0]);
  // Nobody turns during the test. A new bearing on the compass should be
  // visible only to the sender's team, regardless of its color or shape.
  const [friendly,opposing]=await Promise.all([mate,rival].map(p=>p.page.evaluate(compass)));
  await host.page.keyboard.press('z');
  const first=await mate.state(s=>s.marks?.some(m=>m.id===0));
  const marker=first.marks.find(m=>m.id===0);
  assert.deepEqual((await host.state(s=>s.marks?.length===1)).marks,[marker]);
  await mate.page.waitForFunction(before=>document.getElementById('compass').toDataURL()!==before,friendly);
  if (process.env.ARENA_CAPTURES) {
    mkdirSync(process.env.ARENA_CAPTURES,{recursive:true});
    await Promise.all([['desktop',host],['phone',mate]].map(([name,p])=>
      p.page.screenshot({path:path.join(process.env.ARENA_CAPTURES,'tactics-'+name+'.png')})));
  }
  await Promise.all([host,mate].map(p=>checkControls(p.page)));
  await mate.page.tap('#ping');
  const pair=await host.state(s=>s.marks?.length===2);
  assert.deepEqual(pair.marks.map(m=>m.id),[0,2]);
  await host.page.keyboard.press('t');
  await host.page.keyboard.press('t');
  await mate.page.tap('#toss');
  await Promise.all([host,mate].map(async p=>{
    await p.page.locator('#toss[aria-disabled=true]').waitFor({state:'attached'});
    assert.equal(await p.page.textContent('#fragLeft'),'0');
  }));

  // Send the second desktop ping during the fuse, after the 900 ms cooldown.
  await host.state(s=>s.match.tick>=pair.match.tick+TICK_RATE);
  await host.page.mouse.click(480,270,{button:'middle'});
  const again=await mate.state(s=>s.marks?.some(m=>m.id===0 && m.until>marker.until));
  await rival.state(s=>s.match.tick>=again.match.tick);
  assert.ok(await rival.page.evaluate(compass)===opposing,'opponent compass changed on a private ping');
  await host.page.keyboard.press('t');
  assert.equal(FRAG_FUSE,2.2*TICK_RATE);
  for (const id of [0,2]) {
    const inFlight=await rival.state(s=>s.match.grenades.some(g=>g.by===id));
    const grenade=inFlight.match.grenades.find(g=>g.by===id);
    // A local socket receives a play snapshot every three simulation ticks.
    assert.ok(grenade.fuse>=FRAG_FUSE-6 && grenade.fuse<=FRAG_FUSE);
    for (const p of players) {
      const burst=await p.state(s=>s.match.blasts.some(b=>b.id===grenade.id));
      const blast=burst.match.blasts.find(b=>b.id===grenade.id);
      assert.equal(blast.by,id);
      assert.equal(blast.at,inFlight.match.tick+grenade.fuse);
      assert.ok(burst.match.grenades.every(g=>g.id!==grenade.id));
      assert.equal(burst.match.players[id].grenades,0);
    }
  }
  assert.deepEqual(host.sent.map(m=>m.type),['pingMark','throw','pingMark']);
  assert.deepEqual(mate.sent.map(m=>m.type),['pingMark','throw']);
  assert.ok(rival.frames.every(s=>s.marks?.length===0));
  const unique=new Set(rival.frames.flatMap(s=>s.match.blasts.map(b=>b.id)));
  assert.equal(unique.size,2);
  assert.deepEqual(rival.frames.at(-1).match.players.map(p=>p.shots),[0,0,0]);
  assert.deepEqual(errors,[]);
});
