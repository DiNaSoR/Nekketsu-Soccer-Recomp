// node web/test-hud.mjs <local-copy.nes>
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createEngine} from './engine.mjs';

const rom=readFileSync(process.argv[2]).subarray(-262144);
const mod=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
function ribbon(e,zoom) {
  const before=e.checksum();
  e.zoom(zoom);
  const p=e.draw(), w=e.renderWidth(), h=e.renderHeight();
  assert.equal(e.checksum(),before);
  const field=({343:276,320:267,240:193,224:187})[h];
  assert(field,'Expected the pitch');
  const raw=Buffer.from(e.memory.buffer,p+4*w*field,4*w*(h-field));
  const ink=new Set(new Uint32Array(raw.buffer,raw.byteOffset,raw.length/4));
  for (const color of [0xff37dbff,0xff4151ff,0xffffef32,0xff948741]) {
    assert(ink.has(color),'Missing clock or radar colour '+color.toString(16));
  }
  return Buffer.from(raw);
}

const faces=new Set();
for (const [i,screen] of ['wide','wide','wide','wide','wide','4:3','21:9','32:9'].entries()) {
  const rules={ground:i%6,homeTeam:i%5,awayTeam:(i+3)%5,speed:125,removeSlowdown:true};
  const e=await createEngine(mod,rom,{screen,smoothMotion:true,removeFlicker:true},{slot:0,rules});
  for(let f=0;f<=65;f++) e.step(0,0);
  const wide=ribbon(e,1), plain=ribbon(e,0);
  // Changing either meter must never repaint pixels in a captain portrait.
  for(const [zoom,baseline] of [[1,wide],[0,plain]]) {
    const meters=()=>new Int16Array(e.memory.buffer,e.keeperData(),2);
    const saved=[...meters()];
    for(const value of [960,-160]) {
      meters().fill(value);
      const changed=ribbon(e,zoom), w=e.renderWidth(), h=baseline.length/(4*w);
      assert(!changed.equals(baseline),'missing meter');
      if(w>=8*h) {
        const name=Math.floor(w/2)-Math.floor(h*.9)-Math.floor(h*.8);
        const face=name-Math.min(Math.floor(h*1.9),Math.max(Math.floor(h*1.65),name-Math.floor(h*1.2)));
        for(let y=0;y<h;y++) {
          const edge=face+Math.trunc((Math.floor(h/2)-y)/4);
          for(const x of [0,w-edge]) {
            const start=4*(y*w+x),end=start+4*edge;
            assert(baseline.subarray(start,end).equals(changed.subarray(start,end)),'meter covers portrait');
          }
        }
      }
    }
    meters().set(saved);
  }
  assert.deepEqual(ribbon(e,1),wide,'Zoom changed match information');
  assert.deepEqual(ribbon(e,0),plain);
  // Exercise a camera change and a rollback on the first held pose.
  e.camera();
  e.step(0,0);
  assert(e.checkpoint());
  e.step(0,0);
  const pictured=ribbon(e,1);
  assert(e.rewindFrame(67));
  e.step(0,0);
  assert.deepEqual(ribbon(e,1),pictured,'Corrected frame changed the scoreboard');
  if (screen==='wide') {
    const id=Buffer.concat(Array.from({length:44},(_,row)=>{
      const start=4*((row+10)*e.renderWidth()+14);
      return pictured.subarray(start,start+100);
    }));
    faces.add(id.toString('hex'));
  }
}
assert.equal(faces.size,5);
console.log('All four layouts at both zoom levels, radar colours and replay passed.');
