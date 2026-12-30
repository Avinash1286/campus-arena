'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createDuel, TICK_RATE, RESPAWN, PROTECT, ROUND, WEAPONS} = require('../server/duel.js');
const {stepMove} = require('../src/arena/movement.js');
const {makeWalker} = require('../src/walk/core.js');
const campus = require('../dist/arena/world.json');
const {chase,shot}=require('./pursuit');

// A synthetic flat court for isolating each rule from the scenery.
const court = {
  radius: 2.5, eye: 10, boxes: [], discs: [], floors: [],
  places: [{name: 'Basketball court', anchor: [0, 0, 0]}]
};
function advance(duel, ticks, inputs) {
  for (let i = 0; i < ticks; i++) duel.step(inputs);
  return duel.snapshot();
}
const fire = {fire: true};
const miss = {fire: true, yaw: Math.PI / 2};

test('campus starts are clear, face each other, and allow five tags with varied respawns', () => {
  const game = createDuel(campus), walker = makeWalker(campus);
  const starts = new Set();
  for (let score = 1; score <= 5; score++) {
    const [self, other] = game.snapshot().players;
    assert.ok(walker.clear([other.x, other.z]) > 0);
    assert.equal(other.y, walker.floor([other.x, other.z]) + campus.eye);
    starts.add(other.x + ',' + other.z);
    const yaw = Math.atan2(other.x - self.x, self.z - other.z);
    if (score === 1) {
      assert.equal(self.yaw, yaw);
      assert.equal(other.yaw, Math.PI);
    }
    // Approach a protected spawn before aiming again. Stop first so
    // spread from a running shot cannot make this a test of luck.
    let ready=null;
    for(let n=0;n<1200;n++) {
      const [me,target]=game.peek();
      const aim=shot(me,target);
      if(aim && Math.hypot(me.vx,me.vz)<.01 && me.ads>=.99) {ready=aim;break;}
      game.step([aim ? {...aim,fire:false} : chase(me,target)]);
    }
    assert.ok(ready,'a reachable sight line to respawn '+score);
    advance(game,22,[ready]);
    while (!game.peek()[1].respawn && game.checkpoint().flights.length) game.step();
    const state=game.snapshot();
    assert.equal(state.players[0].score, score);
    assert.equal(state.players[0].hits, score * 4);
    assert.equal(state.players[1].respawn, RESPAWN);
    if (score < 5) advance(game, RESPAWN + PROTECT);
  }
  assert.ok(starts.size >= 4);
  const end = game.snapshot();
  assert.equal(end.winner, 0);
  assert.ok(end.ticksLeft > 0);
  assert.deepEqual(advance(game, 1, [fire, fire]), end);
});

test('prediction matches authoritative movement through a step and up to a wall', () => {
  const map = {...court, floors: [[0, 28, 9, 8, 1, 0, 2.4]], boxes: [[0, 23, 9, 1, 1, 0]]};
  const duel = createDuel(map), walker = makeWalker(map);
  let expected = {...duel.snapshot().players[0], extra: 'local'};
  for (let i = 0; i < 60; i++) {
    const input = {forward: 1, sprint: i > 10};
    expected = stepMove(walker, map, Object.freeze(expected), input);
    duel.step([input]);
    assert.deepEqual({...duel.snapshot().players[0], extra: 'local'}, expected);
  }
  assert.equal(expected.z, 26.5);
  assert.equal(expected.y, 12.4);
});

test('invalid inputs cannot set position, boost speed, alter scores or corrupt another room', () => {
  const duel = createDuel(court), second = createDuel(court);
  const earlier = duel.snapshot();
  earlier.players[0].score = 5;
  assert.deepEqual(duel.snapshot(), second.snapshot());
  duel.step([null, {fire: 'true', sprint: 1, yaw: NaN, pitch: Infinity, forward: [1], right: {}}]);
  assert.deepEqual(duel.snapshot().players, second.snapshot().players);
  const command = {x: 9e6, score: 5, ammo: 999, hp: 1000, right: 1e12, forward: 9e9, pitch: 3, sprint: true};
  const p = advance(duel, TICK_RATE, [command]).players[0];
  assert.ok(Math.hypot(p.x, p.z - 40) <= 46);
  assert.ok(Math.hypot(p.vx, p.vz) <= 46.0001);
  assert.deepEqual([p.hp, p.score, p.ammo, p.pitch], [100, 0, 24, 1.32]);
  assert.equal(second.snapshot().tick, 0);
});

test('pitch, horizontal aim, intervening blocks and elevation all affect tags', () => {
  function damage(changes, shot = fire) {
    return 100 - advance(createDuel({...court, ...changes}), 3, [shot]).players[1].hp;
  }
  const diagonal = [0, 0, 7, .5, Math.SQRT1_2, Math.SQRT1_2];
  assert.equal(damage({}, miss), 0);
  assert.equal(damage({}, {...fire, pitch: .2}), 0);
  assert.equal(damage({boxes: [diagonal]}), 0);
  assert.equal(damage({discs: [[0, 0, 1]]}), 0);
  assert.equal(damage({discs: [[0, -55, 3]]}), 25);
  assert.equal(damage({floors: [[0, 0, 5, 1, 1, 0, 12]]}), 0);
  const platform = [0, 40, 5, 5, 1, 0, 9];
  const down = {...fire, pitch: -.11};
  assert.equal(damage({floors: [platform]}), 0);
  assert.equal(damage({floors: [platform], boxes: [diagonal]}, down), 25);
  assert.equal(damage({floors: [platform], boxes: [[0, 0, 9, 9, 1, 0]]}, down), 0);
});

test('carbine fire cadence, manual reload and automatic empty reload', () => {
  const duel = createDuel(court);
  const p = (n, input) => advance(duel, n, [input]).players[0];
  assert.equal(p(30, miss).shots, 5);
  assert.equal(p(1, {reload: true}).reload, 86);
  assert.equal(p(85, miss).ammo, 19);
  assert.equal(p(1).ammo, 24);
  const empty = p(162, miss);
  assert.deepEqual([empty.shots, empty.hits, empty.ammo, empty.reload], [29, 0, 0, 86]);
  assert.equal(p(85, miss).shots, 29);
  assert.equal(p(1, miss).ammo, 23);
});

test('respawn takes three seconds, protection expires or drops as soon as the player fires', () => {
  for (const retaliate of [true, false]) {
    const game = createDuel(court);
    advance(game, 23, [fire]);
    const down = advance(game, RESPAWN - 1, [null, fire]).players[1];
    assert.deepEqual([down.respawn, down.hp, down.shots], [1, 0, 0]);
    const [a, b] = advance(game, 1).players;
    assert.deepEqual([b.hp, b.ammo, b.protection], [100, 24, PROTECT]);
    const shot = {fire: true, yaw: Math.atan2(b.x - a.x, a.z - b.z)};
    assert.equal(advance(game, 1, [shot]).players[1].hp, 100);
    advance(game, retaliate ? 6 : PROTECT - 2);
    const result = advance(game, 4, [shot, retaliate ? fire : null]);
    assert.equal(result.players[1].hp, 75);
    assert.equal(result.players[0].hp, retaliate ? 75 : 100);
  }
});

test('simultaneous tags count for both players and a tied three-minute round freezes', () => {
  const duel = createDuel(court);
  assert.deepEqual(advance(duel, 24, [fire, fire]).players.map(p => p.score), [1, 1]);
  assert.equal(advance(duel, ROUND - 25).winner, null);
  const end = advance(duel, 1);
  assert.deepEqual([end.tick, end.ticksLeft, end.winner], [ROUND, 0, -1]);
  assert.deepEqual(advance(duel, 100, [fire, fire]), end);
});

test('the higher score wins when time runs out', () => {
  const game = createDuel(court);
  advance(game, 24, [null, fire]);
  assert.equal(advance(game, ROUND - 24).winner, 1);
});

test('jump, step clearance, crouch, gravity, air control and landing', () => {
  const box=[0,32,8,.72,1,0];
  const low={...court,boxes:[box],cover:[4]};
  const walk=createDuel(low), leap=createDuel(low), capped=createDuel({...low,cover:[14]});
  let high=0;
  for (let frame=0;frame<75;frame++) {
    const input={forward:1,jump:frame===0};
    walk.step([{forward:1}]);
    for (const game of [leap,capped]) game.step([input]);
    high=Math.max(high,leap.peek()[0].y);
  }
  assert.ok(high>15 && high<17);
  assert.equal(leap.peek()[0].grounded,true);
  assert.ok(leap.peek()[0].z<20);
  assert.ok(capped.peek()[0].z>35 && walk.peek()[0].z>35);
  const crouched=advance(leap,15,[{duck:true}]).players[0];
  assert.ok(Math.abs(crouched.y-7.45)<1e-9);
  assert.equal(advance(leap,15).players[0].y,10.7);
});

test('independent magazines, weapon recovery, scope, and blocked camera convergence', () => {
  const game=createDuel(court);
  const self=()=>game.peek()[0];
  for (let slot=0;slot<4;slot++) {
    advance(game,55,[{weapon:slot,aim:true}]);
    assert.equal(self().ads,1);
    assert.equal(self().weapon,slot);
    game.step([{...miss,weapon:slot}]);
    assert.equal(self().ammo,WEAPONS[slot].mag-1);
  }
  advance(game,50,[{weapon:0}]);
  assert.equal(self().ammo,23);
  const wall={...court,boxes:[[0,48,6,1,1,0]]};
  const {camera}=require('../src/arena/movement');
  const view=camera(makeWalker(wall),wall,self(),true);
  assert.ok(view.z<46 && view.z>40);
  const obstruction={...court,boxes:[[0,30,8,1,1,0]],cover:[40]};
  const blocked=createDuel(obstruction);
  assert.equal(advance(blocked,60,[{third:true,fire:true}]).players[1].hp,100);
});

test('server rewinds moving rivals only within the bounded observation window', () => {
  function damage(viewTick) {
    const game=createDuel(court);
    advance(game,13,[null,{right:1,sprint:true}]);
    game.step([{fire:true,viewTick},{right:1}]);
    advance(game,3);
    return 100-game.peek()[1].hp;
  }
  assert.equal(damage(0),25);
  assert.equal(damage(14),0);
  const late=createDuel(court);
  advance(late,35,[null,{right:1}]);
  late.step([{fire:true,viewTick:0}]);
  advance(late,3);
  assert.equal(late.peek()[1].hp,100);
});
test('eight unique campus spawns and deterministic checkpoint recovery', () => {
  const game=createDuel(campus,null,[0,1,2,3,4,5,6,7]);
  const walker=makeWalker(campus);
  const starts=game.peek();
  assert.equal(new Set(starts.map(p=>p.x+','+p.z)).size,8);
  for (const p of starts) assert.ok(walker.clear([p.x,p.z])>0);
  const commands=starts.map((p,i)=>({yaw:p.yaw,fire:true,weapon:i%4,forward:.2,right:.1}));
  advance(game,30,commands);
  const copy=createDuel(campus,JSON.parse(JSON.stringify(game.checkpoint())));
  assert.deepEqual(advance(copy,80,commands),advance(game,80,commands));
});
