'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,TICK_RATE:hz,ROUND,layout,rules}=require('../server/duel');
const {Room}=require('../server/rooms');
const campus=require('../dist/arena/world.json');
const court={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
  places:[{name:'Basketball court',anchor:[0,0,0]}]};
const place=(p,{x,z})=>Object.assign(p,{x,z,vx:0,vz:0});
const loaded={type:'loaded'},ready={type:'ready',value:true};
function runningRoom(mode,count) {
  const room=new Room('ABCDEFGH',court,0,8,mode);
  for(let i=0;i<count;i++) {
    room.enter(()=>{},'Player '+i,null,0,'token'+i);
    room.command(i,loaded,0);
  }
  for(let i=0;i<count;i++)room.command(i,ready,0);
  room.advance(3000);
  assert.equal(room.phase,'play');
  return room;
}

// The second player scores on the very last tick. The two vacant stretches
// of the roster make the team number different from either seat number.
for(const {key:mode,title} of rules.MODES) {
  test(title+' resolves the final tick before deciding a win or draw',()=>{
    for(const lead of [0,1]) {
      const saved=createDuel(court,null,[2,6],mode).checkpoint();
      saved.tick=ROUND-1;
      const {players,objectives}=saved,inputs=[];
      if(mode==='solo')players[2].score=lead;
      else saved.teamScores[0]=lead;
      if(mode==='solo' || mode==='teams') {
        place(players[2],{x:0,z:12});
        place(players[6],{x:0,z:-12});
        players[2].hp=1;
        inputs[6]={fire:true,yaw:Math.PI};
      } else if(mode==='collect') {
        const {x,z}=players[6];
        objectives.badges.push({x,z,y:.7,id:8,team:0,expires:ROUND+1});
      } else if(mode==='flags') {
        const [away,base]=objectives.flags;
        Object.assign(away,{carrier:6,home:false});
        place(players[6],base);
      } else if(mode==='posts') {
        Object.assign(objectives.zones[1],{owner:1,credit:2*hz-1});
      } else if(mode==='shift') {
        objectives.next=200*hz;
        const zone=objectives.zones[0];
        Object.assign(zone,{owner:1,claim:1,credit:hz-1});
        place(players[6],zone);
      }
      const game=createDuel(court,saved);
      game.step(inputs);
      const end=game.snapshot();
      assert.equal(end.ticksLeft,0);
      assert.equal(end.winner,lead?-1:mode==='solo'?6:1);
      assert.equal(rules.won(end,6),!lead);
      assert.equal(rules.won(end,2),false);
      if(end.teamScores)assert.deepEqual(end.teamScores,[lead,1]);
      else assert.equal(end.players[6].score,1);
      game.step(inputs);
      assert.deepEqual(game.snapshot(),end);
    }
  });
}

test('the moving zone pays for the full 25 seconds before rotating',()=>{
  const game=createDuel(court,null,[0,1],'shift');
  place(game.peek()[0],game.markers.zones[0]);
  for(let i=0;i<25*hz-1;i++)game.step();
  assert.deepEqual(game.snapshot().teamScores,[24,0]);
  const copy=createDuel(court,game.checkpoint());
  game.step();copy.step();
  assert.deepEqual(copy.snapshot(),game.snapshot());
  assert.deepEqual(game.snapshot().teamScores,[25,0]);
  const next=game.markers.zones[0];
  assert.notEqual(next.x,0);
  place(game.peek()[1],next);
  for(let i=0;i<25*hz;i++)game.step();
  assert.deepEqual(game.snapshot().teamScores,[25,25]);
});

test('teams start balanced and outside every post, even with odd counts or empty seats',()=>{
  const {walker,pads}=layout(campus);
  const rosters=[[1,7],[0,2,7],[0,1,2,3],[1,2,4,5,7],[0,1,2,3,4,6],
    [0,1,2,3,4,5,7],[0,1,2,3,4,5,6,7]];
  for(const ids of rosters) {
    const game=createDuel(campus,null,ids,'posts');
    const seats=game.peek(),teams=rules.assignment(seats,'posts');
    assert.deepEqual(ids.map(id=>seats[id].team),ids.map((_,i)=>i%2));
    assert.deepEqual(seats.map(p=>p?.team??-1),teams);
    for(const area of game.markers.zones) {
      assert.ok(walker.clear([area.x,area.z])>area.radius);
      for(const [x,z] of pads)assert.ok(Math.hypot(area.x-x,area.z-z)>area.radius,
        'spawn pad inside '+area.label);
    }
    for(let i=0;i<4*hz;i++)game.step();
    assert.deepEqual(game.snapshot().teamScores,[0,0]);
    assert.ok(game.markers.zones.every(z=>z.owner===-1));
  }
});

test('existing Three posts checkpoints keep the old rings and partial claims',()=>{
  const saved=createDuel(court,null,[0,1,2],'posts').checkpoint();
  const [a,,c]=saved.objectives.zones;
  Object.assign(a,{x:-15,z:-48});
  Object.assign(c,{x:18,z:48,claim:0,progress:2*hz-1});
  const game=createDuel(court,saved);
  game.step();
  assert.equal(game.markers.zones[0].z,-48);
  assert.equal(game.markers.zones[2].owner,0);
  assert.equal(c.owner,-1);
});

test('a two-player free-for-all still starts opposite after other seats leave',()=>{
  const game=createDuel(campus,null,[2,4],'solo');
  const a=game.peek()[2],b=game.peek()[4],{cx,cz}=layout(campus);
  assert.equal(a.x+b.x,2*cx);
  assert.equal(a.z+b.z,2*cz);
  assert.equal(Math.abs(a.yaw-b.yaw),Math.PI);
});

test('a departing flag carrier drops immediately and a rejoin cannot steal it from a teammate',()=>{
  for(const departure of ['disconnect','remove']) {
    const room=runningRoom('flags',4);
    const flag=room.match.markers.flags[1];
    const spot={x:flag.x+4,z:flag.z};
    place(room.match.peek()[0],spot);
    room.advance(3020);
    assert.equal(flag.carrier,0);
    room[departure](0,3021);
    assert.equal(room.phase,'play');
    const drop=room.state(3021).match.objectives.flags[1];
    assert.deepEqual([drop.carrier,drop.home,drop.x,drop.z],[-1,false,spot.x,spot.z]);
    assert.equal(drop.expires,room.match.status().tick+12*hz);
    room.match=createDuel(court,room.match.checkpoint());
    place(room.match.peek()[2],spot);
    room.advance(3040);
    assert.equal(room.match.markers.flags[1].carrier,2);
    if(departure==='disconnect') {
      const back=room.enter(()=>{},'New name','token0',3041);
      assert.ok(back.restored);
      room.command(back.id,loaded,3042);
      room.advance(3060);
      assert.equal(room.match.markers.flags[1].carrier,2);
    }
    place(room.match.peek()[2],room.match.markers.flags[0]);
    room.advance(3080);
    assert.deepEqual(room.match.snapshot().teamScores,[1,0]);
    assert.equal(room.match.peek()[2].points,1);
  }
});

test('a paused flag drop keeps its full return timer until both teams are back',()=>{
  const room=runningRoom('flags',2),flag=room.match.markers.flags[1];
  place(room.match.peek()[0],flag);
  room.advance(3020);
  room.disconnect(0,3030);
  const tick=room.match.status().tick;
  // Wait longer than a flag's lifetime, but less than the seat grace period.
  room.advance(18000);
  assert.equal(room.phase,'paused');
  assert.equal(flag.carrier,-1);
  assert.equal(flag.home,false);
  assert.equal(flag.expires-tick,12*hz);
  assert.ok(room.enter(()=>{},'Player 0','token0',18010).restored);
  room.command(0,loaded,18020);
  assert.equal(room.phase,'countdown');
  assert.equal(room.match.status().tick,tick);
  room.advance(21020);
  assert.equal(flag.carrier,0);
  assert.equal(flag.expires,0);
});

test('simultaneous pickups go to the nearest player with stable seat order on ties',()=>{
  for(const offset of [1,5]) {
    const flags=createDuel(court,null,[0,1,2],'flags'),flag=flags.markers.flags[1];
    place(flags.peek()[0],{x:flag.x-5,z:flag.z});
    place(flags.peek()[2],{x:flag.x+offset,z:flag.z});
    flags.step();
    assert.equal(flag.carrier,offset===1?2:0);
    const badges=createDuel(court,null,[0,1],'collect');
    badges.markers.badges.push({id:9,team:1,x:0,y:.7,z:0,expires:20*hz});
    place(badges.peek()[0],{x:-5,z:0});
    place(badges.peek()[1],{x:offset,z:0});
    badges.step();
    assert.equal(badges.markers.badges.length,0);
    assert.deepEqual(badges.snapshot().teamScores,offset===1?[0,0]:[1,0]);
  }
});

test('badges retain their team after the tagged player leaves and can only be claimed once',()=>{
  for(const pickup of [2,3]) {
    const room=runningRoom('collect',4);
    const [a,b]=room.match.peek();
    b.hp=1;
    const yaw=Math.atan2(b.x-a.x,a.z-b.z);
    room.command(0,{type:'input',seq:1,round:room.round,yaw,pitch:0,forward:0,right:0,fire:true},3001);
    for(let i=1;i<=4;i++)room.advance(3000+i*17);
    const [badge]=room.match.markers.badges;
    assert.equal(badge.team,1);
    room.remove(1,3069);
    room.match=createDuel(court,room.match.checkpoint());
    place(room.match.peek()[pickup],badge);
    room.advance(3070);
    room.advance(3090);
    assert.equal(room.match.markers.badges.length,0);
    assert.deepEqual(room.match.snapshot().teamScores,pickup===2?[1,0]:[0,0]);
  }
});

test('a rematch clears carried flags and scores only when every remaining seat is ready',()=>{
  const room=runningRoom('flags',4);
  room.remove(0,3001);
  const saved=room.match.checkpoint();
  saved.tick=ROUND-1;
  saved.teamScores=[1,2];
  Object.assign(saved.objectives.flags[0],{carrier:3,home:false});
  room.match=createDuel(court,saved);
  room.advance(3020);
  assert.equal(room.phase,'end');
  assert.equal(room.match.snapshot().winner,1);
  const round=room.round;
  room.command(1,ready,3030);room.command(2,ready,3040);
  assert.equal(room.phase,'end');
  room.command(3,ready,3050);
  assert.equal(room.phase,'countdown');
  assert.equal(room.round,round+1);
  const expectedSeed=require('../server/duel').seedFor(room.code,room.round);
  assert.deepEqual(room.match.checkpoint(),createDuel(court,null,[1,2,3],'flags',[],expectedSeed).checkpoint());
});

test('fractional clocks never display an extra second on a new countdown',()=>{
  const now=2000.216,room=new Room('ABCDEFGH',court,now,2,'solo');
  for(let i=0;i<2;i++){
    room.enter(()=>{},'Player '+i,null,now,'token'+i);
    room.command(i,loaded,now);
    room.command(i,ready,now);
  }
  assert.equal(room.phase,'countdown');
  assert.equal(room.state(now).wait,3000);
  assert.equal(room.state(now+1000).wait,2000);
  assert.equal(room.state(now+2999.9).wait,1);
  assert.equal(room.state(now+3000).wait,0);
});
