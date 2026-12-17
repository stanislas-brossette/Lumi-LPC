import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createEspeak, encodeWav } from '@spelling-creator/spellophone';
import { timelineFromEvents, synthesizeText, naturalAudio, keyAtTime, didacticAudio, synthesizeKeysWithEngine, keyToMnemonic } from '../speech-sync.mjs';

const html = readFileSync('Lumi-LPC-V0.html', 'utf8');
const encoder = {};
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], encoder);
const engine = await createEspeak({ languages: ['fr'], phonemeEvents: 'ipa' });
engine.setVoice('fr');
function packet(text) {
  const result = engine.synthesize(text, { rate: 175, ssml: false, phonemes: false });
  return { ...timelineFromEvents(result, encoder.LPC, 'œ'), wav: new Uint8Array(), result };
}

test('real French audio supplies every key onset, including numbers, clitics and pauses', () => {
  for (const text of ['Bonjour maman !', 'Papa mange une pomme.', 'J’ai acheté 23 croissants pour mes collègues !', 'Les amis arrivent. Bonjour !', 'Un grand éléphant dans le jardin.']) {
    const { keys, times, ipa, result } = packet(text);
    assert.ok(keys.length > 0);
    assert.equal(keys.length, times.length);
    const expected = encoder.LPC.encode(ipa);
    assert.deepEqual(keys.map(k => k.code), Array.from(expected, k => k.code));
    const onsets = result.events.filter(e => e.type === 'phoneme' && e.phoneme).map(e => e.sample / result.sampleRate);
    for (const [i, time] of times.entries()) {
      assert.ok(onsets.includes(time), `key ${i} must use a measured phoneme onset`);
      assert.equal(keyAtTime(times, time), i);
      if (i) assert.equal(keyAtTime(times, time - 0.000001), i - 1);
    }
    assert.equal(keyAtTime(times, result.duration), keys.length - 1);
  }
});

test('default learning playback is substantially slower than ordinary synthesis', () => {
  const text = 'Papa mange une pomme.';
  const normal = engine.synthesize(text, { rate: 175 });
  const natural = packet(text);
  assert.ok(didacticAudio(natural.result, natural, encodeWav).duration / 0.5 > normal.duration * 3);
});

test('French loanwords in -ing use LPC sounds and retain the original word positions', () => {
  const text = 'Après le jogging, les parkings et le poing.';
  const { timeline, result } = synthesizeText(text, engine, encoder.LPC, 'œ');
  const words = timeline.words.map(({ start }, i) => text.slice(start, timeline.words[i + 1]?.start).trim());
  assert.deepEqual(words, ['Après', 'le', 'jogging,', 'les', 'parkings', 'et', 'le', 'poing.']);
  const sound = word => timeline.phones.filter(phone => phone.word === words.indexOf(word)).map(phone => phone.sound).join('');
  assert.equal(sound('jogging,'), 'dʒɔgiŋ');
  assert.equal(sound('parkings'), 'paʁkiŋ');
  assert.equal(sound('poing.'), 'pwɛ̃');
  assert.ok(timeline.keys.some(key => key.c === 'ŋ' && key.shape === 8));
  assert.equal(naturalAudio(result, timeline, encodeWav).clips.length, timeline.keys.length);
});

test('consonant-vowel keys start at their consonant, including across connected words', () => {
  const { keys, times, result } = packet('Papa mange une pomme.');
  assert.deepEqual(keys.map(k => k.ipa), ['pa', 'pa', 'mɑ̃', 'ʒy', 'n', 'pɔ', 'm']);
  const phonemes = result.events.filter(e => e.type === 'phoneme' && e.phoneme);
  assert.equal(times[0], phonemes[0].sample / result.sampleRate);
  assert.equal(times[1], phonemes[2].sample / result.sampleRate);
  assert.equal(times[2], phonemes[4].sample / result.sampleRate);
});

function app(stored = null, reducedMotion = true) {
  const nodes = new Map(), frames = new Map(), timers = new Map(); let id = 0, saved = stored;
  function element() { return { value: '', dataset: {}, style: {}, children: [], handlers: {}, attrs: {}, classList: { toggle() {} },
    addEventListener(name, fn) { this.handlers[name] = fn; }, setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; }, querySelectorAll() { return []; }, replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); }, scrollTo() {} }; }
  const get = name => { if (!nodes.has(name)) nodes.set(name, element()); return nodes.get(name); };
  // A broad [data-view] query would also reach the body and the hand drawings; only nav buttons match the scoped one.
  const body = element(), nav = Object.assign(element(), { className: 'nav-btn', dataset: { view: 'help' } }), drawing = Object.assign(element(), { dataset: { view: 'direct' } });
  const queried = selector => selector === '[data-view]' ? [nav, body, drawing] : selector === '.nav-btn[data-view]' ? [nav] : [];
  get('phrase').value = 'Papa mange une pomme.';
  const audios = [], revoked = [];
  class FakeAudio {
    constructor() { this.currentTime = 0; this.paused = true; audios.push(this); }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; } removeAttribute() {} load() {}
  }
  const context = {
    document: { getElementById: get, querySelectorAll: selector => queried(selector), createElement: element, addEventListener() {}, body },
    localStorage: { getItem: () => stored && JSON.stringify(stored), setItem(key,value) { saved=JSON.parse(value); } }, location: { protocol: 'file:' }, performance: {now:()=>0},
    matchMedia: () => ({ matches: reducedMotion }), addEventListener() {}, Audio: FakeAudio, Blob,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: url => revoked.push(url) },
    setTimeout(fn) { timers.set(++id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); },
  };
  context.window = context; vm.createContext(context);
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInContext(script, context);
  context.location.protocol = 'http:';
  const a = context.LumiTest; const natural = packet(get('phrase').value); a.state.voiceData = didacticAudio(natural.result, natural, encodeWav);
  a.state.keys = a.state.voiceData.keys; a.state.speechModule = { keyAtTime };
  return { ...a, get, frames, timers, audios, revoked, context, body, nav, drawing, saved:()=>saved,
    frame() { const [id, fn] = frames.entries().next().value; frames.delete(id); fn(); } };
}

test('ALPC places « le » on the cheekbone without changing its audio or « la »', () => {
  for (const text of ['Le', 'Le soleil brille.', 'Regarde le chat.']) {
    const { keys, ipa } = packet(text);
    const index = keys.findIndex(k => k.ipa === 'lœ');
    assert.ok(index >= 0, text);
    assert.equal(keys[index].code, '6-b', text);
    assert.equal(encoder.LPC.encode(ipa)[index].code, '6-b', 'editing preserves the gesture');
  }
  assert.equal(packet('La lune brille.').keys[0].code, '6-s');
  const codes = (ipa, schwa) => Array.from(encoder.LPC.encode(ipa, schwa), k => k.code);
  assert.deepEqual(codes('ʒə- lə- la | lˈə-.'), ['1-s', '6-b', '6-s', '6-b']);
  assert.deepEqual(codes('lə ləve lœ lœʁ'), ['6-b', '6-s', '2-t', '6-s', '6-s', '3-s']);
  assert.deepEqual(codes('lə la də', 'ø'), ['6-b', '6-s', '1-b']);
});

test('standalone reader shows the cheekbone for « Le soleil brille »', async () => {
  const a = app({ voice: false });
  a.get('phrase').value = 'Le soleil brille';
  await a.prepare();
  assert.equal(a.state.keys[0]?.code, '6-b');
  assert.equal(a.get('current-meta').textContent, 'Configuration 6 · Pommette');
  assert.match(a.get('reference-points').innerHTML, /class="pulse" cx="254" cy="211"/);
});

test('the standalone lexicon handles common loanwords in -ing and their plurals', () => {
  const { offlinePhonemize } = app();
  const { ipa } = offlinePhonemize('Parking, campings et shopping.');
  assert.equal(encoder.LPC.connectedIpa(ipa), 'paʁkiŋ| kɑ̃piŋe ʃɔpiŋ');
});

test('speed defaults to 1 and preserves saved playback preferences', () => {
  assert.equal(app().state.speed, 1);
  assert.equal(app({ speed: 1 }).state.speed, 1);
  assert.equal(app({ speed: 0.5, speedProfile: 2 }).state.speed, 0.5);
  assert.equal(app({ speed: 0.25, speedProfile: 2 }).state.speed, 0.25);
});

test('each reading mode starts at its own speed and remembers changes separately',async()=>{
 const a=app({speed:1,speedProfile:2,playbackMode:'natural'});
 a.get('phrase').value=''; // Test the mode transition without resynthesizing a phrase.
 assert.equal(a.state.speed,1);
 a.get('playback-mode').value='natural';await a.get('playback-mode').handlers.change();
 assert.equal(a.state.speed,.75);assert.equal(a.get('speed').value,'0.75');
 a.get('speed').value='0.5';a.get('speed').handlers.change();
 a.get('playback-mode').value='didactic';await a.get('playback-mode').handlers.change();
 assert.equal(a.state.speed,1);assert.equal(a.get('speed').value,'1');
 const reloaded=app({...a.saved(),text:'Papa mange une pomme.'});reloaded.get('phrase').value='';
 reloaded.get('playback-mode').value='natural';await reloaded.get('playback-mode').handlers.change();
 assert.equal(reloaded.state.speed,.5);assert.equal(reloaded.get('speed').value,'0.5');
});

test('invalid saved mode speeds fall back independently to their defaults',()=>{
 const a=app({speedProfile:3,speeds:{didactic:100,natural:'0.5'}});
 assert.equal(a.state.speeds.didactic,1);assert.equal(a.state.speeds.natural,.75);
});

test('natural playback follows variable key times through pause, speed changes and isolated replay',async()=>{
 const a=app(),source=packet('Bien. Papa mange une pomme.');
 const d={...source,mode:'natural',soundOffset:0,clips:source.keys.map(()=>new Uint8Array()),clipTimes:source.times.map((t,i)=>i?t:0)};
 a.state.voiceData=d;a.state.keys=d.keys;a.state.playbackMode='natural';
 a.togglePlay();await Promise.resolve();const audio=a.audios[0];
 audio.currentTime=d.times[2];a.frame();assert.equal(a.state.index,2);
 a.togglePlay();assert.equal(audio.paused,true);
 a.get('speed').value='0.5';a.get('speed').handlers.change();assert.equal(audio.currentTime,d.times[2]);
 a.togglePlay();await Promise.resolve();audio.currentTime=d.times[3];a.frame();assert.equal(a.state.index,3);
 a.selectKey(0);await Promise.resolve();assert.equal(a.state.singleKey,true);assert.equal(a.state.index,0);
 a.audios.at(-1).onended();assert.equal(a.state.index,0);assert.equal(a.state.playing,false);
});

test('changing reading mode cancels obsolete preparation and sends the selected mode for manual IPA',async()=>{
 const a=app();a.state.manual=true;a.get('ipa').value='pa';a.get('playback-mode').value='natural';
 let finish,options;
 a.state.speechModule.synthesizePronunciation=(_ipa,_lpc,_schwa,opts)=>{options=opts;return new Promise(resolve=>finish=resolve);};
 const pending=a.get('playback-mode').handlers.change();
 assert.equal(a.state.playbackMode,'natural');assert.equal(options.mode,'natural');assert.equal(a.state.busy,true);
 a.get('ipa').value='fu';a.get('ipa').handlers.input();
 finish(synthesizeKeysWithEngine(encoder.LPC.encode('pa'),engine,encodeWav));await pending;
 assert.equal(a.state.voiceData,null);assert.equal(a.state.keys.length,0);assert.equal(a.state.busy,false);
});

test('visual follows the audio clock at every speed; pause/resume cannot drift', async () => {
  const a = app(); a.togglePlay(); await Promise.resolve();
  const audio = a.audios[0];
  assert.equal(audio.playbackRate, 1);
  assert.equal(a.timers.size, 0, 'no estimated timers alongside audio');
  audio.currentTime = a.state.voiceData.times[3]; a.frame(); assert.equal(a.state.index, 3);
  a.togglePlay(); assert.equal(audio.paused, true); assert.equal(a.frames.size, 0);
  a.get('speed').value = '0.25'; a.get('speed').handlers.change();
  assert.equal(audio.currentTime, a.state.voiceData.times[3]);
  assert.equal(audio.playbackRate, 0.25);
  assert.equal(a.audios.length, 1, 'speed changes do not restart the audio');
  a.togglePlay(); await Promise.resolve();
  // Skip several rendering frames: the next frame must catch up to the sound.
  audio.currentTime = a.state.voiceData.times[6]; a.frame(); assert.equal(a.state.index, 6);
  a.moveTo(1); assert.equal(audio.paused, true); assert.equal(a.frames.size, 0);
  audio.onended(); assert.equal(a.state.index, 1, 'ignore stale ended event');
  assert.equal(a.revoked.length, 1);
});

test('loop reuses timed audio and restarts at the first key', async () => {
  const a = app(); a.state.loop = true; a.togglePlay(); await Promise.resolve();
  a.audios[0].onended(); await Promise.resolve();
  assert.equal(a.audios.length, 2); assert.equal(a.state.index, 0);
  assert.equal(a.audios[1].currentTime, 0); assert.equal(a.frames.size, 1);
  a.stop();
});

test('pending play completion cannot restart animation after pause or navigation', async () => {
  const a = app(); a.togglePlay(); a.togglePlay(); a.togglePlay();
  await Promise.resolve(); assert.equal(a.frames.size, 1);
  a.stop(); assert.equal(a.frames.size, 0);
  const b = app(); b.togglePlay(); b.moveTo(2); await Promise.resolve();
  assert.equal(b.frames.size, 0); assert.equal(b.state.index, 2);
});

test('manual IPA uses audio even when the original text is different or empty', async () => {
  const a=app();a.state.manual=true;a.get('phrase').value='';a.get('ipa').value='fu ʒu | p';
  a.state.speechModule.synthesizePronunciation=async (ipa,LPC,schwa)=>synthesizeKeysWithEngine(LPC.encode(ipa,schwa),engine,encodeWav);
  await a.applyPronunciation('Prononciation appliquée.');
  assert.equal(a.state.busy,false);
  assert.equal(a.get('voice').disabled,false);assert.equal(a.get('voice').checked,true);
  assert.deepEqual(Array.from(a.state.keys,key=>key.ipa),['fu','ʒu','p']);
  assert.equal(a.state.voiceData.clips.length,3);
  a.togglePlay();await Promise.resolve();
  assert.equal(a.audios.length,1);assert.equal(a.timers.size,0);a.stop();
  a.selectKey(2);await Promise.resolve();
  assert.equal(a.state.singleKey,true);assert.equal(a.state.index,2);a.stop();
});

test('direct synthesis covers every LPC consonant, vowel and consonant-vowel combination', () => {
  const consonants=Object.values(encoder.LPC.SHAPES).flatMap(shape=>Array.from(shape.ipa));
  const vowels=Object.values(encoder.LPC.POSITIONS).flatMap(position=>Array.from(position.ipa));
  const ipas=[...consonants,...vowels,...consonants.flatMap(c=>vowels.map(v=>c+v))];
  for(const ipa of ipas){
    let emitted;const checkedEngine={synthesize(...args){emitted=engine.synthesize(...args);return emitted;}};
    const keys=encoder.LPC.encode(ipa),packet=synthesizeKeysWithEngine(keys,checkedEngine,encodeWav);
    assert.equal(packet.clips.length,1,ipa);
    assert.equal(packet.keys[0].ipa,ipa);
    const clip=packet.clips[0],pcm=new Int16Array(clip.buffer,clip.byteOffset+44,(clip.length-44)/2);
    assert.ok(pcm.some(sample=>Math.abs(sample)>8),ipa+' has sound');
    assert.equal(!!packet.warning,ipa.includes('ɥ'));
    const actual=emitted.events.filter(e=>e.type==='phoneme'&&e.phoneme).map(e=>Array.from(encoder.LPC.tokenize(e.phoneme).tokens).join('')).join('');
    assert.equal(actual,ipa.replace('ɥ','y'),'engine must emit the requested sounds');
  }
  assert.equal(keyToMnemonic(encoder.LPC.encode('ʒœ̃')[0]),'Z|W~');
});

test('unsupported manual input blocks audio rather than silently discarding a sound', async () => {
  const a=app();a.state.manual=true;a.get('ipa').value='pa θ';
  await a.applyPronunciation('Prononciation appliquée.');
  assert.equal(a.state.keys.length,0);assert.equal(a.state.voiceData,null);
  assert.match(a.get('status').textContent,/non pris en charge/);
  assert.equal(a.audios.length,0);
});

test('didactic montage gives every key an equal slot with sound after the transition', () => {
  const natural = packet('Papa mange une pomme. Bonjour !');
  const montage = didacticAudio(natural.result, natural, encodeWav);
  const rate = natural.result.sampleRate;
  const slotSamples = Math.round(montage.slotDuration * rate);
  assert.equal(montage.times.length, natural.keys.length);
  assert.ok(montage.slotDuration >= 1.2);
  assert.equal(montage.duration, slotSamples * natural.keys.length / rate);
  for (let i = 0; i < montage.times.length; i++) {
    assert.equal(montage.times[i], i * slotSamples / rate);
    const clip = montage.clips[i];
    assert.equal(clip.length, 44 + slotSamples * 2);
    const samples = new Int16Array(clip.buffer, clip.byteOffset + 44, slotSamples);
    const lead = Math.round(montage.soundOffset * rate);
    assert.ok(samples.subarray(0, lead).every(sample => sample === 0), 'silence while the hand moves');
    assert.ok(samples.subarray(lead).some(sample => sample !== 0), 'each key has audible samples');
    assert.ok(samples.subarray(-Math.round(0.15 * rate)).every(sample => sample === 0), 'time to observe before the next transition');
    const whole = new Int16Array(montage.wav.buffer, montage.wav.byteOffset + 44 + i * slotSamples * 2, slotSamples);
    assert.deepEqual(samples, whole, 'single-key replay has the same sound as sequential playback');
  }
});

test('selecting a key plays only its own slot and preserves its index on completion', async () => {
  const a = app(); a.state.loop = true; a.selectKey(3); await Promise.resolve();
  const audio = a.audios[0];
  assert.equal(a.state.singleKey, true); assert.equal(audio.currentTime, 0);
  audio.currentTime = a.state.voiceData.slotDuration / 2; a.frame();
  assert.equal(a.state.index, 3);
  assert.match(a.get('hand-art').attrs.transform,/rotate\(/);
  audio.onended();
  assert.equal(a.state.index, 3); assert.equal(a.state.playing, false);
  assert.equal(a.audios.length, 1, 'single-key replay does not start the full sequence or loop');
});


test('key audio cuts never include the beginning of the next key', () => {
  const samples = new Int16Array(600);
  samples.fill(1000, 0, 100); samples.fill(2000, 100, 300); samples.fill(3000, 300);
  const montage = didacticAudio({ samples, sampleRate: 1000 }, { times: [0, 0.1, 0.3] }, encodeWav);
  montage.clips.forEach((wav, i) => {
    const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
    assert.equal(Math.max(...pcm), (i + 1) * 1000);
    assert.equal(pcm.filter(sample => sample !== 0).length <= [100, 200, 300][i], true);
  });
});


test('editing manual IPA during audio preparation discards the obsolete audio', async () => {
  const a=app();a.state.manual=true;a.get('ipa').value='pa';
  let finish;
  a.state.speechModule.synthesizePronunciation=()=>new Promise(resolve=>{finish=resolve;});
  const pending=a.applyPronunciation('Préparation');
  assert.equal(a.state.busy,true);
  a.get('ipa').value='fu';a.get('ipa').handlers.input();
  finish(synthesizeKeysWithEngine(encoder.LPC.encode('pa'),engine,encodeWav));
  await pending;
  assert.equal(a.state.voiceData,null);assert.equal(a.state.keys.length,0);
  assert.equal(a.state.busy,false);
});


test('lengthening increases voiced samples rather than just adding silence', () => {
  function activeDuration(samples,rate){
    const first=samples.findIndex(sample=>Math.abs(sample)>8);
    let last=samples.length-1;while(last>first&&Math.abs(samples[last])<=8)last--;
    return (last-first+1)/rate;
  }
  for(const ipa of ['pa','u','ʒu','s','ʃ','m','n','l','ŋ']){
    const keys=encoder.LPC.encode(ipa);
    const before=engine.synthesize('[['+keyToMnemonic(keys[0])+']]',{rate:175,phonemes:true,ssml:false});
    const after=synthesizeKeysWithEngine(keys,engine,encodeWav);
    const wav=after.clips[0],pcm=new Int16Array(wav.buffer,wav.byteOffset+44,(wav.length-44)/2);
    assert.ok(activeDuration(pcm,before.sampleRate)>activeDuration(before.samples,before.sampleRate)*1.25,ipa+' must sustain audible sound');
    assert.equal(after.times[0],0);assert.ok(after.slotDuration>=1.2);
  }
  const stop=engine.synthesize('[[p]]',{rate:175,phonemes:true});
  const held=synthesizeKeysWithEngine(encoder.LPC.encode('p'),engine,encodeWav).clips[0];
  const pcm=new Int16Array(held.buffer,held.byteOffset+44,(held.length-44)/2);
  assert.ok(activeDuration(pcm,stop.sampleRate)<0.15,'a plosive must not turn into a long artificial buzz');
});


test('restored mirror preference also mirrors the reference hand drawings',()=>{
  const a=app({mirror:true});
  assert.match(a.get('avatar-mirror').attrs.transform,/scale\(-1 1\)/);
  assert.match(a.get('shape-reference').innerHTML,/translate\(142 0\) scale\(-1 1\)/);
  assert.match(a.get('shape-reference').innerHTML,/main droite · miroir/);
});

test('eSpeak /y/ before a vowel in the same word becomes the LPC semi-vowel /ɥ/', () => {
  const cases = { 'plyˈi': 'plɥˈi', 'nyˈi': 'nɥˈi', 'yˈit': 'ɥˈit', 'nyˈaʒ': 'nɥˈaʒ', 'tyˈe': 'tɥˈe', 'esyijˈe': 'esɥijˈe',
    'bʁyˈi': 'bʁɥˈi', 'oʒuʁdyˈi': 'oʒuʁdɥˈi', 'kʁyˈɛl': 'kʁyˈɛl', 'tʁyˈɑ̃': 'tʁyˈɑ̃', 'ɡlyˈɑ̃': 'ɡlyˈɑ̃',
    'ty ˈɛ': 'ty ˈɛ', 'statˈy': 'statˈy', 'yn pˈɔm': 'yn pˈɔm', 'ʒə- syˈi.': 'ʒə- sɥˈi.' };
  for (const [espeak, expected] of Object.entries(cases)) assert.equal(encoder.LPC.glides(espeak), expected, espeak);
  assert.deepEqual(Array.from(encoder.LPC.encode(encoder.LPC.glides('plyˈi')), k => k.ipa + ' ' + k.code), ['p 1-s', 'l 6-s', 'ɥi 4-m']);
});

test('real French audio codes ui words with /ɥ/ and keeps every onset measured', () => {
  for (const [text, expected] of [['Pluie', ['p', 'l', 'ɥi']], ['Il fait nuit.', ['i', 'l', 'fɛ', 'n', 'ɥi']], ['Huit', ['ɥi', 't']]]) {
    const { keys, times, ipa, result } = packet(text);
    assert.deepEqual(keys.map(k => k.ipa), expected, text);
    assert.ok(ipa.includes('ɥ') && !/y[iɛ]/.test(ipa), ipa);
    const onsets = result.events.filter(e => e.type === 'phoneme' && e.phoneme).map(e => e.sample / result.sampleRate);
    for (const time of times) assert.ok(onsets.includes(time));
  }
});

test('a repeated key is tapped: the contact ring waits for the hand to come back', () => {
  const a = app(null, false);
  assert.deepEqual(a.state.keys.slice(0, 3).map(k => k.code), ['1-s', '1-s', '5-m'], 'Papa repeats pa');
  a.moveTo(0); a.moveTo(1);
  assert.match(a.get('reference-points').innerHTML, /class="pulse"[^>]*animation-delay:280ms/);
  assert.match(a.get('current-meta').textContent, /clé tapée/);
  a.get('mirror').handlers.click();
  assert.doesNotMatch(a.get('reference-points').innerHTML, /animation-delay/, 'redrawing the same key does not tap again');
  a.moveTo(2);
  assert.doesNotMatch(a.get('reference-points').innerHTML, /animation-delay/);
  assert.doesNotMatch(a.get('current-meta').textContent, /tapée/);
  a.get('speed').value = '0.5'; a.get('speed').handlers.change(); a.moveTo(1);
  assert.doesNotMatch(a.get('reference-points').innerHTML, /animation-delay/, 'arriving from a different key is a transition, not a tap');
  a.moveTo(0);
  assert.match(a.get('reference-points').innerHTML, /animation-delay:560ms/, 'tap slows down with the playback speed');
});

test('reduced motion keeps the tap label but moves nothing', () => {
  const a = app(); a.moveTo(0); a.moveTo(1);
  assert.doesNotMatch(a.get('reference-points').innerHTML, /animation-delay/);
  assert.match(a.get('current-meta').textContent, /clé tapée/);
});

test('real key audio records where each vowel starts, for the mouth', () => {
  const keys = encoder.LPC.encode('pa ʃi bɔ̃ a m f');
  const packet = synthesizeKeysWithEngine(keys, engine, encodeWav);
  assert.equal(packet.marks.length, keys.length);
  for (const [i, key] of keys.entries()) {
    const { vowel, end } = packet.marks[i];
    assert.ok(end > 0.1 && end <= packet.slotDuration - packet.soundOffset, `${key.ipa} end`);
    if (key.c && key.v) assert.ok(vowel > 0 && vowel < end, `${key.ipa} vowel onset`); else assert.equal(vowel, null);
  }
  assert.ok(packet.marks[1].vowel > packet.marks[0].vowel, 'the fricative ch lasts longer than the plosive p before its vowel');
});

test('the mouth follows the audio clock, then shows the key vowel when stepping', async () => {
  const a = app(); a.togglePlay(); await Promise.resolve();
  const audio = a.audios[0], d = a.state.voiceData, visual = a.get('mouth-inner');
  const inner = s => vm.runInContext(`LPCVisual.mouthPaths(LPCVisual.visemeFor(${JSON.stringify(s)})).inner`, a.context);
  audio.currentTime = d.times[0] + d.soundOffset + 0.01; a.frame(); assert.equal(visual.attrs.d, inner('p'), 'lips closed for p');
  audio.currentTime = d.times[0] + d.soundOffset + 0.2; a.frame(); assert.equal(visual.attrs.d, inner('a'), 'open for a');
  audio.currentTime = d.times[2] + d.soundOffset + 0.2; a.frame(); assert.equal(a.state.index, 2); assert.equal(visual.attrs.d, inner('ɑ̃'));
  a.togglePlay(); assert.equal(visual.attrs.d, inner('ɑ̃'), 'pause freezes the mouth');
  a.moveTo(5); assert.equal(visual.attrs.d, inner('ɔ'), 'stepping shows the key vowel');
});

test('voice timeline links every key to the word of the text it comes from', () => {
  const text = 'J’ai acheté 23 croissants, pour l’ami.';
  const { keys, words } = packet(text);
  assert.ok(keys.every(k => Number.isInteger(k.word) && k.word >= 0 && k.word < words.length));
  assert.deepEqual(keys.map(k => k.word), [...keys.map(k => k.word)].sort((a, b) => a - b), 'words advance with the keys');
  const a = app();
  const { words: ranges, keyWord } = a.sentenceFor(text, keys, { text, words });
  const shown = ranges.map(r => text.slice(r.start, r.end));
  assert.deepEqual(shown, ['J’ai', 'acheté', '23', 'croissants', 'pour', 'l’ami'], 'punctuation and spaces are trimmed');
  const byWord = i => keys.filter((_, k) => keyWord[k] === i).map(k => k.ipa).join('');
  assert.equal(byWord(0), 'ʒe'); assert.equal(byWord(2).startsWith('vɛ̃'), true, '23 is read with its own keys');
  assert.equal(byWord(5), 'lami');
});

test('without voice, words match IPA words only when their counts agree', () => {
  const a = app(), encode = ipa => encoder.LPC.encode(ipa);
  const ok = a.sentenceFor('Papa mange une pomme.', encode('papa mɑ̃ʒ yn pɔm|'), null);
  assert.deepEqual(Array.from(ok.keyWord), [0, 0, 1, 1, 2, 3, 3]);
  const off = a.sentenceFor('Tu veux de l’eau', encode('ty vø də l o'), null);
  assert.equal(off.keyWord, null, 'l’eau is one written word but two IPA words: no guess');
  assert.equal(off.words.length, 4, 'the sentence is still shown');
});

test('the tracker shows the sentence and the keys, and follows playback', async () => {
  const a = app(), text = a.get('tracker-text'), ipa = a.get('tracker-ipa');
  a.renderTracker(); a.moveTo(0);
  assert.equal(a.get('tracker').hidden, false);
  const spans = ipa.children.filter(c => c.className === 'k');
  assert.deepEqual(spans.map(s => s.textContent), a.state.keys.map(k => k.ipa));
  assert.ok(text.children.some(c => c.textContent === 'Papa'));
  a.moveTo(3); assert.equal(a.get('tracker-bar').style.width, `${Math.round(3 / (a.state.keys.length - 1) * 10000) / 100}%`);
  spans[5].handlers.click(); assert.equal(a.state.index, 5, 'clicking a sound selects its key');
});

test('clicking anywhere on the page does not stop playback; only nav buttons switch views', async () => {
  const a = app(); a.togglePlay(); await Promise.resolve();
  assert.equal(a.state.playing, true);
  assert.equal(a.body.handlers.click, undefined, 'the body is not a view switch');
  assert.equal(a.drawing.handlers.click, undefined, 'a reference hand drawing is not a view switch');
  assert.equal(a.state.playing, true);
  a.nav.handlers.click(); assert.equal(a.state.playing, false, 'changing view stops playback');
  assert.equal(a.get('view-help').hidden, false); assert.equal(a.get('view-simulator').hidden, true);
});

test('connected speech groups existing liaison and enchainement consonants with following vowels',()=>{
 const text='il a réussi son examen',p=packet(text);
 assert.equal(p.ipa,'ila ʁeysi sɔ̃nɛgzamɛ̃|');
 assert.deepEqual(p.keys.map(k=>k.ipa),['i','la','ʁe','y','si','sɔ̃','nɛ','g','za','mɛ̃']);
 const la=p.keys.find(k=>k.ipa==='la'),ne=p.keys.find(k=>k.ipa==='nɛ');
 assert.deepEqual([la.word,la.wordEnd],[0,1]);assert.deepEqual([ne.word,ne.wordEnd],[3,4]);
 const onsets=p.result.events.filter(e=>e.type==='phoneme'&&e.phoneme).map(e=>e.sample/p.result.sampleRate);
 for(const t of p.times)assert.ok(onsets.includes(t));
 const a=app();const tracker=a.sentenceFor(text,p.keys,{...p,text});
 assert.equal(tracker.keyWord[1],0);assert.equal(tracker.keyWordEnd[1],1);
 const enc=ipa=>Array.from(encoder.LPC.encode(ipa),k=>k.ipa);
 assert.deepEqual(enc('il a ʁeysi sɔ̃n ɛgzamɛ̃'),p.keys.map(k=>k.ipa));
 assert.deepEqual(enc('il | a'),['i','l','a']);
 assert.deepEqual(enc('il a'),['i','la']);
 for(const phrase of ['Il. A.','Un haricot et un héros.','Et un ami.']){
  const q=packet(phrase);
  const original=q.result.events.filter(e=>e.type==='phoneme'&&e.phoneme).flatMap(e=>Array.from(encoder.LPC.tokenize(e.phoneme).tokens).filter(s=>s!=='¦'&&s!=='|')).join('');
  assert.equal(q.keys.map(k=>k.ipa).join(''),original,'no consonant may be added for '+phrase);
 }
 assert.ok(!packet('Il. A.').keys.some(k=>k.ipa==='la'));
});
