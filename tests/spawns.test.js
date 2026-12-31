'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,layout,PROTECT,rules,FRAG_REACH,stepGrenade}=require('../server/duel.js');
const {direction,trace,camera}=require('../src/arena/movement.js');
const {exitYaw}=require('../src/arena/spawns.js');
const world=require('../dist/arena/world.json');
const {walker,cx,cz,spawns,pads}=layout(world);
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

function assertHidden(from,to,label) {
  const dx=to.x-from.x,dz=to.z-from.z,span=Math.hypot(dx,dz);
  for(const [height,width] of [[0,0],[.75,0],[-3,0],[-5,0],[-2,1.5],[-2,-1.5]]) {
    const x=dx-dz*width/span,y=to.y+height-from.y,z=dz+dx*width/span;
    const d=Math.hypot(x,y,z);
    assert.ok(trace(walker,world,from,[x/d,y/d,z/d],d)<d-.05,
      label+' exposes a rival at height '+height+', offset '+width);
  }
}

test('seed zero preserves opening positions, other seeds vary covered duel and squad starts',()=>{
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
        if(ids.length===2)assertHidden(p,players[1-i],label);
        if(mode==='flags') {
          assert.ok(distance(p,game.markers.flags[p.team])<distance(p,game.markers.flags[1-p.team]),label);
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
    const area=spawns.area(game.snapshot().area);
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
        // Face a navigable way out without pointing at the nearest rival.
        const rivals=players.filter(q=>q!==p && (p.team<0 || q.team!==p.team));
        const nearest=Math.min(...rivals.map(q=>distance(p,q)));
        assert.ok(nearest>=24,`enemy too close ${label}`);
        const [dx,,dz]=direction(p.yaw,0);
        const clear=(dx,dz,length)=>{
          for(let d=2;d<=length;d+=2)
            if(!walker.clearAtLeast([p.x+dx*d,p.z+dz*d],.23))return false;
          return true;
        };
        assert.equal(p.yaw,exitYaw(layout(world),p,area),label);
        assert.ok(clear(dx,dz,10),`facing directly into cover ${label}`);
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

test('every campus opening is concealed, balanced and connected to the action',()=>{
  const {plan,nav}=spawns;
  const {distances}=require('../src/arena/navigation');
  assert.ok(plan && plan.sites.length>9000 && plan.areas.length>600);
  const connected=distances(nav,{x:cx,z:cz});
  const points=new Set();
  for(const cell of plan.sites) {
    const [x,z]=pads[spawns.ids[cell]];
    assert.ok(connected[cell]<65535 && !nav.wall[cell]);
    points.add(x+','+z);
  }
  assert.equal(points.size,plan.sites.length);
  for(const [mode,[first,count]] of Object.entries(plan.ranges)){
    const sectors=new Set();
    for(let n=0;n<count;n++) {
      const seed=n || count,label=mode+' opening '+n;
      const area=spawns.area(first+n),game=gameFor(mode,seed),players=game.peek();
      assert.equal(game.snapshot().area,first+n);
      const {starts,cases,goals,focus}=plan.areas[first+n];
      assert.equal(new Set([...starts,...cases,...goals]).size,16+goals.length,label);
      for(const cell of [...cases,...goals])assert.ok(connected[cell]<65535,label);
      const [a,b]=players;
      assert.ok(connected[focus]<65535,label+' missing neutral meeting area');
      const walk=distances(nav,area,150);
      assert.ok(distance(a,b)>=165,label+' duel starts too close');
      sectors.add(Math.floor(a.x/100)+','+Math.floor(a.z/100));
      for(const [i,p] of players.entries()){
        assert.equal(p.y,walker.floor([p.x,p.z])+world.eye,label);
        assert.ok(walker.clearAtLeast([p.x,p.z],1.5),label);
        const steps=walk[starts[i]];
        assert.ok(steps>=30 && steps<=(mode==='solo'?150:76),label+' unreachable approach');
        assert.equal(p.yaw,exitYaw(layout(world),p,area),label+' unexpected exit');
        if(mode!=='solo' && i%2)
          assert.ok(Math.abs(steps-walk[starts[i-1]])<=7,label+' uneven sprint to meeting area');
        const cam=camera(walker,world,p,true);
        for(const q of players) {
          if(q===p || p.team>=0 && p.team===q.team)continue;
          assertHidden(p,q,label+' from seat '+i);
          const x=q.x-cam.x,z=q.z-cam.z;
          if((x*Math.sin(cam.yaw)-z*Math.cos(cam.yaw))<Math.hypot(x,z)*Math.SQRT1_2)continue;
          for(const y of [q.y-cam.y,q.y-cam.y-3]) {
            const d=Math.hypot(x,y,z);
            assert.ok(trace(walker,world,cam,[x/d,y/d,z/d],d)<d-.05,label+' third-person exposure');
          }
        }
        for(let d=2;d<=14;d+=2) {
          const ahead=[p.x+Math.sin(p.yaw)*d,p.z-Math.cos(p.yaw)*d];
          assert.ok(walker.clearAtLeast(ahead,.23),label+' faces a wall at seat '+i);
        }
        for(const q of players.slice(0,i)){
          const limit=mode==='solo'?84:p.team===q.team?18:104;
          assert.ok(distance(p,q)>=limit,label);
        }
        if(mode==='flags')assert.ok(distance(p,area.goals[p.team])<distance(p,area.goals[1-p.team]),label);
        for(const q of area.supplies)assert.ok(distance(p,q)>=16,label);
        for(const q of area.goals)assert.ok(distance(p,q)>=(mode==='flags'?16:mode==='posts'?20:23),label);
      }
      assert.equal(area.supplies.filter(s=>s.kind==='ammo').length,4,label);
    }
    assert.ok(sectors.size>=24,mode+' lacks campus coverage: '+sectors.size);
  }
});

test('the first player back after a trade has a clear path even with no living opponent',()=>{
  for(const mode of rules.MODES) {
    const game=gameFor(mode.key,719231,[0,1]);
    returning(game,[0,1]);
    game.peek()[1].respawn=8;
    game.step();
    const [p,q]=game.peek();
    assert.ok(!p.respawn && q.respawn);
    for(let d=2;d<=14;d+=2){
      const ahead=[p.x+Math.sin(p.yaw)*d,p.z-Math.cos(p.yaw)*d];
      assert.ok(walker.clearAtLeast(ahead,.23),mode.key+' faces a wall after a trade');
    }
  }
});

test('a projected blast blocks a return spot even before a grenade gets close',()=>{
  const match=gameFor('solo',17,[0,1]);
  returning(match,[0]);
  const probe=restore(match);
  probe.step();
  const site=probe.peek()[0];
  // Fly in from clear ground far enough away that checking the current
  // position alone would miss this hazard. Pick a path clear of cover.
  let grenade,detonation;
  for(let angle=0;angle<Math.PI*2;angle+=Math.PI/16) {
    const dx=Math.cos(angle),dz=Math.sin(angle);
    const g={by:1,id:1,x:site.x-dx*63,y:site.y,z:site.z-dz*63,
      vx:dx*90,vy:16,vz:dz*90,fuse:42,bounces:0};
    const end={...g};
    while(end.fuse>0)stepGrenade(walker,world,end);
    if(distance(end,site)<4){grenade=g;detonation=end;break;}
  }
  assert.ok(grenade && distance(grenade,site)>FRAG_REACH+5);
  const state=match.checkpoint();
  const active=createDuel(world,{...state,eventId:1,grenades:[grenade]});
  const next={...grenade};stepGrenade(walker,world,next);
  active.step();
  assert.deepEqual(active.snapshot().grenades,[next],'prediction altered real flight');
  assert.ok(distance(active.peek()[0],detonation)>=FRAG_REACH+5);
});

test('consecutive deaths change approach and follow the action outside the court',()=>{
  const {step}=spawns.nav;
  const {distances,cell}=require('../src/arena/navigation');
  const sectors=new Set();
  for(const index of [10,35,54,89,102,132,149,168,185]) {
    const game=gameFor('solo',index,[0,1]),enemy=game.peek()[1];
    const field=distances(spawns.nav,enemy),recent=new Set();
    for(let j=0;j<8;j++){
      // Respect the minimum three-second interval between lives.
      for(let elapsed=1;elapsed<180;elapsed++)game.step();
      returning(game,[0]);game.step();
      const p=game.peek()[0];
      const at=cell(spawns.nav,p);
      assert.ok(!recent.has(at),'a recently used point was repeated');
      const walk=field[at]*step;
      assert.ok(walk<=424,'return too far from the action');
      if(walk>=300)assertHidden(enemy,p,'longer routes must buy real cover');
      assert.ok(distance(p,enemy)>=38);
      sectors.add(Math.floor(p.x/100)+','+Math.floor(p.z/100));
      recent.add(at);
    }
  }
  assert.ok(sectors.size>=18,'returns remained clustered in '+sectors.size+' sectors');
});
