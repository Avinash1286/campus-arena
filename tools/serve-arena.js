// Serve just the three builds. Usage: HOST=127.0.0.1 node tools/serve-arena.js [port]
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {pipeline} = require('node:stream/promises');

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

function createServer(project = path.resolve(__dirname, '..')) {
  const arena = path.resolve(project, 'dist/arena');
  const passport = path.resolve(project, 'dist/campus-passport');
  const walk = path.resolve(project, 'build/walk');
  return http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.writeHead(405, {Allow: 'GET, HEAD'}).end();
    }
    const raw = req.url.split('?', 1)[0];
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
      // The game decompresses its own .gz assets, so never set Content-Encoding.
      res.writeHead(200, {
        'Content-Type': types[path.extname(file)] || 'application/octet-stream',
        'Content-Length': info.size,
        'X-Content-Type-Options': 'nosniff'
      });
      if (req.method === 'HEAD') return res.end();
      await pipeline(fs.createReadStream(file), res);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      res.writeHead(['ENOENT', 'EISDIR', 'ENOTDIR', 'EACCES', 'ELOOP'].includes(error.code) ? 404 : 500).end();
    }
  });
}

function start(options, {origin = process.env.PUBLIC_ORIGIN || ''} = {}) {
  const {attachMultiplayer, lanHosts} = require('../server/multiplayer');
  const base = path.resolve(__dirname, '..', 'dist/arena');
  if (!fs.existsSync(path.join(base, 'world.json'))) {
    throw Error('Missing multiplayer build. Run npm run build before starting the server.');
  }
  const world = JSON.parse(fs.readFileSync(path.join(base, 'world.json'), 'utf8'));
  const server = createServer();
  const lan = options.host === '0.0.0.0';
  attachMultiplayer(server, world, {origin, lan});
  server.listen(options, () => {
    console.log('Campus Arena listening on ' + options.host + ' port ' + options.port);
    if (origin) console.log('Invite origin ' + new URL(origin).origin);
    else if (lan) for (const host of lanHosts()) console.log('LAN http://' + host + ':' + options.port + '/');
    else console.log('Local play only. Run npm run lan for invites on your local network.');
  });
  return server;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const lan = args[0] === '--lan';
  const options = listenOptions(lan ? args.slice(1) : args, process.env);
  if (lan) options.host = '0.0.0.0';
  start(options);
}
module.exports = {createServer, listenOptions, start};
