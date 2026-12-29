// Check the real generated builds as well as the server's isolated fixtures.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {once} = require('node:events');
const {createServer} = require('../tools/serve-arena.js');

const root = resolve(__dirname, '..');
const read = name => readFileSync(resolve(root, name), 'utf8');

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
  assert.match(menu, /<title>Campus Arena<\/title>/);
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
