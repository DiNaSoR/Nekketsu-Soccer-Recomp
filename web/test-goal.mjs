// node web/test-goal.mjs <local-copy.nes>
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createEngine,matchSpeeds,captureGame} from './engine.mjs';

const rom=readFileSync(process.argv[2]).subarray(-262144);
const mod=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
function read(e) {
  const size=e.save(), state=Buffer.from(e.memory.buffer,e.state(),size);
  const hw=state.indexOf('HW  ');
  assert(hw>=0);
  const ram=state.subarray(hw+31,hw+31+2048);
  return {tick:ram[0x510],goal:(ram[0x329]&127)===4,score:[ram[0x50b],ram[0x50c]]};
}
function picture(e) {
  const p=e.draw(), w=e.renderWidth(), h=e.renderHeight();
  return {w,h,bytes:Buffer.from(e.memory.buffer,p,4*w*h)};
}
const samples=(e,n)=>Buffer.from(e.memory.buffer,e.sound(),n*2);

// At maximum stretch the ball should sit inside the pocket, with an unbroken
// front post and room for the net behind it. Locate the post in each camera.
function checkPocket({bytes,w,h},right) {
  const dir=right?1:-1;
  let dark=0,white=0;
  for(let y=0;y<h*0.79;y++) {
    const rgb=x=>bytes.readUIntBE(4*(y*w+x),3);
    for(let x=0;x<w;x++) {
      if(x+dir*43<0 || x+dir*43>=w) continue;
      if(rgb(x)!==0x0a2342 || rgb(x+dir)!==0xf6ffff || rgb(x+4*dir)!==0x0a2342) continue;
      for(let a=24;a<=38;a++) {
        const c=rgb(x+a*dir);
        if(c===0x09162b) dark++;
        if(c===0xfffff2) white++;
      }
    }
  }
  assert(dark>10 && white>10,'ball missing inside '+(right?'right':'left')+' net at '+w+'px');
}

// The scorer's crest floats by three pixels and has a travelling shine.
// Compare the opaque face of the actual packed crest, allowing for both.
const flags=readFileSync(new URL('../media/stands/flags.bin',import.meta.url));
function checkScorer(pic,school) {
  const base=4*(180*60+96*88+112*112*school);
  let best=0;
  for(let drift=-3;drift<=3;drift++) {
    let matched=0,opaque=0;
    for(let v=0;v<112;v+=2) for(let u=0;u<112;u+=2) {
      const source=base+4*(v*112+u);
      if(flags[source+3]<128) continue;
      opaque++;
      const p=4*((28+v+drift)*pic.w+200+u);
      if(pic.bytes.readUIntBE(p,3)===flags.readUIntLE(source,3)) matched++;
    }
    best=Math.max(best,matched/opaque);
  }
  assert(best>0.63,'scoring end showed the wrong crest');
}

// Identify each 24 kHz call in the final 48 kHz mix. Independently check
// that all three 12 kHz stadium layers are audible, in time and unclipped.
const layers=['thunder','voices','eruption'].map((name,i)=>{
  const file=readFileSync(new URL('../media/stands/mix/'+name+'.wav',import.meta.url));
  return {name,source:file.subarray(file.indexOf('data')+8),start:i===2?79:0};
});
function checkCrowd(blocks) {
  for(const {name,source,start} of layers) {
    let ref=0,match=0;
    for(let i=0;i<85;i++) {
      const pcm=blocks[start+i];
      for(let j=0;j<200;j++) {
        const expected=source.readInt16LE(2*(200*i+j));
        const actual=pcm.readInt16LE(2*Math.ceil(j*pcm.length/400));
        ref+=expected*expected;
        match+=actual*expected;
      }
    }
    assert(match/ref>.28 && match/ref<1.2,name+' crowd level '+match/ref);
  }
}
function checkRotation(e,save,firstCall) {
  const masters=Array.from({length:8},(_,i)=>{
    const file=readFileSync(new URL('../media/goal/mixes/0'+(i+1)+'.wav',import.meta.url));
    return file.subarray(file.indexOf('data')+8);
  });
  const identify=pcm=>{
    const scores=masters.map((master,index)=>{
      let dot=0,ref=0,mix=0;
      for(let i=0;i<master.length;i+=2) {
        const x=master.readInt16LE(i), y=pcm.readInt16LE(2*i);
        dot+=x*y; ref+=x*x; mix+=y*y;
      }
      return {id:index+1,corr:dot/Math.sqrt(ref*mix),gain:dot/ref};
    });
    scores.sort((a,b)=>b.corr-a.corr);
    const best=scores[0];
    assert(best.corr>.65 && best.corr>scores[1].corr+.3,'missing or ambiguous commentary');
    assert(best.gain>.8 && best.gain<1.1,'commentator level '+best.gain);
    return best.id;
  };
  const order=[identify(Buffer.concat(firstCall))];
  // Restore only the cartridge at net contact. Let the real scene and its
  // presentation history run all the way to kickoff before the next goal.
  for(let k=1;k<16;k++) {
    new Uint8Array(e.memory.buffer,e.state(),save.data.byteLength).set(new Uint8Array(save.data));
    assert(e.restore());
    e.restorePhase(save.phase);
    const pcm=[];
    for(let f=0;f<220;f++) {
      const n=e.step(0,0,1);
      if(f>=12 && f<170) {
        for(const v of new Int16Array(e.memory.buffer,e.sound(),n))
          assert(Math.abs(v)<32767,'clipped goal audio');
        pcm.push(Buffer.from(samples(e,n)));
      }
    }
    order.push(identify(Buffer.concat(pcm)));
  }
  for(const start of [0,8]) assert.equal(new Set(order.slice(start,start+8)).size,8);
  assert.notEqual(order[7],order[8]);
  console.log('Two complete sets of calls:',order.join(' '));
}

// A pass, a return pass and a high shot. Away counters and scores unless
// Home counters a second time. No button inputs are needed during the break.
for(const mode of [...matchSpeeds,'console']) {
  const speed=mode==='console'?100:mode;
  const home=speed===100 || speed===150;
  const rules={homeTeam:0,awayTeam:3,ground:0,removeSlowdown:mode!=='console',speed};
  const boot=slot=>createEngine(mod,rom,{screen:slot?'4:3':'wide',smoothMotion:!slot,
    removeFlicker:true},{slot,rules});
  const a=await boot(0), b=await boot(1);
  a.zoom(1); b.zoom(0);
  let entered=0,first=0,seen=0,frames=0,corrected=0,finished=false;
  let exit=0,pitch=0,opening=0;
  let peak=0, energy=0,previous;
  let contact;
  const firstCall=[], crowd=[];
  // The scoring sequence can include two 84-frame counter cut-ins.
  for (let f=0;f<900+2*84;++f) {
    const t=read(a).tick;
    const p1=entered?0:(t>=42&&t<49||t>=87&&t<91)?128:
      (t>=119&&t<122||home&&t===154)?192:0;
    const p2=!entered&&t===139?192:0;
    const n=a.step(p1,p2,exit || (entered && f-entered<12)?0:1);
    const {score,goal}=read(a);
    if(goal && !entered) entered=f;
    if(goal && f===entered && mode===125) contact=captureGame(a,speed);
    if(entered && !goal && !exit) exit=f;
    if(exit && !pitch && a.inMatch()) pitch=f;
    if ((entered && f===entered+9) || (exit && f===exit+7) ||
        (pitch && (f===pitch+2 || f===pitch+7))) {
      // Replay across the shout, the console redraw and both halves of the wipe.
      assert(b.checkpoint());
      for(let i=0;i<7;++i) b.step(0,0,1);
      assert(b.rewindFrame(f));
      ++corrected;
    }
    assert.equal(b.step(p1,p2),n);
    assert.equal(a.checksum(),b.checksum());
    if (!entered) continue;
    assert(samples(a,n).equals(samples(b,n)),'PCM diverged after replay');
    if (crowd.length<164) crowd.push(Buffer.from(samples(a,n)));
    const pic=picture(a), other=picture(b);
    if(f===entered+7) {
      checkPocket(pic,home);
      checkPocket(other,home);
    }
    if(!goal) {
      assert.deepEqual(score,home?[1,0]:[0,1]);
      assert(f-exit<48,'stuck in goal transition');
      if(!pitch || f-pitch<5) {
        assert.equal(pic.w,512,'uncovered console redraw or unsettled camera');
      } else {
        assert.equal(other.w,240);
        assert.equal(pic.w,609,'lost the zoomed field');
        for(const {w,h,bytes} of [pic,other]) {
          const row=Math.floor(h/2)*w;
          const color=x=>bytes.readUIntLE((row+x)*4,3);
          const navy=0x290d08; // little-endian RGB
          assert.notEqual(color(Math.floor(w/2)),navy,'centre spot covered');
          if(f-pitch<8) assert.equal(color(0),navy,'panel disappeared early');
          if(f-pitch>=14) assert.notEqual(color(0),navy,'panel did not clear');
        }
        if(!opening) opening=f;
        if(f-pitch>=16) { finished=true; break; }
        continue;
      }
    }
    if(pic.w!==512) {
      assert(!first,'interruption or duplicate intro');
      continue;
    }
    if(!first) first=f;
    if(f===first+110) checkScorer(pic,home?rules.homeTeam:rules.awayTeam);
    if(contact) firstCall.push(Buffer.from(samples(a,n)));
    assert.equal(pic.h,288);
    assert(pic.bytes.equals(other.bytes),'camera affected the goal scene');
    if(previous && !previous.equals(pic.bytes)) ++seen;
    previous=Buffer.from(pic.bytes);
    for(const x of new Int16Array(a.memory.buffer,a.sound(),n)) {
      peak=Math.max(peak,Math.abs(x));
      if(frames>15&&frames<130) energy+=x*x;
    }
    ++frames;
  }
  assert(finished && corrected===4 && first-entered===12);
  assert.equal(opening-pitch,5);
  assert(frames>=155 && seen>=frames-2);
  assert(peak<32767 && energy>1e11,'expected a loud, unclipped goal call');
  checkCrowd(crowd);
  if(contact) checkRotation(a,contact,firstCall);
  console.log(mode==='console'?mode:speed+'%',home?'Home':'Away',frames,'frames in 16:9, peak',peak,
    'and matching replay. Covered',opening-exit,'frames before the reveal.');
}
