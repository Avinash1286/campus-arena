'use strict';
// Creates its own isolated loopback server. No URL, host or credential input.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {fork}=require('node:child_process');
const {createHash}=require('node:crypto');
const {once}=require('node:events');
const {combine,grade,round,pct}=require('./metrics.cjs');
const root=path.resolve(__dirname,'../..'), app=path.join(root,'dist/server/index.js');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const now=()=>performance.timeOrigin+performance.now();
const defaults={backend:'worker',rooms:1,seats:8,seconds:30,warm:5,jobs:2,delay:0,jitter:0,mode:'flags',scenario:'combat',out:'',http:false,profile:false,light:false};
const limits={rooms:[1,128],seats:[2,8],seconds:[5,7200],warm:[1,60],jobs:[1,4],delay:[0,500],jitter:[0,100]};
function options(args) {
  const cfg={...defaults};
  for (const arg of args){
    if(/^--(http|profile|light)$/.test(arg)) {cfg[arg.slice(2)]=true;continue;}
    const [prefix,...tail]=arg.split('='),key=prefix.slice(2),raw=tail.join('=');
    if(!prefix.startsWith('--') || !raw || !Object.hasOwn(cfg,key) || typeof cfg[key]==='boolean')throw Error('Use --key=value, options '+Object.keys(cfg).join(', '));
    if(Object.hasOwn(limits,key)){
      const n=Number(raw),[min,max]=limits[key];
      if(!Number.isInteger(n)||n<min||n>max)throw Error('Out of range for '+key);
      cfg[key]=n;
    } else cfg[key]=raw;
  }
  if(!['worker','node'].includes(cfg.backend)||(cfg.http||cfg.profile)&&cfg.backend!=='worker')throw Error('Invalid backend');
  if(!['combat','drill'].includes(cfg.scenario)||cfg.scenario==='drill'&&cfg.seconds>60)throw Error('Use combat or a drill of at most 60 seconds');
  if(!['solo','teams','posts','shift','flags','collect','mix'].includes(cfg.mode))throw Error('Unknown mode');
  cfg.jobs=Math.min(cfg.jobs,cfg.rooms);
  if(cfg.out && (fs.existsSync(cfg.out)||!cfg.out.endsWith('.json')))throw Error('Specify a new JSON output file');
  return cfg;
}
const read=file=>{try{return fs.readFileSync(file,'utf8').trim();}catch{return '';}};
function processStats(pid){
  const line=read('/proc/'+pid+'/stat').slice(0,1000);
  if(!line)return null;
  const fields=line.slice(line.lastIndexOf(')')+2).split(' ');
  return {ticks:Number(fields[11])+Number(fields[12]),rss:Number(read('/proc/'+pid+'/status').match(/VmRSS:\s+(\d+)/)?.[1]||0)/1024};
}
function findWorkerd(pid=process.pid) {
  if(process.platform!=='linux')return;
  // Small Linux images may not expose the optional task/children file.
  for(const child of fs.readdirSync('/proc').filter(n=>/^\d+$/.test(n))){
    if (read('/proc/'+child+'/comm')!=='workerd')continue;
    const ppid=read('/proc/'+child+'/status').match(/^PPid:\s+(\d+)/m);
    if(ppid && Number(ppid[1])===pid)return Number(child);
  }
}
function usage(pid) {
  const stats=processStats(pid);
  const cgroup=read('/sys/fs/cgroup/cpu.stat');
  const cpu=read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const io=read('/proc/'+pid+'/io');
  const sched=read('/proc/'+pid+'/schedstat').split(' ').map(Number);
  return {at:now(),...stats,microseconds:Number(cgroup.match(/usage_usec (\d+)/)?.[1]),
    write:Number(io.match(/\nwrite_bytes: (\d+)/)?.[1]),steal:cpu[7],iowait:cpu[4],sum:cpu.slice(0,8).reduce((a,b)=>a+b,0),
    runNs:sched[0],waitNs:sched[1],
    throttled:Number(cgroup.match(/nr_throttled (\d+)/)?.[1])};
}
async function create(cfg) {
  if(cfg.backend==='worker') {
    const {Miniflare,Log,LogLevel,convertV4MiniflareOptions}=require('miniflare');
    const source=cfg.profile?{modules:[
      {type:'ESModule',path:path.join(root,'dist/server/diagnostic.js'),contents:require('./profile.cjs').profileModule()},
      {type:'ESModule',path:app}]}:{modules:true,scriptPath:app};
    const opts=convertV4MiniflareOptions({...source,modulesRoot:root,cf:false,
      compatibilityDate:'2026-10-01',host:'127.0.0.1',port:0,
      d1Databases:{DB:'local-arena'},d1Persist:false,log:new Log(LogLevel.ERROR)});
    opts.logRequests=false;
    const mf=new Miniflare(opts);
    try {
      const url=await mf.ready;
      if(url.hostname!=='127.0.0.1')throw Error('Expected localhost');
      const db=await mf.getD1Database('DB');
      const folder=path.join(root,'drizzle');
      const {entries}=JSON.parse(read(path.join(folder,'meta/_journal.json')));
      for(const {tag} of entries)for(const sql of read(path.join(folder,tag+'.sql')).split('--> statement-breakpoint')){
        if(sql.trim())await db.prepare(sql).run();
      }
      return {port:Number(url.port),pid:findWorkerd(),close:()=>mf.dispose(),
        async profile(clear) {
          const res=await fetch(new URL('/__stress/profile',url),{method:clear?'POST':'GET',redirect:'error'});
          if(!res.ok)throw Error('Cannot read local diagnostics');
          return res.json();
        },
        async overview(){
          const info=await db.prepare('SELECT count(*) AS rooms, sum(version) AS revisions, max(length(state)) AS longest, sum(length(state)) AS total FROM duel_rooms').all();
          return {...info.results[0],size:info.meta.size_after};
        }};
    }catch(e){await mf.dispose();throw e;}
  }
  const {createServer}=require('../serve-arena.js'),{attachMultiplayer}=require('../../server/multiplayer');
  const node=createServer(root);
  const clients=attachMultiplayer(node,require('../../dist/arena/world.json'),{origin:'',lan:false});
  node.listen(0,'127.0.0.1');await once(node,'listening');
  return {port:node.address().port,pid:process.pid,overview:async()=>({clients:clients.clients.size}),
    close:async()=>{for(const c of clients.clients)c.terminate();await new Promise(r=>node.close(r));}};
}
const clean=s=>String(s).replace(/[a-f0-9]{8}-[a-f0-9-]{27}/ig,'[redacted]').slice(0,350);
async function run(cfg) {
  const active=[], start=now(), log=(...items)=>console.error(((now()-start)/1000).toFixed(1)+'s',...items);
  const server=await create(cfg);
  let windowStart,sampleTimer,stop;
  const samples=[],snapshots=[];
  const date=new Date().toISOString();
  const headline=cfg.backend+' '+cfg.rooms+'x'+cfg.seats+' '+cfg.scenario+' '+cfg.mode;
  log(headline,'server ready',server.pid||'');
  let bail;
  const failure=new Promise((resolve,reject)=>{bail=reject;});
  const abort=()=>bail(Error('Cancelled'));
  process.once('SIGINT',abort);process.once('SIGTERM',abort);
  const wait=async(event,msec)=>{
    let timer;
    try{
      await Promise.race([failure,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(event+' timed out')),msec);}),
        Promise.all(active.map(child=>child.results[event]?Promise.resolve():once(child.proc,'arena-'+event)))]);
    } finally {clearTimeout(timer);}
  };
  function send(op,args={}) {for(const child of active) if(child.proc.connected)child.proc.send({op,...args});}
  let result;
  try {
    for(let j=0;j<cfg.jobs;j++){
      const proc=fork(path.join(__dirname,'clients.cjs'),[],{stdio:['ignore','ignore','inherit','ipc']});
      const child={proc,results:{}}; active.push(child);
      proc.on('exit',code=>{if(!stop && !child.results.closed)bail(Error('Client '+j+' exited '+code));});
      proc.on('message',msg=>{
        if(msg.event==='sample'){
          snapshots.push({...msg,job:j});
          if(j===0 && (samples.length<13 || samples.length%30<5)) {
            const t=(now()-windowStart)/1000;
            log(headline,'measured',Math.floor(t)+'s',msg.play+' active in generator 1',msg.states+' fresh',msg.failed+' errors');
          }
        }else{child.results[msg.event]=msg;proc.emit('arena-'+msg.event);}
      });
    }
    await wait('spawned',15000);
    for (const [j,c] of active.entries()) {
      const numbers=Array.from({length:cfg.rooms},(_,k)=>k).filter(k=>k%cfg.jobs===j);
      c.proc.send({op:'start',config:{...cfg,out:undefined,port:server.port,numbers}});
    }
    await wait('ready',60000);
    const loaded=now();
    log('all seats loaded, readying');
    send('ready');
    await wait('playing',35000);
    const playing=now();
    const before=await server.overview();
    if(cfg.backend==='worker' && before.rooms!==cfg.rooms)throw Error('Incorrect room count');
    log('all seats playing, warmup',cfg.warm+'s');
    windowStart=now()+1000*cfg.warm;
    send('measure',{begin:windowStart,end:windowStart+cfg.seconds*1000});
    if(cfg.profile){
      await pause(Math.max(0,windowStart-now()-20));await server.profile(true);
    }
    await pause(Math.max(0,windowStart-now()));
    const sample=()=>{const s=usage(server.pid);s.t=round((s.at-windowStart)/1000);samples.push(s);};
    sample();sampleTimer=setInterval(sample,1000);
    await wait('result',cfg.seconds*1000+16000);
    clearInterval(sampleTimer);sample();
    const reports=active.map(c=>c.results.result);
    const metrics=combine(reports);
    const {seats,...summary}=metrics;
    const fail=grade(metrics,cfg.seconds);
    const first=samples[0],last=samples.at(-1);
    const seconds=(last.at-first.at)/1000;
    const rss=samples.map(s=>s.rss).filter(Boolean);
    const drillDifferences=cfg.scenario==='drill'?seats.filter(p=>p.shots!==p.eligible).length:undefined;
    if(drillDifferences)fail.push('drill shots');
    const cpuTicks=first.ticks==null?null:last.ticks-first.ticks;
    const {out,...config}=cfg;
    const system={platform:process.platform,cpu:os.cpus()[0].model,node:process.version,cores:os.cpus().length,
      cpuLimit:read('/sys/fs/cgroup/cpu.max'),memoryLimit:read('/sys/fs/cgroup/memory.max'),
      workerSha:cfg.backend==='worker'?createHash('sha256').update(fs.readFileSync(app)).digest('hex'):undefined};
    const resources={
      serverCpu:cpuTicks===null?null:round(cpuTicks/seconds), // Linux USER_HZ 100
      vmStealPct:round(100*(last.steal-first.steal)/(last.sum-first.sum)),
      vmIOwaitPct:round(100*(last.iowait-first.iowait)/(last.sum-first.sum)),
      diskWriteMiBs:round((last.write-first.write)/1048576/seconds),
      serverMainPct:round((last.runNs-first.runNs)/1e7/seconds),
      serverRunQueuePct:round((last.waitNs-first.waitNs)/1e7/seconds),
      serverRssMiB:{start:round(rss[0]),median:pct(rss,.5),max:rss.length?round(Math.max(...rss)):null,end:round(rss.at(-1))},
      groupCores:round((last.microseconds-first.microseconds)/1e6/seconds),
      throttled:last.throttled-first.throttled,elapsed:round(seconds)};
    const profile=cfg.profile?await server.profile(false):undefined;
    const after=await server.overview();
    const health=reports.flatMap(h=>h.initErrors);
    if(health.length || reports.some(r=>r.socketFailures>r.counters.unexpectedClose))fail.push('setup');
    result={date,system,config,setup:{loadedSec:round((loaded-start)/1000),playingSec:round((playing-start)/1000),health,
        warmupResets:reports.reduce((acc,r)=>acc+r.socketFailures-r.counters.unexpectedClose,0)},
      before,after,summary,resources,profile,pass:!fail.length,fail,drillDifferences,
      drillExpected:cfg.scenario==='drill'?seats.reduce((n,p)=>n+p.eligible,0):undefined,
      seats,rawCounts:reports.map(r=>r.rawCounts),samples,snapshots,
      windows:cfg.seconds>=180?reports.map(r=>r.windows):undefined};
    log(result.pass?'PASS':'FAIL',fail.join(', '),'CPU',resources.serverCpu,'%','Hz',summary.hz.mean,'gap p95',summary.timing.gap.p95,
      'rtt p95',summary.timing.rtt.p95,'shots',summary.counters.shots,'deaths',summary.counters.deaths);
    stop=true;send('close');
    await wait('closed',20000);
    for(let j=0;j<12;j++) {
      const remaining=await server.overview();
      result.cleanup=remaining;
      if(!(remaining.rooms || remaining.clients))break;
      await pause(300);
    }
    if(result.cleanup.rooms || result.cleanup.clients){result.pass=false;result.fail.push('cleanup');}
  }finally{
    stop=true;clearInterval(sampleTimer);
    for(const child of active)if(child.proc.exitCode===null)child.proc.kill();
    await server.close();
    process.removeListener('SIGINT',abort);process.removeListener('SIGTERM',abort);
  }
  return result;
}
if(require.main===module) {
  (async()=>{
    const cfg=options(process.argv.slice(2));
    try {
      const res=await run(cfg);
      if(cfg.out)fs.writeFileSync(cfg.out,JSON.stringify(res,null,2)+'\n',{flag:'wx'});
      else console.log(JSON.stringify(res));
    }catch(e){
      const {out,...config}=cfg;
      if(out)fs.writeFileSync(out,JSON.stringify({date:new Date().toISOString(),pass:false,config,error:clean(e.message)})+'\n',{flag:'wx'});
      throw e;
    }
  })().catch(e=>{console.error(clean(e.stack));process.exitCode=1;});
}
module.exports={options};
