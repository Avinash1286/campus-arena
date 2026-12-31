'use strict';
// Measure live 6x tracking in the unbundled build, with no network or microphone.
// npm run bench:scope -- [auto|full|lite] [CPU slowdown] [build root] [--touch]
// Use an actual right click on desktop, then send repeatable mouse deltas.
// Interval and work pairs report the median and 95th percentile in ms.
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {resolve}=require('node:path');
const {chromium}=require('playwright-core');
const {createServer}=require('./serve-arena');
const [quality='auto',cpu='1',project='.']=process.argv.slice(2).filter(v=>v!=='--touch');
const touch=process.argv.includes('--touch');

async function track(page,url) {
  await page.addInitScript(()=>{
    localStorage.setItem('arena-quiet','1');
    localStorage.setItem('arena-loadout','3');
    Object.defineProperty(document,'fullscreenEnabled',{value:false});
    let seed=48;
    Math.random=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
  });
  await page.goto(url);
  await page.selectOption('#quality',quality);
  await page.evaluate(touch=>{
    const s=window.samples={frames:[],on:false};
    const game=document.querySelector('#game');
    const send=(name,x,y)=>game.dispatchEvent(new PointerEvent(name,
      {bubbles:true,pointerType:'touch',pointerId:122,button:0,clientX:x,clientY:y}));
    const raf=window.requestAnimationFrame.bind(window);
    let prevX=0,prevY=0;
    window.requestAnimationFrame=fn=>raf(t=>{
      if(!s.on || fn.name!=='draw')return fn(t);
      const a=(t-s.start)*.002;
      if(touch)send('pointermove',350+110*Math.sin(a),180+7*Math.sin(a*3));
      else {
        const x=Math.round(417*Math.sin(a)),y=Math.round(27*Math.sin(a*3));
        document.dispatchEvent(new MouseEvent('mousemove',{movementX:x-prevX,movementY:y-prevY,buttons:2}));
        prevX=x;prevY=y;
      }
      const start=performance.now();
      fn(t);
      const end=performance.now();
      s.frames.push({t,work:end-start,time:end,renderer:s.renderer,low:s.low,
        zoom:s.zoom,heading:s.heading,size:s.size});
    });
    s.begin=()=>{
      if(touch)send('pointerdown',350,180);
      s.start=performance.now();s.on=true;
    };
    s.stop=()=>{s.on=false;if(touch)send('pointerup',350,180);};
    for(const name of ['createRenderer','createMapView']) {
      const make=window[name];
      function hook(renderer,canvas) {
        const draw=renderer.draw;
        renderer.draw=(me,players,fx)=>{
          const start=performance.now();
          draw(me,players,fx);
          if(!s.on)return;
          s.renderer=performance.now()-start;
          s.low=fx.low;s.zoom=fx.zoom;s.heading=fx.view.yaw;
          s.size=canvas.width+'x'+canvas.height;
        };
        return renderer;
      }
      window[name]=(...args)=>{
        const view=make(...args);
        return view.then?view.then(o=>hook(o,args[0])):hook(view,args[0]);
      };
    }
  },touch);
  await page.click('#practice');
  await page.locator('#ready:enabled').waitFor({timeout:45000});
  await page.selectOption('#botCount','1');
  await page.click('#ready');
  await page.locator('#game[data-phase=play]').waitFor();
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:Number(cpu)});
  if(touch) await page.tap('#aim');
  else {
    await page.mouse.move(680,315);
    await page.mouse.down({button:'right'});
    await page.waitForFunction(()=>document.pointerLockElement===document.querySelector('#game'));
  }
  await page.waitForFunction(()=>Number(document.querySelector('#scopeMask').style.opacity)>.98);
  await page.evaluate(()=>window.samples.begin());
  await page.waitForTimeout(5200);
  const {frames,renderer}=await page.evaluate(()=>{
    samples.stop();
    return {frames:samples.frames,renderer:document.querySelector('#bounce').hidden?'lite':'3d'};
  });
  if(!touch)await page.mouse.up({button:'right'});
  if(frames.length<10 || frames.some(f=>f.zoom<5.98) || new Set(frames.map(f=>f.heading)).size<40)
    throw Error('Not tracking continuously through the 6x lens.');
  const stable=frames.filter(f=>f.t>frames[0].t+550);
  const elapsed=stable.at(-1).t-stable[0].t;
  function stats(a) {
    a.sort((x,y)=>x-y);
    const at=p=>+a[Math.floor((a.length-1)*p)].toFixed(2);
    return [at(.5),at(.95)];
  }
  console.log(JSON.stringify({quality,renderer,touch,cpu,frames:stable.length,
    fps:+(1000*(stable.length-1)/elapsed).toFixed(1),
    interval:stats(stable.slice(1).map((v,i)=>v.t-stable[i].t)),
    work:stats(stable.map(v=>v.work)),rendererMs:stats(stable.map(v=>v.renderer)),
    endAfterRaf:stats(stable.map(v=>v.time-v.t)),sizes:[...new Set(stable.map(v=>v.size))],
    low:stable.filter(f=>f.low).length}));
}

(async()=>{
  const server=createServer(resolve(project)).listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  try {
    browser=await chromium.launch({
      executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
      chromiumSandbox:true,args:['--enable-gpu','--mute-audio',...process.platform==='win32'?['--use-angle=d3d11']:[]]
    });
    const page=await browser.newPage({viewport:touch?{width:800,height:360}:{width:1366,height:640},
      deviceScaleFactor:touch?2:1,isMobile:touch,hasTouch:touch});
    page.on('pageerror',error=>{console.error(error.message);process.exitCode=1;});
    await track(page,'http://127.0.0.1:'+server.address().port);
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
