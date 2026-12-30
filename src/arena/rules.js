'use strict';

// Original round formats for Campus Arena. Identical code runs in the
// authoritative room and in offline practice. Bodies, scores, objective
// timers and carriers all advance on the same fixed clock.
const ArenaRules=(()=>{
  const MODES=[
    {key:'solo',title:'Free-for-all',goal:5,unit:'tags',tip:'Tag any rival. Most tags wins.'},
    {key:'teams',title:'Team clash',goal:12,unit:'tags',tip:'Tag the other team. Friendly fire is off.'},
    {key:'posts',title:'Three posts',goal:60,unit:'points',tip:'Stand in a ring to claim it. Owned posts score every 2 seconds.'},
    {key:'shift',title:'Moving zone',goal:50,unit:'points',tip:'Stay inside the ring to score. The zone moves every 25 seconds.'},
    {key:'collect',title:'Badge rush',goal:10,unit:'badges',tip:'Pick up enemy badges to score. Recover friendly badges to deny a point.'},
    {key:'flags',title:'Flag run',goal:3,unit:'captures',tip:'Bring their flag to your base with your own flag home.'}
  ];
  const find=raw=>MODES.find(x=>x.key===raw) || MODES[0];
  const team=raw=>find(raw).key!=='solo';
  const TEAM_NAMES=['Lime','Ember'];
  const TEAM_COLORS=['#bce858','#ff8354'];
  const PICKUP_RADIUS=5.5;
  const TRACK=[[0,0],[78,81],[176,62],[140,80],[-12,88],[-70,76],[-67,-70],[70,-82]];
  function assignment(seats,mode) {
    let next=0;
    return seats.map(s=>s && team(mode)?next++%2:-1);
  }
  function won(match,id) {
    return match.winner!==-1 && match.winner===(team(match.mode)?match.players[id]?.team:id);
  }
  const active=p=>p && !p.away && !p.respawn && p.hp>0;
  function objectives(mode,players,layout,saved,hz,area=null) {
    const {walker,cx,cz}=layout;
    const scores=saved?.teamScores?.slice() || [0,0];
    const rules=find(mode),teams=team(mode);
    const home=(x,z)=>({x:cx+x,z:cz+z,y:walker.floor([cx+x,cz+z])});
    function zone(x,z,label,radius) {
      return {...home(x,z),label,radius,owner:-1,contested:false,claim:-1,progress:0,credit:0};
    }
    // The area ID survives a checkpoint. Its flag homes stay fixed when a
    // flag is carried, and later zone locations never touch a starting seat.
    const radius=19;
    const track=mode!=='shift'||area ? [] : (layout.track ||= TRACK.filter(([x,z],i)=>i===0 || (walker.clear([cx+x,cz+z])>4 &&
      !layout.pads?.some(([px,pz])=>Math.hypot(cx+x-px,cz+z-pz)<radius+3))));
    function ring(index) {
      const coords=area ? area.goals[index%area.goals.length] : home(...track[index%track.length]);
      return {...zone(0,0,'Zone',radius),...coords};
    }
    const areas=()=>mode==='posts'?[[-15,-28],[0,0],[15,28]].map(([x,z],i)=>
      ({...zone(x,z,'ABC'[i],14),...area?.goals[i]})):mode==='shift'?[ring(0)]:[];
    const flag=team=>({...area?.goals[team]??home(0,team===0?69:-69),team,carrier:-1,home:true,expires:0});
    const markers=saved?.objectives ? structuredClone(saved.objectives) :
      {zones:areas(),badges:[],flags:mode==='flags'?[flag(0),flag(1)]:[],next:mode==='shift'?hz*25:0};
    function grant(team,amount,ids) {
      scores[team]+=amount;
      for(const i of ids) players[i].points+=amount;
    }
    function tagged(by,target,id,tick) {
      const t=players[target];
      if(mode==='teams') grant(players[by].team,1,[by]);
      if(mode==='collect') {
        markers.badges.push({id,x:t.x,z:t.z,y:walker.floor([t.x,t.z]),team:t.team,expires:tick+hz*20});
        if(markers.badges.length>24) markers.badges.shift();
      }
    }
    function distanceSquared(p,o) {
      const height=p.y-10+3.25*p.crouch;
      return Math.abs(height-o.y)<5.6 ? (p.x-o.x)**2+(p.z-o.z)**2 : Infinity;
    }
    const near=(p,o,r)=>distanceSquared(p,o)<=r*r;
    function nearestPickup(o,skipTeam) {
      let id=-1,best=Infinity;
      for(let i=0;i<players.length;i++) {
        const p=players[i];
        if(!active(p) || p.team===skipTeam)continue;
        const d=distanceSquared(p,o);
        // Strict improvement leaves exact ties in stable seat order.
        if(d<=PICKUP_RADIUS**2 && d<best) {id=i;best=d;}
      }
      return id;
    }
    function resolveZones(tick) {
      for(const a of markers.zones) {
        const inside=[[],[]];
        players.forEach((p,i)=>{if(active(p) && near(p,a,a.radius)) inside[p.team].push(i);});
        const side=inside[0].length ? 0 : inside[1].length ? 1 : -1;
        a.contested=!!(inside[0].length && inside[1].length);
        if(mode==='shift') {
          a.owner=a.contested ? -1 : side;
          if(a.owner!==a.claim) {a.credit=0;a.claim=a.owner;}
          if (a.owner!==-1 && ++a.credit>=hz) {
            grant(a.owner,1,inside[a.owner]);a.credit=0;
          }
          continue;
        }
        if(a.contested) continue;
        if(side===-1 || side===a.owner) {
          a.progress=Math.max(0,a.progress-2);
          if(!a.progress)a.claim=-1;
        } else {
          if(a.claim!==side) {a.progress=0;a.claim=side;}
          if(++a.progress>=hz*2) {
            a.owner=side;a.progress=0;a.claim=-1;
            a.credit=0;
          }
        }
        if(a.owner!==-1 && ++a.credit>=hz*2) {
          grant(a.owner,1,inside[a.owner]);a.credit=0;
        }
      }
      // The last tick of each 25-second interval still belongs to the old ring.
      if(mode==='shift' && tick>=markers.next) {
        markers.zones=[ring(Math.floor(tick/(25*hz)))];
        markers.next=tick+hz*25;
      }
    }
    function follow(f,p) {
      f.x=p.x;f.z=p.z;f.y=walker.floor([p.x,p.z]);
    }
    // Disconnects and leaves can publish a snapshot before the next tick.
    function release(id,tick) {
      for(const f of markers.flags) if(f.carrier===id) {
        if(players[id])follow(f,players[id]);
        f.carrier=-1;f.expires=tick+hz*12;
      }
    }
    // Process a drop before a pickup and test both home flags before scoring.
    // Touching a friendly dropped flag always returns it to base.
    function resolveFlags(tick) {
      const flags=markers.flags;
      for(const f of flags) {
        const p=players[f.carrier];
        if(f.carrier!==-1) {
          if(active(p)) {follow(f,p);continue;}
          release(f.carrier,tick);
        }
        if(!f.home && (tick>=f.expires ||
          players.some(p=>active(p)&&p.team===f.team&&near(p,f,PICKUP_RADIUS)))) {
          Object.assign(f,flag(f.team));continue;
        }
        const carrier=nearestPickup(f,f.team);
        if(carrier>=0) {
          f.carrier=carrier;f.home=false;f.expires=0;
          follow(f,players[carrier]);
          players[carrier].protection=0;
        }
      }
      for (const f of flags) {
        if(f.carrier===-1) continue;
        const p=players[f.carrier],base=flags[p.team];
        if(base.home && near(p,base,7)) {
          grant(p.team,1,[f.carrier]);
          Object.assign(f,flag(f.team));
        }
      }
    }
    function resolve(tick) {
      if (markers.zones.length) resolveZones(tick);
      if (markers.flags.length) resolveFlags(tick);
      if(markers.badges.length) markers.badges=markers.badges.filter(b=>{
        if(tick>=b.expires) return false;
        const i=nearestPickup(b);
        if(i===-1)return true;
        if(players[i].team!==b.team)grant(players[i].team,1,[i]);
        return false;
      });
    }
    function result(timeout) {
      const points=teams?scores:players.map(p=>p?.score??-1);
      const top=Math.max(...points);
      if(!timeout && top<rules.goal) return null;
      return points.indexOf(top)===points.lastIndexOf(top)?points.indexOf(top):-1;
    }
    function snapshot() {
      return {mode,teamScores:teams?scores.slice():null,
        objectives:teams?structuredClone(markers):null};
    }
    return {resolve,tagged,release,result,snapshot,markers};
  }
  return {MODES,TEAM_NAMES,TEAM_COLORS,TRACK,find,team,assignment,won,objectives};
})();
if(typeof module!=='undefined') module.exports=ArenaRules;
