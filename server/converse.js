'use strict';

const {openSpeech}=require('./sarvam');
const {PollyClient,SynthesizeSpeechCommand}=require('@aws-sdk/client-polly');
const characters=require('./characters');

const URL_CHAT='https://api.cerebras.ai/v1/chat/completions';
const polly=new PollyClient({region:'ap-south-1',maxAttempts:1});
const format={type:'json_schema',json_schema:{name:'dialogue',strict:true,schema:{
  type:'object',properties:{reply:{type:'string'}},
  required:['reply'],additionalProperties:false
}}};

// Reserve 2,200 tokens per admitted turn. Bound even the serialized text and
// schema in UTF-8 bytes, allowing additional headroom for chat framing.
// The gateway allows 12 turns per minute and 300 per 24h across all players.
const MAX_BYTES=1750;
const angles=[
  'Dare them to settle a petty dispute.',
  'Confess a ridiculous mistake and recruit them as an accomplice.',
  'Start a mock sales pitch with one terrible catch.',
  'Offer two absurd choices and demand a verdict.',
  'Make a wildly overconfident prediction about their plans.',
  'Start mid-argument with an object. Drag them into it.',
  'Give them a backhanded compliment about their entrance.'
];
// Rotate creative prompts only. Never reuse a player's words across sockets.
const lastCue=new Map();
function pick(pool,previous,random) {
  const choices=pool.filter(s=>s!==previous);
  return choices[Math.floor(random()*choices.length)];
}
function opening(npc,{day,approach},random) {
  const last=lastCue.get(npc);
  const prop=pick(characters[npc].props,last?.prop,random);
  const angle=pick(angles,last?.angle,random);
  lastCue.set(npc,{prop,angle});
  return `Silent scene cues (${day==='golden'?'sunset':day}, visitor ${approach}, ${prop}). Don't label the visitor or announce the time. Open with ONE quick line they can answer. ${angle} 8 to 16 words.`;
}
function request(npc,text,history=[],greeting,random=Math.random) {
  if(!Object.hasOwn(characters,npc))throw Error('Unknown local');
  const person=characters[npc];
  const name=npc[0].toUpperCase()+npc.slice(1);
  const system=`You are ${name} at Thapathali Campus. ${person.role}
You're a smartass who secretly cares. Tease their choices. Be kind about distress. Use everyday spoken English, short and specific. No stock greetings, introductions, filler, nicknames, stage directions, prying or unsafe advice.${greeting?'':`
Answer their actual point accurately first. Use a detail or callback. Sometimes ask a pointed follow-up, sometimes let the punchline land. Don't repeat a lead or joke. Max two short sentences.`}`;
  const msg=(role,content)=>({role,content});
  const clean=value=>value.replace(/[\x00-\x1f]/g,' ').trim();
  const last=msg('user',greeting?opening(npc,greeting,random):clean(text));
  const body={
    model:'inkling-2-small',max_completion_tokens:160,reasoning_effort:'none',temperature:greeting ? .98 : .79,
    response_format:format,messages:[msg('system',system),last]
  };
  const fits=()=>Buffer.byteLength(JSON.stringify(body))<=MAX_BYTES;
  if(!fits()) {
    // A 240-character message may be much larger in UTF-8. Keep a whole
    // code point at the end, even when a keyboard supplies emoji.
    const points=[...last.content];
    while(points.length && !fits()){points.pop();last.content=points.join('');}
    if(!last.content)throw Error('Message too long');
  }
  for(const turn of history.slice(-2).reverse()) {
    const previous=[msg('assistant',clean(turn.reply))];
    if(turn.text!==null)previous.unshift(msg('user',clean(turn.text)));
    body.messages.splice(1,0,...previous);
    if(!fits()){body.messages.splice(1,previous.length);break;}
  }
  return body;
}

function dialogue(data) {
  const first=data?.choices?.[0];
  if(first?.finish_reason!=='stop')throw Error('Incomplete dialogue');
  // Only play explicitly structured final speech, never private notes,
  // API diagnostics, token metadata or unvalidated streaming fragments.
  const parsed=JSON.parse(first.message.content);
  if(typeof parsed.reply!=='string')throw Error('Bad dialogue');
  const clean=s=>s.replace(/[*_`#<>\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim();
  const reply=clean(parsed.reply);
  if(!reply)throw Error('Empty dialogue');
  // Keep a complete thought rather than reading an unfinished sentence.
  if(reply.length<=240)return reply;
  const firstSentence=reply.match(/^(.{6,239}[.!?])\s/)?.[1];
  if(firstSentence && firstSentence.length<=240)return firstSentence;
  throw Error('Long dialogue');
}

async function pollyClip(client,npc,line,signal) {
  const abortSignal=AbortSignal.any([signal,AbortSignal.timeout(5000)]);
  const {AudioStream}=await client.send(new SynthesizeSpeechCommand({
    Engine:'neural',VoiceId:characters[npc].polly,OutputFormat:'mp3',SampleRate:'22050',
    TextType:'text',Text:line
  }),{abortSignal});
  // The SDK returns when headers arrive. Cancel the body too if the player leaves.
  const stop=()=>AudioStream.destroy?.();
  abortSignal.addEventListener('abort',stop,{once:true});
  try {
    if(abortSignal.aborted)stop();
    abortSignal.throwIfAborted();
    const bytes=await AudioStream.transformToByteArray();
    abortSignal.throwIfAborted();
    if(!bytes.length)throw Error('No audio');
    return Buffer.from(bytes);
  } finally {
    abortSignal.removeEventListener('abort',stop);
  }
}

function responder({fetcher=fetch,speech=openSpeech,backup=polly,clock=Date.now,
  key=process.env.CEREBRAS_API_KEY,sarvamKey=process.env.SARVAM_API_KEY}={}) {
  let retryAt=0;
  async function generate(body,signal) {
    try {
      const result=await fetcher(URL_CHAT,{
        method:'POST',redirect:'error',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+key.trim()},
        body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])
      });
      if(result.ok)return dialogue(await result.json());
      const wait=Number(result.headers?.get('retry-after'));
      // No retries. Honor provider backoff before any later player turn.
      retryAt=clock()+1000*Math.max(result.status===429?60:15,Number.isFinite(wait)?wait:0);
      await result.body?.cancel();
      console.warn('NPC dialogue unavailable, HTTP',result.status);
    } catch {
      signal.throwIfAborted();
      retryAt=Math.max(retryAt,clock()+10000);
      console.warn('NPC dialogue unavailable');
    }
    throw Error('Live dialogue unavailable');
  }
  return async function respond({npc,text,audio,history,greeting,signal,caption,voice}) {
    signal.throwIfAborted();
    if(!key?.trim() || clock()<retryAt)throw Error('Live dialogue unavailable');
    const body=request(npc,text,history,greeting);
    // Overlap the WebSocket handshake with inference. Only the validated
    // caption is sent to Sarvam, never the player's prompt or history.
    let stream,started=false;
    try {
      if(audio && sarvamKey?.trim()) {
        try {
          stream=speech({key:sarvamKey.trim(),speaker:characters[npc].voice,signal,
            voice:chunk=>{
              if(signal.aborted || !chunk.length)return;
              started=true;
              voice(chunk);
            }});
        } catch {console.warn('NPC streaming unavailable');}
      }
      const line=await generate(body,signal);
      signal.throwIfAborted();
      caption(line);
      if(stream) {
        try {await stream.speak(line);}
        catch {
          signal.throwIfAborted();
          console.warn('NPC streaming interrupted');
        }
      }
      // Never replay a line after the player has heard any part of it.
      // Both providers share this turn's single caption and quota reservation.
      signal.throwIfAborted();
      if(audio && !started) {
        try {
          const clip=await pollyClip(backup,npc,line,signal);
          signal.throwIfAborted();
          voice(clip);
        } catch {
          signal.throwIfAborted();
          console.warn('NPC fallback speech unavailable');
        }
      }
      signal.throwIfAborted();
      return line;
    } finally {
      stream?.close();
    }
  };
}
module.exports={request,responder,respond:responder()};
