'use strict';

const assert=require('node:assert/strict');
const {shot,chase}=require('./pursuit');

// Walk the host out of cover using real Worker inputs. Poll both players
// so the stationary guest stays connected during long approaches.
async function approach(start,host,guest,poll,advance) {
  let state=start;
  for(let seq=1;seq<=200;seq++) {
    const [me,target]=state.match.players;
    const aim=shot(me,target);
    if (aim && Math.hypot(me.vx,me.vz)<.01)
      return {seq,shot:{type:'input',round:start.round,...aim}};
    const action=aim ? {...aim,fire:false} : chase(me,target);
    advance(100);
    state=await poll(host,{type:'input',round:start.round,seq,...action});
    assert.equal(state.phase,'play');
    assert.equal(state.ack,seq);
    await poll(guest);
  }
  assert.fail('The host could not reach a clear firing lane in 20 seconds');
}
module.exports={approach};
