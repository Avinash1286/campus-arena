'use strict';

// Short numeric tuples are for transport only. Keep full-precision timers,
// poses and ammunition in the simulation and its persistence checkpoints.
const ArenaWire=(()=>{
  const q=Math.round;
  function player(p) {
    if(!p)return null;
    const bits=(p.grounded?1:0)|(p.jumpHeld?2:0)|(p.duckHeld?4:0)|(p.away?8:0)|(p.sprint?16:0);
    return [q(p.x*1000),q(p.y*1000),q(p.z*1000),q(p.vx*256),q(p.vy*256),q(p.vz*256),
      q(p.yaw*100000),q(p.pitch*100000),q(p.crouch*1000),bits,p.grace,p.slide,p.team,
      p.hp,p.respawn,p.protection,p.score,p.points,p.deaths,p.hits,
      p.weapon,p.ammo,p.cooldown,p.reload,p.equip,p.shots,q(p.heat*1000),q(p.ads*1000),p.mags,p.grenades??1];
  }
  function read(a) {
    if(!a)return null;
    const bits=a[9];
    return {x:a[0]/1000,y:a[1]/1000,z:a[2]/1000,vx:a[3]/256,vy:a[4]/256,vz:a[5]/256,
      yaw:a[6]/100000,pitch:a[7]/100000,crouch:a[8]/1000,
      grounded:!!(bits&1),jumpHeld:!!(bits&2),duckHeld:!!(bits&4),away:!!(bits&8),sprint:!!(bits&16),
      grace:a[10],slide:a[11],team:a[12],hp:a[13],respawn:a[14],protection:a[15],
      score:a[16],points:a[17],deaths:a[18],hits:a[19],weapon:a[20],ammo:a[21],
      cooldown:a[22],reload:a[23],equip:a[24],shots:a[25],heat:a[26]/1000,ads:a[27]/1000,mags:a[28],grenades:a[29]??1};
  }
  function pack(message,cursor=0) {
    if(!message.match)return message;
    const m=message.match;
    let start=m.events.length;
    if (!cursor) start=0;
    else while (start && m.events[start-1].id>cursor) start--;
    const events=start ? m.events.slice(start) : m.events;
    return {...message,wire:1,peers:message.peers.map(s=>s &&
      [s.name,+s.connected+(s.ready?2:0)+(s.loaded?4:0)]),match:{...m,players:m.players.map(player),
      events:events.map(e=>e.end?[e.id,e.at,e.by,e.gun,e.shot,e.end,e.hits,+e.critical]:
        [e.id,e.at,e.by,e.gun,e.shot])}};
  }
  function expand(packet) {
    if(packet.wire!==1)return packet;
    const {wire,...message}=packet;
    const m=message.match;
    return {...message,peers:message.peers.map(s=>s&&
      ({name:s[0],connected:!!(s[1]&1),ready:!!(s[1]&2),loaded:!!(s[1]&4)})),
      match:{...m,players:m.players.map(read),
        events:m.events.map(([id,at,by,gun,shot,end,hits,critical])=>
          end?{id,at,by,gun,shot,end,hits,critical:!!critical}:{id,at,by,gun,shot})}};
  }
  // Acknowledge only what this seat has actually received. A stream or
  // HTTP response can arrive out of order. An older peer without a cursor
  // continues to receive the full rolling history.
  function since(packet,cursor) {
    const events=packet.match?.events;
    if (!cursor || !events?.length || events[0][0]>cursor) return packet;
    let n=events.length;
    while (n && events[n-1][0]>cursor) n--;
    return {...packet,match:{...packet.match,events:events.slice(n)}};
  }
  // Clients must agree on baked start areas, objective placements and
  // the movement model used by prediction and replay.
  return {VERSION:4,pack,expand,since};
})();
if(typeof module!=='undefined') module.exports=ArenaWire;
