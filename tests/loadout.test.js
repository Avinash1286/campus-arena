'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDuel,freshArms,stepWeapon,shotRay,WEAPONS,TICK_RATE}=require('../server/duel.js');
const {Room,wire}=require('../server/rooms.js');
const prediction=require('../src/arena/predict.js');
const court={radius:2.5,eye:10,boxes:[],discs:[],floors:[],
  places:[{name:'Basketball court',anchor:[0,0,0]}]};
const ms=1000/TICK_RATE;
const controls={forward:0,right:0,yaw:0,pitch:.8};
const equip=16;

function startRoom() {
  const room=new Room('ABCDEFGH',court,0);
  for(const id of [0,1]) {
    room.enter(()=>{},'Player '+id,null,0);
    room.command(id,{type:'loaded'},0);
    room.command(id,{type:'ready',value:true},0);
  }
  room.advance(3000);
  return room;
}

test('each weapon keeps its own rounds when a reload is interrupted or finishes during a switch',()=>{
  const p=freshArms();
  function select(weapon) {
    if(weapon===p.weapon)return;
    stepWeapon(p,{weapon});
    assert.equal(p.equip,equip);
    for(let t=0;t<equip;t++)stepWeapon(p,{weapon});
  }
  for(const [i,gun] of WEAPONS.entries()) {
    select(i);
    // Leave a distinct number of rounds missing from every magazine.
    for(let n=1;n<=i+1;n++) {
      for(let t=p.cooldown;t>0;t--)stepWeapon(p,{});
      assert.ok(stepWeapon(p,{fire:true}));
    }
    assert.equal(p.ammo,gun.mag-i-1);
  }
  for(const [i,gun] of WEAPONS.entries()) {
    select(i);
    assert.equal(p.ammo,gun.mag-i-1);
    stepWeapon(p,{reload:true});
    for(let t=2;t<gun.reload;t++)stepWeapon(p,{});
    assert.equal(p.reload,2);
    select((i+1)%WEAPONS.length);
    assert.equal(p.reload,0);
    select(i);
    assert.equal(p.ammo,gun.mag-i-1);
    stepWeapon(p,{reload:true});
    for(let t=1;t<gun.reload;t++)stepWeapon(p,{});
    assert.equal(p.reload,1);
    select((i+1)%WEAPONS.length);
    assert.equal(p.mags[i],gun.mag);
  }
});

test('switching away from an empty magazine restarts its automatic reload only after equip',()=>{
  const p=freshArms(2),gun=WEAPONS[p.weapon];
  p.ammo=1;
  assert.ok(stepWeapon(p,{fire:true}));
  assert.equal(p.reload,gun.reload);
  stepWeapon(p,{weapon:4});
  assert.equal(p.reload,0);
  stepWeapon(p,{weapon:2});
  for(let t=1;t<equip;t++) {
    assert.equal(stepWeapon(p,{fire:true}),false);
    assert.equal(p.ammo,0);
    assert.equal(p.reload,0);
  }
  assert.equal(stepWeapon(p,{fire:true}),false);
  assert.equal(p.reload,gun.reload);
  for(let t=1;t<gun.reload;t++)assert.equal(stepWeapon(p,{fire:true}),false);
  assert.ok(stepWeapon(p,{fire:true}));
  assert.equal(p.ammo,gun.mag-1);
});

for(const [weapon,gun] of WEAPONS.entries()) {
  test(gun.name+' held fire matches practice, online HUD and room through automatic reload',()=>{
    const room=startRoom(),practice=createDuel(court);
    const client=prediction.create(court,0),offline=prediction.create(court,0,true);
    for(const p of [room.match.peek()[0],practice.peek()[0]])Object.assign(p,freshArms(weapon));
    const sync=(now,ack)=>{
      const packet=wire.pack({...room.state(now),ack});
      client.update(wire.expand(packet),now);
      offline.update({round:room.round,match:practice.snapshot(),ack},now);
    };
    sync(3000,0);
    const empty=1+(gun.mag-1)*gun.interval,end=empty+gun.reload;
    const trigger={...controls,weapon,fire:true,sprint:true,forward:1,right:1};
    for(let tick=1;tick<=end;tick++) {
      const now=3000+ms*tick;
      const onlineStep=client.step(trigger),localStep=offline.step(trigger);
      room.command(0,onlineStep.cmd,now);
      room.advance(now);
      practice.step([localStep.cmd]);
      if(tick%3===0)sync(now,room.seats[0].ack);
      const fired=tick===end || (tick<=empty && (tick-1)%gun.interval===0);
      assert.equal(onlineStep.fired,fired);
      assert.equal(localStep.fired,fired);
      const shots=tick===end?gun.mag+1:Math.min(gun.mag,1+Math.floor((tick-1)/gun.interval));
      const last=tick===end?end:1+(shots-1)*gun.interval;
      const cooldown=Math.max(0,gun.interval-(tick-last));
      const reload=tick>=empty?end-tick:0;
      const ammo=tick===end?gun.mag-1:gun.mag-shots;
      const hud=client.sample(now,ms,.5,controls.yaw,controls.pitch).me;
      for(const p of [room.match.peek()[0],practice.peek()[0],offline.mine,hud]) {
        assert.deepEqual([p.shots,p.ammo,p.cooldown,p.reload],[shots,ammo,cooldown,reload],gun.name+' tick '+tick);
        // The client strips held fire between shots. This must not re-enable
        // sprint or leave diagonal movement faster than straight walking.
        assert.equal(p.sprint,false);
        if(tick>=24)assert.ok(Math.abs(Math.hypot(p.vx,p.vz)-28)<.004);
      }
    }
  });
}

test('a fast switch to the pistol cannot shorten the previous weapon’s firing interval',()=>{
  for(const weapon of [2,3]) {
    const room=startRoom(),client=prediction.create(court,0);
    Object.assign(room.match.peek()[0],freshArms(weapon));
    client.update({...room.state(3000),ack:0},3000);
    const interval=WEAPONS[weapon].interval;
    for(let t=0;t<=interval;t++) {
      const now=3000+(t+1)*ms;
      const {cmd,fired}=client.step({...controls,weapon:t?4:weapon,fire:true});
      assert.equal(fired,t===0 || t===interval);
      room.command(0,cmd,now);
      room.advance(now);
      if(t%3===0)client.update({...room.state(now),ack:room.seats[0].ack},now);
      const {me}=client.sample(now,ms,.5,0,0);
      for(const p of [me,room.match.peek()[0]]) {
        assert.equal(p.shots,t===interval?2:1);
        assert.equal(p.equip,t?Math.max(0,equip+1-t):0);
        assert.equal(p.cooldown,t===interval?WEAPONS[4].interval:interval-t);
      }
    }
    assert.equal(client.mine.ammo,WEAPONS[4].mag-1);
  }
});

test('a reload reaching the server one tick before equip finishes is applied exactly once',()=>{
  const room=startRoom(),client=prediction.create(court,0);
  room.match.peek()[0].mags[4]=3;
  client.update({...room.state(3000),ack:0},3000);
  for(let t=1;t<=equip+3;t++) {
    const now=3000+t*ms;
    const {cmd}=client.step({...controls,weapon:4,reload:t===equip+1});
    // Drop the first switch packet. The client finishes equipping one tick earlier.
    if(t>1)room.command(0,cmd,now);
    room.advance(now);
    const p=room.match.peek()[0];
    if(t===equip+1) {
      assert.equal(client.mine.reload,WEAPONS[4].reload);
      assert.equal(p.equip,1);
      assert.ok(room.seats[0].ack<cmd.seq);
    }
    if(t>=equip+2) {
      assert.equal(p.reload,WEAPONS[4].reload-(t-equip-2));
      assert.equal(room.seats[0].ack,cmd.seq);
    }
  }
});

test('a reload ignored during equip cannot delay the next switch online',()=>{
  const room=startRoom(),client=prediction.create(court,0);
  room.match.peek()[0].mags[4]=3;
  const practice=createDuel(court,room.match.checkpoint());
  client.update({...room.state(3000),ack:0},3000);
  for(let t=1;t<=equip+3;t++) {
    const control={...controls,weapon:t<3?4:0,reload:t===2};
    const now=3000+t*ms;
    const {cmd}=client.step(control);
    practice.step([control]);
    room.command(0,cmd,now);
    room.advance(now);
    const local=practice.peek()[0],online=room.match.peek()[0];
    assert.equal(local.reload,0);
    assert.equal(online.weapon,local.weapon);
    assert.equal(online.equip,local.equip);
    assert.equal(online.reload,0);
    assert.equal(room.seats[0].ack,cmd.seq);
  }
});

test('switching from a fully aimed carbine never flashes the marksman scope during equip',()=>{
  for(const practice of [true,false]) {
    const client=prediction.create(court,0,practice);
    client.update({round:1,match:createDuel(court).snapshot(),ack:0},0);
    for(let t=0;t<8;t++)client.step({...controls,aim:true});
    assert.equal(client.mine.ads,1);
    client.step({...controls,weapon:3,aim:true});
    for(const alpha of [0,.25,.5,.99,1]) {
      const {me}=client.sample(9*ms,ms,alpha,0,0);
      assert.equal(me.weapon,3);
      assert.equal(me.ads,0);
    }
  }
});

test('sighting, crouching and jumping change the shot cone for every weapon',()=>{
  for(const [weapon,gun] of WEAPONS.entries()) {
    const game=createDuel(court);
    Object.assign(game.peek()[0],freshArms(weapon));
    function spread(input) {
      for(let t=0;t<36;t++)game.step([{...input,forward:1,sprint:true}]);
      const p=game.peek()[0];
      assert.equal(p.ads,input.aim?1:0);
      assert.equal(p.sprint,!input.aim && !input.duck && !input.jump);
      assert.equal(p.grounded,!input.jump);
      if(p.grounded)assert.ok(Math.abs(-p.vz-(input.aim?18:input.duck?14:46))<1e-8);
      const [x,y,z]=shotRay(p,[0,0,-1],gun.pellets-1);
      return Math.hypot(x,y)/-z;
    }
    const hip=spread({}),aim=spread({aim:true});
    const crouched=spread({duck:true}),air=spread({jump:true});
    assert.ok(hip>0);
    assert.ok(Math.abs(aim/hip-(gun.pellets>1?.78:.08))<1e-10);
    assert.ok(Math.abs(crouched/hip-.76)<1e-10);
    assert.ok(Math.abs(air/hip-1.75)<1e-10);
  }
});
