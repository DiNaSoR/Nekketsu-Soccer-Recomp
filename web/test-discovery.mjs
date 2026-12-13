// Exercise the worker with isolated build IDs. Test rooms never appear on a real player's board.
import {testPlayer} from './test-account-client.mjs';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import {connect,roomCode} from './net.mjs';

const WS=createRequire(import.meta.url)('ws');
const [endpoint='ws://127.0.0.1:8874',origin='http://127.0.0.1:8180']=process.argv.slice(2);
const build=randomBytes(6).toString('hex'), other=randomBytes(6).toString('hex');
class Socket extends WS { constructor(url) { super(url,{origin}); } }
const sessions=[];
async function until(ok,label) {
  const end=Date.now()+9000;
  while (!ok()) {
    if (Date.now()>end) throw Error('Timeout waiting for '+label);
    await wait(20);
  }
}
function browse(engine) {
  const board={};
  const socket=new Socket(endpoint+'/browse/'+engine);
  sessions.push(socket);
  socket.on('message',data=>{ board.rows=JSON.parse(data); });
  return board;
}
async function enter(code,host,opts={}) {
  const p={pings:new Map()};
  const hello={pass:await (await testPlayer(endpoint,origin)).pass(),build,team:1,name:'Akira',roomName:'Night Cup',speed:115,...opts};
  const connection=await connect(endpoint,host,code,hello,msg=>{
    if (msg.type==='room') p.room=msg.room;
    if (msg.type==='latency') p.pings.set(msg.id,msg.ms);
    if (msg.type==='closed') p.closed=true;
  },Socket);
  sessions.push(connection);
  return Object.assign(p,connection);
}

async function probe(code,engine=build) {
  const url=endpoint.replace(/^ws/,'http')+'/ping/'+code+'?build='+engine;
  const res=await fetch(url,{headers:{origin}});
  assert.equal(res.headers.get('access-control-allow-origin'),origin);
  assert.equal(res.headers.get('cache-control'),'no-store');
  return res.status;
}

try {
  const one=browse(build), two=browse(build), different=browse(other);
  await until(()=>[one,two,different].every(b=>b.rows?.length===0),'initial empty boards');
  const code=roomCode(), secret=roomCode();
  await enter(secret,true,{listed:false});
  await enter(roomCode(),true); // older code-only launcher
  const host=await enter(code,true,{listed:true});
  const visible=(count,label)=>until(()=>[one,two].every(b=>b.rows.length===count),label);
  await visible(1,'public host');
  await until(()=>host.pings.get(1)>0,'host round trip');
  assert.equal(await probe(code),204);
  assert.equal(await probe(secret),404);
  assert.equal(await probe(code,other),404);
  assert.equal(host.room.members.length,1);
  assert.deepEqual(one.rows,[{roomCode:host.room.roomCode,roomName:'Night Cup',hostName:'Akira',team:1,speed:115}]);
  assert.deepEqual(one.rows,two.rows);
  assert.deepEqual(different.rows,[]);
  const late=browse(build);
  await until(()=>late.rows?.length===1,'late viewer');
  host.send({type:'lobby_team',team:3});
  await until(()=>late.rows[0]?.team===3,'team update');
  const privateGuest=await enter(secret,false);
  assert.equal(privateGuest.room.listed,false);
  privateGuest.close();
  const guest=await enter(one.rows[0].roomCode,false,{name:'Hana'});
  await visible(0,'guest took last seat');
  await until(()=>host.pings.get(2)>0 && guest.pings.get(2)>0,'guest round trip');
  assert.equal(guest.pings.get(2),host.pings.get(2));
  assert(guest.room.members.find(member=>member.id===1).pingMs>0);
  assert.equal(await probe(code),404);
  await assert.rejects(()=>enter(code,false),/full/);
  guest.send({type:'lobby_chat',text:'Previous match'});
  await until(()=>host.room.chat.length===1,'guest chat');
  guest.close();
  await visible(1,'vacated seat');
  host.send({type:'lobby_ai',level:'Normal'});
  await visible(0,'AI occupied the seat');
  assert.equal(await probe(code),404);
  host.send({type:'lobby_ai',remove:true});
  await visible(1,'removed AI');
  const again=await enter(code,false);
  assert.deepEqual(again.room.chat,[]);
  await visible(0,'next guest');
  host.send({type:'lobby_kick',member:2});
  await visible(1,'guest removed');
  const second=await enter(roomCode(),true,{listed:true,name:'Riku'});
  await visible(2,'two public rooms');
  host.close();
  await visible(1,'first host left');
  assert.equal(one.rows[0].hostName,'Riku');
  second.close();
  await visible(0,'last public room closed');
  assert.deepEqual(different.rows,[]);
  console.log('Room probes, player ping, live listing, code-only rooms, compatible builds, join, capacity, AI, chat reset and removal passed.');
} finally {
  for (const session of sessions) session.close();
}
