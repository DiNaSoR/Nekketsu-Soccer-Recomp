// node web/test-speed.mjs <local-copy.nes>
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {captureGame,createEngine,matchSpeed,matchSpeeds} from './engine.mjs';
import {MatchTap} from './pads.mjs';

const rom=readFileSync(process.argv[2]).subarray(-262144);
const mod=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
const settings={screen:'wide',smoothMotion:true,removeFlicker:true,removeSlowdown:true};
const match={slot:0,rules:{ground:0,homeTeam:0,awayTeam:3,removeSlowdown:true}};
assert.equal(matchSpeed(settings),125);
assert.equal(matchSpeed({...settings,removeSlowdown:false}),100);
const tap=new MatchTap();
assert.equal(tap.sample(129,3),129);
tap.sent(1);
assert.equal(tap.sample(2,3),130,'Stick reversal must be immediate');
assert.equal(tap.sample(64,3),64,'Separate pass and shot must not become a combo');
tap.clear();
assert.equal(tap.sample(0,3),0);
assert.equal(tap.sample(192,3),192);
tap.sent(3);
assert.equal(tap.sample(0,3),0);

function pitch(e) {
  const ptr=e.draw();
  assert.equal(e.renderWidth(),609);
  return Buffer.from(e.memory.buffer,ptr,609*271*4);
}

let originalSamples;
for (const speed of matchSpeeds) {
  match.rules.speed=speed;
  const e=await createEngine(mod,rom,settings,match);
  e.camera();
  const clock=[];
  let last,previous,changed=0,samples=0;
  for (let f=0;f<435;f++) {
    samples+=e.step(f<60?0:f<78?128:1,0);
    const image=pitch(e);
    if (f>=110 && f<290 && !previous.equals(image)) ++changed;
    previous=Buffer.from(image);
    // Isolate the time digits in the widescreen HUD at 70% zoom.
    const digits=Buffer.concat(Array.from({length:17},(_,row)=>
      Buffer.from(e.memory.buffer,image.byteOffset+(609*(280+row)+284)*4,41*4)));
    if (last && f>100 && !last.equals(digits)) clock.push(f);
    last=digits;
  }
  originalSamples ??= samples;
  assert.equal(samples,originalSamples,'Audio clock must be independent of match speed');
  assert(changed>=170,'Expected smooth movement');
  const framesPerSecond=(clock.at(-1)-clock[0])/(clock.length-1);
  assert(Math.abs(framesPerSecond-96*100/speed)<3,'Unexpected match clock at '+speed);
  console.log({speed,changed,samples,framesPerSecond});

  // Restore the same kick-off and vary the starting frame of a single-frame tap.
  const start=await createEngine(mod,rom,settings,match);
  start.camera();
  for (let f=0;f<60;f++) start.step(0,0);
  const initial=Buffer.from(pitch(start));
  const saved=captureGame(start,speed);
  for (let offset=0;offset<6;offset++) {
    new Uint8Array(start.memory.buffer,start.state(),saved.data.byteLength).set(new Uint8Array(saved.data));
    assert(start.restore());
    start.restorePhase(saved.phase);
    tap.clear();
    for (let f=0;f<35;f++) {
      start.step(tap.sample(f===offset?128:0,3),0);
      tap.sent(1);
    }
    assert(!initial.equals(pitch(start)),'Missed pass at '+speed+'%, offset '+offset);
  }
  const state=captureGame(e,speed);
  const resumed=await createEngine(mod,rom,settings,match,state);
  for (let f=0;f<90;f++) {
    e.step(2,1);
    resumed.step(2,1);
    assert.equal(e.checksum(),resumed.checksum(),'Save diverged at '+speed+'%');
  }
}
console.log('All four speeds, 24 short taps, audio length, smooth frames and mid-match saves passed.');
