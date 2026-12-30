'use strict';
// Fixed-width bins stay bounded even over long soaks. All delay metrics
// are in milliseconds. Each generator sends only its summed histograms.
const round = n => Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
const sorted = list => [...list].sort((a,b)=>a-b);
function pct(list,q) {
  return list.length ? round(sorted(list)[Math.max(0,Math.ceil(q*list.length)-1)]) : null;
}
class Histogram {
  bins = new Uint32Array(5001);
  total = 0;
  sum = 0;
  max = 0;
  add(value) {
    if (!Number.isFinite(value) || value < 0) return;
    this.total++;
    this.sum += value;
    this.max = Math.max(this.max,value);
    this.bins[Math.min(5000,Math.ceil(value))]++;
  }
  merge(data) {
    this.total += data.total;
    this.max = Math.max(this.max,data.max);
    this.sum += data.sum;
    for (const [i,n] of data.bins) this.bins[i] += n;
  }
  dump() {
    const bins = [];
    this.bins.forEach((n,i)=>{if(n) bins.push([i,n]);});
    return {total:this.total,sum:this.sum,max:this.max,bins};
  }
  pct(q) {
    if (!this.total) return null;
    let left=Math.ceil(this.total*q);
    for (let i=0;i<this.bins.length;i++) if ((left-=this.bins[i])<=0) return i;
    return 5000;
  }
  summary() {
    return {n:this.total,avg:round(this.sum/this.total),p50:this.pct(.5),p95:this.pct(.95),
      p99:this.pct(.99),max:round(this.max)};
  }
}
const counts = () => ({sent:0,replies:0,failed:0,stale:0,bytes:0,ws:0,http:0,
  lost:0,protocol:0,unexpectedClose:0,late:0,shots:0,hits:0,deaths:0,respawns:0,blasts:0,
  jump:0,swaps:0,throws:0,marks:0,localFire:0,rematches:0,tickBack:0,skipped:0,
  playSteps:0,ended:0,missedReport:0,duplicateReport:0});
const metrics = () => Object.fromEntries(['rtt','gap','ack','generatorLag'].map(k=>[k,new Histogram()]));
// Independent windows expose consecutive stalls in an otherwise good soak.
// Windows are per generator. Keep the entire run's pooled histograms above.
function windows(start) {
  let since=start;
  const spans=[];
  let h=metrics(),previous=counts();
  function take(end,totals,active) {
    if(end<=since)return;
    const delta=key=>totals[key]-previous[key];
    const seconds=(end-since)/1000;
    spans.push({end:round((end-start)/1000),seconds:round(seconds),active,
      rtt:h.rtt.summary(),ack:h.ack.summary(),gap:h.gap.summary(),generatorLag:h.generatorLag.summary(),
      snapshots:h.gap.total,requests:delta('replies'),errors:delta('failed'),resets:delta('unexpectedClose'),
      lost:delta('lost'),skipped:delta('skipped'),steps:delta('playSteps'),roundsEnded:delta('rematches'),
      shots:delta('shots'),deaths:delta('deaths')});
    previous={...totals};since=end;h=metrics();
  }
  return {take,spans,due:t=>t-since>=30000,add:(key,ms)=>h[key].add(ms)};
}
function combine(reports) {
  const counters=counts(), distributions=metrics(), seats=[], reasons={};
  let genCpu=0, genMaxCpu=0;
  for (const child of reports) {
    for (const k of Object.keys(counters)) counters[k]+=child.counters[k];
    for (const [k,v] of Object.entries(distributions)) v.merge(child.metrics[k]);
    Object.entries(child.reasons).forEach(([k,n])=>reasons[k]=(reasons[k]||0)+n);
    seats.push(...child.seats);
    genCpu+=child.cpu;
    genMaxCpu=Math.max(genMaxCpu,child.cpu);
  }
  const rates=seats.map(s=>s.hz), ticks=seats.map(s=>s.tickHz);
  const windows=seats.map(s=>s.activeMs);
  const timing=Object.fromEntries(Object.entries(distributions).map(([k,h])=>[k,h.summary()]));
  const pctAbove=(values,min)=>round(100*values.filter(n=>n>=min).length/values.length);
  const result={players:seats.length,active:seats.filter(s=>s.states>0).length,
    hz:{mean:round(rates.reduce((a,b)=>a+b,0)/seats.length),min:Math.min(...rates),
        p05:pct(rates,.05),median:pct(rates,.5),pctAt15:pctAbove(rates,15)},
    tickHz:{min:Math.min(...ticks),p05:pct(ticks,.05),median:pct(ticks,.5),pctAt59:pctAbove(ticks,59)},
    activeMs:{min:Math.min(...windows),median:pct(windows,.5)},
    errorsPct:counters.replies?Math.round(counters.failed/counters.replies*100000)/1000:100,
    timing,counters,reasons,genCpu:round(genCpu),genMaxCpu:round(genMaxCpu),seats};
  return result;
}
function grade(r,seconds) {
  const failed=[];
  if(r.active!==r.players || r.activeMs.min<seconds*650)failed.push('play time');
  if(r.hz.pctAt15<95)failed.push('update rate');
  if(!r.timing.gap.n || r.timing.gap.p95>=100)failed.push('update gap');
  if(!r.timing.rtt.n || r.timing.rtt.p95>=150)failed.push('latency');
  if(r.tickHz.pctAt59<95)failed.push('tick rate');
  if(!r.counters.replies || r.counters.failed*1000>=r.counters.replies)failed.push('errors');
  if(r.counters.lost || r.counters.unexpectedClose || r.counters.protocol || r.counters.tickBack)failed.push('connection or state');
  if(r.counters.skipped/(r.counters.playSteps+r.counters.skipped)>.005 || r.timing.generatorLag.p95>16 ||
    r.genMaxCpu>90)failed.push('generator');
  return failed;
}
module.exports={pct,round,Histogram,metrics,counts,combine,grade,windows};
