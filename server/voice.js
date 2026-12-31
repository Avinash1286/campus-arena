'use strict';
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {WebSocket, WebSocketServer} = require('ws');

const PROTOCOL = 'arena-roam-v1';
const NPCS = new Set(['krishna', 'rohan', 'maya', 'nisha', 'bikash', 'tara', 'gopal']);
const DAYS = new Set(['morning', 'midday', 'overcast', 'golden', 'night']);
const APPROACHES = new Set(['walking', 'running', 'crouching', 'jumping', 'standing']);

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;

function turnBudget(stateDir, limit) {
  if (!/^[1-9]\d*$/.test(limit) || Number(limit) > 300) {
    throw Error('VOICE_DAILY_LIMIT must be an integer from 1 to 300.');
  }
  const {DatabaseSync} = require('node:sqlite');
  fs.mkdirSync(stateDir, {recursive: true, mode: 0o700});
  const db = new DatabaseSync(path.join(stateDir, 'turns.sqlite'));
  // Serialize both checks and reservations even if two processes share the ledger.
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, turns INTEGER NOT NULL)');
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='starts'").get()) return;
    db.exec('CREATE TABLE starts (at INTEGER NOT NULL, turns INTEGER NOT NULL)');
    // Older ledgers have UTC totals only. Charge them at the latest possible
    // instant of each day so upgrading cannot reset either rolling window.
    const now = Date.now();
    const seed = db.prepare('INSERT INTO starts VALUES (?, ?)');
    for (const {day, turns} of db.prepare('SELECT day, turns FROM usage').all()) {
      const at = Math.min(now, Date.parse(day + 'T23:59:59.999Z'));
      if (at > now - DAY) seed.run(at, turns);
    }
  });
  const expire = db.prepare('DELETE FROM starts WHERE at <= ?');
  const count = db.prepare('SELECT sum(turns) AS total, sum(turns) FILTER (WHERE at > ?) AS recent FROM starts');
  const record = db.prepare('INSERT INTO starts VALUES (?, 1)');
  const reserve = db.prepare(`
    INSERT INTO usage(day, turns) VALUES (?, 1)
    ON CONFLICT(day) DO UPDATE SET turns = turns + 1 WHERE turns < ?
  `);
  // Commit before any paid work. Failed or abandoned turns still count.
  function take() {
    const now = Date.now();
    expire.run(now - DAY);
    const {total, recent} = count.get(now - MINUTE);
    if (recent >= 12) return 'Please wait a minute.';
    const day = new Date(now).toISOString().slice(0, 10);
    if (total >= 300 || !reserve.run(day, Number(limit)).changes) {
      return 'Daily conversation limit reached. Please try again later.';
    }
    record.run(now);
  }
  return {take: () => transaction(take), close: () => db.close()};
}

function allowed(req, origin) {
  if (origin) return req.headers.origin === origin;
  const from = URL.parse(req.headers.origin);
  return from && ['http:', 'https:'].includes(from.protocol) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(from.hostname) &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    from.origin === req.headers.origin && from.host === req.headers.host;
}

function parse(bytes, binary) {
  if (binary) return;
  let msg;
  try { msg = JSON.parse(bytes); } catch { return; }
  if (msg?.type === 'cancel' && Object.keys(msg).length === 1) return msg;
  if (!NPCS.has(msg?.npc) || typeof msg.audio !== 'boolean') return;
  if (msg.type === 'greet') {
    const {day, approach} = msg;
    if (Object.keys(msg).length !== 5 || !DAYS.has(day) || !APPROACHES.has(approach)) return;
    return {npc: msg.npc, audio: msg.audio, text: null, greeting: {day, approach}};
  }
  if (msg.type !== 'ask' || Object.keys(msg).length !== 4 || typeof msg.text !== 'string' ||
      !msg.text.trim() || !msg.text.isWellFormed() || [...msg.text].length > 240) return;
  return {npc: msg.npc, audio: msg.audio, text: msg.text.trim()};
}

function refuse(socket) {
  socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
}

function attachVoice(server, {
  respond, origin = '', limit = process.env.VOICE_DAILY_LIMIT ?? 300,
  stateDir = process.env.VOICE_STATE_DIR ?? path.join(os.homedir(), '.campus-arena', 'voice'),
  idleMs = 120_000, timeoutMs = 20_000
} = {}) {
  if (typeof respond !== 'function') throw Error('Voice requires a responder.');
  if (origin) {
    const url = URL.parse(origin);
    if (!url || url.protocol !== 'https:' || url.hostname.includes('*') ||
        !/^https:\/\/[^\s\\/?#@]+\/?$/i.test(origin)) throw Error('Invalid HTTPS PUBLIC_ORIGIN.');
    origin = url.origin;
  }
  const budget = turnBudget(stateDir, limit);
  const sockets = new WebSocketServer({noServer: true, maxPayload: 2048, perMessageDeflate: false, closeTimeout: 2000});
  let active = 0, greetings = 0;
  server.on('upgrade', (req, socket, head) => {
    if (req.headers['sec-websocket-protocol'] !== PROTOCOL) return;
    if (req.url !== '/ws' || !allowed(req, origin) || sockets.clients.size >= 16) return refuse(socket);
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws, req));
  });
  server.once('close', () => { sockets.close(); budget.close(); });

  sockets.on('connection', ws => {
    const history = new Map();
    const starts = [];
    let current;
    const idle = setTimeout(() => ws.close(1000, 'Idle'), idleMs);
    ws.on('error', () => ws.terminate());
    ws.once('close', () => { clearTimeout(idle); current?.abort(); });
    function send(data) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 512 * 1024) return ws.terminate();
      ws.send(Buffer.isBuffer(data) ? data : JSON.stringify(data));
    }
    const error = message => send({type: 'error', message});
    ws.on('message', async (bytes, binary) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const msg = parse(bytes, binary);
      if (!msg) {
        error('Invalid request.');
        return ws.close(1008, 'Invalid request');
      }
      if (msg.type === 'cancel') {
        current?.abort();
        return ws.close(1000, 'Cancelled');
      }
      const {npc, text, audio, greeting} = msg;
      if (greeting && history.has(npc)) return error('Conversation already started.');
      // Keep one slot available for a player-initiated question.
      if (current || active >= 3 || (greeting && greetings >= 2)) {
        return error('Voice is busy. Try again in a moment.');
      }
      const now = performance.now();
      while (starts.length && starts[0] <= now - MINUTE) starts.shift();
      if (starts.length >= 6) return error('Please wait a minute.');
      try {
        const refusal = budget.take();
        if (refusal) return error(refusal);
      } catch {
        return error('Voice is unavailable right now.');
      }
      starts.push(now);
      active++;
      if (greeting) greetings++;
      // A failed first turn still rules out further automatic greetings.
      if (!history.has(npc)) history.set(npc, []);
      const prior = history.get(npc);
      idle.refresh();
      current = new AbortController();
      const {signal} = current;
      const timer = setTimeout(() => {
        if (signal.aborted) return;
        current.abort();
        error('Voice timed out. Try again.');
      }, timeoutMs);
      try {
        const reply = await respond({
          npc, text, audio, greeting, history: prior, signal,
          caption: text => { if (current?.signal === signal && !signal.aborted) send({type: 'caption', text}); },
          voice: bytes => { if (audio && current?.signal === signal && !signal.aborted) send(bytes); }
        });
        if (signal.aborted) return;
        history.set(npc, [...prior, {text, reply}].slice(-2));
        send({type: 'done'});
      } catch {
        if (!signal.aborted) error('Voice is unavailable right now.');
      } finally {
        clearTimeout(timer);
        active--;
        if (greeting) greetings--;
        current = null;
      }
    });
  });
  return sockets;
}

function createVoiceServer({origin, stateDir, ...options}) {
  if (!origin || !stateDir || !path.isAbsolute(stateDir)) {
    throw Error('Voice requires PUBLIC_ORIGIN and an absolute VOICE_STATE_DIR.');
  }
  const server = http.createServer((req, res) => {
    if (req.url !== '/healthz' || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end();
    res.writeHead(200, {'Content-Type': 'text/plain', 'Cache-Control': 'no-store'}).end('ok\n');
  });
  server.on('upgrade', (req, socket) => {
    if (req.headers['sec-websocket-protocol'] !== PROTOCOL) refuse(socket);
  });
  attachVoice(server, {origin, stateDir, ...options});
  return server;
}

if (require.main === module) {
  createVoiceServer({
    respond: require('./converse').respond,
    origin: process.env.PUBLIC_ORIGIN, stateDir: process.env.VOICE_STATE_DIR
  }).listen(3002, '127.0.0.1');
}

module.exports = {attachVoice, createVoiceServer, PROTOCOL};
