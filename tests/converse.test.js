'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {request,responder}=require('../server/converse');
const characters=require('../server/characters');
const {people}=require('../src/arena/locals');
const greetings=require('../assets/arena/greetings.json');

const final={reply:'Use a 220 ohm resistor.',question:'Which LED are you using?'};
function result(line=final) {
  return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{
    reasoning:'Private field',content:JSON.stringify(line)
  }}]})};
}
function turn(extra={}) {
  return {npc:'krishna',text:'I have a blue LED.',history:[],signal:new AbortController().signal,
    audio:true,caption:()=>{},voice:()=>{},...extra};
}

test('every local has a recorded introduction and their own voice',()=>{
  const voices=new Set();
  for(const {id} of people) {
    const c=characters[id],g=greetings[id];
    voices.add(c.voice);
    assert.equal(g.text,c.hello);
    assert.ok(Buffer.from(g.speech,'base64').length>8000);
    assert.match(c.hello,/\?/);
  }
  assert.equal(voices.size,7);
});

test('requests have a fixed text-only budget, prioritize new turns and preserve unicode',()=>{
  const history=['older','yesterday','today'].map(text=>({text,reply:'That sounds fun!'}));
  for(const {id} of people) {
    const requestBody=request(id,'What did we discuss?',history);
    assert.deepEqual(requestBody.messages.map(s=>s.role),['system','user','assistant','user','assistant','user']);
    assert.equal(requestBody.messages[1].content,'yesterday');
    assert.equal(requestBody.messages[3].content,'today');
    for(const char of ['x','अ','𐐀','"','\\']) {
      const text=char.repeat(240);
      const body=request(id,text,[{text,reply:text},{text,reply:text}]);
      assert.equal(body.model,'inkling-2-small');
      assert.equal(body.max_completion_tokens,160);
      assert.equal(body.reasoning_effort,'none');
      assert.ok(Buffer.byteLength(JSON.stringify(body))<=1750);
      assert.ok(body.messages.at(-1).content.length);
      assert.ok(body.messages.every(m=>typeof m.content==='string' && m.content.isWellFormed()));
    }
  }
  assert.throws(()=>request('constructor','hello',[]));
});

test('one Inkling request, one public caption and one Polly clip with no private fields',async()=>{
  const events=[];
  const run=responder({key:'fake-test-key',fetcher:async(url,options)=>{
    assert.equal(url,'https://api.cerebras.ai/v1/chat/completions');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer fake-test-key');
    assert.ok(!options.body.includes('fake-test-key'));
    events.push('Inkling');
    return result();
  },speech:{send:async cmd=>{
    events.push('Polly');
    assert.equal(cmd.input.TextType,'text');
    assert.equal(cmd.input.Text,final.reply+' '+final.question);
    assert.equal(cmd.input.VoiceId,characters.krishna.voice);
    return {AudioStream:{transformToByteArray:async()=>new Uint8Array([7,3])}};
  }}});
  const reply=await run(turn({caption:text=>events.push(text),voice:b=>events.push([...b])}));
  assert.deepEqual(events,['Inkling',final.reply+' '+final.question,'Polly',[7,3]]);
  assert.equal(reply,events[1]);
});

test('a rate limit triggers no retries and honors provider backoff across NPCs',async()=>{
  let calls=0,now=0;
  const run=responder({key:'test',clock:()=>now,fetcher:async()=>++calls===1?
    {ok:false,status:429,headers:new Map([['retry-after','120']])}:result()});
  const first=await run(turn({audio:false}));
  assert.match(first,/LED|diode/i);
  now=119999;
  await run(turn({npc:'maya',audio:false}));
  assert.equal(calls,1);
  now++;
  const answer=await run(turn({audio:false}));
  assert.equal(answer,final.reply+' '+final.question);
  assert.equal(calls,2);
});

test('aborted, muted, malformed and missing-key turns never speak private or partial text',async()=>{
  let calls=0;
  const speech={send:async()=>calls++};
  const run=responder({key:'test',speech,fetcher:async()=>result({reasoning:'private'})});
  const bad=await run(turn({audio:false}));
  assert.ok(!bad.includes('private'));
  await assert.rejects(run(turn({signal:AbortSignal.abort()})),{name:'AbortError'});
  await responder({key:'',speech,fetcher:async()=>calls++})(turn({audio:false}));
  assert.equal(calls,0);
});
