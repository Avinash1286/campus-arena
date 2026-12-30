'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,layout,closest,PROTECT,rules}=require('../server/duel.js');
const {direction}=require('../src/arena/movement.js');
const world=require('../dist/arena/world.json');
const {walker,cx,cz}=layout(world);
const roster=[0,1,2,3,4,5,6,7];
const gameFor=(mode,seed=45,ids=roster)=>createDuel(world,null,ids,mode,[],seed);
const offsets=game=>game.peek().map(p=>[p.x-cx,p.z-cz]);
const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const restore=game=>createDuel(world,JSON.parse(JSON.stringify(game.checkpoint())));

function returning(game,ids=roster) {
  for(const id of ids) {
    const p=game.peek()[id];
    p.hp=0;
    p.deaths++;
    p.respawn=1;
  }
}

function checkGround(p,label) {
  const {x,z}=p,y=walker.floor([x,z]);
  assert.ok(p.grounded && walker.clear([x,z])>=1.5,`obstructed spawn ${label}`);
  assert.equal(p.y,y+world.eye,label);
  for(const [dx,dz] of [[2,0],[-2,0],[0,2],[0,-2]]) {
    assert.ok(Math.abs(walker.floor([x+dx,z+dz])-y)<=1.35,`ledge ${label}`);
  }
  for(const [u,v] of rules.TRACK) {
    assert.ok(Math.hypot(x-cx-u,z-cz-v)>=22,`scheduled ring ${label}`);
  }
}

test('seed zero preserves opening positions, other seeds vary duel lanes and squad formations',()=>{
  assert.deepEqual(offsets(gameFor('solo',0)),[
    [0,40],[0,-40],[40,0],[-40,0],[32,24],[-32,-24],[32,-24],[-32,24]
  ]);
  assert.deepEqual(offsets(gameFor('teams',0)),[
    [0,47],[0,-47],[20,52],[20,-52],[-22,52],[-22,-52],[34,46],[34,-46]
  ]);
  for(const [mode,ids] of [['solo',[0,1]],['solo',roster],['flags',roster]]) {
    const positions=new Set(),formations=new Set();
    for(let seed=1;seed<=20;seed++) {
      const game=gameFor(mode,seed,ids),players=game.peek(),points=offsets(game);
      positions.add(points[0].join(','));
      formations.add(points.map(p=>p.join(',')).sort().join('|'));
      for(const [i,p] of players.entries()) {
        const label=`${mode} seed ${seed} seat ${i}`;
        checkGround(p,label);
        for(const other of players.slice(0,i))assert.ok(distance(p,other)>=12,label);
        if(ids.length===2) {
          const hit=closest(world,p,direction(p.yaw,p.pitch),players,i);
          assert.equal(hit.id,1-i,`duel lane obstructed or facing away, ${label}`);
        }
        if(mode==='flags') {
          assert.ok((p.z-cz)*(p.team===0?1:-1)>0,label);
          for(const flag of game.markers.flags)assert.ok(distance(p,flag)>8,label);
        }
      }
    }
    assert.ok(positions.size>=6,`too few opening positions in ${mode}`);
    assert.ok(formations.size>1,`only the seat order changed in ${mode}`);
  }
});

test('eight simultaneous returns reserve separate safe spots and avoid recent positions in every mode',()=>{
  for(const {key} of rules.MODES) {
    const game=gameFor(key),visited=roster.map(()=>new Set());
    for(let round=0;round<6;round++) {
      const before=game.snapshot().players;
      returning(game);
      game.step();
      const players=game.peek();
      for(const [i,p] of players.entries()) {
        const label=`${key} wave ${round} seat ${i}`;
        checkGround(p,label);
        assert.deepEqual([p.hp,p.respawn,p.protection,p.deaths],[100,0,PROTECT,round+1],label);
        assert.ok(distance(p,before[i])>=14,`returned to death site ${label}`);
        for(const q of players.slice(0,i))assert.ok(distance(p,q)>=12,`crowded return ${label}`);
        // Orient only after every seat has a new location. A later seat's
        // previous coordinates could otherwise look like the closest rival.
        const rivals=players.filter(q=>q!==p && (p.team<0 || q.team!==p.team));
        const nearest=Math.min(...rivals.map(q=>distance(p,q)));
        assert.ok(nearest>=24,`enemy too close ${label}`);
        const [dx,,dz]=direction(p.yaw,0);
        assert.ok(rivals.some(q=>Math.hypot(p.x+dx*nearest-q.x,p.z+dz*nearest-q.z)<1e-6),
          `not facing a nearest rival ${label}`);
        for(const zone of game.markers.zones)assert.ok(distance(p,zone)>=zone.radius+2,label);
        for(const flag of game.markers.flags)assert.ok(distance(p,flag)>=10,label);
        visited[i].add(p.x+','+p.z);
      }
    }
    for(const spots of visited)assert.ok(spots.size>=3,`repeating the same pair of pads in ${key}`);
  }
});

test('a live zone, dropped flag or fresh badge disqualifies the preferred return site',()=>{
  for(const mode of ['shift','flags','collect']) {
    const game=gameFor(mode);
    returning(game,[0]);
    // First find the winning spot in the same state, before placing an objective there.
    const probe=restore(game);
    probe.step();
    const {x,z}=probe.peek()[0],site={x,z,y:walker.floor([x,z])};
    const {zones,flags,badges}=game.markers;
    if(mode==='shift')Object.assign(zones[0],site);
    if(mode==='flags')Object.assign(flags[1],site,{home:false,expires:600});
    if(mode==='collect')badges.push({...site,id:1,team:1,expires:600});
    game.step();
    const [p,...others]=game.peek();
    const margin=mode==='shift'?zones[0].radius+2:mode==='flags'?10:8;
    assert.ok(distance(p,site)>=margin,`returned onto ${mode} objective`);
    assert.equal(p.protection,PROTECT);
    for(const q of others)if(p.team!==q.team)assert.ok(distance(p,q)>=24,mode);
    if(mode==='flags')assert.equal(flags[1].carrier,-1);
    if(mode==='collect')assert.equal(game.markers.badges.length,1);
  }
});

test('checkpoint replay preserves the seed, recent placements and pending simultaneous returns',()=>{
  const game=gameFor('solo');
  returning(game);
  game.step();
  returning(game,[1,3,6]);
  const replay=restore(game);
  for(const ids of [[],roster,[0,2,4,5,7],roster]) {
    for(const match of [game,replay]) {
      returning(match,ids);
      match.step();
    }
    assert.deepEqual(replay.checkpoint(),game.checkpoint());
  }
});
