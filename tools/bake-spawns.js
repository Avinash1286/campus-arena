'use strict';

// Offline geometry work. Only small lists of cell numbers and the connected
// walking grid go into world.json. The runtime still selects a new place for
// each return using live players, hazards, objectives and recent activity.
const fs=require('node:fs');
const {makeWalker}=require('../src/walk/core.js');
const {trace}=require('../src/arena/movement.js');
const {build,distances}=require('../src/arena/navigation.js');
const {TRACK}=require('../src/arena/rules.js');

function bake(world) {
  const [cx,,cz]=world.places.find(p=>p.name==='Basketball court').anchor;
  const walker=makeWalker(world);
  const nav=build(world,walker,cx,cz);
  const {wall,width:w,height,x0,z0,step}=nav;
  const point=k=>({x:x0+(k%w)*step,z:z0+Math.floor(k/w)*step});
  const cells=[],sites=[],nodes=[];
  const sq=(a,b)=>(a.x-b.x)**2+(a.z-b.z)**2;
  // Check diagonals as well as cardinal directions. Avoid a body under a
  // backboard brace, a footing on a stair edge or a one-way jump onto a prop.
  function stable(x,z,h) {
    for(let u=-2;u<=2;u+=2)for(let v=-2;v<=2;v+=2)
      if((u||v) && Math.abs(walker.floor([x+u,z+v])-h)>1.35)return false;
    return true;
  }
  // Old round saves can still have objectives on the original court.
  const reserved=(u,v)=>TRACK.some(([x,z])=>(u-x)**2+(v-z)**2<22**2) ||
    (u-15)**2+(v-28)**2<17**2 || (u+15)**2+(v+28)**2<17**2 ||
    u*u+(Math.abs(v)-69)**2<12**2;
  for(let i=0;i<wall.length;i++) {
    if(wall[i] || wall[i-1] || wall[i+1] || wall[i-w] || wall[i+w])continue;
    const {x,z}=point(i),y=walker.floor([x,z]);
    if(!stable(x,z,y))continue;
    const clear=walker.clear([x,z]);
    if(clear<1.5)continue;
    if(world.aerial?.some(a=>a.bottom<y+world.eye+1 &&
        (x-a.shape[0])**2+(z-a.shape[1])**2<(Math.hypot(a.shape[2],a.shape[3])+world.radius)**2))continue;
    const p={i,x,z,y,clear,spawn:!reserved(x-cx,z-cz)};
    nodes[i]=p;
    cells.push(p);
    if(p.spawn)sites.push(i);
  }

  // Weight separate parts of campus, not the number of square metres in a
  // courtyard. A wide field would otherwise dominate much narrower lanes.
  const bins=new Map();
  for(const p of cells) {
    const key=Math.floor(p.x/76)*512+Math.floor(p.z/76);
    if(!bins.has(key))bins.set(key,[]);
    bins.get(key).push(p);
  }
  let seed=72418;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  function shuffle(list) {
    for(let i=list.length-1;i>0;i--){
      const j=Math.floor(rand()*(i+1));
      [list[i],list[j]]=[list[j],list[i]];
    }
    return list;
  }
  const queue=new Int32Array(wall.length),field=new Uint16Array(wall.length);
  const routes=p=>distances(nav,p,76,field,queue);
  const around=(p,range)=>{
    const r=Math.ceil(range/step),pool=[];
    for(let z=-r;z<=r;z++)for(let x=-r;x<=r;x++) {
      const q=nodes[p.i+z*w+x];
      if(q && sq(q,p)<=range*range)pool.push(q);
    }
    return pool;
  };
  function line(a,b) {
    const x=b.x-a.x,z=b.z-a.z,dist=Math.hypot(x,z);
    // A wide runnable corridor is important for carriers and for dodging.
    for(let k=0;k<=dist;k+=step/2) {
      const u=Math.round((a.x+x*k/dist-x0)/step),v=Math.round((a.z+z*k/dist-z0)/step);
      if(!nodes[u+v*w])return false;
    }
    const eye={...a,y:a.y+world.eye};
    return trace(walker,world,eye,[x/dist,0,z/dist],dist,1.8)>=dist;
  }
  // The first two starts are a clear and level duel lane at any heading.
  // Other squad members are staggered to either side. Both squads leave
  // equal travel time to the first scoring area.
  function formation(center,kind,angle) {
    const posts=kind==='posts',shift=kind==='shift',flags=kind==='flags';
    const ux=Math.cos(angle),uz=Math.sin(angle);
    const offset=d=>Math.round(ux*d/step)+w*Math.round(uz*d/step);
    const gap=posts?68:flags?48:44+4*Math.floor(rand()*3);
    const start=offset(gap),a=nodes[center.i+start],b=nodes[center.i-start];
    if(!a?.spawn || !b?.spawn || a.clear<6 || b.clear<6 || Math.abs(a.y-b.y)>.04)return;
    let goals=[];
    if(flags) {
      const delta=offset(68);
      goals=[nodes[center.i+delta],nodes[center.i-delta]];
      if(goals.some(p=>!p || p.clear<8) || !line(...goals))return;
    } else if(posts) {
      const delta=offset(40);
      goals=[nodes[center.i-delta],center,nodes[center.i+delta]];
      if(goals.some(p=>!p || p.clear<14.1))return;
    } else if(shift)goals=[center];
    if(!line(a,b))return;
    const keepClear=p=>goals.every(q=>sq(p,q)>=(flags?16:posts?20:24)**2);
    const starts=[a,b];
    const pool=around(center,kind==='solo'?158:112);
    const path=routes(center);
    // The extra seats in a free-for-all surround the fight. A team starts
    // on its side of the lane, with room to move as soon as the clock runs.
    const ffa=kind==='solo';
    for(let k=2;k<8;k++) {
      const side=k%2?-1:1;
      let pick,top=-Infinity;
      for(const p of pool) {
        if(!p.spawn || p.clear<4 || path[p.i]>(ffa?51:34) || !keepClear(p))continue;
        const along=((p.x-center.x)*ux+(p.z-center.z)*uz)*side;
        if(!ffa && (along<gap-11 || along>gap+36 || sq(p,starts[k%2])>54**2))continue;
        let separation=Infinity;
        for(const q of starts)separation=Math.min(separation,sq(p,q));
        if(separation<(ffa?40:16)**2)continue;
        const score=Math.min(ffa?88:33,Math.sqrt(separation))+Math.min(p.clear,14)*.45-
          (ffa?Math.abs(path[p.i]*step-104)*.19:Math.abs(along-gap)*.53)+rand()*6;
        if(score>top){pick=p;top=score;}
      }
      if(!pick)return;
      starts.push(pick);
    }
    if(shift) {
      // Use the same eight stops throughout a replay, including after a
      // Worker restore. Keep all future stops off the starting positions.
      for(let k=1;k<8;k++) {
        const prev=goals.at(-1);
        const d=routes(prev);
        let pick,top=-Infinity;
        for(const p of cells) {
          if(p.clear<19.1 || d[p.i]>72 || d[p.i]<15 || starts.some(q=>sq(p,q)<23**2))continue;
          let nearest=Infinity;
          for(const q of goals)nearest=Math.min(nearest,sq(p,q));
          if(nearest<48**2)continue;
          const score=Math.min(150,Math.sqrt(nearest))-Math.abs(d[p.i]*step-162)*.34+rand()*32;
          if(score>top){pick=p;top=score;}
        }
        if(!pick)return;
        goals.push(pick);
      }
      routes(center);
    }
    // Cases follow this round's fight, including when it is by the gate.
    // The wire format still carries the same eight cooldown slots.
    const cases=[];
    for(let k=0;k<8;k++) {
      let pick,top=-Infinity;
      for(const p of pool) {
        if(p.clear<3 || path[p.i]>44 || !keepClear(p) || starts.some(q=>sq(p,q)<16**2))continue;
        const along=((p.x-center.x)*ux+(p.z-center.z)*uz)*(k%2?-1:1);
        if(along<0)continue;
        let nearest=Infinity;
        for(const q of cases)nearest=Math.min(nearest,sq(p,q));
        if(nearest<22**2)continue;
        const score=Math.min(50,Math.sqrt(nearest))-Math.abs(along-(k<4?22:73))*.23-
          Math.abs(path[p.i]*step-(k<4?62:106))*.17+rand()*5;
        if(score>top){pick=p;top=score;}
      }
      if(!pick)return;
      cases.push(pick);
    }
    const ids=list=>list.map(p=>p.i);
    return {starts:ids(starts),goals:ids(goals),cases:ids(cases)};
  }
  const areas=[],ranges={};
  for(const kind of ['solo','teams','flags','posts','shift']) {
    const from=areas.length;
    const groups=shuffle([...bins.values()]);
    const choices=groups.map(list=>shuffle([...list]).filter(p=>p.clear>=(kind==='shift'?19.1:kind==='posts'?14.1:5)));
    for(let pass=0;pass<3;pass++)for(const bucket of choices) {
      for(let j=0;j<18 && bucket.length;j++) {
        const c=bucket.pop(),start=Math.floor(rand()*32);
        let item;
        for(let k=0;k<16 && !item;k++)item=formation(c,kind,(start+k*7)*Math.PI/16);
        if(item){areas.push(item);break;}
      }
    }
    const count=areas.length-from;
    if(count<12)throw Error('Insufficient playable areas for '+kind+': '+count);
    ranges[kind]=[from,count];
  }
  // Alternating runs of walls and open cells, starting at the closed border.
  const runs=[];
  let prior=1,n=0;
  for(const flag of wall) {
    if(flag!==prior){runs.push(n);n=0;prior=flag;}
    n++;
  }
  runs.push(n);
  return {x0,z0,step,width:w,height,runs,sites,areas,ranges};
}

if(require.main===module) {
  const file=process.argv[2];
  const world=JSON.parse(fs.readFileSync(file,'utf8'));
  const plan=world.spawnPlan=bake(world);
  fs.writeFileSync(file,JSON.stringify(world));
  console.log(plan.sites.length+' validated spawn sites, '+plan.areas.length+' opening formations',plan.ranges);
}
module.exports={bake};
