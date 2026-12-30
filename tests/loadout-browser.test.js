'use strict';

const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright-core');
const {createServer}=require('../tools/serve-arena.js');
const {WEAPONS,TICK_RATE}=require('../server/duel.js');

let browser,server,origin;
before(async()=>{
  server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    chromiumSandbox:true,args:['--disable-3d-apis','--disable-gpu']
  });
});
after(async()=>{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
});

async function open(t,viewport,mobile=false) {
  const page=await browser.newPage({viewport,hasTouch:mobile,isMobile:mobile});
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(25000);
  await page.addInitScript(phone=>{
    localStorage.setItem('arena-quiet','1');
    if (phone) Object.defineProperty(document,'fullscreenEnabled',{value:false});
    window.shifts=[];
    new PerformanceObserver(records=>{
      for (const e of records.getEntries()) if (!e.hadRecentInput) window.shifts.push(e.value);
    }).observe({type:'layout-shift',buffered:true});
  },mobile);
  await page.goto(origin);
  return page;
}

// Layout-shift entries can exclude recent input. Also compare the actual
// targets before and after a preview, including where taps would land.
async function targets(page,{left=0,right=0,top=0,bottom=0}={}) {
  const {width,height}=page.viewportSize();
  const buttons=await page.locator('#arsenal button').evaluateAll(nodes=>nodes.map(el=>{
    const {x,y,width,height}=el.getBoundingClientRect();
    return {id:el.id || el.textContent,x,y,width,height,
      visible:el.contains(document.elementFromPoint(x+width/2,y+height/2)),
      fits:el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight};
  }));
  assert.equal(buttons.length,WEAPONS.length+2);
  for (const [i,a] of buttons.entries()) {
    assert.ok(a.visible && a.fits && a.width>0 && a.height>0,a.id+' is obscured or clipped');
    assert.ok(a.x>=left && a.y>=top && a.x+a.width<=width-right &&
      a.y+a.height<=height-bottom,a.id+' outside the safe area');
    for (const b of buttons.slice(0,i)) assert.ok(a.x+a.width<=b.x || b.x+b.width<=a.x ||
      a.y+a.height<=b.y || b.y+b.height<=a.y,a.id+' overlaps '+b.id);
  }
  return buttons;
}

async function play(page,slot,mobile=false) {
  const gun=WEAPONS[slot];
  await page.selectOption('#quality','lite');
  const activate=id=>mobile?page.tap(id):page.click(id);
  await activate('#practice');
  await page.locator('#ready:enabled').waitFor();
  await page.selectOption('#botCount','1');
  await page.selectOption('#skill','0');
  assert.equal(await page.getAttribute('#loadout','data-slot'),String(slot));
  await activate('#ready');
  await page.locator('#game[data-phase=play]').waitFor();
  await page.waitForFunction(name=>document.querySelector('#charge').textContent===name &&
    document.querySelector('#guns [aria-pressed=true]')?.getAttribute('aria-label')===name,gun.name);
  assert.equal(await page.textContent('#mag'),String(gun.mag));
  assert.equal(await page.getAttribute('#scene canvas','data-renderer'),'depth');
  if (mobile) await page.tap('#fire');
  else await page.keyboard.down('f');
  await page.waitForFunction(mag=>+document.querySelector('#mag').textContent<mag,gun.mag);
  if (!mobile) await page.keyboard.up('f');
  await activate('#menu');
  await activate('#exit');
  await page.locator('#home').waitFor();
  assert.equal(await page.getAttribute('#loadout','data-slot'),String(slot));
}

test('number keys preview all six weapons without shifting controls and only Equip changes the bot starter',async t=>{
  const page=await open(t,{width:1120,height:700});
  const button=page.locator('#loadout'),dialog=page.getByRole('dialog',{name:'Starting weapon'});
  const before=await button.boundingBox();
  await button.press('Enter');
  await dialog.waitFor();
  const first=await targets(page);
  const nodes=await page.evaluateHandle(()=>Array.from(document.querySelectorAll('#arsenal button')));
  const positions=new Set();
  for (const [slot,gun] of WEAPONS.entries()) {
    await page.keyboard.press(String(slot+1));
    const preview=await page.evaluate(original=>{
      const byId=id=>document.getElementById(id);
      const options=Array.from(document.querySelectorAll('#weaponList button'));
      const selected=options.filter(e=>e.getAttribute('aria-pressed')==='true');
      return {same:original.every(node=>node.isConnected),focus:options.indexOf(document.activeElement),
        selected:selected.map(el=>options.indexOf(el)),title:byId('weaponTitle').textContent,
        position:getComputedStyle(byId('weaponPreview')).backgroundPosition,
        stats:['statDamage','statMag','statReload','statZoom'].map(id=>byId(id).textContent)};
    },nodes);
    assert.ok(preview.same);
    assert.equal(preview.focus,slot);
    assert.deepEqual(preview.selected,[slot]);
    assert.equal(preview.title,gun.name+' · '+gun.kind);
    assert.deepEqual(preview.stats,[String(gun.damage)+(gun.pellets>1?'×'+gun.pellets:''),
      String(gun.mag),+(gun.reload/TICK_RATE).toFixed(2)+'s',gun.zoom+'×']);
    positions.add(preview.position);
    assert.deepEqual(await targets(page),first);
    assert.equal(await button.getAttribute('data-slot'),'0');
  }
  await nodes.dispose();
  assert.equal(positions.size,WEAPONS.length);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>document.activeElement.id),'loadout');
  await button.press('Enter');
  assert.equal(await page.textContent('#equip'),'Equipped');
  await page.keyboard.press('6');
  await page.locator('#equip').press('Enter');
  // Flex sizing can round the launcher's width to an adjacent 1/64 CSS pixel.
  const after=await button.boundingBox();
  for (const key of Object.keys(before)) assert.ok(Math.abs(after[key]-before[key])<0.5,
    'equipping a weapon moved the loadout button ('+key+')');
  assert.deepEqual(await page.evaluate(()=>window.shifts),[]);
  await page.reload();
  assert.equal(await page.textContent('#equipped'),WEAPONS[5].name);
  await play(page,5);
});

test('rotation closes the weapon picker and a landscape tap equips a starter on a compact phone',async t=>{
  const portrait={width:390,height:844};
  const page=await open(t,portrait,true);
  const cdp=await page.context().newCDPSession(page);
  const gate=page.locator('#rotate'),options=page.locator('#weaponList button');
  await gate.waitFor();
  const insets={left:44,right:44,top:0,bottom:21};
  await page.setViewportSize({width:850,height:430});
  await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets});
  await gate.waitFor({state:'hidden'});
  await page.tap('#loadout');
  const first=await targets(page,insets);
  await options.nth(3).tap();
  assert.equal(await options.nth(3).getAttribute('aria-pressed'),'true');
  assert.deepEqual(await targets(page,insets),first);
  await page.setViewportSize(portrait);
  await gate.waitFor();
  assert.ok(await page.locator('footer').evaluate(el=>el.inert));
  assert.equal(await page.locator('#arsenal').isVisible(),false);
  await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets:{left:0,right:0,top:0,bottom:0}});
  await page.setViewportSize({width:568,height:320});
  await gate.waitFor({state:'hidden'});
  await page.tap('#loadout');
  assert.equal(await options.first().getAttribute('aria-pressed'),'true');
  const compact=await targets(page);
  await options.nth(2).tap();
  assert.deepEqual(await targets(page),compact);
  await page.tap('#equip');
  assert.equal(await page.locator('#arsenal').isVisible(),false);
  await play(page,2,true);
});
