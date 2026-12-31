'use strict';
const {WebSocketServer, WebSocket} = require('ws');
const {Room, roomCode, TICK_RATE, VERSION, MAX_PLAYERS} = require('./rooms');
const {performance, createHistogram} = require('node:perf_hooks');
const {networkInterfaces} = require('node:os');

function lanHosts() {
  return Object.values(networkInterfaces()).flat().filter(ip =>
    ip.family === 'IPv4' && !ip.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip.address)
  ).map(ip => ip.address);
}

function attachMultiplayer(server, world, {maxRooms = 128, origin = '', lan = false} = {}) {
  const rooms = new Map();
  const owners = new WeakMap();
  const sockets = new WebSocketServer({noServer: true, maxPayload: 2048, perMessageDeflate: false, closeTimeout: 5000});
  const publicOrigin = origin ? new URL(origin).origin : '';
  const tickWork = createHistogram();
  sockets.takeTickStats = () => {
    const stats = {
      ticks: tickWork.count,
      tickWorkP95Ms: tickWork.count ? Math.round(tickWork.percentile(95) / 10000) / 100 : 0,
    };
    tickWork.reset();
    return stats;
  };
  let draining = false;
  sockets.drainRooms = () => { draining = true; };
  sockets.gameStats = () => {
    let seats = 0, connected = 0;
    for (const room of rooms.values()) for (const seat of room.seats) {
      if (seat) seats++;
      if (seat?.send) connected++;
    }
    return {rooms: rooms.size, maxRooms, seats, connected, draining};
  };
  server.on('upgrade', (req, socket, head) => {
    if (req.headers['sec-websocket-protocol']==='arena-roam-v1' && server.voiceEnabled) return;
    let allowed = false;
    try {
      const from = new URL(req.headers.origin);
      allowed = ['https:', 'http:'].includes(from.protocol) &&
        (publicOrigin ? req.headers.origin === publicOrigin : from.host === req.headers.host);
    } catch {}
    // Even at capacity, allow a room's worth of handshakes to replace stale sockets.
    if (req.url !== '/ws' || !allowed || sockets.clients.size >= (maxRooms + 1) * MAX_PLAYERS) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws, req));
  });

  sockets.on('connection', (ws, req) => {
    let room, id, seat;
    let credit = 100, updated = performance.now();
    const handshake = setTimeout(() => ws.close(1008, 'Join timeout'), 10_000);
    const send = msg => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 512 * 1024) return ws.terminate();
      // Each play snapshot supersedes the last. Always send controls and final scores.
      if (msg.phase === 'play' && ws.bufferedAmount > 8 * 1024) return;
      ws.send(JSON.stringify(msg));
    };
    const error = message => { send({type: 'error', message}); ws.close(1008, 'Room unavailable'); };
    const ownsSeat = () => rooms.get(room.code) === room && room.seats[id] === seat;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(handshake);
      if (!seat) return;
      owners.delete(seat);
      const now = performance.now();
      advance(now);
      if (ownsSeat()) room.disconnect(id, now);
    });
    ws.on('message', (bytes, binary) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const now = performance.now();
      credit = Math.min(100, credit + (now - updated) * .065) - 1;
      updated = now;
      if (binary || credit < 0) return ws.close(1008, 'Invalid input rate');
      let data;
      try { data = JSON.parse(bytes.toString()); } catch { return ws.close(1007, 'Invalid message'); }
      if (!data || typeof data.type !== 'string') return;
      // Finish elapsed ticks with the previous controls. A new packet must
      // never move or shoot retroactively while the server catches up.
      advance(now);
      if (seat && !ownsSeat()) return;
      if (!seat) {
        if (data.type !== 'enter' || data.version !== VERSION) return error('Refresh to join with the current game version.');
        if (data.create === true) {
          if (draining) return error('Server maintenance. Please try again in a few minutes.');
          if (rooms.size >= maxRooms) return error('All rooms are busy. Try again in a few minutes.');
          let code;
          do { code = roomCode(); } while (rooms.has(code));
          room = new Room(code, world, now, data.capacity, data.mode);
          rooms.set(code, room);
          if (!timer) schedule();
        } else {
          room = rooms.get(data.code);
          if (!room) return error('Room not found. Check the code or ask for a new invite.');
          // Two overlapping retries must not use up a second lobby seat.
          if (data.token && room.seats.some(s => owners.get(s)?.previous === data.token))
            return error('You already rejoined this room from another connection.');
          // A refresh can reach us before the old TCP connection closes.
          // Retire its controls and rotate the credential through Room.enter.
          const previous = room.seats.findIndex(s => s?.send && s.token === data.token);
          if (previous >= 0) {
            owners.get(room.seats[previous]).error('You rejoined this room from another connection.');
            room.disconnect(previous, now);
          }
        }
        const joined = room.enter(send, data.name, data.token, now);
        if (!joined) return error(room.playing ? 'Round in progress. Join between rounds.' : 'Room full. All seats are taken.');
        clearTimeout(handshake);
        ({id, seat} = joined);
        owners.set(seat, {error, previous: joined.restored ? data.token : null});
        seat.compact = data.compact === true;
        let inviteOrigin = publicOrigin;
        const from = new URL(req.headers.origin);
        if (!inviteOrigin && lan && ['localhost','127.0.0.1','[::1]'].includes(from.hostname)) {
          const host = lanHosts()[0];
          if (host) { from.hostname = host; inviteOrigin = from.origin; }
        }
        send({type: 'welcome', id, code: room.code, token: seat.token, inviteOrigin, restored: joined.restored});
        room.broadcast(now);
      } else if (data.type === 'leave') {
        owners.delete(seat);
        room.remove(id, now);
        if (room.seats.every(s => !s)) rooms.delete(room.code);
        else room.broadcast(now);
        seat = null;
        ws.close(1000);
      } else if (data.type === 'ping') send({type: 'pong', sent: data.sent});
      else room.command(id, data, now);
    });
  });

  // Only server time advances the simulation. Run at most three ticks after
  // a stall and wake on the next tick boundary while rooms exist.
  let lastTick = Math.floor(performance.now() * TICK_RATE / 1000), timer;
  function advance(now) {
    const target = Math.floor(now * TICK_RATE / 1000);
    lastTick = Math.max(lastTick, target - 3);
    while (lastTick < target) {
      const started = performance.now();
      const next = ++lastTick * 1000 / TICK_RATE;
      for (const [code, room] of rooms) {
        if (now - room.activity > 30 * 60_000) {
          rooms.delete(code);
          for (const s of room.seats) owners.get(s)?.error('Room expired due to inactivity.');
          continue;
        }
        room.advance(next);
        if (room.seats.every(s => !s)) rooms.delete(code);
      }
      tickWork.record(Math.max(1, Math.round((performance.now() - started) * 1e6)));
    }
  }
  function schedule() {
    const next = (lastTick + 1) * 1000 / TICK_RATE;
    timer = setTimeout(() => {
      timer = null;
      advance(performance.now());
      if (rooms.size) schedule();
    }, Math.max(1, Math.ceil(next - performance.now())));
    timer.unref();
  }
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (!ws.isAlive) ws.terminate();
      else { ws.isAlive = false; ws.ping(); }
    }
  }, 5_000);
  heartbeat.unref();
  server.once('close', () => { clearTimeout(timer); clearInterval(heartbeat); sockets.close(); });
  return sockets;
}

module.exports = {attachMultiplayer, lanHosts};
