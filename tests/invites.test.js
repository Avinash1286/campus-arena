'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaRules=require('../src/arena/rules.js');

// Exercise the room UI without loading the map or opening a connection.
function invite(overrides={}) {
  const ui={},noop=()=>{},channel={open:noop,send:noop,close:noop};
  const element=()=>({children:[],dataset:{},style:{setProperty:noop},classList:{add:noop,remove:noop,toggle:noop},
    append(...nodes){this.children.push(...nodes);},add:noop,setAttribute:noop,blur:noop,focus:noop});
  const document={documentElement:element(),body:element(),createElement:element,getElementById:id=>ui[id]??=element()};
  runInNewContext(readFileSync(require.resolve('../src/arena/rooms.js'),'utf8'),{
    document,window:{addEventListener:noop},Option:class {},URL,URLSearchParams,clearTimeout,
    location:new URL('http://127.0.0.1/#join=ABCDEFGH'),history:{replaceState:noop},
    sessionStorage:{getItem:key=>key==='mode'?'collect':null,setItem:noop,removeItem:noop},
    ArenaRules,ArenaWire:require('../src/arena/wire.js'),ArenaNetwork:{socket:()=>channel},practiceChannel:()=>channel,
    arenaDisplay:()=>({enter:noop,leave:noop}),createArenaSound:()=>({unlock:noop}),createArenaLoadout:noop,
    createPlay:()=>({worldData:async()=>({}),init:()=>'Lite',update:noop,dispose:noop,hide:noop}),
    ...overrides
  });
  return {ui,channel};
}

test('joining overlaps the map request with the handshake and waits for admission to render',async()=>{
  const calls=[];
  const {ui,channel}=invite({createPlay:()=>({
    worldData:async()=>{calls.push('map');},
    init:async()=>{calls.push('graphics');return 'Lite';}
  })});
  channel.open=()=>calls.push('connect');
  ui.entry.onsubmit({preventDefault(){}});
  assert.deepEqual(calls,['map','connect']);
  await channel.receive({type:'welcome',code:'ABCDEFGH',id:0});
  assert.deepEqual(calls,['map','connect','graphics']);
});

test('an invite waits for the room mode and keeps the previous mode on Back',async()=>{
  const {ui,channel}=invite();
  assert.equal(ui.joinCode.value,'ABCDEFGH');
  assert.equal(ui.format.value,'');
  assert.doesNotMatch(ui.modeGuide.textContent,/Badge rush|First to/);
  ui.entry.onsubmit({preventDefault(){}});
  channel.receive({type:'error',message:'Room full'});
  assert.equal(ui.format.value,'');
  ui.changeMode.onclick();
  assert.equal(ui.format.value,'collect');
  ui.changeMode.onclick();
  ui.entry.onsubmit({preventDefault(){}});
  await channel.receive({type:'welcome',code:'ABCDEFGH',id:0});
  channel.receive({type:'state',mode:'posts',phase:'lobby',capacity:2,peers:[{name:'A'},{name:'B'}]});
  assert.equal(ui.format.value,'posts');
  assert.match(ui.modeGuide.textContent,/60 points/);
  assert.equal(ui.shareLink.value,'http://127.0.0.1/#join=ABCDEFGH');
  const peers=[{name:'A',loaded:true,ready:true},{name:'B'}];
  const players=[{score:0,points:30,team:0},{score:1,points:20,team:1}];
  channel.receive({type:'state',mode:'posts',phase:'end',capacity:2,peers,
    match:{mode:'posts',players,winner:0,teamScores:[60,40]}});
  assert.equal(ui.seats.children[0].children[1].textContent,'30 pts');
  assert.match(ui.status.textContent,/1 of 2 ready/);
  assert.equal(ui.ready.textContent,'Cancel ready');
});

test('ready practice bots keep their results and flag captures rank ahead of tags',async()=>{
  const {ui,channel}=invite();
  ui.practice.onclick();
  await channel.receive({type:'welcome',practice:true,id:0});
  const players=[{score:5,points:1,team:0},{score:0,points:3,team:1}];
  const peers=[{name:'A',loaded:true},{name:'B',ready:true}];
  channel.receive({type:'state',mode:'flags',phase:'end',capacity:2,peers,
    match:{mode:'flags',players,winner:1,teamScores:[1,3]}});
  const [first,second]=ui.seats.children;
  assert.equal(first.children[0].textContent,'B');
  assert.equal(first.children[1].textContent,'3 flags');
  assert.equal(second.children[1].textContent,'1 flag');
  assert.equal(ui.ready.textContent,'Rematch');
});

test('a practice warmup preserves a pending invite and the join screen',async()=>{
  const {ui,channel}=invite();
  ui.practice.onclick();
  await channel.receive({type:'welcome',practice:true,id:0});
  ui.leave.onclick();
  assert.equal(ui.joinCode.value,'ABCDEFGH');
  assert.equal(ui.codeField.hidden,false);
  assert.equal(ui.enterLabel.textContent,'Join match');
});

test('only an acknowledged load for this seat resets the reconnect budget',async()=>{
  let now=0,retry;
  const {ui,channel}=invite({ARENA_COLORS:[],Date:{now:()=>now},setTimeout(fn){retry=fn;}});
  const connect=async loaded=>{
    await channel.receive({type:'welcome',code:'ABCDEFGH',id:1,token:'token'});
    channel.receive({type:'state',mode:'solo',phase:'lobby',capacity:2,
      peers:[{name:'Other',loaded:true},{name:'Me',loaded}]});
  };
  ui.entry.onsubmit({preventDefault(){}});
  await connect(true);
  channel.lost();
  now=18000;retry();await connect(true);
  now=20000;channel.lost();
  assert.equal(ui.error.hidden,true,'the last successful load reset the budget');
  now=30000;retry();await connect(false);channel.lost();
  assert.equal(ui.error.hidden,true);
  now=40000;retry();await connect(false);channel.lost();
  assert.match(ui.error.textContent,/Connection lost/);
  assert.equal(ui.joinCode.value,'ABCDEFGH');
  assert.equal(ui.enter.disabled,false);
});

test('a lost rejoin survives reload only for the same pending seat',async()=>{
  const source=readFileSync(require.resolve('../src/arena/network.js'),'utf8');
  const storage=new Map(),code='ABCDEFGH',token=crypto.randomUUID();
  const sessionStorage={getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value),
    removeItem:key=>storage.delete(key)};
  async function reload(seat,action='drop') {
    let request;
    const channel=runInNewContext(source+';ArenaNetwork.edge()',{
      sessionStorage,crypto,performance,AbortSignal,ArenaWire:require('../src/arena/wire.js'),
      setTimeout(){},clearTimeout(){},
      async fetch(url,options) {
        request=JSON.parse(options.body).messages[0];
        if(action!=='welcome') throw Error('lost response');
        return Response.json({messages:[{type:'welcome',code:seat.code,token:crypto.randomUUID()}]});
      }
    });
    await new Promise(resolve=>{
      channel.receive=channel.lost=()=>{channel.close(action==='leave');resolve();};
      channel.open({type:'enter',...seat});
    });
    return request.rejoinId;
  }
  const seat={code,token},id=await reload(seat);
  assert.ok(id);
  assert.notEqual(await reload({code:'ABCD2345',token},'leave'),id);
  assert.equal(await reload(seat,'welcome'),id);
  assert.equal(storage.size,0);
  const fresh=await reload(seat);
  assert.notEqual(fresh,id);
  assert.notEqual(await reload({code,token:crypto.randomUUID()},'leave'),fresh);
  assert.equal(storage.size,0);
});
