// node web/test-stadium.mjs path/to/cartridge.nes
// Exercise the production compositor. No art, test controls or ROM in the public bundle.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createEngine} from './engine.mjs';

const rom = readFileSync(process.argv[2]).subarray(-262144);
const mod = await WebAssembly.compile(readFileSync('build/web/game.wasm'));
function boot(ground, screen, awayTeam=3) {
  const rules={ground,homeTeam:0,awayTeam,speed:125,removeSlowdown:true};
  return createEngine(mod,rom,{screen,smoothMotion:true,removeFlicker:true},{slot:0,rules});
}
function picture(e, zoom) {
  e.zoom(zoom);
  const hash=e.checksum(), p=e.draw(), w=e.renderWidth(), h=e.renderHeight();
  assert.equal(e.checksum(),hash,'drawing modified a match');
  return Buffer.from(new Uint8Array(e.memory.buffer,p,4*w*h));
}
function pitchColour(data,w,top) {
  const colours=new Set(), mean=[0,0,0];
  let count=0;
  for(let y=top;y<top+50;y++) for(let x=(w>>1)-101;x<(w>>1)-36;x++) {
    const pos=4*(y*w+x);
    colours.add(data.readUIntBE(pos,3));
    for(let j=0;j<3;j++) mean[j]+=data[pos+j];
    count++;
  }
  assert(colours.size>35,'flat or partially native centre strip');
  return mean.map(n=>Math.round(n/count));
}
const materials=[
  ([r,g,b])=>g>r+50 && g>b+32,
  ([r,g,b])=>r>g+54 && g>b+24,
  ([r,g,b])=>r>198 && g>146 && b<140,
  ([r,g,b])=>r>g+20 && r<170 && g>b+24,
  ([r,g,b])=>b>g && g>r && b<160,
  ([r,g,b])=>b>g && g>r+35 && b>170
];
for(const screen of ['wide','4:3','21:9','32:9']) {
  for(const [ground,check] of materials.entries()) {
    const e=await boot(ground,screen);
    for(let i=0;i<62;i++) e.step(0,0,0);
    for(const zoom of [0,1]) {
      const data=picture(e,zoom);
      const rgb=pitchColour(data,e.renderWidth(),zoom?52:27);
      assert(check(rgb),screen+' zoom='+zoom+' ground='+ground+' got '+rgb);
      assert(picture(e,zoom).equals(data),'redraw moved the environment');
    }
  }
}
console.log('Six stadiums across all four aspect ratios, both zoom levels and repeated draws passed.');

// Warm the meter to exercise each animated ground pass without a long wait.
const teams=[3,2,4,1,0,3];
for(const [ground,team] of teams.entries()) {
  const e=await boot(ground,'wide',team);
  let flight=0;
  for(let f=0;f<795;f++) {
    if(f===200) new Int16Array(e.memory.buffer,e.keeperData(),2)[1]=960;
    const n=e.save(), raw=Buffer.from(e.memory.buffer,e.state(),n);
    const t=raw[raw.indexOf('HW  ')+31+0x510];
    const pad=(t>=42&&t<49 || t>=87&&t<91)?128:t>=119&&t<122?192:0;
    const checkpoint=(e.counter()&255)===173;
    if(checkpoint) assert(e.checkpoint());
    e.step(flight?0:pad,0,0);
    if((e.counter()>>>8&255)!==3 || (e.counter()&255)<112) continue;
    flight++;
    const data=picture(e,1);
    if(checkpoint) {
      const hash=e.checksum();
      assert(e.rewindFrame(f));
      e.step(0,0,0);
      assert.equal(e.checksum(),hash);
      assert(picture(e,1).equals(data),'replay changed a surface effect on ground '+ground);
    }
    if((e.counter()&255)>=214) break;
  }
  assert(flight>=100,'missing keeper flight on '+ground);
}
console.log('All five themed wakes exercised on six surfaces with identical pixels after rewind.');
