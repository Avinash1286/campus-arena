'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaRules=require('../src/arena/rules.js');

const create=runInNewContext(readFileSync(require.resolve('../src/arena/markers.js'),'utf8')+
  '\ncreateArenaMarkers',{ArenaRules,devicePixelRatio:2});

// Record CSS-space markers, keeping canvas transforms separate from the HUD.
function hud(width,height,controls={}) {
  const noop=()=>{},pins=[],text=[],clears=[],stack=[],fills=[],paths=[];
  let x=0,y=0,transform,reads=0;
  const ctx={beginPath:noop,closePath:noop,stroke:noop,moveTo:noop,lineTo:noop,
    fill(){paths.push({x,y,color:this.fillStyle});},
    fillRect(a,b,w,h){fills.push({x:x+a+w/2,y:y+b+h/2,w,h,color:this.fillStyle});},
    rotate:noop,strokeText:noop,measureText:name=>({width:name.length*8}),
    save(){stack.push([x,y]);},restore(){[x,y]=stack.pop();},translate(a,b){x+=a;y+=b;},
    setTransform(...args){transform=args;},clearRect(...args){clears.push([transform,args]);},
    arc(a,b,r){pins.push({x:x+a,y:y+b,r:r+1});},
    fillText(name,a,b){text.push({name,x:x+a,y:y+b});}};
  const canvas={clientWidth:width,clientHeight:height,getContext:()=>ctx,
    ownerDocument:{getElementById(id) {
      if(!controls[id])return;
      const [left,top,width,height]=controls[id];
      return {firstChild:true,getBoundingClientRect(){
        reads++;return {left,top,width,height,right:left+width};
      }};
    }}};
  const markers=create(canvas);
  const players=Array.from({length:8},(_,i)=>({x:0,y:10,z:i?-45:0,team:i%2,yaw:0,pitch:0}));
  const peers=players.map((_,i)=>({name:'LongPlayerName'+i}));
  function draw(mode,goals,quality='3d',marks=[]) {
    pins.length=text.length=fills.length=paths.length=0;
    const fx={id:0,view:players[0],zoom:1,elapsed:0,marks};
    const objectives={zones:[],flags:[],badges:[],...goals};
    const teamScores=mode==='solo'?null:[0,0];
    return markers.draw(players[0],players,fx,{mode,teamScores,objectives,tick:60},peers,quality);
  }
  const radar=(goals,supplies,marks)=>markers.radar(ctx,players[0],goals,supplies,marks);
  const bearing=(yaw,marks=[])=>markers.bearing({width:400,height:44,getContext:()=>ctx},yaw,marks,players[0]);
  return {draw,canvas,players,pins,text,clears,fills,paths,reads:()=>reads,radar,bearing};
}
const posts=(x,z)=>[-1,0,1].map((i,j)=>({x:x+15*i,z:z+28*i,y:0,radius:14,label:'ABC'[j],owner:-1}));
const apart=(a,b)=>Math.abs(a.x-b.x)>=a.r+b.r || Math.abs(a.y-b.y)>=a.r+b.r;

test('three posts stay distinct behind the player, clear of touch controls and the reticle',()=>{
  const controls={radar:[10,9,62,62],pad:[27,167,83,83],jump:[493,130,48,48],
    fire:[471,186,64,64],aim:[411,148,48,48],duck:[401,202,48,48],feed:[399,53,159,23]};
  const h=hud(568,320,controls);
  for(const side of [-1,1])for(const pitch of [0,-1,1]) {
    h.players[0].pitch=pitch;
    h.draw('posts',{zones:posts(30*side,120)},'lite');
    assert.equal(h.pins.length,3);
    for(const [i,p] of h.pins.entries()) {
      assert.ok(p.x*side>0 && Math.abs(p.x)+p.r<284);
      assert.ok(p.y-p.r+160>=76 && p.y+p.r+160<=252);
      assert.ok(h.pins.slice(0,i).every(q=>apart(p,q)));
      for(const [x,y,w,t] of Object.values(controls))
        assert.ok(Math.abs(p.x+284-x-w/2)>=p.r+w/2 || Math.abs(p.y+160-y-t/2)>=p.r+t/2);
    }
  }
  const reads=h.reads();
  assert.ok(reads>0);
  h.players[0].pitch=0;
  h.draw('posts',{zones:posts(0,-140)});
  assert.ok(h.pins.every(p=>apart(p,{x:0,y:0,r:14})));
  assert.equal(h.reads(),reads);
  h.canvas.clientWidth=740;
  h.draw('posts',{zones:posts(0,-140)});
  assert.ok(h.reads()>reads);
});

test('radar pins stay within the mask and separate from each other and the player',()=>{
  for(const [x,z] of [[0,0],[0,-450],[320,340]]) {
    const h=hud(740,360),zones=posts(x,z);
    h.radar({zones,badges:[],flags:[]});
    assert.equal(h.pins.length,3);
    for(const [i,p] of h.pins.entries()) {
      assert.ok(Math.hypot(p.x,p.y)+p.r<=123);
      if(x || z) {
        const target=zones.find(zone=>zone.label===h.text[i].name);
        assert.ok(Math.abs(Math.hypot(p.x,p.y)-106)<1e-6);
        assert.ok((p.x*target.x+p.y*target.z)/(106*Math.hypot(target.x,target.z))>Math.cos(.5));
      }
      assert.ok(apart(p,{x:0,y:0,r:13}));
      assert.ok(h.pins.slice(0,i).every(q=>Math.hypot(p.x-q.x,p.y-q.y)>=p.r+q.r));
    }
  }
});

test('notched phones reserve safe edges and the full objective line',()=>{
  const h=hud(740,360,{radar:[35,24,62,62],menu:[661,24,44,44],objective:[280,71,180,20],
    ammo:[587,285,118,54],jump:[635,157,48,48],fire:[611,213,64,64],pad:[57,183,94,94]});
  for(const yaw of [0,1.6,-1.6,3])for(const pitch of [-1,0,1]) {
    Object.assign(h.players[0],{pitch,yaw});
    h.draw('posts',{zones:posts(0,-140)});
    assert.equal(h.pins.length,3);
    for(const p of h.pins) {
      assert.ok(Math.abs(p.x)+p.r<=335);
      assert.ok(p.y-p.r+180>=91 && p.y+p.r+180<=285);
    }
  }
});

test('desktop names fit, ignore rivals and inactive allies, and solo clears the full backing canvas',()=>{
  const h=hud(1280,720);
  h.players[2].x=h.players[4].x=53;
  h.players[6].away=true;
  h.draw('teams',{});
  assert.deepEqual(h.text.map(t=>t.name),['LongPlayerName2']);
  assert.ok(h.text[0].x+52<=640);
  h.players[2].respawn=10;
  h.draw('teams',{});
  assert.deepEqual(h.text.map(t=>t.name),['LongPlayerName4']);
  assert.equal(h.draw('solo',{}),'');
  assert.deepEqual(h.clears.at(-1),[[1,0,0,1,0,0],[0,0,1920,1080]]);
  const count=h.clears.length;
  h.draw('solo',{});
  assert.equal(h.clears.length,count);
});

test('capture status, dropped flags and piled badges match the action available',()=>{
  const h=hud(844,390);
  const zone={...posts(0,0)[1],claim:0,progress:60};
  assert.equal(h.draw('posts',{zones:[zone]}),'Capturing 50% · B');
  h.players[0].y=18;
  assert.equal(h.draw('posts',{zones:[zone]}),'Claim the three posts');
  h.players[0].y=10;
  const flags=[0,1].map(team=>({team,x:0,y:0,z:-90,home:team===0,carrier:-1}));
  assert.equal(h.draw('flags',{flags}),'Take the Ember flag');
  assert.ok(apart(...h.pins));
  flags[1].carrier=2;
  assert.equal(h.draw('flags',{flags}),'Escort the flag');
  flags[1].carrier=0;
  assert.equal(h.draw('flags',{flags}),'Return to your flag');
  assert.equal(h.pins.length,1);
  const badges=Array.from({length:24},(_,i)=>({x:0,z:-100,y:0,team:i%2}));
  h.draw('collect',{badges});
  assert.deepEqual(h.text.map(t=>t.name),['+']);
});

test('compass follows the camera clockwise from north and wraps team bearings',()=>{
  const radians=degrees=>degrees*Math.PI/180;
  for(const [angle,label] of [[0,'N 000°'],[45,'NE 045°'],[90,'E 090°'],[180,'S 180°'],
    [-90,'W 270°'],[-.4,'N 000°'],[360+315,'NW 315°']]) {
    const h=hud(844,390);
    h.bearing(radians(angle));
    assert.equal(h.text.find(t=>t.x===200).name,label);
    assert.equal(h.clears.length,1);
  }
  const h=hud(568,320);
  const mark=d=>({x:80*Math.sin(radians(d)),z:-80*Math.cos(radians(d))});
  h.bearing(radians(359),[mark(1),mark(99),mark(235)]);
  const center=h.fills.find(t=>t.color==='#7feaff');
  assert.ok(Math.abs(center.x-205)<.01);
  assert.deepEqual(h.paths.filter(p=>p.color==='#7feaff').map(p=>p.x),[396,4]);
});

test('radar shows local cases without objectives and reserves the rim for team pings',()=>{
  const h=hud(844,390);
  h.radar(null,[{kind:'shield',x:45,z:-50},{kind:'ammo',x:-53,z:-40},
    {kind:'shield',x:240,z:-450}],[{x:0,z:240}]);
  const plus=h.fills.filter(f=>f.color==='#79ffce'),bars=h.fills.filter(f=>f.color==='#ffc451');
  assert.equal(plus.length,2);
  assert.ok(plus.every(p=>p.x===45 && p.y===-50));
  assert.equal(bars.length,3);
  assert.deepEqual(bars.map(b=>b.x),[-59,-53,-47]);
  const ping=h.fills.find(f=>f.color==='#7feaff');
  assert.equal(ping.x,0);
  assert.equal(ping.y,106);
});

test('world pings yield to the compass, throw button and crosshair on a notched phone',()=>{
  const controls={radar:[35,24,62,62],menu:[489,24,44,44],compass:[196,93,176,20],
    objective:[194,71,180,20],toss:[406,87,44,44],aim:[386,135,48,48],ammo:[415,245,118,54]};
  const h=hud(568,320,controls);
  const marks=[{x:0,y:7.7,z:-60},{x:0,y:23,z:-50},{x:30,y:19,z:-45}];
  h.draw('teams',{},'lite',marks);
  const pings=h.fills.filter(f=>f.color==='#7feaff');
  assert.equal(pings.length,3);
  for(const [i,p] of pings.entries()) {
    const q={x:p.x,y:p.y,r:9};
    assert.ok(apart(q,{x:0,y:0,r:14}));
    assert.ok(pings.slice(0,i).every(v=>apart(q,{...v,r:9})));
    for(const [x,y,w,t] of Object.values(controls))
      assert.ok(Math.abs(p.x+284-x-w/2)>=9+w/2 || Math.abs(p.y+160-y-t/2)>=9+t/2);
  }
  h.draw('teams',{},'lite',[]);
  assert.ok(!h.fills.some(f=>f.color==='#7feaff'));
  h.draw('solo',{},'lite',marks);
  assert.equal(h.fills.length,0);
});
