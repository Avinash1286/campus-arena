'use strict';
// Keep full traces in their own raw JSON files. The HTML and CSV carry
// comparable per-trial figures so no partial or failed tests disappear.
const fs=require('node:fs');
const path=require('node:path');
const {round}=require('./metrics.cjs');
function family(c) {
  if(c.backend==='node')return c.light?'LAN throughput':'LAN';
  if(c.profile)return 'D1 timings';
  if(c.scenario==='drill')return 'Shot drill';
  if(c.http)return 'HTTP only';
  if(c.delay||c.jitter)return 'Added delay';
  if(c.light)return 'Throughput';
  if(c.seconds>=180)return 'Endurance';
  if(c.seats===2&&c.mode==='solo')return 'Duels';
  if(c.mode!=='flags')return 'Game modes';
  if(c.seats!==8)return 'Other sizes';
  return 'Full rooms';
}
function row(id,test) {
  const {config:c,summary:m,resources:r}=test;
  if(!c)throw Error('Missing config in '+id);
  const generator=test.fail?.includes('generator')||false;
  const a={trial:id,group:family(c),backend:c.backend,scenario:c.scenario,mode:c.mode,
    players:c.rooms*c.seats,rooms:c.rooms,seats:c.seats,seconds:c.seconds,warmupSecs:c.warm,
    jobs:c.jobs,httpOnly:!!c.http,lightClients:!!c.light,profile:!!c.profile,
    addedRTT:c.delay,jitterOneWay:c.jitter,at:test.date,
    result:!m?'Aborted':generator?'Generator':test.pass?'Pass':'Miss',
    reasons:(test.fail||[]).join(', ')||test.error||'',cpuModel:test.system?.cpu||null,
    bundle:test.system?.workerSha||null};
  if(!m)return a;
  if(a.players!==m.players || test.seats.length!==m.players)throw Error('Seat count mismatch in '+id);
  const {timing:t,counters:n}=m;
  return {...a,setupSeconds:test.setup.playingSec,
    freshHz:m.hz.mean,minHz:m.hz.min,p05Hz:m.hz.p05,pctAt15Hz:m.hz.pctAt15,
    tickHz:m.tickHz.median,minTickHz:m.tickHz.min,pctAt59Ticks:m.tickHz.pctAt59,
    minPlaySeconds:round(m.activeMs.min/1000),gapP50:t.gap.p50,gapP95:t.gap.p95,gapP99:t.gap.p99,gapMax:t.gap.max,
    rttMean:t.rtt.avg,rttP50:t.rtt.p50,rttP95:t.rtt.p95,rttP99:t.rtt.p99,rttMax:t.rtt.max,
    ackP50:t.ack.p50,ackP95:t.ack.p95,ackP99:t.ack.p99,ackMax:t.ack.max,
    replies:n.replies,failed:n.failed,errorsPct:m.errorsPct,resets:n.unexpectedClose,
    setupResets:test.setup.warmupResets??(test.fail.includes('setup')?null:0),lost:n.lost,
    badStates:n.protocol,rollbacks:n.tickBack,wsSent:n.ws,httpSent:n.http,
    clientReceivedMiB:round(n.bytes/1048576),serverShots:n.shots,
    drillShots:test.drillExpected??null,drillMismatchedSeats:test.drillDifferences??null,
    deaths:n.deaths,respawns:n.respawns,blasts:n.blasts,rematches:n.rematches,
    dbRevisionPerSec:round((test.after.revisions-test.before.revisions)/(c.seconds+c.warm)),
    appendPerSec:round(test.profile?.append.calls/c.seconds),appendMean:test.profile?.append.avgMs??null,
    appendP95:test.profile?.append.p95??null,compactsPerSec:round(test.profile?.compact.calls/c.seconds),
    peakDBOutstanding:test.profile?.peak??null,
    serverCPU:r.serverCpu,serverRSSMiB:r.serverRssMiB.max,VMcores:r.groupCores,vmStealPct:r.vmStealPct,
    vmIOwaitPct:r.vmIOwaitPct,writeMiBs:r.diskWriteMiBs,
    generatorMaxCPU:m.genMaxCpu,generatorP95:t.generatorLag.p95,
    skippedSteps:n.skipped,skippedPct:round(100*n.skipped/(n.skipped+n.playSteps)),
    remaining:test.cleanup?.rooms??test.cleanup?.clients??null};
}
function rows(folder) {
  const items=fs.readdirSync(folder).filter(f=>f.endsWith('.json'))
    .map(name=>row(name.slice(0,-5),JSON.parse(fs.readFileSync(path.join(folder,name),'utf8'))))
    .sort((a,b)=>a.at.localeCompare(b.at));
  if(!items.length)throw Error('No trial JSON files');
  return items;
}
const quoted=x=>x==null?'':typeof x==='string'?'"'+x.replaceAll('"','""')+'"':x;
function csv(items) {
  const keys=[...new Set(items.flatMap(r=>Object.keys(r)))];
  return [keys.join(','),...items.map(r=>keys.map(k=>quoted(r[k])).join(','))].join('\r\n')+'\r\n';
}
function summarize(items) {
  const groups=new Map();
  for (const item of items) {
    const key=[item.group,item.mode,item.seats,item.rooms,item.addedRTT,item.jitterOneWay].join(' ');
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  return [...groups.values()].map(list=>{
    const a=list[0],good=list.filter(r=>['Pass','Miss'].includes(r.result));
    const med=key=>{
      const v=good.map(r=>r[key]).filter(Number.isFinite).sort((x,y)=>x-y);
      return v.length?round((v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2):null;
    };
    return {group:a.group,mode:a.mode,players:a.players,rooms:a.rooms,seats:a.seats,delay:a.addedRTT,
      completed:good.length,passes:good.filter(x=>x.result==='Pass').length,
      generator:list.filter(x=>x.result==='Generator').length,aborted:list.filter(x=>x.result==='Aborted').length,
      hz:med('freshHz'),rtt:med('rttP95'),gap:med('gapP95'),ack:med('ackP95'),
      tick:med('tickHz'),resets:good.reduce((n,r)=>n+r.resets,0),lost:good.reduce((n,r)=>n+r.lost,0)};
  }).sort((a,b)=>a.group.localeCompare(b.group)||a.players-b.players);
}
function report(input,out) {
  const records=rows(input);
  const elements=JSON.stringify(records).replaceAll('<','\\u003c');
  const html=fs.readFileSync(path.join(__dirname,'report.html'),'utf8').replace('/* EMBEDDED_TRIALS */[]',()=>elements);
  fs.writeFileSync(out+'.html',html);
  fs.writeFileSync(out+'.csv',csv(records));
  fs.writeFileSync(out+'-groups.csv',csv(summarize(records)));
  return records;
}
if(require.main===module) {
  const [, , input,out]=process.argv;
  if(!input)throw Error('Use node summarize.cjs RESULTS_DIRECTORY [REPORT_BASENAME]');
  console.table(summarize(out?report(input,out):rows(input)));
}
module.exports={rows,row,csv,summarize,report,family};
