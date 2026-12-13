// Check all valid team sheets, then inspect the game's live roster and
// tactics at kick-off and after the first 100 frames. Run from the repo root.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {defaultPlan,validPlan} from './rooms/plans.mjs';
import {createEngine} from './engine.mjs';

function *orders(left='123456',prefix=''){
  if(!left)yield Number(prefix);
  for(const row of left)yield* orders(left.replace(row,''),prefix+row);
}
let count=0;
for(const order of orders())for(let bits=0;bits<100;bits++){
  const ok=validPlan(order*100+bits);
  assert.equal(ok,bits<32&&bits%4!==3);
  if(ok)count++;
}
assert.equal(count,720*24);
for(const bad of [undefined,null,'12345614',12345614.1,623145,72314514,12344300,12345000,-12345600])
  assert(!validPlan(bad));

const module=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
const rom=readFileSync(process.argv[2]).subarray(-262144);
// Reference digest from the engine's art_fielder_w, palette indices of
// the 18 x 14 head region at kickoff (poses 0 and 31, in roster order).
// Only a digest is stored. The source sprites come from the local game.
globalThis.window={};
await import('../launcher/app/ui/squad.js');
await import('../launcher/app/ui/tactics.js');
const squad=window.NSR_SQUAD, {playerStats}=window.NSR_PLANS;
const faces=createHash('sha256');
for(let team=0;team<5;team++)for(let row=0;row<6;row++){
  for(const keeper of [false,true])faces.update(squad.decode(rom,team,row,keeper));
}
assert.equal(faces.digest('hex'),'5c7afa27dbfe9d2d91791928183544322e38f5d092dcffe844e1b910c7467ec0');
squad.load(rom);
assert(squad.ready());
squad.load(null);
assert(!squad.ready());
console.log('30 player faces in outfield and keeper poses match the game renderer.');

function start(team,homePlan,awayPlan){
  return createEngine(module,rom,{screen:'wide'},{slot:0,rules:{
    homeTeam:team,awayTeam:team,ground:2,homePlan,awayPlan,
  }});
}
function sheet(engine){
  const n=engine.save(), state=Buffer.from(engine.memory.buffer,engine.state(),n);
  const hw=state.indexOf('HW  ');
  assert(hw>=0);
  const ram=state.subarray(hw+31,hw+31+2048);
  return [0,1].map(side=>{
    const offset=0x451+side*6;
    return {slots:Array.from(ram.subarray(offset,offset+6)).reverse(),bits:ram[0x523+side]};
  });
}
for(let team=0;team<5;team++){
  const base=sheet(await start(team));
  const rosters=base.map(({slots,bits})=>{
    assert.equal(bits,14);
    assert.equal(new Set(slots).size,6);
    return slots.slice().sort((a,b)=>a-b);
  });
  for(const plans of [[defaultPlan,defaultPlan],[12345600,65432130],[15364216,32615409]]){
    const engine=await start(team,...plans);
    const expected=plans.map((code,side)=>({
      slots:String(Math.floor(code/100)).split('').map(row=>rosters[side][row-1]),
      bits:code%100,
    }));
    assert.deepEqual(sheet(engine),expected);
    for(let i=0;i<100;i++)engine.step(1,2,1);
    assert(engine.inMatch());
    assert.deepEqual(sheet(engine),expected);
    const bytes=Buffer.from(engine.memory.buffer,engine.state(),engine.save());
    const ram=bytes.subarray(bytes.indexOf('HW  ')+31);
    // Starting contact follows the player, including after a position swap.
    for(let side=0;side<2;side++)for(let i=0;i<6;i++){
      const row=rosters[side].indexOf(expected[side].slots[i]);
      assert.equal(playerStats(team,row)[2][1],ram[0x184+side*6+5-i]);
    }
  }
}
await assert.rejects(start(0,12345603,defaultPlan),/initialization failed/);
await assert.rejects(start(0,defaultPlan,11345600),/initialization failed/);
console.log(count,'plans validated. Both sides of all five schools passed at kick-off and frame 100.');
