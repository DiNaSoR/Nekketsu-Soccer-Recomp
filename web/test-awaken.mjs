// A real kick-off and high shot, with charged fixture for each school.
import {readFileSync as read,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createEngine,captureGame} from './engine.mjs';
import {Director} from './replay.mjs';
const wasm=await WebAssembly.compile(read('build/web/game.wasm')),rom=read(process.argv[2]).subarray(-262144);
const opts={screen:'wide',smoothMotion:true,removeFlicker:true};
const boot=(homeTeam,slot,save)=>createEngine(wasm,rom,opts,{slot,rules:{homeTeam,awayTeam:3,ground:0,speed:125,removeSlowdown:true}},save);
function ram(e){
  const n=e.save();
  const blob=Buffer.from(e.memory.buffer,e.state(),n);
  return blob.subarray(blob.indexOf('HW  ')+31);
}
for(const team of [-1,0,1,2,3,4]){
  const a=await boot(Math.max(0,team),0),b=await boot(Math.max(0,team),1),d=new Director();
  const [pass,trigger,key]=[[87,119,192],[97,129,65],[90,119,65],[87,116,65],[87,125,192]][Math.max(0,team)];
  let active=0,peak=0,spot=0,max=0,passes=0;
  for(let i=0;i<850;i++){
    const r=ram(a),t=r[0x510];
    if(team>=0 && i===185)for(const e of [a,b])new Uint8Array(e.memory.buffer,e.keeperData(),e.keeperSize())[26]=3;
    const pads=[(t>=42&&t<49||t>=pass&&t<pass+4)?128:t>=trigger&&t<trigger+3?key:0,team<0&&t===139?192:0];
    if(i%9===0){
      assert(b.checkpoint());b.step(255,0,1);assert(b.rewindFrame(i));
    }
    const n=a.step(...pads,0);
    b.step(...pads,1);
    assert.equal(a.checksum(),b.checksum());
    const sample=d.sample(a,i,n);if(sample)d.commit(sample);
    if(d.instant)++spot;
    if(i<185)passes=Math.max(passes,a.duelStats(0)>>>24);
    if((a.counter()>>>8&255)===5){
      max=Math.max(max,ram(a)[0x36e]);const age=a.counter()&255;
      if(age===38){
        const resumed=await boot(team,0,captureGame(a,125));assert.equal(resumed.checksum(),a.checksum());
        if(process.argv[3])writeFileSync(process.argv[3]+'/'+team+'.rgba',Buffer.from(a.memory.buffer,a.draw(),512*288*4));
      }
      if(age<=108){
        ++active;
        if(age===65){const ptr=a.draw();assert.equal(a.renderWidth(),512);
          if(process.argv[3])writeFileSync(process.argv[3]+'/'+team+'b.rgba',Buffer.from(a.memory.buffer,ptr,512*288*4));}
        for(const v of new Int16Array(a.memory.buffer,a.sound(),n))peak=Math.max(peak,Math.abs(v));
      }
    }
    if(team>=0 && active>=108 && (a.counter()&255)>137)break;
  }
  console.log({team,passes,active,peak,max,spot,frames:d.frames.length,clip:d.best?.name,length:d.best?.frames.length});
  if(team>=0){
    assert.equal(active,108);assert(peak>3000);assert.equal(a.duelStats(0)>>>16&255,1);
    if(team===0)assert.equal(max,70);
    if(team===2)assert.equal(max,75);
  }else{
    assert(spot>40);assert(d.best?.goal && d.best.kind===1 || d.best?.goal && d.best.kind===2);
    assert(d.best.frames.length>30);
  }
  assert(passes>0);
}
