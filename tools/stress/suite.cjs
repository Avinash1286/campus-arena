'use strict';
// Bounded, sequential and isolated. There is deliberately no host option.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {options}=require('./run.cjs');
const sets={
  boundary:[1,2,3,5,3,2,1].map(rooms=>['--rooms='+rooms,'--seconds=60','--warm=10']),
  duels:[1,2,3,4,5,8].map(rooms=>['--rooms='+rooms,'--seats=2','--mode=solo','--seconds=45','--warm=9']),
  drill:[1,2,3,5].map(rooms=>['--rooms='+rooms,'--scenario=drill','--seconds=35','--warm=7']),
  node:[1,3,5,8,10,15,25,50].map(rooms=>['--rooms='+rooms,'--backend=node','--seconds=35','--warm=7','--jobs=3'])
};
function run(name,folder) {
  if(!Object.hasOwn(sets,name) || !folder) throw Error('Use node suite.cjs '+Object.keys(sets).join('|')+' NEW_DIRECTORY');
  fs.mkdirSync(folder,{recursive:false});
  let i=0;
  for(const args of sets[name]){
    const cfg=options(args);
    const id=name+'-'+String(++i).padStart(2,'0')+'-'+cfg.rooms+'x'+cfg.seats;
    const file=path.resolve(folder,id+'.json');
    console.error('Starting '+id);
    const r=spawnSync(process.execPath,[path.resolve(__dirname,'run.cjs'),'--out='+file,...args],{stdio:'inherit'});
    if(r.error || r.signal || !fs.existsSync(file)) throw r.error || Error('Interrupted during '+id);
    const entry=JSON.parse(fs.readFileSync(file));
    console.log(id,entry.pass?'PASS':entry.error||entry.fail.join(', '));
    if(r.status!==0) {process.exitCode=1;break;}
  }
}
if(require.main===module)run(...process.argv.slice(2));
module.exports={sets};
