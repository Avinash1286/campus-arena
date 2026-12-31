'use strict';
const {WebSocket} = require('ws');

const URL_SPEECH = 'wss://api.sarvam.ai/text-to-speech/ws?model=bulbul:v4-flash&send_completion_event=true';
const RATE = 24000;
const MAX_BYTES = 2 * 1024 * 1024; // About 32 seconds of base64-encoded mono PCM.

// The game decodes each binary frame independently. Give every chunk its own WAV header.
function wav(pcm) {
  const bytes = Buffer.allocUnsafe(44 + pcm.length);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + pcm.length, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); // PCM
  bytes.writeUInt16LE(1, 22); // mono
  bytes.writeUInt32LE(RATE, 24);
  bytes.writeUInt32LE(RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(pcm.length, 40);
  pcm.copy(bytes, 44);
  return bytes;
}

function openSpeech({key, speaker, signal, voice, timeoutMs = 15000, firstAudioMs = 2000,
  connect = (url, options) => new WebSocket(url, options)}) {
  const {promise, resolve, reject} = Promise.withResolvers();
  // A failed preconnection can precede speak(), or dialogue can fail and skip it entirely.
  promise.catch(() => {});
  let socket, text, trailingByte, firstAudioTimer, firstAudioDeadline;
  let configured = false, finished = false, received = 0, frames = 0, played = false;
  const timer = setTimeout(() => finish(new DOMException('Speech timed out.', 'TimeoutError')), timeoutMs);

  function finish(error) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    clearTimeout(firstAudioTimer);
    signal?.removeEventListener('abort', close);
    if (error) {
      socket?.terminate();
      reject(error);
    } else {
      socket.close(1000);
      resolve();
    }
  }
  function close() {
    finish(new DOMException('Speech cancelled.', 'AbortError'));
  }
  function firstAudioTimeout() {
    finish(new DOMException('Speech did not start in time.', 'TimeoutError'));
  }
  function fail() {
    // Never forward provider errors, response bodies, or request headers.
    finish(Error('Speech unavailable.'));
  }
  function sendText() {
    if (finished || !configured || !text) return;
    try {
      socket.send(JSON.stringify({type: 'text', data: {text}}));
      socket.send(JSON.stringify({type: 'flush'}));
    } catch { fail(); }
  }
  function speak(line) {
    if (text) return Promise.reject(Error('Speech already started.'));
    if (finished) return promise;
    if (typeof line !== 'string' || !line.trim() || line.length > 2500) fail();
    else {
      text = line;
      // Count only the wait after dialogue arrives, including any unfinished handshake.
      firstAudioDeadline = performance.now() + firstAudioMs;
      firstAudioTimer = setTimeout(firstAudioTimeout, firstAudioMs);
      sendText();
    }
    return promise;
  }
  function onMessage(bytes, binary) {
    if (finished) return;
    received += bytes.length;
    if (!text || binary || received > MAX_BYTES || ++frames > 1024) return fail();
    try {
      const {type, data} = JSON.parse(bytes);
      if (type === 'event' && data.event_type === 'final') {
        return played && !trailingByte ? finish() : fail();
      }
      if (type !== 'audio' || data.content_type !== 'audio/pcm' ||
          typeof data.audio !== 'string' || !data.audio.length) return fail();
      let pcm = Buffer.from(data.audio, 'base64');
      if (pcm.toString('base64') !== data.audio) return fail();
      // A WebSocket message can end halfway through a 16-bit sample.
      if (trailingByte) pcm = Buffer.concat([trailingByte, pcm]);
      const length = pcm.length & ~1;
      trailingByte = length === pcm.length ? undefined : pcm.subarray(length);
      if (length) {
        if (!played) {
          // A queued socket event can run ahead of an overdue timer.
          if (performance.now() >= firstAudioDeadline) return firstAudioTimeout();
          clearTimeout(firstAudioTimer);
        }
        voice(wav(pcm.subarray(0, length)));
        played = true;
      }
    } catch { fail(); }
  }

  if (signal?.aborted) close();
  else if (!key?.trim() || !speaker || typeof voice !== 'function') fail();
  else {
    signal?.addEventListener('abort', close, {once: true});
    try {
      socket = connect(URL_SPEECH, {
        headers: {'Api-Subscription-Key': key.trim()}, followRedirects: false,
        handshakeTimeout: 5000, closeTimeout: 1000, perMessageDeflate: false, maxPayload: MAX_BYTES
      });
      socket.on('error', fail);
      socket.once('close', fail);
      socket.on('message', onMessage);
      socket.once('open', () => {
        if (finished) return;
        try {
          socket.send(JSON.stringify({type: 'config', data: {
            language_code: 'en-IN', speaker, output_audio_codec: 'linear16',
            speech_sample_rate: RATE, min_buffer_size: 30
          }}));
          configured = true;
          sendText();
        } catch { fail(); }
      });
    } catch { fail(); }
  }
  return {speak, close};
}

module.exports = {openSpeech};
