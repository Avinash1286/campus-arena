// Serve the three builds, or only /ws and /healthz behind a proxy with GAME_ONLY=1.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {pipeline} = require('node:stream/promises');
const {monitorEventLoopDelay, performance} = require('node:perf_hooks');

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gz': 'application/gzip',
  '.mp3': 'audio/mpeg', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json'
};

function listenOptions(args, env) {
  const value = args[0] ?? env.PORT ?? '3001';
  if (args.length > 1 || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('Expected a single port number from 1 to 65535');
  }
  return {port: Number(value), host: env.HOST?.trim() || '127.0.0.1'};
}

function gameOptions({GAME_ONLY = '0', MAX_ROOMS = '128', PUBLIC_ORIGIN = ''}) {
  if (!['0', '1'].includes(GAME_ONLY)) throw Error('GAME_ONLY must be 0 or 1.');
  const gameOnly = GAME_ONLY === '1';
  const maxRooms = Number(MAX_ROOMS);
  if (!/^[1-9]\d*$/.test(MAX_ROOMS) || !Number.isSafeInteger(maxRooms)) {
    throw Error('MAX_ROOMS must be a positive integer.');
  }
  if (gameOnly) {
    const url = URL.parse(PUBLIC_ORIGIN);
    if (!url || url.protocol !== 'https:' || url.hostname.includes('*') ||
        !/^https:\/\/[^\s\\/?#@]+\/?$/i.test(PUBLIC_ORIGIN)) {
      throw Error('GAME_ONLY=1 requires PUBLIC_ORIGIN to be one HTTPS origin without a path.');
    }
    PUBLIC_ORIGIN = url.origin;
  }
  return {gameOnly, maxRooms, origin: PUBLIC_ORIGIN};
}

function createServer(project = path.resolve(__dirname, '..'), {gameOnly = false} = {}) {
  const arena = path.resolve(project, 'dist/arena');
  const passport = path.resolve(project, 'dist/campus-passport');
  const walk = path.resolve(project, 'build/walk');
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.writeHead(405, {Allow: 'GET, HEAD'}).end();
    }
    const raw = req.url.split('?', 1)[0];
    if (gameOnly) {
      if (raw !== '/healthz') return res.writeHead(404).end();
      return res.writeHead(200, {'Content-Type': 'text/plain', 'Cache-Control': 'no-store'}).end('ok\n');
    }
    let url;
    try { url = decodeURIComponent(raw); }
    catch { return res.writeHead(400).end(); }
    if (!url.startsWith('/') || /[\\\0]|\/\/|\/\./.test(url)) return res.writeHead(404).end();
    if (url === '/passport' || url === '/walk') {
      return res.writeHead(308, {Location: url + '/' + req.url.slice(raw.length)}).end();
    }
    let root = arena, name = url.slice(1);
    if (url.startsWith('/passport/')) {
      root = passport;
      name = url.slice('/passport/'.length);
    } else if (url.startsWith('/walk/')) {
      if (url !== '/walk/' && url !== '/walk/index.html') return res.writeHead(404).end();
      root = walk;
      name = 'index.html';
    }
    try {
      const file = await fs.promises.realpath(path.join(root, name || 'index.html'));
      if (!file.startsWith(root + path.sep)) return res.writeHead(404).end();
      const info = await fs.promises.stat(file);
      if (!info.isFile()) return res.writeHead(404).end();
      let page;
      if (server.voiceEnabled && file === path.join(arena, 'index.html')) {
        const html = await fs.promises.readFile(file, 'utf8');
        page = Buffer.from(html.replace('<html lang="en">','<html lang="en" data-voice="live">'));
      }
      // The game decompresses its own .gz assets, so never set Content-Encoding.
      res.writeHead(200, {
        'Content-Type': types[path.extname(file)] || 'application/octet-stream',
        'Content-Length': page?.length ?? info.size,
        'X-Content-Type-Options': 'nosniff'
      });
      if (req.method === 'HEAD') return res.end();
      if (page) return res.end(page);
      await pipeline(fs.createReadStream(file), res);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      res.writeHead(['ENOENT', 'EISDIR', 'ENOTDIR', 'EACCES', 'ELOOP'].includes(error.code) ? 404 : 500).end();
    }
  });
  return server;
}

function monitor(server, sockets) {
  const resolution = 10;
  const delay = monitorEventLoopDelay({resolution});
  delay.enable();
  let last = performance.now(), cpu = process.cpuUsage();
  function report() {
    const now = performance.now(), next = process.cpuUsage();
    const used = next.user + next.system - cpu.user - cpu.system;
    console.log(JSON.stringify({
      event: 'arena', ...sockets.gameStats(), ...sockets.takeTickStats(),
      cpuPercentOfCore: Math.round(used / ((now - last) * 10)),
      eventLoopLagP95Ms: Math.max(0, Math.round(delay.percentile(95) / 1e6 - resolution))
    }));
    last = now;
    cpu = next;
    delay.reset();
  }
  const timer = setInterval(report, 30_000);
  timer.unref();
  // During maintenance old rooms can finish and reconnect. Stop the service
  // when the journal reports zero rooms, including reserved reconnect seats.
  const drain = () => { sockets.drainRooms(); report(); };
  process.on('SIGUSR2', drain);
  server.once('close', () => {
    process.off('SIGUSR2', drain);
    clearInterval(timer);
    delay.disable();
  });
}

function start(options, {env = process.env, origin = env.PUBLIC_ORIGIN} = {}) {
  const game = gameOptions({GAME_ONLY: env.GAME_ONLY, MAX_ROOMS: env.MAX_ROOMS, PUBLIC_ORIGIN: origin});
  const {attachMultiplayer, lanHosts} = require('../server/multiplayer');
  const base = path.resolve(__dirname, '..', 'dist/arena');
  if (!fs.existsSync(path.join(base, 'world.json'))) {
    throw Error('Missing multiplayer build. Run npm run build before starting the server.');
  }
  const world = JSON.parse(fs.readFileSync(path.join(base, 'world.json'), 'utf8'));
  const server = createServer(undefined, game);
  const lan = options.host === '0.0.0.0';
  // Local voice is an explicit opt-in. The deployed game host uses a
  // separate process so multiplayer has no access to AWS credentials.
  if (!lan && !game.gameOnly && env.ARENA_VOICE==='1' && ['localhost','127.0.0.1','::1'].includes(options.host)) {
    require('../server/voice').attachVoice(server,{respond:require('../server/converse').respond});
    server.voiceEnabled=true;
  }
  const sockets = attachMultiplayer(server, world, {...game, lan});
  if (game.gameOnly) monitor(server, sockets);
  server.listen(options, () => {
    console.log('Campus Arena listening on ' + options.host + ' port ' + options.port);
    if (game.origin) console.log('Invite origin ' + new URL(game.origin).origin);
    else if (lan) for (const host of lanHosts()) console.log('LAN http://' + host + ':' + options.port + '/');
    else console.log('Local play only. Run npm run lan for invites on your local network.');
  });
  return server;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--voice') {
    args.shift();
    if (!process.env.CEREBRAS_API_KEY?.trim()) throw Error('Set CEREBRAS_API_KEY in .env for Free roam dialogue.');
    if (!process.env.SARVAM_API_KEY?.trim()) console.warn('Free roam will use Amazon Polly. Set SARVAM_API_KEY in .env for streaming speech.');
    process.env.ARENA_VOICE='1';
  }
  const lan = args[0] === '--lan';
  const options = listenOptions(lan ? args.slice(1) : args, process.env);
  if (lan) options.host = '0.0.0.0';
  start(options);
}
module.exports = {createServer, listenOptions, gameOptions, start};
