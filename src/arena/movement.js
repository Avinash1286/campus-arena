'use strict';

// The browser replays the same fixed-size steps as the server, in model plan units.
const ARENA_HZ = 30;
function stepMove(walker, world, player, input) {
  const axis = value => Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
  const f = axis(input?.forward), r = axis(input?.right);
  const length = Math.hypot(f, r);
  const speed = length < .08 ? 0 : (input?.sprint === true ? 46 : 26) / Math.max(1, length);
  const yaw = Number.isFinite(input?.yaw) ? input.yaw % (2 * Math.PI) : player.yaw;
  const pitch = Number.isFinite(input?.pitch) ? Math.max(-1.2, Math.min(1.2, input.pitch)) : player.pitch;
  if (!speed && player.vx === 0 && player.vz === 0) return {...player, yaw, pitch};
  const s = Math.sin(yaw), c = Math.cos(yaw), ease = 1 - Math.exp(-15 / ARENA_HZ);
  let vx = player.vx + ((s * f + c * r) * speed - player.vx) * ease;
  let vz = player.vz + ((s * r - c * f) * speed - player.vz) * ease;
  if (!speed && Math.hypot(vx, vz) < .4) vx = vz = 0;
  const at = walker.move([player.x, player.z], vx / ARENA_HZ, vz / ARENA_HZ);
  return {...player, x: at[0], z: at[1], y: walker.floor(at) + world.eye, yaw, pitch, vx, vz};
}

// The walk exports exact step heights but only footprints for solids. Approximate
// large boxes as buildings and other solids as robot-height obstacles. Use this
// same compromise in the fallback renderer and in the server's visibility tests.
function arenaBlockTop(walker, world, shape) {
  if (shape.length === 7) return shape[6];
  const large = shape.length === 6 && shape[2] >= 8 && shape[3] >= 8;
  return walker.floor(shape) + world.eye * (large ? 5 : 1.25);
}

if (typeof module !== 'undefined') module.exports = {stepMove, arenaBlockTop, TICK_RATE: ARENA_HZ};
