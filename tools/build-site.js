// Package the independently built game and D1 worker for Sites. No .git or private files.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const output = path.join(root,'dist');
const client = path.join(output,'client');
fs.mkdirSync(client,{recursive:true});

function copy(source, target) {
  fs.cpSync(path.join(root,source),path.join(output,target),{recursive:true});
}
copy('dist/arena','client');
copy('dist/campus-passport','client/passport');
copy('build/walk/index.html','client/walk/index.html');
copy('drizzle','drizzle');
copy('.openai/hosting.json','.openai/hosting.json');

const entry = path.join(client,'index.html');
fs.writeFileSync(entry, fs.readFileSync(entry,'utf8').replace('<html lang="en">','<html lang="en" data-transport="http">'));
esbuild.buildSync({
  absWorkingDir:root,entryPoints:['server/cloud-worker.js'],bundle:true,platform:'browser',
  format:'esm',target:'es2022',outfile:'dist/server/index.js'
});
