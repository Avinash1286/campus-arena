// Package the independently built game and D1 worker for Sites. No .git or private files.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const {createHash}=require('node:crypto');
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
// Fetch one script and one stylesheet for the hosted menu, even on a
// cold mobile connection. Keep the individual static files too, including
// models.js for the mesh-building Worker and older open versions of the page.
let html=fs.readFileSync(entry,'utf8').replace('<html lang="en">','<html lang="en" data-transport="http">');
function combine(pattern,loader) {
  const sources=[...html.matchAll(pattern)];
  if (!sources.length) throw Error('No '+loader+' sources found in the arena page');
  const content=sources.map(([,name])=>fs.readFileSync(path.join(client,name),'utf8'))
    .join(loader==='js'?'\n;\n':'\n');
  const {code}=esbuild.transformSync(content,{minify:true,loader,target:'es2022',legalComments:'inline'});
  const id=createHash('sha256').update(code).digest('hex').slice(0,12);
  const filename='play-'+id+'.'+loader;
  for (const old of fs.readdirSync(client)) {
    if (/^play-[a-f0-9]{12}\.(css|js)$/.test(old) && old.endsWith('.'+loader) && old!==filename)
      fs.unlinkSync(path.join(client,old));
  }
  fs.writeFileSync(path.join(client,filename),code);
  let emitted=false;
  html=html.replace(pattern,(tag,name)=>{
    if (emitted) return '';
    emitted=true;
    return tag.replace(name,filename);
  });
  console.log(sources.length+' '+loader+' files → '+filename+' ('+Buffer.byteLength(code)+' bytes)');
}
combine(/<script defer src="([\w-]+\.js)"><\/script>/g,'js');
combine(/<link rel="stylesheet" href="([\w-]+\.css)">/g,'css');
fs.writeFileSync(entry,html.replace(/^[ \t]+\n/gm,''));
esbuild.buildSync({
  absWorkingDir:root,entryPoints:['server/cloud-worker.js'],bundle:true,platform:'browser',
  format:'esm',target:'es2022',outfile:'dist/server/index.js'
});
