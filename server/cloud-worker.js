// Bundle as an ES module. D1 holds one private checkpoint per duel, never the map.
import world from '../dist/arena/world.json' with {type: 'json'};
import rooms from './rooms.js';
import duel from './duel.js';

const {Room, roomCode, TICK_RATE} = rooms;
const IDLE = 8000, TTL = 30 * 60_000, MAX_STEPS = 12;
const connected = () => {};
const reply = (messages, status = 200) =>
  Response.json({messages}, {status, headers: {'Cache-Control': 'no-store'}});
const fail = message => reply([{type: 'error', message}]);

function save(room) {
  const {seats, round, phase, deadline, activity, lastTick, match} = room;
  return JSON.stringify({round, phase, deadline, activity, lastTick,
    seats: seats.map(s => s && {...s, send: !!s.send}),
    match: match?.checkpoint() ?? null});
}

function load(code, state, now) {
  const room = Object.assign(new Room(code, world, now), JSON.parse(state));
  if (room.match) room.match = duel.createDuel(world, room.match);
  for (const s of room.seats) if (s) s.send = s.send ? connected : null;
  return room;
}

// Each poll advances the shared wall clock once, regardless of which peer sent it.
// Keep the current tick for the new input. A long offline interval never replays
// thousands of ticks using an old command.
function advance(room, now) {
  for (const [id, seat] of room.seats.entries()) {
    if (seat?.send && now - seat.seen >= IDLE) room.disconnect(id, seat.seen + IDLE);
  }
  const tick = Math.floor(now * TICK_RATE / 1000);
  const previous = Math.max(room.lastTick ?? tick, tick - MAX_STEPS);
  room.lastTick = Math.max(previous, tick);
  if (room.phase !== 'play' && room.phase !== 'countdown') {
    room.advance(now);
    return false;
  }
  for (let n = previous + 1; n < tick; n++) room.advance(n * 1000 / TICK_RATE);
  return previous < tick;
}

function processPoll(room, body, now, fresh) {
  const messages = [], first = body.messages[0];
  const step = advance(room, now);
  if (!fresh && room.seats.every(s => !s)) return {response: fail('Room not found.'), write: true};
  let id;
  if (first?.type === 'enter') {
    // Reloading a tab can happen before its previous connection times out.
    const existing = room.seats.findIndex(s => s?.send && s.token === first.token);
    if (existing >= 0) room.disconnect(existing, now);
    const joined = room.enter(connected, first.name, first.token, now);
    if (!joined) return {response: fail('Room full. This duel already has two players.')};
    id = joined.id;
    messages.push({type: 'welcome', code: room.code, id, token: joined.seat.token,
      restored: joined.restored, inviteOrigin: ''});
  } else {
    id = room.seats.findIndex(s => s && s.token === body.token);
    if (id < 0) return {response: fail('Seat expired. Rejoin with the room code.')};
  }
  const seat = room.seats[id];
  if (!seat.send) {
    seat.send = connected;
    seat.until = 0;
    if (seat.loaded) room.command(id, {type: 'loaded'}, now);
  }
  const elapsed = Math.max(0, now - (seat.seen ?? now));
  if (!body.messages.length && elapsed < 1000 && (room.phase === 'lobby' || room.phase === 'end')) {
    // Read-only waiting polls need just one persisted heartbeat per second.
    return {response: current(room, id, messages, now)};
  }
  seat.credit = Math.min(6, (seat.credit ?? 6) + elapsed / 40) - 1;
  if (seat.credit < 0) return {response: reply([], 409)};
  seat.seen = now;
  for (const data of body.messages) {
    if (data.type === 'leave') {
      room.remove(id);
      return {response: reply([]), write: true};
    }
    if (data.type === 'ping') messages.push({type: 'pong'});
    else if (data.type !== 'enter') room.command(id, data, now);
  }
  if (step) room.advance(now);
  return {response: current(room, id, messages, now), write: true};
}

function current(room, id, messages, now) {
  // Use the same redacted peer state and acknowledgements as the socket server.
  room.seats[id].send = state => messages.push(state);
  room.broadcast(now);
  return reply(messages);
}

async function poll(db, body) {
  const first = body.messages[0];
  const entering = first?.type === 'enter', fresh = entering && first.create === true;
  if (entering && first.version !== 1) return fail('Refresh to join with the current game version.');
  if (!entering && typeof body.token !== 'string') return fail('Seat expired. Rejoin with the room code.');
  if (fresh) await db.prepare('DELETE FROM duel_rooms WHERE expires_at <= ?').bind(Date.now()).run();
  // Two clients can read the same version. Only the winner of the conditional
  // write replies with that result. The other replays against the newer row.
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = fresh ? roomCode() : entering ? first.code : body.code;
    if (typeof code !== 'string' || !/^[A-Z2-9]{8}$/.test(code)) return fail('Room not found.');
    const row = fresh ? null : await db.prepare(
      'SELECT version, state, expires_at FROM duel_rooms WHERE code = ?').bind(code).first();
    const now = Date.now();
    if (!fresh && (!row || row.expires_at <= now)) return fail('Room not found. Ask for a new invite.');
    const room = fresh ? new Room(code, world, now) : load(code, row.state, now);
    const {response, write} = processPoll(room, body, now, fresh);
    if (!write) return response;
    let statement;
    if (fresh) {
      statement = db.prepare('INSERT OR IGNORE INTO duel_rooms (code, version, state, expires_at) VALUES (?, 1, ?, ?)')
        .bind(code, save(room), now + TTL);
    } else if (room.seats.every(s => !s)) {
      statement = db.prepare('DELETE FROM duel_rooms WHERE code = ? AND version = ?').bind(code, row.version);
    } else {
      statement = db.prepare('UPDATE duel_rooms SET state = ?, expires_at = ?, version = version + 1 WHERE code = ? AND version = ?')
        .bind(save(room), now + TTL, code, row.version);
    }
    if ((await statement.run()).meta.changes === 1) return response;
  }
  return reply([], 409);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/duel') return env.ASSETS.fetch(request);
    const origin = request.headers.get('Origin');
    if (request.method !== 'POST' || (origin && origin !== url.origin)) return fail('Invalid room request.');
    if (Number(request.headers.get('Content-Length')) > 16384) return fail('Message too large.');
    let body;
    try {
      const raw = await request.text();
      if (raw.length > 16384) return fail('Message too large.');
      body = JSON.parse(raw);
    } catch { return fail('Invalid room request.'); }
    if (!Array.isArray(body?.messages) || body.messages.length > 32 ||
        body.messages.some((m, i) => typeof m?.type !== 'string' || (m.type === 'enter' && i > 0))) {
      return fail('Invalid room messages.');
    }
    try { return await poll(env.DB, body); }
    catch (error) {
      console.error('Room storage error', error.name);
      return reply([], 503);
    }
  }
};
