// AssemblyScript for the WebGL-free path. The host supplies checked spans
// at stable addresses. No allocations or browser calls in draw.
// All depths are reciprocal camera distance, larger numbers are closer.
let w:i32=1,h:i32=1, color:usize=0, depth:usize=0, atlas:usize=0;
let xPos:f32=0,yPos:f32=0,zPos:f32=0, cx:f32=0,cy:f32=0,f:f32=0;
let S:f32=0,C:f32=1,U:f32=0,V:f32=1;
let drawColor:u32=0;
const near:f32=.42;
let table:usize=0,pools:usize=0,air:u32=0xffe4d6c4,mist:u32=0xffc9c2ae;
let hazeScale:f32=1,shadowWeight:u32=100;
let shadeX:f32=1.12,shadeZ:f32=-.57,widthX:f32=.45357,widthZ:f32=.89121;
let lengthScale:f32=9.10,reach:f32=14;

// One setup per selection. A zero table uses the original midday colours.
export function daylight(colors:usize,lamps:usize,rim:u32,haze:f32,shade:u32,nx:f32,nz:f32):void {
  table=colors;pools=lamps;
  air=colors?rim:0xffe4d6c4;mist=colors?rim:0xffc9c2ae;hazeScale=haze;
  shadowWeight=shade;shadeX=nx;shadeZ=nz;
  const length=Mathf.sqrt(nx*nx+nz*nz);
  widthX=-nz/length;widthZ=nx/length;
  lengthScale=14.37/(length*length);
  reach=max(<f32>14,8*length+2);
}

@inline function lerpColor(from:u32,to:u32,k:u32):u32 {
  const rb:u32=0xff00ff;
  const g:u32=0x00ff00;
  const a=from&rb,b=from&g;
  return ((a+((((to&rb)-a)*k)>>8))&rb) |
         ((b+((((to&g)-b)*k)>>8))&g) | 0xff000000;
}

@inline function lit(base:u32,x:f32,z:f32,spill:f32):u32 {
  if(!table)return base;
  const diffuse:u32=0xff000000 | <u32>load<u8>(table+(base&255)) |
    (<u32>load<u8>(table+256+((base>>8)&255))<<8) | (<u32>load<u8>(table+512+((base>>16)&255))<<16);
  if(pools && spill>0 && x>=0 && x<1534 && z>=0 && z<1022) {
    const i=texCoord(x)>>1,j=texCoord(z)>>1;
    const p=pools+i+768*j;
    const a=<f32>load<u8>(p),b=<f32>load<u8>(p+1),c=<f32>load<u8>(p+768),d=<f32>load<u8>(p+769);
    if(a+b+c+d>0) {
      const u=x*.5-<f32>i,v=z*.5-<f32>j;
      const weight=<u32>(((a+(b-a)*u)*(1-v)+(c+(d-c)*u)*v)*spill);
      const lamp=x>1200?0xfff6deb2:0xff79b4ff;
      return lerpColor(diffuse,lerpColor(base,lamp,112),weight);
    }
  }
  return diffuse;
}

// Avoid saturating float conversions in the inner loops. At 1.5 * 2^23,
// adjacent f32 values are one unit apart. Adding an already rounded integer
// in [-2^22, 2^22] changes the bit pattern by exactly that integer.
const integerBias:f32=12582912;
@inline function whole(x:f32):i32 {
  return reinterpret<i32>(x+integerBias)-reinterpret<i32>(integerBias);
}
@inline function texCoord(x:f32):i32 {
  return whole(Mathf.trunc(x));
}
@inline function edge(x:f32):i32 {
  // Negative edges clip to zero. Positive values beyond the exact range
  // still exceed the maximum framebuffer dimension and clip at the far edge.
  return x>0?whole(Mathf.ceil(x)):0;
}

// Each half triangle spans two linear edges. The near clip happens before
// the perspective divide, so looking along a wall never stretches a face.
function half(y1:f32,start:i32,end:i32,ax:f32,az:f32,bx:f32,bz:f32,
              ca:f32,da:f32,cb:f32,db:f32):void {
  const diff=<f32>start-y1;
  const depthOffset=depth-color;
  ax+=ca*diff;az+=da*diff;bx+=cb*diff;bz+=db*diff;
  for(let y=start;y<end;y++) {
    const a=edge(ax),b=edge(bx);
    const left=min(a,b),right=min(w,max(a,b));
    if(right>left){
      const dz=(bz-az)/(bx-ax);
      let at=az+dz*(<f32>left-ax);
      // The clipped span contains at least one pixel. Walk depth directly,
      // deriving a colour address only for a fragment that wins its test.
      let ptr=depth+4*(y*w+left);
      const limit=ptr+4*(right-left);
      do {
        if(at>load<f32>(ptr)) {
          store<f32>(ptr,at);
          store<u32>(ptr-depthOffset,drawColor);
        }
        ptr+=4;at+=dz;
      } while(ptr<limit);
    }
    ax+=ca;az+=da;bx+=cb;bz+=db;
  }
}

function triangle(x0:f32,y0:f32,z0:f32,x1:f32,y1:f32,z1:f32,x2:f32,y2:f32,z2:f32):void {
  z0=1/z0;z1=1/z1;z2=1/z2;
  x0=cx+x0*z0;x1=cx+x1*z1;x2=cx+x2*z2;
  y0=cy+y0*z0;y1=cy+y1*z1;y2=cy+y2*z2;
  // Thin details can fall entirely between sample rows. Compute columns
  // on the scanlines themselves so very narrow edges retain their coverage.
  if(Mathf.ceil(y0)==Mathf.ceil(y1) && Mathf.ceil(y1)==Mathf.ceil(y2))return;
  let t:f32;
  if(y0>y1){t=x0;x0=x1;x1=t;t=y0;y0=y1;y1=t;t=z0;z0=z1;z1=t;}
  if(y0>y2){t=x0;x0=x2;x2=t;t=y0;y0=y2;y2=t;t=z0;z0=z2;z2=t;}
  if(y1>y2){t=x1;x1=x2;x2=t;t=y1;y1=y2;y2=t;t=z1;z1=z2;z2=t;}
  if(y2-y0<.028)return;
  const rate:f32=1/(y2-y0);
  const dx=(x2-x0)*rate,dz=(z2-z0)*rate;
  // Share the middle scanline and skip slope calculations for empty halves.
  const a=edge(y0),b=min(h,edge(y1)),c=min(h,edge(y2));
  if(b>a)half(y0,a,b,x0,z0,x0,z0,dx,dz,(x1-x0)/(y1-y0),(z1-z0)/(y1-y0));
  if(c>b)half(y1,b,c,x0+dx*(y1-y0),z0+dz*(y1-y0),x1,z1,dx,dz,(x2-x1)/(y2-y1),(z2-z1)/(y2-y1));
}

// A is the single vertex on one side of the near plane.
function clip(ax:f32,ay:f32,az:f32,bx:f32,by:f32,bz:f32,cx:f32,cy:f32,cz:f32):void{
  // Use the same endpoint on both sides of a shared edge to keep the two
  // clipped faces watertight, even very close to the camera.
  if(az<near) {
    const left=(near-az)/(bz-az),right=(near-az)/(cz-az);
    const lx=ax+(bx-ax)*left,ly=ay+(by-ay)*left;
    const rx=ax+(cx-ax)*right,ry=ay+(cy-ay)*right;
    triangle(bx,by,bz,lx,ly,near,rx,ry,near);
    triangle(bx,by,bz,cx,cy,cz,rx,ry,near);
  } else {
    const left=(near-bz)/(az-bz),right=(near-cz)/(az-cz);
    triangle(ax,ay,az,bx+(ax-bx)*left,by+(ay-by)*left,near,
             cx+(ax-cx)*right,cy+(ay-cy)*right,near);
  }
}
@inline function emit(mask:i32,ax:f32,ay:f32,az:f32,bx:f32,by:f32,bz:f32,xx:f32,yy:f32,cz:f32):void {
  if(mask===7)triangle(ax,ay,az,bx,by,bz,xx,yy,cz);
  else if(mask===1 || mask===6)clip(ax,ay,az,bx,by,bz,xx,yy,cz);
  else if(mask===2 || mask===5)clip(bx,by,bz,ax,ay,az,xx,yy,cz);
  else if(mask!==0)clip(xx,yy,cz,ax,ay,az,bx,by,bz);
}
@inline function face(p:usize,haze:u32,inside:bool):void {
  const dx:f32=759-xPos,dy=-yPos,dz:f32=512-zPos;
  const x0=<f32>load<i16>(p)/32+dx,   y0=<f32>load<i16>(p+2)/256+dy,  z0=<f32>load<i16>(p+4)/32+dz;
  const x1=<f32>load<i16>(p+6)/32+dx, y1=<f32>load<i16>(p+8)/256+dy,  z1=<f32>load<i16>(p+10)/32+dz;
  const x2=<f32>load<i16>(p+12)/32+dx,y2=<f32>load<i16>(p+14)/256+dy, z2=<f32>load<i16>(p+16)/32+dz;
  const a=x0*S-z0*C,b=x1*S-z1*C,c=x2*S-z2*C;
  const az=V*a+U*y0,bz=V*b+U*y1,cz=V*c+U*y2;
  const project=inside?7:(az>=near?1:0)+(bz>=near?2:0)+(cz>=near?4:0);
  if(project===0)return;
  const ax=f*(x0*C+z0*S),bx=f*(x1*C+z1*S),xx=f*(x2*C+z2*S);
  if(!inside && ((ax>az*cx && bx>bz*cx && xx>cz*cx) || (ax<-az*cx && bx<-bz*cx && xx<-cz*cx)))return;
  const ay=f*(U*a-V*y0),by=f*(U*b-V*y1),yy=f*(U*c-V*y2);
  if(!inside && ((ay>az*cy && by>bz*cy && yy>cz*cy) || (ay<-az*cy && by<-bz*cy && yy<-cz*cy)))return;
  let surface=load<u32>(p+20);
  if(table) {
    const spill=min(<f32>.5,(30-yPos-(y0+y1+y2)/3)*.025);
    surface=lit(surface,xPos+(x0+x1+x2)/3,zPos+(z0+z1+z2)/3,spill);
  }
  drawColor=lerpColor(surface,air,haze);
  emit(project,ax,ay,az,bx,by,bz,xx,yy,cz);
}

function scenery(chunks:usize,n:i32,data:usize):void {
  const angleX=Mathf.sqrt(cx*cx+f*f),angleY=Mathf.sqrt(cy*cy+f*f);
  for(let i=0;i<n;i++) {
    const p=chunks+32*i;
    const x=load<f32>(p+8)-xPos, y=load<f32>(p+12)-yPos, z=load<f32>(p+16)-zPos;
    const r=load<f32>(p+20), limit=load<f32>(p+24)+r;
    const dist=x*x+z*z;
    if(dist>limit*limit)continue;
    const along=x*S-z*C,forward=along*V+y*U;
    const sx=Mathf.abs(x*C+z*S)*f,sy=Mathf.abs(along*U-V*y)*f;
    if(forward+r<near || sx>forward*cx+r*angleX || sy>forward*cy+r*angleY)continue;
    const haze=<u32>min(<f32>194,dist*.00027*hazeScale);
    const start=data+24*<i32>load<f32>(p),end=start+24*<i32>load<f32>(p+4);
    // Only batches touching a view plane need per-face clipping. The two
    // constant arguments let the compiler remove those tests in the first loop.
    if(forward-r>near && sx<forward*cx-r*angleX && sy<forward*cy-r*angleY) {
      for(let t=start;t<end;t+=24)face(t,haze,true);
    } else {
      for(let t=start;t<end;t+=24)face(t,haze,false);
    }
  }
}

// Atlas base covers 1536x1024 world units. Its court inset starts at x=1536.
@inline function ground(x:f32,z:f32,footprint:f32):u32 {
  if(x<0 || x>=1534 || z<0 || z>=1022)return 0xff849782;
  const detail=x>=233 && x<488 && z>=318 && z<573;
  if(detail) {x=1536+(x-233)*4;z=(z-318)*4;}
  // Keep the same eight fractional bits for bilinear weights. Even the
  // rightmost inset texel fits in 20 bits after scaling.
  const a=whole(Mathf.floor(x*256)),b=whole(Mathf.floor(z*256));
  // Use one base address plus constant WebAssembly load offsets for the
  // three adjacent texels. The distant sample needs only the first tap.
  const row=2560*4;
  const source=atlas+row*(b>>8)+4*(a>>8),first=load<u32>(source);
  if(footprint>.74)return first;
  const fx=<u32>(a&255),fz=<u32>(b&255);
  return lerpColor(lerpColor(first,load<u32>(source,4),fx),
                   lerpColor(load<u32>(source,row),load<u32>(source,row+4),fx),fz);
}

function background(floor:f32,panorama:usize):void {
  const height=max(<f32>.45,yPos-floor);
  for(let y=0;y<h;y++){
    const start=4*y*w,sy=(cy-<f32>y)/f;
    const rayY=U+V*sy, forward=V-U*sy;
    const iz=-rayY/height;
    if(iz<1./810.){
      // Sample the panoramic sky at the ends of small perspective-corrected
      // spans. The horizon remains fixed to the world when turning.
      let x:i32=0;
      let ax:f32=-cx/f;
      let u0=f32(Mathf.atan2(S*forward+C*ax,C*forward-S*ax)*325.94932+1024);
      let v0=f32(clamp(510.-rayY*510./Mathf.sqrt(1.+sy*sy+ax*ax),0.,511.));
      const step:f32=16/f;
      while(x<w){
        ax+=step;
        let u1=f32(Mathf.atan2(S*forward+C*ax,C*forward-S*ax)*325.94932+1024);
        const v1=f32(clamp(510.-rayY*510./Mathf.sqrt(1.+sy*sy+ax*ax),0.,511.));
        if(u1-u0>1024)u0+=2048;
        if(u1-u0< -1024)u0-=2048;
        const du=(u1-u0)*.0625,dv=(v1-v0)*.0625;
        const end=min(x+16,w);
        for(;x<end;x++){
          const off=start+4*x;
          if (load<f32>(depth+off)==0) {
            const t=(texCoord(u0)&2047)+2048*min(511,max(0,texCoord(v0)));
            store<u32>(color+off,load<u32>(panorama+4*t));
          }
          u0+=du;v0+=dv;
        }
        u0=u1;v0=v1;
      }
    } else {
      const dist:f32=1/iz;
      const step=dist/f;
      const du=C*step,dv=S*step;
      let px=xPos+S*(forward*dist)-cx*du;
      let pz=zPos-C*(forward*dist)-cx*dv;
      const haze=<u32>min(<f32>230,dist*dist*.00031*hazeScale);
      for(let x=0;x<w;x++){
        const off=start+4*x;
        if(load<f32>(depth+off)<iz*.985) {
          const sample=lit(ground(px,pz,step),px,pz,1);
          store<u32>(color+off,haze>0?lerpColor(sample,mist,haze):sample);
          store<f32>(depth+off,iz*.985);
        }
        px+=du;pz+=dv;
      }
    }
  }
}

@inline function clamp(a:f32,left:f32,right:f32):f32{return min(right,max(a,left));}

// Transpose the packed byte planes a single time, outside the frame loop.
export function prepare(data:usize,pixels:usize,n:i32):void {
  for(let i=0;i<n;i++) {
    const p=pixels+i*24;
    for(let j=0;j<24;j++)store<u8>(p+j,load<u8>(data+j*n+i));
  }
}
// The main camera and the magnified sight share a framebuffer. Restoring
// cached scenery also restores the projection for moving figures and panels.
export function camera(frame:usize,buffer:usize,width:i32,height:i32,
                       fx:f32,ex:f32,ey:f32,ez:f32,s:f32,c:f32,u:f32,v:f32):void {
  w=width;h=height;cx=.5*<f32>w;cy=.5*<f32>h;
  f=fx;xPos=ex;yPos=ey;zPos=ez;
  S=s;C=c;U=u;V=v;
  color=frame;depth=buffer;
}
export function render(frame:usize,buffer:usize,width:i32,height:i32,terrain:usize,sky:usize,
                       fx:f32,ex:f32,ey:f32,ez:f32,floor:f32,
                       s:f32,c:f32,u:f32,v:f32,chunks:usize,n:i32,triangles:usize):void {
  camera(frame,buffer,width,height,fx,ex,ey,ez,s,c,u,v);
  atlas=terrain;
  memory.fill(depth,0,w*h*4);
  scenery(chunks,n,triangles);
  background(floor,sky);
}

// Dynamic opaque panels use the same clip coordinates, sample rules and
// depth buffer as campus triangles. The caller supplies corners before division.
export function panel(ax:f32,ay:f32,az:f32,bx:f32,by:f32,bz:f32,
                      ex:f32,ey:f32,ez:f32,dx:f32,dy:f32,dz:f32,rgba:u32):void {
  drawColor=rgba|0xff000000;
  const a=az>=near?1:0,b=bz>=near?1:0,c=ez>=near?1:0,d=dz>=near?1:0;
  emit(a+2*b+4*c,ax,ay,az,bx,by,bz,ex,ey,ez);
  emit(a+2*c+4*d,ax,ay,az,ex,ey,ez,dx,dy,dz);
}

// Composite a tinted pose, using the same per-pixel depth buffer as the map.
// A low wall can hide a player's legs without hiding the shoulders.
export function figure(tile:usize,left:f32,top:f32,width:f32,height:f32,d:f32,shield:f32):void {
  if (d<=near || width<=0 || height<=0) return;
  const x0=max(0,<i32>Mathf.ceil(left)),x1=min(w,<i32>Mathf.ceil(left+width));
  const y0=max(0,<i32>Mathf.ceil(top)),y1=min(h,<i32>Mathf.ceil(top+height));
  if(x0>=x1 || y0>=y1)return;
  const dx:f32=192/width,dy:f32=192/height,iz:f32=1/d;
  for(let y=y0;y<y1;y++) {
    const ty=min(191,texCoord((<f32>y-top)*dy));
    for(let x=x0;x<x1;x++) {
      const at=4*(x+y*w);
      if (load<f32>(depth+at)>iz)continue;
      const tx=min(191,texCoord((<f32>x-left)*dx));
      const c=load<u32>(tile+4*(tx+ty*192)),a=c>>24;
      if(a>36) {
        const mix=a>=248?c|0xff000000:lerpColor(load<u32>(color+at),c,a);
        store<u32>(color+at,shield>0?lerpColor(mix,0xfffee36f,56):mix);
        store<f32>(depth+at,iz);
      } else if(shield>0) {
        const sx=(<f32>tx-96)/48,sy=(<f32>ty-96)/88;
        const r=sx*sx+sy*sy;
        if(r<1)store<u32>(color+at,lerpColor(load<u32>(color+at),0xfffee36f,r>.92?167:32));
      }
    }
  }
}

// Affine sun projection of a side pose onto the ground. Inverse-project
// only scanlines covered by its footprint and skip foreground architecture.
export function shadow(tile:usize,x:f32,y:f32,z:f32,low:f32):void {
  const ex=xPos-x,ez=zPos-z;
  const nx=shadeX*5.,nz=shadeZ*5.;
  const forward=(nx-ex)*S-(nz-ez)*C;
  const vertical=y-yPos;
  const d=V*forward+U*vertical;
  if (d< -reach-1 || d>157+reach || vertical>=0)return;
  const right=(nx-ex)*C+(nz-ez)*S;
  if(d>reach+2 && Mathf.abs(right)*f>d*cx+(reach+7)*(f+cx))return;
  // When the footprint crosses the camera, its projected center can be
  // behind the eye even though the shadow still covers the foreground.
  let start=0,end=h;
  if(d>reach+2) {
    const middle=cy+f*(forward*U-vertical*V)/d;
    const span=f*(reach+2)/(d-reach-2);
    start=max(0,<i32>(middle-span));end=min(h,<i32>Mathf.ceil(middle+span));
  }
  for(let row=start;row<end;row++) {
    const rayY=(cy-<f32>row)/f;
    const iz=(U+V*rayY)/vertical;
    if (iz<.003 || iz>2.4)continue;
    const dist:f32=1/iz;
    const along=(V-U*rayY)*dist;
    const diff=along-forward;
    if (Mathf.abs(diff)>reach)continue;
    const dx=dist/f;
    const a=max(0,<i32>(cx+(right-reach)/dx)),b=min(w,<i32>Mathf.ceil(cx+(right+reach)/dx));
    let lx=ex+S*along+C*(<f32>a-cx)*dx;
    let lz=ez-C*along+S*(<f32>a-cx)*dx;
    for(let col=a;col<b;col++){
      const at=4*(row*w+col);
      const px=texCoord(<f32>96+(lx*widthX+lz*widthZ)*14.37);
      const py=texCoord(<f32>176-(lx*shadeX+lz*shadeZ)*lengthScale-low);
      if (<u32>px<192 && <u32>py<192 && load<f32>(depth+at)<iz*1.035 &&
          load<u8>(tile+4*(px+py*192)+3)>110) {
        store<u32>(color+at,lerpColor(load<u32>(color+at),0xff331d13,shadowWeight));
      }
      lx+=C*dx;lz+=S*dx;
    }
  }
}
