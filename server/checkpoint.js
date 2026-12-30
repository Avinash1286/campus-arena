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
const input=record('seq yaw pitch forward right sprint fire reload jump duck aim third weapon viewTick pulses seenEvent');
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
function poses(history,write) {
  return mapRows(history,write,(row,tick,restored)=>{
    const previous=(write ? history : restored)[tick-1];
    if (write) {
      const values=mapRows(row,true,(p,i)=>samePose(p,previous?.[i]) ? SAME : p);
      return values.length===previous?.length && values.every(v=>v===SAME) ? SAME : values;
    }
    // Independent arrays preserve the shape of a fresh simulation's history.
    if (row===SAME) return previous.map(p=>p.slice());
    return mapRows(row,false,(p,i)=>p===SAME ? previous[i].slice() : p);
  });
}

function convert(state,write) {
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
    if (m.history) m.history=poses(m.history,write);
  }
  return result;
}
function pack(state) {
  // The SQL prefix guard requires base first. Seat tokens must also remain
  // searchable in the serialized text, including pending rejoin credentials.
  return {base:state.base,codec:1,...convert(state,true)};
}
function unpack(state) {
  if (!Object.hasOwn(state,'codec')) return state;
  if (state.codec!==1) throw new Error('Unsupported room checkpoint');
  const {codec,...saved}=state;
  return convert(saved,false);
}

module.exports={pack,unpack};
