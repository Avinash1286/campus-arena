'use strict';
// Optional, diagnostic-only wrapper around the unchanged bundled module.
// No response can include room codes or commands here. Only histograms and
// statement counts cross the private loopback diagnostic endpoint.
function profileModule() {
  return `
import deployed from "./index.js";
const reset=()=>({append:counter(),compact:counter(),other:counter(),outstanding:0,maxOutstanding:0});
function counter(){return {calls:0,ms:0,max:0,errors:0,bins:new Array(5001).fill(0)};}
let stats=reset();
function wrap(db) {
  return {prepare(sql){
    const statement=db.prepare(sql);
    const type=sql.startsWith("UPDATE duel_rooms SET state = state ||") ? 'append' :
      sql.startsWith("UPDATE duel_rooms SET state = ? ||") ? 'compact' : 'other';
    return {bind(...params){
      const stmt=statement.bind(...params);
      async function measure(method,args) {
        const start=Date.now(),s=stats,v=s[type];
        s.maxOutstanding=Math.max(s.maxOutstanding,++s.outstanding);
        try{return await stmt[method](...args);}
        catch(err){v.errors++;throw err;}
        finally{
          const diff=Math.max(0,Date.now()-start);
          v.ms+=diff;v.calls++;v.max=Math.max(v.max,diff);
          v.bins[Math.min(5000,diff)]++;s.outstanding--;
        }
      }
      return {first:(...a)=>measure('first',a),run:(...a)=>measure('run',a)};
    }};
  }};
}
function aggregate() {
  const answer={peak:stats.maxOutstanding};
  for(const key of ['append','compact','other']){
    const {calls,ms,max,errors,bins}=stats[key];
    const pct=q=>{let i=0,n=Math.ceil(calls*q);while(i<5000 && (n-=bins[i])>0)i++;return i;};
    answer[key]={calls,avgMs:calls?Math.round(100*ms/calls)/100:null,maxMs:max,errors,
      p50:pct(.5),p95:pct(.95),p99:pct(.99)};
  }
  return answer;
}
export default {fetch(request,env,ctx){
  const url=new URL(request.url);
  if(url.pathname==='/__stress/profile'){
    if(request.method==='POST')stats=reset();
    return Response.json(aggregate());
  }
  return deployed.fetch(request,{DB:wrap(env.DB)},ctx);
}};
`;
}
module.exports={profileModule};
