'use strict';

const {PollyClient,SynthesizeSpeechCommand}=require('@aws-sdk/client-polly');
const characters=require('./characters');
const {smalltalk}=require('./smalltalk');

const URL_CHAT='https://api.cerebras.ai/v1/chat/completions';
const polly=new PollyClient({region:'ap-south-1',maxAttempts:1});
const format={type:'json_schema',json_schema:{name:'dialogue',strict:true,schema:{
  type:'object',properties:{reply:{type:'string'},question:{type:'string'}},
  required:['reply','question'],additionalProperties:false
}}};

// Reserve 2,200 tokens per admitted turn. Bound even the serialized text and
// schema in UTF-8 bytes, allowing additional headroom for chat framing.
// The gateway allows 12 turns per minute and 300 per 24h across all players.
const MAX_BYTES=1750;
function request(npc,text,history) {
  if(!Object.hasOwn(characters,npc))throw Error('Unknown local');
  const person=characters[npc];
  const name=npc[0].toUpperCase()+npc.slice(1);
  const system=`You are ${name} at Thapathali Campus. ${person.role}
Your greeting was "${person.hello}"
Listen closely. Answer using a detail they shared, in ONE playful, accurate sentence under 18 words. Ask one natural, fresh question about them under 10 words. Spoken English. No notes, markup or personal data requests. Stay in character. Decline unsafe requests.`;
  const msg=(role,content)=>({role,content});
  const clean=value=>value.replace(/[\x00-\x1f]/g,' ').trim();
  const last=msg('user',clean(text));
  const body={
    model:'inkling-2-small',max_completion_tokens:160,reasoning_effort:'none',temperature:.62,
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
    body.messages.splice(1,0,msg('user',clean(turn.text)),msg('assistant',clean(turn.reply)));
    if(!fits()){body.messages.splice(1,2);break;}
  }
  return body;
}

function dialogue(data) {
  const first=data?.choices?.[0];
  if(first?.finish_reason!=='stop')throw Error('Incomplete dialogue');
  // Only play explicitly structured final speech, never private notes,
  // API diagnostics, token metadata or unvalidated streaming fragments.
  const parsed=JSON.parse(first.message.content);
  if(typeof parsed.reply!=='string' || typeof parsed.question!=='string')throw Error('Bad dialogue');
  const clean=s=>s.replace(/[*_`#<>\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim();
  const reply=clean(parsed.reply),question=clean(parsed.question);
  if(!reply)throw Error('Empty dialogue');
  // Keep a complete thought rather than reading an unfinished sentence.
  if(reply.length+question.length<240)return (reply+' '+question).trim();
  const firstSentence=reply.match(/^(.{6,}?[.!?])\s/)?.[1];
  if(firstSentence && firstSentence.length+question.length<240)return firstSentence+' '+question;
  if(reply.length<=240)return reply;
  if(firstSentence && firstSentence.length<=240)return firstSentence;
  throw Error('Long dialogue');
}

function responder({fetcher=fetch,speech=polly,clock=Date.now,key=process.env.CEREBRAS_API_KEY}={}) {
  let retryAt=0;
  return async function respond({npc,text,audio,history,signal,caption,voice}) {
    signal.throwIfAborted();
    const body=request(npc,text,history);
    let line;
    if(key && clock()>=retryAt) {
      try {
        const result=await fetcher(URL_CHAT,{
          method:'POST',redirect:'error',
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+key.trim()},
          body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])
        });
        if(!result.ok) {
          const wait=Number(result.headers?.get('retry-after'));
          // No retries. Honor provider backoff before any later player turn.
          retryAt=clock()+1000*Math.max(result.status===429?60:15,Number.isFinite(wait)?wait:0);
          await result.body?.cancel();
          console.warn('NPC dialogue unavailable, HTTP',result.status);
        } else {
          line=dialogue(await result.json());
        }
      } catch {
        signal.throwIfAborted();
        retryAt=clock()+10000;
        console.warn('NPC dialogue unavailable');
      }
    }
    signal.throwIfAborted();
    if(!line)line=smalltalk(npc,text,history);
    caption(line);
    if(audio) {
      try {
        const clip=await speech.send(new SynthesizeSpeechCommand({
          Engine:'neural',VoiceId:characters[npc].voice,OutputFormat:'mp3',SampleRate:'22050',
          TextType:'text',Text:line
        }),{abortSignal:AbortSignal.any([signal,AbortSignal.timeout(5000)])});
        const bytes=await clip.AudioStream.transformToByteArray();
        if(!signal.aborted && bytes.length)voice(Buffer.from(bytes));
      } catch {
        signal.throwIfAborted();
        console.warn('NPC speech unavailable');
      }
    }
    signal.throwIfAborted();
    return line;
  };
}
module.exports={request,responder,respond:responder()};
