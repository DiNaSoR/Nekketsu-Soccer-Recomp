// node web/test-cartridge.mjs <local-copy.nes>
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {cartridgePicker} from './cartridge.mjs';

const original=readFileSync(process.argv[2]);
const file=new File([original],'Soccer.nes');
const payload=original.subarray(-262144);
globalThis.window=new EventTarget();
globalThis.document=new EventTarget();
const input={
  files:[],opened:0,
  set value(v){ assert.equal(v,''); this.files=[]; },
  click(){ this.opened++; }
};
const results=[],progress=[];
let resolve;
const picker=cartridgePicker(input,s=>progress.push(s),r=>{ results.push(r); resolve?.(r); });
const next=()=>new Promise(r=>{ resolve=r; });
function check(result) {
  assert(result.ok,result.message);
  assert.deepEqual(Buffer.from(result.payload),payload);
}

// No cancel, input or change. The user can immediately open the picker again.
assert.equal(picker.choose(),undefined);
window.dispatchEvent(new Event('focus'));
picker.choose();
assert.equal(input.opened,2);
input.oncancel();
assert.equal(results.length,0);
picker.choose();
input.files=[file];
let ready=next();
input.oninput();
input.onchange();
window.dispatchEvent(new Event('focus'));
check(await ready);
assert.equal(results.length,1);

// Choose the same file again on a phone which only reports a return to the page.
for (const [target,event] of [[window,'focus'],[window,'pageshow'],[document,'visibilitychange']]) {
  picker.choose();
  assert.equal(input.files.length,0);
  ready=next();
  input.files=[file];
  target.dispatchEvent(new Event(event));
  check(await ready);
}
picker.choose();
input.files=[file];
ready=next();
picker.choose();
check(await ready);
assert.equal(results.length,5);

// A slow earlier provider cannot overwrite the most recent selection.
let finishRead;
const slow=picker.accept({size:file.size,arrayBuffer:()=>new Promise(r=>{finishRead=r;})});
await picker.accept(new File([payload],'renamed-by-provider'));
check(results.at(-1));
finishRead(new ArrayBuffer(file.size));
await slow;
assert.equal(results.length,6);
await picker.accept(new File([new Uint8Array(262144)],'wrong.nes'));
assert(!results.at(-1).ok);
await picker.accept(new File([],'empty.nes'));
assert.match(results.at(-1).message,/Download/);

// Simulate a provider that never settles arrayBuffer(), then a stuck fallback.
const bytes=await file.arrayBuffer();
globalThis.FileReader=class {
  static LOADING=1;
  readAsArrayBuffer(f) {
    if (f.stuck) { this.readyState=1; return; }
    this.result=bytes;
    this.onload();
  }
  abort(){ this.onabort(); }
};
const stalled={size:file.size,arrayBuffer:()=>new Promise(()=>{})};
await picker.accept(stalled);
check(results.at(-1));
await picker.accept({...stalled,stuck:true});
assert.match(results.at(-1).message,/retry/);
await picker.accept(file);
check(results.at(-1));
assert(progress.includes('Reading file…'));
console.log('Picker retry, resume, deduplication, stale results, validation and read timeouts passed.');
