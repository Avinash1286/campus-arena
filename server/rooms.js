// Only the server advances the clock. One room has two seats, independent of who created it.
'use strict';
const {createDuel, TICK_RATE} = require('./duel');
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const GRACE = 20_000;

function roomCode() {
  // The alphabet has 32 characters, so each byte maps uniformly to a symbol.
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), byte => alphabet[byte % 32]).join('');
}

function inputOf(data) {
  if (!Number.isSafeInteger(data.seq) || data.seq < 1 ||
      ![data.yaw, data.pitch, data.forward, data.right].every(Number.isFinite) ||
      Math.abs(data.yaw) > 4 || Math.abs(data.pitch) > 1.5 ||
      Math.abs(data.forward) > 1 || Math.abs(data.right) > 1) return null;
  return {seq: data.seq, yaw: data.yaw, pitch: data.pitch, forward: data.forward,
    right: data.right, sprint: data.sprint === true, fire: data.fire === true, reload: data.reload === true};
}

function neutral(player) {
  return {forward: 0, right: 0, yaw: player.yaw, pitch: player.pitch,
    sprint: false, fire: false, reload: false};
}

class Room {
  constructor(code, world, now) {
    this.code = code;
    this.world = world;
    this.seats = [null, null];
    this.round = 0;
    this.activity = now;
    this.reset();
  }

  reset() {
    this.match = null;
    this.phase = 'lobby';
    this.deadline = 0;
    for (const seat of this.seats) if (seat) seat.ready = false;
  }

  enter(send, name, token, now) {
    let id = this.seats.findIndex(s => s && s.token === token && !s.send && s.until > now);
    const restored = id !== -1;
    if (!restored) id = this.seats.indexOf(null);
    if (id === -1) return null;
    const old = this.seats[id];
    const clean = typeof name === 'string' ? [...name.normalize('NFC').replace(/[\p{C}]/gu, '').trim()].slice(0, 18).join('') : '';
    const seat = this.seats[id] = {
      name: old?.name || clean || ['Lime', 'Ember'][id],
      token: globalThis.crypto.randomUUID(), send, until: 0,
      ready: false, input: null, ack: 0, lastInput: 0, loaded: false
    };
    this.activity = now;
    return {seat, id, restored};
  }

  remove(id) {
    this.seats[id] = null;
    this.reset();
  }

  disconnect(id, now) {
    const seat = this.seats[id];
    if (!seat?.send) return;
    seat.send = null;
    seat.ready = false;
    seat.until = now + GRACE;
    if (['play', 'countdown'].includes(this.phase)) {
      this.phase = 'paused';
      this.deadline = now + GRACE;
    }
    this.broadcast(now);
  }

  command(id, data, now) {
    const seat = this.seats[id];
    if (data.type === 'input') {
      if (this.phase !== 'play' || data.round !== this.round) return;
      const next = inputOf(data);
      if (!next || next.seq <= (seat.input?.seq || seat.ack)) return;
      // Preserve fast taps that start and finish between two simulation ticks.
      if (seat.input && seat.input.seq > seat.ack) {
        next.fire ||= seat.input.fire;
        next.reload ||= seat.input.reload;
      }
      seat.input = next;
      seat.lastInput = now;
      return;
    }
    if (data.type === 'loaded') seat.loaded = true;
    else if (data.type === 'ready' && seat.loaded && ['lobby', 'end'].includes(this.phase)) {
      seat.ready = data.value === true;
    } else return;
    this.activity = now;
    const connected = this.seats.every(s => s?.send && s.loaded);
    const resume = this.phase === 'paused';
    if (connected && (resume || this.seats.every(s => s.ready))) {
      if (!resume) this.match = createDuel(this.world);
      this.round++;
      this.phase = 'countdown';
      this.deadline = now + 3000;
      for (const s of this.seats) { s.input = null; s.ack = 0; s.ready = false; }
    }
    this.broadcast(now);
  }

  advance(now) {
    let changed = false;
    for (const [i, s] of this.seats.entries()) {
      if (s && !s.send && now >= s.until) { this.remove(i); changed = true; }
    }
    if (this.phase === 'paused' && now >= this.deadline) {
      // A reconnected browser that could not load its renderer must not freeze the match.
      this.reset();
      changed = true;
    }
    if (this.phase === 'countdown' && now >= this.deadline) {
      this.phase = 'play';
      this.deadline = 0;
      changed = true;
    }
    if (this.phase === 'play') {
      const before = this.match.snapshot();
      const inputs = this.seats.map((s, i) => {
        const input = s.input;
        if (!input || now - s.lastInput > 250) return neutral(before.players[i]);
        const reload = input.reload && input.seq > s.ack;
        s.ack = input.seq;
        return {...input, reload};
      });
      this.match.step(inputs);
      this.activity = now;
      const state = this.match.snapshot();
      if (state.winner !== null) { this.phase = 'end'; changed = true; }
      else if (state.tick % 2 === 0) changed = true;
    }
    if (changed || (this.deadline && now - this.lastBroadcast > 120)) this.broadcast(now);
  }

  broadcast(now) {
    this.lastBroadcast = now;
    const msg = {type: 'state', phase: this.phase, wait: Math.max(0, this.deadline - now),
      round: this.round, match: this.match?.snapshot() || null,
      peers: this.seats.map(s => s && ({name: s.name, connected: !!s.send, ready: s.ready, loaded: s.loaded}))};
    for (const s of this.seats) if (s?.send) s.send({...msg, ack: s.ack});
  }
}

module.exports = {Room, roomCode, TICK_RATE};
