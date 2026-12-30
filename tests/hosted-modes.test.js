'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const rules=require('../src/arena/rules');
const {shot,chase}=require('./pursuit');
const wire=require('../src/arena/wire');

// Use the deployed schema and the Worker's own append, replay and checkpoint SQL.
async function hosted(t,mode,capacity) {
  const {default:worker}=await import('../server/cloud-worker.js');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for(const {tag} of require('../drizzle/meta/_journal.json').entries)
    db.exec(readFileSync(path.join(__dirname,'../drizzle',tag+'.sql'),'utf8'));
  const DB={prepare(sql) {
    const statement=db.prepare(sql);
    return {bind:(...args)=>({
      first:()=>statement.get(...args),run:()=>({meta:statement.run(...args)})
    })};
  }};
  let revision=0;
  async function post({code,token},...messages) {
    const response=await worker.fetch(new Request('https://example.test/api/duel',{
      method:'POST',body:JSON.stringify({code,token,messages})
    }),{DB});
    assert.equal(response.status,200);
    const replies=(await response.json()).messages;
    revision++;
    if(messages[0]?.type==='leave')return assert.deepEqual(replies,[]);
    const packet=replies.at(-1);
    assert.equal(packet.type,'state',packet.message);
    assert.equal(packet.revision,revision);
    assert.equal(packet.capacity,capacity);
    assert.equal(packet.mode,mode);
    if(packet.match) {
      assert.equal(packet.wire,1);
      assert.ok(Array.isArray(packet.peers[0]));
      assert.ok(Array.isArray(packet.match.players[0]));
      assert.ok(packet.match.events.every(Array.isArray));
      assert.equal(packet.match.mode,mode);
    }
    return {welcome:replies[0],state:wire.expand(packet)};
  }
  const seats=[];
  for(let id=0;id<capacity;id++) {
    const options=id ? {code:seats[0].code} : {create:true,capacity,mode};
    const {welcome,state}=await post({},{type:'enter',version:wire.VERSION,compact:true,name:'Player '+id,...options});
    assert.equal(welcome.type,'welcome');
    assert.equal(welcome.id,id);
    assert.equal(state.phase,'lobby');
    assert.equal(state.match,null);
    seats.push(welcome);
  }
  // The teams of later seats must shift when an earlier guest leaves the lobby.
  if(mode==='teams')await post(seats.splice(2,1)[0],{type:'leave'});
  const poll=async (...args)=>(await post(...args)).state;
  return {seats,poll};
}

// Steer using only the same decoded snapshot a remote player sees.
function controls({mode,players,objectives},id) {
  const me=players[id];
  if(mode==='flags') {
    const [home,away]=objectives.flags;
    const target=away.home ? away : home;
    // Pass the stationary defender to one side on both legs of the run.
    const defender=players[1],x=defender.x-home.x,z=defender.z-home.z;
    const scale=4.5/Math.hypot(x,z);
    return chase(me,{x:target.x-z*scale,z:target.z+x*scale});
  }
  if(mode==='posts' || mode==='shift') {
    // Claim every post. In Moving zone, hold just the first ring and win on time.
    const ring=mode==='posts' ? objectives.zones.findLast(z=>z.owner===-1) :
      !me.points && objectives.zones[0];
    if(ring && Math.hypot(ring.x-me.x,ring.z-me.z)>ring.radius*.7)
      return chase(me,ring);
    return;
  }
  if(mode==='collect' && objectives.badges.length)
    return chase(me,objectives.badges[0]);
  const rivals=players.filter(p=>p && p!==me && (mode==='solo' || p.team!==me.team)
    && !p.respawn && !p.protection);
  for(const rival of rivals) {
    const aim=shot(me,rival);
    if(aim)return aim;
  }
  if(rivals.length)return chase(me,rivals[0]);
}

const capacities={solo:3,teams:7,posts:5,shift:2,collect:4,flags:8};
const input=(round,seq,action)=>({type:'input',round,seq,forward:0,right:0,yaw:0,pitch:0,...action});
for(const [mode,capacity] of Object.entries(capacities)) test('hosted '+rules.find(mode).title+' through rematch',async t=>{
  const {goal}=rules.find(mode);
  // Run each mode on a repeatable campus formation.
  t.mock.method(crypto,'getRandomValues',bytes=>bytes.fill(7));
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  const {seats,poll}=await hosted(t,mode,capacity);
  // Use a guest for both tag modes. In Team clash, seat 6 represents team 1.
  const player=mode==='solo' || mode==='teams' ? seats.at(-1) : seats[0];
  const observers=seats.filter(s=>s!==player);
  const expected=mode==='solo'?player.id:seats.indexOf(player)%2;
  for(const seat of seats)await poll(seat,{type:'loaded'});
  async function ready(round) {
    let state;
    for(const seat of seats) {
      state=await poll(seat,{type:'ready',value:true});
      if(seat!==seats.at(-1)) {
        assert.equal(state.phase,round===1?'lobby':'end');
        assert.equal(state.peers[seat.id].ready,true);
      }
    }
    assert.equal(state.phase,'countdown');
    assert.equal(state.wait,3000);
    assert.equal(state.round,round);
    assert.equal(state.match.tick,0);
    assert.equal(state.match.players.filter(Boolean).length,seats.length);
    for(const [index,{id}] of seats.entries()) {
      assert.equal(state.match.players[id].team,mode==='solo'?-1:index%2);
      assert.deepEqual(state.peers[id],{name:'Player '+id,connected:true,loaded:true,ready:false});
    }
    now+=2999;
    const pending=await poll(player);
    assert.equal(pending.phase,'countdown');
    assert.equal(pending.wait,1);
    now++;
    return state.match;
  }
  const initial=await ready(1);
  let state=await poll(player),seq=0,heartbeat=now;
  assert.equal(state.phase,'play');
  for(const seat of observers)assert.deepEqual((await poll(seat)).match,state.match);
  const deadline=now+181_000;
  while(state.phase==='play' && now<deadline) {
    const action=controls(state.match,player.id);
    now+=action?(action.forward?120:250):1000;
    state=action ? await poll(player,input(1,++seq,action)) : await poll(player);
    if(now-heartbeat>=5000) {
      for(const seat of observers)assert.deepEqual((await poll(seat)).match,state.match);
      heartbeat=now;
    }
  }
  assert.equal(state.phase,'end');
  const {players,teamScores,winner,ticksLeft}=state.match;
  assert.equal(winner,expected);
  assert.ok(state.ack>0);
  const score=mode==='solo'?players[player.id].score:teamScores[expected];
  if(teamScores)assert.equal(teamScores[1-expected],0);
  if(mode==='shift') {
    assert.ok(score>0 && score<goal);
    assert.equal(ticksLeft,0);
  } else {
    assert.equal(score,goal);
    assert.ok(ticksLeft>0);
  }
  assert.deepEqual((await poll(observers[0])).match,state.match);
  const replay=await ready(2);
  assert.notDeepEqual(replay.players.map(p=>p && [p.x,p.z]),initial.players.map(p=>p && [p.x,p.z]));
  // Fresh scores, magazines and objectives on a new formation.
  assert.notEqual(replay.area,initial.area);
  const clean=p=>{
    if(!p)return p;
    const {x,z,y,yaw,...state}=p;
    return state;
  };
  const reset=({area,players,objectives,...match})=>({
    ...match,players:players.map(clean),objectives:objectives && {...objectives,
      zones:objectives.zones.map(clean),flags:objectives.flags.map(clean)}
  });
  assert.deepEqual(reset(replay),reset(initial));
  assert.equal((await poll(player)).phase,'play');
  now+=50;
  const stale=await poll(player,input(1,seq+1,{fire:true}));
  assert.equal(stale.ack,0);
  assert.equal(stale.match.players[player.id].shots,0);
  now+=50;
  const fresh=await poll(player,input(2,1,{fire:true}));
  assert.equal(fresh.ack,1);
  assert.equal(fresh.match.events[0].by,player.id);
});

test('an untouched hosted Moving zone room stays tied through every rotation',async t=>{
  let now=1_750_000_000_000;
  t.mock.method(Date,'now',()=>now);
  const {seats,poll}=await hosted(t,'shift',8);
  for(const seat of seats)await poll(seat,{type:'loaded'},{type:'ready',value:true});
  now+=3000;
  for(const seat of seats)assert.equal((await poll(seat)).phase,'play');
  // A poll every 750 ms advances the clock and refreshes each seat every six seconds.
  const locations=new Set();
  let state;
  for(let turn=0;turn*750<180_000;turn++) {
    now+=750;
    state=await poll(seats[turn%seats.length]);
    const {players,teamScores,objectives,tick}=state.match;
    const [zone]=objectives.zones;
    locations.add(zone.x+','+zone.z);
    assert.ok(players.every(p=>!p.away && Math.hypot(p.x-zone.x,p.z-zone.z)>zone.radius),
      'Moving zone reached a starting seat at tick '+tick);
    assert.deepEqual(teamScores,[0,0]);
  }
  assert.equal(locations.size,8);
  assert.equal(state.phase,'end');
  assert.equal(state.match.ticksLeft,0);
  assert.equal(state.match.winner,-1);
});
