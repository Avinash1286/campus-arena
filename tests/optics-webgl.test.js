'use strict';

// Optional after build:arena. Run node --test tests/optics-webgl.test.js
// with CHROMIUM set to a Chromium executable if it isn't in /usr/bin.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright-core');
const {createServer}=require('../tools/serve-arena.js');

test('Lynx centres the 6× view and Swift keeps the image inside its square sight', {timeout:90000}, async t=>{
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
  const page=await browser.newPage({viewport:{width:384,height:216},hasTouch:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.text().includes('Using Lite graphics'))errors.push(m.text());});
  await page.addInitScript(()=>{
    localStorage.setItem('arena-quiet','1');
    localStorage.setItem('arena-loadout','3');
    Object.defineProperty(document,'fullscreenEnabled',{value:false});
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.evaluate(()=>{
    // Reuse the same scene and light for an independent full-frame 6×
    // reference. Hide only the local view model in that reference frame.
    const create=window.createRenderer;
    window.createRenderer=async(...args)=>{
      const renderer=await create(...args),draw=renderer.draw;
      renderer.draw=(me,players,fx)=>{
        window.reference=()=>draw({...me,respawn:1},players,{...fx,optic:null,zoom:6});
        draw(me,players,fx);
      };
      return renderer;
    };
  });
  await page.selectOption('#quality','full');
  await page.locator('#practice').evaluate(button=>button.click());
  await page.waitForSelector('#ready:enabled',{state:'attached',timeout:45000});
  assert.deepEqual(errors,[]);
  assert.match(await page.textContent('#roomMode'),/3D/);
  await page.selectOption('#botCount','1');

  const result=await page.evaluate(()=>{
    const byId=id=>document.getElementById(id);
    const gl=document.querySelector('#scene canvas').getContext('webgl2');
    function check(stage) {
      const code=gl.getError();
      if(code!==gl.NO_ERROR || gl.isContextLost())throw Error(stage+' WebGL error '+code);
    }
    check('setup');
    // Fix the two players on the court during countdown. The play loop still
    // selects the optic pose, lens magnification and peripheral projection.
    const create=ArenaPrediction.create,request=window.requestAnimationFrame;
    let me,draw;
    ArenaPrediction.create=(world,...args)=>{
      const model=create(world,...args);
      const players=ArenaGame.createDuel(world,null,[0,1],'solo',[3]).peek();
      me=players[0];me.pitch=-.05;
      model.sample=()=>({me,players});
      return model;
    };
    window.requestAnimationFrame=fn=>{draw=fn;return 1;};
    // Each campus pass draws instanced foliage. A magnified copy of the
    // screen would not submit the scene to a second framebuffer.
    const instanced=gl.drawArraysInstanced,arrays=gl.drawArrays,passes=[],masks=[];
    gl.drawArraysInstanced=function(...args) {
      passes.at(-1).push(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)?'offscreen':'screen');
      return instanced.apply(gl,args);
    };
    function readPixels() {
      const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight,pixels=new Uint8Array(w*h*4);
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      check('frame '+passes.length);
      return pixels;
    }
    function frame(reference=false) {
      passes.push([]);
      if(reference) window.reference();
      else {
        draw(1240);
        masks.push(Number(byId('scopeMask').style.opacity));
      }
      return readPixels();
    }
    try {
      byId('ready').click();
      const hip=frame();
      for(let i=0;i<7;i++)ArenaGame.stepWeapon(me,{aim:true});
      const scoped=frame(),reference=frame(true);
      for(let i=0;i<6;i++)ArenaGame.stepWeapon(me,{aim:false});
      const released=frame(),w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
      // The smaller Swift pass reuses the Lynx texture. Capture this same
      // frame just before the lens triangle so the housing stays identical.
      ArenaGame.stepWeapon(me,{weapon:1});
      for(let i=me.equip+7;i>0;i--)ArenaGame.stepWeapon(me,{aim:true});
      let bare;
      gl.drawArrays=function(mode,first,count) {
        if(mode===gl.TRIANGLES && count===3 && !gl.isEnabled(gl.DEPTH_TEST))bare=readPixels();
        return arrays.call(gl,mode,first,count);
      };
      const swift=frame();
      if(!bare)throw Error('Missing Swift lens composite');
      const offsets=[0,-4,4,-4*w,4*w],errors=offsets.map(()=>0);
      let centre=0,unzoomed=0,outer=0,stable=0,detail=0,drift=0;
      let corners=0,filled=0,leaks=0;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++) {
        const dx=x+.5-w/2,dy=y+.5-h/2,i=4*(y*w+x);
        // The central green channel has minimal tint. Compare the same
        // pixels and four shifted alternatives away from the lens rim.
        if(Math.hypot(dx,dy)<h*.23) {
          centre++;
          for(const [k,d] of offsets.entries())errors[k]+=Math.abs(scoped[i+1]-reference[i+1+4*d]);
          unzoomed+=Math.abs(scoped[i+1]-hip[i+1]);
        }
        // Sample both outer edges above the moving gun and hands.
        if(Math.abs(dx)>h*.65 && dy>0) {
          outer++;
          if(Math.abs(scoped[i+1]-hip[i+1])<=3)stable++;
          if(Math.abs(reference[i+1]-hip[i+1])>15)detail++;
        }
        if(Math.abs(hip[i]-released[i])+Math.abs(hip[i+1]-released[i+1])+Math.abs(hip[i+2]-released[i+2])>3)drift++;
        // The rear glass extends .145 frame heights from centre. These
        // four patches sit inside its rounded square but outside a circle.
        const edge=Math.max(Math.abs(dx),Math.abs(dy));
        const changed=Math.abs(bare[i]-swift[i])+Math.abs(bare[i+1]-swift[i+1])+Math.abs(bare[i+2]-swift[i+2])>3;
        if(edge<h*.128 && Math.min(Math.abs(dx),Math.abs(dy))>h*.112) {
          corners++;
          if(changed)filled++;
        }
        if(edge>h*.16 && changed)leaks++;
      }
      return {passes,masks,centre,errors:errors.map(v=>v/centre),unzoomed:unzoomed/centre,outer,stable,detail,drift,total:w*h,
        corners,filled,leaks};
    } finally {
      gl.drawArrays=arrays;
      gl.drawArraysInstanced=instanced;
      window.requestAnimationFrame=request;
      ArenaPrediction.create=create;
      byId('exit').click();
      check('dispose');
    }
  });
  assert.deepEqual(errors,[]);
  t.diagnostic(JSON.stringify(result));
  const {passes,masks,centre,errors:[match,...shifted],unzoomed,outer,stable,detail,drift,total}=result;
  assert.deepEqual(passes,[['screen'],['screen','offscreen'],['screen'],['screen'],['screen','offscreen']]);
  assert.deepEqual(masks,[0,1,0,0]);
  assert.ok(centre>3000 && match<8 && match<unzoomed*.4,'the lens should match the 6× reference');
  assert.ok(shifted.every(e=>e>match*1.5),'the optic should stay centred on the aim ray');
  assert.ok(outer>5000 && detail>outer*.25,'the periphery must have visible detail at this angle');
  assert.ok(stable>outer*.98,'the scene around the glass should remain at 1×');
  assert.ok(drift<total*.001,'releasing aim should restore the original image');
  assert.ok(result.filled>result.corners*.25,'the Swift image should reach the square corners');
  assert.equal(result.leaks,0,'Swift should not composite stale lens pixels outside the housing');
});
