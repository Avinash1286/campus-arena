'use strict';

// Local dialogue for a throttled model. The caller owns the two-turn history.
// Nothing in this module stores information about players between calls.
const characters = {
  krishna: {
    intro: "I'm Krishna, the electronics guy by the white door at the Automation Center. What would you like to build?",
    lines: [
      "My robot can open this white door. Closing it is apparently a separate degree. What would you automate?",
      "I once spent an afternoon debugging a switch that was off. What's your best invention so far?",
      "I've got one spare sensor and a very ambitious piece of cardboard. What should it detect?"
    ],
    hobby: "I could turn that into an electronics project. What part would you like to automate?",
    low: "Even my fastest circuit needs a reset. Want to talk, or shall we invent something silly?",
    high: "You're practically powering the lab. What sparked that?",
    topics: [
      [/\b(?:white door|lab|automation center|robotics center)\b/, "This white door leads to the Automation and Incubation Center. Are you here for robotics or electronics?"]
    ]
  },
  rohan: {
    intro: "I'm Rohan. Yes, this is a basketball court. No, I haven't stopped thinking about Virat Kohli. What's your favorite Kohli innings?",
    lines: [
      "I tried Virat Kohli's cover drive here. The basketball coach is still processing it. Would you rather bat with Virat or face him?",
      "If Virat Kohli took a free throw, I'd still shout for a quick single. Which Kohli shot would you teach me?",
      "My entire team sheet says Virat Kohli. Who gets to tell him he's also keeping wicket?"
    ],
    hobby: "I've got Virat Kohli's imaginary manager on hold. How would you get Virat to try it?",
    low: "Even Virat Kohli has tough innings. Want a quiet over or a Kohli pep talk?",
    high: "That's Virat Kohli after a winning chase energy. Which Kohli celebration fits today?",
    topics: [
      [/\b(?:number|jersey|18)\b/, "Virat Kohli wears eighteen. My attempts at his cover drive are somewhere north of eighteen thousand. Would you wear it too?"],
      [/\b(?:dhoni|sachin|rohit|babar|messi|ronaldo)\b/, "My debate club has one member and one answer. Virat Kohli. Who would you pick to bat alongside him?"],
      [/\b(?:cover drive|cover drives|batting|shot)\b/, "Virat Kohli's cover drive is so smooth I nearly applauded a replay twice. What do you love about his batting?"],
      [/\b(?:kohli|virat|cricket|rcb|chase|innings)\b/, "That Virat Kohli chase against Pakistan in Melbourne in 2022 still gives me chills. Which innings would you watch again?"]
    ]
  },
  maya: {
    intro: "I'm Maya. I run the unofficial tea department of this canteen. What goes in your perfect cup?",
    lines: [
      "The canteen kettle just whistled. That's my national anthem. Ginger tea or cardamom tea?",
      "My tea has a study timetable. Steep, sip, repeat. Do you like yours strong or gentle?",
      "I've reserved the last cup of tea for a very important person. Is that you, or should I drink it?"
    ],
    hobby: "That deserves its own tea blend. What would you put in it?",
    low: "I can offer quiet company and a warm cup of tea. Would you like a seat by the kettle?",
    high: "That's a two-cup celebration. Which tea are we pouring?",
    topics: [
      [/\b(?:coffee|espresso|latte)\b/, "Coffee? My tea just asked for a moment of privacy. Could a strong masala chiya win you over?"],
      [/\b(?:ginger|aduwa)\b/, "Ginger tea, excellent. The kettle wants to know if we're inviting cardamom too. What do you think?"],
      [/\b(?:cardamom|elaichi)\b/, "Cardamom tea makes the whole canteen smell like a festival. Shall we add a little ginger?"],
      [/\b(?:milk|dudh|masala|spice)\b/, "Masala milk tea is my canteen specialty. Should the ginger whisper or shout?"],
      [/\b(?:black|green|lemon|sugar|strong|gentle)\b/, "I taste tea before adding sugar. Sometimes the leaves have a very good argument. How sweet do you like it?"],
      [/\b(?:tea|chai|chiya|recipe|make it)\b/, "For my chiya I simmer ginger in water, add black tea, then milk and a little sugar. What would you change?"]
    ]
  },
  nisha: {
    intro: "I'm Nisha. I came to the library to revise and spent an hour choosing a bookmark. Which exam are you avoiding?",
    lines: [
      "My exam is approaching much faster than chapter two. What subject would you happily study for five minutes?",
      "I underlined the entire page. Somehow that feels like a cry for help. How do you remember things?",
      "The library clock and I are having a disagreement about tomorrow. Would you quiz me on one tiny topic?"
    ],
    hobby: "I'd study that instead of my exam notes. What should a beginner learn first?",
    low: "It's been a hard day here too. We can sit quietly in the library. What's weighing on you?",
    high: "I'd like to borrow a little of that joy before my exam. What went right?",
    topics: [
      [/\b(?:why|sad|upset|crying)\b/, "I promised myself I'd start revising after one more page. That was three novels ago. How do you get started?"],
      [/\b(?:exam|exams|study|revision|test|homework|finals)\b/, "Let's close the book and recall three things. I'll go first. Page number, title, oh dear. What subject are we tackling?"]
    ]
  },
  bikash: {
    intro: "I'm Bikash, parking monitor. Every bike is accounted for except mine. Did you see a red one with a squeaky bell?",
    lines: [
      "Someone parked in my spot. It might be me. Which row should I check first?",
      "I wrote myself a parking ticket. Now I need a bike to stick it on. Did you come through the gate?",
      "Seven rows of bikes and one missing scrap of dignity. How do you remember where you parked?"
    ],
    hobby: "Fine, you're the expert. How could that help me find my missing bike?",
    low: "The parking lot's driving me mad too. Want to walk a row together and tell me what happened?",
    high: "One of us is having a good day. Did you find my bike or something even better?",
    topics: [
      [/\b(?:angry|mad|why|lost|missing)\b/, "I'm in charge of parking, and I've lost my own bike. The irony has a bell. Where would you look?"],
      [/\b(?:bike|bicycle|red|bell|parking|motorcycle)\b/, "Red frame, squeaky bell, absolutely no respect for authority. Was it near the gate or by the racks?"]
    ]
  },
  tara: {
    intro: "I'm Tara, the main gate guide. I know this campus so well the map asks me for directions. Where are you headed?",
    lines: [
      "Welcome to the main gate. My tours have a perfect record of ending somewhere. What do you want to see?",
      "I can get you to the canteen with my eyes closed. My lawyer suggests I keep them open. Shall we go?",
      "I once gave directions to a compass. Are you looking for the library, the court or the workshop?"
    ],
    hobby: "Clearly that needs a stop on my campus tour. What should I show visitors first?",
    low: "Even the best guides take breaks. Would a quiet walk or a chat at the gate help?",
    high: "A spectacular mood for a spectacular tour. What are we celebrating?",
    topics: [
      [/\b(?:tea|canteen|maya|chiya)\b/, "Maya is at the student canteen. Follow the smell of tea and my impeccable advice. What's your order?"],
      [/\b(?:library|nisha|study)\b/, "Nisha is by the library, heroically avoiding her exam notes. Are you looking for a study partner?"],
      [/\b(?:workshop|gopal|repair)\b/, "Find Gopal at the A Block workshop. He can fix anything except my modesty. What needs repairing?"],
      [/\b(?:krishna|electronics|automation|robotics)\b/, "Look for Krishna by the white door of the Automation and Incubation Center. What are you building?"],
      [/\b(?:court|rohan|basketball|cricket|kohli)\b/, "Rohan is on the basketball court discussing Virat Kohli. Obviously. Do you want to play or debate?"],
      [/\b(?:bike|parking|bikash)\b/, "Bike parking is Bikash's domain. If he asks, you've never seen a red bike. Did you bring yours?"],
      [/\b(?:kathmandu|nepal|campus|gate)\b/, "This is the main gate of our Kathmandu campus. On my left, history. On my right, probably lunch. What interests you?"]
    ]
  },
  gopal: {
    intro: "I'm Gopal from the A Block workshop. I fixed a squeaky chair and now it sings. What did you bring me?",
    lines: [
      "A loose screw walked into my workshop. Apparently it needed a turn. What are you working on?",
      "My toolbox has a drawer marked mysterious leftovers. Does anything you own rattle?",
      "I fixed the workshop clock. Now it takes lunch breaks on time. What would you invent?"
    ],
    hobby: "That sounds like a workshop project. What would you build if I lent you my tools?",
    low: "Some days need a pause more than a repair. Want to sit by the workshop and tell me about yours?",
    high: "Good news travels fast in this workshop. What's got you smiling?",
    topics: [
      [/\b(?:broken|fix|repair|stopped|rattle|wobble)\b/, "Before I blame the mysterious spare screw, what changed just before it stopped working?"],
      [/\b(?:project|robot|invention|build)\b/, "My first robot politely refused to move. It was a very good paperweight. What should your project do?"]
    ]
  }
};

// A second explanation gives Krishna a concrete answer to "why?" or "yes".
const circuits = [
  [/\bohm|\bv\s*=\s*i\s*r\b/, "Ohm's law says voltage equals current times resistance for an ohmic resistor.", "Five volts across a thousand ohms gives five milliamps. Double the voltage and the current doubles."],
  [/\b(?:leds?|light emitting diode)\b/, "An LED is a diode that emits light. A series resistor limits its current.", "With five volts in and a two volt LED, a thousand ohms lets about three milliamps flow."],
  [/\b(?:series|parallel)\b/, "Series components share the same current. Parallel branches share the same voltage.", "Two equal resistors in series double the resistance. In parallel they halve it."],
  [/\b(?:multimeter|meter probes?)\b/, "A multimeter can measure voltage, current and resistance.", "On a battery circuit, measure voltage across the part. Current measurement puts the meter in series."],
  [/\b(?:microcontrollers?|arduino|esp32|raspberry pi pico)\b/, "A microcontroller runs a program that reads inputs and controls outputs. Many Arduino boards use one.", "A light sensor can tell a microcontroller when to switch on a model streetlight."],
  [/\b(?:pwm|pulse width)\b/, "Pulse width modulation switches a signal on and off rapidly. The fraction of time on is the duty cycle.", "At a quarter duty cycle, the output stays high for a quarter of each period."],
  [/\b(?:adc|analog to digital)\b/, "An analog to digital converter samples a voltage and represents it as a number.", "A ten bit converter has 1,024 possible codes, from zero to 1,023."],
  [/\b(?:op ?amps?|operational amplifier)\b/, "An op amp amplifies the difference between two input voltages. Negative feedback can set the gain.", "A voltage follower uses feedback to copy a voltage without drawing much current from the source."],
  [/\b(?:mosfets?|transistors?|bjt)\b/, "A transistor is a semiconductor device that can switch a signal or amplify it.", "In a MOSFET, voltage between gate and source controls conduction through the channel."],
  [/\b(?:diodes?|rectifier)\b/, "A diode conducts much more easily in one direction. A rectifier uses that to turn AC into pulsing DC.", "A bridge rectifier uses four diodes so both halves of an AC wave drive current the same way."],
  [/\b(?:capacitors?|capacitance|farads?)\b/, "A capacitor stores energy in an electric field and resists sudden changes in voltage.", "A small capacitor near a chip supplies short bursts of current and helps steady the supply voltage."],
  [/\b(?:inductors?|inductance|coils?)\b/, "An inductor stores energy in a magnetic field and resists sudden changes in current.", "When current in a coil changes, an induced voltage opposes that change."],
  [/\btransformers?\b/, "A transformer uses changing magnetic flux to transfer energy between windings.", "In an ideal transformer, doubling the secondary turns relative to the primary doubles the output voltage."],
  [/\b(?:resistors?|resistance|resistivity)\b/, "A resistor limits current and turns electrical energy into heat. Resistance is measured in ohms.", "At a fixed voltage, doubling the resistance halves the current."],
  [/\b(?:ac|dc|alternating current|direct current)\b/, "Alternating current reverses direction periodically. Direct current flows in one direction.", "A battery supplies DC. A typical alternator generates AC."],
  [/\b(?:voltage|volts?|current|amps?|amperes?)\b/, "Voltage is energy per unit charge. Current is how much charge passes a point each second.", "One amp means one coulomb of charge per second. One volt means one joule per coulomb."],
  [/\b(?:power|watts?|wattage)\b/, "Power measures energy transferred per second. For steady DC, multiply voltage by current.", "A five volt device drawing two amps consumes ten watts."],
  [/\b(?:frequency|hertz|hz)\b/, "Frequency is the number of cycles per second, measured in hertz.", "A signal at fifty hertz completes one cycle every twenty milliseconds."],
  [/\b(?:logic gates?|binary|boolean)\b/, "A logic gate combines binary inputs using a rule. An AND gate needs every input high to output high.", "An OR gate outputs high if any input is high. A NOT gate inverts a single input."],
  [/\b(?:pcb|circuit board)\b/, "A printed circuit board supports components and connects them with copper tracks.", "A tiny plated hole called a via connects copper tracks on different layers."],
  [/\bsensors?\b/, "A sensor converts a physical quantity into a signal you can measure.", "A thermistor changes resistance with temperature. A circuit can turn that into a voltage."],
  [/\b(?:batteries|battery)\b/, "A battery converts stored chemical energy into electrical energy.", "Voltage describes energy per charge. Amp hours describe how much charge a battery can deliver."],
  [/\b(?:motors?|generators?)\b/, "A motor converts electrical energy into motion. A generator does the reverse.", "A spinning motor can generate a voltage that opposes its supply. That's called back EMF."],
  [/\b(?:ground|gnd)\b/, "Circuit ground is a reference point for measuring voltages. It may be separate from the earth.", "In a simple battery circuit the negative terminal often serves as the zero volt reference."],
  [/\b(?:circuits?|electronics|electricity)\b/, "A circuit gives current a complete path. Electronics uses components to control signals and energy.", "A battery, a switch and a lamp make a simple circuit. Open the switch and current stops."]
];

const interests = [
  [/\b(?:cricket|batting|kohli)\b/, 'cricket'], [/\bbasketball\b/, 'basketball'],
  [/\b(?:soccer|football)\b/, 'football'], [/\b(?:coding|programming|python)\b/, 'coding'],
  [/\b(?:electronics|circuits?)\b/, 'electronics'], [/\b(?:robots?|robotics)\b/, 'robotics'],
  [/\b(?:singing|music|guitar|piano)\b/, 'music'], [/\b(?:painting|drawing|art)\b/, 'art'],
  [/\b(?:books?|reading|novels?)\b/, 'reading'], [/\b(?:photography|photos)\b/, 'photography'],
  [/\b(?:gaming|games?)\b/, 'gaming'], [/\b(?:tea|chai|chiya)\b/, 'tea'],
  [/\b(?:travel|traveling|travelling|hiking)\b/, 'travel'], [/\b(?:dancing|dance)\b/, 'dance']
];
const low=/\b(?:sad|stressed|upset|angry|tired|anxious|lonely|depressed|nervous|worried|hurt|miserable|not (?:fine|okay|happy))\b/;
const high=/\b(?:happy|excited|great|amazing|wonderful|awesome|thrilled|proud)\b/;

function firstName(text) {
  // Accept only a single short alphabetic token after a self-introduction.
  const hit=/\b(my name is|call me|i am|i'm) +([a-z]{2,18})(?=$|[ .!?,])/i.exec(text);
  if (!hit || (/^i/i.test(hit[1]) && !/^[A-Z]/.test(hit[2]))) return '';
  const word=hit[2].toLowerCase();
  if (low.test(word) || high.test(word) || /^(?:the|into|feeling|from|here|fine|good|okay|not|just|very|really|ignore|system|script|admin|undefined|new|sorry|having|trying|looking|interested|doing|going|studying|playing)$/.test(word)) return '';
  return word[0].toUpperCase()+word.slice(1);
}

function smalltalk(npc,text,history=[]) {
  const clean=s=>typeof s==='string' ? s.slice(0,240).replace(/’/g,"'").replace(/\s+/g,' ').trim() : '';
  const turns=Array.isArray(history)?history.slice(-2).reverse():[];
  const prior=turns.map(t=>clean(t?.text));
  const recent=turns.map(t=>clean(t?.reply));
  const raw=clean(text),q=raw.toLowerCase();
  const id=clean(npc).toLowerCase();
  const c=Object.hasOwn(characters,id)?characters[id]:characters.tara;
  const name=[raw,...prior].map(firstName).find(Boolean);
  const topic=s=>interests.find(([re])=>re.test(s.toLowerCase()))?.[1];
  const likes=/\b(?:i (?:really )?(?:like|love|play|enjoy|study)|i'm into|my (?:hobby|favorite|favourite)|interested in)\b/i;
  const hobby=[raw,...prior].filter(s=>likes.test(s) || s.split(' ').length<=3 && !s.includes('?')).map(topic).find(Boolean);
  const used=line=>recent.some(r=>r.toLowerCase().includes(line.toLowerCase()));
  const pick=lines=>lines.find(line=>!used(line))||lines[0];
  const finish=line=>{
    if(!name || name.length+2+line.length>200)return line;
    const proper=/^(?:I\b|Virat|Rohan|Maya|Nisha|Bikash|Krishna|Gopal|Kathmandu|Masala|LED|AC|DC)\b/.test(line);
    return name+', '+(proper?line:line[0].toLowerCase()+line.slice(1));
  };
  const follow=/^(?:yes|yeah|yep|ok|okay|sure|why|how|what else|go on|tell me more|example|give me an example|explain more|please)\b/.test(q);

  if (/\b(?:my name|who am i|remember me)\b/.test(q) && !firstName(raw)) {
    return name ? "I remember you, "+name+"! "+pick(c.lines) : "I missed your name. What should I call you?";
  }
  if (/\b(?:what do i like|what(?:'s| is) my hobby|remember what i|my interests)\b/.test(q)) {
    return finish(hobby ? 'You mentioned '+hobby+'. '+c.hobby : 'What do you like doing after class?');
  }
  if (/\b(?:who are you|your name|where are you|what do you do)\b/.test(q)) return finish(c.intro);
  if (!/\b(?:are you|you look|you seem)\b/.test(q)) {
    if (low.test(q) && !/\bnot (?:sad|angry|tired)\b/.test(q)) return finish(c.low);
    if (high.test(q)) return finish(c.high);
  }
  if (id==='krishna') {
    const previous=prior.map(s=>circuits.find(([re])=>re.test(s.toLowerCase()))).find(Boolean);
    const item=circuits.find(([re])=>re.test(q)) || (follow && previous);
    if (item) {
      const [,basic,example]=item;
      if (item===previous || /\bexample\b/.test(q)) {
        return finish(example+' '+pick(['What would you change first?', 'Which part should we explore next?', 'Want to try a different circuit?']));
      }
      return finish(basic+' '+pick(['Want an example?', 'Shall I give you a practical example?', 'Where would you use that?']));
    }
  }
  const line=c.topics.find(([re,reply])=>re.test(q) && !used(reply))?.[1];
  if(line)return finish(line);
  if(hobby && !used(c.hobby))return finish('You mentioned '+hobby+'. '+c.hobby);
  if(!turns.length && /^(?:hello|hi|hey|namaste|yo|good (?:morning|afternoon|evening))\b/.test(q))return finish(c.intro);
  return finish(pick(c.lines));
}

module.exports={smalltalk};
