// Cross-client queue check. A random build keeps these two anonymous players
// separate from real users and leaves the league tables untouched.
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {connect} from './net.mjs';
const WS=createRequire(import.meta.url)('ws');
const [endpoint='ws://127.0.0.1:8874',origin='http://127.0.0.1:8180']=process.argv.slice(2);
const build=randomBytes(6).toString('hex');
const sockets=[],peers=[];
const until=async predicate=>{
  const end=Date.now()+15000;
  while(!predicate()){
    if(Date.now()>end)throw Error('Timeout waiting for '+predicate);
    await wait(20);
  }
};
function player(team,client){
  class Socket extends WS {
    constructor(url){super(url,{origin:client});sockets.push(this);}
  }
  const ws=new Socket(endpoint+'/league/'+build);
  const p={ws,Socket,team};
  const send=m=>ws.send(JSON.stringify(m));
  ws.onopen=()=>send({type:'board'});
  ws.onmessage=({data})=>{
    const m=JSON.parse(data);
    if(m.type==='pulse')send({type:'echo',n:m.n});
    if(m.type==='board'){
      assert(Array.isArray(m.rows)&&!m.me&&m.season===m.current);
      send({type:'search',team,name:'Tester '+team,ranked:false});
    }
    if(m.type==='found'){p.ticket=m;ws.close();}
    if(m.type==='error')throw Error(m.text);
  };
  return p;
}
try{
  peers.push(player(1,origin),player(4,'http://tauri.localhost'));
  await until(()=>peers.every(p=>p.ticket));
  assert.equal(peers[0].ticket.room,peers[1].ticket.room);
  assert.notEqual(peers[0].ticket.slot,peers[1].ticket.slot);
  await Promise.all(peers.map(async p=>{
    const {slot,ticket,room}=p.ticket;
    const session=await connect(endpoint,false,room,{slot,ticket,build,team:p.team},m=>{
      if(m.type==='start')p.start=m;
      if(m.type==='connection' && m.self && !m.waiting)p.back=true;
      if(m.type==='input')p.input=m;
      if(m.type==='end')p.end=m;
    },p.Socket);
    Object.assign(p,session);
  }));
  await until(()=>peers.every(p=>p.start));
  assert(peers.every(p=>!p.start.ranked));
  sockets.find(s=>s.url.includes('/duel/')).terminate();
  await until(()=>peers.some(p=>p.back));
  for(const p of peers)p.send({type:'input',pad:p.team,frame:0,epoch:p.start.epoch});
  await until(()=>peers.every(p=>p.input));
  assert.equal(peers[0].input.pad,peers[1].team);
  assert.equal(peers[1].input.pad,peers[0].team);
  peers[1].send({type:'stop',epoch:peers[1].start.epoch});
  await until(()=>peers.every(p=>p.end));
  for(const p of peers)p.send({type:'lobby_rematch'});
  await until(()=>peers.every(p=>p.start.epoch===2));
  console.log('Public ladder read, browser/desktop Quick Match, recovery, input and rematch passed.');
}finally{
  for(const p of peers)p.close?.();
  for(const s of sockets)if(s.readyState===1)s.close();
}
