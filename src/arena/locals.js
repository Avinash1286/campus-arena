'use strict';

// Free roam only. Routes are short loops in campus plan coordinates. The
// first stop is the character's usual spot, off the path through each door.
const ArenaLocals=(()=>{
  const {trace,wrap,clamp}=typeof module!=='undefined' ? require('./movement.js') : ArenaMotion;
  const people=[
    // The white Robotics entrance is at (1044.72,824.98), facing west-northwest.
    {id:'krishna',name:'Krishna',place:'Automation and Incubation Center',color:'#48cbd2',emotion:'curious',
      route:[[1038.1,817.7],[1038.7,811.4]],yaw:-1.15,pace:7,pause:5},
    {id:'rohan',name:'Rohan',place:'Basketball court',color:'#ff9551',emotion:'excited',
      route:[[369,454],[385,438],[356,428]],yaw:-.85,pace:10,pause:1.2},
    {id:'maya',name:'Maya',place:'Student canteen',color:'#f288ae',emotion:'happy',
      route:[[1237.1,457.9],[1238.5,445.3],[1232.8,448.1]],yaw:-1.13,pace:7.5,pause:4.5},
    {id:'nisha',name:'Nisha',place:'Library',color:'#af9bf7',emotion:'sad',
      route:[[512,449],[524,447]],yaw:1.57,pace:5.5,pause:5.6},
    {id:'bikash',name:'Bikash',place:'Bike parking',color:'#f56556',emotion:'angry',
      route:[[650,831],[630,831],[650,834]],yaw:1.25,pace:9.5,pause:1.8},
    {id:'tara',name:'Tara',place:'Main gate',color:'#ffd464',emotion:'confident',
      route:[[723,776],[719,759]],yaw:-2.62,pace:8.5,pause:3.5},
    {id:'gopal',name:'Gopal',place:'A Block workshop',color:'#7cd881',emotion:'amused',
      route:[[811.4,587.4],[801.2,601.3],[807.4,577.6]],yaw:-1.11,pace:8,pause:3}
  ];
  const restingPitch={sad:-.29,angry:-.12,excited:.12,confident:.09};

  function create(world,walker) {
    const actors=people.map(person=>{
      const [x,z]=person.route[0];
      return {...person,npc:true,talking:false,x,z,y:walker.floor([x,z])+world.eye,
        pitch:restingPitch[person.emotion]||0,vx:0,vy:0,vz:0,grounded:true,crouch:0,slide:0,sprint:false,
        team:-1,hp:100,respawn:0,protection:0,weapon:0,ads:0,equip:0,reload:0,shots:0};
    });
    const walks=people.map(person=>({next:1,wait:person.pause,speed:0}));

    // Use the player's eyes, not the third-person camera. A camera peeking
    // around a wall should not allow a conversation through it.
    function nearest(me) {
      let best=null,range=24;
      for(const actor of actors) {
        const x=actor.x-me.x,y=actor.y-me.y,z=actor.z-me.z;
        const d=Math.hypot(x,y,z);
        if(d>range)continue;
        if(d>0 && trace(walker,world,me,[x/d,y/d,z/d],d)<d-.05)continue;
        best=actor;
        range=d;
      }
      return best;
    }

    function update(me,dt,talking) {
      const seconds=clamp(dt,0,100)/1000,near=nearest(me);
      for(let i=0;i<actors.length;i++) {
        const p=actors[i],walk=walks[i];
        p.talking=p===near && p.id===(talking?.id??talking);
        if(!seconds)continue;
        p.vx=p.vz=0;
        const [tx,tz]=p.route[walk.next];
        const dx=tx-p.x,dz=tz-p.z,d=Math.hypot(dx,dz);
        let yaw=people[i].yaw,pitch=restingPitch[p.emotion]||0;
        if(p===near) {
          const x=me.x-p.x,z=me.z-p.z;
          yaw=x||z ? Math.atan2(x,-z) : p.yaw;
          pitch=clamp(Math.atan2(me.y-p.y,Math.hypot(x,z)),-.35,.35);
          walk.speed=0;
        } else {
          walk.wait=Math.max(0,walk.wait-seconds);
          if(!walk.wait)yaw=Math.atan2(dx,-dz);
        }
        const turn=seconds*3.6;
        p.yaw=wrap(p.yaw+clamp(wrap(yaw-p.yaw),-turn,turn));
        p.pitch+=clamp(pitch-p.pitch,-turn,turn);
        if(p===near || walk.wait>0 || Math.abs(wrap(yaw-p.yaw))>.15)continue;

        // Turn before setting off. Brake over the last few steps, then
        // linger longer at home than at intermediate stops.
        walk.speed=Math.min(p.pace,walk.speed+seconds*18,Math.sqrt(36*d));
        const step=d ? Math.min(1,walk.speed*seconds/d) : 0;
        const [x,z]=walker.move([p.x,p.z],dx*step,dz*step);
        p.vx=(x-p.x)/seconds;
        p.vz=(z-p.z)/seconds;
        p.x=x;p.z=z;
        p.y=walker.floor([x,z])+world.eye;
        if(Math.hypot(tx-x,tz-z)<.05) {
          walk.wait=p.pause*(walk.next===0 ? 1 : .55);
          walk.next=(walk.next+1)%p.route.length;
          walk.speed=0;
        }
      }
      return near;
    }
    return {actors,update,nearest};
  }
  return {people,create};
})();
if(typeof module!=='undefined')module.exports=ArenaLocals;
