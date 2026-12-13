// node web/test-counter.mjs <local-copy.nes>
// Play both kinds of super shot from kickoff using controller inputs only.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createEngine,matchSpeeds,captureGame} from './engine.mjs';
import {Rival,observe} from './rival.mjs';

const rom=readFileSync(process.argv[2]).subarray(-262144);
const mod=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
const PASS=128, AB=192, LEFT=2, RIGHT=1;
const settings={screen:'wide',smoothMotion:true,removeFlicker:true};
function start(speed,slot) {
  const rules={homeTeam:0,awayTeam:3,ground:0,speed,removeSlowdown:true};
  return createEngine(mod,rom,{...settings,screen:slot?'4:3':'wide'},{slot,rules});
}

// Observe only the serialized state. One game tick may span several video
// frames, so sample the real match clock before choosing the next buttons.
function read(e) {
  const n=e.save();
  assert(n>0);
  const data=Buffer.from(e.memory.buffer,e.state(),n);
  const hw=data.indexOf('HW  ');
  assert(hw>=0);
  const r=data.subarray(hw+8+23,hw+8+23+2048);
  return {tick:r[0x510],clock:r.readUInt16LE(0x50e),x:r[0x41]+256*r[0x4f]+65536*r[0x5d],
    vx:r[0x3a0]+256*r.readInt8(0x3ad),super:!!(r[0x17f]&128),
    last:r[0x32c],defender:r[0x404]&127};
}

function attack(t,low) {
  if ((t>=42 && t<49) || (t>=87 && t<91)) return PASS;
  if (!low) return t>=119 && t<122 ? AB : 0;
  if (t>=105 && t<111) return LEFT;
  return t>=122 && t<=125 ? RIGHT | (t===124 ? AB : 0) : 0;
}

async function play(speed,low,when,knockout=false,aiSeed=0) {
  const home=await start(speed,0), away=await start(speed,1);
  let seed=aiSeed;
  const ai=new Rival(1,{level:'Hard',style:'press'},()=> (seed=seed*16807%2147483647)/2147483647);
  let before=read(home), replayed=false, contact=0, checked=0;
  let shown=0,shots=0,locked,peak=0;
  for (let f=0;f<550+2*84;f++) {
    const t=before.tick;
    const p1=attack(t,low) | (!low && t===154 ? AB : 0);
    const run=low && t>=when-2 && t<when+3 ? LEFT : 0;
    const p2=aiSeed ? (t<125 || home.cinematic() ? 0 : ai.tick(f%3===0 ? observe(home,1) : null)) :
      run | (t===when ? AB : 0);
    const samples=home.step(p1,p2,1);
    const after=read(home);
    const state=home.counter()>>>0,age=state&255;
    if (t>=130 && after.tick!==t && after.last===8 && before.last!==8) {
      assert(before.super && after.super);
      assert.equal(before.vx,7*256);
      assert.equal(after.defender,knockout ? 10 : low ? 0x19 : 0x17);
      assert.equal(after.vx,knockout ? before.vx : -before.vx*1.5);
      contact=after.tick;
    }
    if (contact && after.tick!==t && after.tick<contact+6) {
      assert.equal(after.x-before.x,after.vx,'actual ball travel');
      ++checked;
    }
    // Replay both the input edge and the collision across a rollback boundary.
    const hit=contact>0 && after.tick===contact && !replayed;
    if ((p2&AB) || hit || age===36 || age===83) {
      assert(away.checkpoint());
      away.step(p1,0,1);
      assert(away.rewindFrame(f));
      if (hit) replayed=true;
    }
    assert.equal(away.step(p1,p2),samples);
    assert.equal(away.checksum(),home.checksum(),'different seats at frame '+f);
    assert.equal(away.counter(),home.counter());
    if(knockout) assert(!state,'a failed contact triggered a cut-in');
    if(age && age<=84) {
      if(age===1) {
        ++shots;
        locked=after;
        assert.equal(state>>8&255,low?2:1);
        assert.equal(state>>16&1,shots===1?1:0);
      }
      ++shown;
      assert.equal(after.x,locked.x,'ball moved behind the cinematic');
      assert.equal(after.clock,locked.clock,'clock advanced behind the cinematic');
      const track=e=>Buffer.from(e.memory.buffer,e.sound(),samples*2);
      assert(track(home).equals(track(away)),'different sound after correction');
      for(const x of new Int16Array(home.memory.buffer,home.sound(),samples)) peak=Math.max(peak,Math.abs(x));
      if([11,25,36,59].includes(age)) {
        const picture=e=>{
          const ptr=e.draw();
          assert.equal(e.renderWidth(),512);
          assert.equal(e.renderHeight(),288);
          return Buffer.from(e.memory.buffer,ptr,512*288*4);
        };
        assert(picture(home).equals(picture(away)),'different cuts on the two cameras');
        if(age===36 && speed===125 && !aiSeed) {
          const save=captureGame(home,speed);
          const resumed=await createEngine(mod,rom,settings,{slot:0,rules:{homeTeam:0,awayTeam:3,ground:0,speed,removeSlowdown:true}},save);
          assert.equal(resumed.checksum(),home.checksum());
          assert(picture(resumed).equals(picture(home)));
        }
      }
    }
    if (after.tick>=164) {
      assert(contact && replayed && checked===6,'expected a contact and six ticks of travel');
      assert.equal(shown,shots*84);
      if(!knockout) {
        assert(shots && peak>10000 && peak<32767,'expected a clean, audible cut-in');
        if(!aiSeed) assert.equal(shots,low?1:2);
      }
      if (!low && !knockout && !aiSeed) {
        assert.equal(after.last,2,'home player counters the return');
        assert.equal(after.vx,15.75*256);
      }
      return;
    }
    before=after;
  }
  assert.fail('Match did not advance');
}

for (const speed of matchSpeeds) {
  await play(speed,false,139);
  await play(speed,true,137);
  console.log(speed+'% bicycle, diving header, return rally and replay checks passed.');
}
await play(125,false,137,true);
await play(125,false,143,true);
await play(125,true,131,true);
console.log('Early and late knockouts passed.');
await play(125,false,0,false,3*12345);
await play(125,true,0,false,12345);
console.log('Both AI counters reproduced by the other seat with ordinary inputs.');

// Cycle the same school between home and away in different fixtures. Sample
// only the art, excluding the unmirrored text and letterbox edges. Restoring
// the presentation clock lets us inspect every pose without changing RAM.
const poses=[10,27,35,55,63];
const bySide=[new Map(),new Map()];
for(let i=0;i<5;i++) {
  const teams=[i,(i+1)%5];
  const rules={homeTeam:teams[0],awayTeam:teams[1],ground:0,speed:125};
  const e=await createEngine(mod,rom,settings,{slot:0,rules});
  for(let f=0;f<52;f++) e.step(0,0);
  for(const side of [0,1]) for(const move of [1,2]) for(const age of poses) {
    e.restoreCounter((84<<24)|(side<<16)|(move<<8)|age);
    const p=e.draw();
    assert.equal(e.renderWidth(),512);
    const frame=new Uint32Array(e.memory.buffer,p,512*288);
    const art=[];
    // Sample inside the face. Speed lines outside the silhouette converge
    // at a different height for a high kick and a low header.
    const release=age>=49;
    const [left,top,right,bottom]=release?[140,85,212,145]:[16,24,240,264];
    for(let y=top;y<bottom;y+=3) for(let x=left;x<right;x+=3)
      art.push(frame[y*512+(side?511-x:x)]);
    const key=[teams[side],release?'guardian':move,age].join();
    const pixels=new Uint32Array(art);
    if(release && move===2) assert.deepEqual(pixels,bySide[side].get(key),'guardian changed for header: '+key);
    else bySide[side].set(key,pixels);
  }
}
for(const [key,art] of bySide[0]) {
  assert.deepEqual(art,bySide[1].get(key),'wrong captain after switching sides: '+key);
  for(const [other,otherArt] of bySide[0]) {
    if(other!==key) assert.notDeepEqual(art,otherArt,'repeated captain pose: '+key+' / '+other);
  }
}
assert.equal(bySide[0].size,40);
console.log('All 30 captain poses and 10 guardian poses follow the same team on both sides.');
