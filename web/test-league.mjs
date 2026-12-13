// Local Worker only. Plays an entire match through two engines, including a
// lost seat, a reconnect and a rematch. Never add test scores to the live ladder.
import assert from 'node:assert/strict';
import {readFileSync as read} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import {connect,Link} from './net.mjs';
import {createEngine} from './engine.mjs';
import {Director} from './replay.mjs';
const origin='http://127.0.0.1:8180', url='ws://127.0.0.1:8874';
const wasm=read('build/web/game.wasm'),build=createHash('sha256').update(wasm).digest('hex').slice(0,12);
const mod=await WebAssembly.compile(wasm),rom=read(process.argv[2]).subarray(-262144);
const WS=createRequire(import.meta.url)('ws');
const sockets=[];
class Socket extends WS {constructor(path){super(path,{origin});sockets.push(this);}}
const until=async(f,ms=10000)=>{
  const end=Date.now()+ms;
  while(!f()){if(Date.now()>end)throw Error('Timeout '+f);await wait(12);}
};
const peers=[];
async function account(name,team){
  const request=async(data,key)=>{
    const r=await fetch('http://127.0.0.1:8874/account',{method:'POST',headers:{origin,'Content-Type':'application/json',
      ...(key?{Authorization:'Bearer '+key}:{})},body:JSON.stringify(data)});
    assert.equal(r.status,200);return r.json();
  };
  const {player,session:key}=await request({action:'register',username:name+randomBytes(5).toString('hex'),
    avatar:team,password:randomBytes(22).toString('hex')});
  const {pass}=await request({action:'pass',purpose:'league',owner:player.id},key);
  const p={name,team,key,ws:new Socket(url+'/league/'+build)};
  p.cmd=msg=>p.ws.send(JSON.stringify(msg));
  p.ws.onopen=()=>p.cmd({type:'login',pass});
  p.ws.onmessage=({data})=>{
    const m=JSON.parse(data);
    if(m.type==='pulse')p.cmd({type:'echo',n:m.n});
    if(m.type==='board')p.board=m;
    if(m.type==='found')p.found=m;
    if(m.type==='error')throw Error(m.text);
  };
  return p;
}
async function enter(p){
  const {slot,room,ticket}=p.found;
  const session=await connect(url,!slot,room,{slot,ticket,team:p.team,build},m=>{
    if(m.type==='room')p.room=m.room;
    if(m.type==='closed')p.closed=m.reason;
    if(m.type==='start')p.link=new Link(m,p.send);
    if(m.type==='connection' && m.self && !m.waiting)p.recovered=true;
    if(m.type==='end')p.end=m.reason;
    if(['input','pause','paused','resume'].includes(m.type))p.link.receive(m);
  },Socket);
  Object.assign(p,session);
}
try{
  peers.push(await account('Mika',0),await account('Haru',3));
  await until(()=>peers.every(p=>p.board?.me?.rating===1000));
  for(const p of peers)p.cmd({type:'search',ranked:true,team:p.team});
  await until(()=>peers.every(p=>p.found));
  console.log('Matched two league accounts in a private ranked room');
  await Promise.all(peers.map(enter));
  await until(()=>peers.every(p=>p.link));
  assert(peers.every(p=>p.link.start.ranked));
  const short=process.argv.includes('--short');
  {
    for(const p of peers){
      p.e=await createEngine(mod,rom,{screen:'wide',smoothMotion:true,removeFlicker:true},p.link.start);
      p.link.director=new Director();
    }
    const start=Date.now();
    let cut=false;
    while(peers.some(p=>!p.stopped)){
      if(short && peers.every(p=>p.link.confirmed>420)){
        peers[0].link.send({type:'stop'});
        break;
      }
      if(peers.some(p=>p.closed || p.end))throw Error(peers.map(p=>p.closed||p.end).join('/'));
      if(Date.now()-start>340000)throw Error('Finished too late');
      for(const p of peers)if(!p.stopped){
        const {link:l,e}=p;
        if(!cut && l.frame>=348){
          cut=true;
          sockets.find(s=>s.url.includes('/duel/')).terminate();
        }
        if(l.frame*16.64>Date.now()-start)continue;
        const b=(l.frame-30)%160;
        const a=b<0?0:b<40?1:b<46?65:b<80?1:b<110?9:b<116?128:b<150?4:0;
        const v=b<10?0:b<60?2:b<66?66:b<100?6:b<106?128:b<140?8:0;
        l.advance(e,l.start.slot?v:a);
        if(l.frame>0 && l.frame%2000===0 && p===peers[0])console.log('frame',l.frame);
        if(l.over){
          const score=[Math.floor(l.score/100),l.score%100];
          console.log('full time',l.report,score);
          l.send({type:'stop',full:true,score,...l.report});
          p.stopped=true;
        }
      }
      await wait(3);
    }
    await until(()=>peers.every(p=>p.room?.verdict));
    assert(peers.every(p=>p.link.director.best));
    assert(peers.some(p=>p.recovered));
    if(short){
      assert.equal(peers[0].room.verdict.forfeit,peers[0].link.start.slot);
      console.log('Restored seat. Forfeit settled',peers[0].room.verdict);
    }else{
      assert(peers.every(p=>p.end==='Full time'));
      assert.deepEqual(peers[0].link.report,peers[1].link.report);
      console.log('Agreed score, stats and final digest after reconnect.');
    }
  }
  for(const p of peers){p.board=null;p.cmd({type:'board'});}
  await until(()=>peers.every(p=>p.board?.me?.rank));
  for(const p of peers){
    const m=p.board.me;assert.equal(m.wins+m.losses+m.draws,1);
    assert(p.board.rows.some(x=>x.id===m.id));
    assert(!JSON.stringify(p.board).includes(p.key));
    p.send({type:'lobby_rematch'});
  }
  await until(()=>peers.every(p=>p.link.start.epoch===2));
  console.log('Ranking, leaderboard and one-click rematch passed');
}finally{
  for(const p of peers)p.close?.();
  for(const s of sockets)if(s.readyState===1)s.close();
}
