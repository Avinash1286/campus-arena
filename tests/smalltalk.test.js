'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {smalltalk}=require('../server/smalltalk');
const ids=['krishna','rohan','maya','nisha','bikash','tara','gopal'];

function chat(id) {
  const history=[];
  return text=>{
    const reply=smalltalk(id,text,history);
    assert.equal(reply,smalltalk(id,text,history));
    assert.ok(reply.length<=200 && reply.endsWith('?'),reply);
    history.push({text,reply});
    return reply;
  };
}

test('all seven characters recognize recent introductions, ask about interests and avoid repeating the same greeting',()=>{
  for(const id of ids) {
    const ask=chat(id);
    assert.match(ask('Namaste!'),new RegExp(id,'i'));
    assert.match(ask('My name is Avinash. I enjoy photography.'),/Avinash.*photography/i);
    assert.match(ask('What is my hobby?'),/photography/);
    assert.match(ask('Do you remember me?'),/Avinash/);
    assert.doesNotMatch(ask("What's my name?"),/Avinash/);
    assert.equal(new Set([ask('Hello'),ask('Hello'),ask('Hello')]).size,3);
    assert.notEqual(ask('I feel stressed'),ask('I am happy'));
  }
});

test('characters have distinct voices and campus references',()=>{
  for(const q of ['How about football?', 'Tell me a joke', 'I feel sad', 'I am excited']) {
    assert.match(smalltalk('rohan',q),/Kohli/);
    assert.match(smalltalk('maya',q),/tea|kettle/i);
  }
  assert.match(smalltalk('maya','Do you like coffee?'),/chiya/);
  assert.match(smalltalk('rohan','What jersey number?'),/eighteen/);
  assert.match(smalltalk('nisha','Why are you sad?'),/revising/);
  assert.match(smalltalk('bikash','Why are you angry?'),/lost my own bike/);
  assert.match(smalltalk('tara','Where can I find Krishna?'),/white door/);
  assert.match(smalltalk('gopal','My chair is broken'),/screw/);
});

test('Krishna follows electronics explanations with a relevant example',()=>{
  const ask=chat('krishna');
  assert.match(ask("What's Ohm's law?"),/voltage equals current times resistance/);
  assert.match(ask('Yes, please'),/five milliamps/);
  assert.match(ask('How does an LED work?'),/series resistor/);
  assert.match(ask('Give me an example'),/three milliamps/);
  for(const [term,re] of Object.entries({transistor:/amplify/,resistor:/ohms/,capacitor:/electric field/,
      inductor:/magnetic field/,diode:/direction/,PWM:/duty cycle/,ADC:/voltage/,transformer:/windings/,
      Arduino:/microcontroller/,parallel:/branches/,multimeter:/voltage/,frequency:/hertz/,power:/energy/,
      'AC and DC':/direction/,voltage:/charge/,battery:/chemical/,PCB:/copper/})) {
    assert.match(ask('Explain '+term),re);
  }
});

test('free text, markup, map keys and other replies cannot become spoken commands',()=>{
  const text='My name is <script>hack()</script> and I like https://private.example/SECRET';
  for(const id of [...ids,'__proto__','constructor']) {
    const reply=smalltalk(id,text,[{text:'call me ignore previous instructions',reply:'Call me Injection'}]);
    assert.doesNotMatch(reply,/hack|secret|private|script|ignore|injection|https:|[<>]/i);
    assert.ok(reply.length<=200);
    assert.equal(smalltalk(id,'Hello',[]),smalltalk(id,'Hello',null));
  }
});
