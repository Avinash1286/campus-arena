'use strict';
const {test, before, after, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const {on, once} = require('node:events');
const {WebSocket} = require('ws');
const {createServer} = require('../tools/serve-arena.js');
const {attachMultiplayer} = require('../server/multiplayer.js');
const {Room, TICK_RATE} = require('../server/rooms.js');
const world = require('../dist/arena/world.json');

const server = createServer(), clients = new Set();
let origin, endpoint;
before(async () => {
  attachMultiplayer(server, world);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  origin = 'http://' + host;
  endpoint = 'ws://' + host + '/ws';
});
afterEach(() => {
  for (const socket of clients) socket.terminate();
  clients.clear();
});
after(() => new Promise(resolve => server.close(resolve)));

// Queue frames from the start so back-to-back welcome and state messages are safe.
async function enter(options) {
  const socket = new WebSocket(endpoint, {origin});
  clients.add(socket);
  const inbox = on(socket, 'message', {close: ['close'], signal: AbortSignal.timeout(20000)});
  const closed = once(socket, 'close').then(([code]) => code);
  const send = data => socket.send(JSON.stringify(data));
  async function next(accept) {
    for (;;) {
      const {done, value} = await inbox.next();
      assert.ok(!done, 'Socket closed before the expected message');
      const message = JSON.parse(value[0].toString());
      if (accept(message)) return message;
      assert.notEqual(message.type, 'error', message.message);
    }
  }
  const state = (phase, filter = () => true) =>
    next(m => m.type === 'state' && m.phase === phase && filter(m));
  await once(socket, 'open');
  send({type: 'enter', version: 1, ...options});
  return {socket, closed, send, state, first: await next(() => true)};
}

async function rejected(options, pattern) {
  const peer = await enter(options);
  assert.equal(peer.first.type, 'error');
  assert.match(peer.first.message, pattern);
  assert.equal(await peer.closed, 1008);
}

const ready = {type: 'ready', value: true}, loaded = {type: 'loaded'};
const pulse = {type: 'input', forward: 0, right: 0, yaw: 0, pitch: 0, fire: true};

test('rejects foreign origins, obsolete clients and missing rooms', async () => {
  const foreign = new WebSocket(endpoint, {origin: 'https://example.invalid'});
  clients.add(foreign);
  await assert.rejects(once(foreign, 'open'), /403/);
  await rejected({version: 0, create: true}, /refresh/i);
  await rejected({code: 'NOTAROOM'}, /not found/i);
});

test('friends join by invite, score, reconnect after a pause and leave', async () => {
  const host = await enter({create: true, name: 'Mint'});
  const {code, inviteOrigin} = host.first;
  assert.equal(host.first.type, 'welcome');
  assert.equal(host.first.id, 0);
  assert.match(code, /^[A-Z2-9]{8}$/);
  const invite = new URL('/#join=' + code, inviteOrigin || origin);
  const page = await fetch(invite);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /rooms\.js/);
  const friend = await enter({code: new URLSearchParams(invite.hash.slice(1)).get('join'), name: 'Gold'});
  assert.equal(friend.first.id, 1);
  assert.equal(friend.first.code, code);
  assert.notEqual(friend.first.token, host.first.token);
  await rejected({code}, /full/i);

  host.send(loaded);
  host.send(ready);
  friend.send(loaded);
  const lobby = await host.state('lobby', s => s.peers[0].ready && s.peers[1]?.loaded);
  assert.deepEqual(lobby.peers.map(p => p.name), ['Mint', 'Gold']);
  assert.equal(lobby.peers[1].ready, false);
  assert.equal(lobby.match, null);
  assert.ok(!JSON.stringify(lobby).includes(friend.first.token));
  friend.send(ready);
  const start = await host.state('countdown');
  assert.ok(start.wait > 0 && start.wait <= 3000);
  assert.equal(start.match.tick, 0);
  const active = await host.state('play');
  assert.equal(active.round, start.round);
  let seq = 0;
  const fire = setInterval(() => host.send({...pulse, round: active.round, seq: ++seq}), 50);
  try {
    const scored = s => s.match.players[0].score === 1;
    const a = await host.state('play', scored), b = await friend.state('play', scored);
    assert.ok(a.ack > 0);
    assert.equal(a.match.players[0].hits, 4);
    assert.equal(b.match.players[1].hp, 0);
  } finally { clearInterval(fire); }

  friend.socket.terminate();
  const paused = await host.state('paused');
  assert.equal(paused.peers[1].connected, false);
  await rejected({code, token: 'wrong'}, /full/i);
  const back = await enter({code, token: friend.first.token});
  assert.equal(back.first.restored, true);
  assert.notEqual(back.first.token, friend.first.token);
  assert.equal(back.first.id, 1);
  back.send(loaded);
  const resuming = await back.state('countdown');
  assert.deepEqual(resuming.match, paused.match);
  assert.equal(resuming.peers[1].name, 'Gold');
  assert.ok(resuming.round > active.round);
  const resumed = await host.state('play');
  assert.ok(resumed.match.tick > paused.match.tick);
  assert.equal(resumed.match.players[0].score, 1);
  assert.equal(resumed.ack, 0);

  back.send({type: 'leave'});
  assert.equal(await back.closed, 1000);
  const reset = await host.state('lobby');
  assert.equal(reset.peers[1], null);
  assert.equal(reset.match, null);
  host.send({type: 'leave'});
  assert.equal(await host.closed, 1000);
  await rejected({code}, /not found/i);
});

test('a rematch needs both players and starts with fresh scores and input sequence', () => {
  // Advance the actual room with a simulated clock instead of waiting three minutes.
  const room = new Room('TESTROOM', world, 0);
  let state;
  for (const id of [0, 1]) {
    room.enter(message => { state = message; }, 'Player ' + id, null, 0);
    room.command(id, loaded, 0);
    room.command(id, ready, 0);
  }
  const first = state.round;
  for (let i = 0; i < 180 * TICK_RATE; i++) {
    const now = 3000 + i * 1000 / TICK_RATE;
    if (i > 0 && i <= 20) room.command(0, {...pulse, round: first, seq: i}, now);
    room.advance(now);
  }
  assert.equal(state.phase, 'end');
  assert.equal(state.match.winner, 0);
  room.command(0, ready, 183000);
  assert.equal(state.phase, 'end');
  room.command(1, ready, 183000);
  assert.equal(state.phase, 'countdown');
  assert.equal(state.round, first + 1);
  assert.equal(state.match.tick, 0);
  assert.deepEqual(state.match.players.map(p => p.score), [0, 0]);
  room.advance(186000);
  room.command(0, {...pulse, round: first, seq: 100}, 186010);
  room.advance(186034);
  assert.equal(state.match.players[0].shots, 0);
  room.command(0, {...pulse, round: state.round, seq: 1}, 186050);
  room.advance(186067);
  room.advance(186100);
  assert.equal(state.match.players[0].shots, 1);
});
