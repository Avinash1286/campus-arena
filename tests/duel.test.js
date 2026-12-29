'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createDuel, TICK_RATE} = require('../server/duel.js');
const {stepMove} = require('../src/arena/movement.js');
const {makeWalker} = require('../src/walk/core.js');
const campus = require('../build/walk/world.json');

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
    const state = advance(game, 19, [{yaw, fire: true}]);
    assert.equal(state.players[0].score, score);
    assert.equal(state.players[0].hits, score * 4);
    assert.equal(state.players[1].respawn, 90);
    if (score < 5) advance(game, 150);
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
  assert.deepEqual([p.hp, p.score, p.ammo, p.pitch], [100, 0, 20, 1.2]);
  assert.equal(second.snapshot().tick, 0);
});

test('pitch, horizontal aim, intervening blocks and elevation all affect tags', () => {
  function damage(changes, shot = fire) {
    return 100 - advance(createDuel({...court, ...changes}), 1, [shot]).players[1].hp;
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

test('five pulses per second, manual reload and automatic empty reload', () => {
  const duel = createDuel(court);
  const p = (n, input) => advance(duel, n, [input]).players[0];
  assert.equal(p(30, miss).shots, 5);
  assert.equal(p(1, {reload: true}).reload, 45);
  assert.equal(p(44, miss).ammo, 15);
  assert.equal(p(1).ammo, 20);
  const empty = p(115, miss);
  assert.deepEqual([empty.shots, empty.hits, empty.ammo, empty.reload], [25, 0, 0, 45]);
  assert.equal(p(44, miss).shots, 25);
  assert.equal(p(1, miss).ammo, 19);
});

test('respawn takes 90 ticks, protection expires or drops as soon as the player fires', () => {
  for (const retaliate of [true, false]) {
    const game = createDuel(court);
    advance(game, 19, [fire]);
    const down = advance(game, 89, [null, fire]).players[1];
    assert.deepEqual([down.respawn, down.hp, down.shots], [1, 0, 0]);
    const [a, b] = advance(game, 1).players;
    assert.deepEqual([b.hp, b.ammo, b.protection], [100, 20, 60]);
    const shot = {fire: true, yaw: Math.atan2(b.x - a.x, a.z - b.z)};
    assert.equal(advance(game, 1, [shot]).players[1].hp, 100);
    advance(game, retaliate ? 5 : 58);
    const result = advance(game, 1, [shot, retaliate ? fire : null]);
    assert.equal(result.players[1].hp, 75);
    assert.equal(result.players[0].hp, retaliate ? 75 : 100);
  }
});

test('simultaneous tags count for both players and a tied three-minute round freezes', () => {
  const duel = createDuel(court);
  assert.deepEqual(advance(duel, 19, [fire, fire]).players.map(p => p.score), [1, 1]);
  assert.equal(advance(duel, 5400 - 20).winner, null);
  const end = advance(duel, 1);
  assert.deepEqual([end.tick, end.ticksLeft, end.winner], [5400, 0, -1]);
  assert.deepEqual(advance(duel, 100, [fire, fire]), end);
});

test('the higher score wins when time runs out', () => {
  const game = createDuel(court);
  advance(game, 19, [null, fire]);
  assert.equal(advance(game, 5400 - 19).winner, 1);
});
