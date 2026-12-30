'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const ArenaMotion=require('../src/arena/movement.js');
const source=['effects','models','ordnance'].map(name=>
  readFileSync(require.resolve('../src/arena/'+name+'.js'),'utf8')).join('\n');
const {eachEffectMesh,ArenaOrdnance}=runInNewContext(source+'\n({eachEffectMesh,ArenaOrdnance})',{ArenaMotion,ArenaGame:require('../server/duel')});

const grenade={id:11,by:1,x:120,y:18,z:-300,vx:72,vy:5,vz:0,fuse:132,bounces:0};
const blast={id:11,by:1,x:120,y:3,z:-300};
const size=p=>Math.hypot(...p);
function sample(item,{distance=26,zoom=1,low=false,id=0,third=false}={}) {
  const fx={id,zoom,low,third,[item.fuse===undefined?'blasts':'grenades']:[Object.freeze(item)]};
  const eye=[item.x,item.y,item.z+distance];
  const faces=[],lights=[],edges=[];
  eachEffectMesh(fx,(origin,mesh,height,radius)=>{
    assert.equal(origin,item);
    mesh.draw(item,...eye,fx,(o,points,color)=>{
      assert.equal(o,item);
      assert.equal(points.length,4);
      assert.ok(points.every(p=>p.length===3 && size(p)<=radius));
      assert.equal(color.rgba>>>24,255);
      assert.ok(color.css.startsWith('rgb('));
      faces.push({points,color});
    });
  });
  ArenaOrdnance.lights(fx,eye,(...args)=>lights.push(args),(...args)=>edges.push(args));
  assert.ok(faces.length<=128 && lights.length<=10);
  return {faces,lights,edges};
}

test('only the local first-person launch waits for the shell and trail to clear the lens',()=>{
  assert.deepEqual(sample({...grenade},{distance:1,id:grenade.by}),{faces:[],lights:[],edges:[]});
  const g={...grenade,id:42,vx:0,vy:0,vz:-90,fuse:128};
  const scoped={distance:6,id:g.by,zoom:3.2};
  assert.equal(sample(g,scoped).faces.length,0);
  assert.ok(sample(g,{...scoped,third:true}).edges.length);
  assert.ok(sample(g,{...scoped,id:0}).edges.length);
  assert.ok(sample({...g,id:43,bounces:1},scoped).faces.length);
  const hip=sample(g,{distance:6,id:g.by});
  assert.ok(hip.faces.length && hip.faces.every(f=>f.points.every(p=>size(p)<=.55)));
  assert.equal(hip.edges.length,0);
  assert.equal(sample({...g,fuse:126},{distance:9,id:g.by}).edges.length,1);
});

test('the spinning shell fits its collision sphere, loses its trail on contact and pulses at rest',()=>{
  const body=sample({...grenade});
  assert.ok(body.faces.length>12 && body.faces.every(f=>f.points.every(p=>size(p)<=.55)));
  assert.ok(body.faces.some(({color:c})=>c.r>.95 && c.g<.2 && c.b<.2));
  const moving=sample({...grenade,fuse:124});
  assert.equal(moving.edges.length,1);
  assert.ok(moving.edges[0][0][0]<grenade.x-2);
  const vertices=s=>s.faces.filter(f=>f.points.every(p=>size(p)<=.55)).flatMap(f=>f.points);
  assert.notDeepEqual(vertices(moving),vertices(body));
  const bounced={...grenade,fuse:123,vx:-32,bounces:1};
  assert.equal(sample(bounced).edges.length,0);
  assert.ok(sample({...bounced,fuse:120}).edges[0][0][0]>grenade.x);
  const still={...bounced,vx:0,vy:0,bounces:3,fuse:40};
  const a=sample(still),b=sample({...still,fuse:35});
  assert.deepEqual(vertices(a),vertices(b));
  assert.notEqual(a.lights[0][3],b.lights[0][3]);
  assert.ok(sample({...still,fuse:33},{low:true}).faces.length<a.faces.length);
});

test('the burst expands and its fragments follow gravity regardless of skipped frames',()=>{
  const at=age=>sample({...blast,age});
  const width=s=>Math.max(...s.faces.flatMap(f=>f.points.map(p=>Math.hypot(p[0],p[2]))));
  assert.ok(width(at(.1))>width(at(.015))*2);
  const chips=s=>s.faces.filter(f=>f.color.r<.4).map(f=>
    f.points.reduce((sum,p)=>sum+p[1]/4,0));
  const first=at(.05),second=at(.1),third=at(.15);
  const [a,b,c]=[first,second,third].map(chips);
  assert.ok(a.length>=3);
  for(let i=0;i<a.length;i++)
    assert.ok(Math.abs(a[i]-2*b[i]+c[i]+ArenaMotion.GRAVITY*.05**2)<1e-6);
  assert.deepEqual(at(.1),second);
  assert.ok(at(.7).faces.length>0);
  assert.deepEqual(at(1.2),{faces:[],lights:[],edges:[]});
});

test('a captured flag stays anchored to the interpolated torso and clears the local camera',()=>{
  const p=Object.freeze({x:-6,y:10.7,z:-14,yaw:.6,pitch:.1,crouch:0,sprint:0,grounded:true,
    equip:0,ads:0,weapon:2,reload:0,slide:0,vy:0});
  const flag=Object.freeze({team:1,carrier:0,x:201,y:.7,z:119});
  function sampleFlag(extra={}) {
    const fx={id:0,zoom:1,third:true,view:{distance:13},actors:[p],steps:[],flashes:[],
      elapsed:1700,now:1700,objectives:{flags:[flag]},...extra};
    const faces=[];
    eachEffectMesh(fx,(item,mesh,height,radius)=>{
      const actor=fx.actors[flag.carrier];
      assert.deepEqual([item.x,item.y,item.z],[actor.x,actor.y,actor.z]);
      mesh.draw(item,0,12,0,fx,(o,points,color)=>{
        assert.equal(o,item);
        assert.equal(points.length,4);
        assert.ok(points.every(([x,y,z])=>Math.hypot(x,y-height,z)<=radius),'bounds include the moving cloth');
        assert.equal(color.rgba>>>24,255);
        faces.push(points.flat());
      });
    });
    return faces;
  }
  const still=sampleFlag();
  assert.ok(still.length>32);
  const wave=sampleFlag({elapsed:1970});
  assert.notDeepEqual(still.at(-1),wave.at(-1),'the free edge flutters');
  assert.notDeepEqual(still[0],sampleFlag({actors:[{...p,yaw:2,crouch:1}]})[0]);
  assert.deepEqual(still,sampleFlag({id:1,third:false}));
  for(const extra of [{third:false},{view:{distance:5}},{actors:[]},
      {actors:[{...p,away:true}]},{actors:[{...p,respawn:70}]}])
    assert.equal(sampleFlag(extra).length,0);
  assert.equal(flag.x,201);
});

test('a crouched or scoped player can see through their own flag at arm’s length',()=>{
  const flag={team:0,carrier:-1,x:361,y:.7,z:516};
  function highest(x,y,z,elapsed,zoom) {
    const fx={elapsed,zoom,objectives:{flags:[flag]}};
    let top=0;
    eachEffectMesh(fx,(item,mesh)=>{
      mesh.draw(item,x,y,z,fx,(_,points)=>{
        top=Math.max(top,...points.map(point=>point[1]));
      });
    });
    return top;
  }
  for (const zoom of [1,1.4,3.2]) {
    for(let t=0;t<2400;t+=50){
      const h=highest(363.45,7.45,517.34,t,zoom);
      assert.ok(h>0 && h<1,'keep the stand but clear the raised flag in every wind phase');
    }
    assert.ok(highest(364,7.45,540,350,zoom)>9.5);
    assert.ok(highest(361,21,517.34,350,zoom)>9.5);
  }
});
