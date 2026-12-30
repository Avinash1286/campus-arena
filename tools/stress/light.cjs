'use strict';
// Secondary throughput test for the LAN server. Keep the actual client's
// ACK queue, pulse generation, ammo, aim and weapon prediction. Substituting
// only *client-side* collision/motion removes the largest per-client CPU cost.
// Server-side movement, contacts, hit detection and the wire stay unchanged.
const fs=require('node:fs');
const {createRequire}=require('node:module');
const source=require.resolve('../../src/arena/predict');
const resolve=createRequire(source);
const physics=resolve('./movement.js');
const cheapMotion={...physics,stepMove(_walker,_world,p){return {...p};},contact(){}};
const mod={exports:{}};
const run=new Function('module','require',fs.readFileSync(source,'utf8'));
run(mod,name=>name==='./movement.js'?cheapMotion:resolve(name));
module.exports=mod.exports;
