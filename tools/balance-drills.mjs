// Offline controller-only drills using the same wasm as the league.
// node tools/balance-drills.mjs <local.nes> [output] [speed=125] [pitchCount=6]
import {mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFileSync as read} from 'node:fs';
import {createEngine,captureGame} from '../web/engine.mjs';

console.debug=()=>{};
const mod=await WebAssembly.compile(read('build/web/game.wasm')),rom=read(process.argv[2]).subarray(-262144);
async function boot(a=0,b=4,g=0,s=125){
 const e=await createEngine(mod,rom,{screen:'wide',smoothMotion:true,removeFlicker:true},{slot:0,rules:{homeTeam:a,awayTeam:b,ground:g,speed:s,removeSlowdown:true}});
 const n=e.save(),off=Buffer.from(e.memory.buffer,e.state(),n).indexOf('HW  ')+31;
 const ram=()=>{e.save();return Buffer.from(e.memory.buffer,e.state()+off,2048);};
 const restore=snap=>{
   new Uint8Array(e.memory.buffer,e.state(),n).set(new Uint8Array(snap.data));
   if(!e.restore())throw Error('restore');
   e.restorePhase(snap.phase);e.restoreCounter(snap.counter);
   new Uint8Array(e.memory.buffer,e.keeperData(),e.keeperSize()).set(new Uint8Array(snap.keeper));
 };
 const who=side=>{const v=e.rivalView(side);if(v){const a=new Int16Array(e.memory.buffer,v,52);for(let j=0;j<12;j++)if(a[j*4]===3)return j;}return -1;};
 return {e,ram,restore,who,save:()=>captureGame(e,s),off,step:(a=0,b=0)=>e.step(a,b,1)};
}
const x=(r,j)=>r[0x43+j]+r[0x51+j]*256+r[0x35+j]/256;
const y=(r,j)=>r[0x6d+j]+r[0x7b+j]*256+r[0x5f+j]/256;
const signed=(n)=>(n<<16)>>16;
const vx=(r,j)=>signed(r[0x394+j]+r[0x3a1+j]*256)/256;
const vy=(r,j)=>signed(r[0x3ae+j]+r[0x3bb+j]*256)/256;
const act=(r,j)=>r[0x3fc+j]&127;
const [root='build/balance16',rate='125',ng='6']=process.argv.slice(3);
const speed=Number(rate);
const build=createHash('sha256').update(read('build/web/game.wasm')).digest('hex').slice(0,12);
const out=root+'/'+build+'/runs-'+speed;
mkdirSync(out,{recursive:true});
function player(r,j){
  return {x:x(r,j),y:y(r,j),vx:vx(r,j),vy:vy(r,j),z:signed(r[0x97+j]+r[0xa5+j]*256),move:act(r,j),power:r[0x362+j]};
}
for(let g=0;g<Number(ng);g++)for(let a=0;a<5;a++){
  const path=out+'/'+g+'-'+a+'.json';
  if(existsSync(path))continue;
  const {ram,e,restore,who,step,save}=await boot(a,a,g,speed);
  const record={team:a,ground:g,speed,build,drills:{}};
  let r=ram();
  const until=(limit,input)=>{
    for(let i=0;i<600;i++){
      if(r[0x510]>=limit)return;
      step(...input(r[0x510]));r=ram();
    }
    throw Error('No kickoff');
  };
  const setup=(t,pass=70)=>[t>=42&&t<49||t>=pass&&t<pass+4?128:0,t>=49?1:0];
  until(49,t=>setup(t));
  const start=save();
  const trial=(name,seed,j,input,limit)=>{
    restore(seed);
    const first=ram(),t0=first[0x510],kick=player(first,j);
    assert.equal(who(j===2?0:1),j);
    const trace=[];
    let last=-1;
    for(let f=0;f<200;f++){
      const r=ram(),t=(r[0x510]-t0)&255;
      if(t>limit)break;
      if(last!==t){
        last=t;
        const p=player(r,j);
        trace.push({f,t,...p,owner:r[0x32c],ball:act(r,12),super:!!(r[0x17f]&128),
          bx:x(r,12),by:y(r,12),bvx:vx(r,12),bvy:vy(r,12),bp:r[0x36e],st:r[0x329]&127,kind:e.counter()>>>8&255});
      }
      step(...input(t));
    }
    record.drills[name]=trace;
    return trace;
  };
  const free=trial('free',start,8,t=>[0,1],36);
  trial('chase',start,8,t=>[0,2],26);
  trial('freeHome',start,2,t=>[t>=5?2:0,1],32);
  trial('vertical',start,8,t=>[0,8],20);
  trial('diagonal',start,8,t=>[0,9],18);
  trial('turn',start,8,t=>[0,t<10?1:2],23);
  trial('coast',start,8,t=>[0,t<10?1:0],25);
  trial('tackleA',start,8,t=>[0,t<6?2:t<10?130:2],29);
  trial('tackleB',start,8,t=>[0,t<6?2:t<10?66:2],29);
  let possession;
  for(const pass of [70,66,75,80,65,85,88,60,91]){
    restore(start);r=ram();
    until(80,t=>setup(t,pass));
    for(let f=0;f<180&&r[0x510]<140;f++){
      if(r[0x32c]===2 && act(r,12)===3 && act(r,2)===0){
        record.call=pass;
        record.receive=r[0x510];
        possession=save();
        break;
      }
      step(...setup(r[0x510],pass));r=ram();
    }
    if(possession)break;
  }
  if(possession){
    trial('carry',possession,2,t=>[1,1],34);
    trial('carryBack',possession,2,t=>[2,1],34);
    trial('carryDiag',possession,2,t=>[9,1],20);
    trial('pass',possession,2,t=>[t<4?128:0,1],28);
    trial('shot',possession,2,t=>[t<4?65:1,1],45);
    trial('drive',possession,2,t=>[t>=7&&t<11?65:1,1],45);
    trial('jump',possession,2,t=>[t<4?193:1,1],35);
  }
  writeFileSync(path,JSON.stringify(record));
  console.log(g,a,record.call,record.receive,free[7].vx,record.drills.carry?.[6]?.vx,
    record.drills.shot?.find(s=>s.ball===8||s.ball===9)?.bp);
}
