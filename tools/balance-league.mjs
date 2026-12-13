// Offline balance study. Run from the repo root after building the web engine.
// node tools/balance-league.mjs <local.nes> [press|counter|pass] [workers] [output]
import {Worker,isMainThread,workerData} from 'node:worker_threads';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createEngine} from '../web/engine.mjs';
import {Rival,observe} from '../web/rival.mjs';
const [file,style='press',parallel='5',root='build/balance16']=process.argv.slice(2);
const levels={press:'Hard',counter:'Normal',pass:'Easy'};
if(!levels[style])throw Error('Unknown profile');
const wasm=readFileSync('build/web/game.wasm');
const build=createHash('sha256').update(wasm).digest('hex').slice(0,12);
const out=root+'/'+build+'/'+style;
const settings={screen:'wide',smoothMotion:true,removeFlicker:true,removeSlowdown:true};
const rng=x=>()=> (x=x*16807%2147483647)/2147483647;
const teams=[0,1,2,3,4];
const jobs=[];
for(const ground of [0,1,2,3,4,5])for(const a of teams)for(const b of teams)
  if(a!==b)jobs.push({ground,a,b,path:out+'/'+ground+'-'+a+'-'+b+'.json'});
if(isMainThread){
  mkdirSync(out,{recursive:true});
  const n=Math.min(+parallel,10);
  const t=Date.now();
  await Promise.all(Array.from({length:n},(_,id)=>new Promise((resolve,reject)=>{
    const w=new Worker(new URL(import.meta.url),{workerData:{id,n},argv:process.argv.slice(2)});
    w.on('error',reject);
    w.on('exit',code=>code?reject(new Error('Worker '+id+' exited '+code)):resolve());
  })));
  console.log('Completed',build,style,jobs.length,'matches in',(Date.now()-t)/1000,'s');
}else{
  console.debug=()=>{};
  const mod=await WebAssembly.compile(wasm),rom=readFileSync(file).subarray(-262144);
  const {id,n}=workerData;
  for(let i=id;i<jobs.length;i+=n){
    const {ground,a,b,path}=jobs[i];
    if(existsSync(path))continue;
    const start=performance.now();
    const e=await createEngine(mod,rom,settings,{slot:0,rules:{ground,homeTeam:a,awayTeam:b,speed:125,removeSlowdown:true}});
    const seeds=[123127+ground*515,754807+ground*319];
    const rivals=seeds.map((seed,k)=>new Rival(k,{level:levels[style],style},rng(seed)));
    const memory=()=>{const len=e.save();return Buffer.from(e.memory.buffer,e.state(),len);};
    const off=memory().indexOf('HW  ')+31;
    assert(off>=31);
    const data=[a,b].map(team=>({team,shots:0,supers:0,passes:0,box:0,third:0,carry:0,knockdowns:0,
      travel:0,sprints:0,shotspeed:[],moves:{},ball:{},actions:[],entries:0,keeper:0,stops:0}));
    let f=0,ticks=0,tick=-1,old=-1,oldCut=0,prev=null,lastZone=-1;
    for(;f<27000&&!e.over();f++){
      const p=rivals.map((ai,k)=>ai.tick(observe(e,k)));
      e.step(p[0],p[1],1);
      const cut=e.counter()>>>8&255,side=e.counter()>>>16&1;
      if(cut!==oldCut && cut===3)data[side].keeper++;
      if(cut!==oldCut && cut===4)data[side].stops++;
      oldCut=cut;
      if(f%2)continue; // 125% has at least two video frames per match update.
      const r=memory().subarray(off,off+2048);
      if(tick===r[0x510])continue;
      tick=r[0x510];
      if((r[0x329]&127)!==5){prev=null;old=-1;lastZone=-1;continue;}
      ticks++;
      const aBall=r[0x408]&127,who=r[0x32c],own=Math.floor(who/6);
      const x=r[0x4f]+r[0x5d]*256,y=r[0x79]+256*r[0x87];
      const zone=x>640?0:x<384?1:-1;
      if(zone>=0){
        data[zone].third++;
        if(zone!==lastZone)data[zone].entries++;
        if((x>768||x<256)&&Math.abs(y-232)<94)data[zone].box++;
      }
      lastZone=zone;
      if(own<2){
        const s=data[own];s.ball[aBall]=(s.ball[aBall]||0)+1;
        if(aBall===3)s.carry++;
        if((aBall===8||aBall===9)&&old!==8&&old!==9){
          s.shots++; s.shotspeed.push(r[0x36e]); if(r[0x17f]&128)s.supers++;
        }
        if([4,6,7].includes(aBall)&&![4,6,7].includes(old))s.passes++;
      }
      old=aBall;
      const now=[];
      for(let j=0;j<12;j++){
        const s=data[Math.floor(j/6)],m=r[0x3fc+j]&127;
        const x=r[0x43+j]+256*r[0x51+j]+r[0x35+j]/256,y=r[0x6d+j]+256*r[0x7b+j]+r[0x5f+j]/256;
        now.push([x,y,m]);
        if(!prev||j%6===5)continue;
        const [px,py,pm]=prev[j],dist=Math.hypot(x-px,y-py);
        if(m===10&&pm!==10)s.knockdowns++;
        if(dist>12)continue;
        s.travel+=dist;
        const action=s.moves[m]??=[0,0,0,0];
        action[0]++;action[1]+=dist;action[2]=Math.max(action[2],dist);action[3]+=+(who===j&&aBall===3);
      }
      prev=now;
    }
    assert(e.over()&&e.finalScore()>=0);
    const score=e.finalScore();
    for(let k=0;k<2;k++){
      const v=e.duelStats(k),s=data[k];
      s.goals=k?score%100:Math.floor(score/100);s.saves=v&255;s.counters=v>>>8&255;s.awakenings=v>>>16&255;
    }
    const sec=+((performance.now()-start)/1000).toFixed(2);
    writeFileSync(path,JSON.stringify({build,style,level:levels[style],ground,seeds,a,b,f,ticks,data,sec}));
    console.log(ground,a,b,data.map(s=>s.goals).join('-'),f,ticks,sec);
  }
}
