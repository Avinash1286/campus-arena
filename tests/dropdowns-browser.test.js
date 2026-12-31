'use strict';

// Exercise the actual popup and its hit targets. selectOption() bypasses both.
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
    executablePath:process.env.CHROMIUM || process.env.CHROME ||
      ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync),
    chromiumSandbox:true,args:['--disable-3d-apis']
  });
});
after(async()=>{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
});

async function open(t,phone=false) {
  const viewport=phone?{width:568,height:320}:{width:1280,height:720};
  const page=await browser.newPage({viewport,isMobile:phone,hasTouch:phone});
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.addInitScript(()=>{
    localStorage.setItem('arena-quiet','1');
    Object.defineProperty(document,'fullscreenEnabled',{value:false});
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  const picker=page.locator('#arenaPicker');
  const activate=el=>phone?el.tap():el.click();
  const press=id=>activate(page.locator('#'+id));
  const closed=()=>picker.waitFor({state:'hidden'});
  async function show(id,key) {
    const select=page.locator('#'+id);
    const expected=await select.evaluate(el=>Array.from(el.options)
      .filter(o=>!o.hidden && !o.disabled).map(o=>({label:o.label,value:o.value,selected:o.selected})));
    if (key) await select.press(key);
    else await activate(select);
    await picker.waitFor();
    const options=picker.locator('[role=option]');
    const actual=await options.evaluateAll(els=>els.map(el=>({
      label:el.getAttribute('aria-label') || el.textContent.trim(),
      selected:el.getAttribute('aria-selected')
    })));
    assert.equal(actual.length,expected.length,id+' option count');
    for (const [i,option] of actual.entries()) {
      assert.ok(option.label.includes(expected[i].label),id+' option '+i+' was '+option.label);
      assert.equal(option.selected,String(expected[i].selected),id+' selected state');
    }
    const rect=await picker.boundingBox();
    assert.ok(rect.width>0 && rect.height>0 && rect.x>=0 && rect.y>=0 &&
      rect.x+rect.width<=viewport.width && rect.y+rect.height<=viewport.height,
      id+' popup outside viewport '+JSON.stringify(rect));
    return {expected,options};
  }
  async function choose(id,value) {
    const {expected,options}=await show(id);
    const index=expected.findIndex(o=>o.value===value);
    assert.notEqual(index,-1,id+' has no '+value+' option');
    const option=options.nth(index);
    // The list may scroll on short phones. Verify the target can be seen
    // and reached inside the list even when it began below the fold.
    await option.scrollIntoViewIfNeeded();
    assert.ok(await option.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }),id+' option '+value+' is obscured');
    await activate(option);
    await closed();
    assert.equal(await page.inputValue('#'+id),value);
  }
  return {page,press,closed,show,choose};
}

test('keyboard opening, cancel, commit and outside click leave the room form intact',async t=>{
  const {page,show,closed}=await open(t);
  const key=k=>page.keyboard.press(k);
  await show('timeOfDay','Enter');
  await key('ArrowDown');
  await key('Escape');
  await closed();
  assert.equal(await page.inputValue('#timeOfDay'),'midday');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'timeOfDay');
  await show('timeOfDay','Space');
  await key('ArrowDown');
  await key('Enter');
  await closed();
  assert.equal(await page.evaluate(()=>ArenaDaylight.current),'overcast');
  await show('capacity','Alt+ArrowDown');
  await key('ArrowUp');
  await key('Enter');
  await closed();
  assert.equal(await page.inputValue('#capacity'),'7');
  assert.ok(await page.isVisible('#home'));
  await show('format');
  await page.mouse.click(2,2);
  await closed();
  assert.equal(await page.inputValue('#format'),'solo');
});

for (const phone of [false,true]) {
  test((phone?'touch':'mouse')+' choices update modes, room setup, practice and in-match lighting',
    {timeout:75000},async t=>{
      const {page,press,closed,show,choose}=await open(t,phone);
      const brief=await page.textContent('#modeBrief');
      await choose('format','flags');
      assert.notEqual(await page.textContent('#modeBrief'),brief);
      await choose('capacity','4');
      await press('changeMode');
      assert.ok(await page.isDisabled('#format'));
      await press('changeMode');
      assert.equal(await page.inputValue('#format'),'flags');
      assert.equal(await page.inputValue('#capacity'),'4');
      await choose('quality','lite');
      await choose('timeOfDay','golden');
      await press('practice');
      await page.locator('#ready:enabled').waitFor({timeout:45000});
      await choose('botCount','1');
      await choose('skill','0');
      await page.waitForFunction(()=>document.querySelectorAll('#seats > div:not(.locked):not(.open)').length===2);
      await press('ready');
      await page.locator('#game[data-phase=play]').waitFor();
      await press('menu');
      assert.equal(await page.inputValue('#matchTimeOfDay'),'golden');
      await show('matchTimeOfDay');
      await page.keyboard.press('Escape');
      await closed();
      assert.ok(await page.isVisible('#overlay'),'Escape should dismiss only the dropdown');
      await choose('matchTimeOfDay','night');
      assert.equal(await page.evaluate(()=>ArenaDaylight.current),'night');
      await press('exit');
      await page.locator('#home').waitFor();
      assert.equal(await page.inputValue('#timeOfDay'),'night');
    });
}
