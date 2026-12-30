'use strict';

// A shared, deterministic walking grid for placements and bot navigation.
// Values describe player centres. Diagonals must also clear both side cells.
const ArenaNavigation=(()=>{
  function grid(world,cx,cz) {
    const step=4,outline=world.outline || [];
    const xs=outline.map(p=>p[0]),zs=outline.map(p=>p[1]);
    const x0=Math.min(cx-120,...xs)-12,z0=Math.min(cz-120,...zs)-12;
    const width=Math.ceil((Math.max(cx+220,...xs)+12-x0)/step);
    const height=Math.ceil((Math.max(cz+120,...zs)+12-z0)/step);
    const wall=new Uint8Array(width*height);
    // Even a thin pole halfway between two neighbouring cells must stop
    // the edge. Inflate by the half-step sagitta, not a whole extra cell.
    const pad=Math.hypot(world.radius,step/2)+.025;
    function block([x,z,w,d,c=1,s=0]) {
      const a=Math.abs(w*c)+Math.abs((d??w)*s)+pad;
      const b=Math.abs(w*s)+Math.abs((d??w)*c)+pad;
      const u0=Math.max(1,Math.ceil((x-x0-a)/step)),u1=Math.min(width-2,Math.floor((x-x0+a)/step));
      const v0=Math.max(1,Math.ceil((z-z0-b)/step)),v1=Math.min(height-2,Math.floor((z-z0+b)/step));
      for(let v=v0;v<=v1;v++) {
        const dz=z0+v*step-z;
        for(let u=u0;u<=u1;u++) {
          const dx=x0+u*step-x;
          if(d===undefined) {
            if(dx*dx+dz*dz<(w+pad)**2)wall[u+v*width]=1;
          } else {
            const du=Math.max(0,Math.abs(dx*c+dz*s)-w);
            const dv=Math.max(0,Math.abs(dz*c-dx*s)-d);
            if(du*du+dv*dv<pad*pad)wall[u+v*width]=1;
          }
        }
      }
    }
    if(outline.length>=3) {
      // Fill only the interior of each scanline. A concave campus can
      // have several distinct interior spans at the same street level.
      wall.fill(1);
      const cuts=[];
      for(let v=1;v<height-1;v++) {
        const z=z0+v*step;
        cuts.length=0;
        for(let i=0,j=outline.length-1;i<outline.length;j=i++) {
          const [x1,z1]=outline[i],[x2,z2]=outline[j];
          if((z1>z)!==(z2>z))cuts.push((x1+(x2-x1)*(z-z1)/(z2-z1)-x0)/step);
        }
        cuts.sort((a,b)=>a-b);
        for(let i=1;i<cuts.length;i+=2)
          wall.fill(0,v*width+Math.ceil(cuts[i-1]),v*width+Math.ceil(cuts[i]));
      }
      for(let i=0,j=outline.length-1;i<outline.length;j=i++) {
        const [x,z]=outline[i],[a,b]=outline[j],len=Math.hypot(x-a,z-b);
        if(len)block([(x+a)/2,(z+b)/2,len/2,0,(x-a)/len,(z-b)/len]);
      }
    }
    world.boxes.forEach(block);
    world.discs.forEach(block);
    wall.fill(1,0,width);wall.fill(1,-width);
    for(let k=0;k<wall.length;k+=width)wall[k]=wall[k+width-1]=1;
    return {x0,z0,step,width,height,wall};
  }
  function build(world,walker,cx,cz) {
    if(!world.outline || world.outline.length<3)return null;
    const nav=grid(world,cx,cz),{x0,z0,step,width,height,wall}=nav;
    const dirs=[1,-1,width,-width];
    // Stairs are walkable, but do not connect across a high ledge to a
    // neighbouring street. Only elevated structures need height queries.
    for(const [x,z,w,d,c,s,top] of world.floors) {
      if(top<4)continue;
      const a=Math.abs(w*c)+Math.abs(d*s),b=Math.abs(w*s)+Math.abs(d*c);
      for(let v=Math.max(1,Math.ceil((z-z0-b)/step));v<height-1 && v<=(z-z0+b)/step;v++) {
        for(let u=Math.max(1,Math.ceil((x-x0-a)/step));u<width-1 && u<=(x-x0+a)/step;u++) {
          const k=u+v*width;
          if(wall[k])continue;
          const px=x0+u*step,pz=z0+v*step,y=walker.floor([px,pz]);
          for(const dir of dirs) {
            const n=k+dir;
            if(!wall[n] && y-walker.floor([x0+n%width*step,z0+Math.floor(n/width)*step])>4)wall[k]=1;
          }
        }
      }
    }
    // Keep only the component connected to the central court. This also
    // excludes walled courtyards and isolated patches between solid props.
    const reached=distances(nav,{x:cx,z:cz});
    if(!reached.includes(0))return null;
    for(let i=0;i<wall.length;i++)wall[i]=reached[i]===65535?1:0;
    return nav;
  }
  // A player may be tight to cover, on a ledge, or crossing a cell used
  // only for clearance. Start at the nearest reachable centre in that case.
  function cell(nav,point) {
    const {x0,z0,step,width,height,wall}=nav;
    const u=(point.x-x0)/step,v=(point.z-z0)/step;
    const x=Math.min(width-2,Math.max(1,Math.round(u)));
    const z=Math.min(height-2,Math.max(1,Math.round(v)));
    if(!wall[x+z*width])return x+z*width;
    let best=Infinity,at=-1;
    function consider(i,j) {
      if(i<1 || i>=width-1 || j<1 || j>=height-1 || wall[i+j*width])return;
      const d=(i-u)**2+(j-v)**2;
      if(d<best) {best=d;at=i+j*width;}
    }
    for(let r=1;r<Math.max(width,height);r++) {
      for(let i=-r;i<=r;i++) {
        consider(x+i,z-r);consider(x+i,z+r);
        if(i!==r && i!==-r) {consider(x-r,z+i);consider(x+r,z+i);}
      }
      if(best<=(r+.5)**2)break;
    }
    return at;
  }
  // Reuse the caller's scratch arrays for repeated queries during a match.
  // Distances count walkable four-way steps. A tight budget can be used to
  // ignore areas beyond the active fight without exploring the whole map.
  // An optional signed queue exposes the visited cells up to a -1 sentinel.
  function distances(nav,point,maxSteps=65534,output,queue) {
    const {width,wall}=nav,origin=cell(nav,point);
    output ||= new Uint16Array(wall.length);
    output.fill(65535);
    if(origin<0) {
      if(queue)queue[0]=-1;
      return output;
    }
    queue ||= new Int32Array(wall.length);
    output[origin]=0;queue[0]=origin;
    let n=1;
    for(let head=0;head<n;head++) {
      const k=queue[head],d=output[k]+1;
      if(d>maxSteps || d===65535)break;
      for(let i=0;i<4;i++) {
        const j=k+(i===0?1:i===1?-1:i===2?width:-width);
        if(!wall[j] && output[j]===65535) {
          output[j]=d;
          queue[n++]=j;
        }
      }
    }
    if(n<queue.length)queue[n]=-1;
    return output;
  }
  return {build,grid,cell,distances};
})();
if(typeof module!=='undefined')module.exports=ArenaNavigation;
