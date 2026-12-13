// Two real engines and a deterministic transport clock. Count waits caused
// by missing packets, independently of CPU cost, display rate or wall time.
import {createEngine} from './engine.mjs';
import {Link} from './net.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const rom=readFileSync(process.argv[2]).subarray(-262144);
const frames=480;
const masks=[1,65,9,1,129,2,0,2,10,130,4,66,8];
const wasm=await WebAssembly.compile(readFileSync('build/web/game.wasm'));
let reference;
for(const delay of [4,11,14]){
 const rules={mode:'rollback',inputDelay:1,speed:125,removeSlowdown:true,homeTeam:0,awayTeam:3,ground:0};
 const matches=[0,1].map(slot=>({slot,epoch:5,rules}));
 const engines=await Promise.all(matches.map(m=>createEngine(wasm,rom,{screen:'wide',smoothMotion:true,removeFlicker:true},m)));
 const q=[[],[]],checks=[[],[]],waits=[0,0];let t=0;
 const links=matches.map((m,i)=>new Link(m,msg=>{
   if(msg.type==='input')q[1-i].push({tick:t+delay,msg});
   if(msg.type==='digest')checks[i].push(msg.hash);
 }));
 for(;t<5000 && links.some(l=>l.frame<frames);t++){
   for(let i=0;i<2;i++){
     const l=links[i];
     while(q[i].length && q[i][0].tick<=t)l.receive(q[i].shift().msg);
     if(l.frame===frames)continue;
     const key=masks[(Math.floor(l.next/21)+i*5)%masks.length];
     if(l.advance(engines[i],key)===null)waits[i]++;
   }
 }
 for(let i=0;i<2;i++){
  const l=links[i];
  for(const p of q[i])if(p.msg.frame<frames)l.receive(p.msg);
  l.receive({type:'pause',id:123,frame:frames});
  l.advance(engines[i],0);
  assert.equal(l.confirmed,frames);
  assert(l.pause.parked);
 }
 assert.deepEqual(checks[0],checks[1]);
 assert.equal(engines[0].checksum(),engines[1].checksum());
 const hash=engines[0].checksum()>>>0;
 reference ??= hash;
 assert.equal(hash,reference,'Arrival time must not change the result');
 assert.equal(waits[0],waits[1]);
 if(delay<=11)assert.equal(waits[0],0);
 else assert(waits[0]>0 && waits[0]<frames/5);
 console.log({history:engines[0].historySize(),delay,frames,ticks:t,waits,hash});
}
