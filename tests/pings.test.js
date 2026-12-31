'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const {Room,TICK_RATE,VERSION,wire}=require('../server/rooms');
const {layout,ROUND}=require('../server/duel');
const checkpoint=require('../server/checkpoint');
const {mark}=require('../src/arena/movement');
const {makeWalker}=require('../src/walk/core');
const world=require('../dist/arena/world.json');

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b);
const ping=(extra={})=>({type:'pingMark',round:1,yaw:0,pitch:-.75,...extra});
const loaded={type:'loaded'},ready={type:'ready',value:true};
const ids=[0,1,3,4];

test('eye and shoulder marks stop at the first wall and a sky miss lands on visible ground',()=>{
  const p={x:0,y:10.7,z:0,ads:0,hp:100};
  function aim(boxes,extra) {
    const flat={radius:2.5,eye:10,boxes,discs:[],floors:[]};
    return mark(makeWalker(flat),flat,p,4,ping({pitch:0,...extra}),7);
  }
  const wall=[0,-25,8,1,1,0,20],post=[0,-4,1,1,1,0,20];
  const straight=aim([wall]);
  assert.deepEqual(straight,{id:4,x:0,y:p.y,z:-24,until:7+6*TICK_RATE});
  const shoulder=aim([wall],{third:true});
  near(shoulder.x,4.3);
  near(shoulder.z,-24);
  near(aim([wall,post],{third:true}).z,-3);
  near(aim([wall],{pitch:1.1}).z,-24);
  const sky=aim([],{pitch:.8});
  near(sky.y,.7);
  near(sky.z,-260*Math.cos(.8));
  const miss=aim([]);
  near(miss.y,.7);
  near(Math.hypot(miss.y-p.y,miss.z),260);
  for (const invalid of [{yaw:NaN},{yaw:'2'},{pitch:Infinity},{pitch:1.51},{yaw:-4.01}])
    assert.equal(aim([],invalid),null);
  const walker=layout(world).walker;
  for (const invalid of [{away:true},{respawn:1},{hp:0}])
    assert.equal(mark(walker,world,{...p,...invalid},0,ping(),1),null);
});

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
  return {
    async post({code,token},...messages) {
      const response=await worker.fetch(new Request('https://example.test/api/duel',{
        method:'POST',body:JSON.stringify({code,token,messages})
      }),{DB});
      assert.equal(response.status,200);
      return (await response.json()).messages;
    },
    seats() {
      const raw=db.prepare('SELECT state FROM duel_rooms').get().state;
      return checkpoint.unpack(JSON.parse(raw.split('\n')[0])).seats;
    }
  };
}

// Leave a hole in the roster. Slot parity no longer identifies either team.
// Each team receives both compact and full snapshots.
async function game(t,backend,mode='teams') {
  const start=1_750_000_000_000,peers=[],packets=[];
  let now=start,tick=0;
  t.mock.method(Date,'now',()=>now);
  const cloud=backend==='Worker'?await hosted(t):null;
  const room=cloud?null:new Room('ABCDEFGH',world,now,5,mode);
  async function enter(id) {
    const token=peers[id]?.token,compact=id<2;
    if (cloud) {
      const options=peers.length?{code:peers[0].code}:{create:true,capacity:5,mode};
      [peers[id],packets[id]]=await cloud.post({},{type:'enter',version:VERSION,compact,token,...options});
    } else {
      if (token) room.disconnect(id,now);
      const joined=room.enter(packet=>packets[id]=packet,'',token,now);
      joined.seat.compact=compact;
      peers[id]={id:joined.id,restored:joined.restored,token:joined.seat.token};
      room.broadcast(now);
    }
    assert.equal(peers[id].id,id);
    assert.equal(peers[id].restored,!!token);
    assert.notEqual(peers[id].token,token);
    return wire.expand(packets[id]);
  }
  async function send(id,...actions) {
    if (cloud) packets[id]=(await cloud.post(peers[id],...actions)).at(-1);
    else {
      for (const action of actions) {
        if (action.type==='leave') room.remove(id,now);
        else room.command(id,action,now);
      }
      room.broadcast(now);
    }
    if (actions[0]?.type==='leave') return;
    const packet=packets[id];
    assert.equal(packet.type,'state',packet.message);
    assert.equal(packet.wire===1,!!packet.match && id<2);
    assert.doesNotMatch(JSON.stringify([packet.match,packet.peers]),/"marks?"|"until"|"token"/);
    return wire.expand(packet);
  }
  async function advance(ms) {
    now+=ms;
    if (room) while (tick<Math.floor((now-start)*TICK_RATE/1000))
      room.advance(start+(++tick)*1000/TICK_RATE);
    return send(0);
  }
  for (let i=0;i<5;i++) await enter(i);
  await send(2,{type:'leave'});
  await send(0,ping());
  for (const id of ids) await send(id,loaded,ready);
  const countdown=await send(0,ping());
  assert.equal(countdown.phase,'countdown');
  assert.equal(countdown.marks,undefined);
  const first=await advance(3000);
  assert.equal(first.phase,'play');
  assert.deepEqual(first.marks,mode==='solo'?undefined:[]);
  return {cloud,room,peers,enter,send,advance,first};
}

for (const backend of ['Node','Worker']) {
  test(backend+' derives marks from the authenticated seat and isolates both teams',async t=>{
    const {room,cloud,peers,send,first}=await game(t,backend);
    assert.deepEqual(first.match.players.map(p=>p&&p.team),[0,1,null,0,1]);
    assert.deepEqual((await send(0,ping({round:2}))).marks,[]);
    if (cloud) for (const bad of [{round:'1'},{yaw:null},{pitch:2}])
      assert.equal((await cloud.post(peers[0],ping(bad)))[0].type,'error');
    // Seat 0 receives rounded positions. Use seat 3's full snapshot of
    // the same tick for the exact ray origin used to calculate each mark.
    const full=(await send(3)).match;
    assert.equal(full.tick,first.match.tick);
    const expected=[[],[]];
    for (const id of [3,1,0,4]) {
      const player=full.players[id];
      const aim=ping({yaw:id*.5,third:id===0,id:7,team:8,x:1,y:2,z:3,until:1e7});
      const team=expected[player.team];
      team.push(mark(layout(world).walker,world,player,id,aim,first.match.tick));
      team.sort((a,b)=>a.id-b.id);
      assert.deepEqual((await send(id,aim)).marks,team);
    }
    for (const id of ids) {
      const state=await send(id);
      assert.deepEqual(state.marks,expected[first.match.players[id].team]);
      assert.equal(state.ack,0);
    }
    if (room) assert.equal(room.state(Date.now()).marks,undefined);
  });

  test(backend+' has one mark per seat, a 54-tick cooldown and a six-second lifetime',async t=>{
    const {send,advance}=await game(t,backend,'flags');
    const original=(await send(0,ping())).marks;
    assert.equal(original.length,1);
    await advance(850);
    assert.deepEqual((await send(0,ping({yaw:1}))).marks,original);
    await advance(50);
    const changed=(await send(0,ping({yaw:1}))).marks;
    assert.equal(changed.length,1);
    assert.notEqual(changed[0].x,original[0].x);
    assert.equal(changed[0].until-original[0].until,54);
    for (let i=0;i<5;i++) {
      assert.deepEqual((await advance(1000)).marks,changed);
      await send(1);
    }
    assert.deepEqual((await advance(983)).marks,changed);
    assert.deepEqual((await advance(17)).marks,[]);
  });

  test(backend+' rejoin clears only the departing marker and preserves the teammate through checkpoint',async t=>{
    const {send,enter,advance,peers,cloud}=await game(t,backend);
    const keep=(await send(0,ping())).marks;
    assert.equal((await send(3,ping())).marks.length,2);
    await advance(120);
    const old=peers[3];
    assert.deepEqual((await enter(3)).marks,keep);
    if (cloud) {
      const seats=cloud.seats();
      assert.deepEqual(seats[0].mark,keep[0]);
      assert.equal(seats[3].mark,undefined);
      assert.equal((await cloud.post(old,ping()))[0].type,'error');
    }
    assert.deepEqual((await send(3,ping())).marks,keep);
    assert.deepEqual((await send(3,loaded)).marks,keep);
    assert.deepEqual((await send(1)).marks,[]);
    await send(0,{type:'leave'});
    assert.deepEqual((await send(3)).marks,[]);
  });

  test(backend+' never shares marks in free-for-all',async t=>{
    const {send}=await game(t,backend,'solo');
    for (const id of ids) assert.equal((await send(id,ping())).marks,undefined);
  });

  test(backend+' a mark made at the end of play cannot survive a rematch',async t=>{
    const {send,advance}=await game(t,backend);
    for (let second=1;second<ROUND/TICK_RATE;second++) {
      await advance(1000);
      if (second%3===0) for (const id of [1,3,4]) await send(id);
    }
    assert.equal((await send(0,ping())).marks.length,1);
    assert.equal((await advance(1000)).phase,'end');
    for (const id of ids) await send(id,ready);
    const next=await advance(3000);
    assert.equal(next.phase,'play');
    assert.equal(next.round,2);
    assert.deepEqual(next.marks,[]);
    assert.deepEqual((await send(0,ping())).marks,[]);
    assert.equal((await send(0,ping({round:2}))).marks.length,1);
  });
}
