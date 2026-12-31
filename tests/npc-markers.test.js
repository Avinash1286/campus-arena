'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaRules=require('../src/arena/rules.js');
const ArenaMotion=require('../src/arena/movement.js');
const source=readFileSync(require.resolve('../src/arena/markers.js'),'utf8');
const noop=()=>{};

function scene(width,height,boxes=[]) {
  const text=[],dots=[],bars=[];
  let resize,reads=0,clears=0;
  const ctx={save:noop,restore:noop,beginPath:noop,roundRect:noop,fill:noop,setTransform:noop,
    clearRect(){clears++;},
    measureText:name=>({width:name.length*7}),
    fillText(name,x,y){text.push({name,x,y,alpha:this.globalAlpha});},
    arc(){dots.push(this.fillStyle);},fillRect(){bars.push(this.fillStyle);}};
  const chat={hidden:true,top:height-70,getBoundingClientRect(){
    reads++;
    return {left:width/4,top:this.top,width:width/2,height:height-this.top};
  }};
  const controls={localChat:chat,ammo:{getBoundingClientRect:()=>({top:0,width:0,height:0})}};
  const canvas={clientWidth:width,clientHeight:height,getContext:()=>ctx,
    ownerDocument:{getElementById:id=>controls[id]}};
  const create=runInNewContext(source+'\ncreateArenaMarkers',{ArenaMotion,ArenaRules,devicePixelRatio:2,
    ResizeObserver:class {constructor(callback){resize=callback;}observe(el){assert.equal(el,chat);}}});
  const markers=create(canvas),me={x:0,y:10,z:0,yaw:0,pitch:0};
  const world={eye:10,boxes,discs:[],floors:[]};
  function draw(locals,quality='3d',view=me) {
    text.length=dots.length=bars.length=0;
    markers.locals(me,[me,...locals],{view,id:0,zoom:1,roam:true},{floor:()=>.7},world,quality);
    return text.map(t=>t.name);
  }
  return {draw,chat,resize,me,text,dots,bars,reads:()=>reads,clears:()=>clears};
}
const npc=(name,x,z,color)=>({name,npc:true,x,y:10,z,color});

for(const quality of ['3d','lite'])test(quality+' Free roam names identify nearby locals and highlight the speaker',()=>{
  for(const [width,height] of [[1280,720],[568,320]]) {
    const h=scene(width,height);
    const a=npc('Ari',-16,-40,'#81bbdb'),b=npc('Bina',16,-40,'#fec468');
    const crowd=[a,b,{...a,npc:false},npc('Far',0,-150),npc('Side',180,-1),npc('Behind',0,32)];
    assert.deepEqual(h.draw(crowd,quality),['Ari','Bina']);
    assert.deepEqual(h.dots,[a.color,b.color]);
    assert.ok(h.text[0].x<0 && h.text[1].x>0 && h.text.every(t=>t.y<0));
    b.talking=true;
    b.x=a.x;
    assert.deepEqual(h.draw(crowd,quality),['Bina']);
    assert.deepEqual(h.bars,[b.color,b.color,b.color]);
    assert.deepEqual(h.draw([npc('Nearby',0,-115)],quality),['Nearby']);
    assert.ok(h.text[0].alpha>0 && h.text[0].alpha<1);
    assert.deepEqual(h.draw([],quality),[]);
    const clears=h.clears();
    h.draw([],quality);
    assert.equal(h.clears(),clears);
  }
});

test('Free roam tags require a clear view from both eyes and the third-person camera',()=>{
  const h=scene(1024,640,[[0,-15,2,1,1,0,18]]);
  const view={...h.me,x:11,z:8,distance:13};
  const blocked=npc('Hidden',0,-30),visible=npc('Visible',13,-30);
  assert.deepEqual(h.draw([blocked,visible]),['Visible']);
  assert.deepEqual(h.draw([blocked,visible],'3d',view),['Visible']);
  assert.deepEqual(h.draw([visible],'3d',{...view,x:-20}),[]);
});

test('Free roam releases and reserves chat space when hidden, expanded and collapsed without constant DOM reads',()=>{
  const h=scene(640,360),person=npc('Casey',0,-50);
  assert.deepEqual(h.draw([person]),['Casey']);
  h.chat.hidden=false;
  assert.deepEqual(h.draw([person]),['Casey']);
  h.chat.top=110;h.resize();
  assert.deepEqual(h.draw([person]),[]);
  const reads=h.reads();
  h.draw([person]);
  assert.equal(h.reads(),reads);
  h.chat.hidden=true;
  assert.deepEqual(h.draw([person]),['Casey']);
});
