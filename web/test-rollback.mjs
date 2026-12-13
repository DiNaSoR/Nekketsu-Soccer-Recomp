// Drive a real match with late, bunched and missing packets. Every confirmed
// frame must equal a second emulator that knew the correct inputs all along.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createEngine} from './engine.mjs';
import {Link} from './net.mjs';

const rom=readFileSync(process.argv[2]).subarray(-262144);
const mod=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
const rules={mode:'rollback',inputDelay:1,homeTeam:0,awayTeam:3,ground:0,removeSlowdown:true};
const settings={screen:'wide',smoothMotion:true,removeFlicker:true};
const match={slot:0,epoch:1,rules};
const engine=await createEngine(mod,rom,settings,match);
const reference=await createEngine(mod,rom,settings,match);
const remote=f=>[1,10,68,136,0,129,4,130][Math.floor(f/11)%8];
const sent=[],digests=[];
let replayed=0,received=0,stalls=0,yields=0;
const budgeted=process.argv.includes('--budgeted');
class ComparedLink extends Link {
  advance(e,pad) {
    if(!budgeted)return super.advance(e,pad);
    // Worst case on a slow device. Give the correction one step per paint.
    let n;
    do {
      const cursor=this.correcting;
      n=super.advance(e,pad,false,0);
      if(this.correcting!==null){
        assert.equal(n,null);
        assert.notEqual(this.correcting,cursor);
        ++yields;
      }
    }while(this.correcting!==null);
    return n;
  }
  simulate(e,f,...inputs) {
    if (f<this.frame) ++replayed;
    const entry=super.simulate(e,f,...inputs);
    entry.actual=e.checksum();
    return entry;
  }
  confirm(entry) {
    const f=this.confirmed;
    assert.equal(entry.local,sent[f]);
    assert.equal(entry.remote,remote(f));
    reference.step(sent[f],remote(f));
    assert.equal(entry.actual,reference.checksum(),'Desync on frame '+f);
    super.confirm(entry);
  }
}
const link=new ComparedLink(match,m=>{
  assert.equal(m.epoch,1);
  if (m.type==='input') {
    assert.equal(m.frame,sent.length);
    sent.push(m.pad);
  } else if (m.type==='digest') {
    assert.equal(m.hash,reference.checksum()>>>0);
    digests.push(m.frame);
  }
});
// A predicted goal at the whistle must disappear when a late input corrects it.
// The opponent can finish while our client is still on the native result screen.
{
  const finish = new Link(match,()=>{});
  let predicted = true;
  const mock = {
    checkpoint:()=>true, rewindFrame:()=>true, historySize:()=>4,
    step(home,away) { predicted = !away; return 1; },
    over:()=>predicted, finalScore:()=>predicted ? 201 : 102,
  };
  finish.advance(mock,0);
  assert.equal(finish.score,-1);
  assert.equal(finish.over,false);
  finish.receive({type:'input',frame:0,pad:1});
  finish.advance(mock,0);
  assert.equal(finish.score,102);
  assert.equal(finish.over,false);
}
function deliver(end) {
  while (received<end) {
    link.receive({type:'input',frame:received,pad:remote(received)});
    received++;
  }
}
for (let t=0;t<650;t++) {
  if (t===204) {
    // The other player paused before the room accepted our latest inputs.
    const frame=link.frame-2;
    assert(frame>=received);
    sent.length=frame;
    link.receive({type:'pause',frame,id:1});
    deliver(frame);
    assert.equal(link.advance(engine,0),null);
    assert(link.pause.parked);
    assert.equal(link.confirmed,frame);
    assert.equal(engine.checksum(),reference.checksum());
    link.receive({type:'paused',id:1});
    link.receive({type:'resume',id:1});
  }
  // Stall for more than the history window, then deliver a batch.
  if (t<310 || t>=334) deliver(link.next-6-(t%7===0?2:0));
  const buttons=t===2?128:t%17<9?1:66;
  if (link.advance(engine,buttons)===null) ++stalls;
  else engine.draw();
  if (t===3) assert.equal(link.history.at(-1).local,128,'One frame of local input delay');
  assert(link.frame-link.confirmed<=engine.historySize());
}
const frame=link.next;
link.receive({type:'pause',frame,id:2});
deliver(frame);
while (link.frame<frame) assert.notEqual(link.advance(engine,0),null);
assert.equal(link.advance(engine,0),null);
assert(link.pause.parked);
assert.equal(engine.checksum(),reference.checksum());
assert.equal(link.confirmed,frame);
assert(replayed>0 && stalls>0);
assert.deepEqual(digests,[120,240,360,480,600]);
if(budgeted)assert(yields>0);
console.log({confirmed:link.confirmed,replayed,stalls,yields,digests});
