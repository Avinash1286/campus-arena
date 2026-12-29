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
  assert.equal(raw.toString('ascii', 0, 4), 'CAR1');
  const chunks = raw.readUInt32LE(4), vertices = raw.readUInt32LE(8), indices = raw.readUInt32LE(12);
  assert.equal(raw.byteLength, 16 + 36 * chunks + 15 * vertices + 4 * indices);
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

test('the menu, both launch links and their local resources resolve', async t => {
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
  assert.match(menu, /<title>Campus Arena · 1v1<\/title>/);
  assert.match(menu, /href="\/walk\/\?at=1"/);
  assert.match(menu, /href="\/passport\/"/);
  assert.match(menu, /href="THIRD_PARTY_NOTICES.txt"/);
  for (const [, target] of menu.matchAll(/(?:src|href)="([^"]+)"/g)) {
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
