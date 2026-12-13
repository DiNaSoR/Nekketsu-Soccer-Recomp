import {encodeSave,decodeSave,saveSlots} from './cloud.mjs';
import {createEngine,captureGame} from './engine.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const rom=readFileSync(process.argv[2]).subarray(-262144);
const mod=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
const opts={screen:'wide',smoothMotion:true,removeFlicker:true,speed:125,removeSlowdown:true};
const e=await createEngine(mod,rom,opts);
for(let i=0;i<210;i++)e.step(i===90?16:0,0);
const snapshot=captureGame(e,125),id=crypto.randomUUID();
const bytes=await encodeSave(snapshot,rom,id);
const recovered=await decodeSave(bytes,rom,id);
assert.deepEqual(recovered,snapshot);
await assert.rejects(decodeSave(bytes,rom,crypto.randomUUID()));
const clone=await createEngine(mod,rom,opts,null,recovered);
assert.equal(clone.checksum(),e.checksum());
for(let i=0;i<120;i++){
  e.step(i%22,0);clone.step(i%22,0);
  assert.equal(e.checksum(),clone.checksum());
}
let remote={rev:0};
const create=()=>saveSlots({rom:()=>rom,disk:async()=>null,show(){},notify(){},
  request:async (action,data)=>{
    if(action==='load')return remote;
    if(data.rev!==remote.rev)throw Object.assign(Error('conflict'),{status:409});
    remote={rev:remote.rev+1,payload:data.payload,saved:Date.now()};
    return {rev:remote.rev,saved:remote.saved};
  }});
const a=create(),b=create();
await a.select(id);await b.select(id);
await a.save(snapshot);await a.ready();
await b.save(captureGame(e,125));await b.ready();
assert(b.slot.cloud);
assert.equal(remote.rev,1);
await b.resolve('remote');
assert.deepEqual(b.slot.save.data,snapshot.data);
await a.save(captureGame(e,125));await a.ready();
await b.save(snapshot);await b.ready();
await b.resolve('local');assert.equal(remote.rev,3);
await b.select(null);assert(!b.slot.save);
console.log('Save encrypted, restored and matched for 120 steps. Both device conflict choices passed.',bytes.length,'characters.');
