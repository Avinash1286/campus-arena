'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {on, once} = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {WebSocket} = require('ws');
const {attachVoice, createVoiceServer, PROTOCOL} = require('../server/voice');

const origin = 'https://arena.example.org';
const ask = {type: 'ask', npc: 'krishna', text: 'Hello', audio: true};
const greet = {type: 'greet', npc: 'krishna', day: 'night', approach: 'running', audio: false};

async function listen(t, respond, {prepare, ...options} = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-voice-'));
  const config = {respond, origin, limit: 300, stateDir, ...options};
  let server, host;
  const clients = new Set();
  async function close() {
    for (const client of clients) client.terminate();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    await close();
    fs.rmSync(stateDir, {recursive: true, force: true});
  });
  async function restart() {
    await close();
    if (config.origin) server = createVoiceServer(config);
    else {
      server = http.createServer();
      attachVoice(server, config);
      server.on('upgrade', (req, socket) => {
        if (!req.headers['sec-websocket-protocol']) socket.end('HTTP/1.1 426 Upgrade Required\r\n\r\n');
      });
    }
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    host = '127.0.0.1:' + server.address().port;
  }
  prepare?.(stateDir);
  await restart();
  async function connect(from = config.origin || 'http://' + host, protocol = PROTOCOL, route = '/ws') {
    const ws = new WebSocket('ws://' + host + route, protocol, {origin: from});
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    await once(ws, 'open');
    const closed = once(ws, 'close').then(([code]) => code);
    const inbox = on(ws, 'message', {close: ['close'], signal: AbortSignal.timeout(30000)});
    async function read() {
      const packet = await inbox.next();
      assert.ok(!packet.done, 'Connection closed before expected message');
      const [bytes, binary] = packet.value;
      return binary ? bytes : JSON.parse(bytes);
    }
    const send = msg => ws.send(JSON.stringify(msg));
    const turn = (options = {}) => { send({...ask, ...options}); return read(); };
    return {ws, closed, read, send, turn};
  }
  return {connect, restart, url: 'http://' + host};
}

test('standalone voice serves only health and the exact protocol, path and HTTPS origin', async t => {
  const respond = async () => 'OK';
  for (const limit of [0, 301, -1, 1.1, '3e2', '']) {
    assert.throws(() => attachVoice(http.createServer(), {respond, limit}), /VOICE_DAILY_LIMIT/);
  }
  for (const from of ['', 'http://arena.example.org', origin + '/hello', 'https://*.example.org']) {
    assert.throws(() => createVoiceServer({respond, origin: from, stateDir: os.tmpdir()}), /PUBLIC_ORIGIN/);
  }
  assert.throws(() => createVoiceServer({respond, origin, stateDir: '.'}), /VOICE_STATE_DIR/);
  const {connect, url} = await listen(t, respond);
  assert.equal(await (await fetch(url + '/healthz')).text(), 'ok\n');
  assert.equal((await fetch(url + '/healthz', {method: 'HEAD'})).status, 200);
  assert.equal((await fetch(url + '/')).status, 404);
  for (const from of ['', origin + '/path', origin + '.evil', url]) await assert.rejects(connect(from), /403/);
  await assert.rejects(connect(origin, []), /403/);
  await assert.rejects(connect(origin, 'other'), /403/);
  await assert.rejects(connect(origin, PROTOCOL, '/ws?test'), /403/);
  assert.equal((await connect()).ws.protocol, 'arena-roam-v1');
});

test('local voice accepts same-origin loopback only and leaves game upgrades alone', async t => {
  const {connect, url} = await listen(t, async () => 'OK', {origin: ''});
  await assert.rejects(connect(origin), /403/);
  await assert.rejects(connect('http://localhost'), /403/);
  await assert.rejects(connect(url, []), /426/);
  assert.equal((await connect()).ws.protocol, PROTOCOL);
});

test('invalid, oversized, binary or forged history requests never reach the responder', async t => {
  let calls = 0;
  const {connect} = await listen(t, async () => { calls++; });
  for (const msg of ['{', Buffer.from(JSON.stringify(ask)), ...[
    null, {...ask, npc: 'unknown'}, {...ask, npc: 'constructor'}, {...ask, text: ' '},
    {...ask, text: 'x'.repeat(241)}, {...ask, audio: 1}, {...ask, history: []}, {type: 'cancel', text: 'x'},
    {...greet, text: 'Say this'}, {...greet, history: []}, {...greet, npc: '__proto__'},
    {...greet, approach: 'teleporting'}, {...greet, approach: ['running']}, {...greet, audio: 1},
    {...greet, day: 'dusk'}, {...greet, day: 'night'.repeat(250)}, {...greet, day: undefined}
  ].map(m => JSON.stringify(m))]) {
    const client = await connect();
    client.ws.send(msg);
    assert.equal((await client.read()).type, 'error');
    assert.equal(await client.closed, 1008);
  }
  assert.equal(calls, 0);
});

test('a greeting has only scene context and starts the same two-turn conversation as a player question', async t => {
  const seen = [];
  const {connect} = await listen(t, async ({text, greeting, history, caption, voice}) => {
    seen.push({text, greeting, history});
    if (!greeting) return 'Got it.';
    caption('Up late?');
    voice(Buffer.from('clip'));
    return 'Up late?';
  });
  const client = await connect();
  client.send(greet);
  assert.deepEqual(await client.read(), {type: 'caption', text: 'Up late?'});
  assert.deepEqual(await client.read(), {type: 'done'});
  client.send(greet);
  assert.match((await client.read()).message, /already/);
  for (const text of ['Yes', 'Why?', 'Oh']) assert.equal((await client.turn({text})).type, 'done');
  const opening = {text: null, reply: 'Up late?'};
  const prior = text => ({text, reply: 'Got it.'});
  assert.deepEqual(seen, [
    {text: null, greeting: {day: 'night', approach: 'running'}, history: []},
    {text: 'Yes', greeting: undefined, history: [opening]},
    {text: 'Why?', greeting: undefined, history: [opening, prior('Yes')]},
    {text: 'Oh', greeting: undefined, history: [prior('Yes'), prior('Why?')]}
  ]);
  client.send({...greet, npc: 'maya', audio: true});
  assert.equal((await client.read()).type, 'caption');
  assert.deepEqual(await client.read(), Buffer.from('clip'));
  assert.equal((await client.read()).type, 'done');
  assert.deepEqual(seen.at(-1).history, []);
});

test('only admitted greetings count against the same durable budget as questions, including failures', async t => {
  let calls = 0;
  const {connect, restart} = await listen(t, async () => {
    if (++calls === 1) throw Error('Provider unavailable');
    return 'Answer';
  }, {limit: 3});
  const client = await connect();
  client.send(greet);
  assert.match((await client.read()).message, /unavailable/);
  client.send(greet);
  assert.match((await client.read()).message, /already/);
  assert.equal((await client.turn({npc: 'maya'})).type, 'done');
  client.send({...greet, npc: 'maya'});
  assert.match((await client.read()).message, /already/);
  client.send({...greet, npc: 'tara'});
  assert.equal((await client.read()).type, 'done');
  await restart();
  assert.match((await (await connect()).turn()).message, /daily/i);
  assert.equal(calls, 3);
});

test('a burst of greetings leaves room for direct questions and releases slots on completion', async t => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const {connect} = await listen(t, async ({greeting, caption}) => {
    if (greeting) {
      caption('Started');
      await pending;
    }
    return 'Answer';
  });
  const [a, b, c] = await Promise.all([connect(), connect(), connect()]);
  for (const client of [a, b]) {
    client.send(greet);
    assert.equal((await client.read()).type, 'caption');
  }
  c.send(greet);
  assert.match((await c.read()).message, /busy/);
  assert.equal((await c.turn({npc: 'maya'})).type, 'done');
  release();
  for (const client of [a, b]) assert.equal((await client.read()).type, 'done');
  c.send(greet);
  assert.equal((await c.read()).type, 'caption');
  assert.equal((await c.read()).type, 'done');
});

test('ordered captions and audio, with just two turns of memory per NPC per socket', async t => {
  const seen = [];
  const {connect} = await listen(t, async ({npc, text, audio, caption, voice, history}) => {
    seen.push({npc, text, audio, history});
    for (const word of ['One.', 'Two.']) { caption(word); voice(Buffer.from(word)); }
    return 'Reply ' + text;
  });
  const a = await connect(), b = await connect();
  const long = '🙂'.repeat(240);
  for (const [client, npc, text, audio] of [
    [a, 'maya', long, true], [a, 'maya', 'b', false], [a, 'maya', 'c', true],
    [a, 'nisha', 'd', true], [b, 'maya', 'e', true], [a, 'maya', 'f', true]
  ]) {
    client.send({...ask, npc, text, audio});
    for (const word of ['One.', 'Two.']) {
      assert.deepEqual(await client.read(), {type: 'caption', text: word});
      if (audio) assert.deepEqual(await client.read(), Buffer.from(word));
    }
    assert.deepEqual(await client.read(), {type: 'done'});
  }
  assert.equal(seen[1].audio, false);
  const prior = text => ({text, reply: 'Reply ' + text});
  assert.deepEqual(seen.map(s => s.history), [
    [], [prior(long)], [prior(long), prior('b')], [], [], [prior('b'), prior('c')]
  ]);
});

test('a failed turn still counts across reconnects and restarts until UTC midnight', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2027-01-01T23:59:59Z')});
  let calls = 0;
  const {connect, restart} = await listen(t, async () => {
    if (++calls === 1) throw Error('private provider details');
    return 'OK';
  }, {limit: 1});
  const failure = await (await connect()).turn();
  assert.equal(failure.type, 'error');
  assert.doesNotMatch(failure.message, /private/);
  await restart();
  const next = await connect();
  assert.match((await next.turn()).message, /daily/i);
  assert.equal(calls, 1);
  t.mock.timers.tick(1000);
  assert.equal((await next.turn()).type, 'done');
  assert.equal(calls, 2);
});

test('the 12-turn minute survives restart and UTC midnight, then expires one request at a time', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2027-01-01T23:59:55Z')});
  let calls = 0;
  const {connect, restart} = await listen(t, async () => { calls++; return 'OK'; });
  for (let i = 0; i < 2; i++) {
    const client = await connect();
    for (let turn = 0; turn < 6; turn++) {
      assert.equal((await client.turn()).type, 'done');
      if (i === 0 && turn === 0) t.mock.timers.tick(1000);
    }
    assert.match((await client.turn()).message, /minute/);
  }
  t.mock.timers.tick(4000);
  await restart();
  assert.match((await (await connect()).turn()).message, /minute/);
  assert.equal(calls, 12);
  t.mock.timers.tick(54_999);
  const next = await connect();
  assert.match((await next.turn()).message, /minute/);
  t.mock.timers.tick(1);
  assert.equal((await next.turn()).type, 'done');
  assert.match((await next.turn()).message, /minute/);
  assert.equal(calls, 13);
});

test('300 admitted turns exhaust a rolling 24 hours through midnight and restart', async t => {
  const start = Date.parse('2027-01-01T23:40:00Z');
  t.mock.timers.enable({apis: ['Date'], now: start});
  t.mock.method(performance, 'now', () => Date.now() - start);
  let calls = 0;
  const {connect, restart} = await listen(t, async () => { calls++; return 'OK'; });
  const pair = [await connect(), await connect()];
  for (let minute = 0; minute < 25; minute++) {
    for (const client of pair) {
      for (let turn = 0; turn < 6; turn++) assert.equal((await client.turn()).type, 'done');
    }
    t.mock.timers.tick(60_000);
  }
  await restart();
  const next = await connect();
  assert.match((await next.turn()).message, /daily/i);
  t.mock.timers.tick((24 * 60 - 25) * 60_000 - 1);
  assert.match((await next.turn()).message, /daily/i);
  assert.equal(calls, 300);
  t.mock.timers.tick(1);
  assert.equal((await next.turn()).type, 'done');
  assert.equal(calls, 301);
});

test('upgrading a UTC-only database conservatively carries recent usage into rolling windows', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2027-01-02T00:00:01Z')});
  const {connect, restart} = await listen(t, async () => 'OK', {
    prepare(stateDir) {
      const {DatabaseSync} = require('node:sqlite');
      const db = new DatabaseSync(path.join(stateDir, 'turns.sqlite'));
      db.exec("CREATE TABLE usage (day TEXT PRIMARY KEY, turns INTEGER NOT NULL);" +
        "INSERT INTO usage VALUES ('2027-01-01', 299), ('2026-12-31', 300)");
      db.close();
    }
  });
  assert.match((await (await connect()).turn()).message, /minute/);
  t.mock.timers.tick(60_000);
  await restart();
  const next = await connect();
  assert.equal((await next.turn()).type, 'done');
  assert.match((await next.turn()).message, /daily/i);
});

test('the open connection cap applies across sockets', async t => {
  const {connect} = await listen(t, async () => 'OK');
  await Promise.all(Array.from({length: 16}, () => connect()));
  await assert.rejects(connect(), /403/);
});

test('in-flight turns are bounded and cancellation, disconnect and timeout abort work', async t => {
  const signals = [];
  const {connect} = await listen(t, async ({signal, caption}) => {
    signals.push(signal);
    caption('Started');
    await once(signal, 'abort');
    caption('Too late');
    return 'Late';
  }, {timeoutMs: 500});
  const [a, b, c, d] = await Promise.all(Array.from({length: 4}, () => connect()));
  for (const client of [a, b, c]) assert.equal((await client.turn()).type, 'caption');
  assert.match((await d.turn()).message, /busy/);
  assert.equal(signals.length, 3);
  a.send({type: 'cancel'});
  b.ws.terminate();
  assert.equal(await a.closed, 1000);
  assert.match((await c.read()).message, /timed out/);
  assert.ok(signals.every(s => s.aborted));
});

test('idle connections close without a turn', async t => {
  const {connect} = await listen(t, async () => 'OK', {idleMs: 50});
  assert.equal(await (await connect()).closed, 1000);
});
