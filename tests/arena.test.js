// Check the real generated builds as well as the server's isolated fixtures.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {once} = require('node:events');
const {gunzipSync} = require('node:zlib');
const {createServer} = require('../tools/serve-arena.js');

const root = resolve(__dirname, '..');
const read = name => readFileSync(resolve(root, name), 'utf8');

test('the 3D arena includes the complete mesh and the walk collision map', () => {
  const raw = gunzipSync(readFileSync(resolve(root, 'dist/arena/campus.bin')));
  assert.equal(raw.toString('ascii', 0, 4), 'CAR2');
  const chunks = raw.readUInt32LE(4), vertices = raw.readUInt32LE(8), indices = raw.readUInt32LE(12);
  assert.equal(raw.byteLength, 16 + 36 * chunks + 19 * vertices + 4 * indices);
  const groups = JSON.parse(read('build/model/groups.json'));
  assert.equal(indices, 3 * groups.reduce((sum, group) => sum + group[3], 0));
  const original = JSON.parse(read('build/walk/world.json'));
  const arena = JSON.parse(read('dist/arena/world.json'));
  for (const key of ['boxes', 'discs', 'floors', 'outline', 'eye', 'radius']) {
    assert.deepEqual(arena[key], original[key]);
  }
});

test('each distributable retains the original MIT notice', () => {
  const notice = read('THIRD_PARTY_NOTICES.txt');
  assert.ok(notice.includes(read('LICENSE').trim()));
  for (const folder of ['dist/arena', 'dist/campus-passport']) {
    assert.equal(read(folder + '/THIRD_PARTY_NOTICES.txt'), notice);
  }
  assert.ok(read('build/walk/index.html').includes(notice));
});

test('the menu provides in-game exploration and the original standalone pages still resolve directly', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = async url => {
    const response = await fetch(url);
    assert.equal(response.status, 200, String(url));
    return response;
  };
  const menu = await (await get(base)).text();
  assert.match(menu, /<title>Campus Arena · Solo and Multiplayer<\/title>/);
  assert.match(menu, /id="hunt"/);
  assert.match(menu, /src="battle.webp"/);
  assert.match(menu, /id="roam"/);
  assert.match(menu, /id="screenToggle"/);
  assert.doesNotMatch(menu, /Campus Passport|href="\/(?:walk|passport)\//i);
  assert.match(menu, /href="THIRD_PARTY_NOTICES.txt"/);
  const linked=Array.from(menu.matchAll(/(?:src|href)="([^"]+)"/g),m=>m[1]);
  for (const target of [...linked,'roam.webp','/walk/?at=1','/passport/']) {
    const url = new URL(target, base);
    assert.equal(url.origin, base);
    const response = await get(url);
    if (target.endsWith('.webp')) {
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
    } else if (target === '/passport/') {
      const page = await response.text();
      assert.match(page, /<title>Thapathali Campus Passport<\/title>/);
      for (const [, file] of page.matchAll(/(?:src|href)="([^"]+)"/g)) {
        const asset = new URL(file, url);
        assert.equal(asset.origin, base);
        await (await get(asset)).arrayBuffer();
      }
    } else if (target.startsWith('/walk/')) {
      assert.match(await response.text(), /<canvas id="view"/);
    } else {
      await response.arrayBuffer();
    }
  }
});

test('precomputed sunlight and Lite triangles span their advertised dimensions', () => {
  const bin = name => gunzipSync(readFileSync(resolve(root, 'dist/arena', name)));
  const probes = bin('daylight.bin');
  const [x, z, y] = [0, 4, 8].map(offset => probes.readUInt32LE(offset));
  assert.equal(probes.length, 12 + 4 * x * z * y);
  // Without a C++ compiler the build uses one neutral ambient sample.
  if (x * z * y !== 1) {
    assert.ok(x >= 128 && z >= 96 && y >= 6);
    assert.ok(probes.subarray(12).some(n => n > 128));
    assert.ok(probes.subarray(12).some(n => n < 28));
  }
  const canopy = bin('canopy.bin');
  assert.equal(canopy.toString('ascii', 0, 4), 'LEF1');
  assert.equal(canopy.length, 8 + 16 * canopy.readUInt32LE(4));
  assert.ok(canopy.readUInt32LE(4) > 1000);
  const lite = bin('lite.bin');
  assert.equal(lite.toString('ascii', 0, 4), 'ALS1');
  const chunks = lite.readUInt32LE(4), count = lite.readUInt32LE(8);
  assert.ok(count > 100000 && chunks > 0);
  assert.equal(lite.byteLength, 16 + chunks * 32 + 24 * count);
  let next = 0;
  for (let i = 0; i < chunks; ++i) {
    const offset = 16 + i * 32;
    assert.equal(lite.readFloatLE(offset), next);
    next += lite.readFloatLE(offset + 4);
    assert.ok(lite.readFloatLE(offset + 20) > 0 && lite.readFloatLE(offset + 24) > 0);
  }
  assert.equal(next, count);
  const mod = new WebAssembly.Module(readFileSync(resolve(root, 'dist/arena/raster.wasm')));
  assert.deepEqual(WebAssembly.Module.imports(mod), []);
  const raster = new WebAssembly.Instance(mod).exports;
  for (const name of ['prepare', 'render', 'figure', 'shadow']) assert.equal(typeof raster[name], 'function');
  assert.ok(raster.memory instanceof WebAssembly.Memory);
});

test('the downloadable arena contains a local sound bank and landscape manifest', () => {
  const opts = JSON.parse(read('dist/arena/arena.webmanifest'));
  assert.equal(opts.orientation, 'landscape');
  assert.equal(opts.display, 'fullscreen');
  const cues = JSON.parse(read('dist/arena/cues.json'));
  const source = readFileSync(resolve(root, 'assets/arena/soundbank.mp3'));
  assert.deepEqual(readFileSync(resolve(root, 'dist/arena/soundbank.mp3')), source);
  assert.ok(source.length > 100000);
  for (const cue of ['carbine', 'compact', 'scatter', 'scout', 'sidearm', 'heavy', 'flyby',
                     'out', 'into', 'bolt', 'rack', 'jump', 'land', 'step0', 'grass0', 'vest', 'score', 'air',
                     'pinpull', 'toss', 'bounce', 'shock', 'smallDraw', 'belt', 'pickup', 'pingmark']) {
    assert.equal(cues[cue].length, 2, cue);
    const [start, duration] = cues[cue];
    assert.ok(Number.isFinite(start) && start >= 0 && Number.isFinite(duration) && duration > 0, cue);
  }
});
