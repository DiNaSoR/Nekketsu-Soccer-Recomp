// node web/test-stands.mjs path/to/cartridge.nes [game.wasm]
// Compare the finished game mix with the actual chant stems and check a
// rollback during a chant. Inspect renderer output before and after replay.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createEngine} from './engine.mjs';

const rom = readFileSync(process.argv[2]).subarray(-262144);
const mod = await WebAssembly.compile(readFileSync(process.argv[3] ?? 'build/web/game.wasm'));
const voices = Array.from({length:5},(_,i)=>{
  const file=readFileSync(new URL('../media/stands/mix/team'+i+'.wav',import.meta.url));
  return file.subarray(file.indexOf('data')+8);
});

function step(e,f) {
  const n=e.step(f<103?0:1,0,0);
  return Int16Array.from(new Int16Array(e.memory.buffer,e.sound(),n));
}
function draw(e) {
  const p=e.draw(), size=e.renderWidth()*e.renderHeight()*4;
  return Buffer.from(new Uint8Array(e.memory.buffer,p,size));
}

for(let ground=0;ground<6;ground++) {
  const team=ground%5;
  const rules={ground,homeTeam:team,awayTeam:(team+3)%5,speed:125,removeSlowdown:true};
  const e=await createEngine(mod,rom,{screen:'wide',smoothMotion:true,removeFlicker:true},{slot:0,rules});
  const correlation=voices.map(()=>0);
  let peak=0, energy=0;
  for(let f=0;f<207;f++){
    const replay=f===74 || f===165;
    if(replay) assert(e.checkpoint());
    const pcm=step(e,f);
    for(const v of pcm) peak=Math.max(peak,Math.abs(v));
    if(replay) {
      const pixels=draw(e);
      assert(draw(e).equals(pixels),'redraw advanced the crowd');
      const digest=e.checksum();
      assert(e.rewindFrame(f));
      assert.deepEqual(step(e,f),pcm,'different mix on rewind');
      assert.equal(e.checksum(),digest);
      assert(draw(e).equals(pixels),'weather or terrace mismatch on rewind');
    }
    // The first chant begins on the 39th clock tick. Sample its 12 kHz
    // source at the same positions in each variable-size host buffer.
    if(f<38) continue;
    for(let j=0;j<200;j++) {
      const sample=pcm[Math.ceil(j*pcm.length/200)];
      const offset=2*((f-38)*200+j);
      energy+=sample*sample;
      voices.forEach((voice,i)=>{correlation[i]+=sample*voice.readInt16LE(offset);});
    }
  }
  assert(peak>1500 && peak<32767);
  assert(correlation[team]>energy*.32,'team call missing on ground '+ground);
  assert.equal(correlation.indexOf(Math.max(...correlation)),team,'wrong home supporters');
}
console.log('Five home chants identified on six pitches. Mix, picture and game state matched on replay.');
