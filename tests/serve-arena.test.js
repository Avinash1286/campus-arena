'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {gzipSync} = require('node:zlib');
const {createServer, listenOptions} = require('../tools/serve-arena.js');

const root = fs.mkdtempSync(path.join(__dirname, 'arena-fixture-'));
const server = createServer(root);
const geometry = gzipSync('model bytes');
before(async () => {
  for (const [file, data] of Object.entries({
    'dist/arena/index.html': 'arena',
    'dist/arena/THIRD_PARTY_NOTICES.txt': 'notices',
    'dist/arena/data/mesh.gz': geometry,
    'dist/campus-passport/index.html': 'passport',
    'dist/campus-passport/data/app.js': 'script',
    'build/walk/index.html': 'walk',
    'build/walk/world.json': 'private',
    'src/test.js': 'source'
  })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    fs.writeFileSync(path.join(root, file), data);
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(root, {recursive: true, force: true});
});

// Use the original request target instead of letting fetch normalize paths.
async function request(path, method = 'GET') {
  const req = http.request({host: '127.0.0.1', port: server.address().port, method, path});
  req.end();
  const [res] = await once(req, 'response');
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  return {status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)};
}

test('binds locally by default, accepts environment and validates CLI overrides', () => {
  assert.deepEqual(listenOptions([], {}), {host: '127.0.0.1', port: 3001});
  assert.deepEqual(listenOptions([], {HOST: '0.0.0.0', PORT: '4000'}), {host: '0.0.0.0', port: 4000});
  assert.equal(listenOptions(['4444'], {PORT: '3333'}).port, 4444);
  for (const port of ['', '0', '65536', '-1', '2.7', '3e3', '3000abc']) {
    assert.throws(() => listenOptions([port], {}));
    assert.throws(() => listenOptions([], {PORT: port}));
  }
});

test('serves three distinct pages, notices, and nested Passport assets', async () => {
  for (const [url, expected] of [['/?v=1', 'arena'], ['/THIRD_PARTY_NOTICES.txt', 'notices'],
    ['/passport/', 'passport'], ['/passport/data/app.js?x=2', 'script'], ['/walk/', 'walk']]) {
    const result = await request(url);
    assert.equal(result.status, 200, url);
    assert.equal(result.body.toString(), expected);
  }
  assert.match((await request('/passport/data/app.js')).headers['content-type'], /javascript/);
});

test('redirects mount points with query intact', async () => {
  for (const mount of ['/passport', '/walk']) {
    const result = await request(mount + '?at=2');
    assert.equal(result.status, 308);
    assert.equal(result.headers.location, mount + '/?at=2');
  }
});

test('sends compressed game bytes unchanged, including matching HEAD metadata', async () => {
  const data = await request('/data/mesh.gz');
  const head = await request('/data/mesh.gz', 'HEAD');
  assert.deepEqual(data.body, geometry);
  assert.equal(data.headers['content-encoding'], undefined);
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], String(geometry.length));
  assert.equal(head.body.length, 0);
});

test('rejects unsupported methods, invalid encodings, listings and out-of-root paths', async () => {
  const post = await request('/', 'POST');
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
  assert.equal((await request('/bad%')).status, 400);
  for (const url of ['/data/', '/passport/data/', '/walk/world.json', '/src/test.js', '/missing',
    '/../../src/test.js', '/passport/%2e%2e%2farena/index.html', '/%5c..%5csrc', '/file%00']) {
    assert.equal((await request(url)).status, 404, url);
  }
});

test('does not follow links outside the build', {skip: process.platform === 'win32'}, async () => {
  fs.symlinkSync(path.join(root, 'src/test.js'), path.join(root, 'dist/arena/link.js'));
  assert.equal((await request('/link.js')).status, 404);
});
