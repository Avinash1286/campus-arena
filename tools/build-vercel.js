// npm run build:vercel -- --endpoint=wss://game.example.org/ws
// Only dist/vercel is deployable. The other dist/ directories include server code.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {gunzipSync, gzipSync} = require('node:zlib');
const {transformSync} = require('esbuild');
const root = path.resolve(__dirname, '..');

function socketEndpoint(value) {
  // This exact literal goes into both an HTML attribute and a CSP directive.
  if (typeof value === 'string' && /^wss:\/\/[a-z0-9.-]+(?::[0-9]+)?\/ws$/i.test(value)) {
    const url = new URL(value);
    if (url.hostname.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
        && url.port !== '0' && url.href === value.toLowerCase()) return url.href;
  }
  throw Error('Expected --endpoint=wss://host/ws without credentials, query or fragment');
}

const config = {
  // Passport resolves its data and scripts relative to the page directory.
  trailingSlash: true,
  headers: [
    {source: '/(.*)', headers: [
      {key: 'Cache-Control', value: 'public, max-age=0, must-revalidate'},
      {key: 'X-Content-Type-Options', value: 'nosniff'},
      {key: 'Referrer-Policy', value: 'no-referrer'},
      {key: 'X-Frame-Options', value: 'DENY'}
    ]},
    ...['/play-(.*)', '/assets/(.*)', '/passport/data/(.*)'].map(source=>({source, headers: [
      {key: 'Cache-Control', value: 'public, max-age=31536000, immutable'}
    ]}))
  ]
};

function packageFiles(endpoint, project = root) {
  endpoint = socketEndpoint(endpoint);
  const files = new Map();
  function read(name) {
    const file = path.join(project, name);
    if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) {
      throw Error('Expected a regular build file: ' + name);
    }
    return fs.readFileSync(file);
  }
  const arena = name => read('dist/arena/' + name);
  if (!arena('network.js').equals(read('src/arena/network.js'))) {
    throw Error('Stale arena client. Run npm run build:arena first.');
  }
  // Keep the original URLs for tabs that are already open, including v2/v3
  // model workers. Only content-addressed URLs may skip revalidation.
  const assets = new Map();
  for (const name of [
    'favicon.svg', 'models.js', 'world.json', 'campus.bin', 'canopy.bin', 'daylight.bin',
    'lite.bin', 'raster.wasm', 'cues.json', 'soundbank.mp3', 'ground.webp', 'ridge.webp',
    'roam.webp', 'locals.webp', 'players.webp', 'gear.webp', 'loadout.webp', 'battle.webp',
    ...['plaster','concrete','brick','tarmac','grass','slate','stone'].map(k => 'materials/' + k + '.jpg')
  ]) {
    let bytes = arena(name);
    files.set(name, bytes);
    // Store differences between adjacent Lite coordinates or matching RGBA
    // channels of consecutive light probes. Keep the original files intact
    // for older tabs. The asset's name tells unpackArenaAsset the stride.
    const stride = name==='lite.bin' ? 1 : name==='daylight.bin' ? 4 : 0;
    let basename = path.posix.basename(name);
    if (stride) {
      const data = gunzipSync(bytes);
      for (let i=data.length-1; i>=stride; i--) data[i] -= data[i-stride];
      const packed = gzipSync(data, {level:9});
      if (packed.length < bytes.length) {
        bytes = packed;
        basename = 'd' + stride + '-' + basename;
      }
    }
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0,12);
    const url = 'assets/' + hash + '-' + basename;
    files.set(url, bytes);
    assets.set(name, url);
  }
  // Rewrite complete literal filenames in HTML, JS and CSS url() only.
  // Preserve protocol selectors such as the worker's ?v=3.
  const linked = new Set();
  function version(source) {
    return source.replace(/(["'(])([\w./-]+)(?=(?:\?v=\d+)?["')])/g, (value, prefix, name) => {
      if (!assets.has(name)) return value;
      linked.add(name);
      return prefix + assets.get(name);
    });
  }
  let html = arena('index.html').toString();
  for (const [from, to] of [
    ['<html lang="en">', '<html lang="en" data-socket="' + endpoint + '">'],
    ["connect-src 'self';", "connect-src 'self' " + endpoint + ';']
  ]) {
    if (html.split(from).length !== 2) throw Error('Unexpected arena page. Check ' + from);
    html = html.replace(from, to);
  }

  // Bundle only scripts and styles referenced by the launcher, in document order.
  for (const [loader, pattern] of [
    ['js', /<script defer src="([\w-]+\.js)"><\/script>/g],
    ['css', /<link rel="stylesheet" href="([\w-]+\.css)">/g]
  ]) {
    const names = [...html.matchAll(pattern)].map(m => m[1]);
    if (!names.length || (loader === 'js' && !names.includes('network.js'))) {
      throw Error('Missing launcher resources for ' + loader);
    }
    const input = names.map(name => arena(name).toString()).join(loader === 'js' ? '\n;\n' : '\n');
    const {code} = transformSync(version(input), {loader, minify: true, target: 'es2022', legalComments: 'inline'});
    const file = 'play-' + createHash('sha256').update(code).digest('hex').slice(0,12) + '.' + loader;
    files.set(file, code);
    html = html.replace(pattern, (tag, name) => name === names[0] ? tag.replace(name, file) : '');
  }
  files.set('index.html', version(html).replace(/^[ \t]+\n/gm, ''));
  for (const name of assets.keys()) {
    if (!linked.has(name)) throw Error('Missing arena asset reference: ' + name);
  }
  for (const name of ['arena.webmanifest','THIRD_PARTY_NOTICES.txt','overview.webp']) files.set(name, arena(name));

  const passport = 'dist/campus-passport/';
  for (const name of ['index.html','preview.jpg','favicon.svg','THIRD_PARTY_NOTICES.txt']) {
    files.set('passport/' + name, read(passport + name));
  }
  // Keep the compressed bytes intact. Passport checks their length and decompresses in JS.
  const data = fs.readdirSync(path.join(project, passport, 'data'));
  if (!data.length) throw Error('Missing Passport data');
  for (const name of data) {
    const match = /^[\w-]+\.([a-f0-9]{10})\.(?:js|css|gz|jpg)$/.exec(name);
    if (!match) throw Error('Unexpected file in Passport data: ' + name);
    const asset = read(passport + 'data/' + name);
    if (!createHash('sha256').update(asset).digest('hex').startsWith(match[1])) {
      throw Error('Stale Passport asset: ' + name);
    }
    files.set('passport/data/' + name, asset);
  }
  files.set('walk/index.html', read('build/walk/index.html'));
  files.set('vercel.json', JSON.stringify(config, null, 2) + '\n');
  return files;
}

function writeFiles(files, out) {
  fs.mkdirSync(out, {recursive: true});
  if (fs.realpathSync(out) !== out) throw Error('Refusing a linked output directory');
  // Fail rather than uploading unrelated workspace files. Only obsolete fingerprinted
  // files from previous builds of this same package are removed.
  for (const rel of fs.readdirSync(out, {recursive: true})) {
    const file = path.join(out, rel);
    const name = rel.split(path.sep).join('/');
    const stat = fs.lstatSync(file);
    if (stat.isDirectory() || (stat.isFile() && files.has(name))) continue;
    if (stat.isFile() && (name==='greetings.json' || /^(?:play-[a-f0-9]{12}\.(?:js|css)|assets\/[a-f0-9]{12}-[\w-]+\.(?:js|json|wasm|bin|mp3|webp|jpg|svg)|passport\/data\/[\w-]+\.[a-f0-9]{10}\.(?:js|css|gz|jpg))$/.test(name))) {
      fs.unlinkSync(file);
    } else throw Error('Unexpected deployment file: ' + name + '. Use a clean dist/vercel directory.');
  }
  for (const [name, contents] of files) {
    const file = path.join(out, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, contents);
  }
}

if (require.main === module) {
  const [arg, ...extra] = process.argv.slice(2);
  if (!arg?.startsWith('--endpoint=') || extra.length) {
    throw Error('Usage: npm run build:vercel -- --endpoint=wss://host/ws');
  }
  const files = packageFiles(arg.slice('--endpoint='.length));
  writeFiles(files, path.join(root, 'dist/vercel'));
  console.log('Packaged ' + files.size + ' static deployment files in dist/vercel');
}
module.exports = {socketEndpoint, packageFiles, writeFiles};
