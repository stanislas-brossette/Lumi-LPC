import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { encodeWav, createEspeak } from '@spelling-creator/spellophone';
import { inventory } from '../scripts/key-inventory.mjs';
import { readVoiceBank, synthesizeKeysWithBank, synthesizeKeys, keyAtTime } from '../speech-sync.mjs';

const manifest = JSON.parse(readFileSync('voices/manifest.json'));
const wav = readFileSync('voices/siwis-keys.wav');
const buffer = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength);
const bank = readVoiceBank(manifest, buffer);
const pcm = wav => new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);

// Later targeted repairs are substituted only when reconstructing older baselines.
const extraBefore=JSON.parse(readFileSync('tests/fixtures/voice-extraordinaire-before.json'));
const extraWav=readFileSync('tests/fixtures/voice-extraordinaire-before.wav');
const consonantFixture=JSON.parse(readFileSync('tests/fixtures/voice-stops-before.json'));
const consonantWav=readFileSync('tests/fixtures/voice-stops-before.wav');
const archivedNg=consonantFixture.keys['pass-after-ŋ'];
const previousNg=consonantWav.subarray(44+archivedNg.start*2,44+(archivedNg.start+archivedNg.length)*2);
function beforeNg(ipa,current){
 return ipa==='ŋ'?previousNg:current;
}
function beforeExtra(ipa,current){
 const e=extraBefore.keys[ipa];
 return e?extraWav.subarray(44+e.start*2,44+(e.start+e.length)*2):beforeNg(ipa,current);
}

test('neural bank covers every LPC sound and CV without extra or missing units', () => {
  assert.equal(inventory.length, 329);
  assert.deepEqual(Object.keys(manifest.keys).sort(), inventory.map(k => k.ipa).sort());
  assert.equal(createHash('sha256').update(wav).digest('hex'), manifest.audioSha256);
  assert.equal(bank.sampleRate, 22050);
  let cursor = 0;
  for (const key of inventory) {
    const entry = manifest.keys[key.ipa];
    assert.equal(entry.start, cursor);
    const clip = bank.samples.subarray(entry.start, entry.start + entry.length);
    assert.ok(clip.some(s => Math.abs(s) > 100), key.ipa + ' must be audible');
    assert.ok(clip.every(s => Math.abs(s) < 32767), key.ipa + ' must not clip');
    assert.ok(entry.end > 0.03 && entry.end < 2, key.ipa + ' duration');
    if (key.c && key.v) assert.ok(entry.vowel > 0 && entry.vowel < entry.end, key.ipa + ' onset');
    else assert.equal(entry.vowel, null);
    cursor += entry.length;
  }
  assert.equal(cursor, bank.samples.length);
});

test('neural montage keeps the exact keys, repeats, clock, vowel marks and isolated replays', () => {
  const byIpa = Object.fromEntries(inventory.map(k => [k.ipa, k]));
  const keys = ['pa', 'pa', 'bɔ̃', 'ʒu', 'ʁ', 'ɥi', 'œ̃', 'ŋ'].map(s => byIpa[s]);
  const packet = synthesizeKeysWithBank(keys, bank, encodeWav);
  assert.equal(packet.keys, keys);
  assert.equal(packet.voice, 'Piper · Siwis');
  assert.equal(packet.warning, '');
  assert.equal(packet.clips.length, keys.length);
  assert.ok(packet.slotDuration >= 1.2);
  assert.deepEqual(packet.clips[0], packet.clips[1]);
  for (const [i, key] of keys.entries()) {
    assert.ok(Math.abs(packet.times[i] - i * packet.slotDuration) < 1 / bank.sampleRate);
    assert.equal(keyAtTime(packet.times, packet.times[i]), i);
    const entry = manifest.keys[key.ipa];
    assert.deepEqual(packet.marks[i], { vowel: entry.vowel, end: entry.end });
    const clip = pcm(packet.clips[i]);
    const lead = Math.round(packet.soundOffset * bank.sampleRate);
    assert.ok(clip.subarray(0, lead).every(s => s === 0), 'hand transition precedes sound');
    assert.ok(clip.subarray(lead + entry.length).every(s => s === 0), 'observation follows sound');
    assert.ok(clip.subarray(lead, lead + entry.length).some(s => Math.abs(s) > 100));
    assert.equal(clip.length, pcm(packet.wav).length / keys.length);
  }
});

test('isolated stops retain a short release burst instead of a sustained fricative-like sound', () => {
  const rms = x => Math.sqrt(x.reduce((sum, s) => sum + s * s, 0) / x.length);
  for (const ipa of ['p', 'b', 't', 'd', 'k', 'g']) {
    const entry = manifest.keys[ipa];
    assert.equal(entry.source, 'carrier', ipa);
    assert.ok(entry.end > 0.03 && entry.end < 0.15, ipa + ' must stay brief');
    const clip = bank.samples.subarray(entry.start, entry.start + entry.length);
    const split = clip.length - Math.round(0.025 * bank.sampleRate);
    assert.ok(rms(clip.subarray(split)) > 1.5 * rms(clip.subarray(0, split)), ipa + ' release must emerge from the closure');
  }
  // This is an acoustic regression check, not proof of the perceived place of articulation.
  assert.equal(manifest.keys.v.source, 'isolated', 'do not replace the sustained /v/ with a stop');
  const before = JSON.parse(readFileSync('tests/fixtures/voice-stops-before.json'));
  assert.ok(manifest.keys.b.end < before.keys.b.end / 3, 'regression: the reported /b/ used to last 310 ms');
  const fixture = readFileSync('tests/fixtures/voice-stops-before.wav');
  const previous = readVoiceBank(before, fixture.buffer.slice(fixture.byteOffset, fixture.byteOffset + fixture.byteLength));
  const a = before.keys.v, b = manifest.keys.v;
  assert.deepEqual(bank.samples.subarray(b.start, b.start + b.length), previous.samples.subarray(a.start, a.start + a.length), 'the /v/ sample must remain unchanged');
});

test('corrupt banks and missing keys are rejected instead of playing mismatched audio', () => {
  assert.throws(() => readVoiceBank(manifest, buffer.slice(0, 50)), /incomplète/);
  assert.throws(() => readVoiceBank({ ...manifest, sampleRate: 16000 }, buffer), /incomplète/);
  const invalid = { ...manifest, keys: { pa: { start: -1, length: 10, vowel: null, end: 1 } } };
  assert.throws(() => readVoiceBank(invalid, buffer), /invalides/);
  assert.throws(() => synthesizeKeysWithBank([{ ipa: 'unknown' }], bank, encodeWav), /absent/);
});

test('network or missing-clip failure falls back to eSpeak for the whole sequence and can retry', async () => {
  const engine = await createEspeak({ languages: ['fr'], phonemeEvents: 'ipa' });
  engine.setVoice('fr');
  const keys = inventory.filter(k => ['pa', 'ɥi'].includes(k.ipa));
  for (const load of [async () => { throw new TypeError('offline'); }, async () => ({ ...bank, manifest: { ...manifest, keys: {} } })]) {
    const packet = await synthesizeKeys(keys, engine, encodeWav, load);
    assert.equal(packet.voice, 'eSpeak NG');
    assert.equal(packet.clips.length, keys.length);
    assert.match(packet.warning, /secours eSpeak/);
    assert.match(packet.warning, /ɥ/);
  }
  const retry = await synthesizeKeys(keys, engine, encodeWav, async () => bank);
  assert.equal(retry.voice, 'Piper · Siwis');
});

test('reported /to/ uses a contextual stop-vowel excerpt instead of the long isolated attack', () => {
  const before = JSON.parse(readFileSync('tests/fixtures/voice-stops-before.json'));
  const entry = manifest.keys.to;
  assert.equal(entry.source, 'carrier');
  assert.equal(entry.phonemes, 'ʒə dˈi tˈo .');
  assert.ok(entry.vowel < before.keys.to.vowel / 2);
  assert.ok(entry.end > entry.vowel + .04, 'retain the vowel after the stop');
  assert.ok(entry.end < before.keys.to.end);
});

test('the consonant pass preserves all other units and reproduces the archived cuts',()=>{
  const report=JSON.parse(readFileSync('voices/consonant-audit.json'));
  assert.equal(report.units.length,21);
  const fixture=readFileSync('tests/fixtures/voice-stops-before.wav');
  assert.equal(createHash('sha256').update(fixture).digest('hex'),report.fixtureAudioSha256);
  const meta=JSON.parse(readFileSync('tests/fixtures/voice-stops-before.json'));
  const archive=readVoiceBank(meta,fixture.buffer.slice(fixture.byteOffset,fixture.byteOffset+fixture.byteLength));
  const changed=new Set(report.units.filter(r=>r.status==='replaced').map(r=>r.ipa));
  assert.equal(changed.size,10);
  const hash=createHash('sha256');
  for(const [ipa,entry] of Object.entries(manifest.keys)){
    const sample=bank.samples.subarray(entry.start,entry.start+entry.length);
    if(changed.has(ipa)){
      if(ipa==='ŋ')continue; // Superseded by the Siwis cut, tested below.
      const saved=meta.keys['pass-after-'+ipa];
      assert.deepEqual(sample,archive.samples.subarray(saved.start,saved.start+saved.length),ipa);
      assert.equal(entry.vowel,null);
      if(entry.source==='carrier-eu')assert.ok(entry.sourceEnd<entry.supportVowelOnset,'stop before the supporting vowel');
      if(entry.source==='espeak-eu')assert.equal(entry.sourceEnd,entry.supportVowelOnset);
    }else if(ipa==='y'){
      hash.update(readFileSync('tests/fixtures/voice-y-before.wav').subarray(44));
    }else if(ipa==='pa'){
      // The later /pa/ repair is checked separately; reconstruct this pass's baseline.
      hash.update(readFileSync('tests/fixtures/voice-pa-before.wav').subarray(44));
    }else hash.update(beforeExtra(ipa,new Uint8Array(sample.buffer,sample.byteOffset,sample.byteLength)));
  }
  assert.equal(hash.digest('hex'),report.unmodifiedPcmSha256,'319 units must remain bit-identical');
});

test('isolated /ŋ/ uses a voiced Siwis coda in both playback modes',()=>{
 const entry=manifest.keys['ŋ'];
 assert.equal(entry.source,'carrier');
 assert.match(entry.phonemes,/paʁkˈiŋ a/);
 assert.equal(entry.vowel,null);
 assert.equal(entry.sourceEnd-entry.sourceStart,entry.length);
 const clip=bank.samples.subarray(entry.start,entry.start+entry.length);
 assert.notDeepEqual(wav.subarray(44+entry.start*2,44+(entry.start+entry.length)*2),previousNg);
 assert.ok(entry.end>=.12&&entry.end<.15,'retain an audible coda instead of the earlier 48 ms cut');
 const lastVoicedPortion=clip.subarray(Math.round(.075*bank.sampleRate),Math.round(.115*bank.sampleRate));
 const rms=Math.sqrt(lastVoicedPortion.reduce((sum,s)=>sum+s*s,0)/lastVoicedPortion.length);
 assert.ok(rms>.04*32768,'the added tail must contain audible sound');
 const minLag=Math.round(bank.sampleRate/320),maxLag=Math.round(bank.sampleRate/200);
 const voicing=Math.max(...Array.from({length:maxLag-minLag+1},(_,index)=>{
  const lag=minLag+index;
  let dot=0,energy=0,shiftedEnergy=0;
  for(let i=0;i<lastVoicedPortion.length-lag;i++){
   const a=lastVoicedPortion[i],b=lastVoicedPortion[i+lag];
   dot+=a*b;energy+=a*a;shiftedEnergy+=b*b;
  }
  return dot/Math.sqrt(energy*shiftedEnergy);
 }));
 assert.ok(voicing>.7,'the extended tail must stay voiced');
 const keys=['pa','ʁ','ki','ŋ'].map(ipa=>inventory.find(key=>key.ipa===ipa));
 for(const mode of ['didactic','natural']){
  const packet=synthesizeKeysWithBank(keys,bank,encodeWav,mode);
  assert.equal(packet.voice,'Piper · Siwis');
  assert.equal(packet.warning,'');
  const audio=pcm(packet.clips.at(-1)),lead=Math.round(packet.soundOffset*bank.sampleRate);
  const fade=Math.round(.005*bank.sampleRate);
  assert.ok(clip.subarray(fade,clip.length-fade).every((s,i)=>s===audio[lead+fade+i]),
   'the player preserves the Siwis excerpt between its edge fades');
 }
});

test('/pa/ keeps the closure before the vowel and changes no other audio unit',()=>{
 const before=JSON.parse(readFileSync('tests/fixtures/voice-pa-before.json'));
 const entry=manifest.keys.pa;
 assert.equal(entry.source,'carrier');assert.equal(entry.phonemes,'ʒə dˈi pˈa .');
 const clip=bank.samples.subarray(entry.start,entry.start+entry.length);
 const rms=x=>Math.sqrt(x.reduce((sum,s)=>sum+s*s,0)/x.length);
 assert.ok(entry.vowel>.06&&entry.vowel<entry.end);
 assert.ok(rms(clip.subarray(0,Math.round(.06*bank.sampleRate)))<.12*rms(clip),'keep the quiet closure before the release');
 const hash=createHash('sha256');
 for(const [ipa,e] of Object.entries(manifest.keys))if(ipa!=='pa'){
  const samples=bank.samples.subarray(e.start,e.start+e.length);
  // Reconstruct the earlier /pa/ baseline before the later /y/ repair.
  hash.update(ipa==='y'?readFileSync('tests/fixtures/voice-y-before.wav').subarray(44):beforeExtra(ipa,new Uint8Array(samples.buffer,samples.byteOffset,samples.byteLength)));
 }
 assert.equal(hash.digest('hex'),before.unmodifiedPcmSha256,'328 other units unchanged');
});


test('/y/ is cropped from a sustained carrier and preserves the other 328 units',()=>{
 const before=JSON.parse(readFileSync('tests/fixtures/voice-y-before.json'));
 const original=readFileSync('tests/fixtures/voice-y-before.wav');
 assert.equal(createHash('sha256').update(original).digest('hex'),before.audioSha256);
 const entry=manifest.keys.y;
 assert.equal(entry.source,'carrier');assert.equal(entry.phonemes,'ʒə dˈi ˈy .');
 assert.equal(entry.lengthScale,2);assert.equal(entry.vowel,null);
 assert.equal(entry.sourceEnd-entry.sourceStart,entry.length);
 const meta=JSON.parse(readFileSync('tests/fixtures/voice-stops-before.json'));
 const wav=readFileSync('tests/fixtures/voice-stops-before.wav');
 const archive=readVoiceBank(meta,wav.buffer.slice(wav.byteOffset,wav.byteOffset+wav.byteLength));
 const saved=meta.keys['pass-after-y'];
 const clip=bank.samples.subarray(entry.start,entry.start+entry.length);
 assert.deepEqual(clip,archive.samples.subarray(saved.start,saved.start+saved.length));
 assert.notDeepEqual(new Uint8Array(clip.buffer,clip.byteOffset,clip.byteLength),original.subarray(44));
 assert.ok(entry.sourceEnd<meta.keys['pass-context-y'].length);
 const hash=createHash('sha256');
 for(const [ipa,e] of Object.entries(manifest.keys))if(ipa!=='y'){
  const samples=bank.samples.subarray(e.start,e.start+e.length);
  hash.update(beforeExtra(ipa,new Uint8Array(samples.buffer,samples.byteOffset,samples.byteLength)));
 }
 assert.equal(hash.digest('hex'),before.unmodifiedPcmSha256,'328 other units unchanged');
});


test('the extraordinaire repair retains /tɛ/ closure, cuts /ʁ/ before its support vowel and changes only three clips',()=>{
 const report=JSON.parse(readFileSync('voices/extraordinaire-audit.json'));
 assert.equal(createHash('sha256').update(extraWav).digest('hex'),extraBefore.audioSha256);
 const fixture=readFileSync('tests/fixtures/voice-stops-before.wav');
 assert.equal(createHash('sha256').update(fixture).digest('hex'),report.fixtureAudioSha256);
 const meta=JSON.parse(readFileSync('tests/fixtures/voice-stops-before.json'));
 const archive=readVoiceBank(meta,fixture.buffer.slice(fixture.byteOffset,fixture.byteOffset+fixture.byteLength));
 assert.deepEqual(report.units.map(r=>r.ipa),['tɛ','ɔ','ʁ']);
 assert.equal(report.humanValidated,false);
 for(const {ipa} of report.units){
  const e=manifest.keys[ipa],saved=meta.keys['pass-after-'+ipa];
  assert.deepEqual(bank.samples.subarray(e.start,e.start+e.length),archive.samples.subarray(saved.start,saved.start+saved.length),ipa);
  assert.equal(e.sourceEnd-e.sourceStart,e.length);
  assert.ok(e.sourceEnd<meta.keys['pass-context-'+ipa].length);
 }
 assert.equal(manifest.keys['ɔ'].vowel,null);
 assert.equal(manifest.keys['ʁ'].vowel,null);
 assert.ok(manifest.keys['ʁ'].sourceEnd<manifest.keys['ʁ'].supportVowelOnset);
 const e=manifest.keys['tɛ'],clip=bank.samples.subarray(e.start,e.start+e.length);
 const rms=x=>Math.sqrt(x.reduce((sum,s)=>sum+s*s,0)/x.length);
 assert.ok(rms(clip.subarray(0,Math.round(.06*bank.sampleRate)))<.05*rms(clip),'quiet closure before /t/ release');
 assert.ok(e.vowel>.06&&e.vowel<e.end);
 const hash=createHash('sha256');
 for(const [ipa,e] of Object.entries(manifest.keys))if(!extraBefore.keys[ipa]){
  const sample=bank.samples.subarray(e.start,e.start+e.length);
  hash.update(beforeNg(ipa,new Uint8Array(sample.buffer,sample.byteOffset,sample.byteLength)));
 }
 assert.equal(hash.digest('hex'),extraBefore.unmodifiedPcmSha256,'326 other units unchanged');
});
