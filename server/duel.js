'use strict';
const {makeWalker} = require('../src/walk/core.js');
const {stepMove, arenaBlockTop, TICK_RATE} = require('../src/arena/movement.js');

const ROUND = 180 * TICK_RATE, GOAL = 5, CAPACITY = 20;
const COOLDOWN = TICK_RATE / 5, RELOAD = 1.5 * TICK_RATE;
const RESPAWN = 3 * TICK_RATE, PROTECTION = 2 * TICK_RATE;

// Distances along the horizontal projection of the pulse, from entry to exit.
// The same test handles round avatars, discs and oriented box footprints.
function interval(ray, [x, z, w, d, c, s]) {
  const u = x - ray.x, v = z - ray.z;
  if (d === undefined) {
    const across = u * ray.dz - v * ray.dx;
    if (Math.abs(across) > w) return null;
    const along = u * ray.dx + v * ray.dz;
    const span = Math.sqrt(w * w - across * across);
    return [along - span, along + span];
  }
  let near = -Infinity, far = Infinity;
  for (const [offset, slope, half] of [
    [u * c + v * s, ray.dx * c + ray.dz * s, w],
    [v * c - u * s, ray.dz * c - ray.dx * s, d]
  ]) {
    if (Math.abs(slope) < 1e-9) {
      if (Math.abs(offset) > half) return null;
    } else {
      const a = (offset - half) / slope, b = (offset + half) / slope;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
      if (near > far) return null;
    }
  }
  return [near, far];
}

function connects(p, target, world, blocks) {
  const ray = {x: p.x, z: p.z, dx: Math.sin(p.yaw), dz: -Math.cos(p.yaw)};
  const hit = interval(ray, [target.x, target.z, world.radius]);
  if (!hit) return false;
  // Clip the horizontal interval to the robot's feet and helmet.
  const rise = Math.tan(p.pitch);
  const low = target.y - world.eye - p.y, high = target.y + 2 - p.y;
  let start = Math.max(0, hit[0]), end = hit[1];
  if (Math.abs(rise) < 1e-9) {
    if (low > 0 || high < 0) return false;
  } else {
    start = Math.max(start, (rise > 0 ? low : high) / rise);
    end = Math.min(end, (rise > 0 ? high : low) / rise);
  }
  if (start > end) return false;
  // Reject distant scenery before doing exact intersections. Solids extend
  // down to ground, so test the lowest point while inside each remaining one.
  const x = p.x + ray.dx * start, z = p.z + ray.dz * start;
  const left = Math.min(x, p.x), right = Math.max(x, p.x);
  const back = Math.min(z, p.z), front = Math.max(z, p.z);
  for (const block of blocks) {
    if (block.right < left || block.left > right || block.front < back || block.back > front) continue;
    const span = interval(ray, block.shape);
    if (!span) continue;
    const a = Math.max(0, span[0]), b = Math.min(start, span[1]);
    if (a <= b && p.y + rise * (rise >= 0 ? a : b) <= block.top) return false;
  }
  return true;
}

function pulse(p, input) {
  if (p.protection) p.protection--;
  if (p.cooldown) p.cooldown--;
  if (p.reload && --p.reload === 0) p.ammo = CAPACITY;
  if (input?.reload === true && p.ammo < CAPACITY && !p.reload) p.reload = RELOAD;
  if (input?.fire !== true || p.cooldown || p.reload || !p.ammo) return false;
  p.shots++;
  p.protection = 0;
  p.cooldown = COOLDOWN;
  if (--p.ammo === 0) p.reload = RELOAD;
  return true;
}

// All rooms on the same immutable map can share its spatial index.
const layouts = new WeakMap();
function layout(world) {
  if (layouts.has(world)) return layouts.get(world);
  const walker = makeWalker(world);
  const blocks = [...world.boxes, ...world.discs, ...world.floors].map(shape => {
    const [x, z, w, d = w, c = 1, s = 0] = shape;
    const dx = Math.abs(w * c) + Math.abs(d * s), dz = Math.abs(w * s) + Math.abs(d * c);
    return {shape, top: arenaBlockTop(walker, world, shape),
      left: x - dx, right: x + dx, back: z - dz, front: z + dz};
  });
  const [cx, , cz] = world.places?.find(p => p.name === 'Basketball court')?.anchor || [361, 0, 447];
  const pads = [[0,40],[32,24],[40,0],[32,-24],[0,-40],[-32,-24],[-40,0],[-32,24]]
    .map(([dx, dz]) => [cx + dx, cz + dz]);
  const map = {walker, blocks, pads, cx, cz};
  layouts.set(world, map);
  return map;
}

// Only the server may supply a checkpoint, never a browser snapshot.
function createDuel(world, saved) {
  const {walker, blocks, pads, cx, cz} = layout(world);
  const pad = saved ? [...saved.pad] : [0, 4];
  function spawn(i, old) {
    const [x, z] = pads[pad[i]];
    return {
      x, z, y: walker.floor([x, z]) + world.eye, yaw: Math.atan2(cx - x, z - cz),
      pitch: 0, vx: 0, vz: 0, hp: 100, ammo: CAPACITY, cooldown: 0, reload: 0,
      respawn: 0, protection: old ? PROTECTION : 0,
      score: old?.score ?? 0, shots: old?.shots ?? 0, hits: old?.hits ?? 0
    };
  }
  const players = saved ? saved.players.map(p => ({...p})) : [spawn(0), spawn(1)];
  let tick = saved?.tick ?? 0, winner = saved?.winner ?? null;

  function revive(i) {
    // Stride three around the eight pads to vary starts without relying on randomness.
    const other = players[1 - i];
    const previous = pad[i];
    let best = -1;
    for (let n = 1; n < pads.length; n++) {
      const candidate = (previous + 3 * n) % pads.length;
      const [x, z] = pads[candidate], gap = Math.hypot(x - other.x, z - other.z);
      if (gap > best) { best = gap; pad[i] = candidate; }
      if (gap >= 50) break;
    }
    players[i] = spawn(i, players[i]);
  }

  function step(inputs) {
    if (winner !== null) return;
    tick++;
    const returning = players.map(p => p.respawn === 1);
    const fired = players.map((p, i) => {
      if (p.respawn) {
        p.respawn--;
        return false;
      }
      const input = Array.isArray(inputs) ? inputs[i] : undefined;
      players[i] = stepMove(walker, world, p, input);
      return pulse(players[i], input);
    });
    returning.forEach((ready, i) => { if (ready) revive(i); });
    returning.forEach((ready, i) => {
      if (!ready) return;
      const self = players[i], other = players[1 - i];
      self.yaw = Math.atan2(other.x - self.x, self.z - other.z);
    });
    // Resolve both pulses before applying damage. A simultaneous tag can be a tie.
    const hits = players.map((p, i) => {
      const other = players[1 - i];
      return fired[i] && !other.respawn && !other.protection && connects(p, other, world, blocks);
    });
    hits.forEach((hit, i) => {
      if (!hit) return;
      const other = players[1 - i];
      players[i].hits++;
      other.hp -= 25;
      if (other.hp === 0) {
        players[i].score++;
        Object.assign(other, {vx: 0, vz: 0, reload: 0, cooldown: 0, respawn: RESPAWN});
      }
    });
    const [a, b] = players;
    if (tick >= ROUND || a.score >= GOAL || b.score >= GOAL) {
      winner = a.score === b.score ? -1 : a.score > b.score ? 0 : 1;
    }
  }

  function snapshot() {
    return {tick, ticksLeft: ROUND - tick, winner, players: players.map(p => ({...p}))};
  }
  return {step, snapshot, checkpoint: () => ({...snapshot(), pad: [...pad]})};
}

module.exports = {createDuel, TICK_RATE};
