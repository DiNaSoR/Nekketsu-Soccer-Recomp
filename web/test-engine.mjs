// node web/test-engine.mjs <local-copy.nes>
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createEngine} from './engine.mjs';

const bytes = readFileSync(process.argv[2]);
const rom = bytes.subarray(bytes.length === 262160 ? 16 : 0);
assert.equal(createHash('sha1').update(rom).digest('hex'), 'ed8a0b142b42bb7571d97ca934ab58e7c3295716');
const module = await WebAssembly.compile(readFileSync('build/web/game.wasm'));
const settings = {screen:'4:3',smoothMotion:false,removeSlowdown:true,removeFlicker:true};
const rules = {homeTeam:0,awayTeam:3,ground:0,removeSlowdown:true};
const solo = await createEngine(module, rom, settings);
let samples = 0, peak = 0;
for (let f = 0; f < 240; f++) {
  const n = solo.step(f === 190 ? 16 : 0, 0);
  samples += n;
  const data = new Int16Array(solo.memory.buffer,solo.sound(),n);
  for (const x of data) peak = Math.max(peak,Math.abs(x));
  solo.draw();
}
assert(samples > 180000 && peak > 0);
assert.equal(solo.inMatch(),0);
assert.equal(solo.renderWidth(),240);
const size = solo.save();
assert(size > 0);
const state = solo.memory.buffer.slice(solo.state(), solo.state()+size);
console.log({samples,peak,size});
const resumed = await createEngine(module, rom, settings, null, state);
assert.equal(resumed.checksum(),solo.checksum());
for (let f=0; f<80; f++) {
  solo.step(0,0);
  resumed.step(0,0);
  assert.equal(resumed.checksum(),solo.checksum());
}
const teams = await Promise.all([0,1].map(slot=>createEngine(module, rom,
  slot ? {...settings,screen:'wide',smoothMotion:true,removeFlicker:false} : settings,{slot,rules})));
assert.deepEqual(teams.map(t=>t.width()),[240,426]);
const start = performance.now();
for (let f=0; f<900; f++) {
  for (const e of teams) {
    e.step(f%47 < 25 ? 129 : 8, f%30 < 23 ? 66 : 4);
    const ptr = e.draw();
    if (f === 300) {
      assert(e.inMatch());
      const colors = new Set(new Uint32Array(e.memory.buffer,ptr,e.renderWidth()*e.renderHeight()));
      assert(colors.size >= 5 && [...colors].some(c=>(c&255)!==((c>>8)&255)));
      assert.equal(e.renderWidth(),Math.round(e.width()/0.7));
      assert.equal(e.renderHeight(),e.width()===240?320:343);
      const before=e.checksum();
      e.zoom(0);
      e.draw();
      assert.equal(e.renderWidth(),e.width());
      assert.equal(e.checksum(),before);
      if (e===teams[0]) e.zoom(1);
    }
  }
  assert.equal(teams[0].checksum(),teams[1].checksum(),'Desync at frame '+f);
}
console.log('Solo, resume, and 900 two-seat frames in sync. Engine ms/frame', (performance.now()-start)/1800);
