// The hosted version has no sticky sessions. An atomic SQLite append orders
// commands from all eight peers in one round trip. Each Worker simulates the
// same ordered suffix. Saving a checkpoint is off the response path, and can
// never discard another player's concurrent update.
import world from '../dist/arena/world.json' with {type: 'json'};
import rooms from './rooms.js';
import stream from './stream.js';
import checkpoint from './checkpoint.js';
import duel from './duel.js';

const {Room,roomCode,nickname,inputOf,TICK_RATE,VERSION}=rooms;
const IDLE=6500, REJOIN_WINDOW=20_000, TTL=30*60_000, MAX_STEPS=TICK_RATE, MAX_LOG=96*1024;
const connected=()=>{};
const reply=(messages,status=200)=>Response.json({messages},{status,headers:{'Cache-Control':'no-store'}});
const fail=message=>reply([{type:'error',message}]);
const notFound=()=>fail('Room not found. Check the code or ask for a new invite.');
const codePattern=/^[A-Z2-9]{8}$/;
const isToken=s=>typeof s==='string' && /^[0-9a-f-]{36}$/.test(s);
const rowKey=code=>'v2/'+code;
// Streams survive deployment. Keep the original pad indices, objectives
// and pickups for rooms created before campus-wide placements. A new
// room gets the full plan, even if the same Worker also hosts old rooms.
const legacyWorld={...world,spawnPlan:null,cameraGrid:null};

function save(room,base) {
  const {capacity,mode,seats,round,phase,deadline,activity,lastTick,at,match}=room;
  return JSON.stringify(checkpoint.pack({base,capacity,mode,round,phase,deadline,activity,lastTick,at,campus:room.world===world,
    seats:seats.map(s=>s && {...s,send:!!s.send}),match:match?.checkpoint() ?? null},room.codec))+'\n';
}
function load(code,raw) {
  const stored=JSON.parse(raw),state=checkpoint.unpack(stored);
  const map=state.campus || Number.isInteger(state.match?.area) ? world : legacyWorld;
  const room=Object.assign(new Room(code,map,state.at),state);
  // An already connected socket may still run the previous Worker bundle.
  // The room keeps its original journal format through every checkpoint.
  room.codec=stored.codec || 1;
  room.polling=true;
  if (room.match) room.match=duel.createDuel(map,room.match);
  for (const s of room.seats) if (s) s.send=s.send ? connected : null;
  return room;
}
// Keep the current tick for newly received commands. Advancing by timestamps,
// rather than by request count, prevents fast polling from accelerating a round.
function advance(room,now) {
  for (const [i,s] of room.seats.entries()) {
    if (s?.rejoin && now>=s.rejoin.until) delete s.rejoin;
    if (s?.send && now-s.seen>=IDLE) room.disconnect(i,s.seen+IDLE);
  }
  const tick=Math.floor(now*TICK_RATE/1000);
  const previous=Math.max(room.lastTick ?? tick,tick-MAX_STEPS);
  room.lastTick=tick;
  if (room.phase!=='play' && room.phase!=='countdown') {
    room.advance(now);
    return false;
  }
  for (let n=previous+1;n<tick;n++) room.advance(n*1000/TICK_RATE);
  // A 3 s deadline can fall inside a tick. A poll a millisecond before
  // launch must not leave the room in countdown with zero time remaining.
  return tick>previous || (room.phase==='countdown' && now>=room.deadline);
}
function validate(body) {
  const records=body?.messages;
  if (!Array.isArray(records) || records.length>10) return null;
  const first=records[0];
  if (first?.type==='enter') {
    if (records.length!==1) return null;
    if (first.version!==VERSION) return {outdated:true};
    return {enter:true,create:first.create===true,compact:first.compact===true,code:first.code,capacity:first.capacity,mode:duel.rules.find(first.mode).key,
      name:nickname(first.name),token:isToken(first.token) ? first.token : null,
      rejoinId:isToken(first.rejoinId) ? first.rejoinId : null,issued:crypto.randomUUID()};
  }
  if (!isToken(body.token)) return null;
  const actions=[];
  for (const m of records) {
    if (m?.type==='input') {
      const value=inputOf(m);
      if (!value || !Number.isSafeInteger(m.round)) return null;
      actions.push({type:'input',round:m.round,...value});
    } else if (m?.type==='pingMark' || m?.type==='throw') {
      const aim=rooms.aimOf(m);
      if (!aim) return null;
      actions.push(aim);
    } else if (m?.type==='ready') actions.push({type:'ready',value:m.value===true,
      weapon:Number.isInteger(m.weapon) && duel.WEAPONS[m.weapon] ? m.weapon : 0});
    else if (m?.type==='loaded' || m?.type==='leave') actions.push({type:m.type});
    else return null;
  }
  return {code:body.code,token:body.token,actions};
}
function welcome(room,id,restored) {
  return {id,welcome:{type:'welcome',code:room.code,id,token:room.seats[id].token,restored,inviteOrigin:'',stream:typeof WebSocketPair!=='undefined'}};
}
function act(room,command) {
  const now=room.at;
  if (command.enter) {
    // A lost response may be retried after the seat token has rotated. Only
    // the original request can recover that welcome, without resetting play.
    if (command.token) {
      const id=room.seats.findIndex(s=>s?.rejoin?.token===command.token);
      if (id>=0) return room.seats[id].rejoin.id===command.rejoinId ?
        welcome(room,id,true) : {error:'Seat expired. Rejoin using the invite link.'};
    }
    const existing=room.seats.findIndex(s=>s?.send && s.token===command.token);
    if (existing>=0) room.disconnect(existing,now);
    const joined=room.enter(connected,command.name,command.token,now,command.issued);
    if (!joined) return {error:room.playing ? 'Round in progress. Join between rounds.' : 'Room full. All seats are taken.'};
    joined.seat.compact=!!command.compact;
    if (joined.restored && command.rejoinId) {
      joined.seat.rejoin={token:command.token,id:command.rejoinId,until:now+REJOIN_WINDOW};
    }
    return welcome(room,joined.id,joined.restored);
  }
  const id=room.seats.findIndex(s=>s && s.token===command.token);
  if (id<0) return {error:'Seat expired. Rejoin using the invite link.'};
  const seat=room.seats[id];
  if (!seat.send) {
    seat.send=connected;
    seat.until=0;
    if (seat.loaded) room.command(id,{type:'loaded'},now);
  }
  const elapsed=Math.max(0,now-seat.seen);
  seat.credit=Math.min(12,(seat.credit ?? 12)+elapsed/25);
  seat.seen=now;
  if (seat.credit<1 && !command.actions.some(a=>a.type==='leave')) return {id};
  seat.credit--;
  for (const action of command.actions) {
    if (action.type==='leave') {
      room.remove(id,now);
      return {left:true};
    }
    room.command(id,action,now);
  }
  return {id};
}
function execute(room,command) {
  room.at=Math.max(room.at,command.at);
  const step=advance(room,room.at);
  if (room.seats.every(s=>!s)) return {error:'Room expired. Ask for a new invite.'};
  const result=act(room,command);
  if (step) room.advance(room.at);
  return result;
}
function packet(room,result,revision) {
  if (result.error) return fail(result.error);
  if (result.left) return reply([]);
  const seat=room.seats[result.id];
  const state=room.state(room.at);
  state.revision=revision;
  // Never send session tokens, the command log or rewind history to peers.
  const message=room.personalize(seat.compact ? rooms.wire.pack(state,seat.input?.seenEvent) : state,result.id);
  return reply(result.welcome ? [result.welcome,message] : [message]);
}
async function create(db,cmd) {
  const now=Date.now();
  await db.prepare('DELETE FROM duel_rooms WHERE expires_at <= ?').bind(now).run();
  for (let n=0;n<4;n++) {
    const code=roomCode(),room=new Room(code,world,now,cmd.capacity,cmd.mode);
    room.at=now;room.polling=true;
    const result=act(room,cmd);
    const op=await db.prepare('INSERT OR IGNORE INTO duel_rooms (code, version, state, expires_at) VALUES (?, 1, ?, ?)')
      .bind(rowKey(code),save(room,1),now+TTL).run();
    if (op.meta.changes===1) return packet(room,result,1);
  }
  return reply([],503);
}
// A warm Worker often receives consecutive revisions for the same match.
// Treat its local copy as disposable. Only the exact SQL-returned prefix
// proves that this revision extends the simulation. A different checkpoint,
// a cold start or out-of-order delivery always works from the database alone.
const recent=new Map();
function replay(code,row) {
  const cached=recent.get(code);
  recent.delete(code); // exclusive ownership until the response is serialized
  const reuse=cached && cached.version<row.version && row.state.startsWith(cached.raw);
  const lines=(reuse ? row.state.slice(cached.raw.length) : row.state).trimEnd().split('\n');
  const room=reuse ? cached.room : load(code,lines[0]);
  const base=room.base, start=reuse ? cached.start : room.at;
  let result,previous=start;
  for (let k=reuse ? 0 : 1;k<lines.length;k++) {
    previous=room.at;
    result=execute(room,checkpoint.unpackCommand(JSON.parse(lines[k]),code));
  }
  // Only the revision crossing a threshold should attempt the checkpoint.
  // Later crossings retry if an earlier background write never completed.
  // The record and time budgets describe the same checkpoint. If the
  // first compaction is still pending, crossing the other limit does not
  // need another write until either budget reaches its next interval.
  const interval=(at,version)=>Math.max(Math.floor((at-start)/100),Math.floor((version-base)/10));
  const due=interval(room.at,row.version)>interval(previous,row.version-1);
  return {room,base,start,due,result};
}
async function compact(db,room,row,base) {
  if (room.seats.every(s=>!s)) {
    await db.prepare('DELETE FROM duel_rooms WHERE code = ? AND version = ?')
      .bind(rowKey(room.code),row.version).run();
    return;
  }
  // Replacing only the prefix preserves entries appended while this Worker
  // was computing the match. A newer checkpoint always wins.
  const oldPrefix='{"base":'+base+',';
  await db.prepare('UPDATE duel_rooms SET state = ? || substr(state, ?) WHERE code = ? AND instr(state, ?) = 1')
    .bind(save(room,row.version),row.chars+1,rowKey(room.code),oldPrefix).run();
}
async function poll(db,command,ctx) {
  if (!command) return fail('Invalid room request.');
  if (command.outdated) return fail('Refresh to join with the new version.');
  if (command.create) return create(db,command);
  const {code,token}=command;
  if (typeof code!=='string' || !codePattern.test(code)) return notFound();
  const now=Date.now();
  command.at=now;
  const record=JSON.stringify(command)+'\n';
  // SELECT the encoding inside the same atomic append. Existing rooms
  // continue to accept requests from sockets open across a deployment.
  const tuple=checkpoint.packCommand(command);
  const input=tuple!==command;
  const value=input ? 'CASE WHEN instr(substr(state,1,48),\',"codec":2,\')>0 THEN ? ELSE ? END' : '?';
  const args=input ? [JSON.stringify(tuple)+'\n',record] : [record];
  // One SQL command serializes writes. No read/compare/retry race on the hot path.
  const row=await db.prepare(
    'UPDATE duel_rooms SET state = state || '+value+', version = version + 1, expires_at = ? '+
    'WHERE code = ? AND expires_at > ? AND length(state) < ? AND (? = 1 OR instr(state, ?) > 0) '+
    'RETURNING version, state, length(state) AS chars')
    .bind(...args,now+TTL,rowKey(code),now,MAX_LOG,command.enter ? 1 : 0,token || '').first();
  if (!row) {
    const old=await db.prepare('SELECT version, state, length(state) AS chars FROM duel_rooms WHERE code = ? AND expires_at > ?')
      .bind(rowKey(code),now).first();
    if (!old) return notFound();
    if (old.chars<MAX_LOG) return fail('Seat expired. Rejoin using the invite link.');
    const {room,base}=replay(code,old);
    await compact(db,room,old,base);
    return reply([],409);
  }
  const {room,base,start,due,result}=replay(code,row);
  // A poll appended behind the last leave defeats its versioned DELETE. The
  // latest writer must finish cleaning up even when its own token is stale.
  const sync=result.left || room.seats.every(s=>!s);
  if (sync || command.enter || due) {
    const flush=compact(db,room,row,base);
    if (ctx?.waitUntil && !sync) ctx.waitUntil(flush);
    else await flush;
  }
  const response=packet(room,result,row.version);
  if (!sync && !result.error && room.phase==='play') {
    for(const [name,item] of recent) if(now-item.at>2000) recent.delete(name);
    if(recent.size>=8) recent.delete(recent.keys().next().value);
    recent.set(code,{raw:row.state,version:row.version,room,start,at:now});
  }
  return response;
}
export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if (url.pathname==='/api/duel/stream')
      return stream.upgrade(request,(body,tasks)=>poll(env.DB,validate(body),tasks));
    if (url.pathname!=='/api/duel') return env.ASSETS.fetch(request);
    const origin=request.headers.get('Origin');
    if (request.method!=='POST' || (origin && origin!==url.origin)) return fail('Invalid room request.');
    if (Number(request.headers.get('Content-Length'))>8192) return fail('Message too large.');
    let command;
    try {
      const raw=await request.text();
      if (raw.length>8192) return fail('Message too large.');
      command=validate(JSON.parse(raw));
    } catch { return fail('Invalid room request.'); }
    try { return await poll(env.DB,command,ctx); }
    catch (error) {
      console.error('Room storage error',error.name);
      return reply([],503);
    }
  }
};
