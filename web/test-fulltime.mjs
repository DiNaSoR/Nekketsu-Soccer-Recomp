// node web/test-fulltime.mjs <local-copy.nes> [game.wasm]
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createEngine,matchSpeeds} from './engine.mjs';

const rom=readFileSync(process.argv[2]).subarray(-262144);
const mod=await WebAssembly.compile(readFileSync(process.argv[3] ?? 'build/web/game.wasm'));
const settings={screen:'wide',smoothMotion:true,removeFlicker:true,removeSlowdown:true};

// Read the clock and internal pause flag from the core's serialized CPU RAM.
// Neither the ROM nor the running game is patched by this test.
function status(e) {
  const length=e.save();
  assert(length>0);
  const save=Buffer.from(e.memory.buffer,e.state(),length);
  const hw=save.indexOf('HW  ');
  assert(hw>=0);
  const ram=save.subarray(hw+8+23,hw+8+23+2048);
  const sec=ram[0x50e];
  return {paused:!!(ram[0xde]&0x80),time:ram[0x50f]*60+10*(sec>>4)+(sec&15),
    goals: [ram[0x50b],ram[0x50c]].map(b=>parseInt(b.toString(16),10))};
}

// Same two-seat sequence as the desktop loopback test. Neither sends Start.
// With frozen controller shifts, 125% entered native pause at frame 718,
// even though both online peers could still agree on every checksum.
for (const speed of [125,...matchSpeeds.filter(s=>s!==125)]) {
  const rules={homeTeam:0,awayTeam:3,ground:0,speed,removeSlowdown:true};
  const e=await createEngine(mod,rom,settings,{slot:0,rules});
  assert.equal(e.finalScore(),-1);
  const times=new Set();
  let frame=0,heardAfterMinute=false,lateClock=false;
  for (;frame<19000 && !e.over();++frame) {
    const beat=(frame-30)%160;
    const p1=beat<0?0:beat<40?1:beat<46?65:beat<80?1:beat<110?9:beat<116?128:beat<150?4:0;
    const p2=beat<10?0:beat<60?2:beat<66?66:beat<100?6:beat<106?128:beat<140?8:0;
    const n=e.step(p1,p2,frame%10!==0);
    if (frame%30===0) {
      const {paused,time}=status(e);
      assert(!paused,`Unexpected native pause at ${speed}% frame ${frame}, ${time}s remaining`);
      times.add(time);
      // Sample the actual clock face after the minute rollover and again
      // during the final ten seconds, outside any full-screen cut-in.
      if (time>0 && time<=12 && e.inMatch()) {
        const ptr=e.draw();
        if (e.renderWidth()===609) {
          const color=time<=10 ? 0xff4957ff : 0xff37dbff;
          const digits=new Uint32Array(e.memory.buffer,ptr+4*609*280,609*17);
          assert(digits.includes(color),'Wrong clock colour at '+time);
          lateClock ||= time<=10;
        }
      }
      if (time<60 && time>0)
        heardAfterMinute ||= new Int16Array(e.memory.buffer,e.sound(),n).some(x=>x!==0);
    }
  }
  for (const time of [150,61,60,59,0]) assert(times.has(time),`Missed ${time}s at ${speed}%`);
  assert(heardAfterMinute,'Expected audio after 1:00');
  assert(lateClock,'Missing last-ten-seconds clock');
  assert(e.over(),`Match did not finish at ${speed}%`);
  const {goals}=status(e);
  assert.deepEqual([Math.floor(e.finalScore()/100),e.finalScore()%100],goals);
  if (speed===150) assert.deepEqual(goals,[1,0]);
  console.log(`${speed}% passed 1:00 with sound and reached full time in ${frame} frames, ${goals.join('-')}.`);
}
