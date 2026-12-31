'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const {gunzipSync} = require('node:zlib');
const {socketEndpoint, packageFiles, writeFiles} = require('../tools/build-vercel');
const endpoint = 'wss://game.example.org/ws';

test('a split deployment requires a single explicit secure /ws endpoint', () => {
  for (const bad of [undefined, '', '/ws', 'ws://game.example.org/ws', 'https://game.example.org/ws',
    endpoint + '?token=test', endpoint + '#fragment', endpoint + '/', endpoint + " 'self'",
    'wss://user@game.example.org/ws', 'wss://*/ws', 'wss://game.example.org/../ws']) {
    assert.throws(() => socketEndpoint(bad));
  }
  assert.equal(socketEndpoint(endpoint), endpoint);
  assert.equal(socketEndpoint('wss://game.example.org:8443/ws'), 'wss://game.example.org:8443/ws');
});

test('browser and load harness keep same-origin sockets unless the page specifies the game server', () => {
  const source = fs.readFileSync(require.resolve('../src/arena/network.js'), 'utf8');
  function target(href, socket) {
    let result;
    class WebSocket {
      constructor(url) {result = url.href;}
      close() {}
    }
    const ctx = {WebSocket, URL, performance, setTimeout, clearTimeout, clearInterval, location: new URL(href)};
    if (socket !== undefined) ctx.document = {documentElement: {dataset: {socket}}};
    const channel = vm.runInNewContext(source + '\nArenaNetwork.socket()', ctx);
    channel.open({});
    channel.close();
    return result;
  }
  assert.equal(target('http://127.0.0.1:3001/'), 'ws://127.0.0.1:3001/ws');
  assert.equal(target('https://play.example.org/', ''), 'wss://play.example.org/ws');
  assert.equal(target('https://play.example.org/?socket=bad#join=ABCDEFGH', endpoint), endpoint);
});

test('the Vercel output contains the split client and both original pages, with no Worker or private files', async t => {
  const files = packageFiles(endpoint);
  const html = files.get('index.html');
  assert.ok(html.includes('data-socket="' + endpoint + '"'));
  assert.ok(html.includes("connect-src 'self' " + endpoint + ';'));
  assert.doesNotMatch(html, /data-transport=/);
  const scripts=[...html.matchAll(/<script defer src="([^"]+)"/g)];
  assert.equal(scripts.length,1);
  const script=files.get(scripts[0][1]);
  const css=files.get(html.match(/<link rel="stylesheet" href="([^"]+)"/)[1]);
  const references=html+css+script;
  const immutable=JSON.parse(files.get('vercel.json')).headers
    .filter(rule=>rule.headers.some(h=>h.key==='Cache-Control' && h.value.includes('immutable')))
    .map(rule=>new RegExp('^'+rule.source+'$'));
  const cached=name=>immutable.some(pattern=>pattern.test('/'+name));
  assert.ok(cached(scripts[0][1]));
  const unpack=vm.runInNewContext(fs.readFileSync(require.resolve('../src/arena/software.js'),'utf8')+
    '\nunpackArenaAsset',{Response,DecompressionStream,fetch:async name=>new Response(files.get(name))});
  for(const name of ['index.html','world.json','models.js','raster.wasm','campus.bin'])assert.ok(!cached(name));
  for(const [name,data] of files) {
    if(!name.startsWith('assets/'))continue;
    assert.ok(cached(name) && references.includes(name),name);
    assert.ok(name.startsWith('assets/'+createHash('sha256').update(data).digest('hex').slice(0,12)+'-'));
    const original=name.slice('assets/'.length+13).replace(/^d[14]-/,'');
    if(original==='lite.bin' || original==='daylight.bin') {
      const legacy=files.get(original);
      assert.ok(data.length<=legacy.length);
      assert.deepEqual(Buffer.from(await unpack(name)),gunzipSync(legacy));
      continue;
    }
    assert.deepEqual(data,files.get(original.endsWith('.jpg')?'materials/'+original:original));
  }
  assert.match(script,/assets\/[a-f0-9]{12}-models\.js\?v=3/);
  assert.match(script,/assets\/[a-f0-9]{12}-world\.json\?v=4/);
  assert.match(css,/assets\/[a-f0-9]{12}-loadout\.webp/);
  for (const [, name] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) assert.ok(files.has(name), name);
  assert.deepEqual(files.get('world.json'), fs.readFileSync(require.resolve('../dist/arena/world.json')));
  for (const name of ['models.js', 'raster.wasm', 'THIRD_PARTY_NOTICES.txt', 'passport/THIRD_PARTY_NOTICES.txt',
    'passport/index.html', 'walk/index.html']) assert.ok(files.has(name), name);
  for (const [, name] of files.get('passport/index.html').toString().matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.ok(files.has('passport/' + name), name);
  }
  for (const name of files.keys()) assert.doesNotMatch(name, /^(?:\.|server\/|src\/|drizzle\/|build\/|passport\/vercel.json|walk\/world.json)/);
  const out = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'arena-static-'));
  t.after(() => fs.rmSync(out, {force: true, recursive: true}));
  writeFiles(files, out);
  writeFiles(files, out);
  fs.writeFileSync(path.join(out, 'unrelated.txt'), 'unrelated');
  assert.throws(() => writeFiles(files, out), /Unexpected deployment file/);
});
