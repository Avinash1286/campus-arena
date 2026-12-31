'use strict';

// Original parametric models. All sizes are in the campus plan scale (16 cm
// per unit). Arms, legs, hands, magazine, action and sights have separate frames.
const ModelSpace=(()=>{
  const ZERO=[0,0,0],RIGHT=[1,0,0],UP=[0,1,0],FORWARD=[0,0,1],PI=Math.PI;
  const add=(a,b)=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
  const scale=(a,k)=>[a[0]*k,a[1]*k,a[2]*k];
  const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const unit=a=>scale(a,1/(Math.hypot(...a)||1));
  const mix=(a,b,k)=>add(scale(a,1-k),scale(b,k));
  const frame=(p,x=RIGHT,y=UP,z=FORWARD)=>[...x,0,...y,0,...z,0,...p,1];
  const vector=(a,p)=>[a[0]*p[0]+a[4]*p[1]+a[8]*p[2],
    a[1]*p[0]+a[5]*p[1]+a[9]*p[2],a[2]*p[0]+a[6]*p[1]+a[10]*p[2]];
  const point=(a,p)=>add(a.slice(12,15),vector(a,p));
  function mul(a,b) {
    return frame(point(a,b.slice(12)),vector(a,b),vector(a,b.slice(4)),vector(a,b.slice(8)));
  }
  function pose(pos,yaw=0,pitch=0,roll=0) {
    const s=Math.sin(yaw),c=Math.cos(yaw),u=Math.sin(pitch),v=Math.cos(pitch);
    const x=[c,0,-s],y=[-s*u,v,-c*u],z=[s*v,u,c*v];
    const h=Math.cos(roll),k=Math.sin(roll);
    return frame(pos,add(scale(x,h),scale(y,k)),sub(scale(y,h),scale(x,k)),z);
  }
  // The local negative Y axis follows the segment, stretching only by the
  // difference between the authored bone length and the two solved joints.
  function limb(a,b,len=1,side=RIGHT) {
    const y=unit(sub(a,b));
    const z=unit(cross(Math.abs(dot(y,side))>.984?FORWARD:side,y));
    return frame(a,cross(y,z),scale(sub(a,b),1/len),z);
  }
  function joint(a,b,upper,lower,bend) {
    const dir=unit(sub(b,a)),d=Math.min(upper+lower-.002,Math.max(.12,Math.hypot(...sub(b,a))));
    const length=(d*d+upper*upper-lower*lower)/(2*d);
    const side=unit(sub(bend,scale(dir,dot(bend,dir))));
    return add(add(a,scale(dir,length)),scale(side,Math.sqrt(Math.max(.001,upper*upper-length*length))));
  }
  const hex=h=>[0,2,4].map(i=>parseInt(h.slice(i,i+2),16)/255);
  function mesh(distant=false){
    const vertices=[],indices=[];
    let bone=0,space=frame(ZERO);
    const use=(i,matrix=frame(ZERO))=>{bone=i;space=matrix;};
    function vertex(p,n,color,m) {
      vertices.push(...point(m,p),...unit(vector(m,n)),...color,bone);
    }
    function quad(a,b,c,d){indices.push(a,b,c,c,d,a);}
    // A rounded hard-surface box. Shared corner normals give the bevel a
    // narrow highlight, while broad faces stay optically flat.
    function box(p,w,h,d,color,r=.015,angles) {
      if(distant && (+(w<.089)+(h<.089)+(d<.089)>1 || Math.max(w,h,d)<.162))return;
      const m=mul(space,pose(p,...(angles||[]))),s=[w/2,h/2,d/2];
      const bevel=distant?0:Math.min(r,...s.map(k=>k*.82));
      const n=bevel ? 4 : 2;
      for(let i=0;i<3;i++) for(const sign of [-1,1]) {
        const j=(i+1)%3,k=(i+2)%3,start=vertices.length/11;
        for(let u=0;u<n;u++) for(let v=0;v<n;v++) {
          const a=[0,0,0],b=[0,0,0];
          a[i]=s[i]*sign;
          a[j]=(u<n/2?-1:1)*(s[j]-(u===0||u===n-1?0:bevel));
          a[k]=(v<n/2?-1:1)*(s[k]-(v===0||v===n-1?0:bevel));
          for(let t=0;t<3;t++) b[t]=Math.max(-s[t]+bevel,Math.min(s[t]-bevel,a[t]));
          const normal=bevel?unit(sub(a,b)):RIGHT.map((_,t)=>i===t?sign:0);
          vertex(add(b,scale(normal,bevel)),normal,color,m);
          if (u && v) {const q=start+u*n+v;quad(q-n-1,q-1,q,q-n);}
        }
      }
    }
    // Smooth cross sections [height, width radius, depth radius, offset x,
    // offset z]. The same primitive forms a face, a cuff, a helmet or a boot.
    function loft(p,rings,color,n=16,angles,warp) {
      if (distant)n=Math.max(5,Math.min(9,n>>1));
      const m=mul(space,pose(p,...(angles||[])));
      const grid=rings.map(([y,rx,rz=rx,x=0,z=0],j)=>Array.from({length:n},(_,i)=>{
        const a=i*PI*2/n;
        const v=[x+Math.sin(a)*rx,y,z+Math.cos(a)*rz];
        return warp ? warp(v,a,j) : v;
      }));
      const start=vertices.length/11;
      for(let j=0;j<grid.length;j++) for(let i=0;i<n;i++) {
        const q=grid[j][i],right=grid[j][(i+1)%n],left=grid[j][(i+n-1)%n];
        const rise=sub(grid[Math.min(grid.length-1,j+1)][i],grid[Math.max(0,j-1)][i]);
        const normal=unit(cross(sub(right,left),rise));
        vertex(q,normal,color,m);
        if (j) {
          const a=start+j*n+i,b=start+j*n+(i+1)%n;
          quad(a-n,b-n,b,a);
        }
      }
    }
    function ball(p,w,h,d,color,n=12,angles) {
      if(distant && Math.max(w,h,d)<.20)return;
      const rings=[];
      const rows=distant?4:Math.max(5,Math.floor(n*.66));
      for(let i=0;i<=rows;i++){
        const t=PI*(i/rows-.5),r=Math.max(.001,Math.cos(t));
        rings.push([Math.sin(t)*h*.5,w*.5*r,d*.5*r]);
      }
      loft(p,rings,color,n,angles);
    }
    // Turn a radius profile about +Z. Tubes have a real bore through the
    // centre and work for scope rings, barrels and the ejection mechanism.
    function tube(p,length,r,color,inner=0,n=18,angles) {
      if (distant && r<.067)return;
      if (distant) {
        const z=.5*length;
        const saved=space;
        space=mul(space,pose(p,...(angles||[])));
        loft(ZERO,[[-z,.001],[-z,r],[z,r],[z,.001]],color,n,[0,-PI*.5,0]);
        space=saved;
        return;
      }
      const saved=space;
      space=mul(space,pose(p,...(angles||[])));
      const edge=Math.min(.014,r*.17,length*.18,(r-inner)*.38),z=length*.5;
      loft(ZERO,[[-z,Math.max(.0001,inner)],[-z,r-edge],[-z+edge,r],[z-edge,r],[z,r-edge],[z,Math.max(.0001,inner)],[-z,Math.max(.0001,inner)]],
        color,n,[0,-PI*.5,0]);
      space=saved;
    }
    function strap(a,b,w,d,color,r=.016) {
      const saved=space;
      space=mul(space,limb(a,b));
      box([0,-.5,0],w,1,d,color,r);
      space=saved;
    }
    // Smooth normals on an irregular grid. Columns and rows can be spaced
    // independently so narrow features retain detail without new draw calls.
    function patch(rows,closed=false) {
      const start=vertices.length/11,n=rows[0].length;
      const tangent=(a,b,c)=>add(unit(sub(b,a)),unit(sub(c,b)));
      for(let j=0;j<rows.length;j++)for(let i=0;i<n;i++){
        const row=rows[j],p=row[i];
        const next=closed?(i+1)%n:Math.min(n-1,i+1);
        const prev=closed?(i+n-1)%n:Math.max(0,i-1);
        const right=tangent(row[prev],p,row[next]);
        const up=tangent((rows[j-1]||row)[i],p,(rows[j+1]||row)[i]);
        vertex(p,cross(right,up),p[3],space);
        if(j && next!==i) {
          const a=start+j*n+i,b=start+j*n+next;
          quad(a-n,b-n,b,a);
        }
      }
    }
    return {patch,box,loft,ball,tube,strap,use,vertices,indices};
  }
  const paint=(c,m=0)=>[...hex(c),m];
  return {ZERO,RIGHT,UP,FORWARD,PI,add,scale,sub,dot,cross,unit,mix,frame,vector,point,mul,pose,limb,joint,hex,mesh,paint};
})();

// Model coordinates are right, up, forward. The reference point is the
// centreline of the action just above the trigger. The view rig solves both
// hands against these sockets, including when the pump or magazine moves.
const ArenaGear=(()=>{
  const {mesh,paint,pose,PI}=ModelSpace;
  const designs=[
    {barrel:3.72,grip:1.89,optic:.658,body:'5c625c',guard:'907754',glass:{rear:-.238,bore:.234,radius:.17,eye:1.39}},
    {barrel:2.38,grip:1.36,optic:.596,body:'383f45',guard:'4c5960',glass:{rear:.082,bore:.166,radius:.145,eye:1.21,square:true}},
    {barrel:4.50,grip:2.12,optic:.374,body:'454548',guard:'985638'},
    {barrel:5.36,grip:1.98,optic:.736,body:'3f4548',guard:'637057',glass:{rear:-.933,bore:.347,radius:.37,eye:1.63}},
    {barrel:.91,grip:.1,optic:.215,body:'3e454a',guard:'947252'},
    {barrel:4.34,grip:2.24,optic:.715,body:'495350',guard:'746a52',glass:{rear:-.37,bore:.234,radius:.18,eye:1.44}}
  ];
  const black=paint('171c21',2),rubber=paint('24292b',2),steel=paint('4e565c',1),
    alloy=paint('7a8483',1),dark=paint('2c3339',1),edge=paint('828b8c',1),
    pit=paint('090c0e',2),wood=paint('6c3825',2),orange=paint('fb8827',8),
    brass=paint('b08745',1),ghost=paint('bec1b4',1),leather=paint('323532',5);
  function weapon(i,distant=false) {
    const {barrel:end,optic:h}=designs[i],compact=i===1,pump=i===2,scope=i===3,pistol=i===4,heavy=i===5;
    const g=mesh(distant),{box,use,tube,strap,loft}=g;
    const shell=paint(designs[i].body,1),handle=paint(designs[i].guard,2);
    const endX=[2.94,1.82,3,3.2,.65,3.1][i];
    const side=[-1,1];
    const axial=(y,z,d,r,c,k=0,n=18)=>tube([0,y,z],d,r,c,k,n);
    const lathe=(s,y,z,w,r,c,x=.177)=>tube([x*s,y,z],w,r,c,0,10,[PI*.5]);
    const pin=(s,y,z,x=.177,r=.038)=>{
      lathe(s,y,z,.027,r,steel,x);
      lathe(s,y,z,.031,r*.56,pit,x);
    };
    // Receiver pins, fire selector, recessed lettering panel and a textured grip.
    function handleParts() {
      const w=pistol?.222:.243;
      box([0,-.525,-.064],w,.751,.30,handle,.053,[0,-.16]);
      box([0,-.572,-.083],w+.013,.508,.248,black,.042,[0,-.16]);
      for (let t=0;t<7;t++) box([0,-.387-.055*t,-.039-.009*t],w+.029,.023,.212,
        t%2?rubber:leather,.006,[0,-.16]);
      box([0,-.265,-.118],.237,.143,.351,dark,.035,[0,.24]);
      // Guard and curved trigger leave an open gap from the side.
      const k=pistol?.78:1;
      box([0,-.487,.238],.124,.047,.348*k,dark,.014);
      strap([0,-.47,.239+.167*k],[0,-.28,.28+.167*k],.126,.052,dark,.006);
      strap([0,-.218,.248],[0,-.369,.202],.049,.055,steel);
      strap([0,-.367,.202],[0,-.435,.244],.047,.051,steel);
    }
    handleParts();
    if (pistol) {
      // The barrel stays fixed while the entire slide reciprocates.
      use(1);
      box([0,.01,.278],.256,.264,1.231,shell,.05);
      box([0,.109,.244],.219,.084,1.206,steel,.026);
      for (const s of side) {
        for (let t=0;t<7;t++) box([.126*s,.006,-.279+t*.039],.023,.158,.019,pit,.004,[0,-.16]);
        box([.064*s,.184,-.249],.075,.091,.08,black,.01);
        box([.064*s,.195,-.29],.022,.029,.003,ghost,0);
      }
      box([0,.18,.798],.035,.074,.076,black,.007);
      box([0,.197,.757],.018,.029,.007,orange,.002);
      box([.051,.089,.245],.178,.133,.316,pit,.025);
      box([.051,.098,.257],.165,.126,.291,alloy,.015);
      use(0);
      axial(.02,.543,.79,.081,steel,.053);
      axial(-.042,.896,.075,.032,dark);
      box([0,-.167,.234],.249,.13,1.023,handle,.03);
      for(const s of side) {
        pin(s,-.156,.019,.125);
        box([s*.132,-.148,.193],.04,.054,.143,black,.008);
        for (let k=0;k<3;k++) box([0,-.244,.46+.09*k],.265,.043,.047,black,.004);
      }
      use(2);box([0,-.977,-.142],.256,.104,.321,dark,.015,[0,-.16]);
      box([0,-.686,-.099],.16,.537,.18,steel,.012,[0,-.16]);
      return g;
    }
    // A rigid stock, cheek rest and textured shoulder pad. Omit the stock in
    // the view model to keep it behind the camera even when looking up.
    use(3);
    const stock=compact?-1.69:scope?-2.44:-2.16;
    axial(-.045,-.87,.99,.114,dark);
    axial(-.045,-.595,.14,.16,steel);
    if (compact) {
      for (const s of side) tube([.124*s,-.101,-1.052],1.191,.044,steel);
    } else {
      box([0,-.07,stock+.574],.377,.389,1.154,handle,.065);
      box([0,.122,stock+.542],.395,.121,.904,pump?wood:rubber,.051);
      strap([0,-.548,stock+.067],[0,-.116,stock+.956],.224,.188,handle,.035);
      for(const s of side) {
        box([s*.189,-.08,stock+.484],.026,.097,.771,rubber,.016);
        for (const z of [.12,.86]) pin(s,-.08,stock+z,.202,.03);
      }
    }
    box([0,-.217,stock],.358,.86,.164,rubber,.046,[0,.09]);
    for(let j=0;j<6;j++) box([0,-.53+.128*j,stock-.077+.012*j],.321,.059,.064,black,.014);
    use(0);
    const w=heavy?.5:compact?.312:.354;
    box([0,-.115,.251],w,.367,1.673,shell,.052);
    box([0,.116,.25],w*.935,.238,1.689,shell,.049);
    box([0,.006,.234],w+.008,.041,1.643,dark,.012);
    box([0,.009,-.593],w*.89,.397,.077,black,.026);
    axial(.041,-.642,.054,.116,dark);
    axial(.041,-.672,.024,.067,steel,.043);
    // Charging handle, ejection port and moving bolt.
    box([0,.17,-.544],w+.242,.071,.124,dark,.015);
    for(const s of side) {
      box([s*(w*.5+.086),.17,-.53],.095,.117,.169,steel,.022);
      for(let j=0;j<4;j++) box([s*(w*.5+.086),.17,-.59+.036*j],.102,.123,.011,black,.004);
      const x=w/2;
      pin(s,-.177,-.397,x);
      pin(s,-.207,.362,x);
      pin(s,.084,-.164,x,.034);
      lathe(s,-.148,-.082,.045,.067,steel,x);
      box([s*(x+.021),-.133,-.15],.046,.056,.149,dark,.012,[0,-.21]);
      box([s*(x+.023),-.143,-.115],.044,.017,.038,orange,.004);
      box([s*(x+.009),-.112,.14],.008,.054,.158,black,.002);
      for(let j=0;j<5;j++) box([s*(x+.017),-.112,.083+.024*j],.006,.025,.012,j===4?orange:ghost,0);
      box([s*x,.075,.583],.043,.159,.625,pit,.013);
    }
    use(1);
    box([w/2+.005,.066,.558],.047,.113,.515,alloy,.014);
    box([-w/2-.026,.061,.566],.114,.051,.277,steel,.012);
    lathe(-1,.061,.499,.174,.057,black,w/2+.093);
    lathe(-1,.061,.499,.022,.069,dark,w/2+.184);
    box([0,.139,-.59],.182,.091,.215,steel,.018);
    if (pump) {
      axial(-.21,2.28,.935,.248,handle,.124,24);
      for (let j=0;j<11;j++) axial(-.21,1.893+.076*j,.031,.253,wood,.244);
    }
    use(0);
    // Magazine well and detachable magazines have separate sockets.
    if (pump) {
      box([0,-.302,.768],.256,.108,.621,steel,.012);
      axial(-.21,2.47,2.935,.115,black,.048);
      axial(-.21,3.939,.138,.13,steel);
      axial(.017,2.7,3.445,.142,steel,.084,24);
    } else if (heavy) {
      box([.029,-.293,.702],.639,.171,.735,dark,.018);
      use(2);
      box([.038,-.726,.73],.861,.787,.881,handle,.075);
      box([.038,-.41,.73],.899,.112,.914,steel,.028);
      for(const s of side) for(let j=0;j<4;j++)
        box([.04+s*.422,-.761,.455+j*.195],.047,.54,.075,black,.024);
      for(let j=0;j<6;j++){
        axial(.109,.872-j*.102,.47,.04,brass);
        tube([-.35,.038-j*.055,.448+j*.097],.348,.05,brass,0,9,[.033]);
      }
    } else {
      const ml=compact?1.325:scope?.546:1.163,md=compact?.296:scope?.531:.434;
      box([0,-.282,.711],w+.046,.27,md+.134,shell,.042,[0,.1]);
      box([0,-.396,.716],w+.059,.086,md+.15,black,.02,[0,.1]);
      use(2);
      const magColor=compact?dark:scope?black:rubber;
      const bend=compact?-.083:scope?.035:.132;
      box([0,-.359-ml*.5,.736+ml*.46*bend],w*.863,ml,md,magColor,.032,[0,bend]);
      box([0,-.341-ml,.736+ml*bend],w,.106,md+.047,dark,.017,[0,bend]);
      for(const s of side) for(let j=-1;j<=1;j++) {
        box([s*w*.436,-.405-ml*.472,.74+ml*.472*bend+j*md*.256],.024,ml*.72,.047,black,.007,[0,bend]);
      }
      if(!scope) box([0,-.436-ml*.67,.74+ml*.67*bend],w*.925,.074,md+.025,handle,.012,[0,bend]);
    }
    use(0);
    if (!pump) {
      axial(.018,(1+end)*.5,end-1,.096,steel,.054);
      const span=endX-1.01;
      axial(.01,1.014,.252,.238,black,.104);
      axial(.01,1.01+.5*span,span,heavy?.24:.214,handle,.125,12);
      box([0,.174,1.008+.5*span],.303,.14,span-.051,handle,.022);
      box([0,-.189,1.018+.5*span],.224,.091,span-.047,black,.018);
      for(const s of side) {
        const x=heavy?.233:.208;
        for (let j=0;j<Math.floor(span/.234);j++) {
          box([s*x,.024,1.155+.234*j],.031,.079,.159,pit,.022);
          box([s*(x-.054),.145,1.166+.234*j],.042,.078,.103,dark,.019,[0,0,s*.5]);
        }
        for (const z of [1.083,endX-.078]) pin(s,-.068,z,x-.012,.032);
      }
      axial(.017,endX-.036,.101,.228,dark,.125,12);
      if (heavy || scope) {
        axial(.017,endX+.07,.068,.149,steel,.096);
        for(const j of [-1,1]) strap([.105*j,-.096,endX-.36],[.226*j,-.241,endX+.701],.075,.103,black);
      }
    }
    // Barrel collar, bored muzzle brake, sight base and a machined top rail.
    const railEnd=pump ? 1.02 : endX-.085;
    const rail=.248;
    box([0,rail,railEnd*.5-.224],.194,.067,railEnd+.446,black,.008);
    for(let j=0;j<(railEnd+.396)/.097;j++)
      box([0,rail+.04,-.402+j*.097],.258,.052,.066,steel,.008);
    axial(.019,end-.295,.169,.128,black,.071);
    axial(.019,end-.135,.27,pump?.159:.142,dark,pump?.11:.068,20);
    axial(.019,end-.022,.044,pump?.169:.153,steel,pump?.111:.072,20);
    for(const s of side) for(let j=0;j<3;j++) box([.135*s,.024,end-.224+.073*j],.02,.071,.039,pit,.006);
    // Lens attributes store the optical centre and radius. The vertex
    // shader reconstructs curved normals for the anti-reflective coating.
    function lens(z,r,coat=0) {
      if (distant) return;
      use(4);axial(h,z,.012,r,[h,r,coat,9],0,36);use(0);
    }
    if (scope) {
      lens(-.771,.329,1);lens(1.149,.337,1);
      for(const z of [-.136,.705]) {
        box([0,.394,z],.294,.201,.243,black,.021);
        axial(h,z,.154,.327,steel,.265,26);
        for (const s of side) {
          box([s*.311,h,z],.084,.066,.157,dark,.009);
          pin(s,h,z,.35,.03);
        }
      }
      axial(h,.239,1.115,.272,dark,.247,30);
      axial(h,-.534,.517,.376,black,.326,36);
      axial(h,-.772,.18,.39,rubber,.342,36);
      axial(h,-.895,.077,.375,steel,.346,36);
      axial(h,.935,.43,.397,shell,.34,36);
      axial(h,1.14,.141,.413,dark,.334,36);
      for(const z of [-.69,-.634,-.577,-.52,-.463,.867,.931,.995]) axial(h,z,.023,.406,steel,.336,30);
      tube([0,h+.298,.309],.233,.164,shell,0,24,[0,PI/2]);
      tube([0,h+.441,.309],.128,.193,dark,0,24,[0,PI/2]);
      for(let a=0;a<32;a++){
        const p=PI*a/16;
        box([Math.sin(p)*.19,h+.441,.309+Math.cos(p)*.19],.014,.093,.012,steel,0,[p]);
      }
      lathe(-1,h,.318,.235,.14,dark,.324);
      lathe(-1,h,.318,.085,.156,steel,.459);
      lathe(1,h,.318,.231,.145,steel,.347);
    } else if(pump) {
      for(const s of side) box([.092*s,.359,-.296],.067,.124,.113,black,.018);
      box([0,.249,end-.398],.055,.214,.143,black,.01);
      box([0,h,end-.403],.044,.06,.139,orange,.009);
    } else {
      const z=compact?.18:.055,r=compact?.216:.273;
      const length=compact?.233:heavy?.76:.495;
      box([0,.338,z],.361,.086,length+.259,dark,.024);
      box([0,(h-r+.327)*.5,z],.321,Math.max(.084,h-r-.26),length+.116,steel,.024);
      if (compact) {
        lens(z,.175);
        for (const s of side) box([s*.194,h,z],.054,.409,.196,dark,.028);
        box([0,h+.195,z],.419,.074,.204,black,.032);
        box([0,h-.202,z],.411,.111,.218,black,.021);
      } else {
        axial(h,z,length,r,dark,r-.045,36);
        axial(h,z-length*.5,.062,r+.024,black,r-.043,36);
        axial(h,z-length*.5-.034,.015,r-.011,edge,r-.036,36);
        axial(h,z+length*.5,.07,r+.022,steel,r-.041,36);
        lathe(-1,h+.013,z,.189,.119,dark,r+.029);
        lathe(-1,h+.013,z,.102,.134,black,r+.129);
        lathe(-1,h+.013,z,.024,.104,steel,r+.181);
        lathe(-1,h+.013,z,.028,.076,pit,r+.184);
        tube([0,h+r+.021,z],.118,.094,dark,0,20,[0,PI/2]);
        tube([0,h+r+.086,z],.071,.114,steel,0,22,[0,PI/2]);
        for(let j=0;j<12;j++) {
          const angle=PI*j/6;
          box([-r-.126,h+.013+Math.cos(angle)*.131,z+Math.sin(angle)*.131],.08,.014,.017,steel,.003,[0,-angle]);
        }
        lens(z-length*.43,r-.041);lens(z+length*.43,r-.041);
      }
      for(const s of side) {
        pin(s,.335,z-.143,.189);
        pin(s,.335,z+.143,.189);
      }
      box([0,.332,railEnd-.102],.265,.071,.165,dark,.022);
      for(const s of side) strap([s*.068,.361,railEnd-.11],[s*.095,.478,railEnd-.11],.029,.081,black,.006);
      box([0,.392,railEnd-.099],.025,.122,.041,steel,.007);
      box([0,.459,railEnd-.114],.022,.044,.028,orange,.002);
    }
    return g;
  }
  return {designs,weapon};
})();

// Mesh sections share a skeleton. Each joint is solved in the player's local
// frame and then transformed once into campus coordinates.
const ArenaPeople=(()=>{
  const {mesh,pose,paint,PI,ZERO}=ModelSpace;
  const skin=paint('ffffff',3),tan=paint('dba68e',3),lip=paint('ad6a61',3),shade=paint('975e47',3);
  const hair=paint('281f1b',5),brow=paint('33201c',5),eye=paint('dad3bc'),iris=paint('3c2820',6);
  const jacket=paint('363f48'),light=paint('535f66'),seam=paint('202629'),pants=paint('2e353b'),
    cloth=paint('454c4d'),strapColor=paint('252b2d',5),web=paint('4b4e49'),trim=paint('8a928a'),
    plate=paint('141c24',2),heel=paint('0f171d',2),shell=paint('333c43',2),stitch=paint('77827f'),
    gold=paint('b88d56',1),buckle=paint('596264',1),jersey=paint('ffffff',4),mark=paint('9caaa3',4);
  const side=[-1,1];
  // Cross sections of the mandible and skull. Each row stores height, half
  // width and the unsculpted front and rear depths in head coordinates.
  const profiles=[
    [-.736,.012,.356,.334],[-.72,.162,.458,.211],[-.682,.251,.506,.072],
    [-.623,.337,.542,-.158],[-.556,.411,.547,-.316],[-.496,.456,.562,-.391],
    [-.408,.477,.574,-.464],[-.318,.492,.591,-.535],[-.237,.507,.603,-.58],
    [-.136,.535,.612,-.623],[-.062,.544,.601,-.63],[.022,.54,.611,-.636],
    [.114,.547,.634,-.649],[.201,.545,.601,-.654],[.355,.543,.591,-.659],
    [.495,.511,.565,-.618],[.634,.422,.512,-.512],[.71,.25,.323,-.323],[.752,.017,.03,-.03]
  ];
  function sculpt(g,distant,visitor=false) {
    // Spend the extra rows in the centre of the face. Lips, nostrils, the
    // bridge and eyelids share triangles with the cheek and jaw planes.
    const levels=distant
      ? [-.735,-.678,-.572,-.448,-.409,-.366,-.303,-.225,-.166,-.077,-.01,.086,.19,.357,.61,.742]
      : [-.736,-.72,-.682,-.623,-.556,-.503,-.474,-.458,-.44,-.427,-.416,-.41,
        -.403,-.392,-.379,-.361,-.325,-.282,-.258,-.242,-.232,-.221,-.206,-.185,
        -.161,-.13,-.092,-.071,-.051,-.037,-.022,-.004,.014,.032,.046,.068,.093,
        .119,.161,.202,.355,.495,.634,.71,.752];
    const angles=distant?[0,.21,.424,.775,1.21,1.57,2.05,2.59,PI]
      : [0,.047,.091,.133,.172,.211,.26,.313,.377,.442,.511,.586,.674,.773,.887,
        1.006,1.154,1.331,PI/2,1.845,2.11,2.38,2.646,2.911,PI];
    const bell=(x,r)=>Math.exp(-((x/r)**2));
    const ramp=(a,b,t)=>{const u=Math.min(1,Math.max(0,(t-a)/(b-a)));return u*u*(3-2*u);};
    const tint=(a,b,t)=>[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1]),a[2]+t*(b[2]-a[2]),a[3]];
    const grid=levels.map(y=>{
      const i=Math.max(1,profiles.findIndex(p=>p[0]>=y)),a=profiles[i-1],b=profiles[i];
      const u=(y-a[0])/(b[0]-a[0]),value=k=>a[k]+u*(b[k]-a[k]);
      const width=value(1),front=value(2),back=value(3);
      const row=angles.map(angle=>{
        const d=width*Math.sin(angle),c=Math.cos(angle);
        let z=(front+back+(front-back)*c)*.5;
        if(c<0 || y>.24)return [d,y,z,skin];
        // Broad planes over the cheekbones, tapering in toward the temples.
        const fade=ramp(0,.55,c);
        z+=.098*c*(1-c*c)*ramp(-.736,-.55,y);
        z+=fade*(.058*bell(d-.319,.153)*bell(y+.147,.124)
          -.022*bell(d-.338,.124)*bell(y+.344,.147)
          +.048*bell(d,.162)*bell(y+.597,.081)
          -.017*bell(d,.139)*bell(y+.496,.031));
        let pigment=skin;
        // The orbit wraps around the eye. The cheek blends into the lower lid.
        const orbital=bell(d-.213,.134);
        z+=fade*orbital*(.035*bell(y-.09,.047)-.043*bell(y+.007,.074));
        const socket=bell(d-.212,.117);
        const eyeDepth=.595-.35*(d-.204)-2.32*(d-.204)**2-2.53*(y+.007)**2;
        const socketWeight=ramp(.154,.085,Math.abs(d-.212))*ramp(.084,.031,Math.abs(y+.007));
        z+=(eyeDepth-z)*socketWeight;
        z+=socket*(.012*bell(y-.031,.013)+.011*bell(y+.047,.013)-.009*bell(y-.048,.012));
        // Glabella, narrow bridge, tip, wings and recessed nostrils.
        const bridge=.121*bell(y+.111,.184)+.082*bell(y+.182,.057);
        z+=bridge*bell(d,.073+.015*bell(y-.083,.075))*ramp(-.283,-.207,y);
        const nostril=bell(d-.075,.027)*bell(y+.232,.012);
        z+=.095*bell(d-.093,.048)*bell(y+.21,.034)-.017*nostril;
        z+=.039*bell(d,.037)*bell(y+.25,.022);
        pigment=tint(pigment,shade,.96*nostril);
        // Philtrum, upper lip peaks, mouth crease, lower lip and chin hollow.
        const mouth=1-ramp(.087,.193,d);
        const curve=(.005*bell(d,.035)+(visitor?.023:-.008)*bell(d-.157,.051))*bell(y+.41,.061);
        const upper=bell(y+.39+.006*bell(d,.033),.022),lower=bell(y+.437,.022);
        const seam=bell(y+.41,.006)*mouth;
        z+=.013*bell(d-.037,.026)*bell(y+.313,.055)
          +mouth*(.04*upper+.046*lower-.015*seam+.012*bell(y+.39,.117));
        z-=.009*bell(d-.126+.36*(y+.245),.024)*bell(y+.332,.081);
        pigment=tint(pigment,lip,.79*upper*mouth);
        pigment=tint(pigment,tan,.89*lower*mouth);
        pigment=tint(pigment,[.25,.109,.091,3],.88*seam);
        return [d,y+curve,z,pigment];
      });
      return [...row,...row.slice(1,-1).reverse().map(([x,y,z,c])=>[-x,y,z,c])];
    });
    g.patch(grid,true);
    // Conform the eyes and brows directly to the triangulated skin. The iris
    // stays on the same axis used by the aiming pose at both detail levels.
    function depth(x,y) {
      const d=Math.abs(x),j=levels.findIndex(level=>level>=y);
      const at=k=>{
        const row=grid[k],i=row.findIndex(p=>p[0]>=d);
        if(i<1)return row[0][2];
        const a=row[i-1],b=row[i];
        return a[2]+(b[2]-a[2])*(d-a[0])/(b[0]-a[0]);
      };
      const f=(y-levels[j-1])/(levels[j]-levels[j-1]);
      return at(j-1)*(1-f)+at(j)*f;
    }
    for(const s of side) {
      // Taper the corners of the opening and shade the iris under the lid.
      const xs=distant?[-1,-.48,-.25,0,.25,.48,1]
        :[-1,-.79,-.58,-.465,-.397,-.308,-.217,-.119,0,.127,.201,.286,.36,.426,.55,.79,1];
      const eyelids=distant?[-1,0,1]:[-1,-.79,-.47,-.19,.12,.4,.68,.86,1];
      const reverse=values=>s>0?values:[...values].reverse();
      g.patch(eyelids.map(v=>reverse(xs).map(u=>{
        const d=.204+.105*u,y=-.007+.009*u+(.029*v+.002)*(1-.98*u*u);
        const r=Math.hypot(d-.204,y+.007);
        let c=tint(tint(eye,brow,.14),iris,1-ramp(.033,.041,r));
        c=tint(c,heel,1-ramp(.016,.022,r));
        c=tint(c,eye,bell(d-.192,.006)*bell(y-.001,.007));
        c=tint(c,brow,.92*ramp(.63,1,v)+.42*ramp(-.68,-1,v));
        return [s*d,y,depth(d,y)+.004,c];
      })));
      const ridge=distant?[.086,.113,.17,.223,.308,.376]:[.076,.092,.116,.153,.183,.217,.253,.288,.326,.357,.388];
      g.patch((distant?[-1,1]:[-1,-.5,.48,1]).map(v=>reverse(ridge).map(d=>{
        const crown=(visitor?.106:.073)+.022*bell(d-.253,.112)-(visitor?0:.016)*bell(d-.093,.065);
        const radius=.003+.022*ramp(.074,.106,d)*ramp(.391,.234,d);
        const y=crown+radius*v;
        return [s*d,y,depth(d,y)+(distant?.014:.008),tint(brow,hair,.45*(1-v))];
      })));
    }
  }
  function head(g,distant) {
    const {loft,ball,box,strap,tube}=g;
    sculpt(g,distant);
    for(const s of side) {
      ball([s*.539,-.097,-.01],.176,.355,.205,skin,12,[0,0,-s*.14]);
      ball([s*.593,-.097,.048],.075,.196,.136,tan,9,[0,0,-s*.16]);
      ball([s*.523,.109,.144],.093,.355,.156,hair,9);
      // Over-ear sports headset and an adjustable headband.
      ball([s*.591,-.043,-.079],.215,.51,.396,heel,14);
      ball([s*.658,-.018,-.093],.172,.433,.356,shell,12);
      tube([s*.733,-.006,-.093],.042,.134,plate,.064,14,[PI*.5]);
      tube([s*.745,-.006,-.093],.044,.052,jersey,0,12,[PI*.5]);
      strap([s*.683,.09,-.085],[s*.541,.514,-.176],.072,.126,strapColor);
      strap([s*.541,.514,-.176],[s*.287,.741,-.187],.058,.128,plate);

    }
    strap([.671,-.062,-.041],[.595,-.32,.406],.031,.032,plate,.004);
    strap([.592,-.32,.406],[.262,-.365,.681],.032,.032,buckle,.006);
    ball([.224,-.369,.683],.159,.083,.082,heel,10,[.48,0,-.062]);
    // Hair under a fitted cap. Open face, with a short curved peak.
    loft([0,0,-.073],[[-.441,.295,.334,0,-.205],[-.305,.478,.405,0,-.224],
      [.018,.564,.475,0,-.171],[.286,.574,.609,0,-.021],[.47,.542,.61],[.664,.36,.372],[.748,.01]],hair,20);
    loft([0,0,-.055],[[.205,.546,.621],[.242,.61,.716],[.45,.584,.701],[.627,.506,.611],
      [.784,.331,.431],[.832,.068,.096],[.836,.001]],jacket,24);
    loft([0,0,-.055],[[.196,.59,.688],[.223,.615,.718],[.282,.61,.716]],plate,24);
    ball([0,.243,.604],1.192,.082,.948,strapColor,22,[0,-.132]);
    ball([0,.281,.598],1.188,.057,.933,cloth,19,[0,-.132]);
    box([0,.481,.628],.328,.209,.039,plate,.025,[0,.26]);
    for (const x of [-.077,.033]) box([x,.469,.654],.057,.118,.021,jersey,.004,[0,.26,-.423]);
    ball([0,.827,-.042],.155,.084,.161,shell,10);
  }
  function human(distant=false) {
    const g=mesh(distant),{loft,use,strap,box,ball,tube}=g;
    use(0);
    loft(ZERO,[[-.68,.426,.34],[-.496,.924,.609],[-.21,1.061,.651],[.031,1.027,.672],
      [.36,.98,.668],[.57,.917,.639]],pants,18);
    loft(ZERO,[[.051,1.043,.681],[.084,1.074,.705],[.361,1.044,.716],[.392,1.01,.679]],strapColor,20);
    box([0,.217,.69],.428,.267,.114,buckle,.04);
    box([0,.217,.746],.306,.186,.058,plate,.025);
    for (const s of side) {
      box([s*.563,.229,.595],.22,.341,.128,cloth,.016,[s*.403]);
      box([s*1.041,-.031,-.055],.289,.716,.454,plate,.037,[0,.081,-s*.104]);
      box([s*1.1,.23,-.057],.259,.186,.448,cloth,.019);
      box([s*.418,.029,-.706],.665,.591,.255,web,.035,[-s*.178]);
      box([s*.424,.192,-.82],.668,.207,.164,strapColor,.028,[-s*.18]);
    }
    use(1);
    loft(ZERO,[[.254,.863,.58],[.369,.976,.666],[.595,.977,.689],[.695,1.012,.698],
      [.886,.944,.635],[1.257,.976,.67],[1.72,1.071,.687],[2.111,1.184,.747],
      [2.423,1.292,.805],[2.795,1.336,.766],[3.031,1.295,.689],[3.2,1.138,.563],
      [3.364,.649,.452],[3.456,.381,.396]],jacket,20);
    loft([0,0,.063],[[3.113,.491,.455],[3.382,.378,.4],[3.704,.348,.36,0,.042],
      [4.129,.416,.398,0,.111]],skin,16);
    loft(ZERO,[[3.11,.593,.602],[3.26,.607,.57],[3.502,.52,.532],[3.559,.48,.491]],plate,20);
    // A close-fitting plate carrier. The armbands, yoke and wide back patch
    // retain their player colour at the much smaller distances on a phone.
    loft(ZERO,[[.641,1.037,.682],[.724,1.074,.739],[1.104,1.09,.716],
      [1.828,1.172,.776],[2.547,1.326,.843],[2.893,1.321,.75],[3.128,1.207,.657]],cloth,20);
    for(const s of side) {
      strap([s*.726,3.283,.363],[s*.731,2.444,.765],.414,.176,strapColor);
      strap([s*.726,3.283,.312],[s*.731,2.674,-.732],.463,.172,strapColor);
      strap([s*.752,3.248,.6],[s*.754,2.698,.769],.293,.101,jersey);
      box([s*.732,2.635,.806],.383,.188,.104,buckle,.022);
      box([s*.732,2.635,.848],.281,.086,.078,plate,.016);
      box([s*.902,1.325,.587],.488,.961,.296,web,.073,[s*.615]);
      box([s*.879,1.624,.648],.508,.291,.322,strapColor,.036,[s*.615]);
      for (let k=0;k<3;k++) box([s*1.04,1.306+k*.439,-.226],.229,.202,.721,seam,.016,[-s*.472]);
    }
    box([0,2.363,.78],1.24,.487,.157,plate,.037);
    box([0,2.365,.864],1.094,.306,.036,jersey,.013);
    for(const t of [-1,0,1]) {
      box([t*.415,1.394,.784],.392,.896,.269,web,.036);
      box([t*.415,1.672,.884],.415,.335,.178,strapColor,.027);
      box([t*.415,1.502,.951],.152,.314,.047,cloth,.019);
      tube([t*.415,1.413,.961],.044,.044,buckle,0,10);
    }
    box([0,1.975,-.769],1.693,2.066,.404,strapColor,.132);
    box([0,2.181,-.977],1.512,1.392,.236,shell,.094);
    box([0,2.35,-1.11],1.403,.817,.083,jersey,.04);
    for(const x of [-.327,0,.327]) box([x,2.354,-1.164],.164,.528,.041,plate,.011,[0,0,-.43]);
    for (let k=0;k<3;k++) {
      box([0,1.12+k*.219,-1.027],1.431,.133,.11,web,.014);
      for(const x of [-.47,0,.47]) box([x,1.12+k*.219,-1.09],.112,.125,.039,seam,.01);
    }
    box([-.888,2.166,-.719],.302,.778,.446,plate,.051);
    tube([-.908,2.823,-.773],.729,.031,heel,0,9,[0,PI*.5]);
    use(2);head(g,distant);
    for (const s of side) {
      use(s<0?3:5);
      loft(ZERO,[[-1.995,.281,.294],[-1.819,.33,.318],[-1.637,.372,.356],
        [-1.36,.422,.408],[-.943,.463,.462],[-.628,.47,.528],[-.249,.481,.529],
        [.015,.444,.456],[.245,.302,.299],[.336,.031]],jacket,14);
      loft(ZERO,[[-1.149,.469,.481],[-1.07,.496,.514],[-.442,.501,.564],[-.34,.487,.546]],jersey,16);
      loft(ZERO,[[-1.08,.481,.501],[-1.014,.499,.523]],mark,16);
      loft(ZERO,[[-1.566,.416,.405],[-1.43,.451,.448],[-1.31,.44,.436]],strapColor,14);
      box([s*.451,-.683,0],.145,.488,.462,plate,.054,[0,0,s*.036]);
      for (const t of [-1,1]) box([s*.53,-.682,t*.078],.027,.272,.059,trim,.008,[0,-.446]);
      use(s<0?4:6);
      forearm(g,false);
      const k=s<0?7:10;
      use(k);
      loft(ZERO,[[-2.694,.383,.399],[-2.468,.449,.462],[-2.283,.451,.49],
        [-2.176,.479,.521],[-1.89,.486,.501],[-1.341,.526,.578],[-.97,.562,.619],
        [-.47,.594,.635],[0,.547,.629],[.356,.466,.509],[.435,.06]],pants,16);
      box([s*.476,-1.35,.041],.276,.873,.724,cloth,.082,[0,.037,s*.061]);
      box([s*.519,-1.119,.046],.282,.323,.77,web,.051);
      strap([s*.352,-1.224,.459],[s*.328,-2.066,.399],.078,.058,strapColor);
      loft(ZERO,[[-2.378,.461,.492],[-2.174,.498,.541]],strapColor,14);
      use(k+1);
      loft(ZERO,[[-2.612,.278,.313],[-2.202,.342,.346],[-1.875,.332,.346],[-1.794,.389,.41],
        [-1.628,.356,.371],[-1.153,.41,.459,0,-.057],[-.788,.436,.513,0,-.089],
        [-.356,.389,.43],[-.126,.431,.441],[.121,.442,.44],[.316,.238]],pants,14);
      loft(ZERO,[[-.729,.438,.493,0,-.042],[-.598,.439,.498,0,-.042]],strapColor,14);
      ball([0,-.129,.351],.776,1.139,.411,plate,14,[0,.115]);
      box([0,-.167,.536],.403,.389,.083,shell,.044);
      loft(ZERO,[[-2.454,.366,.366],[-2.398,.372,.369],[-1.889,.404,.437],[-1.826,.385,.412]],strapColor,12);
      use(k+2);
      loft(ZERO,[[-.55,.404,.733,0,.252],[-.475,.461,.856,0,.293],[-.346,.458,.816,0,.277],
        [-.142,.43,.738,0,.208],[.006,.397,.566,0,.093],[.206,.375,.421],[.413,.364,.39]],shell,16);
      loft(ZERO,[[-.601,.417,.807,0,.293],[-.564,.467,.877,0,.303],[-.429,.463,.87,0,.301],
        [-.38,.444,.84,0,.286]],heel,16);
      for(let j=0;j<4;j++)
        box([0,.135-.091*j,.38+.132*j],.606,.068,.105,strapColor,.014,[0,-.521,j%2?.09:-.09]);
    }
    return g;
  }
  function forearm(g,close) {
    const {loft,box}=g;
    loft(ZERO,[[-1.696,.254,.25],[-1.506,.264,.25],[-1.362,.277,.268],[-1.225,.303,.302],
      [-1.074,.306,.329],[-.913,.347,.372],[-.831,.349,.377],[-.483,.401,.426],
      [-.344,.388,.425],[-.091,.333,.373],[.195,.274,.292],[.281,.02]],jacket,close?24:12);
    for(let j=0;j<4;j++) {
      const r=.312+.032*j,y=-1.151+.196*j;
      loft(ZERO,[[y-.052,r-.022,r-.004],[y,r+.019,r+.043],[y+.048,r+.009,r+.022]],j%2?cloth:light,close?20:10,[0,(j%2?.066:-.043)]);
    }
    loft(ZERO,[[-1.658,.277,.275],[-1.611,.307,.298],[-1.333,.318,.304],[-1.32,.301,.294]],strapColor,14);
    loft(ZERO,[[-1.424,.323,.313],[-1.359,.324,.313]],mark,14);
    if (close) {
      for(const s of side) for(let j=0;j<9;j++) box([s*.234,-1.579+.026*j,.189],.028,.012,.028,stitch,.003);
    }
  }

  function hands(close,distant=false) {
    const g=mesh(distant),{loft,use,box,ball,strap}=g;
    const fingers=(x,y,z,dx,dy,dz,r,c,ang)=>{
      // Round the knuckles without treating all the fingers as one block.
      ball([x,y,z],dx,dy,dz,c,close?14:7,ang);
      if (close) ball([x,y+r*.184,z],dx*.79,dy*.79,dz*.95,cloth,11,ang);
    };
    use(0);
    ball([.136,-.534,-.168],.412,.557,.62,strapColor,18,[-.31,-.174,-.114]);
    box([.322,-.498,-.195],.085,.35,.334,plate,.042,[0,-.04,-.104]);
    for (let j=0;j<3;j++) {
      const y=-.554-.116*j;
      fingers(.127,y,.07,.198,.139,.332,0,strapColor,[-.18]);
      fingers(.026,y,.162,.325,.132,.143,.079,leatherTone,[0,0,-.085]);
      ball([.197,y,.054],.1,.117,.137,cloth,8);
    }
    fingers(.142,-.374,.15,.146,.112,.386,.05,strapColor,[-.146]);
    fingers(.041,-.363,.273,.243,.117,.116,.044,leatherTone);
    fingers(-.072,-.396,-.201,.218,.18,.534,.02,cloth,[-.49,.179]);
    use(1);
    ball([-.164,-.298,-.066],.491,.367,.688,strapColor,16,[.19,.259,.237]);
    box([-.339,-.276,-.138],.15,.331,.443,plate,.056,[.244,.12,.379]);
    for(let j=0;j<4;j++) {
      const z=.254-j*.143;
      const x=.036-.029*j;
      fingers(x,-.286,z,.445-.015*j,.172,.163,.04,leatherTone,[0,-.05,.091]);
      // The supporting fingers uncurl together at release. In first person
      // two extra sleeve bones sit between the palm and the knuckles.
      use(close?4:2);
      fingers(x+.18,-.151,z,.158,.347-.012*j,.149,.05,strapColor,[0,0,.091]);
      fingers(x+.169,.009,z,.144,.17,.137,.07,cloth,[0,0,.362]);
      use(1);
      box([-.268,-.315,z-.051],.167,.117,.114,cloth,.044,[0,.07,.278]);
    }
    fingers(-.282,-.11,-.119,.206,.285,.372,.04,strapColor,[0,-.022,.29]);
    fingers(-.278,.024,.078,.178,.208,.439,.03,cloth,[.112,.263]);
    ball([-.32,.052,.192],.103,.136,.18,strapColor,12,[.112,.242]);
    if (close) {
      for(let i=2;i<=3;i++) {use(i);forearm(g,true);}
    }
    return g;
  }
  const leatherTone=paint('493e34',5);
  // Empty hands hang thumb-forward, with the fingers curling towards the
  // thigh. The wrist is the origin of each glove, not a point on a grip.
  function relaxedHands(g=mesh(),bare=false) {
    const {loft,use,box}=g;
    for (const s of side) {
      use((bare?13:0)+(s<0?0:1));
      loft(ZERO,[[-.586,.025,.253],[-.516,.137,.299],[-.392,.17,.308],
        [-.212,.179,.277],[-.062,.195,.235],[.086,.193,.208]],bare?skin:strapColor,12);
      if(!bare)box([s*.157,-.298,-.029],.066,.226,.36,plate,.028);
      for(let j=0;j<4;j++) {
        const z=.207-.139*j,h=[.469,.516,.478,.369][j],r=.078-.003*j;
        const curl=-s*(.128+.024*j);
        loft([0,-.468,z],[[-h,.014,.015,curl],[-h+.052,.069,r*.86,curl*.88],
          [-h*.58,.075,r*.93,curl*.32],[-h*.24,.085,r,curl*.06],[.046,.082,r]],bare?skin:cloth,8);
      }
      loft(ZERO,[[-.622,.018,.022,-s*.161,.308],[-.565,.074,.082,-s*.166,.298],
        [-.407,.101,.115,-s*.157,.254],[-.253,.114,.139,-s*.113,.181],
        [-.127,.058,.087,-s*.072,.124]],bare?skin:leatherTone,9);
    }
    return g;
  }
  // Free-roam visitors share the walking skeleton. Include bare hands on
  // bones 13 and 14 so a whole visitor takes just one indexed draw.
  function student(ponytail) {
    const g=mesh(),{loft,use,strap,box,ball}=g;
    const denim=paint('35455c'),sole=paint('e3decf'),trim=paint('c5ced7',4);
    use(0);
    loft(ZERO,[[-.68,.52,.38],[-.42,.97,.59],[-.15,1.04,.65],[.52,.87,.535]],denim,16);
    use(1);
    loft(ZERO,[[.024,1.08,.687],[.37,1.07,.69],[.5,1.12,.716],[1.47,1.08,.676],
      [2.5,1.244,.742],[2.93,1.34,.706],[3.16,1.18,.587],[3.35,.536,.443]],jersey,18);
    loft(ZERO,[[-.102,1.089,.719],[.012,1.114,.732],[.31,1.115,.715]],trim,18);
    loft(ZERO,[[3.297,.38,.36],[3.64,.35,.362,0,.09],[4.1,.416,.414,0,.113]],skin,14);
    loft(ZERO,[[3.13,.866,.564],[3.36,.922,.641],[3.505,.694,.539],[3.517,.39,.371]],trim,18);
    box([0,1.16,.674],1.036,.652,.064,trim,.024);
    for(const s of side) {
      strap([s*.19,3.367,.623],[s*.217,2.72,.768],.036,.037,sole);
      strap([s*.217,2.72,.768],[s*.147,2.32-.095*s,.743],.036,.037,sole);
      ball([s*.147,2.32-.095*s,.743],.06,.115,.06,seam,8);
    }
    // A canvas backpack with a separate front pocket and two shoulder straps.
    loft([0,0,-.86],[[.434,.47,.178],[.6,1.011,.427],[2.628,1.017,.464],
      [2.995,.815,.414],[3.136,.18,.118]],jacket,14);
    box([0,1.252,-1.273],1.664,1.156,.325,light,.158);
    box([0,1.628,-1.445],1.452,.059,.039,seam,.015);
    box([0,2.46,-1.334],.526,.271,.04,trim,.016);
    use(2);
    sculpt(g,false,true);
    loft([0,0,-.097],[[-.465,.356,.298,0,-.266],[-.302,.493,.417,0,-.21],
      [.069,.586,.465,0,-.193],[.307,.605,.755],[.586,.575,.736],
      [.791,.368,.524],[.879,.016]],hair,32,undefined,([x,y,z],a,k)=>
      [x,y+(k===3?(ponytail?.068:.023)*Math.cos(3*a)-.052*Math.sin(a):0),z]);
    if(ponytail) {
      ball([0,.047,-.765],.59,.552,.537,hair);
      loft([0,0,-.885],[[-1.38,.043,.054],[-.978,.265,.215],[-.52,.32,.271],
        [-.158,.224,.19],[.087,.197,.257]],hair,14,[0,-.251]);
      loft([0,0,-.886],[[-.159,.243,.247],[-.066,.23,.247]],jersey,12);
    } else {
      ball([.098,.577,.388],.973,.541,.628,hair,16,[0,-.253,-.32]);
    }
    for(const s of side) {
      use(2);
      ball([s*.543,-.086,.01],.173,.33,.194,skin,10);
      ball([s*.537,.054,.136],.109,.386,.248,hair,10);
      use(1);
      strap([s*.79,3.355,.36],[s*.69,2.917,.653],.283,.111,strapColor);
      strap([s*.69,2.917,.653],[s*.738,1.578,.639],.253,.109,strapColor);
      strap([s*.79,3.355,.36],[s*.816,2.815,-.778],.282,.12,strapColor);
      strap([s*.738,1.578,.639],[s*1.07,.891,-.067],.242,.109,strapColor);
      use(s<0?3:5);
      loft(ZERO,[[-2.04,.33,.338],[-1.31,.39,.408],[-.45,.458,.492],
        [.048,.41,.466],[.236,.288,.293],[.32,.055,.061]],jersey,12);
      use(s<0?4:6);
      loft(ZERO,[[-1.596,.261,.24],[-1.29,.292,.287],[-.607,.387,.357],
        [-.117,.37,.364],[.188,.206,.211]],jersey,12);
      loft(ZERO,[[-1.694,.247,.26],[-1.483,.281,.273]],trim,12);
      const k=s<0?7:10;
      use(k);
      loft(ZERO,[[-2.71,.398,.399],[-2.19,.446,.459],[-.658,.564,.606],
        [-.224,.583,.624],[.237,.499,.534]],denim,12);
      use(k+1);
      loft(ZERO,[[-2.297,.347,.372],[-1.519,.376,.426],[-.88,.416,.49,0,-.08],
        [-.18,.436,.439],[.203,.414,.42]],denim,12);
      use(k+2);
      loft(ZERO,[[-.591,.411,.81,0,.297],[-.427,.466,.87,0,.306]],sole,14);
      loft(ZERO,[[-.428,.466,.87,0,.306],[-.27,.453,.786,0,.245],
        [-.014,.391,.531,0,.128],[.299,.372,.388]],cloth,14);
      for(let k=0;k<3;k++)box([0,.101-.097*k,.396+.143*k],.446,.047,.08,sole,.012,[0,-.524]);
    }
    return relaxedHands(g,true);
  }
  return {human,hands,relaxedHands,student,tiedHair:new Set(['maya','nisha','tara'])};
})();

// First- and third-person rigs use the same action and magazine displacement.
// A separate view projection keeps the size of the weapon independent of a
// zooming world, while the line down the sight remains at screen centre.
const ArenaPose=(()=>{
  const {ZERO,RIGHT,UP,add,scale,sub,mix,point,vector,frame,pose,limb,mul,joint,PI}=ModelSpace;
  const supportSocket=[-.245,-.324,-.324];
  // Standalone mesh and atlas workers also load this file without the game.
  const stairHeight=typeof ArenaMotion==='undefined' ? 1.8 : ArenaMotion.STEP_DOWN;
  const saturate=n=>Math.min(1,Math.max(n,0));
  const ramp=(a,b,t)=>{
    const f=saturate((t-a)/(b-a));
    return f*f*(3-2*f);
  };
  function animate(p,fx,i) {
    const data=ArenaGame.WEAPONS[p.weapon];
    const u=p.reload ? 1-p.reload/data.reload : 0;
    const handling=ramp(0,.26,u)-ramp(.71,1,u);
    const spent=ramp(.17,.46,u)-ramp(.51,.77,u);
    const chamber=ramp(.76,.84,u)-ramp(.84,.932,u);
    const elapsed=Math.max(0,(fx.now-(fx.flashes[i] ?? -1200))*.001);
    const pulse=Math.exp(-elapsed*17);
    const pump=p.weapon===2 ? ramp(.112,.364,elapsed)-ramp(.408,.636,elapsed) : 0;
    const bolt=p.weapon===3 ? ramp(.122,.248,elapsed)-ramp(.366,.587,elapsed) : 0;
    const age=fx.throws?.[i]??600;
    const toss=ramp(0,158,age)-ramp(312,600,age);
    return {handling,spent,chamber,elapsed,pulse,pump,bolt,age,toss,dip:toss*(1-p.ads),
      shoulder:p.sprint?1:0,swap:Math.sin(p.equip/16*PI*.5),
      push:pump*.61+chamber*.26+bolt*.422+(p.weapon===4?.329:.176)*Math.sin(Math.PI*saturate(elapsed/.088)),
      handsOff:ramp(.063,.281,u)-ramp(.796,.986,u)};
  }
  function weaponPose(p,gun,motion,third=false,raise=0) {
    const {spent,pump,push,handsOff}=motion;
    const pistol=p.weapon===4,scatter=p.weapon===2;
    const eject=pose([-.196*spent,-1.29*spent,.287*spent],0,.111*spent,.171*spent);
    // Move the support grip slightly inward as the shoulders rise.
    // The viewmodel has its own authored forearm positions.
    const reach=third ? (scatter ? 2.024 : p.weapon===5 ? 1.56 : 1.41) : Infinity;
    const grip=Math.min(ArenaGear.designs[p.weapon].grip,reach-(p.weapon===3 ? .32 : .19)*raise);
    const handPitch=pistol ? -.546 : 0;
    const offHand=pose([pistol?-.118:0,pistol?-.323:0,grip-.61*pump],0,handPitch);
    const left=handsOff>0 ? pose([
      offHand[12]*(1-handsOff)-.178*handsOff-.196*spent,
      (pistol?-.323:0)*(1-handsOff)-handsOff*(pistol?.664:.622)-1.29*spent,
      offHand[14]*(1-handsOff)+(pistol?-.19:scatter?1.024:.688)*handsOff+.291*spent],
      -.03*handsOff,handPitch*(1-handsOff)-.474*handsOff,-.508*handsOff) : offHand;
    const hands=[gun,mul(gun,left)];
    const sockets=[point(hands[1],supportSocket),point(gun,[.169,-.578,-.323])];
    return {gun:[gun,mul(gun,pose([0,0,-push])),mul(gun,eject),gun,gun],hands,sockets};
  }
  function throwHand(rig,a,pitch,shoulder) {
    const amount=shoulder?a.toss:a.dip;
    if(!amount)return rig.hands[1];
    const release=ramp(105,229,a.age),follow=ramp(234,432,a.age);
    const arc=.25+.55*pitch;
    // The throwing hand winds up outside the cheek, extends along the
    // throw and drops before returning to the current grip or magazine.
    // Each third-person waypoint lies inside the shoulder's reach.
    const swing=shoulder
      ? add(shoulder,mix(mix([-.63,1.2,1.74],[.18,3.43*Math.sin(arc),3.43*Math.cos(arc)],release),
        [-.13,-.54,2.69],follow))
      : mix(mix([-1.88,-.67,2.43],[-1.29,-.59,3.47],release),[-1.39,-1.63,2.86],follow);
    const wrist=mix(rig.sockets[0],swing,amount);
    if(shoulder && a.age<158) {
      // Pass in front of the vest on the way up from a low reload. Without
      // this arc the wrist can approach the shoulder and flip the elbow.
      const [x,y]=sub(wrist,shoulder);
      const limit=Math.sqrt(Math.max(0,3.54**2-x*x-y*y));
      wrist[2]=Math.min(shoulder[2]+limit,wrist[2]+3.64*amount*(1-amount));
    }
    const glove=mul(rig.hands[1],pose(ZERO,.21*amount,
      (.88-1.16*release-.42*pitch)*amount,-.67*amount));
    const offset=sub(wrist,vector(glove,supportSocket));
    for(let k=0;k<3;k++)glove[12+k]=offset[k];
    rig.sockets[0]=wrist;
    rig.hands[1]=glove;
    const hinge=[.164,-.265,0],open=ramp(112,208,a.age)-ramp(280,467,a.age);
    return mul(glove,mul(pose(hinge,0,0,-.91*open*amount),frame(scale(hinge,-1))));
  }
  function first(p,fx,aspect) {
    if (fx.roam) return null;
    const a=animate(p,fx,fx.id),d=ArenaGear.designs[p.weapon],h=d.optic;
    const side=p.weapon===4,scope=p.weapon===3;
    const ads=p.ads,glass=d.glass,align=ramp(.18,.87,ads);
    // Anchor both ends of an iron sight to the camera ray. The camera
    // carries muzzle climb while the receiver still recoils into the
    // shoulder. Glass sights instead pivot about the eyepiece below.
    const amount=glass?ramp(.44,1,ads):0,u=(1-ads)*(1-align);
    const k=fx.kick*(1-(glass ? .916 : 1)*align),r=a.handling,e=a.swap;
    const recoilZ=glass?k:fx.kick*(1-.48*align);
    const step=fx.bob,low=(fx.land||0)*(1-align);
    const sway=Math.sin(fx.elapsed*.00276);
    const sprint=(fx.steps[fx.id]?.sprint||0)*(1-align);
    const z=side?2.476:scope?2.43:2.054;
    const x=((side?.779:1.041)+.046*step-.863*fx.swayX+.021*sway-.323*r-.128*sprint)*u;
    const y=-(side?.811:1.226)*u-h*(1-u)+.044*Math.abs(step)*u+.017*sway*u+
      1.05*fx.swayY*u+.119*r-.642*e+.077*k-.207*sprint-low*.79;
    const relief=(z+.47*ads)*(1-amount)+(glass?.eye||0)*amount;
    const origin=pose([x+.14*a.dip,y-.285*a.dip,relief-.188*recoilZ+.571*r+.232*e],
      u*(-.119-.062*r-.285*sprint-.301*fx.swayX),
      (.056+side*.035)*u+.091*k*(1-ads*.43)+.288*r-.385*e+.021*step*u-.127*a.dip,
      (-.042-.305*fx.swayX+.019*step+.421*r+.182*sprint)*u+.024*k-.106*a.dip);
    if (amount) {
      // Recoil pivots at the eyepiece. Preserve the bolt and muzzle
      // animation without moving the reticle or changing eye relief.
      const rear=point(origin,[0,h,glass.rear]);
      origin[12]-=rear[0]*amount;
      origin[13]-=rear[1]*amount;
      origin[14]+=(relief+glass.rear-rear[2])*amount;
    }
    const rig=weaponPose(p,origin,a);
    const fingers=throwHand(rig,a,0);
    // Shoulders stay behind the near plane while the wrists remain in the
    // glove cuffs. Scale view-space arms to preserve framing on narrow phones.
    const palm=rig.sockets[1],support=rig.sockets[0];
    const leftEnd=[-.642*aspect-.497,-2.093-low,.06],rightEnd=[.698*aspect+.531,-1.913,-.112];
    rig.hands.push(limb(leftEnd,support,1.696),limb(rightEnd,palm,1.696),fingers);
    rig.tip=point(origin,[0,.019,d.barrel]);
    const scale=amount ? 1.415*(1-amount)+amount*2*glass.radius*(glass.eye+glass.rear)/glass.bore : 1.415;
    rig.focal=[scale/Math.max(1,aspect),scale*Math.min(1,aspect)];
    if (amount) {
      const q=point(origin,[0,h,glass.rear]),f=.5*scale/q[2];
      rig.optic={amount,x:q[0]*f,y:-q[1]*f,radius:glass.bore*f,
        square:!!glass.square,peripheral:1};
    }
    return rig;
  }
  function optic(p,fx,aspect) {
    if(fx.roam || !ArenaGear.designs[p.weapon]?.glass || !(p.ads>.44) || p.respawn ||
       (fx.third && fx.view.distance>6))return null;
    const rig=first(p,fx,aspect);
    // Both renderers use the same projection of the actual rear bore.
    return {...rig.optic,rig};
  }
  // Distance between successive foot contacts, in plan units. The sound
  // clock and the planted boot must use the same length, including partial
  // joystick input. A side shuffle covers less ground than a running step.
  function stride({vx=0,vz=0,yaw=0}) {
    const speed=Math.hypot(vx,vz);
    const length=speed<14 ? 2.8+3.9*speed/14 : speed<28 ? 6.7+2.9*(speed-14)/14 :
      9.6+2.1*saturate((speed-28)/18);
    const lateral=(vx*Math.cos(yaw)+vz*Math.sin(yaw))/Math.max(1,speed);
    return length*(1-.24*lateral*lateral);
  }
  // Allow a small look around over planted feet. For a larger turn, step
  // the leading boot round, then the trailing one. All angles are relative
  // to the sight line so looking across +/- pi never spins the legs.
  function pivotFeet(s,yaw,dt,resting) {
    const delta=(s.lastYaw??yaw)-yaw;
    const turn=delta-2*PI*Math.round(delta/(2*PI));
    s.lastYaw=yaw;
    if(!resting) {
      if(s.pivot) {
        const keep=Math.exp(-dt/47),q=s.pivot;
        q.left*=keep;q.right*=keep;q.lift*=keep;
        if(Math.max(Math.abs(q.left),Math.abs(q.right),q.lift)<.001)s.pivot=null;
      }
      return;
    }
    if(!s.pivot && !turn)return;
    const q=s.pivot??={left:0,right:0,foot:null,lift:0};
    // Cap the twist during a rapid flick or a large network correction.
    q.left=Math.max(-.61,Math.min(.61,q.left+turn));
    q.right=Math.max(-.61,Math.min(.61,q.right+turn));
    // Use remaining milliseconds for both the easing and the hand-off.
    // The trailing boot gets any time left in the frame after touchdown.
    const duration=170;
    while(dt>0) {
      if(!q.foot) {
        const left=Math.abs(q.left),right=Math.abs(q.right);
        if(Math.max(left,right)<.39)return;
        q.foot=(left===right?q.left>0:left>right)?'left':'right';
        q.remaining=duration;
      }
      const elapsed=Math.min(dt,q.remaining),before=ramp(0,duration,q.remaining);
      q.remaining-=elapsed;
      dt-=elapsed;
      q[q.foot]*=ramp(0,duration,q.remaining)/before;
      q.lift=.33*Math.sin(PI*q.remaining/duration)**2;
      if(!q.remaining)q.foot=null;
    }
  }
  // Advance once per displayed frame. Shadows, optics and the main view
  // must be able to sample the same pose without advancing any filters.
  function updateGait(s,p,dt) {
    const rate=1-Math.exp(-dt/44);
    const vx=p.vx||0,vz=p.vz||0,travel=Math.hypot(vx,vz),speed=Math.max(5,travel);
    const x=vx/speed,z=vz/speed;
    s.dirX=(s.dirX??x)*(1-rate)+rate*x;
    s.dirZ=(s.dirZ??z)*(1-rate)+rate*z;
    const tuck=p.grounded?0:1-.84*saturate(Math.abs(p.vy||0)/27)**2;
    s.air=(s.air??tuck)*(1-rate)+rate*tuck;
    s.load=(s.load||0)*(1-rate)+(s.land||0)*rate;
    // Carry the recovering leg through take-off. Keep the same lead until
    // both boots have settled so a mid-air direction change can't swap it.
    if(p.grounded && s.air<.02)s.lead=Math.floor((s.total||0)+.5)%2?1:-1;
    pivotFeet(s,p.yaw||0,dt,p.grounded && travel<.6 && !p.slide);
    if(p.npc)s.speaking=(s.speaking||0)+(Number(!!p.talking)-(s.speaking||0))*(1-Math.exp(-dt/137));
  }
  function freeArms(bones,travel,walk,run,crouch,slide,flight,breath,sideStep,jumpLead,gesture) {
    const hands=[];
    for (const s of [-1,1]) {
      // Swing opposite the planted leg. The forearm folds on the forward
      // stride and the elbows move out for balance during a jump or slide.
      const swing=s*travel,lead=Math.max(0,swing),lift=Math.max(0,s*gesture);
      const shoulder=point(bones[1],[1.284*s,2.965,.014]);
      const angle=-.146+breath-.062*walk-.195*run+swing*(.48+.42*run)
        +.087*crouch+(.57*s-.394)*slide-(.39*s*jumpLead+.052)*flight+.46*lift;
      const flex=.335+.139*walk+.706*run+swing*(.127+.196*run)
        +.552*crouch+(.312*s-.135)*slide+.425*flight+1.31*lift;
      const spread=.229+.284*crouch+.076*slide+.34*flight+(.114+.294*crouch)*sideStep;
      const upper=pose(shoulder,0,angle,s*spread);
      const elbow=point(upper,[0,-1.91,0]);
      const lower=pose(elbow,-s*.34*lift,angle+flex,-s*(.024+lead*(.173+.269*run)-.183*flight-.093*sideStep-.072*crouch));
      bones.push(upper,lower);
      hands.push(mul(lower,pose([0,-1.673,0],s*(-.12+.76*lift),-.085,-.034*s)));
    }
    return {hands,gun:[]};
  }
  function character(p,fx,i) {
    const gait=fx.steps[i];
    const roam=fx.roam,ads=roam?0:p.ads;
    const fall=gait?.load??gait?.land??0;
    const crouch=p.crouch;
    const step=gait?.total||0;
    const speed=gait?.weight||0;
    // Releasing crouch can cancel a slide in one tick. Follow the animated
    // recovery so the trailing hand returns with the rest of the body.
    const sliding=saturate((p.slide||0)/6);
    const slide=Math.min(crouch,gait?.glide??sliding);
    const pace=step*PI;
    const drift=(gait?.sprint||0)*(1-ads);
    // Fold the legs through the apex and reach back down before landing.
    const vertical=Math.abs(p.vy||0)/27;
    const air=gait?.air??(p.grounded?0:1-.84*saturate(vertical)**2);
    const jumpLead=gait?.lead??-1,pivot=gait?.pivot;
    const walk=speed*(1-air)*(1-slide);
    const t=.017*Math.sin(.00267*fx.elapsed+i);
    const visitor=roam && p.npc;
    const speaking=visitor ? (gait?.speaking??Number(!!p.talking))*(1-walk)*(1-air) : 0;
    const phrase=fx.elapsed*.0044+i*2.4;
    const nod=visitor ? .026*Math.sin(phrase*.41)+.075*speaking*Math.sin(phrase*1.94) : 0;
    const angle=p.yaw,si=Math.sin(angle),co=Math.cos(angle);
    const ground=p.y-10+crouch*3.25;
    const root=frame([p.x,ground,p.z],[co,0,si],UP,[si,0,-co]);
    const vx=p.vx||0,vz=p.vz||0,v=Math.max(5,Math.hypot(vx,vz));
    const x=gait?.dirX??vx/v,z=gait?.dirZ??vz/v;
    const lateral=x*co+z*si,forward=x*si-z*co;
    // Weight shifts onto the supporting leg just after the heel strike.
    // The shoulders oppose pelvic rotation and lead the recovering hand.
    const support=-Math.sin(pace-.22*PI)*walk;
    const stomp=Math.cos(2*(pace-.17*PI));
    const travel=Math.sin(pace+.59)*walk*forward;
    const base=[0,0,0];
    const swivel=Math.sin(p.pitch),upper=Math.max(0,swivel),down=Math.min(0,swivel)**2;
    // Lift the shoulders before the sight reaches the eye. At steep angles
    // this lets the supporting elbow bend while the scope clears the chin.
    const raise=upper*(1-(1-ads)**3);
    const lean=Math.max(-.342,-.126-.147*crouch-.121*drift+.146*p.pitch+.441*slide*(1-ads*down));
    const spine=roam
      ? pose(base,-.173*travel-.157*slide,-.039-.211*crouch-.137*drift-.055*forward*walk+
          .074*p.pitch+.377*slide+.43*t,.041*support-.056*slide-.066*lateral*walk)
      : pose(base,.31-.092*travel,lean+.145*raise-.095*ads*down,
          .027*support-.225*raise*upper-.037*lateral*walk);
    // The simulation locates the eyes, while the animation starts at the
    // pelvis. Solve the pelvis around the eye line before solving knees and
    // elbows. A crouch or sprint must not put a visible face outside its hit
    // region, and planted ankles must remain fixed against the ground.
    const center=roam ? add(point(spine,[0,3.779,.135]),[0,.649-t,.032]) :
      add(point(spine,[-.038,3.779,.135]),[-.077,.649+.15*down*ads,.032]);
    const dip=walk*((.084+.042*drift)*(1-stomp)+.105*down*(1-crouch));
    const target=[.074*support,p.y-ground-.079-dip-.334*fall-.064*air,
      .115+.084*crouch-.133*slide];
    for (let k=0;k<3;k++) {
      base[k]+=target[k]-center[k];
      spine[12+k]=base[k];
    }
    const cheek=[.17*ads-.25*raise,-.14*ads-.16*raise,(-.24+.64*down)*ads];
    const head=roam ? pose(target,visitor ? .114*Math.sin(phrase*.57)*(1-speaking) : 0,
      p.pitch*.756-.03+t*.5+nod) :
      pose(add(target,cheek),.084,p.pitch*(.756+(.2-.23*down)*ads)-.052,-.14*ads);
    const twist=pivot ? .36*(pivot.left+pivot.right) : 0;
    const hips=pose(base,(roam?0:-.146)+.197*travel+.186*lateral*walk+twist,.024,.056*support);
    const bones=[hips,spine,head];
    let rig;
    if (roam) {
      const gesture=speaking ? (i%2?1:-1)*speaking*(.74+.19*Math.sin(phrase)+.07*Math.sin(phrase*2.72)) : 0;
      rig=freeArms(bones,travel,walk,drift*walk,crouch,slide,air,t,Math.abs(lateral)*walk,jumpLead,gesture);
    } else {
      const a=animate(p,fx,i);
      const pistol=p.weapon===4,scope=p.weapon===3;
      const eyeRelief=scope ? .69 : p.weapon===5 ? .125 : 0;
      const extension=pistol ? 1.34*Math.cos(p.pitch) : p.weapon===2 ? 0 : .4*upper;
      const gunPos=add(target,[.8+.49*swivel*swivel,
        -1.218+t+swivel*(pistol?1.54:.96)-.32*upper*upper,
        1.195+eyeRelief+.26*a.handling+extension]);
      gunPos[1]+=.129*a.pulse-.313*drift-.45*a.swap-.216*a.dip;
      gunPos[2]-=.084*a.pulse;
      const pivot=pose(gunPos,-.038-.253*drift-.077*a.handling,
        p.pitch+.046*a.pulse+.202*a.handling-.149*drift-.342*a.swap,-.021+.416*a.handling+.12*ads);
      if (ads>0) {
        // Position the receiver from the right iris in the gun's own axes.
        // Looking down needs more space for the stock in front of the vest.
        const eye=point(head,[.204,-.007,.595]);
        const optic=Math.max(ArenaGear.designs[p.weapon].optic,pistol?0:.525);
        const depth=pistol ? 2.27 : 1.03+eyeRelief+1.04*Math.max(-p.pitch,0);
        const aimed=add(eye,vector(pivot,[.05,-optic+t-.034+.105*down*down,depth]));
        for(let k=0;k<3;k++) pivot[12+k]+=(aimed[k]-pivot[12+k])*ads;
      }
      const shoulders=[-1,1].map(s=>point(spine,[1.284*s,2.965+.38*raise,.014+.21*raise]));
      rig=weaponPose(p,pivot,a,true,raise);
      // Move the grip as one piece, accounting for both wrists before solving either elbow.
      for (let j=0;j<2;j++) {
        const reach=sub(rig.sockets[j],shoulders[j]);
        const span=Math.hypot(...reach);
        if (span>3.54) {
          for(let k=0;k<3;k++) pivot[12+k]-=reach[k]*(1-3.54/span);
          rig=weaponPose(p,pivot,a,true,raise);
        }
      }
      if (!pistol) {
        // Seat the pad below the cheek and turn it out toward the shoulder.
        const stock=p.weapon===1 ? 1.69 : scope ? 2.44 : 2.16;
        const pad=mul(pose(ZERO,-.135,.265-.43*down*ads),frame(ZERO,RIGHT,UP,[0,0,(1.105+eyeRelief)/stock]));
        rig.gun[3]=mul(pivot,pad);
      }
      rig.hands.push(throwHand(rig,a,p.pitch,shoulders[0]));
      for (let j=0;j<2;j++) {
        const s=j?1:-1,shoulder=shoulders[j],wrist=rig.sockets[j];
        const lift=j?0:a.toss;
        const elbow=joint(shoulder,wrist,1.91,1.673,[s*.93-.51*lift,-1.28+.53*lift,-.373]);
        bones.push(limb(shoulder,elbow,1.91),limb(elbow,wrist,1.685));
      }
    }
    const length=stride(p);
    const drive=ramp(0,.22,speed)*(1-air)*(1-slide);
    const sideStep=lateral*lateral;
    const clearance=(1.53+.89*drift-.94*crouch)*(.99-.43*sideStep)*(.32+.68*ramp(.08,.93,speed));
    const stance=Math.min(1.08,(1.31+(3-.92*crouch)*(1-sideStep))/length);
    const lead=.46+.076*crouch*forward;
    const pull=(.173+.067*drift)*(1-.7*sideStep-.35*crouch*(1-sideStep)),reach=.114-.027*drift;
    const back=(lead-1)*stance-.5*pull,front=lead*stance+.5*reach;
    for(const s of [-1,1]) {
      // Each leg plants once per pair of steps. While bearing weight, the
      // boot cancels the body's forward travel one for one. The returning
      // leg advances only when it is airborne, easing through both ends.
      const beat=(step+(s<0?1.5:.5))%2;
      const swing=saturate((beat-stance)/(2-stance));
      const offset=beat<stance ? lead*stance-beat :
        beat<stance+pull ? back+.5*(stance+pull-beat)**2/pull :
        beat>2-reach ? front-.5*(beat-2+reach)**2/reach :
        back+(front-back)*ramp(stance+pull,2-reach,beat);
      const travel=length*drive*offset;
      const lift=ramp(0,.34,swing)*(1-ramp(.34,.97,swing))*drive*clearance;
      // Rock from the heel to the toe of the boot, using the actual sole
      // dimensions so the downhill end of the foot never enters the floor.
      const heel=1-ramp(0,stance*.24,beat)+ramp(1.56,1.95,beat);
      const toe=ramp(stance*(.56+.18*sideStep),stance+.16,beat)-ramp(stance+.16,1.56,beat);
      const pitch=(.144*heel-(.459+.228*drift)*toe)*(1-.59*crouch)*forward*drive+.17*air+.26*slide;
      const roll=.12*(heel-toe)*lateral*drive;
      const tilt=Math.sin(pitch),flat=Math.cos(pitch);
      // Maximise the vertical extent of the two elliptical sole rings.
      const right=Math.sin(roll)*flat,up=Math.cos(roll)*flat;
      const sole=Math.max(.601*up+Math.hypot(.417*right,.807*tilt)-.293*tilt,
        .564*up+Math.hypot(.467*right,.877*tilt)-.303*tilt);
      const hip=point(hips,[s*.54,-.068,.032]);
      const width=.872+.24*crouch+(.425-.22*crouch)*sideStep*drive+s*travel*lateral;
      const kneeLead=s*jumpLead;
      const ankle=[s*Math.max(.57,Math.min(2.04,width)),sole+lift+air*(.964+.322*kneeLead),
        -.506*s*(1-drive)*(1-air)-.38*s*sideStep*drive+(base[2]+crouch*(1.52-1.115*sideStep))*drive+
        travel*forward+.65*air*kneeLead+slide*(s===1?3.153:.617)];
      const foot=s<0?'left':'right',turn=pivot?.[foot]||0;
      let axis=RIGHT;
      if(turn) {
        const c=Math.cos(turn),sn=Math.sin(turn),x=ankle[0],z=ankle[2];
        ankle[0]=c*x+sn*z;
        ankle[2]=c*z-sn*x;
        axis=[c,0,-sn];
      }
      if(pivot?.foot===foot)ankle[1]+=pivot.lift;
      const dx=ankle[0]-hip[0],dy=ankle[1]-hip[1],dz=ankle[2]-hip[2];
      // Ease the last few centimetres of extension to avoid a knee snap
      // when the leading heel approaches its maximum reach.
      const radius=Math.sqrt(Math.max(.04,5.078**2-dy*dy)),footSpan=Math.hypot(dx,dz);
      if (footSpan>radius*.82) {
        const ratio=(radius-.18*radius/(1+(footSpan/radius-.82)/.18))/footSpan;
        ankle[0]=hip[0]+dx*ratio;
        ankle[2]=hip[2]+dz*ratio;
      }
      // Resolve each boot against its own stair tread. Do not snap to
      // another storey, extend a leg through a ledge, or change the root
      // used for aiming. A raised foot clears lower steps on its own.
      if(fx.floor && p.grounded && !slide) {
        const height=fx.floor([p.x+co*ankle[0]+si*ankle[2],p.z+si*ankle[0]-co*ankle[2]])-ground;
        if(height>0 && height<=stairHeight) {
          const rise=Math.max(0,hip[1]-sole-.94);
          ankle[1]=Math.max(ankle[1],sole+Math.min(height,rise));
        } else if(height<-.001 && height>=-stairHeight && lift<.85) {
          const gapSq=(ankle[0]-hip[0])**2+(ankle[2]-hip[2])**2;
          const lowest=hip[1]-Math.sqrt(Math.max(0,5.078**2-gapSq));
          ankle[1]=Math.max(lowest,ankle[1]+height*(1-lift/.85));
        }
      }
      const bend=(.138+.107*crouch)*s+(.394-.22*crouch)*lateral*drive;
      const knee=joint(hip,ankle,2.573,2.515,[axis[0]*bend-axis[2],-.053,axis[2]*bend+axis[0]]);
      bones.push(limb(hip,knee,2.573,axis),limb(knee,ankle,2.515,axis),
        pose(ankle,.146*s+.29*lateral*drive+turn,pitch,roll));
    }
    const global=m=>mul(root,m);
    return {body:bones.map(global),gun:rig.gun.map(global),hands:rig.hands.map(global),
      tip:roam?null:point(global(rig.gun[0]),[0,.019,ArenaGear.designs[p.weapon].barrel])};
  }
  return {first,character,animate,optic,stride,updateGait};
})();

// Create the rigs in parallel with downloading the map. Transfer typed buffers
// instead of copying triangle data or blocking the lobby during a cold start.
function buildArenaMeshes(roam=false,visitors=false) {
  function compact(m) {
    const Indices=m.vertices.length<65536*11?Uint16Array:Uint32Array;
    return {vertices:new Float32Array(m.vertices),indices:new Indices(m.indices)};
  }
  // An explorer needs one articulated body, its shadow LOD and two empty
  // hands. Skip building and transferring all weapon geometry in that mode.
  if (roam) {
    const meshes=[compact(ArenaPeople.human(false)),compact(ArenaPeople.human(true)),
      compact(ArenaPeople.relaxedHands())];
    if(visitors)for(const ponytail of [false,true])meshes.push(compact(ArenaPeople.student(ponytail)));
    return meshes;
  }
  const meshes=[compact(ArenaPeople.hands(true))];
  for (const distant of [false,true]) {
    meshes.push(compact(ArenaPeople.human(distant)),compact(ArenaPeople.hands(false,distant)));
    for(let i=0;i<ArenaGear.designs.length;i++)meshes.push(compact(ArenaGear.weapon(i,distant)));
  }
  meshes.push(compact(ArenaPeople.relaxedHands()));
  return meshes;
}
if(typeof WorkerGlobalScope!=='undefined' && self instanceof WorkerGlobalScope) {
  // An open pre-NPC tab can still request models.js?v=2 after a release.
  // Its explorer renderer recognizes exactly three meshes. Sending the two
  // visitor meshes makes it treat that array as an armed player instead.
  const version=new URL(self.location.href).searchParams.get('v');
  const buffers=buildArenaMeshes(self.name==='explorer',version==='3');
  self.postMessage(buffers,buffers.flatMap(m=>[m.vertices.buffer,m.indices.buffer]));
}

async function prepareArenaMeshes(roam=false) {
  let task,timer;
  try {
    task=new Worker('models.js?v=3',{name:roam?'explorer':'arena'});
    return await new Promise((resolve,reject)=>{
      task.onmessage=({data})=>{
        // A stale worker must never hand the renderer a different rig layout.
        // Let the bundled builder below supply the matching meshes instead.
        const expected=roam?5:2+2*(2+ArenaGear.designs.length);
        if(Array.isArray(data) && data.length===expected)resolve(data);
        else reject(Error('Incompatible character models'));
      };
      task.onerror=reject;
      timer=setTimeout(reject,18000);
    });
  } catch {
    return buildArenaMeshes(roam,true);
  } finally {
    task?.terminate();clearTimeout(timer);
  }
}

function createModels(gl,{program,resource,view,lighting,setLighting},meshes=buildArenaMeshes()) {
  const {hex,point,frame,pose,sub,scale,mix,add,unit,dot,mesh,paint,PI}=ModelSpace;
  function upload(data) {
    const vao=resource('VertexArray');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,resource('Buffer'));
    gl.bufferData(gl.ARRAY_BUFFER,data.vertices,gl.STATIC_DRAW);
    let off=0;
    for (const [loc,n] of [3,3,4,1].entries()) {
      gl.vertexAttribPointer(loc,n,gl.FLOAT,false,44,off*4);gl.enableVertexAttribArray(loc);
      off+=n;
    }
    const small=data.indices.BYTES_PER_ELEMENT===2;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,resource('Buffer'));
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,data.indices,gl.STATIC_DRAW);
    return {vao,elements:data.indices.length,type:small?gl.UNSIGNED_SHORT:gl.UNSIGNED_INT};
  }
  const actor=program(view+`
    layout(location=0) in vec3 pos;
    layout(location=1) in vec3 normal;
    layout(location=2) in vec4 pigment;
    layout(location=3) in float bone;
    uniform mat4 bones[24];
    uniform bool hand;
    uniform float speech;
    uniform vec2 hideParts;
    uniform vec3 team,skin;
    out vec3 point,relative,local,norm,base;
    flat out float surface;
    flat out float face;
    void main() {
      mat4 m=bones[int(bone)];
      vec3 vertex=pos;
      if(speech>0. && bone==2. && pigment.a==3.) {
        // Lower the chin and lower lip while the upper jaw stays still.
        vertex.y-=speech*(1.-smoothstep(-.48,-.389,pos.y))*smoothstep(.1,.44,pos.z);
      }
      point=(m*vec4(vertex,1.)).xyz;
      vec3 shape=normal;
      if (pigment.a==9.) {
        vec2 q=(pos.xy-vec2(0.,pigment.x))/pigment.y;
        shape=normalize(vec3(q*.37,normal.z));
      }
      norm=mat3(m)*shape;
      vec3 v=(point-eye)*basis;
      if (hand) {
        v=point;
        point=eye+basis*v;
        norm=basis*norm;
      }
      local=pos;
      base=pigment.rgb;
      surface=pigment.a;
      face=bone==2. && surface==3. ? 1. : 0.;
      if(surface==3.)base*=skin;
      if(surface==4.)base*=team;
      relative=point-eye;
      gl_Position=project(v);
      if(hand) gl_Position.z=v.z*1.002-.264;
      if (bone==hideParts.x || bone==hideParts.y) gl_Position=vec4(2.,2.,2.,1.);
    }`,lighting+`
    in vec3 point,relative,local,norm,base;
    flat in float surface;
    flat in float face;
    uniform vec2 finish;
    uniform bool hand;
    out vec4 pixel;
    float detail(vec2 p){return texture(grain,p/256.).r;}
    void main(){
      int m=int(surface);
      vec3 n=normalize(norm),v=-normalize(relative),L=normalize(sun);
      float nl=max(0.,dot(n,L)),nv=max(0.,dot(n,v));
      if(m==9) {
        vec2 q=(local.xy-vec2(0.,base.x))/base.y;
        float rim=smoothstep(.62,1.,length(q));
        vec3 reflection=reflect(-v,n);
        vec3 sky=reflected(point,reflection);
        vec3 tint=mix(vec3(.057,.236,.28),vec3(.149,.113,.34),base.z);
        float glint=pow(max(0.,dot(reflection,L)),340.)*exposureAt(point,n);
        vec3 lens=(sky*tint+vec3(.002,.008,.016))*(1.-.72*rim);
        lens+=vec3(.3,.51,.64)*glint+.028*rim*vec3(.22,.55,.72);
        pixel=vec4(fog(film(lens),length(relative),-v),1.);
        return;
      }
      float edge=pow(1.-nv,4.);
      vec3 R=reflect(-v,n);
      vec2 uv=local.zy+local.x*vec2(.461,.667);
      float fleck=detail(uv*156.)-.5;
      float scuff=detail(uv*vec2(47.,385.))-.5;
      float dirt=detail(uv*15.)-.5;
      float fiber=detail(uv*180.)*detail(uv.yx*197.)-.25;
      vec3 albedo=pow(max(base,vec3(.008)),vec3(2.12));
      float shine=.018,rough=.77,metal=0.,cloth=0.;
      if (m==0 || m==4 || m==5) {
        cloth=1.;
        albedo*=1.+.22*fleck+.147*dirt+.21*fiber;
        if(m==5){shine=.033;rough=.64;}
      } else if(m==1) {
        rough=.41+.123*fleck+.092*dirt;
        metal=.67;shine=.21;
        albedo*=1.+.14*fleck+.081*dirt+.131*scuff;
        albedo+=vec3(.078)*smoothstep(.426,.5,scuff)*smoothstep(.1,.41,dirt);
      } else if(m==2) {
        rough=.583;shine=.049;
        albedo*=1.+.22*fleck+.121*dirt;
      } else if(m==3) {
        nl=clamp((dot(n,L)+.25)/1.25,0.,1.);
        rough=.616;shine=.053;
        albedo*=1.+.079*fleck+.06*dirt;
        if(face>.5) {
          // The peak shades the eye sockets, even at low shadow resolution.
          float x=abs(local.x),y=local.y;
          float peak=smoothstep(-.25,.091,y)*smoothstep(.07,.44,local.z);
          nl*=1.-.72*peak;
          float socket=1.-smoothstep(.07,.24,length(vec2(x-.224,y*1.48)));
          albedo*=vec3(1.,.969,.955)*(1.-.22*socket-.1*peak);
          // Soft hair line across the jaw, kept clear of the lips.
          float jaw=1.-smoothstep(-.055,.058,y+.34+.135*cos(7.2*x));
          float lips=smoothstep(.105,.206,length(vec2(x,(y+.424)*1.82)));
          float whiskers=jaw*lips*finish.y*smoothstep(-.3,.09,local.z);
          albedo=mix(albedo,vec3(.021,.014,.012),clamp(whiskers*(.81+fleck*.49),0.,1.));
          shine*=1.-.5*whiskers;
        }
      } else if(m==6) {
        shine=.47;rough=.08;metal=.89;
      }
      float light=exposureAt(point,n);
      vec3 bounce=indirect(point,n);
      vec3 sunlight=directLight*vec3(.85,.89,.94)*light;
      vec3 front=vec3(.061,.069,.08);
      if(hand)front+=vec3(.047,.046,.041);
      vec3 c=albedo*(bounce+sunlight*nl+front+hot(point,n));
      vec3 halfVec=normalize(L+v);
      float sparkle=pow(max(0.,dot(n,halfVec)),mix(552.,7.,rough*rough));
      float hemi=smoothstep(-.26,.86,R.y);
      vec3 env=mix(vec3(.059,.056,.049),vec3(.39,.618,.78),hemi)*skyLight/vec3(.43,.57,.75);
      float rim=pow(1.-nv,2.6);
      c+=sunlight*sparkle*shine*(1.+edge);
      c+=env*mix(.061,.527,metal)*(.118+rim*.415)*(.667+.333*light);
      c+=vec3(.111,.118,.127)*cloth*rim*(.309+.58*light);
      if(m==4)c+=albedo*.124;
      if(m==6)c+=vec3(.051,.14,.186)*hemi;
      if(m==7)c=albedo*4.2;
      if(m==8)c+=albedo*.421;
      c+=vec3(.045,.64,.93)*finish.x*(.081+1.35*rim);
      pixel=vec4(fog(film(c),length(relative),-v),1.);
    }`);
  setLighting(actor);
  const exploring=meshes.length===3 || meshes.length===5;
  const effects=exploring?null:createEffects(gl,{program,resource,view});
  const buffers=meshes.map(upload);
  const visitors=exploring?buffers.splice(3):[];
  const {tiedHair}=ArenaPeople;
  const visitorBody=(p,fx)=>fx.roam && p.npc && visitors[+tiedHair.has(p.id)];
  const sleeves=exploring?null:buffers.shift();
  const freeHands=buffers.pop();
  const pieces=2+ArenaGear.designs.length;
  const actors=[0,1].map(i=>{
    if (exploring) return {body:buffers[i]};
    const [body,gloves,...gear]=buffers.slice(i*pieces,(i+1)*pieces);
    return {body,gloves,gear};
  });
  const skin=['b77754','d29b77','a66645','d89b6e','8c573a','ba815a','d1946d','91543c'].map(hex);
  const packed=new Float32Array(24*16);
  function parts(model,frames,hide=-1,hideB=-1,pass=actor) {
    for(let i=0;i<frames.length;i++) packed.set(frames[i],16*i);
    gl.uniformMatrix4fv(pass.at('bones[0]'),false,packed,0,frames.length*16);
    if(pass===actor)gl.uniform2f(actor.at('hideParts'),hide,hideB);
    gl.bindVertexArray(model.vao);
    gl.drawElements(gl.TRIANGLES,model.elements,model.type,0);
  }
  function setup(view,hand) {
    gl.useProgram(actor.p);
    gl.uniform3fv(actor.at('eye'),view.eye);
    gl.uniformMatrix3fv(actor.at('basis'),false,view.basis);
    gl.uniform2fv(actor.at('focal'),view.focal);
    gl.uniform4fv(actor.at('flashPoint'),view.flash);
    gl.uniform1i(actor.at('hand'),+hand);
  }
  const facialHair=[.225,.881,0,.437,0,.725,.032,.921];
  function color(fx,i,p,protectedTicks=0) {
    const profile=i%skin.length,visitor=fx.roam && p.npc;
    if(visitors.length) {
      const speaking=visitor ? (fx.steps[i]?.speaking??Number(!!p.talking)) : 0;
      const speech=speaking ? speaking*(.041+.029*Math.sin(fx.elapsed*.028+i)+.012*Math.sin(fx.elapsed*.047)) : 0;
      gl.uniform1f(actor.at('speech'),speech);
    }
    gl.uniform2f(actor.at('finish'),Math.min(1,protectedTicks/8),visitor && tiedHair.has(p.id)?0:facialHair[profile]);
    gl.uniform3fv(actor.at('team'),hex((visitor && p.color || fx.colors[i]).slice(1)));
    gl.uniform3fv(actor.at('skin'),skin[profile]);
  }
  // The moving sun-depth pass uses the already solved pose from this frame,
  // including the local body when looking down the sights in first person.
  const poses=[];
  function shadows(players,fx,pass,origin) {
    poses.length=0;
    const {body,gear,gloves}=actors[1];
    const sx=origin[3]??-1.12,sz=origin[4]??.57;
    // At low sun angles the feet can cast into the map while the projected
    // eye is still outside. Keep a full body height plus the boot reach.
    const margin=Math.max(21,11*Math.max(Math.abs(sx),Math.abs(sz))+5);
    for(const [i,p] of players.entries()) {
      if(!p || (p.npc && !fx.roam) || p.away || p.respawn)continue;
      const u=p.x-sx*p.y-origin[0],v=p.z-sz*p.y-origin[1];
      if((Math.max(Math.abs(u),Math.abs(v))-margin)*origin[2]>.5)continue;
      const rig=poses[i]=ArenaPose.character(p,fx,i);
      const student=visitorBody(p,fx);
      if(student) {
        parts(student,rig.body.concat(rig.hands),-1,-1,pass);
        continue;
      }
      parts(body,rig.body,-1,-1,pass);
      if (rig.gun.length) parts(gear[p.weapon],rig.gun,-1,-1,pass);
      parts(rig.gun.length?gloves:freeHands,rig.hands,-1,-1,pass);
    }
    return poses;
  }
  function person(p,fx,i,lod=0) {
    const rig=poses[i] || ArenaPose.character(p,fx,i);
    // A distant player can be inside the lens but outside the shadow map.
    if (fx.poses===poses) poses[i]=rig;
    color(fx,i,p,p.protection);
    const student=visitorBody(p,fx);
    if(student) {
      parts(student,rig.body.concat(rig.hands));
      return null;
    }
    const {body,gloves,gear}=actors[+!!lod];
    parts(body,rig.body);
    if (rig.gun.length) parts(gear[p.weapon],rig.gun);
    parts(rig.gun.length?gloves:freeHands,rig.hands);
    return rig.tip;
  }
  function first(p,fx,aspect) {
    if (fx.roam) return null;
    const rig=fx.optic?.rig||ArenaPose.first(p,fx,aspect);
    color(fx,fx.id,p);
    gl.uniform2fv(actor.at('focal'),rig.focal);
    parts(actors[0].gear[p.weapon],rig.gun,3,p.ads>.28?4:-1);
    parts(sleeves,rig.hands);
    return rig.tip;
  }
  function draw(me,players,fx,view) {
    const shoulder=fx.third && fx.view.distance>6;
    const {eye,basis,focal,aspect}=view;
    const forward=basis.slice(6,9);
    const tips=[];setup(view,false);
    for (const [i,p] of players.entries()) {
      if (!p || p.away || p.respawn || (p.npc && !fx.roam) || (i===fx.id && !shoulder)) continue;
      const rel=[p.x-eye[0],p.y-eye[1]-4,p.z-eye[2]],depth=dot(rel,forward);
      if (depth < -9 || (p.npc && depth>(fx.low?210:375)) || Math.abs(dot(rel,basis))*focal[0] > depth+16 ||
        Math.abs(dot(rel,basis.slice(3)))*focal[1] > depth+18) continue;
      // Switch by projected size so a magnified target stays detailed.
      const distant=depth>57*focal[1] && i!==fx.id;
      tips[i]=person(p,fx,i,distant);
    }
    effects?.draw(fx,tips,view);
    if (!fx.roam && !view.objective && !shoulder && !me.respawn) {
      gl.clear(gl.DEPTH_BUFFER_BIT);
      setup(view,true);
      const tip=first(me,fx,aspect);
      effects.muzzle(tip,fx.fire,aspect,fx.optic?.rig.focal,me,fx);
    }
    gl.bindVertexArray(null);
  }
  return {draw,setup,person,first,shadows};
}
