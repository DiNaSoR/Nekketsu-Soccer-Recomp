// node web/test-rival.mjs <local-copy.nes> <room-endpoint> <site-origin>
import {testPlayer} from './test-account-client.mjs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {connect,roomCode} from './net.mjs';
import {RivalMatch} from './rival.mjs';
import {createEngine} from './engine.mjs';
const [file,endpoint,origin]=process.argv.slice(2);
const WS=createRequire(import.meta.url)('ws');
class Socket extends WS { constructor(url) { super(url,{origin}); } }
const wasm=readFileSync('build/web/game.wasm');
const mod=await WebAssembly.compile(wasm);
const build=createHash('sha256').update(wasm).digest('hex').slice(0,12);
const rom=readFileSync(file).subarray(-262144);
const response=await fetch(endpoint.replace(/^ws/,'http')+'/ai',{headers:{origin}});
assert.equal(response.headers.get('access-control-allow-origin'),origin);
const hosts=await response.json();
assert.deepEqual(hosts.map(b=>b.level),['Easy','Normal','Hard']);
const connections=[];
async function until(check) {
  const deadline=Date.now()+12000;
  while(!check()) {
    if (Date.now()>deadline) throw Error('Timed out waiting for '+check);
    await wait(15);
  }
}
async function enter(code,host=false) {
  const p={};
  Object.assign(p,await connect(endpoint,host,code,{pass:await (await testPlayer(endpoint,origin)).pass(),name:'Test',build,team:0,speed:125},m=>{
    if (m.type==='room') p.room=m.room;
    if (m.type==='start') p.start=m;
    if (m.type==='end') p.start=null;
    if (m.type==='closed') p.closed=true;
  },Socket));
  connections.push(p);
  await until(()=>p.room);
  return p;
}
async function play(p,slot) {
  p.send({type:'lobby_kickoff'});
  await until(()=>p.start);
  assert.equal(p.start.slot,slot);
  const settings={screen:'wide',smoothMotion:true,removeFlicker:true};
  const e=await createEngine(mod,rom,settings,p.start);
  const link=new RivalMatch(p.start,p.send);
  const seen=new Set();
  let seed=13;
  link.opponent.random=()=> (seed=seed*16807%2147483647)/2147483647;
  const tick=link.opponent.tick.bind(link.opponent);
  link.opponent.tick=pic=>{
    const pad=tick(pic);
    assert.equal(pad&0x30,0);
    assert.notEqual(pad&3,3);
    assert.notEqual(pad&12,12);
    if (link.next<link.opponent.tuning.reaction) assert.equal(pad,0);
    if (pic) for(let i=0;i<52;i+=4) {
      if (pic[i]===-1) assert(pic.slice(i+1,i+4).every(x=>!x));
      if (pic[i]===3) seen.add('marker');
    }
    if (pad&15) seen.add('movement');
    if (pad&192) seen.add('action');
    return pad;
  };
  for(let f=0;f<920;f++) {
    assert(link.advance(e,f%88<9?129:1)>0);
    if(f%10===0) e.draw();
    if (f%90===0) await wait(1);
  }
  assert.deepEqual([...seen].sort(),['action','marker','movement']);
  link.send({type:'stop'});
  await until(()=>!p.start && p.room.phase==='lobby');
  assert(p.room.ai && p.room.members.find(m=>m.ai).ready);
  console.log('Played against',p.room.ai.name,p.room.ai.level,'human seat',slot);
}
try {
  const a=await enter('ai-'+hosts[0].id);
  const parallel=await enter('ai-'+hosts[0].id);
  assert.equal(a.room.hostId,a.room.members.find(m=>m.ai).id);
  a.send({type:'lobby_ai',level:'Hard'});
  await until(()=>a.room.ai.level==='Hard');
  assert.equal(parallel.room.ai.level,'Easy');
  parallel.close();
  await play(a,1);
  a.close();
  const code=roomCode(), h=await enter(code,true);
  h.send({type:'lobby_ai',level:'Normal'});
  await until(()=>h.room.ai);
  assert.equal(h.room.members.length,2);
  await assert.rejects(enter(code),/full/);
  await play(h,0);
  h.send({type:'lobby_ai',remove:true});
  await until(()=>!h.room.ai && h.room.members.length===1);
  const g=await enter(code);
  await until(()=>h.room.members.length===2);
  h.send({type:'lobby_ai',level:'Easy'});
  h.send({type:'lobby_ready',ready:true});
  await until(()=>g.room.members.find(m=>m.isHost)?.ready);
  assert(!g.room.ai && !h.room.ai);
  g.close();
  await until(()=>h.room.members.length===1);
  h.send({type:'lobby_ai',level:'Easy'});
  await until(()=>h.room.ai?.level==='Easy');
  console.log('AI discovery, isolation, human precedence, invitation, removal and re-invitation passed.');
} finally {
  for(const c of connections) c.close();
}
