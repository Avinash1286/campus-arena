'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {on, once} = require('node:events');
const {WebSocket} = require('ws');
const {createServer} = require('../tools/serve-arena.js');
const {attachMultiplayer} = require('../server/multiplayer.js');
const {Room, TICK_RATE, wire} = require('../server/rooms.js');
const {chase, shot} = require('./pursuit');
const world = require('../dist/arena/world.json');

const clients = new Set();
let origin, endpoint;
async function listen(t, maxRooms = 1) {
  const server = createServer();
  const sockets = attachMultiplayer(server, world, {maxRooms});
  t.after(async () => {
    for (const socket of clients) socket.terminate();
    clients.clear();
    const closed = once(sockets, 'close');
    server.close();
    await closed;
    assert.equal(sockets.clients.size, 0);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  origin = 'http://' + host;
  endpoint = 'ws://' + host + '/ws';
  return sockets;
}

// Queue frames from the start so back-to-back welcome and state messages are safe.
async function enter(options, socketOptions) {
  const socket = new WebSocket(endpoint, {origin, ...socketOptions});
  clients.add(socket);
  const inbox = on(socket, 'message', {close: ['close'], signal: AbortSignal.timeout(20000)});
  const closed = once(socket, 'close').then(([code]) => code);
  const send = data => socket.send(JSON.stringify(data));
  async function next(accept) {
    for (;;) {
      const {done, value} = await inbox.next();
      assert.ok(!done, 'Socket closed before the expected message');
      const packet = JSON.parse(value[0].toString());
      if (options.compact && packet.match) assert.equal(packet.wire, 1);
      const message = wire.expand(packet);
      if (accept(message)) return message;
      assert.notEqual(message.type, 'error', message.message);
    }
  }
  const state = (phase, filter = () => true) =>
    next(m => m.type === 'state' && m.phase === phase && filter(m));
  await once(socket, 'open');
  send({type: 'enter', version: wire.VERSION, ...options});
  return {socket, closed, send, state, next, first: await next(() => true)};
}

async function rejected(options, pattern) {
  const peer = await enter(options);
  assert.equal(peer.first.type, 'error');
  assert.match(peer.first.message, pattern);
  assert.equal(await peer.closed, 1008);
}

const ready = {type: 'ready', value: true}, loaded = {type: 'loaded'};
const pulse = {type: 'input', forward: 0, right: 0, yaw: 0, pitch: 0, fire: true};

// Follow the same walkable routes a practice bot uses, steering only with
// inputs from the latest snapshot. Stop to aim when the target is visible.
function pursue({round, match}, seq) {
  const [me, rival] = match.players;
  const aim = shot(me, rival);
  const action = aim || chase(me, rival);
  return {type: 'input', round, seq, ...action, fire: !!aim && Math.hypot(me.vx, me.vz) < 1};
}

test('rejects foreign origins, obsolete clients and missing rooms', async t => {
  await listen(t);
  const foreign = new WebSocket(endpoint, {origin: 'https://example.invalid'});
  clients.add(foreign);
  await assert.rejects(once(foreign, 'open'), /403/);
  await rejected({version: 0, create: true}, /refresh/i);
  await rejected({code: 'NOTAROOM'}, /not found/i);
});

test('friends join by invite, score, reconnect after a pause and leave', async t => {
  // Use a repeatable campus rotation so a real-time approach fits the socket deadline.
  t.mock.method(crypto, 'getRandomValues', bytes => bytes.fill(30));
  await listen(t);
  const host = await enter({create: true, capacity: 2, name: 'Mint'});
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
  const [initial, rival] = active.match.players;
  assert.equal(shot(initial, rival), null, 'the duel must start behind cover');
  let seq = 0, a = active;
  while (!a.match.players[0].score) {
    host.send(pursue(a, ++seq));
    a = await host.state('play');
  }
  const b = await friend.state('play', s => s.match.players[0].score === 1);
  const shooter = a.match.players[0];
  assert.ok(Math.hypot(shooter.x - initial.x, shooter.z - initial.z) > 5);
  assert.ok(a.ack > 0);
  assert.equal(shooter.hits, 4);
  assert.equal(b.match.players[1].hp, 0);

  friend.socket.terminate();
  const paused = await host.state('paused');
  assert.equal(paused.peers[1].connected, false);
  await rejected({code, token: 'wrong'}, /in progress/i);
  const back = await enter({code, token: friend.first.token});
  assert.equal(back.first.restored, true);
  assert.notEqual(back.first.token, friend.first.token);
  assert.equal(back.first.id, 1);
  back.send(loaded);
  const resuming = await back.state('countdown');
  assert.equal(resuming.match.tick, paused.match.tick);
  assert.equal(resuming.match.players[1].away, false);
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
  const spawn = state.match.players[1];
  for (let i = 0; i < 180 * TICK_RATE; i++) {
    const now = 3000 + i * 1000 / TICK_RATE;
    if (i > 0 && i % 3 === 1 && !state.match.players[0].score) room.command(0, pursue(state, i), now);
    room.advance(now);
  }
  assert.equal(state.phase, 'end');
  assert.equal(state.match.winner, 0);
  // Neither player moved after the elimination. The second player should
  // have returned away from the old lane and out of the winner's sight.
  const [winner, returned] = state.match.players;
  assert.equal(returned.hp, 100);
  assert.ok(Math.hypot(returned.x - spawn.x, returned.z - spawn.z) > 30);
  assert.equal(shot(winner, returned), null);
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

test('eight live sockets, mixed packet formats, mid-round return and seat limit', async t => {
  await listen(t);
  const host = await enter({create:true, compact:true, mode:'teams'});
  const code = host.first.code;
  const guests = await Promise.all(Array.from({length:7},(_,i)=>enter({code,compact:i%2===0})));
  const party = [host,...guests].sort((a,b)=>a.first.id-b.first.id);
  assert.equal(new Set(party.map(p=>p.first.id)).size,8);
  await rejected({code},/full/i);
  for (const p of party) {p.send(loaded); p.send(ready);}
  const views = await Promise.all(party.map(p=>p.state('play')));
  for (const v of views) {
    assert.equal(v.mode,'teams');
    assert.equal(v.peers.length,8);
    assert.deepEqual(v.match.players.map(p=>p.team),[0,1,0,1,0,1,0,1]);
  }
  const round=views[0].round;
  for(const p of party) {
    const yaw=views[0].match.players[p.first.id].yaw;
    p.send({...pulse,fire:false,forward:1,yaw,round,seq:1,weapon:0,pulses:[]});
  }
  await Promise.all(party.map(p=>p.state('play',v=>v.ack===1 && v.match.players.every(
    q=>Math.hypot(q.vx,q.vz)>0
  ))));
  const away=party.pop();
  away.socket.terminate();
  const view=await host.state('play',m=>m.match.players[7].away);
  assert.equal(view.round, round);
  const back=await enter({code,token:away.first.token,compact:true});
  assert.equal(back.first.id,7);
  assert.equal(back.first.restored,true);
  back.send(loaded);
  const resumed=await back.state('play',m=>!m.match.players[7].away);
  assert.equal(resumed.round,round);
  assert.ok(resumed.match.tick>=view.match.tick);
  // With the server full, the new connection can arrive before the old one closes.
  const fresh=await enter({code,token:back.first.token});
  assert.equal(fresh.first.id,7);
  assert.equal(fresh.first.restored,true);
  assert.notEqual(fresh.first.token,back.first.token);
  assert.equal(await back.closed,1008);
  await rejected({code,token:back.first.token},/already rejoined/i);
  fresh.send(loaded);
  const live=await fresh.state('play',m=>!m.match.players[7].away);
  assert.equal(live.round,round);
  assert.ok(live.peers.every(p=>p.connected));
  party.push(fresh);
  for(const p of party)p.send({type:'leave'});
  for(const p of party)assert.equal(await p.closed,1000);
  await rejected({code},/not found/i);
});

test('refresh in the lobby keeps one seat and a late close cannot displace its owner', async t => {
  await listen(t);
  const old = await enter({create: true, name: 'Mint'});
  const {code, token} = old.first;
  const fresh = await enter({code, token, name: 'Other'});
  assert.equal(fresh.first.restored, true);
  assert.equal(fresh.first.id, old.first.id);
  assert.notEqual(fresh.first.token, token);
  assert.equal(await old.closed, 1008);
  await rejected({code, token}, /already rejoined/i);
  fresh.send(loaded);
  const view = await fresh.state('lobby', s => s.peers[0].loaded);
  assert.equal(view.peers[0].name, 'Mint');
  assert.equal(view.peers[0].connected, true);
  assert.equal(view.peers[1], null);
});

test('idle expiry frees capacity and leaves a newer room connected', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await listen(t, 2);
  const old = await enter({create: true});
  const friend = await enter({code: old.first.code});
  now = 15 * 60_000;
  const active = await enter({create: true});
  await rejected({create: true}, /busy/i);
  now = 30 * 60_000 + 100;
  const fresh = await enter({create: true});
  assert.equal(fresh.first.type, 'welcome');
  for (const p of [old, friend]) {
    const error = await p.next(m => m.type === 'error');
    assert.match(error.message, /expired/i);
    assert.equal(await p.closed, 1008);
  }
  await rejected({code: old.first.code}, /not found/i);
  active.send(loaded);
  const live = await active.state('lobby', s => s.peers[0].loaded);
  assert.equal(live.peers[0].connected, true);
  assert.equal(live.peers[1], null);
});

test('a missed heartbeat reserves the seat for 20 seconds then clears an empty room', {timeout: 10000}, async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({apis: ['setInterval']});
  const sockets = await listen(t);
  const old = await enter({create: true}, {autoPong: false});
  const closed = once([...sockets.clients][0], 'close');
  const ping = once(old.socket, 'ping');
  t.mock.timers.tick(5000);
  await ping;
  t.mock.timers.tick(5000);
  await closed;
  assert.equal(await old.closed, 1006);
  now = 19_900;
  await rejected({create: true}, /busy/i);
  now = 20_100;
  await rejected({code: old.first.code}, /not found/i);
  assert.equal((await enter({create: true})).first.type, 'welcome');
});

test('a server stall cannot backdate new movement or let a packet burst accelerate play', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const sockets = await listen(t);
  const host = await enter({create: true});
  const friend = await enter({code: host.first.code});
  for (const p of [host, friend]) { p.send(loaded); p.send(ready); }
  await host.state('countdown');
  now = 3000;
  const start = await host.state('play');
  assert.equal(start.match.tick, 1);
  now += 50;
  for (let seq = 1; seq <= 20; seq++) {
    host.send({...pulse, round: start.round, seq, forward: 1, fire: false});
  }
  host.send({type: 'ping', sent: 42});
  const past = await host.state('play');
  assert.equal(past.match.tick, 3);
  assert.equal(past.ack, 0);
  assert.equal(past.match.players[0].z, start.match.players[0].z);
  assert.equal((await host.next(m => m.type === 'pong')).sent, 42);
  now += 34;
  const current = await host.state('play');
  assert.equal(current.match.tick, 6);
  assert.equal(current.ack, 20);
  assert.equal(current.repeated, 1);
  assert.ok(current.match.players[0].z < past.match.players[0].z);

  // Simulate a temporarily backed-up TCP send queue on just the host.
  let buffered = 16 * 1024;
  t.mock.getter([...sockets.clients][0], 'bufferedAmount', () => buffered);
  now += 5000;
  const other = await friend.state('play', s => s.match.tick > 6);
  assert.equal(other.match.tick, 9);
  host.send({type: 'ping', sent: 43});
  assert.equal((await host.next(() => true)).type, 'pong');
  buffered = 0;
  now += 50;
  assert.equal((await host.state('play')).match.tick, 12);
});
