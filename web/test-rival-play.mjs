// node web/test-rival-play.mjs <local-copy.nes> [Easy|Normal|Hard]
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createEngine} from './engine.mjs';
import {RivalMatch} from './rival.mjs';

const mod=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
const rom=readFileSync(process.argv[2]).subarray(-262144);
const settings={screen:'wide',smoothMotion:true,removeFlicker:true};
const rules={homeTeam:0,awayTeam:3,ground:0,removeSlowdown:true,speed:125};
const profiles={Easy:'pass',Normal:'counter',Hard:'press'};
const levels=process.argv[3] ? [process.argv[3]] : Object.keys(profiles);
for (const level of levels) for (const slot of [0,1]) {
  assert(Object.hasOwn(profiles,level));
  const match={slot,rules,ai:{level,style:profiles[level]}};
  const e=await createEngine(mod,rom,settings,match);
  const ai=new RivalMatch(match,()=>assert.fail('No inputs should go over the network'));
  let seed=1203;
  ai.opponent.random=()=> (seed=seed*16807%2147483647)/2147483647;
  const actions=new Set();
  let count=0;
  // Supply only visible sprites and the regular gamepad ports. Record the
  // two input streams at the boundary between the opponent and the engine.
  const ports={
    get memory(){return e.memory;},
    rivalView:e.rivalView,over:e.over,finalScore:e.finalScore,
    step(...pads) {
      const button=pads[1-slot];
      assert.equal(pads[slot],local);
      assert(!(button&~207) && (button&3)!==3 && (button&12)!==12);
      if (button&15) ++count;
      if (button&192) actions.add(button&192);
      return e.step(...pads,true);
    }
  };
  let local=0;
  for(let f=0;f<16000 && !ai.over;f++) {
    local=f<80?0:f%90<10?128:0;
    ai.advance(ports,local);
  }
  assert(ai.over && count>1000);
  assert.equal(ai.score,e.finalScore());
  assert(ai.score>=0);
  assert.deepEqual([...actions].sort((a,b)=>a-b),[64,128,192]);
  console.log(level,'AI seat',1-slot,'full time after',ai.next,'frames. Movement, A, B and jump passed.');
}
