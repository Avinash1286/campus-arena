'use strict';

// This layout is private to the hosted room journal. Keep every simulation
// value at its original precision. A field order change needs a new version.
function record(names) {
  const keys=names.split(' ');
  function pack(value) {
    const count=Object.keys(value).length;
    // A record with extra fields or a gap among its optional fields can
    // always travel as an object. No field has to be guessed on restore.
    if (count>keys.length) return value;
    const row=new Array(count);
    for (let i=0;i<count;i++) {
      if (!Object.hasOwn(value,keys[i])) return value;
      row[i]=value[keys[i]];
    }
    return row;
  }
  function unpack(row) {
    if (!Array.isArray(row)) return row;
    const value={};
    for (let i=0;i<row.length;i++) value[keys[i]]=row[i];
    return value;
  }
  return {pack,unpack};
}

const seat=record('name token send until ready loaded input ack lastInput seen actions lastEdge ackTick compact credit rejoin');
const input=record('seq yaw pitch forward right sprint fire reload jump duck aim third weapon viewTick pulses seenEvent life');
const action=record('seq yaw pitch viewTick weapon deadline duck fire jump reload third');
const player=record('team points x z y yaw pitch vx vz vy grounded grace crouch sprint jumpHeld slide duckHeld '+
  'hp respawn protection away score deaths hits weapon mags ammo cooldown reload equip shots heat ads grenades');
const flight=record('by gun shot lag k x y z vx vy vz dist');
const event=record('id at by gun shot critical end hits');
const tag=record('id at by target gun critical');

// These lists contain records, tuples or null. Reserve numeric markers for
// sparse indices and repeated poses so that a vacant seat stays distinct.
const HOLE=0, SAME=1, UNDEFINED=2;
function mapRows(rows,write,convert) {
  const result=new Array(rows.length);
  for (let i=0;i<rows.length;i++) {
    const row=rows[i];
    if (write && row===undefined) result[i]=Object.hasOwn(rows,i)?UNDEFINED:HOLE;
    else if (!write && row===HOLE) continue;
    else if (!write && row===UNDEFINED) result[i]=undefined;
    else result[i]=row===null ? null : convert(row,i,result);
  }
  return result;
}

function samePose(a,b) {
  if (!b || a.length!==b.length) return false;
  for (let i=0;i<a.length;i++) if (a[i]!==b[i]) return false;
  return true;
}
// Poses already have integer 1/64-unit coordinates. Most movements in one
// tick fit in two signed seven-bit lanes and a small vertical delta. The
// life and crouch values are inherited only if they are exactly unchanged.
// Absolute rows still handle teleports, landings, sparse seats and joins.
const FIRST_DELTA=3;
function delta(p,b) {
  if (!b || p.length!==5 || b.length!==5 || p[4]!==b[4] || p[3]!==b[3])return p;
  const x=p[0]-b[0],y=p[1]-b[1],z=p[2]-b[2];
  if (Math.abs(x)>63 || Math.abs(z)>63 || Math.abs(y)>127 ||
      !Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return p;
  const vertical=y>=0 ? 2*y : -2*y-1;
  return FIRST_DELTA+63+x+((63+z)<<7)+(vertical<<14);
}
function expand(p,b) {
  if (typeof p!=='number' || p<FIRST_DELTA) return p;
  const n=p-FIRST_DELTA,y=n>>14;
  return [b[0]+(n&127)-63,b[1]+((y&1)?-(y+1)/2:y/2),b[2]+((n>>7)&127)-63,b[3],b[4]];
}
function poses(history,write,codec) {
  return mapRows(history,write,(row,tick,restored)=>{
    const previous=(write ? history : restored)[tick-1];
    if (write) {
      const values=mapRows(row,true,(p,i)=>samePose(p,previous?.[i]) ? SAME : codec===2 ? delta(p,previous?.[i]) : p);
      return values.length===previous?.length && values.every(v=>v===SAME) ? SAME : values;
    }
    // Independent arrays preserve the shape of a fresh simulation's history.
    if (row===SAME) return previous.map(p=>p.slice());
    return mapRows(row,false,(p,i)=>p===SAME ? previous[i].slice() : codec===2 ? expand(p,previous?.[i]) : p);
  });
}

function convert(state,write,codec) {
  const op=write?'pack':'unpack';
  const result={...state};
  result.seats=mapRows(state.seats,write,value=>{
    const s={...(write ? value : seat.unpack(value))};
    if (s.input) s.input=input[op](s.input);
    if (s.actions) s.actions=mapRows(s.actions,write,action[op]);
    return write ? seat.pack(s) : s;
  });
  if (state.match) {
    const m=result.match={...state.match};
    if (m.players) m.players=mapRows(m.players,write,player[op]);
    if (m.flights) m.flights=mapRows(m.flights,write,flight[op]);
    if (m.events) m.events=mapRows(m.events,write,event[op]);
    if (m.feed) m.feed=mapRows(m.feed,write,tag[op]);
    if (m.history) m.history=poses(m.history,write,codec);
  }
  return result;
}
function pack(state,codec=2) {
  if (codec!==1 && codec!==2) throw new Error('Unsupported room checkpoint');
  // The SQL prefix guard requires base first. Seat tokens must also remain
  // searchable in the serialized text, including pending rejoin credentials.
  return {base:state.base,codec,...convert(state,true,codec)};
}
function unpack(state) {
  if (!Object.hasOwn(state,'codec')) return state;
  if (state.codec!==1 && state.codec!==2) throw new Error('Unsupported room checkpoint');
  const {codec,...saved}=state;
  return convert(saved,false,codec);
}

// The row key already identifies the room. Store its high-rate motion as
// tuples. Preserve lobby requests, discrete actions and old journals verbatim.
function packCommand(command) {
  if (command.enter || command.actions.length!==1 || command.actions[0].type!=='input') return command;
  const a=command.actions[0];
  const mask=+a.sprint+2*a.fire+4*a.reload+8*a.jump+16*a.duck+32*a.aim+64*a.third;
  return [command.at,command.token,a.round,a.seq,a.yaw,a.pitch,a.forward,a.right,
    mask,a.weapon,a.viewTick,a.pulses,a.seenEvent,a.life];
}
function unpackCommand(row,code) {
  if (!Array.isArray(row)) return row;
  const [at,token,round,seq,yaw,pitch,forward,right,mask,weapon,viewTick,pulses,seenEvent,life]=row;
  const input={type:'input',round,seq,yaw,pitch,forward,right,sprint:!!(mask&1),fire:!!(mask&2),
    reload:!!(mask&4),jump:!!(mask&8),duck:!!(mask&16),aim:!!(mask&32),third:!!(mask&64)};
  if (weapon!=null) input.weapon=weapon;
  if (viewTick!=null) input.viewTick=viewTick;
  if (pulses!=null) input.pulses=pulses;
  if (seenEvent!=null) input.seenEvent=seenEvent;
  if (life!=null) input.life=life;
  return {code,token,actions:[input],at};
}
module.exports={pack,unpack,packCommand,unpackCommand};
