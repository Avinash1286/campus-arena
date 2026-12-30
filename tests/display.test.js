'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const {setImmediate:flush}=require('node:timers/promises');
const source=readFileSync(require.resolve('../src/arena/display.js'),'utf8');

// Fullscreen promises and change events deliberately run separately. Chrome
// can deliver the event after the lock resolves. Older WebKit has no promise.
function device({width=844,height=390,coarse=true,api='standard',mode='browser',ios=false}={}) {
  const calls=[],ui={},page={},media=new Map();
  const emit=(target,name)=>target.dispatchEvent(new Event(name));
  const document=Object.assign(new EventTarget(),{
    documentElement:page,body:{classList:{toggle(name,value){ui[name]=value;}}},
    getElementById:id=>ui[id]??=Object.assign(new EventTarget(),{hidden:id==='rotate',inert:false})
  });
  document.getElementById('rotate');
  document.getElementById('guide').close=function(){this.open=false;};
  const matchMedia=query=>{
    if (!media.has(query)) media.set(query,Object.assign(new EventTarget(),{
      matches:query==='(any-pointer: coarse)' ? coarse : query==='(display-mode: '+mode+')'
    }));
    return media.get(query);
  };
  const orientation=Object.assign(new EventTarget(),{
    async lock(type){calls.push(type);},unlock(){calls.push('unlock');}
  });
  const window=Object.assign(new EventTarget(),{
    visualViewport:Object.assign(new EventTarget(),{width,height}),innerWidth:width,innerHeight:height,
    screen:{orientation,width,height},document,navigator:{standalone:ios},matchMedia
  });
  window.window=window;
  const webkit=api==='webkit',key=webkit?'webkitFullscreenElement':'fullscreenElement';
  function change(element) {
    document[key]=element;
    emit(document,webkit?'webkitfullscreenchange':'fullscreenchange');
  }
  if (api!=='none') {
    document[webkit?'webkitFullscreenEnabled':'fullscreenEnabled']=true;
    if (webkit) page.webkitRequestFullscreen=()=>{calls.push('request');};
    else page.requestFullscreen=async function(options){
      assert.equal(this,page);
      assert.equal(options.navigationUI,'hide');
      calls.push('request');document[key]=page;
    };
    document[webkit?'webkitExitFullscreen':'exitFullscreen']=function(){
      calls.push('exit');change(null);
    };
  }
  function resize(w,h,target=window,name='resize') {
    window.innerWidth=w;window.innerHeight=h;
    Object.assign(window.screen,{width:w,height:h});
    Object.assign(window.visualViewport,{width:w,height:h});
    emit(target,name);
  }
  const setup=runInNewContext(source+'\narenaDisplay',window);
  const display=setup(()=>calls.push('clear'),()=>display.leave());
  return {window,document,page,orientation,matchMedia,display,ui,calls,emit,resize,change};
}

test('phones require landscape even without fullscreen or orientation lock',()=>{
  const {window,display,ui,calls,resize,emit}=device({width:390,height:844,api:'none'});
  window.screen.orientation=undefined;
  assert.equal(ui.rotate.hidden,false);
  assert.equal(ui.expand.hidden,true);
  assert.equal(ui.rotateLeave.hidden,true);
  for(const id of ['game','header','main','footer'])assert.equal(ui[id].inert,true);
  // A keyboard or pinch zoom can shrink the visual viewport alone.
  window.visualViewport.height=300;emit(window.visualViewport,'resize');
  assert.equal(ui.rotate.hidden,false);
  resize(844,390,window.visualViewport);
  assert.equal(ui.rotate.hidden,true);
  display.enter();
  assert.equal(ui.fullscreen.hidden,true);
  ui.guide.open=true;
  resize(390,844,window,'orientationchange');
  assert.equal(ui.guide.open,false);
  assert.equal(ui.rotating,true);
  assert.equal(ui.rotateLeave.hidden,false);
  assert.match(ui.rotateTitle.textContent,/Rotate/);
  emit(window,'resize');
  ui.rotateLeave.onclick();
  assert.equal(ui.rotateLeave.hidden,true);
  resize(844,390);
  assert.equal(ui.rotating,false);
  for(const id of ['game','header','main','footer'])assert.equal(ui[id].inert,false);
  assert.deepEqual(calls,['clear','clear','clear','clear']);
});

test('a rejected request allows play and only an explicit fullscreen retry asks again',async()=>{
  const {display,page,ui,window,document,calls,resize,emit}=device();
  const accept=page.requestFullscreen;
  page.requestFullscreen=async()=>{calls.push('denied');throw Error('NotAllowedError');};
  display.enter();await flush();
  assert.equal(ui.rotate.hidden,true);
  assert.equal(ui.fullscreen.hidden,false);
  resize(390,844);
  assert.equal(ui.expand.hidden,true);
  resize(844,390);
  emit(document,'visibilitychange');emit(window,'resize');
  display.enter();emit(ui.resume,'click');await flush();
  assert.equal(calls.filter(c=>c==='denied').length,1);
  page.requestFullscreen=accept;
  ui.fullscreen.onclick();await flush();
  assert.equal(ui.fullscreen.hidden,true);
  assert.equal(document.fullscreenElement,page);
  display.leave();
  assert.equal(document.fullscreenElement,null);
});

test('manual exit clears input, waits for a tap and never exits someone else’s fullscreen',async()=>{
  const {display,ui,window,document,page,calls,emit,change}=device();
  display.enter();await flush();
  change(page);
  assert.equal(ui.rotate.hidden,true);
  change(null);
  assert.equal(ui.rotate.hidden,false);
  assert.match(ui.rotateTitle.textContent,/fullscreen/);
  assert.equal(ui.game.inert,true);
  assert.equal(ui.rotateLeave.hidden,false);
  emit(window,'resize');emit(document,'visibilitychange');emit(window,'orientationchange');
  assert.equal(calls.filter(c=>c==='request').length,1);
  ui.expand.onclick();await flush();
  assert.equal(ui.game.inert,false);
  change(null);
  const other={};change(other);
  display.leave();
  assert.equal(document.fullscreenElement,other);
  assert.equal(calls.includes('exit'),false);
});

test('a late fullscreenchange preserves the lock and leaving releases both permissions once',async()=>{
  const {display,calls,page,change}=device();
  display.enter();await flush();
  change(page);
  display.enter();await flush();
  display.leave();display.leave();
  assert.deepEqual(calls,['request','landscape','unlock','exit']);
});

test('leaving before fullscreen resolves cannot lock the home page',async()=>{
  const {display,page,document,calls,ui}=device();
  const permission=Promise.withResolvers();
  page.requestFullscreen=async()=>{
    calls.push('request');await permission.promise;document.fullscreenElement=page;
  };
  display.enter();display.enter();
  display.leave();
  permission.resolve();await flush();
  assert.deepEqual(calls,['request','exit']);
  assert.equal(ui.rotate.hidden,true);
  assert.equal(document.fullscreenElement,null);
});

test('leaving with a lock pending also cancels that lock',async()=>{
  const {display,orientation,calls}=device();
  const permission=Promise.withResolvers();
  orientation.lock=type=>{calls.push(type);return permission.promise;};
  display.enter();await flush();
  display.leave();
  permission.resolve();await flush();
  assert.deepEqual(calls,['request','landscape','unlock','exit']);
});

test('legacy WebKit can deny or grant fullscreen asynchronously without a promise',async()=>{
  const {display,document,page,change,calls,ui,emit}=device({api:'webkit'});
  display.enter();await flush();
  emit(document,'webkitfullscreenerror');
  assert.equal(ui.rotate.hidden,true);
  assert.equal(ui.fullscreen.hidden,false);
  ui.fullscreen.onclick();await flush();
  change(page);await flush();
  assert.equal(ui.fullscreen.hidden,true);
  display.leave();
  assert.equal(document.webkitFullscreenElement,null);
  assert.deepEqual(calls,['request','request','landscape','unlock','exit']);
});

test('installed web apps skip fullscreen and tolerate refused orientation locks',async()=>{
  for(const opts of [{mode:'standalone'},{mode:'fullscreen'},{ios:true}]) {
    const {display,calls,ui,resize,orientation}=device(opts);
    orientation.lock=async type=>{calls.push(type);throw Error('NotSupportedError');};
    display.enter();await flush();
    assert.equal(ui.fullscreen.hidden,true);
    resize(390,844);
    assert.equal(ui.rotate.hidden,false);
    assert.equal(ui.expand.hidden,true);
    resize(844,390);
    assert.equal(ui.rotate.hidden,true);
    display.leave();
    assert.deepEqual(calls,['landscape','clear','clear']);
  }
});

test('tablets and mouse windows stay unrestricted, a folded phone rechecks on rotation',()=>{
  const fine=device({coarse:false,width:375,height:760});
  fine.display.enter();
  assert.equal(fine.ui.rotate.hidden,true);
  assert.deepEqual(fine.calls,[]);
  const {display,calls,ui,resize,orientation}=device({width:768,height:1024});
  display.enter();
  assert.deepEqual(calls,[]);
  assert.equal(ui.rotate.hidden,true);
  resize(360,812,orientation,'change');
  assert.match(ui.rotateTitle.textContent,/Rotate/);
  assert.equal(ui.game.inert,true);
  resize(812,360);
  assert.match(ui.rotateTitle.textContent,/fullscreen/);
  resize(768,1024);
  assert.equal(ui.rotate.hidden,true);
  assert.deepEqual(calls,['clear','clear']);
});

test('tablet browser chrome and a software keyboard do not trigger phone fullscreen',()=>{
  const {window,display,calls,ui,emit}=device({width:1024,height:680});
  window.innerHeight=576;emit(window,'resize');
  display.enter();
  window.innerHeight=313;emit(window,'resize');
  assert.equal(ui.rotate.hidden,true);
  assert.equal(ui.fullscreen.hidden,true);
  assert.deepEqual(calls,[]);
});

test('delayed errors from a previous request cannot cancel an explicit retry',async()=>{
  const {display,document,page,calls,ui,emit}=device();
  page.requestFullscreen=async()=>{throw Error('NotAllowedError');};
  display.enter();await flush();
  const permission=Promise.withResolvers();
  page.requestFullscreen=async()=>{await permission.promise;document.fullscreenElement=page;};
  ui.fullscreen.onclick();
  emit(document,'fullscreenerror');
  permission.resolve();await flush();
  display.leave();
  assert.deepEqual(calls,['landscape','unlock','exit']);
  assert.equal(document.fullscreenElement,null);
});

test('a display-mode change and a pre-existing fullscreen session belong to the user',async()=>{
  const {display,ui,matchMedia,emit,change,calls,page}=device({mode:'fullscreen'});
  display.enter();await flush();
  const fullscreen=matchMedia('(display-mode: fullscreen)');
  fullscreen.matches=false;emit(fullscreen,'change');
  assert.equal(ui.game.inert,true);
  change(page);
  assert.equal(ui.game.inert,false);
  display.leave();
  assert.equal(calls.includes('exit'),false);
});

test('a page that cannot request fullscreen never shows an unusable retry button',()=>{
  const {display,ui,page,resize}=device();
  delete page.requestFullscreen;
  display.enter();
  assert.equal(ui.fullscreen.hidden,true);
  assert.equal(ui.rotate.hidden,true);
  resize(390,844);
  assert.equal(ui.expand.hidden,true);
  assert.equal(ui.rotateLeave.hidden,false);
});

test('an aborted orientation lock cannot clear a later room’s lock',async()=>{
  const {display,calls,orientation}=device();
  const permission=Promise.withResolvers(),lock=orientation.lock;
  orientation.lock=type=>{calls.push(type);return permission.promise;};
  display.enter();await flush();
  display.leave();
  orientation.lock=lock;
  display.enter();await flush();
  permission.reject(Error('AbortError'));await flush();
  display.leave();
  const round=['request','landscape','unlock','exit'];
  assert.deepEqual(calls,[...round,...round]);
});

test('disabled fullscreen stays disabled even when the browser exposes a legacy alias',()=>{
  const {display,document,page,ui,calls}=device();
  document.fullscreenEnabled=false;
  document.webkitFullscreenEnabled=true;
  page.webkitRequestFullscreen=()=>calls.push('request');
  display.enter();
  assert.equal(ui.fullscreen.hidden,true);
  assert.equal(ui.game.inert,false);
  assert.deepEqual(calls,['landscape']);
});

test('a denied portrait attempt waits for rotation, a new room can request again',async()=>{
  const {display,page,calls,resize,ui}=device({width:390,height:844});
  const allow=page.requestFullscreen;
  page.requestFullscreen=()=>{calls.push('denied');throw Error('SecurityError');};
  ui.expand.onclick();
  assert.equal(ui.rotate.hidden,false);
  assert.equal(ui.expand.hidden,true);
  resize(844,390);
  display.enter();await flush();
  assert.equal(ui.game.inert,false);
  display.leave();
  page.requestFullscreen=allow;
  display.enter();await flush();
  display.leave();
  assert.deepEqual(calls,['clear','denied','clear','request','landscape','unlock','exit']);
});

test('leaving user-owned fullscreen allows the next tap to regain the orientation lock',async()=>{
  const {display,ui,page,change,calls}=device();
  change(page);
  display.enter();await flush();
  change(null);
  assert.equal(ui.game.inert,true);
  ui.expand.onclick();await flush();
  display.leave();
  assert.deepEqual(calls,['landscape','unlock','clear','request','clear','landscape','unlock','exit']);
});

test('the return prompt keeps Leave room available until a retry succeeds or fails',async()=>{
  const {display,ui,page,change,calls}=device();
  display.enter();await flush();
  change(null);
  const permission=Promise.withResolvers();
  page.requestFullscreen=()=>{calls.push('retry');return permission.promise;};
  ui.expand.onclick();
  assert.equal(ui.game.inert,true);
  assert.equal(ui.rotateLeave.hidden,false);
  assert.equal(ui.expand.disabled,true);
  ui.expand.onclick();
  permission.reject(Error('NotAllowedError'));await flush();
  assert.equal(ui.game.inert,false);
  assert.equal(ui.fullscreen.hidden,false);
  assert.equal(calls.filter(c=>c==='retry').length,1);
});
