'use strict';

// Run the distributable Worker and client assets together. An in-memory SQLite
// database stands in for D1. Only loopback is used. Set CHROMIUM to override
// the browser path. To save test captures, set ARENA_CAPTURES to a directory.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {chromium}=require('playwright-core');
const {shot:hasSight,chase}=require('./pursuit');
const {expand}=require('../src/arena/wire');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const dist=path.resolve(__dirname,'../dist');
const capture=process.env.ARENA_CAPTURES;
async function shot(p,name) {
  if(capture) {
    fs.mkdirSync(capture,{recursive:true});
    await p.screenshot({path:path.join(capture,name+'.png')});
  }
}
async function service(t) {
  const worker=(await import('../dist/server/index.js')).default;
  const db=new DatabaseSync(':memory:');
  const journal=JSON.parse(fs.readFileSync(path.join(dist,'drizzle/meta/_journal.json')));
  for(const {tag} of journal.entries)db.exec(fs.readFileSync(path.join(dist,'drizzle',tag+'.sql'),'utf8'));
  let origin,sequence=0;
  const errors=[],requests=[],client=path.join(dist,'client');
  const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml',
    '.webp':'image/webp','.jpg':'image/jpeg','.json':'application/json','.txt':'text/plain',
    '.webmanifest':'application/manifest+json','.mp3':'audio/mpeg','.wasm':'application/wasm'};
  const env={
    ASSETS:{fetch(request) {
      const pathname=new URL(request.url).pathname;
      const file=path.join(client,pathname,pathname.endsWith('/')?'index.html':'');
      if (!file.startsWith(client+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile())
        return new Response(null,{status:404});
      return new Response(fs.readFileSync(file),{headers:{'Content-Type':types[path.extname(file)]||'application/octet-stream'}});
    }},
    DB:{prepare(sql) {
      const statement=db.prepare(sql);
      return {bind:(...args)=>({
        async first(){const row=statement.get(...args);await delay(3);return row;},
        async run(){const meta=statement.run(...args);await delay(2);return {meta};}
      })};
    }}
  };
  const pending=new Set();
  const ctx={waitUntil(task){pending.add(task);task.finally(()=>pending.delete(task));}};
  const server=http.createServer(async(req,res)=>{
    try {
      const parts=[];for await(const c of req)parts.push(c);
      const request=new Request(origin+req.url,{method:req.method,headers:req.headers,body:parts.length?Buffer.concat(parts):undefined});
      const api=req.url==='/api/duel';
      const n=sequence++;
      if(api)await delay(32+(n*17)%22);
      const response=await worker.fetch(request,env,ctx);
      const body=Buffer.from(await response.arrayBuffer());
      if(api) {
        requests.push({status:response.status,size:body.length});
        await delay(31+(n*23)%32);
      }
      res.writeHead(response.status,Object.fromEntries(response.headers.entries()));
      res.end(body);
    } catch(e) {
      if(e.code!=='ECONNRESET')errors.push(e.message);
      res.writeHead(500).end();
    }
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || (fs.existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    chromiumSandbox:true,headless:true,
    args:['--disable-3d-apis','--disable-background-timer-throttling','--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows','--autoplay-policy=no-user-gesture-required']
  });
  t.after(async()=>{
    await browser.close();await new Promise(r=>server.close(r));
    await Promise.all(pending);db.close();
  });
  async function open(width=1120,height=700,mobile=false) {
    const p=await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile,
      permissions:['clipboard-read','clipboard-write']});
    p.setDefaultTimeout(25000);
    p.on('pageerror',e=>{if(errors.length<4)errors.push(e.stack.slice(0,500));});
    p.on('websocket',()=>errors.push('Worker client tried a socket'));
    await p.addInitScript(()=>{
      window.shifts=[];
      new PerformanceObserver(records=>{
        for(const r of records.getEntries())if(!r.hadRecentInput)window.shifts.push(
          [r.value,Math.round(r.startTime),r.sources.map(x=>[x.node?.id||x.node?.parentElement?.id||x.node?.nodeName,
            x.previousRect.x,x.previousRect.y,x.currentRect.x,x.currentRect.y])]);
      }).observe({type:'layout-shift',buffered:true});
    });
    return p;
  }
  return {errors,open,requests,origin,rooms:()=>db.prepare('SELECT COUNT(*) AS n FROM duel_rooms').get().n};
}
const ready=p=>p.waitForSelector('#ready:enabled');
const match=p=>p.waitForFunction(()=>document.querySelector('#game').dataset.phase==='play' && !document.querySelector('#banner').textContent);
const signal=p=>p.waitForFunction(()=>document.querySelector('#scoreB').textContent==='1' && document.querySelector('#hp').textContent==='0');
const value=(p,id)=>p.textContent('#'+id);
const leave=async p=>{await p.click('#menu');await p.click('#exit');};
const zeroShifts=async p=>assert.deepEqual(await p.evaluate(()=>window.shifts),[]);

// Move with the normal keyboard and look controls. Both the bytes on the
// network and the positions used to steer come from the distributed game.
async function findRival(host,origin) {
  async function players() {
    const response=await host.waitForResponse(r=>r.url()===origin+'/api/duel' && r.status()===200);
    const packet=(await response.json()).messages.find(m=>m.type==='state');
    return expand(packet).match.players;
  }
  const [start,rival]=await players();
  if (start.team>=0) assert.notEqual(start.team,rival.team);
  assert.equal(hasSight(start,rival),null,'a player cannot shoot straight out of spawn');
  let facing=start.yaw;
  async function look(yaw,pitch=0) {
    await host.locator('#game').evaluate((game,{dx,dy})=>{
      const scale=Math.min(innerWidth,innerHeight)/3;
      const pointer=(type,x,y)=>game.dispatchEvent(new PointerEvent(type,{
        pointerType:'touch',pointerId:18,button:0,bubbles:true,clientX:400+x,clientY:218+y}));
      pointer('pointerdown',0,0);
      pointer('pointermove',dx*scale,-dy*scale);
      pointer('pointerup',dx*scale,-dy*scale);
    },{dx:yaw-facing,dy:pitch});
    facing=yaw;
  }
  let me=start,target=rival,walking=false;
  const deadline=Date.now()+25000;
  try {
    while (Date.now()<deadline) {
      if (hasSight(me,target) && hasSight(me,{...target,y:target.y-3})) {
        if (walking) {await host.keyboard.up('w');walking=false;}
        if (Math.hypot(me.vx,me.vz)<.01) {
          assert.ok(Math.hypot(me.x-start.x,me.z-start.z)>5);
          const distance=Math.hypot(target.x-me.x,target.z-me.z);
          await look(Math.atan2(target.x-me.x,me.z-target.z),Math.atan2(target.y-3-me.y,distance)-me.pitch);
          return;
        }
      } else {
        await look(chase(me,target).yaw);
        if (!walking) {await host.keyboard.down('w');walking=true;}
      }
      [me,target]=await players();
    }
    assert.fail('Did not find a clear lane after walking from cover');
  } finally {
    if (walking) await host.keyboard.up('w');
  }
}

test('desktop fullscreen follows the player through free roam, its menu and the practice lobby',async t=>{
  const app=await service(t),p=await app.open();
  const fullscreen=async active=>{
    await p.waitForFunction(on=>{
      const button=document.getElementById('screenToggle');
      return document.fullscreenElement===(on?document.documentElement:null) &&
        !button.disabled && button.getAttribute('aria-pressed')===String(on);
    },active);
    const label=active?'Exit fullscreen':'Enter fullscreen';
    assert.equal(await p.getAttribute('#screenToggle','aria-label'),label);
    assert.equal(await p.getAttribute('#screenToggle','title'),label);
    assert.equal(await value(p,'fullscreen'),active?'Exit fullscreen':'Go fullscreen');
  };
  await p.goto(app.origin);
  await fullscreen(false);
  await p.click('#screenToggle');await fullscreen(true);
  await p.click('#roam');
  await p.waitForSelector('#game:visible');
  await p.waitForFunction(()=>document.getElementById('view').textContent==='3P');
  assert.equal(await p.isVisible('#ready'),false);
  await fullscreen(true);
  await p.click('#menu');
  await p.click('#fullscreen');await fullscreen(false);
  await p.click('#fullscreen');await fullscreen(true);
  await p.click('#exit');await p.waitForSelector('#home:visible');
  await fullscreen(true);
  await p.click('#practice');await ready(p);
  await p.click('#screenToggle');await fullscreen(false);
  assert.ok(await p.isVisible('#ready'));
  await p.click('#leave');await p.waitForSelector('#home:visible');
  await fullscreen(false);
  assert.equal(app.requests.length,0);
  assert.deepEqual(app.errors,[]);
});

test('Free roam is local and unarmed, with a camera preference independent of matches',async t=>{
  const app=await service(t),p=await app.open(1365,600);
  const assets=[];
  p.on('request',r=>assets.push(new URL(r.url()).pathname));
  await p.addInitScript(()=>localStorage.setItem('arena-view','1'));
  await p.goto(app.origin);
  await p.fill('#nick','Summit');
  await p.selectOption('#format','flags');
  await p.selectOption('#capacity','4');
  await shot(p,'home-with-roam');
  assert.equal(await p.getByText('Campus Passport',{exact:true}).count(),0);
  await p.getByRole('button',{name:'Free roam',exact:true}).click();
  await p.waitForSelector('#game[data-phase=play]');
  await p.waitForSelector('#hint');
  await shot(p,'exploring');
  assert.equal(await value(p,'view'),'3P');
  assert.equal(await p.getAttribute('#menu','aria-label'),'Free roam menu');
  const hidden='#duelScore,#shield,#table,#fire,#ammo,#toss,#aim,#cross,#guns,#ping,#nextGun,#feed,#objective,#scopeMask,#net';
  const visible=()=>p.locator(hidden).evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length).map(n=>n.id));
  assert.deepEqual(await visible(),[]);
  const radar=()=>p.locator('#radar').evaluate(c=>c.toDataURL());
  const before=await radar();
  await p.keyboard.down('w');
  await p.waitForFunction(prev=>document.querySelector('#radar').toDataURL()!==prev,before);
  await p.keyboard.up('w');
  // Tab now starts microphone input near a local. The isolated voice
  // browser tests cover it without asking for a real device.
  for (const key of ['f','r','q','t','z','3']) await p.keyboard.press(key);
  assert.deepEqual(await visible(),[]);
  await p.keyboard.press('v');
  assert.equal(await value(p,'view'),'1P');
  await p.keyboard.press('v');
  assert.equal(await value(p,'view'),'3P');
  assert.equal(await p.evaluate(()=>localStorage.getItem('arena-view')),'1');
  await p.keyboard.press('Escape');
  assert.equal(await value(p,'headline'),'Free roam');
  await p.click('#instructions');
  assert.equal(await p.isVisible('#guide .roamHelp'),true);
  assert.doesNotMatch(await p.innerText('#guide'),/grenade|respawn|scores|fire/i);
  await p.click('#guideClose');
  await p.click('#exit');
  assert.equal(await p.inputValue('#nick'),'Summit');
  assert.equal(await p.inputValue('#format'),'flags');
  assert.equal(await p.inputValue('#capacity'),'4');
  assert.equal(await p.evaluate(()=>document.activeElement.id),'roam');
  assert.ok(assets.includes('/roam.webp'));
  assert.ok(!assets.some(path=>['/players.webp','/gear.webp','/walk/','/passport/'].includes(path)));
  assert.equal(app.requests.length,0);
  assert.equal(app.rooms(),0);
  await p.click('#practice');await ready(p);
  await p.click('#ready');
  await p.waitForSelector('#game');
  assert.equal(await value(p,'view'),'1P');
  assert.equal(await p.getAttribute('#menu','aria-label'),'Match menu');
  assert.equal(await p.isVisible('#duelScore'),true);
  assert.equal(await p.isVisible('#ammo'),true);
  await leave(p);
  await p.click('#roam');
  await p.waitForSelector('#game[data-phase=play]');
  assert.equal(await value(p,'view'),'3P');
  assert.deepEqual(await visible(),[]);
  await leave(p);
  assert.deepEqual(app.errors,[]);
});

test('a quick return reuses the same Lite view and releases it when switching modes',async t=>{
  const app=await service(t),p=await app.open();
  await p.addInitScript(()=>Object.defineProperty(navigator,'deviceMemory',{value:4}));
  await p.goto(app.origin);
  await p.selectOption('#quality','lite');
  await p.click('#roam');
  await p.waitForSelector('#game[data-phase=play] #scene canvas[data-renderer=depth]');
  const scene=await p.locator('#scene canvas').elementHandle();
  await leave(p);
  assert.equal(await p.locator('#scene canvas').count(),0);
  await p.click('#roam');
  await p.waitForSelector('#game[data-phase=play]');
  assert.ok(await scene.evaluate(c=>c===document.querySelector('#scene canvas')));
  await leave(p);
  await p.click('#practice');
  await ready(p);
  assert.ok(await scene.evaluate(c=>!c.isConnected && c!==document.querySelector('#scene canvas')));
  await p.click('#leave');
  assert.deepEqual(app.errors,[]);
});

test('low-memory phones release the Lite view even on a quick return',async t=>{
  const app=await service(t),p=await app.open(854,390,true);
  await p.addInitScript(()=>Object.defineProperty(navigator,'deviceMemory',{value:2}));
  await p.goto(app.origin);
  await p.selectOption('#quality','lite');
  const start=async()=>{
    await p.click('#roam');
    return p.waitForSelector('#game[data-phase=play] #scene canvas[data-renderer=depth]');
  };
  const previous=await start();
  await leave(p);
  await start();
  assert.ok(await previous.evaluate(c=>!c.isConnected && c!==document.querySelector('#scene canvas')));
  await leave(p);
  assert.deepEqual(app.errors,[]);
});

test('Free roam can be cancelled and retried without losing a pending invitation',async t=>{
  const app=await service(t),p=await app.open(1024,640);
  await p.goto(app.origin+'/#join=ABCDEFGH');
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  let requests=0;
  await p.route('**/world.json?v=4',async route=>{
    if (++requests===1) await hold;
    else if (requests===2) return route.fulfill({status:503});
    return route.continue();
  });
  const loading=p.waitForRequest('**/world.json?v=4');
  await p.click('#roam');await loading;
  assert.equal(await p.isDisabled('#practice'),true);
  await p.click('#roam');
  assert.equal(await p.inputValue('#joinCode'),'ABCDEFGH');
  assert.equal(await p.isDisabled('#practice'),false);
  await p.click('#roam');
  await p.waitForSelector('#error');
  release();
  await p.click('#roam');await p.waitForSelector('#game');
  await leave(p);
  assert.ok(p.url().endsWith('#join=ABCDEFGH'));
  assert.equal(await p.inputValue('#joinCode'),'ABCDEFGH');
  assert.equal(await value(p,'enterLabel'),'Join match');
  assert.equal(app.requests.length,0);
  assert.deepEqual(app.errors,[]);
});

test('full mobile and desktop match, permissions, rejoin, scoring, shield and explicit leave',async t=>{
  // A reproducible covered opening with a short route to the other player.
  t.mock.method(crypto,'getRandomValues',bytes=>bytes.fill(30));
  const app=await service(t);
  const a=await app.open(),b=await app.open(390,844,true);
  await a.goto(app.origin);
  assert.equal(await a.locator('html').getAttribute('data-transport'),'http');
  await a.fill('#nick','Mint');await a.selectOption('#capacity','2');
  await a.click('#enter');await ready(a);
  const link=await a.inputValue('#shareLink');
  await a.click('#copy');
  assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),link);
  await b.goto(link);await b.waitForSelector('#rotate:visible');
  assert.equal(await b.inputValue('#joinCode'),new URL(link).hash.slice(6));
  await b.setViewportSize({width:844,height:390});
  await b.fill('#nick','Sky');await b.tap('#enter');await ready(b);
  await a.getByText('Sky',{exact:true}).waitFor();
  assert.equal(await b.evaluate(()=>!!document.fullscreenElement),true);
  await b.evaluate(()=>document.exitFullscreen());await b.waitForSelector('#rotate:visible');
  await b.tap('#expand');await b.waitForSelector('#rotate',{state:'hidden'});
  await shot(a,'duel-lobby');
  await Promise.all([a.click('#ready'),b.tap('#ready')]);
  await Promise.all([match(a),match(b)]);
  await shot(b,'landscape');
  assert.equal(await b.getAttribute('#scene canvas','data-renderer'),'depth');
  await findRival(a,app.origin);
  await a.keyboard.down('f');
  await signal(b);await a.keyboard.up('f');
  await a.waitForFunction(()=>document.querySelector('#scoreA').textContent==='1');
  await b.waitForFunction(()=>document.querySelector('#hp').textContent==='100');
  await a.keyboard.press('v');await a.keyboard.press('6');
  await a.waitForFunction(()=>document.querySelector('#charge').textContent==='Bison');
  assert.equal(await value(a,'view'),'3P');
  await b.tap('#view');await b.tap('#nextGun');
  await b.waitForFunction(()=>document.querySelector('#charge').textContent==='Swift');
  await zeroShifts(a);await zeroShifts(b);
  await b.context().setOffline(true);
  await b.waitForFunction(()=>document.querySelector('#status').textContent.includes('Reconnecting'));
  await b.context().setOffline(false);
  await b.waitForFunction(()=>!document.querySelector('#game').hidden && document.querySelector('#scoreB').textContent==='1');
  await Promise.all([match(a),match(b)]);
  assert.equal(await value(a,'scoreA'),'1');
  await leave(b);await a.waitForSelector('#lobby:visible');
  await a.click('#leave');await delay(360);
  assert.equal(app.rooms(),0);
  assert.deepEqual(app.errors,[]);
});

test('eight browser guests share team state, a ninth is rejected and all can leave',async t=>{
  t.mock.method(crypto,'getRandomValues',bytes=>bytes.fill(4));
  const app=await service(t);
  const group=await Promise.all(Array.from({length:8},()=>app.open(824,460)));
  const host=group[0];
  await host.goto(app.origin);await host.fill('#nick','Host');
  await host.selectOption('#format','teams');await host.click('#enter');await ready(host);
  const invite=await host.inputValue('#shareLink');
  await Promise.all(group.slice(1).map(async(p,index)=>{
    await p.goto(invite);await p.fill('#nick','Guest '+(index+1));await p.click('#enter');await ready(p);
  }));
  await host.waitForFunction(()=>document.querySelectorAll('#seats>div:not(.open)').length===8);
  const extra=await app.open();
  await extra.goto(invite);await extra.click('#enter');
  await extra.waitForSelector('#error:visible');
  assert.match(await value(extra,'error'),/full/i);await extra.close();
  await Promise.all(group.map(p=>p.click('#ready')));
  await Promise.all(group.map(match));
  const green=await Promise.all(group.map(p=>value(p,'playerName')));
  assert.equal(green.filter(t=>t==='Lime').length,4);
  assert.equal(green.filter(t=>t==='Ember').length,4);
  await findRival(host,app.origin);
  await host.keyboard.down('f');
  await host.waitForFunction(()=>document.getElementById('scoreA').textContent==='1');
  await host.keyboard.up('f');
  await Promise.all(group.map((p,i)=>p.waitForFunction(id=>document.getElementById(id).textContent==='1',
    green[i]==='Lime'?'scoreA':'scoreB')));
  await host.keyboard.down('Tab');
  assert.equal(await host.locator('#table>div').count(),9);
  await shot(host,'team-eight');
  await host.keyboard.up('Tab');
  await Promise.all(group.map(zeroShifts));
  await Promise.all(group.map(p=>p.click('#menu')));
  // Keep opponents on both teams while six leave concurrently. The room
  // returns to its lobby as soon as the last opponent leaves, so the final
  // player leaves via the lobby control, just as in a two-player match.
  const rival=group[green.findIndex(name=>name!==green[0])];
  await Promise.all(group.filter(p=>p!==host && p!==rival).map(p=>p.click('#exit')));
  await rival.click('#exit');
  await host.waitForSelector('#lobby:visible');
  await host.click('#leave');
  await delay(620);
  assert.equal(app.rooms(),0);
  assert.ok(app.requests.every(v=>v.status===200));
  assert.deepEqual(app.errors,[]);
});

test('landscape gate and edge-to-edge fallback work without browser fullscreen support',async t=>{
  const app=await service(t);
  const phone=await app.open(360,780,true);
  await phone.addInitScript(()=>{
    Object.defineProperty(document,'fullscreenEnabled',{value:false});
    Object.defineProperty(window,'WebAssembly',{value:undefined});
  });
  await phone.goto(app.origin);
  assert.equal(await phone.locator('#rotate').isVisible(),true);
  await phone.setViewportSize({width:780,height:360});
  await phone.tap('#practice');await ready(phone);
  await phone.selectOption('#botCount','7');await phone.tap('#ready');await match(phone);
  assert.equal(await phone.getAttribute('#scene canvas','data-renderer'),'canvas');
  const size=await phone.locator('#game').boundingBox();
  assert.deepEqual(size,{x:0,y:0,width:780,height:360});
  await phone.setViewportSize({width:360,height:780});
  await phone.waitForSelector('#rotate:visible');
  assert.ok(await phone.locator('#game').evaluate(g=>g.inert));
  await phone.setViewportSize({width:780,height:360});
  await phone.waitForSelector('#rotate',{state:'hidden'});
  await match(phone);
  await phone.tap('#fire');
  await phone.waitForFunction(()=>+document.getElementById('mag').textContent<24);
  await phone.tap('#aim');await phone.tap('#jump');await phone.tap('#duck');
  await leave(phone);
  assert.deepEqual(app.errors,[]);
});
