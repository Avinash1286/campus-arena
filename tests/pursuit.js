'use strict';

// Use the same map and path search as practice. Real online respawns now break
// the initial sight line, so a fixed aim for the entire round is insufficient.
const world=require('../dist/arena/world.json');
const {layout}=require('../server/duel');
const {trace,clamp}=require('../src/arena/movement');
const {practiceRoute}=require('../src/arena/practice');
const map=layout(world),route=practiceRoute(world,map,clamp);
function shot(me,target) {
  const x=target.x-me.x,z=target.z-me.z,y=target.y-me.y;
  const d=Math.hypot(x,z,y);
  if(trace(map.walker,world,me,[x/d,y/d,z/d],d)<d-.05)return null;
  return {fire:true,aim:true,yaw:Math.atan2(x,-z),pitch:Math.atan2(y,Math.hypot(x,z)),forward:0,right:0};
}
function chase(me,target) {
  const via=route(me,target),x=via.x-me.x,z=via.z-me.z;
  return {forward:clamp(Math.hypot(x,z)/6,.26,1),yaw:Math.atan2(x,-z),right:0,pitch:0};
}
module.exports={chase,shot};
