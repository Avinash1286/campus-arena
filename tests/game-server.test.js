'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {on, once} = require('node:events');
const {WebSocket} = require('ws');
const {gameOptions, start} = require('../tools/serve-arena');
const {VERSION} = require('../server/rooms');

const origin = 'https://arena.example.org';
const env = {GAME_ONLY: '1', MAX_ROOMS: '10', PUBLIC_ORIGIN: origin};

test('game server settings fail closed and preserve the combined server defaults', () => {
  assert.deepEqual(gameOptions({}), {gameOnly: false, maxRooms: 128, origin: ''});
  assert.deepEqual(gameOptions({...env, PUBLIC_ORIGIN: origin + '/'}), {gameOnly: true, maxRooms: 10, origin});
  for (const max of ['', '-1', '0', '1.2', '1e3', '1 room', '9007199254740992']) {
    assert.throws(() => gameOptions({...env, MAX_ROOMS: max}), /MAX_ROOMS/);
  }
  assert.throws(() => gameOptions({...env, GAME_ONLY: 'true'}), /GAME_ONLY/);
  for (const url of [undefined, 'http://arena.example.org', '*', 'https://*.example.org', 'https://user@example.org',
    'https://bad host', origin + '/path', origin + '?a', origin + '#fragment', origin + '/..']) {
    assert.throws(() => gameOptions({...env, PUBLIC_ORIGIN: url}), /PUBLIC_ORIGIN/);
  }
});

async function launch(t, maxRooms) {
  const logs = [];
  t.mock.method(console, 'log', message => logs.push(message));
  const open = new Set();
  const signals = process.listeners('SIGUSR2');
  const server = start({host: '127.0.0.1', port: 0}, {env: {...env, MAX_ROOMS: String(maxRooms)}});
  t.after(async () => {
    for (const ws of open) ws.terminate();
    await new Promise(resolve => server.close(resolve));
    assert.deepEqual(process.listeners('SIGUSR2'), signals);
  });
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const url = 'ws://' + host + '/ws';
  async function enter(data) {
    const ws = new WebSocket(url, {origin});
    open.add(ws);
    ws.on('close', () => open.delete(ws));
    await once(ws, 'open');
    const first = once(ws, 'message');
    ws.send(JSON.stringify({type: 'enter', version: VERSION, ...data}));
    const [bytes] = await first;
    return {ws, message: JSON.parse(bytes)};
  }
  return {host, url, enter, logs, signals};
}

test('the game-only launcher isolates assets, enforces ten rooms, and drains without evicting players',
  {timeout: 15000}, async t => {
    const {host, url, enter, logs, signals} = await launch(t, 10);
    const get = (path, method) => fetch('http://' + host + path, {method});
    const health = await get('/healthz');
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal(await health.text(), 'ok\n');
    assert.equal((await get('/healthz', 'HEAD')).status, 200);
    assert.equal((await get('/healthz', 'POST')).status, 405);
    for (const path of ['/', '/ws', '/world.json', '/network.js', '/walk/', '/passport/', '/healthz/']) {
      assert.equal((await get(path)).status, 404);
    }
    for (const from of [undefined, 'https://' + host, origin + '.example.com', origin + '/path']) {
      await assert.rejects(once(new WebSocket(url, {origin: from}), 'open'), /403/);
    }
    const create = () => enter({create: true, name: 'PrivatePlayer'});
    const rooms = await Promise.all(Array.from({length: 10}, create));
    for (const {message} of rooms) {
      assert.equal(message.type, 'welcome');
      assert.equal(message.inviteOrigin, origin);
    }
    assert.match((await create()).message.message, /busy/i);
    const {code, token} = rooms[0].message;
    const joining = await enter({code});
    assert.equal(joining.message.type, 'welcome');

    // Invoke only the server handler. The test runner may also have a
    // process-wide diagnostic report handler installed for this signal.
    const handlers = process.listeners('SIGUSR2').filter(fn => !signals.includes(fn));
    assert.equal(handlers.length, 1);
    handlers[0]();
    const stats = JSON.parse(logs.at(-1));
    assert.equal(stats.rooms, 10);
    assert.equal(stats.seats, 11);
    assert.equal(stats.connected, 11);
    assert.equal(stats.draining, true);
    assert.ok(Number.isFinite(stats.cpuPercentOfCore));
    assert.ok(Number.isFinite(stats.tickWorkP95Ms));
    assert.ok(Number.isInteger(stats.ticks));
    assert.ok(Number.isFinite(stats.eventLoopLagP95Ms));
    for (const privateValue of [code, token, 'PrivatePlayer']) assert.ok(!logs.join('').includes(privateValue));
    assert.match((await create()).message.message, /maintenance/i);
    const back = await enter({code, token});
    assert.equal(back.message.restored, true);
    assert.equal(joining.ws.readyState, WebSocket.OPEN);
  });

test('30 active eight-player rooms reject room 31 and allow a reconnect at 240 seats',
  {timeout: 30000}, async t => {
    const {enter} = await launch(t, 30);
    const rooms = await Promise.all(Array.from({length: 30}, async () => {
      const host = await enter({create: true, capacity: 8, mode: 'teams'});
      assert.equal(host.message.type, 'welcome');
      const guests = await Promise.all(Array.from({length: 7}, () => enter({code: host.message.code})));
      return [host, ...guests];
    }));
    assert.equal(new Set(rooms.map(room => room[0].message.code)).size, 30);

    async function play({ws, message}) {
      assert.equal(message.type, 'welcome');
      ws.send(JSON.stringify({type: 'loaded'}));
      if (!message.restored) ws.send(JSON.stringify({type: 'ready', value: true}));
      for await (const [bytes] of on(ws, 'message', {close: ['close']})) {
        const state = JSON.parse(bytes);
        if (state.type !== 'state' || state.phase !== 'play') continue;
        assert.equal(state.peers.length, 8);
        if (state.peers.every(p => p?.connected && p.loaded)) return state.round;
      }
      assert.fail('Disconnected before all eight players entered play');
    }

    const players = rooms.flat();
    assert.equal(players.length, 240);
    const rounds = await Promise.all(players.map(play));
    const extra = await enter({create: true});
    assert.equal(extra.message.type, 'error');
    assert.match(extra.message.message, /busy/i);

    // A browser refresh can reconnect before its old connection closes.
    const old = players[0];
    const closed = once(old.ws, 'close');
    const {code, token, id} = old.message;
    const back = await enter({code, token});
    assert.equal(back.message.restored, true);
    assert.equal(back.message.id, id);
    assert.notEqual(back.message.token, token);
    assert.equal((await closed)[0], 1008);
    assert.equal(await play(back), rounds[0]);
    assert.ok(players.slice(1).every(p => p.ws.readyState === WebSocket.OPEN));
  });
