'use strict';

// Optional after npm run build:arena. Run node --test tests/webgl.test.js
// with CHROMIUM set to a Chromium executable if it isn't in /usr/bin.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright-core');
const {createServer}=require('../tools/serve-arena.js');

test('WebGL 2 draws hands and the shoulder view, and G restores bounced light', {timeout:90000}, async t=>{
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  t.after(async()=>{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  });
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    chromiumSandbox:true,headless:true,
    args:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader','--js-flags=--random-seed=731']
  });
  // Use the smaller touch-device shadow maps and a single bot to keep the
  // software GPU run short. Force 3D because Auto selects Lite on SwiftShader.
  const page=await browser.newPage({viewport:{width:384,height:216},hasTouch:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.text().includes('Using Lite graphics'))errors.push(m.text());});
  await page.addInitScript(()=>{
    localStorage.setItem('arena-quiet','1');
    Object.defineProperty(document,'fullscreenEnabled',{value:false});
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.selectOption('#quality','full');
  await page.locator('#practice').evaluate(button=>button.click());
  await page.waitForSelector('#ready:enabled',{state:'attached',timeout:45000});
  assert.deepEqual(errors,[]);
  assert.match(await page.textContent('#roomMode'),/3D/);
  await page.selectOption('#botCount','1');

  const result=await page.evaluate(()=>{
    const byId=id=>document.getElementById(id);
    const gl=document.querySelector('#scene canvas').getContext('webgl2');
    if(!gl || byId('bounce').hidden)throw Error('Expected the WebGL 2 renderer');
    function check(stage) {
      const code=gl.getError();
      if(code!==gl.NO_ERROR || gl.isContextLost())throw Error(stage+' WebGL error '+code);
    }
    check('setup');
    // Run the real play loop synchronously during the fixed practice countdown.
    // Read before yielding to the compositor, which discards the drawing buffer.
    let draw;
    const request=window.requestAnimationFrame;
    window.requestAnimationFrame=fn=>{draw=fn;return 1;};
    const states=[];
    function frame(code) {
      if(code)for(const type of ['keydown','keyup'])window.dispatchEvent(new KeyboardEvent(type,{code}));
      draw(1240);
      const pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
      gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      check('frame '+states.length);
      states.push([byId('view').textContent,byId('bounce').getAttribute('aria-pressed'),byId('bounceValue').textContent]);
      return pixels;
    }
    // Move just the local hands or body out of view for a control frame.
    // Copy matrices because the gun and the gripping hand share a transform.
    function without(method,part) {
      const solve=ArenaPose[method];
      ArenaPose[method]=(p,fx,i)=>{
        const rig=solve(p,fx,i);
        if(method==='first' || i===fx.id)rig[part]=rig[part].map(m=>{
          const hidden=m.slice();hidden[12]+=2000;return hidden;
        });
        return rig;
      };
      try {return frame();} finally {ArenaPose[method]=solve;}
    }
    try {
      // This real starting lane has a hedge behind the player. A camera
      // checked only at eye height would hide the entire torso from view.
      const originalSeed=ArenaGame.seedFor;
      ArenaGame.seedFor=()=>157;
      byId('ready').click();
      ArenaGame.seedFor=originalSeed;
      const on=frame(),off=frame('KeyG'),back=frame('KeyG');
      const noHands=without('first','hands'),third=frame('KeyV'),noBody=without('character','body');
      const total=on.length/4;
      const energy=(a,i)=>a[i]+a[i+1]+a[i+2];
      const difference=(a,b,i)=>Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);
      let lit=0,drift=0,hands=0,litHands=0,body=0,moved=0;
      for(let i=0;i<on.length;i+=4) {
        const gain=energy(on,i)-energy(off,i);
        if(gain>=3)lit++;
        if(difference(on,back,i)>3)drift++;
        if(difference(on,noHands,i)>30) {
          hands++;
          if(gain>=2)litHands++;
        }
        // Skip the bottom sixth, where the body's shadow falls on the ground.
        if(i>third.length/6 && difference(third,noBody,i)>30)body++;
        if(difference(third,on,i)>30)moved++;
      }
      return {states,total,lit,drift,hands,litHands,body,moved,
        colors:[on,off,third].map(a=>new Set(new Uint32Array(a.buffer)).size)};
    } finally {
      window.requestAnimationFrame=request;
      byId('exit').click();
      check('dispose');
    }
  });
  assert.deepEqual(errors,[]);
  const {states,total,lit,drift,hands,litHands,body,moved,colors}=result;
  const on=['1P','true','On'],third=['3P','true','On'];
  assert.deepEqual(states,[on,['1P','false','Off'],on,on,third,third]);
  t.diagnostic(JSON.stringify({total,lit,drift,hands,litHands,body,moved,colors}));
  assert.ok(colors.every(n=>n>1000),'each view needs a detailed scene');
  assert.ok(lit>total*.1,'enabling indirect light should brighten the campus');
  assert.ok(drift<total*.001,'re-enabling indirect light should restore the same scene');
  assert.ok(hands>total*.002,'first-person hands should contribute visible pixels');
  assert.ok(litHands>hands*.05,'hand shading should respond to G');
  assert.ok(moved>total*.2,'V should move the camera');
  assert.ok(body>total*.005,'the local body should be visible in third person');
});

test('Free roam renders a moving unarmed body in the WebGL campus and a clear first-person view',
  {timeout:150000},async t=>{
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  t.after(async()=>{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  });
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    chromiumSandbox:true,headless:true,
    args:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']
  });
  const capture=process.env.ARENA_CAPTURES;
  const page=await browser.newPage({viewport:capture?{width:896,height:504}:{width:448,height:252},hasTouch:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.text().includes('Using Lite graphics'))errors.push(m.text());});
  await page.addInitScript(()=>{
    localStorage.setItem('arena-quiet','1');
    Object.defineProperty(document,'fullscreenEnabled',{value:false});
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.selectOption('#quality','full');
  const result=await page.evaluate(async capture=>{
    const byId=id=>document.getElementById(id);
    const request=window.requestAnimationFrame;
    let draw;
    window.requestAnimationFrame=fn=>{draw=fn;return 1;};
    try {
      await byId('roam').onclick();
      const canvas=byId('scene').querySelector('canvas');
      const gl=canvas?.getContext('webgl2');
      if (!gl || byId('bounce').hidden || !draw) throw Error('Expected the WebGL 2 campus');
      const solve=ArenaPose.character,first=ArenaPose.first;
      let invisible=false,body=0,guns=0,hands=0,x=0,z=0;
      ArenaPose.character=(p,fx,i)=>{
        const rig=solve(p,fx,i);
        if(!fx.roam || fx.actors.length!==8 || fx.actors[0].npc ||
          !fx.actors.slice(1).every(a=>a.npc) || !!p.npc!==(i!==0))
          throw Error('Expected one explorer and seven unarmed locals');
        if (rig.gun.length || rig.tip || fx.optic) guns++;
        if(i!==0)return rig;
        x=p.x;z=p.z;
        if(invisible) for (const m of [...rig.body,...rig.hands]) m[12]+=2000;
        return rig;
      };
      ArenaPose.first=(...args)=>{hands++;return first(...args);};
      let time=performance.now();
      function frame(ms=0) {
        draw(time+=ms);
        const pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
        gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        if (gl.getError()!==gl.NO_ERROR || gl.isContextLost()) throw Error('WebGL draw failed');
        return pixels;
      }
      const visible=frame(),origin=[x,z];
      const png=capture?canvas.toDataURL():'';
      invisible=true;
      const empty=frame();
      invisible=false;
      let minY=Infinity,maxY=0;
      for (let i=0;i<visible.length;i+=4) {
        // A missing body must change pixels along the centreline, where the
        // player stands. Exclude the long cast shadow on the pavement.
        const u=(i/4%canvas.width)/canvas.width,v=1-Math.floor(i/4/canvas.width)/canvas.height;
        if (Math.abs(u-.5)>.06 || v<.48 || v>.91) continue;
        if (Math.abs(visible[i]-empty[i])+Math.abs(visible[i+1]-empty[i+1])+Math.abs(visible[i+2]-empty[i+2])>30) {
          body++;minY=Math.min(minY,v);maxY=Math.max(maxY,v);
        }
      }
      const key=(code,down)=>window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code}));
      key('KeyW',true);key('KeyF',true);key('KeyT',true);
      frame(100);frame(100);
      const travelled=Math.hypot(x-origin[0],z-origin[1]);
      key('KeyW',false);key('KeyV',true);key('KeyV',false);
      const fp=frame(34);
      return {png,body:body/(visible.length/4),minY,maxY,guns,hands,travelled,
        view:byId('view').textContent,colors:new Set(new Uint32Array(fp.buffer)).size};
    } finally {
      window.requestAnimationFrame=request;
      byId('exit').click();
    }
  },!!capture);
  if (capture) {
    const fs=require('node:fs');
    fs.mkdirSync(capture,{recursive:true});
    fs.writeFileSync(require('node:path').join(capture,'explore-3d.png'),Buffer.from(result.png.split(',')[1],'base64'));
  }
  delete result.png;
  t.diagnostic(JSON.stringify(result));
  assert.deepEqual(errors,[]);
  assert.ok(result.body>.005 && result.maxY-result.minY>.21);
  assert.equal(result.guns,0);
  assert.equal(result.hands,0);
  assert.ok(result.travelled>1);
  assert.equal(result.view,'1P');
  assert.ok(result.colors>1000);
});
