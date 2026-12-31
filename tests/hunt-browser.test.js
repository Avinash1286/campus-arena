'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright-core');
const {createServer}=require('../tools/serve-arena.js');

test('Campus Hunt finds an idle player, ends, restarts and returns to normal practice',
  {timeout:120000},async t=>{
    const server=createServer().listen(0,'127.0.0.1');
    await once(server,'listening');
    const browser=await chromium.launch({
      executablePath:process.env.CHROMIUM || process.env.CHROME ||
        ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync),
      chromiumSandbox:true,args:['--disable-3d-apis']
    });
    t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));});
    const page=await browser.newPage({viewport:{width:960,height:540}});
    const problems=[];
    page.on('pageerror',error=>problems.push(error.message));
    page.on('websocket',()=>problems.push('Opened an online room'));
    await page.addInitScript(()=>localStorage.setItem('arena-quiet','1'));
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.selectOption('#quality','lite');
    await page.selectOption('#format','flags');
    await page.fill('#nick','Scout');
    await page.getByRole('button',{name:'Campus Hunt'}).click();
    await page.waitForSelector('#ready:enabled');
    assert.equal(await page.textContent('#lobbyTitle'),'Campus Hunt');
    assert.equal(await page.locator('#seats > div').count(),8);
    assert.equal(await page.textContent('#seats .mine span'),'Scout (you)');
    assert.ok(await page.isHidden('#botCountField'));
    assert.equal(await page.inputValue('#skill'),'0');
    await page.selectOption('#skill','2');
    await page.click('#help');
    assert.match(await page.innerText('#guide'),/one life/i);
    assert.doesNotMatch(await page.innerText('#guide'),/respawn|team ping/i);
    await page.click('#guideClose');
    await page.click('#ready');
    await page.waitForSelector('#game[data-phase="play"]');
    assert.equal(await page.textContent('#objective'),'7 bots left');
    assert.ok(await page.isHidden('#ping'));
    await page.waitForFunction(()=>document.querySelector('#lobbyTitle').textContent==='Hunt over',null,{timeout:70000});
    assert.match(await page.textContent('#status'),/defeated 0 of 7/);
    assert.equal(await page.textContent('#ready'),'Hunt again');
    await page.click('#ready');
    await page.waitForSelector('#game[data-phase="play"]');
    assert.equal(await page.textContent('#hp'),'100');
    assert.equal(await page.textContent('#scoreB'),'7');
    await page.click('#menu');
    await page.click('#exit');
    assert.equal(await page.inputValue('#format'),'flags');
    await page.click('#practice');
    await page.waitForSelector('#ready:enabled');
    assert.ok(await page.isVisible('#botCountField'));
    assert.equal(await page.inputValue('#botCount'),'3');
    assert.match(await page.textContent('#status'),/flag/i);
    await page.click('#leave');
    assert.ok(await page.isVisible('#home'));
    assert.deepEqual(problems,[]);
  });
