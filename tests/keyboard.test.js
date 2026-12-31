'use strict';

const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright-core');
const {createServer}=require('../tools/serve-arena.js');

let browser,server;
before(async()=>{
  server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    chromiumSandbox:true,args:['--disable-3d-apis']
  });
});
after(async()=>{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
});

async function practice(t) {
  const page=await browser.newPage({viewport:{width:1024,height:680}});
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(20000);
  await page.addInitScript(()=>localStorage.setItem('arena-quiet','1'));
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.locator('#practice').press('Enter');
  await page.locator('#ready:enabled').waitFor();
  await page.selectOption('#botCount','1');
  await page.selectOption('#skill','0');
  await page.locator('#ready').press('Enter');
  await page.locator('#game[data-phase=play]').waitFor();
  return page;
}

test('Escape opens a keyboard-navigable match menu and restores game focus',async t=>{
  const page=await practice(t);
  const focus=()=>page.evaluate(()=>document.activeElement.id);
  assert.equal(await focus(),'game');
  await page.keyboard.press('Escape');
  assert.ok(await page.getByRole('dialog',{name:'Match menu'}).isVisible());
  assert.equal(await focus(),'resume');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await focus(),'fullscreen');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await focus(),'exit');
  await page.keyboard.press('Tab');
  assert.equal(await focus(),'fullscreen');
  await page.keyboard.press('Tab');
  assert.equal(await focus(),'resume');
  for(const id of ['camera','mute']) {
    await page.keyboard.press('Tab');
    assert.equal(await focus(),id);
  }
  for(const [id,key,label,change] of [['sensitivity','ArrowRight','sensValue',1],['loudness','ArrowLeft','volumeValue',-1]]) {
    await page.keyboard.press('Tab');
    assert.equal(await focus(),id);
    const before=Number(await page.inputValue('#'+id));
    await page.keyboard.press(key);
    assert.equal(await page.textContent('#'+label),(before+change)+'%');
  }
  await page.keyboard.press('Tab');
  assert.equal(await focus(),'matchTimeOfDay');
  await page.keyboard.press('Tab');
  assert.equal(await focus(),'instructions');
  await page.keyboard.press('Enter');
  await page.locator('#guide').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#guide').waitFor({state:'hidden'});
  assert.equal(await focus(),'instructions');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#overlay').isVisible(),false);
  assert.equal(await focus(),'game');
});

test('a desktop scoreboard click dismisses the board without firing or capturing the mouse',async t=>{
  const page=await practice(t);
  const board=page.locator('#table');
  async function checkBoard(open) {
    assert.equal(await board.isVisible(),open);
    assert.equal(await page.getAttribute('#scores','aria-expanded'),String(open));
  }
  const rounds=await page.textContent('#mag');
  await page.click('#scores');
  await board.waitFor();
  await page.keyboard.press('Tab');
  await checkBoard(true);
  // Real coordinates let a pointer-transparent board pass the click to the game.
  const row=await board.locator('.mine').boundingBox();
  await page.mouse.click(row.x+row.width/2,row.y+row.height/2);
  await checkBoard(false);
  await page.keyboard.down('Tab');
  await checkBoard(true);
  await page.keyboard.up('Tab');
  await checkBoard(false);
  assert.equal(await page.evaluate(()=>!!document.pointerLockElement),false);
  assert.equal(await page.textContent('#mag'),rounds);
});

test('right drag still tracks through the sight when pointer lock is denied',async t=>{
  const page=await practice(t);
  await page.evaluate(()=>{
    document.getElementById('game').requestPointerLock=()=>Promise.reject(new DOMException('Denied','NotAllowedError'));
  });
  const rounds=await page.textContent('#mag');
  await page.mouse.move(510,342);
  await page.mouse.down({button:'right'});
  await page.waitForSelector('#cross.glass',{state:'attached'});
  assert.equal(await page.evaluate(()=>!!document.pointerLockElement),false);
  const heading=await page.locator('#compass').evaluate(canvas=>canvas.toDataURL());
  await page.mouse.move(608,335,{steps:3});
  await page.waitForFunction(before=>document.getElementById('compass').toDataURL()!==before,heading);
  await page.mouse.up({button:'right'});
  await page.waitForSelector('#cross.glass',{state:'detached'});
  assert.equal(await page.textContent('#mag'),rounds);
});

test('a mouse can fire, release and fire again while right-click remains held',async t=>{
  const page=await practice(t);
  await page.mouse.move(510,342);
  await page.mouse.down({button:'right'});
  const initial=Number(await page.textContent('#mag'));
  assert.equal(initial,24);
  await page.mouse.down({button:'left'});
  await page.waitForFunction(n=>Number(document.getElementById('mag').textContent)<n,initial,{timeout:2200});
  await page.mouse.up({button:'left'});
  await page.waitForTimeout(270);
  const remaining=Number(await page.textContent('#mag'));
  assert.ok(remaining>0 && remaining<initial);
  await page.waitForTimeout(200);
  assert.equal(Number(await page.textContent('#mag')),remaining);
  await page.mouse.down({button:'left'});
  await page.waitForFunction(n=>Number(document.getElementById('mag').textContent)<n,remaining,{timeout:2200});
  await page.mouse.up({button:'left'});
  await page.mouse.up({button:'right'});
});
