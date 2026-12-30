'use strict';

// A stream carries only gameplay updates for one existing seat. Throws
// are scoped to one life and pings include a recent simulation tick.
// Creation, credentials, ready votes, rejoining and leaving remain HTTP
// transactions. If a phone changes networks, unacknowledged pulses can use
// the same room journal over HTTP without opening a second seat.
function serveStream(socket,run) {
  let busy=0,closed=false,key,credit=12,at=Date.now();
  const end=(code,reason)=>{
    closed=true;
    try {socket.close(code,reason);} catch {}
  };
  const send=(id,status,messages=[])=>{
    if (closed) return;
    if (socket.bufferedAmount>32768) return end(1013,'Slow connection');
    try {socket.send(JSON.stringify({id,status,messages}));} catch {end(1011,'Stream interrupted');}
  };
  socket.addEventListener('close',()=>{if (!closed) end(1000,'Session ended');});
  socket.addEventListener('error',()=>end(1011,'Stream interrupted'));
  socket.addEventListener('message',async event=>{
    if(closed)return;
    if (typeof event.data!=='string' || event.data.length>8192) return end(1009,'Message too large');
    let row;
    try {row=JSON.parse(event.data);} catch {return end(1007,'Invalid packet');}
    const {id,code,token,messages}=row||{};
    if (!Number.isSafeInteger(id) || id<=0 || typeof code!=='string' || typeof token!=='string' ||
        !Array.isArray(messages) || messages.length>1 || messages.some(m=>m?.type!=='input' &&
          m?.type!=='throw' && !(m?.type==='pingMark' && Number.isSafeInteger(m.viewTick))))
      return end(1008,'Expected an input update');
    if(!key)key={code,token};
    if(key.code!==code || key.token!==token)return end(1008,'Session changed');
    const now=Date.now();
    credit=Math.min(12,credit+Math.max(0,now-at)/25);
    at=now;
    if(credit<1 || busy>=5) return send(id,503);
    credit--;busy++;
    const tasks=[];
    try {
      const res=await run(row,{waitUntil:task=>tasks.push(task)});
      const data=await res.json();
      send(id,res.status,data.messages);
    } catch {send(id,503);}
    finally {
      busy--;
      // Allow foreground delivery to proceed while the previous journal
      // prefix is checkpointed, keeping this event alive until it settles.
      if(tasks.length)await Promise.allSettled(tasks);
    }
  });
}

function upgrade(request,run) {
  const origin=request.headers.get('Origin');
  if(request.method!=='GET' || request.headers.get('Upgrade')?.toLowerCase()!=='websocket' ||
      typeof WebSocketPair==='undefined')return new Response(null,{status:426});
  if (origin && origin!==new URL(request.url).origin)return new Response(null,{status:403});
  const [client,server]=Object.values(new WebSocketPair());
  server.accept();
  serveStream(server,run);
  return new Response(null,{status:101,webSocket:client});
}
module.exports={upgrade,serveStream};
