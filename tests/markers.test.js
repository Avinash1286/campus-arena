'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaRules=require('../src/arena/rules.js');
const ArenaMotion=require('../src/arena/movement.js');

const create=runInNewContext(readFileSync(require.resolve('../src/arena/markers.js'),'utf8')+
  '\ncreateArenaMarkers',{ArenaRules,ArenaMotion,devicePixelRatio:2});
const walker={floor:()=>.7};
const terrain=(...boxes)=>({eye:10,boxes,discs:[],floors:[]});

// Record CSS-space markers, keeping canvas transforms separate from the HUD.
function hud(width,height,controls={},world) {
  const noop=()=>{},pins=[],text=[],clears=[],stack=[],fills=[],paths=[],strokes=[];
  let x=0,y=0,transform,reads=0,path=[],clips=[];
  const ctx={beginPath(){path=[];},closePath:noop,
    moveTo(a,b){path.push(['move',x+a,y+b]);},lineTo(a,b){path.push(['line',x+a,y+b]);},
    rect(...args){path.push(['rect',...args]);},roundRect(...args){path.push(['roundRect',...args]);},
    arc(a,b,r){path.push(['arc',x+a,y+b,r]);},
    clip(rule){clips=[...clips,{path,rule}];},
    stroke(){
      if(path.length===1 && path[0][0]==='arc')pins.push({x:path[0][1],y:path[0][2],r:path[0][3]+1});
      else strokes.push({path,clips});
    },
    fill(){paths.push({x,y,color:this.fillStyle});},
    fillRect(a,b,w,h){fills.push({x:x+a+w/2,y:y+b+h/2,w,h,color:this.fillStyle});},
    rotate:noop,strokeText:noop,measureText:name=>({width:name.length*8}),
    save(){stack.push([x,y,clips]);},restore(){[x,y,clips]=stack.pop();},translate(a,b){x+=a;y+=b;},
    setTransform(...args){transform=args;},clearRect(...args){clears.push([transform,args]);},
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
  function draw(mode,goals,quality='3d',marks=[],options={}) {
    pins.length=text.length=fills.length=paths.length=strokes.length=0;
    const fx={id:0,view:players[0],zoom:1,elapsed:0,marks,...options};
    const objectives={zones:[],flags:[],badges:[],...goals};
    const teamScores=mode==='solo'?null:[0,0];
    return markers.draw(players[0],players,fx,{mode,teamScores,objectives,tick:60},peers,quality,walker,world);
  }
  const radar=(goals,supplies,marks)=>markers.radar(ctx,players[0],goals,supplies,marks);
  const bearing=(yaw,marks=[])=>markers.bearing({width:400,height:44,getContext:()=>ctx},yaw,marks,players[0]);
  return {draw,canvas,players,peers,pins,text,clears,fills,paths,strokes,reads:()=>reads,radar,bearing};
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

test('desktop names fit, ignore hidden rivals and inactive allies, and respawn clears the solo overlay',()=>{
  const h=hud(1280,720,{},terrain([0,-22,3,1,1,0,20]));
  h.players[2].x=h.players[4].x=53;
  h.players[6].away=true;
  h.draw('teams',{});
  assert.deepEqual(h.text.map(t=>t.name),['LongPlayerName2']);
  assert.ok(h.text[0].x+52<=640);
  h.players[2].respawn=10;
  h.draw('teams',{});
  assert.deepEqual(h.text.map(t=>t.name),['LongPlayerName4']);
  h.players[0].respawn=10;
  assert.equal(h.draw('solo',{}),'');
  assert.deepEqual(h.clears.at(-1),[[1,0,0,1,0,0],[0,0,1920,1080]]);
  const count=h.clears.length;
  h.draw('solo',{});
  assert.equal(h.clears.length,count);
});

for(const quality of ['3d','lite'])test(quality+' names identify visible rivals, bots and allies on desktop and phones',()=>{
  for(const [width,height] of [[1280,720],[568,320]]) {
    const h=hud(width,height,{},terrain());
    h.players.length=3;
    h.players[1].x=-15;h.players[2].x=15;
    h.peers[1].name='Mica';h.peers[2].name='Sol';
    for(const mode of ['teams','solo']) {
      if(mode==='solo')h.players.forEach(p=>p.team=-1);
      const colors=mode==='teams'?['#bce858','#ff8354','#bce858']:['#bce858','#ff8354','#91aaff'];
      h.draw(mode,{},quality,[],{colors});
      assert.deepEqual(h.text.map(t=>t.name),['Mica','Sol']);
      assert.deepEqual(h.fills.map(f=>f.color),colors.slice(1));
      assert.ok(h.text[0].x<0 && h.text[1].x>0 && h.text.every(t=>t.y<0));
    }
    h.players[1].away=true;h.peers[2].connected=false;
    h.draw('solo',{},quality);
    assert.equal(h.text.length+h.paths.length,0);
  }
});

test('cover checks both camera and eye, and a crouch hides the tag even when its anchor clears the obstacle',()=>{
  const h=hud(1280,720,{},terrain([0,-22,4,1,1,0,8.8]));
  h.players.length=2;
  h.draw('solo',{});
  assert.equal(h.text.length,1);
  Object.assign(h.players[1],{y:6.75,crouch:1});
  h.draw('solo',{});
  assert.equal(h.text.length+h.paths.length,0);
  const view={...h.players[0],y:15,z:18,distance:19};
  h.draw('teams',{},'3d',[],{view,third:true});
  assert.equal(h.text.length+h.paths.length,0);
  h.players[1].y=10;
  h.draw('teams',{},'3d',[],{view,third:true});
  assert.equal(h.text.length,1);
  const low={...view,y:6};
  h.draw('solo',{},'3d',[],{view:low,third:true});
  assert.equal(h.text.length+h.paths.length,0);
});

test('a near player wins a crowded anchor and distant or offscreen players stay hidden',()=>{
  const h=hud(1280,720,{},terrain());
  h.players[1].z=-104;
  h.players[2].z=-90;
  h.players[3].z=45;
  h.players[4].x=-170;
  h.players[5].respawn=2;
  h.players[6].z=-350;
  h.players[7].hp=0;
  h.draw('solo',{});
  assert.deepEqual(h.text.map(t=>t.name),['LongPlayerName2']);
  assert.ok(h.text[0].y<-24);
  h.players[0].yaw=Math.PI;
  h.draw('solo',{});
  assert.deepEqual(h.text.map(t=>t.name),['LongPlayerName3']);
});

test('duplicate long names keep distinct seat numbers on mobile and update after a replacement',()=>{
  const h=hud(740,360,{},terrain());
  h.players.length=3;
  h.players[1].x=-19;h.players[2].x=19;
  h.peers[1].name=h.peers[2].name='WildernessPlayer';
  h.draw('solo',{});
  assert.match(h.text[0].name,/… #2$/);
  assert.match(h.text[1].name,/… #3$/);
  h.peers[1].name='Kite';
  h.draw('solo',{});
  assert.equal(h.text[0].name,'Kite');
  assert.match(h.text[1].name,/…$/);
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

const round={x:0,y:0,radius:.18,square:false,amount:1,peripheral:1};
const pings=h=>h.fills.filter(f=>f.color==='#7feaff');
const near=(a,b)=>assert.ok(Math.abs(a-b)<.002,`${a} should be near ${b}`);
for(const quality of ['lite','3d']) {
  test(quality+' a scoped name follows a distant target and clears immediately behind the sight housing',()=>{
    const h=hud(1280,720,{},terrain()),f=720*(quality==='lite'?.675:.6975);
    h.players.length=2;
    h.peers[1].name='Mica';
    h.players[1].z=-260;
    h.draw('solo',{},quality);
    assert.equal(h.text.length,0);
    const options={zoom:2,optic:round};
    h.draw('solo',{},quality,[],options);
    assert.deepEqual(h.text.map(t=>t.name),['Mica']);
    h.players[1].x=86*260/f;
    h.draw('solo',{},quality,[],options);
    assert.equal(h.text.length+h.paths.length,0);
    assert.equal(h.clears.length,1);
    h.draw('solo',{},quality,[],options);
    assert.equal(h.clears.length,1);
  });

  test(`${quality} pings follow the two views and disappear in the blind band and housing`,()=>{
    const h=hud(1280,720),f=720*(quality==='lite'?.675:.6975);
    h.players.length=1;
    const at=(x,y=0)=>({x:100*x/f,y:7.7-100*y/f,z:-100});
    // 40 is visible at 2x. 86 is hidden behind the magnified image,
    // 147 is on the bezel, and the low central mark is behind the stock.
    const marks=[at(40),at(86),at(147),at(250),at(0,205)];
    h.draw('teams',{},quality,marks,{zoom:2,optic:round});
    const hits=pings(h);
    assert.equal(hits.length,2);
    const a=hits[0].x;
    near(quality==='lite'?a:a*(1-.0185*(a/(round.radius*720))**4),80);
    near(hits[1].x,250);
    assert.ok(hits.every(p=>Math.abs(p.y)<.001));
  });
}

test('a raised square sight shows a corner that a circular sight blocks',()=>{
  const h=hud(1600,800),f=800*.675;
  h.players.length=1;
  const optic={...round,x:.07,y:-.02,radius:.145,square:true};
  const mark={x:112*20/f,y:7.7-54.4*20/f,z:-20};
  h.draw('teams',{},'lite',[mark],{zoom:1.25,optic});
  assert.equal(pings(h).length,1);
  near(pings(h)[0].x,140);near(pings(h)[0].y,68);
  h.draw('teams',{},'lite',[mark],{zoom:1.25,optic:{...optic,square:false}});
  assert.equal(pings(h).length,0);
});

test('the rim hides only the optional distance and unplaceable labels reserve no space',()=>{
  const h=hud(1280,720),k=100/(720*.675);
  h.players.length=1;
  const flags=[55.5,86].map((x,team)=>({x:x*k,y:0,z:-100,team,home:true,carrier:-1}));
  h.draw('flags',{flags},'lite',[],{zoom:2,optic:round});
  assert.deepEqual(h.text.map(t=>t.name),['⚑']);
  near(h.pins[0].x,111);
  const badges=[63,56].map(x=>({x:x*k,y:6.6,z:-100,team:1}));
  h.draw('collect',{badges},'lite',[],{zoom:2,optic:round});
  assert.equal(h.pins.length,1);
  near(h.pins[0].x,112);
  h.draw('teams',{},'3d',[{x:40*k,y:7.7,z:-100}],{zoom:1.02,optic:{...round,amount:.02}});
  assert.equal(pings(h).length,0,'a dark lens should not reveal the marker behind it');
});

test('ally arrows and badge pins follow the same aperture without names crossing its rim',()=>{
  const h=hud(1280,720,{},terrain([0,-22,.5,1,1,0,20])),k=100/(720*.675);
  for(const [i,x] of [[2,45],[4,85],[6,240]])Object.assign(h.players[i],{x:k*x,y:7.67,z:-100});
  const badges=[35,95,225].map(x=>({x:-x*k,y:6.6,z:-100,team:1}));
  h.draw('collect',{badges},'lite',[],{zoom:2,optic:round});
  assert.equal(h.pins.length,2);
  near(h.pins[0].x,-70);near(h.pins[1].x,-225);
  assert.equal(h.strokes.length,2);
  near(h.strokes[0].path[2][1],90);near(h.strokes[1].path[2][1],240);
  assert.deepEqual(h.text.map(t=>t.name),['+','+','LongPlayerName6']);
});

test('Lite draws a continuous capture ring per clipped view without joining the two',()=>{
  const h=hud(1280,720),zones=[{x:0,y:0,z:-90,radius:25,owner:0,label:'A'}];
  h.players.length=1;
  for(const square of [false,true]) {
    const optic={...round,x:.03,y:-.02,square};
    h.draw('posts',{zones},'lite',[],{zoom:1.5,optic});
    assert.equal(h.strokes.length,2);
    const [outer,inner]=h.strokes;
    assert.equal(outer.clips[0].rule,'evenodd');
    assert.equal(outer.clips[0].path[0][0],'rect');
    assert.equal(inner.clips.length,1);
    assert.equal(inner.clips[0].path.at(-1)[0],square?'roundRect':'arc');
    assert.equal(inner.path.length,45);
    for(const [i,p] of outer.path.entries()) {
      near(inner.path[i][1],p[1]*1.5);
      near(inner.path[i][2],p[2]*1.5);
    }
  }
  h.draw('posts',{zones},'lite');
  assert.equal(h.strokes.length,1);
  assert.equal(h.strokes[0].clips.length,0);
});
