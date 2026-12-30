'use strict';

// Local-only movement. The walker and the fixed time step are shared with
// matches, but exploration has no match clock, weapons or network history.
const ArenaRoam=(()=>{
  const motion=typeof module!=='undefined' ? require('./movement.js') : ArenaMotion;
  const {mix,stepMove,direction,pointAt,trace,clamp}=motion;
  function create(world,walker) {
    // Just inside the main gate, with a clear stretch of road ahead and
    // space for the camera between the player and the entrance.
    const x=711.7,z=795.8;
    let current={x,z,y:walker.floor([x,z])+world.eye,yaw:.27,pitch:-.12,
      vx:0,vy:0,vz:0,grounded:true,grace:5,crouch:0,slide:0,sprint:false,jumpHeld:false,duckHeld:false,
      team:-1,hp:100,respawn:0,protection:0,weapon:0,ads:0,equip:0,reload:0,shots:0};
    let previous=current;
    function step({forward,right,yaw,pitch,jump,duck,sprint}) {
      const cmd={forward,right,yaw,pitch,jump,duck,sprint};
      previous=current;
      current=stepMove(walker,world,previous,cmd);
      return {p:current,previous,cmd};
    }
    function sample(now,dt,alpha,yaw,pitch) {
      const me={...current,yaw,pitch};
      for (const k of ['x','y','z','crouch']) me[k]=mix(previous[k],current[k],alpha);
      return {me,players:[me]};
    }
    return {step,sample,get mine(){return current;}};
  }
  function camera(walker,world,me,third) {
    if (!third) return {...me,distance:0};
    // Centre the walking character beneath the sight line and frame the
    // whole stride. Clamp the boom against the actual campus, including
    // low walls, tree trunks and the underside of the basketball hoops.
    const pitch=clamp(me.pitch,-1.2,.95);
    const ray=direction(me.yaw+Math.PI,.12-pitch);
    const distance=clamp(trace(walker,world,me,ray,27,1.1)-.65,0,26);
    return {...me,...pointAt(me,ray,distance),pitch,distance};
  }
  return {create,camera};
})();
if (typeof module!=='undefined') module.exports=ArenaRoam;
