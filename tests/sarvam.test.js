'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter, on, once} = require('node:events');
const {WebSocket, WebSocketServer} = require('ws');
const {openSpeech} = require('../server/sarvam');

const final = {type: 'event', data: {event_type: 'final'}};
const audio = bytes => ({
  type: 'audio', data: {content_type: 'audio/pcm', audio: Buffer.from(bytes).toString('base64')}
});

function checkWav(bytes, samples) {
  assert.ok(Buffer.isBuffer(bytes));
  assert.equal(bytes.length, 44 + samples.length);
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.readUInt32LE(4), 36 + samples.length);
  assert.equal(bytes.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(bytes.readUInt32LE(16), 16);
  assert.equal(bytes.readUInt16LE(20), 1);
  assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt32LE(24), 24000);
  assert.equal(bytes.readUInt32LE(28), 48000);
  assert.equal(bytes.readUInt16LE(32), 2);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.toString('ascii', 36, 40), 'data');
  assert.equal(bytes.readUInt32LE(40), samples.length);
  assert.deepEqual([...bytes.subarray(44)], samples);
}

test('Sarvam preconnects with server credentials and plays PCM before final', {timeout: 5000}, async t => {
  const server = new WebSocketServer({host: '127.0.0.1', port: 0});
  t.after(() => {
    for (const peer of server.clients) peer.terminate();
    server.close();
  });
  await once(server, 'listening');
  const connection = once(server, 'connection');
  const first = Promise.withResolvers();
  const chunks = [];
  let endpoint;
  const speech = openSpeech({
    key: ' test-secret ', speaker: 'shubh_enhi_companion',
    connect(url, options) {
      endpoint = new URL(url);
      return new WebSocket('ws://127.0.0.1:' + server.address().port + endpoint.pathname + endpoint.search, options);
    },
    voice(bytes) { chunks.push(bytes); first.resolve(); }
  });
  t.after(speech.close);
  const [peer, request] = await connection;
  const closed = once(peer, 'close');
  const inbox = on(peer, 'message', {close: ['close']});
  const read = async () => JSON.parse((await inbox.next()).value[0]);
  assert.equal(endpoint.origin, 'wss://api.sarvam.ai');
  assert.equal(endpoint.pathname, '/text-to-speech/ws');
  assert.deepEqual(Object.fromEntries(endpoint.searchParams), {model: 'bulbul:v4-flash', send_completion_event: 'true'});
  assert.equal(request.headers['api-subscription-key'], 'test-secret');
  assert.deepEqual(await read(), {type: 'config', data: {
    language_code: 'en-IN', speaker: 'shubh_enhi_companion', output_audio_codec: 'linear16',
    speech_sample_rate: 24000, min_buffer_size: 30
  }});
  let done = false;
  const result = speech.speak('Good morning.').then(() => { done = true; });
  assert.deepEqual(await read(), {type: 'text', data: {text: 'Good morning.'}});
  assert.deepEqual(await read(), {type: 'flush'});
  peer.send(JSON.stringify(audio([0, 128, 255])));
  await first.promise;
  assert.equal(done, false);
  checkWav(chunks[0], [0, 128]);
  peer.send(JSON.stringify(audio([127, 1, 0])));
  peer.send(JSON.stringify(final));
  await result;
  assert.equal(chunks.length, 2);
  checkWav(chunks[1], [255, 127, 1, 0]);
  assert.equal((await closed)[0], 1000);
});

function mock(t, options = {}) {
  const socket = new EventEmitter();
  const chunks = [], sent = [];
  socket.send = value => sent.push(JSON.parse(value));
  socket.close = socket.terminate = () => { socket.closed = true; };
  const speech = openSpeech({
    key: 'test-secret', speaker: 'shubh_enhi_companion', voice: value => chunks.push(value),
    connect: () => socket, ...options
  });
  t.after(speech.close);
  const receive = message => socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  return {socket, sent, chunks, receive, ...speech};
}

test('text ready before handshake waits for config and split samples are preserved', async t => {
  const {socket, sent, chunks, speak, receive} = mock(t);
  const result = speak('Hello!');
  assert.equal(sent.length, 0);
  socket.emit('open');
  assert.deepEqual(sent.map(m => m.type), ['config', 'text', 'flush']);
  await assert.rejects(speak('Again!'), /already started/);
  receive(audio([23]));
  assert.equal(chunks.length, 0);
  receive(audio([42]));
  receive(final);
  receive(audio([5, 6]));
  await result;
  assert.equal(chunks.length, 1);
  checkWav(chunks[0], [23, 42]);
});

test('cancellation interrupts speech, ignores late audio and skips already aborted requests', async t => {
  const controller = new AbortController();
  const {socket, chunks, speak, receive} = mock(t, {signal: controller.signal});
  socket.emit('open');
  const result = speak('Hi');
  receive(audio([1, 2]));
  controller.abort(Error('test-secret'));
  receive(audio([3, 4]));
  await assert.rejects(result, {name: 'AbortError', message: 'Speech cancelled.'});
  assert.ok(socket.closed);
  assert.equal(chunks.length, 1);
  let connections = 0;
  const skipped = mock(t, {signal: controller.signal, connect: () => { connections++; }});
  await assert.rejects(skipped.speak('Hi'), {name: 'AbortError'});
  assert.equal(connections, 0);
});

test('a preconnection can fail or be cancelled without an unhandled rejection or leaked credentials', async t => {
  const cancelled = mock(t);
  cancelled.close();
  const failed = mock(t);
  failed.socket.emit('error', Error('test-secret'));
  const refused = mock(t, {connect() { throw Error('test-secret'); }});
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(cancelled.socket.closed && failed.socket.closed);
  await assert.rejects(cancelled.speak('Hi'), {name: 'AbortError'});
  for (const stream of [failed, refused]) {
    await assert.rejects(stream.speak('Hi'), {message: 'Speech unavailable.'});
  }
});

test('the first audio deadline starts at speak and bars late frames after a stall', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {socket, chunks, speak, receive} = mock(t);
  socket.emit('open');
  t.mock.timers.tick(4000);
  assert.ok(!socket.closed);
  const result = speak('Hello.');
  t.mock.timers.tick(1999);
  receive(audio([1])); // Half a sample cannot start playback.
  assert.ok(!socket.closed);
  t.mock.timers.tick(1);
  await assert.rejects(result, {name: 'TimeoutError'});
  assert.ok(socket.closed);
  receive(audio([2, 3, 4]));
  receive(final);
  assert.equal(chunks.length, 0);
});

test('even a queued first frame cannot play past a deadline before the timer runs', async t => {
  const {socket, speak, chunks, receive} = mock(t, {firstAudioMs: 0});
  socket.emit('open');
  const result = speak('Hello.');
  receive(audio([1, 2]));
  await assert.rejects(result, {name: 'TimeoutError'});
  assert.equal(chunks.length, 0);
  assert.ok(socket.closed);
});

test('a handshake still pending after the first audio deadline cannot send text', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {socket, speak, sent} = mock(t, {firstAudioMs: 800});
  const result = speak('Hello.');
  t.mock.timers.tick(800);
  await assert.rejects(result, {name: 'TimeoutError'});
  assert.ok(socket.closed);
  socket.emit('open');
  assert.deepEqual(sent, []);
});

test('playable audio clears only the first deadline, keeping the overall safety limit', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {socket, speak, receive, chunks} = mock(t, {firstAudioMs: 800, timeoutMs: 3000});
  socket.emit('open');
  const result = speak('Hello.');
  receive(audio([1, 2]));
  t.mock.timers.tick(2900);
  assert.ok(!socket.closed);
  receive(audio([3, 4]));
  assert.equal(chunks.length, 2);
  t.mock.timers.tick(100);
  await assert.rejects(result, {name: 'TimeoutError'});
  assert.ok(socket.closed);
});

test('rejects provider failures, malformed messages, incomplete speech and oversized streams', async t => {
  for (const fail of [
    ({socket}) => socket.emit('close', 1006),
    ({socket}) => socket.emit('message', Buffer.from('{')),
    ({socket}) => socket.emit('message', Buffer.from(JSON.stringify(audio([1, 2]))), true),
    ({receive}) => receive({type: 'error', data: {message: 'test-secret'}}),
    ({receive}) => receive({type: 'audio', data: {content_type: 'audio/pcm', audio: 'AQI=?!'}}),
    ({receive}) => receive({type: 'audio', data: {content_type: 'audio/mpeg', audio: 'AQI='}}),
    ({receive}) => receive(final),
    ({receive}) => { receive(audio([1, 2, 3])); receive(final); },
    ({receive}) => { const large = audio(Buffer.alloc(800000)); receive(large); receive(large); }
  ]) {
    const stream = mock(t);
    stream.socket.emit('open');
    const result = stream.speak('Hello.');
    fail(stream);
    assert.ok(stream.socket.closed);
    await assert.rejects(result, {message: 'Speech unavailable.'});
  }
});
