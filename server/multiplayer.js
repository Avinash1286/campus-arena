'use strict';
const {WebSocketServer, WebSocket} = require('ws');
const {Room, roomCode, TICK_RATE} = require('./rooms');
const {performance} = require('node:perf_hooks');
const {networkInterfaces} = require('node:os');

function lanHosts() {
  return Object.values(networkInterfaces()).flat().filter(ip =>
    ip.family === 'IPv4' && !ip.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip.address)
  ).map(ip => ip.address);
}

function attachMultiplayer(server, world, {maxRooms = 128, origin = '', lan = false} = {}) {
  const rooms = new Map();
  const sockets = new WebSocketServer({noServer: true, maxPayload: 2048, perMessageDeflate: false});
  const publicOrigin = origin ? new URL(origin).origin : '';
  server.on('upgrade', (req, socket, head) => {
    let allowed = false;
    try {
      const from = new URL(req.headers.origin);
      allowed = ['https:', 'http:'].includes(from.protocol) &&
        (publicOrigin ? from.origin === publicOrigin : from.host === req.headers.host);
    } catch {}
    if (req.url !== '/ws' || !allowed || sockets.clients.size >= maxRooms * 3) {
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
      ws.send(JSON.stringify(msg));
    };
    const error = message => { send({type: 'error', message}); ws.close(1008, 'Room unavailable'); };
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(handshake);
      if (room && seat && room.seats[id] === seat) room.disconnect(id, performance.now());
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
      if (!seat) {
        if (data.type !== 'enter' || data.version !== 1) return error('Refresh to join with the current game version.');
        if (data.create === true) {
          if (rooms.size >= maxRooms) return error('All rooms are busy. Try again in a few minutes.');
          let code;
          do { code = roomCode(); } while (rooms.has(code));
          room = new Room(code, world, now);
          rooms.set(code, room);
        } else {
          room = rooms.get(data.code);
          if (!room) return error('Room not found. Check the code or ask for a new invite.');
        }
        const joined = room.enter(send, data.name, data.token, now);
        if (!joined) return error('Room full. This duel already has two players.');
        clearTimeout(handshake);
        ({id, seat} = joined);
        let inviteOrigin = publicOrigin;
        const from = new URL(req.headers.origin);
        if (!inviteOrigin && lan && ['localhost','127.0.0.1','[::1]'].includes(from.hostname)) {
          const host = lanHosts()[0];
          if (host) { from.hostname = host; inviteOrigin = from.origin; }
        }
        send({type: 'welcome', id, code: room.code, token: seat.token, inviteOrigin, restored: joined.restored});
        room.broadcast(now);
      } else if (data.type === 'leave') {
        room.remove(id);
        if (room.seats.every(s => !s)) rooms.delete(room.code);
        else room.broadcast(now);
        seat = null;
        ws.close(1000);
      } else if (data.type === 'ping') send({type: 'pong'});
      else room.command(id, data, now);
    });
  });

  // Bound catch-up after a slow tick. Clients never advance this clock.
  const interval = 1000 / TICK_RATE;
  let next = performance.now() + interval;
  const tick = setInterval(() => {
    const now = performance.now();
    next = Math.max(next, now - interval * 2);
    for (; next <= now; next += interval) {
      for (const [code, room] of rooms) {
        room.advance(now);
        if (room.seats.every(s => !s) || now - room.activity > 30 * 60_000) {
          for (const s of room.seats) s?.send?.({type: 'error', message: 'Room expired due to inactivity.'});
          rooms.delete(code);
        }
      }
    }
  }, interval / 2);
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!ws.isAlive) ws.terminate();
      else { ws.isAlive = false; ws.ping(); }
    }
  }, 10_000);
  tick.unref();
  heartbeat.unref();
  server.once('close', () => { clearInterval(tick); clearInterval(heartbeat); sockets.close(); });
  return sockets;
}

module.exports = {attachMultiplayer, lanHosts};
