'use strict';

const {test}=require('node:test');
const {shot:aimAt,chase}=require('./pursuit');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const {Room,TICK_RATE,VERSION,wire}=require('../server/rooms');
const {WEAPONS}=require('../server/duel');
const world=require('../dist/arena/world.json');

// Exercise the Worker with its real SQL and the Node room with a mock peer.
// Both use the same clock and the compact packets that reach the game.
async function hosted(t) {
  const {default:worker}=await import('../server/cloud-worker.js');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for (const {tag} of require('../drizzle/meta/_journal.json').entries)
    db.exec(readFileSync(path.join(__dirname,'../drizzle',tag+'.sql'),'utf8'));
  const DB={prepare(sql) {
    const q=db.prepare(sql);
    return {bind:(...args)=>({first:()=>q.get(...args),run:()=>({meta:q.run(...args)})})};
  }};
  return async ({code,token},messages)=>{
    const response=await worker.fetch(new Request('https://example.test/api/duel',{
      method:'POST',body:JSON.stringify({code,token,messages})
    }),{DB});
    assert.equal(response.status,200);
    const replies=(await response.json()).messages;
    if (messages[0]?.type==='leave') return assert.deepEqual(replies,[]);
    assert.equal(replies.at(-1).type,'state',replies.at(-1).message);
    return {welcome:replies[0],state:wire.expand(replies.at(-1))};
  };
}

async function lobby(t,backend,capacity,mode='solo') {
  const start=1_750_000_000_000,peers=[];
  let now=start,tick=0;
  t.mock.method(Date,'now',()=>now);
  const post=backend==='Worker'?await hosted(t):null;
  const room=post?null:new Room('ABCDEFGH',world,start,capacity,mode);
  const state=()=>wire.expand(wire.pack(room.state(now)));
  function wait(ms) {
    now+=ms;
    if (room) while (tick<Math.floor((now-start)*TICK_RATE/1000))
      room.advance(start+(++tick)*1000/TICK_RATE);
  }
  async function enter(id) {
    const token=peers[id]?.token;
    let result;
    if (post) {
      const options=peers.length?{code:peers[0].code}:{create:true,mode,capacity};
      result=await post({},[{type:'enter',version:VERSION,compact:true,token,...options}]);
    } else {
      if (token) room.disconnect(id,now);
      const joined=room.enter(()=>{},'',token,now);
      joined.seat.compact=true;
      result={welcome:{id:joined.id,restored:joined.restored,token:joined.seat.token},state:state()};
    }
    const peer=peers[id]=result.welcome;
    assert.equal(peer.id,id);
    assert.equal(peer.restored,!!token);
    if (token) assert.notEqual(peer.token,token);
    return result.state;
  }
  async function send(id,...messages) {
    if (post) return (await post(peers[id],messages))?.state;
    for (const msg of messages) {
      if (msg.type==='leave') room.remove(id,now);
      else room.command(id,msg,now);
    }
    return state();
  }
  for (let id=0;id<capacity;id++) await enter(id);
  return {send,enter,wait,advance(ms){wait(ms);return send(0);}};
}

const loaded={type:'loaded'};
const ready=(weapon,value=true)=>({type:'ready',value,weapon});
const input=(seq,weapon)=>({type:'input',round:1,seq,weapon,yaw:0,pitch:1,forward:0,right:0});
const shot=(seq,weapon)=>({...input(seq,weapon),pulses:[[seq,1,0,1,0,weapon]]});
function checkLoadout(state,choices) {
  assert.equal(state.phase,'countdown');
  assert.equal(state.match.tick,0);
  assert.deepEqual(state.match.players.map(p=>p&&p.weapon),choices);
  for (const p of state.match.players) if (p) {
    assert.equal(p.ammo,WEAPONS[p.weapon].mag);
    assert.deepEqual(p.mags,WEAPONS.map(w=>w.mag));
    assert.deepEqual([p.shots,p.reload,p.equip,p.cooldown,p.score],[0,0,0,0,0]);
  }
}

for (const backend of ['Node','Worker']) {
  test(backend+' keeps all six starters attached to seat IDs and fires on the first input',async t=>{
    const {send,enter,wait,advance}=await lobby(t,backend,8,'teams');
    const choices=[5,0,null,4,3,2,1,4];
    assert.equal((await send(0,ready(2))).peers[0].ready,false);
    await send(2,{type:'leave'});
    await send(0,loaded,ready(1));
    assert.equal((await send(0,ready(1,false))).peers[0].ready,false);
    let state;
    for (const [id,weapon] of choices.entries()) if (weapon!==null) {
      // Force checkpoints between votes, including the owner's changed vote.
      wait(100);
      state=await send(id,loaded,ready(weapon));
    }
    checkLoadout(state,choices);
    checkLoadout(await send(0,ready(0)),choices);
    assert.equal((await advance(3000)).phase,'play');
    for (const [id,weapon] of choices.entries()) if (weapon!==null) await send(id,shot(1,weapon));
    const fired=await advance(20);
    for (const [id,weapon] of choices.entries()) if (weapon!==null) {
      const p=fired.match.players[id];
      assert.deepEqual([p.shots,p.ammo],[1,WEAPONS[weapon].mag-1]);
      assert.ok(fired.match.events.some(e=>e.by===id && !e.end && e.gun===weapon));
    }
    assert.equal((await enter(6)).phase,'play');
    const resumed=await send(6,loaded,ready(5));
    assert.equal(resumed.round,fired.round);
    assert.deepEqual(resumed.match.players[6],fired.match.players[6]);
  });

  test(backend+' defaults missing and invalid choices to the carbine',async t=>{
    const {send}=await lobby(t,backend,8);
    const invalid=[undefined,'2',-1,WEAPONS.length,1.5,null,true,{weapon:3}];
    let state;
    for (const [id,weapon] of invalid.entries()) state=await send(id,loaded,ready(weapon));
    checkLoadout(state,invalid.map(()=>0));
  });

  test(backend+' preserves the switched weapon and both spent magazines on a paused rejoin',async t=>{
    const {send,enter,advance}=await lobby(t,backend,2);
    await send(0,loaded,ready(5));
    await send(1,loaded,ready(1));
    await advance(3000);
    await send(0,shot(1,5));
    await send(1,shot(1,1));
    await advance(50);
    await send(1,input(2,4));
    await advance(300);
    await send(1,shot(3,4));
    const before=await advance(50);
    assert.equal((await enter(1)).phase,'paused');
    const countdown=await send(1,loaded,ready(2));
    assert.equal(countdown.phase,'countdown');
    assert.equal(countdown.round,before.round+1);
    assert.deepEqual(countdown.match.players,before.match.players);
    const [host,guest]=(await advance(3000)).match.players;
    assert.equal(host.ammo,WEAPONS[5].mag-1);
    assert.deepEqual([guest.weapon,guest.shots,guest.ammo,guest.mags[1]],[4,2,WEAPONS[4].mag-1,WEAPONS[1].mag-1]);
  });

  test(backend+' uses fresh ready choices for the rematch after a round finishes',async t=>{
    const {send,advance,wait}=await lobby(t,backend,2);
    await send(0,loaded,ready(3));
    checkLoadout(await send(1,loaded,ready(2)),[3,2]);
    let state=await advance(3000);
    for (let seq=1;state.phase==='play' && seq<=600;seq++) {
      const [me,rival]=state.match.players;
      const action=rival.respawn || rival.protection ? {aim:true,fire:false} :
        (aimAt(me,rival) || chase(me,rival));
      await send(0,{...input(seq,3),...action});
      wait(250);
      state=await send(1);
    }
    assert.equal(state.phase,'end');
    assert.equal(state.match.winner,0);
    assert.equal((await send(0,ready(5))).phase,'end');
    const rematch=await send(1,ready());
    assert.equal(rematch.round,state.round+1);
    checkLoadout(rematch,[5,0]);
  });
}
