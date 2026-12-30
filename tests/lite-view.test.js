'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaMotion=require('../src/arena/movement.js');
const ArenaGame=require('../server/duel.js');
const models=readFileSync(require.resolve('../src/arena/models.js'),'utf8');
const ArenaPose=runInNewContext(models+'\nArenaPose',{ArenaGame});
const source=['effects','map-view'].map(file=>readFileSync(require.resolve('../src/arena/'+file+'.js'),'utf8')).join('\n');

// Record the sprite rectangle sent to each backend. The actual WASM depth
// buffer and sprite sampling are exercised separately in raster.test.js.
async function scene(depth,wall=false,frameCost=0) {
  const world={eye:10,boxes:wall?[[0,-12,10,1,1,0]]:[],cover:[24],outline:[],discs:[],floors:[]};
  const walker={floor:()=>.7},noop=()=>{},gradient={addColorStop:noop};
  const figures=[],flashes=[],passes=[],draws=[],moves=[],strokes=[];
  const canvas={clientWidth:640,clientHeight:360,dataset:{},getContext:()=>ctx};
  let x,y,sx,sy,path,clock=0;
  const ctx={
    canvas,setTransform:noop,beginPath:noop,moveTo:noop,lineTo:noop,ellipse:noop,fill:noop,
    stroke(){strokes.push(this.lineWidth);},
    fillRect:noop,save:noop,restore:noop,rotate:noop,createLinearGradient:()=>gradient,
    createRadialGradient(a,b){flashes.push([a,b]);return gradient;},
    translate(a,b){moves.push([a,b]);x=a+this.canvas.width/2;y=b+this.canvas.height/2;},
    scale(a,b){sx=a;sy=b;},
    arc(a,b,r){path=['round',x+a,y+b,r];},
    roundRect(a,b,w,h){path=['square',x+a+w/2,y+b+h/2,w/2];},
    clip(){draws.push(path);},
    drawImage(tile,a,b,w,h,...dest){
      if (tile===canvas) draws.push(['sample',a,b,w,h,...dest]);
      else if (tile.src==='gear.webp') draws.push(['gun',a,b]);
      else if (w===undefined) draws.push(['glass',x+a,y+b,tile.width,tile.height]);
      else figures.push([x+a*sx,y+b*sy,w*sx,h*sy]);
    }
  };
  const software={begin:(_,w,h,f)=>passes.push([w,h,f]),show:noop,shadow:noop,pose:()=>1,
    figure(tile,left,top,w,h){figures.push([left,top,w,h]);}};
  const tile={drawImage:noop,getImageData:()=>({data:new Uint8ClampedArray(4)}),putImageData:noop};
  const create=runInNewContext(source+'\ncreateMapView',{
    ArenaMotion,performance:{now:()=>clock+=frameCost},ModelSpace:{hex:()=>[1,1,1]},
    ArenaPose:{...ArenaPose,character:p=>({tip:[p.x,p.y-1,p.z+1]})},
    Image:class {async decode(){this.naturalWidth=this.src==='players.webp?v=3'?1536:3744;}},
    document:{createElement:()=>({getContext(type,opts){return opts.alpha===false?{...ctx,canvas:this}:tile;}})},
    createSoftwareView:async()=>depth?software:null
  });
  const view=create(canvas,world,walker);
  await view.ready;
  const me={x:0,y:10.7,z:0,yaw:0,pitch:0,crouch:0,grounded:true,hp:100,weapon:0,ads:0,equip:0,reload:0};
  function draw(third,rival,options) {
    figures.length=flashes.length=passes.length=draws.length=moves.length=strokes.length=0;
    const camera=ArenaMotion.camera(walker,world,me,third);
    const actors=rival?[me,rival]:[me];
    view.draw(me,actors,{view:camera,actors,id:0,third,zoom:1,now:100,
      bob:0,land:0,kick:0,swayX:0,swayY:0,flashes:[null,100],colors:['#bce858','#ff8354'],
      steps:[],debris:[],...options});
    return camera;
  }
  return {me,draw,figures,flashes,canvas,passes,draws,moves,strokes};
}

test('Lite atlas lines up with the projected sight as the gun rises',async()=>{
  const {me,draw,draws,moves}=await scene(false);
  const fx={id:0,steps:[],now:100,elapsed:100,flashes:[],bob:0,swayX:0,swayY:0,kick:0};
  for (const [weapon,x,y] of [[0,225,116],[1,177,103],[3,288,127],[5,246,112]]) {
    Object.assign(me,{weapon,ads:.249});
    draw(false,null,fx);
    const [a,b]=moves.at(-1);
    me.ads=.251;
    draw(false,null,fx);
    assert.deepEqual(draws,[['gun',936,416*weapon]]);
    const [c,d]=moves.at(-1);
    assert.ok(Math.hypot(x+a-c,y+b-d)<2,'sprite change moved the sight');
    me.ads=.44;
    draw(false,null,fx);
    const [u,v]=moves.at(-1);
    me.ads=.441;
    const o=ArenaPose.optic(me,fx,16/9);
    assert.ok(Math.hypot(o.x*520-u,o.y*520-v)<5,'live magnification moved the sight');
  }
  for(const [weapon,x,y] of [[2,231,184],[4,136,103]]) {
    me.weapon=weapon;
    for(const kick of [0,2.1]) {
      let previous=Infinity;
      for(let i=1;i<=100;i++) {
        me.ads=i/100;
        draw(false,null,{...fx,kick});
        const [u,v]=moves.at(-1);
        const hip=draws[0][1]===0;
        const distance=Math.hypot(hip?u+x:u,hip?v+y:v);
        assert.ok(distance<=previous && distance>=previous-7 || i===1,'rear notch jumped');
        previous=distance;
      }
      assert.equal(previous,0,'sight drifted under recoil');
    }
  }
});

test('Lite preserves the long sight at reduced resolution until the slow-frame fallback',async()=>{
  const {me,draw,draws,passes}=await scene(true,false,18);
  const fx={id:0,steps:[],now:100,elapsed:100,flashes:[],bob:0,swayX:0,swayY:0,kick:0};
  function aim(weapon,ads,low=false) {
    Object.assign(me,{weapon,ads});
    const optic=ArenaPose.optic(me,fx,16/9);
    const zoom=1+(ArenaGame.WEAPONS[weapon].zoom-1)*optic.amount;
    draw(false,null,{...fx,optic,zoom,low});
  }
  for(let i=0;i<22;i++) aim(0,1);
  assert.equal(draws[0][0],'sample','pixel budget should have dropped');
  aim(3,.75);
  assert.equal(passes.length,2);
  aim(3,1,true);
  assert.equal(draws[0][0],'sample');
  assert.equal(passes.length,1);
});

for(const depth of [true,false]) {
  const backend=depth?'depth':'canvas';
  test(`Lite ${backend} anchors the shoulder sprite to the boots below and the eyes above`,async()=>{
    const {me,draw,figures,canvas}=await scene(depth);
    for(const crouch of [0,1])for(const pitch of [-1.31,-.65,0,.65,1,1.31]) {
      Object.assign(me,{pitch,crouch,y:10.7-3.25*crouch});
      const eye=draw(true);
      // Crouching while looking straight up can press the camera into
      // the ground, where the game switches to first person.
      if(eye.distance<6) {
        assert.equal(figures.length,0);
        continue;
      }
      assert.equal(figures.length,1);
      const [left,top,w,h]=figures[0];
      assert.ok(w>0 && h>0);
      // The baked atlas spans 13.36 units with the centre 5.6 above the boots.
      const anchor=pitch>0?10-3.25*crouch:0;
      const dy=.7+anchor-eye.y,forward=eye.z-me.z;
      const u=Math.sin(pitch),v=Math.cos(pitch);
      const scale=canvas.height*.675/(forward*v+dy*u);
      const x=canvas.width/2+(me.x-eye.x)*scale;
      const y=canvas.height/2+(forward*u-dy*v)*scale;
      assert.ok(Math.abs(left+w/2-x)<.01,`horizontal anchor at pitch ${pitch}`);
      assert.ok(Math.abs(top+h*(.5+(5.6-anchor)/13.36)-y)<.01,`vertical anchor at pitch ${pitch}`);
    }
  });

  test(`Lite ${backend} hides muzzle flashes behind cover but keeps visible shots`,async()=>{
    const {me,draw,flashes}=await scene(depth,true);
    for(const third of [false,true]) {
      draw(third,{...me,z:-24});
      assert.equal(flashes.length,0);
      draw(third,{...me,z:-8});
      assert.equal(flashes.length,1);
    }
  });

  test(`Lite ${backend} culls hidden contacts and suppresses local trails over the sights`,async()=>{
    const {me,draw,flashes,strokes}=await scene(depth,true);
    const to={x:0,y:9,z:-25},trail={from:me,to,when:100,who:0,hit:true};
    const fx={flashes:[],trails:[trail]};
    draw(false,null,fx);
    assert.equal(flashes.length,0);
    assert.equal(strokes.length,0);
    to.z=-9;
    draw(false,null,fx);
    assert.equal(flashes.length,1);
    assert.equal(strokes.length,1);
    me.ads=1;
    draw(false,null,fx);
    assert.equal(flashes.length,1);
    assert.equal(strokes.length,0);
    draw(false,null,{...fx,now:190});
    assert.equal(flashes.length,0);
  });

  test(`Lite ${backend} honours each local weapon's flash duration independent of recoil`,async()=>{
    const {me,draw,flashes}=await scene(depth);
    const shot={fire:.5,flashes:[55]};
    me.weapon=1;
    draw(false,null,shot);
    assert.equal(flashes.length,0);
    me.weapon=2;
    draw(false,null,shot);
    assert.equal(flashes.length,1);
    draw(false,null,{...shot,now:150});
    assert.equal(flashes.length,0);
  });

  test(`Lite ${backend} magnifies only the glass and keeps the aim ray fixed as the weapon moves`,async()=>{
    const {me,draw,figures,canvas,passes,draws}=await scene(depth);
    const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} should equal ${b}`);
    const rival={...me,x:3,z:-80};
    draw(false,rival);
    const base=figures[0],W=canvas.width,H=canvas.height;
    for (const [weapon,radius] of [[0,.17],[1,.145],[3,.37],[5,.18]]) {
      Object.assign(me,{weapon,ads:1});
      const zoom=ArenaGame.WEAPONS[weapon].zoom;
      const optic={amount:1,x:.03,y:-.025,radius,square:weapon===1,peripheral:1};
      draw(false,rival,{zoom,optic,flashes:[]});
      assert.deepEqual(figures[0],base,'peripheral projection changed');
      const [gun,clip,glass]=draws;
      assert.equal(draws.length,3);
      assert.deepEqual(gun,['gun',936,416*weapon]);
      assert.equal(clip[0],optic.square?'square':'round');
      close(clip[1],W/2+optic.x*H);close(clip[2],H/2+optic.y*H);close(clip[3],radius*H);
      const [kind,left,top,w,h]=glass;
      assert.equal(kind,'glass');
      close(left+w/2,W/2);close(top+h/2,H/2);
      assert.ok(w<W && h<H);
      assert.equal(figures.length,2);
      close(figures[1][2],base[2]*zoom);
      close(left+figures[1][0]+figures[1][2]/2-W/2,(base[0]+base[2]/2-W/2)*zoom);
      if (depth) {
        assert.equal(passes.length,2);
        close(passes[1][2],passes[0][2]*zoom);
      }
      // The reduced-cost path samples a clean scene before drawing any gun.
      draw(false,rival,{zoom,optic,low:true,flashes:[]});
      assert.equal(figures.length,1);
      assert.deepEqual(draws.map(d=>d[0]),['sample','gun',clip[0],'glass']);
      const [,x,y,sw,sh,,,dw,dh]=draws[0];
      close(x+sw/2,W/2);close(y+sh/2,H/2);
      close(dw/sw,zoom);close(dh/sh,zoom);
    }
    draw(false,rival,{zoom:1,optic:null});
    assert.equal(figures.length,1);
    assert.deepEqual(draws,[['gun',936,416*me.weapon]]);
  });

  test(`Lite ${backend} keeps the advancing shoulder camera and iron sights clear`,async()=>{
    const {me,draw,figures,draws}=await scene(depth);
    const rival={...me,z:-80},optic={amount:.6,x:.03,y:.02,radius:.15,square:false,peripheral:1.08};
    const options={zoom:1.35,optic,flashes:[]};
    me.ads=.15;
    draw(true,rival,{flashes:[]});
    const width=figures[1][2];
    assert.ok(draw(true,rival,options).distance>=6);
    assert.equal(figures.length,2);
    assert.ok(Math.abs(figures[1][2]/width-optic.peripheral)<1e-6);
    assert.deepEqual(draws,[]);
    me.ads=.8;
    assert.equal(draw(true,rival,options).distance,0);
    assert.equal(figures.length,1);
    assert.deepEqual(draws.map(d=>d[0]),['sample','gun','round','glass']);
    assert.ok(Math.abs(draws[0][7]/draws[0][3]-options.zoom/optic.peripheral)<1e-6);
    for (const weapon of [2,4]) {
      me.weapon=weapon;
      draw(false,rival,options);
      assert.deepEqual(draws,[['gun',936,416*me.weapon]]);
    }
  });
}
