// Compare two local builds using identical controller input. No timing threshold
// is portable, so assert equivalence and report the CPU time distributions.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createEngine} from './engine.mjs';

const [file,baseline] = process.argv.slice(2);
const rom = readFileSync(file).subarray(-262144);
const builds = await Promise.all([baseline,'build/web/game.wasm'].map(path=>WebAssembly.compile(readFileSync(path))));
const rules = {homeTeam:0,awayTeam:3,ground:0,removeSlowdown:true,speed:100};
const ms = n=>Number(n.toFixed(3));
function timings(a) {
  a.sort((x,y)=>x-y);
  return {mean:ms(a.reduce((x,y)=>x+y)/a.length),p95:ms(a[Math.floor(a.length*.95)])};
}
for (const [screen,ball,zoom,smoothMotion] of [
  ['wide',true,1,false],['wide',false,1,false],['4:3',true,1,false],['wide',true,0,true]
]) {
  const engines=await Promise.all(builds.map(module=>createEngine(module,rom,
    {screen,smoothMotion,removeFlicker:true},{slot:0,rules})));
  const total=[[],[]], draw=[[],[]];
  for (const e of engines) {
    if (ball) e.camera();
    e.zoom(zoom);
  }
  for (let f=0;f<420;f++) {
    const results=engines.map((e,i)=>{
      const t=performance.now();
      const n=e.step(f%47<25?129:8,f%30<23?66:4);
      const started=performance.now();
      const pixels=e.draw();
      const end=performance.now();
      if (f>=60) {
        total[i].push(end-t);
        draw[i].push(end-started);
      }
      const width=e.renderWidth(), height=e.renderHeight();
      return {width,height,hash:e.checksum(),
        picture:Buffer.from(e.memory.buffer,pixels,width*height*4),
        audio:Buffer.from(e.memory.buffer,e.sound(),n*2)};
    });
    const [a,b]=results;
    assert.equal(a.hash,b.hash,'Game state at '+f);
    assert.equal(a.width,b.width);
    assert.equal(a.height,b.height);
    assert(a.picture.equals(b.picture),'Picture at '+f);
    assert(a.audio.equals(b.audio),'Sound at '+f);
  }
  console.log(screen,ball?'ball':'personal',zoom?'70%':'100%',{draw:draw.map(timings),total:total.map(timings)});
}
console.log('All 1680 pictures, audio buffers and game checksums match.');
