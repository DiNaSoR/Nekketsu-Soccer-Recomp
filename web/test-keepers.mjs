// node web/test-keepers.mjs <local-copy.nes>
// Reproduce each play with normal controller inputs. For short goal-line
// fixtures only, seed the charge to avoid 30 seconds of unrelated setup.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createEngine,captureGame} from './engine.mjs';

const rom=readFileSync(process.argv[2]).subarray(-262144);
const mod=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
const FULL=30*32, COOL=5*32, SHOT=3, SAVE=4;
function boot(awayTeam=3,slot=0,save=null) {
  const rules={homeTeam:0,awayTeam,ground:0,speed:125,removeSlowdown:true};
  const settings={screen:slot?'4:3':'wide',smoothMotion:true,removeFlicker:true};
  return createEngine(mod,rom,settings,{slot,rules},save);
}
function ram(data) {
  const hw=data.indexOf('HW  ');
  assert(hw>=0);
  return data.subarray(hw+31,hw+31+2048);
}
function read(e) {
  const n=e.save();
  return ram(Buffer.from(e.memory.buffer,e.state(),n));
}
const bars=e=>new Int16Array(e.memory.buffer,e.keeperData(),2);
const clock=r=>r.readUInt16LE(0x50e);
const kind=e=>(e.counter()>>>8)&255;
const input=(t,returns)=>[
  (t>=42&&t<49 || t>=87&&t<91) ? 128 : (t>=119&&t<122 || returns===2&&t===154) ? 192 : 0,
  returns>0&&t===139 ? 192 : 0
];

async function charge() {
  const e=await boot();
  assert.deepEqual([...bars(e)],[0,0]);
  bars(e)[0]=-COOL;
  let milestone=0;
  for (let f=0;f<4000;f++) {
    const beat=(f-30)%160;
    const p1=beat<0?0:beat<40?1:beat<46?65:beat<80?1:beat<110?9:beat<116?128:beat<150?4:0;
    const p2=beat<10?0:beat<60?2:beat<66?66:beat<100?6:beat<106?128:beat<140?8:0;
    e.step(p1,p2,1);
    const [a,b]=bars(e);
    assert.equal(b,Math.min(FULL,a+COOL));
    if (milestone===0&&a===0) {
      assert.equal(clock(read(e)),0x0225);
      milestone++;
    }
    if (milestone===1&&b===FULL) {
      assert.equal(clock(read(e)),0x0200);
      milestone++;
    }
    if (a===FULL) {
      assert.equal(milestone,2);
      assert.equal(clock(read(e)),0x0155);
      return;
    }
  }
  assert.fail('The charge stalled');
}

async function fixture({team=3,returns=0,block=false,empty=false,peers=false}={}) {
  const e=await boot(team), other=peers ? await boot(team,1) : null;
  const side=returns===1?0:1,defender=1-side;
  let shots=0,saves=0,lock,peak=0;
  const contacts=new Map(), net=[];
  for(let f=0;f<1100;f++) {
    const prev=read(e);
    if(f===200&&!empty) {
      for(const player of other?[e,other]:[e]) {
        bars(player)[side]=FULL;
        if(block) bars(player)[defender]=FULL;
      }
    }
    const pads=shots?[0,0]:input(prev[0x510],returns);
    const n=e.step(...pads,1), k=kind(e), age=e.counter()&255;
    const r=read(e);
    if(other) {
      if(k>=SHOT && [1,36,71,109,132,173,211,221].includes(age)) {
        assert(other.checkpoint());
        other.step(128,192,1);
        assert(other.rewindFrame(f));
      }
      assert.equal(other.step(...pads,1),n);
      assert.equal(other.checksum(),e.checksum(),'state differs at frame '+f);
      assert.equal(other.counter(),e.counter());
      if(k>=SHOT) {
        const sound=x=>Buffer.from(x.memory.buffer,x.sound(),2*n);
        assert(sound(other).equals(sound(e)),'audio differs after replay');
        for(const v of new Int16Array(e.memory.buffer,e.sound(),n)) peak=Math.max(peak,Math.abs(v));
        if(age===36 || age===178) {
          const resume=await boot(team,0,captureGame(e,125));
          assert.equal(resume.checksum(),e.checksum());
          assert.deepEqual([...bars(resume)],[...bars(e)]);
        }
      }
    }
    if(k>=SHOT) {
      const state=new Uint8Array(e.memory.buffer,e.keeperData(),e.keeperSize());
      if(state[12]) {
        assert.equal(k,SHOT);
        assert.equal(r[0x329]&127,4,'net moved before a confirmed goal');
        net.push(state[12]);
      }
      for(let i=0;i<12;i++) if(state[14+i]) {
        if(contacts.has(i)) assert.equal(state[14+i],contacts.get(i),'hit more than once');
        else {
          assert.equal(r[0x3fc+i]&127,10,'player did not enter the native knockout');
          contacts.set(i,state[14+i]);
        }
      }
      if(age===1) {
        assert(!empty);
        lock=[clock(r),...bars(e)];
        if(k===SHOT) {
          assert.equal(++shots,1);
          assert.equal(bars(e)[side],0);
          assert.equal(r[0x32c],5+side*6);
        } else {
          assert(block);
          assert.equal(++saves,1);
          assert.equal(bars(e)[defender],-COOL);
          assert.equal(r[0x32c],5+defender*6);
          assert.equal(r[0x408]&127,2);
        }
      }
      if(age<=(k===SHOT?108:72)) assert.deepEqual([clock(r),...bars(e)],lock);
    }
    const score=[r[0x50b],r[0x50c]];
    if(block) {
      assert.deepEqual(score,[0,0]);
      if(saves && !k && bars(e)[defender]>-COOL+16) break;
    } else if(!empty&&score[side]) {
      assert.deepEqual(score,side?[0,1]:[1,0]);
      break;
    } else if(empty && f===740) break;
    if(f===1099) assert.fail('Play did not end as expected');
  }
  assert.equal(shots,empty?0:1);
  assert.equal(saves,block?1:0);
  assert.deepEqual(net,block||empty?[]:Array.from({length:12},(_,i)=>i+1));
  if(!empty && team===3) {
    assert(contacts.has(2)&&contacts.has(8),'players of both teams in the lane must fall');
    assert(!contacts.has(5+side*6),'launcher struck by own shot');
    assert.equal(contacts.has(5+defender*6),!block,'only the charged keeper is protected');
    assert(!contacts.has(9)&&!contacts.has(10),'contact outside the lane');
  }
  if(peers) assert(peak>10000&&peak<32767,'unexpected audio peak '+peak);
}

// Move a saved approach and its goalkeeper together to opposite edges of
// the box. Both returns must still enter the net via the native goal check.
async function angles() {
  const e=await boot();
  for(let f=0;f<500;f++) {
    if(f===200) bars(e)[1]=FULL;
    const r=read(e);
    if(r[0x4f]+256*r[0x5d]>792 && (r[0x17f]&128)) break;
    e.step(...input(r[0x510],0),1);
  }
  for(const y of [180,284]) {
    const state=captureGame(e,125), r=ram(Buffer.from(state.data));
    r[0x79]=r[0x78]=y&255;
    r[0x87]=r[0x86]=y>>>8;
    const trial=await boot(3,0,state);
    let fired=false;
    for(let i=0;i<400;i++) {
      trial.step(0,0,1);
      fired ||= kind(trial)===SHOT;
    }
    assert(fired);
    assert.equal(read(trial)[0x50c],1);
  }
}

await fixture({returns:2,block:true,peers:true});
await fixture({returns:1,block:true});
await fixture({returns:1});
await fixture({empty:true});
for(let team=0;team<5;team++) await fixture({team});
await angles();
await charge();
console.log('Five schools, both goals, knockouts, net impacts, angled shots, clocks, saves, audio and rollback passed.');
