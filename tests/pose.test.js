'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaGame=require('../server/duel.js');
const {direction}=require('../src/arena/movement.js');
const source=readFileSync(require.resolve('../src/arena/models.js'),'utf8');
const {ArenaPose,ArenaGear,ModelSpace}=runInNewContext(source+'\n({ArenaPose,ArenaGear,ModelSpace})',{ArenaGame});
const {point,sub,dot}=ModelSpace;
const position=m=>m.slice(12,15);
const facing=m=>m.slice(8,11);
const distance=(a,b)=>Math.hypot(...sub(a,b));
const yaw=.73, right=[Math.cos(yaw),0,Math.sin(yaw)];

// Sample the actual animation matrices without constructing meshes or a GL context.
function rig(params,{total=0,first=false,age}={}) {
  const p={x:4,y:10-3.25*(params.crouch||0),z:-6,yaw,pitch:0,vx:0,vz:0,grounded:true,
    crouch:0,sprint:false,weapon:0,ads:0,reload:0,equip:0,...params};
  const step={total,weight:Math.min(1,Math.hypot(p.vx,p.vz)/27),sprint:Number(p.sprint)};
  const fx={id:0,steps:[step],now:1000,elapsed:1000,flashes:[],throws:[age],kick:0,bob:.7,swayX:.06,swayY:-.04};
  return first?ArenaPose.first(p,fx,16/9):ArenaPose.character(p,fx,0);
}

// Transform both glove sockets independently of the elbow solver.
const wrists=hands=>[point(hands[1],[-.245,-.324,-.324]),point(hands[0],[.169,-.578,-.323])];

test('feet stay apart and move against travel while planted, without stretching either leg',()=>{
  for(const [side,forward,sprint=false,crouch=0] of [
    [1,0],[-1,0],[0,1],[0,-1],[1,1,true],[-1,-1],[1,0,false,1]
  ]) {
    const speed=sprint?46:crouch?14:28;
    const travel=direction(yaw+Math.atan2(side,forward),0);
    const params={vx:speed*travel[0],vz:speed*travel[2],sprint,crouch};
    const plantedTravel=[0,0];
    let previous;
    for(let frame=0;frame<=32;frame++) {
      const {body}=rig(params,{total:frame/16});
      const feet=[position(body[9]),position(body[12])];
      // Project onto the player's right axis. Absolute distance hides crossed feet.
      const width=dot(sub(feet[1],feet[0]),right);
      const label=JSON.stringify({side,forward,sprint,crouch,frame});
      assert.ok(width>1 && width<4.2,`ankle width ${width} at ${label}`);
      for(const [i,ankle] of feet.entries()) {
        const hip=position(body[7+3*i]),knee=position(body[8+3*i]);
        assert.ok(Math.abs(distance(hip,knee)-2.573)<.06,`thigh at ${label}`);
        assert.ok(Math.abs(distance(knee,ankle)-2.515)<.06,`shin at ${label}`);
        // The boot sole is .601 units below the ankle. Measure only ground contact.
        if(previous && ankle[1]<.602 && previous[i][1]<.602)
          plantedTravel[i]+=dot(sub(ankle,previous[i]),travel);
      }
      previous=feet;
    }
    for(const delta of plantedTravel) assert.ok(delta<-.3,`planted travel ${delta} with ${JSON.stringify(params)}`);
  }
});

test('pistol reload moves the muzzle and both hands smoothly through release and return',()=>{
  const weapon=ArenaGame.WEAPONS.findIndex(w=>w.key==='sidearm');
  for(const first of [true,false]) {
    const parts=['support wrist','trigger wrist','muzzle'],excursion=[0,0,0];
    let start,previous;
    for(let reload=ArenaGame.WEAPONS[weapon].reload;reload>=0;reload--) {
      const {hands,tip}=rig({weapon,reload},{first});
      const current=[...wrists(hands),tip];
      start??=current;
      for(const [i,p] of current.entries()) {
        excursion[i]=Math.max(excursion[i],distance(p,start[i]));
        if(previous) assert.ok(distance(p,previous[i])<.18,`${parts[i]} jumped at ${JSON.stringify({first,reload})}`);
      }
      previous=current;
    }
    for(const [i,part] of parts.entries()) {
      assert.ok(excursion[i]>(i===0?1:.2),`${part} stayed in place`);
      assert.ok(distance(previous[i],start[i])<.01,`${part} failed to return to ready`);
    }
  }
});

function checkWrists(body,hands,label) {
  for(const [i,wrist] of wrists(hands).entries()) {
    const shoulder=position(body[3+2*i]),cuff=point(body[4+2*i],[0,-1.696,0]);
    // The upper arm and forearm together span 1.91 + 1.673 units.
    const span=distance(shoulder,wrist);
    assert.ok(span<3.59,`arm ${i} extended to ${span} at ${label}`);
    assert.ok(distance(cuff,wrist)<.04,`detached glove ${i} at ${label}`);
    assert.ok(dot(sub(wrist,position(body[1])),facing(body[1]))>.8,`wrist behind chest at ${label}`);
  }
}

test('all weapons follow the aim direction and keep both glove cuffs within reach',()=>{
  for(const [weapon,{name}] of ArenaGame.WEAPONS.entries()) {
    for(const pitch of [-1.32,-.6,0,.6,1.32]) for(const ads of [0,1]) for(const crouch of [0,1]) {
      const {body,hands,gun}=rig({weapon,ads,pitch,crouch,vx:crouch?14:18},{total:crouch?1.5:.5});
      const label=JSON.stringify({name,pitch,ads,crouch});
      const aim=direction(yaw,pitch);
      assert.ok(dot(facing(gun[0]),aim)>.995,`barrel facing at ${label}`);
      assert.ok(dot(facing(body[2]),aim)>.9,`head facing at ${label}`);
      checkWrists(body,hands,label);
    }
  }
});

test('Lynx sprint reload keeps the trigger arm in reach at maximum upward pitch',()=>{
  const weapon=ArenaGame.WEAPONS.findIndex(w=>w.key==='scout');
  const [x,,z]=direction(yaw,0);
  for(const total of [.5,1.5]) {
    for(let reload=ArenaGame.WEAPONS[weapon].reload;reload>=0;reload--) {
      const {body,hands}=rig({weapon,reload,pitch:1.32,sprint:true,vx:46*x,vz:46*z},{total});
      checkWrists(body,hands,`stride ${total}, reload ${reload}`);
    }
  }
});

test('a throw releases the support hand while the trigger grip and both arm lengths stay intact',()=>{
  for(const [weapon,{name,reload}] of ArenaGame.WEAPONS.entries()) {
    for(const action of [{},{pitch:1.32,ads:1},{pitch:-1.32,crouch:1,slide:12,reload:reload/2}]) {
      const params={weapon,...action};
      const baseline=rig(params);
      let previous=null;
      for(let step=0;step<=36;step++) {
        const current=rig(params,{age:step*1000/60});
        const {body,hands,gun}=current;
        const [support,trigger]=wrists(hands);
        assert.deepEqual(hands[0],gun[0]);
        for(const [i,wrist] of [support,trigger].entries()) {
          const shoulder=position(body[3+2*i]),elbow=position(body[4+2*i]);
          assert.ok(Math.abs(distance(shoulder,elbow)-1.91)<.001);
          assert.ok(Math.abs(distance(elbow,wrist)-1.673)<.001);
        }
        const elbow=position(body[4]);
        if(previous) {
          assert.ok(distance(support,previous.support)<1,`${name} wrist jumped at frame ${step}`);
          assert.ok(distance(elbow,previous.elbow)<1,`${name} elbow flipped at frame ${step}`);
        }
        if(step===14) {
          assert.ok(dot(sub(support,trigger),right)<-.5,`${name} throwing hand crossed the grip`);
          assert.ok(distance(support,position(body[3]))>3.35);
          assert.notDeepEqual(hands[2],hands[1],'support fingers must open');
        }
        if(step===0 || step===36)assert.deepEqual(current,baseline);
        previous={support,elbow};
      }
    }
  }
});

test('first-person throw lowers the weapon briefly while a fully raised sight stays centered',()=>{
  for(const [weapon] of ArenaGame.WEAPONS.entries()) {
    const view=(age,ads=0)=>rig({weapon,ads},{first:true,age});
    assert.ok(view(200).tip[1]<view().tip[1]-.3);
    assert.deepEqual(view(600),view());
    assert.deepEqual(view(200,1),view(undefined,1));
  }
});

test('aiming centers the first-person sight and lines up the right eye with the optic',()=>{
  for(const [weapon,{key,name}] of ArenaGame.WEAPONS.entries()) {
    const {optic}=ArenaGear.designs[weapon];
    const params={weapon,ads:1};
    const view=rig(params,{first:true}).gun[0];
    for(const z of [0,1]) {
      const [x,y,depth]=point(view,[0,optic,z]);
      assert.ok(depth>0 && Math.hypot(x,y)<1e-6,`${name} sight away from reticle`);
    }
    // Measure from the modeled iris. The scope's rear rim extends .933 units
    // behind its origin and its narrowest tube has a .247-unit inner radius.
    const scope=key==='scout';
    for(const pitch of [-1.32,-.65,0,.65,1.32]) for(const crouch of [0,1]) {
      const {body,gun:[gun]}=rig({...params,pitch,crouch,vx:14*crouch},{total:.5});
      const eye=point(body[2],[.204,-.007,.595]);
      const toSight=sub(point(gun,[0,optic,scope?-.933:0]),eye);
      const along=dot(toSight,facing(gun));
      const offset=Math.hypot(dot(toSight,gun.slice(0,3)),dot(toSight,gun.slice(4,7)));
      const tolerance=scope ? .247 : key==='scatter' ? .22 : .15;
      assert.ok(along>(scope ? .5 : .25),`${name} eyepiece too close to face at pitch ${pitch}`);
      assert.ok(offset<tolerance,`${name} eye off sight axis by ${offset} at pitch ${pitch}`);
    }
  }
});

test('the four sight glasses stay on the shot ray across aspect ratios, recoil and sprint recovery',()=>{
  for (const [weapon,power,radius] of [[0,1.5,.17],[1,1.25,.145],[3,6,.37],[5,2,.18]]) {
    assert.equal(ArenaGame.WEAPONS[weapon].zoom,power);
    const {optic,glass}=ArenaGear.designs[weapon];
    const p={...ArenaGame.freshArms(weapon),ads:1};
    const fx={id:0,steps:[{sprint:.61}],now:1010,elapsed:1010,flashes:[997],
      bob:.93,swayX:-.107,swayY:.13,land:.41,throws:[210]};
    for(const aspect of [9/16,1,16/9,21/9]) {
      const label=ArenaGame.WEAPONS[weapon].name+' at '+aspect;
      const tips=[];
      for (const kick of [0,.4,1.5,2.1]) {
        const o=ArenaPose.optic(p,{...fx,kick},aspect);
        const [x,y,z]=point(o.rig.gun[0],[0,optic,glass.rear]);
        const [u,v]=o.rig.focal;
        const unit=Math.min(1,aspect);
        const projected=(v/z)*glass.bore/(2*unit);
        assert.equal(o.amount,1);
        assert.equal(o.peripheral,1);
        assert.equal(o.square,weapon===1);
        assert.ok(Math.hypot(x,y,o.x,o.y)<1e-8 && z>.5,label+' off axis');
        assert.ok(Math.abs(o.radius-radius)<1e-8 && Math.abs(projected-radius)<1e-8,label+' radius');
        assert.ok(Math.abs(u*aspect-v)<1e-8,label+' stretched');
        tips.push(o.rig.tip);
      }
      assert.ok(distance(tips[0],tips.at(-1))>.01,label+' lost all physical recoil');
      let previous=0;
      for(let i=45;i<=100;i++) {
        const ads=i/100;
        const o=ArenaPose.optic({...p,ads},{...fx,kick:1},aspect);
        assert.ok(o.amount>previous && o.amount<=1 && o.radius>0,label+' discontinuous power');
        assert.ok(Math.max(Math.abs(o.x),Math.abs(o.y))+o.radius<.5,label+' outside viewport');
        previous=o.amount;
      }
    }
  }
});

test('the glass pass stops when unscoped, using iron sights, in third person or respawning',()=>{
  const p={...ArenaGame.freshArms(3),ads:1};
  const fx={id:0,kick:0,steps:[],flashes:[],elapsed:123,now:321,bob:0,swayX:0,swayY:0};
  for (const patch of [{weapon:2},{weapon:4},{ads:0},{ads:.44},{respawn:10}])
    assert.equal(ArenaPose.optic({...p,...patch},fx,16/9),null);
  assert.equal(ArenaPose.optic(p,{...fx,third:true,view:{distance:9}},16/9),null);
});
