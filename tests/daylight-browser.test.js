'use strict';

// After build:arena, run node --test tests/daylight-browser.test.js.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright-core');
const {createServer}=require('../tools/serve-arena.js');

const presets={morning:'Morning',midday:'Midday',overcast:'Overcast',golden:'Golden hour',night:'Night'};
let server,browser;
before(async()=>{
  server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || process.env.CHROME ||
      ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync),
    chromiumSandbox:true,
    args:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']
  });
});
after(async()=>{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
});

async function open(t,width,height,mobile) {
  const page=await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  await page.addInitScript(()=>{
    localStorage.setItem('arena-quiet','1');
    Object.defineProperty(document,'fullscreenEnabled',{value:false});
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  return page;
}

async function checkPicker(page,id,expected) {
  const result=await page.locator('#'+id).evaluate(el=>{
    const box=el.getBoundingClientRect();
    const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
    return {
      options:Array.from(el.options,o=>[o.value,o.label]),
      selected:el.value,current:globalThis.ArenaDaylight?.current,
      visible:box.width>0 && box.height>0 && box.left>=0 && box.right<=innerWidth &&
        box.top>=0 && box.bottom<=innerHeight && el.contains(hit) && !el.disabled,
      labelled:!!(el.labels.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'))
    };
  });
  assert.deepEqual(result,{options:Object.entries(presets),selected:expected,current:expected,
    visible:true,labelled:true},id);
}

for (const [device,w,h,touch] of [['desktop',1280,720,false],['phone',568,320,true]]) {
  test(device+' can select, change and retain lighting from the launcher and Free roam',
    {timeout:60000},async t=>{
      const page=await open(t,w,h,touch);
      const activate=selector=>touch?page.tap(selector):page.click(selector);
      await checkPicker(page,'timeOfDay','midday');
      await page.selectOption('#timeOfDay','golden');
      await page.reload();
      await checkPicker(page,'timeOfDay','golden');
      await page.selectOption('#quality','lite');
      await activate('#roam');
      await activate('#menu');
      await checkPicker(page,'matchTimeOfDay','golden');
      if (!touch) {
        // The overlay traps Tab, so the new picker must be part of that cycle.
        for (let n=0;n<15 && !await page.locator('#matchTimeOfDay:focus').count();n++)
          await page.keyboard.press('Tab');
        assert.equal(await page.locator('#matchTimeOfDay:focus').count(),1);
      }
      await page.selectOption('#matchTimeOfDay','night');
      await activate('#exit');
      await checkPicker(page,'timeOfDay','night');
      await page.reload();
      await checkPicker(page,'timeOfDay','night');
    });
}

test('WebGL draws five distinct campus lighting presets from the same camera',
  {timeout:150000},async t=>{
    const page=await open(t,568,320,true);
    await page.selectOption('#quality','full');
    const samples=await page.evaluate(async modes=>{
      // As in webgl.test.js, capture pixels before the compositor discards
      // the drawing buffer. Pause the world so moving leaves cannot pass.
      const byId=id=>document.getElementById(id);
      const request=window.requestAnimationFrame;
      let draw;
      window.requestAnimationFrame=fn=>{draw=fn;return 1;};
      try {
        await byId('roam').onclick();
        const gl=byId('scene').querySelector('canvas')?.getContext('webgl2');
        if (!gl || !draw || byId('bounce').hidden) throw Error('Expected the WebGL 2 campus');
        const picker=byId('matchTimeOfDay'),now=performance.now();
        byId('menu').click();
        const frames=[],samples=[];
        for (const preset of modes) {
          picker.value=preset;
          picker.dispatchEvent(new Event('input',{bubbles:true}));
          picker.dispatchEvent(new Event('change',{bubbles:true}));
          draw(now);
          const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
          const pixels=new Uint8Array(w*h*4);
          gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          if (gl.isContextLost() || gl.getError()!==gl.NO_ERROR) throw Error('WebGL failed for '+preset);
          let luminance=0;
          for (let i=0;i<pixels.length;i+=4)
            luminance+=.2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];
          const differences=frames.map(previous=>{
            let changed=0;
            for (let i=0;i<pixels.length;i+=4) {
              const diff=Math.abs(previous[i]-pixels[i])+Math.abs(previous[i+1]-pixels[i+1])+
                Math.abs(previous[i+2]-pixels[i+2]);
              if (diff>12) changed++;
            }
            return changed/(w*h);
          });
          samples.push({preset,luminance:luminance/(w*h),colors:new Set(new Uint32Array(pixels.buffer)).size,differences});
          frames.push(pixels);
        }
        return samples;
      } finally {
        window.requestAnimationFrame=request;
        byId('exit').click();
      }
    },Object.keys(presets));
    t.diagnostic(JSON.stringify(samples));
    for (const {preset,colors,differences} of samples) {
      assert.ok(colors>1000,preset+' needs visible scene detail');
      assert.ok(differences.every(f=>f>.1),preset+' must differ from every earlier preset');
    }
    const light=name=>samples.find(s=>s.preset===name).luminance;
    assert.ok(light('night')<light('midday')*.85,'night must be appreciably darker than midday');
  });
