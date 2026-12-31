'use strict';

// Run against dist/arena, using the same offline seven-bot match at each speed.
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const {chromium}=require('playwright-core');
const {createServer}=require('./serve-arena');
const quality=process.argv.includes('--auto')?'auto':'lite';

function instrument() {
  localStorage.setItem('arena-quiet','1');
  Object.defineProperty(document,'fullscreenEnabled',{value:false});
  let seed=48,last;
  Math.random=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
  const sample=window.measure={active:false,frames:[],work:[],reads:0,moves:0,sizes:[]};
  const raf=window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame=fn=>raf(t=>{
    if(!sample.active || fn.name!=='draw')return fn(t);
    if(last)sample.frames.push(t-last);
    last=t;
    const start=performance.now();
    fn(t);
    sample.work.push(performance.now()-start);
    const canvas=document.querySelector('#scene canvas');
    const size=canvas.width+'x'+canvas.height;
    if(size!==sample.sizes.at(-1))sample.sizes.push(size);
  });
  const bounds=Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect=function(){
    if(sample.active && this.id==='pad')sample.reads++;
    return bounds.call(this);
  };
  window.addEventListener('pointermove',()=>{if(sample.active)sample.moves++;},true);
}

function times(samples) {
  const sorted=samples.slice(3).sort((a,b)=>a-b);
  if(!sorted.length)throw Error('Too few frames. Check the local arena build.');
  const at=p=>+sorted[Math.floor(sorted.length*p)].toFixed(1);
  return {median:at(.5),p95:at(.95)};
}

async function run(browser,url,rate) {
  const page=await browser.newPage({viewport:{width:800,height:360},hasTouch:true,isMobile:true,deviceScaleFactor:2});
  const cdp=await page.context().newCDPSession(page);
  const send=(type,...touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
  async function center(selector,id) {
    const b=await page.locator(selector).boundingBox();
    return {x:b.x+b.width/2,y:b.y+b.height/2,id};
  }
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  await page.addInitScript(instrument);
  await page.goto(url);
  await page.selectOption('#quality',quality);
  await page.tap('#hunt');
  await page.tap('#ready:enabled');
  await page.locator('#game[data-phase=play]').waitFor();
  await cdp.send('Emulation.setCPUThrottlingRate',{rate});
  const left=await center('#pad',1),aim=await center('#aim',2),fire=await center('#fire',2);
  await send('touchStart',left);
  await send('touchStart',left,aim);
  await send('touchMove',left,fire);
  await page.evaluate(()=>{window.measure.active=true;});
  const start=performance.now();
  while(performance.now()-start<5250) {
    const s=(performance.now()-start)/1000;
    await send('touchMove',{...left,x:left.x+Math.sin(s*3)*17,y:left.y-27},
      {...fire,x:fire.x+Math.sin(s*2)*46,y:fire.y+Math.sin(s*4)*4});
    await delay(10);
  }
  await send('touchEnd');
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:1});
  const {frames,work,reads,moves,sizes,renderer,ammo,phase}=await page.evaluate(()=>{
    window.measure.active=false;
    return {...window.measure,renderer:document.querySelector('#bounce').hidden?'Lite':'3D',
      ammo:document.querySelector('#mag').textContent,phase:document.querySelector('#game').dataset.phase};
  });
  await page.close();
  if(errors.length)throw Error(errors.join('\n'));
  if(phase!=='play' || !moves || !(Number(ammo)<24))throw Error('Incomplete gesture or match');
  const fps=+(frames.length*1000/frames.reduce((a,b)=>a+b,0)).toFixed(1);
  console.log(JSON.stringify({quality,renderer,rate,fps,intervalMs:times(frames),drawMs:times(work),
    stickReads:reads,pointerMoves:moves,sizes,ammo}));
}

async function main() {
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  try {
    browser=await chromium.launch({
      executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
      chromiumSandbox:true,args:['--disable-renderer-backgrounding','--disable-background-timer-throttling']
    });
    for(const rate of [1,4,4])await run(browser,'http://127.0.0.1:'+server.address().port,rate);
  } finally {
    await browser?.close();
    server.close();
  }
}

main().catch(e=>{console.error(e);process.exitCode=1;});
