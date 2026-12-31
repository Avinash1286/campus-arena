'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {request,responder}=require('../server/converse');
const characters=require('../server/characters');
const {people}=require('../src/arena/locals');

const final={reply:'Which LED are you using? Your circuit is giving me trust issues.'};
function result(line=final) {
  return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{
    reasoning:'Private field',content:JSON.stringify(line)
  }}]})};
}
function turn(extra={}) {
  return {npc:'krishna',text:'I have a blue LED.',history:[],signal:new AbortController().signal,
    audio:true,caption:()=>{},voice:()=>{},...extra};
}

test('each local gets changing scene prompts, one fresh spoken line and their own voice',()=>{
  const voices=new Set(),backups=new Set();
  for(const {id} of people) {
    const c=characters[id],g={day:'night',approach:'running'};
    voices.add(c.voice);
    backups.add(c.polly);
    const first=request(id,null,[],g,()=>0);
    const next=request(id,null,[],g,()=>0);
    assert.notEqual(first.messages.at(-1).content,next.messages.at(-1).content);
    assert.match(first.messages.at(-1).content,/night.*running/);
    assert.ok(first.messages[0].content.includes(c.role));
    assert.deepEqual(first.response_format.json_schema.schema.required,['reply']);
    assert.ok(Buffer.byteLength(JSON.stringify(first))<=1750);
    const follow=request(id,'The second option.',[{text:null,reply:'An apple or the entire orchard?'}]);
    assert.deepEqual(follow.messages.slice(1),[
      {role:'assistant',content:'An apple or the entire orchard?'},{role:'user',content:'The second option.'}
    ]);
  }
  assert.equal(voices.size,7);
  assert.deepEqual(backups,new Set(['Matthew','Joey','Kajal','Amy','Brian','Joanna','Arthur']));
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

test('Sarvam preconnects during Inkling and streams only the public caption',async()=>{
  const events=[];
  const run=responder({key:'fake-test-key',fetcher:async(url,options)=>{
    assert.equal(url,'https://api.cerebras.ai/v1/chat/completions');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer fake-test-key');
    assert.ok(!options.body.includes('fake-test-key'));
    events.push('Inkling');
    return result();
  },backup:{send:()=>events.push('unexpected Polly')},sarvamKey:' test-speech ',speech:({key,speaker,voice,signal})=>{
    assert.equal(key,'test-speech');
    assert.equal(speaker,'shubh_enhi_companion');
    assert.ok(signal instanceof AbortSignal);
    events.push('connect');
    return {
      async speak(text) {
        events.push('Sarvam');
        assert.equal(text,final.reply);
        voice(Buffer.from([7,3]));
        voice(Buffer.from([9,5]));
      },
      close(){events.push('close');}
    };
  }});
  const reply=await run(turn({caption:text=>events.push(text),voice:b=>events.push([...b])}));
  assert.deepEqual(events,['connect','Inkling',final.reply,'Sarvam',[7,3],[9,5],'close']);
  assert.equal(reply,final.reply);
});

test('two visits speak different live model outputs, with no microphone or recorded greeting',async()=>{
  const captions=[],speech=[];
  let calls=0;
  const run=responder({key:'test',fetcher:async(url,options)=>{
    assert.match(JSON.parse(options.body).messages.at(-1).content,/morning.*walking/);
    return result({reply:'A brand new thought '+(++calls)+'.'});
  },sarvamKey:'test',speech:({voice})=>({
    async speak(text){speech.push(text);voice(Buffer.from([1]));},close(){}
  })});
  for(const audio of [true,true,false])await run(turn({text:null,audio,
    greeting:{day:'morning',approach:'walking'},caption:t=>captions.push(t)}));
  assert.equal(calls,3);
  assert.deepEqual(captions,[1,2,3].map(i=>'A brand new thought '+i+'.'));
  assert.deepEqual(speech,captions.slice(0,2));
});

test('a rate limit triggers no retries and honors provider backoff across NPCs',async()=>{
  let calls=0,now=0;
  const run=responder({key:'test',clock:()=>now,fetcher:async()=>++calls===1?
    {ok:false,status:429,headers:new Map([['retry-after','120']])}:result()});
  await assert.rejects(run(turn({audio:false})),/unavailable/);
  now=119999;
  await assert.rejects(run(turn({npc:'maya',text:null,greeting:{day:'night',approach:'walking'},
    caption:()=>assert.fail('No scripted greeting during a provider outage')})),/unavailable/);
  assert.equal(calls,1);
  now++;
  const answer=await run(turn({audio:false}));
  assert.equal(answer,final.reply);
  assert.equal(calls,2);
});

test('aborted, malformed and missing-key turns never speak private or partial text',async()=>{
  let calls=0,closed=0;
  const speech=()=>({speak:async()=>calls++,close:()=>closed++});
  const run=responder({key:'test',sarvamKey:'test',speech,fetcher:async()=>result({reasoning:'private'})});
  await assert.rejects(run(turn({caption:()=>calls++})),/unavailable/);
  await assert.rejects(run(turn({signal:AbortSignal.abort()})),{name:'AbortError'});
  await assert.rejects(responder({key:'',sarvamKey:'test',speech,fetcher:async()=>calls++})(turn()),/unavailable/);
  assert.equal(calls,0);
  assert.equal(closed,1);
});

test('unconfigured or failed streams use one Polly clip with the same caption, muted turns skip both',async()=>{
  let connections=0,closed=0,generated=0;
  const captions=[],clips=[],commands=[];
  const backup={async send(cmd,options){
    commands.push(cmd.input);
    assert.ok(options.abortSignal instanceof AbortSignal);
    return {AudioStream:{transformToByteArray:async()=>new Uint8Array([7,3])}};
  }};
  for(const [sarvamKey,audio] of [['test',false],['  ',true],['test',true],['test',true]]) {
    const run=responder({key:'test',sarvamKey,backup,fetcher:async()=>{generated++;return result();},speech:()=>{
      if(++connections===1)throw Error('No connection');
      return {async speak(){throw Error('Stream failed');},close(){closed++;}};
    }});
    assert.equal(await run(turn({audio,caption:text=>captions.push(text),voice:b=>clips.push([...b])})),final.reply);
  }
  assert.equal(generated,4);
  assert.equal(connections,2);
  assert.equal(closed,1);
  assert.deepEqual(captions,Array(4).fill(final.reply));
  assert.deepEqual(clips,[[7,3],[7,3],[7,3]]);
  assert.deepEqual(commands,Array(3).fill({
    Engine:'neural',VoiceId:'Matthew',OutputFormat:'mp3',SampleRate:'22050',TextType:'text',Text:final.reply
  }));
});

test('partial speech never restarts and cancelled streams never trigger the backup',async()=>{
  let backups=0;
  const clips=[];
  for(const interrupt of [false,true]) {
    const controller=new AbortController();
    const run=responder({key:'test',sarvamKey:'test',fetcher:async()=>result(),
      backup:{send:()=>backups++},speech:({voice})=>({
        async speak(){
          if(interrupt)controller.abort();
          else voice(Buffer.from([4]));
          throw Error('Interrupted');
        },close(){}
      })});
    const task=run(turn({signal:controller.signal,voice:b=>clips.push([...b])}));
    if(interrupt)await assert.rejects(task,{name:'AbortError'});
    else assert.equal(await task,final.reply);
  }
  assert.equal(backups,0);
  assert.deepEqual(clips,[[4]]);
});

test('unavailable Polly preserves captions and leaving during a clip cancels its body',async()=>{
  let stopped=0;
  const captions=[],clips=[];
  for(const interrupt of [false,true]){
    const controller=new AbortController();
    const run=responder({key:'test',sarvamKey:'',fetcher:async()=>result(),backup:{
      async send(){
        if(!interrupt)throw Error('Speech offline');
        return {AudioStream:{
          destroy(){stopped++;},
          async transformToByteArray(){controller.abort();return new Uint8Array([3]);}
        }};
      }
    }});
    const task=run(turn({signal:controller.signal,caption:t=>captions.push(t),voice:b=>clips.push(b)}));
    if(interrupt)await assert.rejects(task,{name:'AbortError'});
    else assert.equal(await task,final.reply);
  }
  assert.equal(stopped,1);
  assert.deepEqual(captions,[final.reply,final.reply]);
  assert.deepEqual(clips,[]);
});
