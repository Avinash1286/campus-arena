'use strict';
// Walking rules shared by the page and the Node test. Positions are plan-space board units.
// Solids are [x, z, half width, half depth, cos, sin].
function makeWalker(world) {
  const R = world.radius;
  // Solids within REACH of each map square, so a step does not test the whole campus.
  const SIZE = 32, REACH = 24, squares = new Map();
  // Fill the same proximity sets in advance, in source order. First visits
  // to a new street then cost one lookup instead of a campus-wide scan.
  const empty = {boxes:[],discs:[],floors:[]};
  for (const group of ['boxes','discs','floors']) {
    const shapes=group==='floors' && world.slabs ? [...world[group],...world.slabs] : world[group];
    for (const shape of shapes) {
      const [x,z,w,d] = shape;
      const radius = group === 'discs' ? w : Math.hypot(w,d);
      const reach = group === 'floors' ? 0 : REACH;
      const bound = radius + SIZE*.7072 + reach;
      for (let i=Math.floor((x-bound)/SIZE); i<=Math.floor((x+bound)/SIZE); i++)
        for (let j=Math.floor((z-bound)/SIZE); j<=Math.floor((z+bound)/SIZE); j++) {
          if (Math.hypot(x-(i+.5)*SIZE,z-(j+.5)*SIZE)-SIZE*.7072-reach > radius) continue;
          const key=i*4096+j;
          if (!squares.has(key)) squares.set(key, {boxes:[],discs:[],floors:[]});
          squares.get(key)[group].push(shape);
        }
    }
  }
  function near(p) {
    return squares.get(Math.floor(p[0]/SIZE)*4096 + Math.floor(p[1]/SIZE)) || empty;
  }
  // Movement needs only shapes touching the body, not the full 24-unit
  // proximity list. Lazily subdivide visited squares and retain source order.
  // Project the subcell onto each box axis, including a little extra room for
  // contact corrections and placement tests. This also handles rotated walls.
  const CELL=SIZE/4, PAD=2.5, cells=new Map();
  function contacts(p) {
    const i=Math.floor(p[0]/CELL),j=Math.floor(p[1]/CELL),key=i*16384+j;
    const cached=cells.get(key);
    if(cached)return cached;
    const nearby=near(p);
    if(nearby===empty)return empty;
    const x=(i+.5)*CELL,z=(j+.5)*CELL,boxes=[],discs=[];
    for(const b of nearby.boxes) {
      const dx=x-b[0],dz=z-b[1],c=b[4],s=b[5];
      const span=R+PAD*Math.max(1,Math.abs(c),Math.abs(s))+.00001+CELL*.5*(Math.abs(c)+Math.abs(s));
      if(Math.abs(dx*c+dz*s)<=b[2]+span && Math.abs(dz*c-dx*s)<=b[3]+span)boxes.push(b);
    }
    for(const d of nearby.discs) {
      const span=d[2]+R+PAD+.00001+CELL*.5;
      if(Math.abs(x-d[0])<=span && Math.abs(z-d[1])<=span)discs.push(d);
    }
    const result=boxes.length || discs.length ? {boxes,discs} : empty;
    cells.set(key,result);
    return result;
  }
  // Most feet are outside all lawn and basin outlines. Skip the polygon
  // walk when both boots, a particle or a candidate spawn are elsewhere.
  const bounds=({path,top})=>{
    let left=Infinity,right=-Infinity,front=Infinity,back=-Infinity;
    for(const [x,z] of path) {
      left=Math.min(left,x);right=Math.max(right,x);
      front=Math.min(front,z);back=Math.max(back,z);
    }
    return {path,top,left,right,front,back};
  };
  const basins=(world.sunk||[]).map(bounds),lawns=(world.lawns||[]).map(bounds);
  function within(area,x,z) {
    if(x<area.left || x>area.right || z<area.front || z>area.back)return false;
    const {path}=area;
    let inside=false;
    for(let i=0,j=path.length-1;i<path.length;j=i++) {
      const a=path[i],b=path[j];
      if((a[1]>z)!==(b[1]>z) && x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])inside=!inside;
    }
    return inside;
  }
  function push(p, x, z, w, d, c, s) {
    const dx = p[0] - x, dz = p[1] - z;
    const u = dx * c + dz * s, v = -dx * s + dz * c;
    if (Math.abs(u) >= w + R || Math.abs(v) >= d + R) return false;
    const qu = Math.min(Math.max(u, -w), w), qv = Math.min(Math.max(v, -d), d);
    let nu = u - qu, nv = v - qv;
    const gap = Math.hypot(nu, nv);
    if (gap >= R) return false;
    if (gap > 1e-6) { nu = qu + nu / gap * R; nv = qv + nv / gap * R; }
    else if (w - Math.abs(u) < d - Math.abs(v)) { nu = (u < 0 ? -1 : 1) * (w + R); nv = v; }
    else { nu = u; nv = (v < 0 ? -1 : 1) * (d + R); }
    p[0] = x + nu * c - nv * s;
    p[1] = z + nu * s + nv * c;
    return true;
  }
  function settle(p, skip, solids, narrow) {
    const x0=p[0],z0=p[1];
    // A deep initial overlap can push the body outside the padded region.
    // Replay that rare step against the original full square from its start.
    function retry() {
      p[0]=x0;p[1]=z0;
      return settle(p,skip,near(p),false);
    }
    for (let pass = 0; pass < 6; pass++) {
      let hit = false;
      for (const b of solids.boxes) {
        if (skip && skip(b)) continue;
        if (!push(p,b[0],b[1],b[2],b[3],b[4],b[5])) continue;
        if (narrow && Math.abs(p[0]-x0)+Math.abs(p[1]-z0)>PAD) return retry();
        hit = true;
      }
      for (const disc of solids.discs) {
        if (skip && skip(disc)) continue;
        const x=disc[0],z=disc[1],r=disc[2];
        const dx = p[0] - x, dz = p[1] - z;
        if(Math.abs(dx)>r+R || Math.abs(dz)>r+R)continue;
        const gap = Math.hypot(dx, dz);
        if (gap >= r + R) continue;
        const k = (r + R) / (gap || 1);
        p[0] = x + (gap ? dx : 1) * k; p[1] = z + dz * k;
        if (narrow && Math.abs(p[0]-x0)+Math.abs(p[1]-z0)>PAD) return retry();
        hit = true;
      }
      if (!hit) return true;
    }
    return R<=REACH ? gapTo(p,contacts(p))-R > -.05 : clear(p)>-.05;
  }
  function clear(p) {
    const best = gapTo(p, near(p));
    return (best < REACH ? best : gapTo(p, world)) - R;
  }
  function gapTo(p, {boxes, discs}) {
    let best = Infinity;
    for (const [x, z, w, d, c, s] of boxes) {
      const dx = p[0] - x, dz = p[1] - z;
      const u = Math.abs(dx * c + dz * s) - w, v = Math.abs(-dx * s + dz * c) - d;
      best = Math.min(best, Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0));
    }
    for (const [x, z, r] of discs) best = Math.min(best, Math.hypot(p[0] - x, p[1] - z) - r);
    return best;
  }
  return {
    clear, near, contacts,
    // The spatial index already includes everything within REACH. Placement
    // checks need only a yes/no answer, even in the middle of open ground.
    clearAtLeast(p,margin) {
      const radius=margin+R;
      if(!(radius>0 && radius<=REACH))return clear(p)>=margin;
      const {boxes,discs}=margin<=PAD ? contacts(p) : near(p);
      for(const b of boxes) {
        const dx=p[0]-b[0],dz=p[1]-b[1];
        const u=Math.abs(dx*b[4]+dz*b[5])-b[2];
        if(u>=radius)continue;
        const v=Math.abs(dz*b[4]-dx*b[5])-b[3];
        if(v<radius && Math.max(u,0)**2+Math.max(v,0)**2<radius*radius)return false;
      }
      for(const d of discs)if((p[0]-d[0])**2+(p[1]-d[1])**2<(d[2]+radius)**2)return false;
      return true;
    },
    // Small substeps stop a slow frame from jumping through a thin fence.
    move(from, dx, dz, skip, narrow=!skip) {
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (R / 2)));
      let at = from;
      for (let i = 0; i < n; i++) {
        const next = [at[0] + dx / n, at[1] + dz / n];
        const solids=narrow ? contacts(next) : near(next);
        if (solids!==empty && !settle(next, skip, solids, narrow)) break;
        at = next;
      }
      return at===from ? [...from] : at;
    },
    floor(point) {
      const [x,z]=point;
      let y = .7;
      for(const area of basins)if(within(area,x,z))y=area.top;
      for(const b of near(point).floors) {
        if(b[6]<=y)continue;
        const dx=x-b[0],dz=z-b[1];
        if(Math.abs(dx*b[4]+dz*b[5])<=b[2] && Math.abs(dz*b[4]-dx*b[5])<=b[3])y=b[6];
      }
      for(const area of lawns)if(area.top>y && within(area,x,z))y=area.top;
      return y;
    },
    // Depth past the wall line when standing in an entrance recess, otherwise null.
    door([x, z]) {
      for (const e of world.doors) {
        const dx = x - e.x, dz = z - e.z, out = dx * e.nx + dz * e.nz;
        if (out < 3 && out > -9 && Math.abs(-dx * e.nz + dz * e.nx) < e.half) return e;
      }
      return null;
    },
    // True when a building other than skip stands between two points.
    hidden(a, b, skip) {
      return world.sites.some(([x, z, w, d, c, s], i) => {
        if (i === skip) return false;
        const f = ([px, pz]) => [(px - x) * c + (pz - z) * s, -(px - x) * s + (pz - z) * c];
        const p = f(a), q = f(b);
        let t0 = 0, t1 = 1;
        for (const [k, h] of [[0, w], [1, d]]) {
          const v = q[k] - p[k];
          if (Math.abs(v) < 1e-9) { if (Math.abs(p[k]) > h) return false; continue; }
          const m = (-h - p[k]) / v, n = (h - p[k]) / v;
          t0 = Math.max(t0, Math.min(m, n)); t1 = Math.min(t1, Math.max(m, n));
        }
        return t0 < t1;
      });
    },
  };
}
if (typeof module !== 'undefined') module.exports = {makeWalker};
