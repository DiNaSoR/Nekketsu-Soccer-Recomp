// Integration test, run against a test room on a deployed worker. Requires ws 8.
import {testPlayer} from './test-account-client.mjs';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {createEngine} from './engine.mjs';
import {Link,connect,roomCode} from './net.mjs';
const WS = createRequire(import.meta.url)('ws');
const [file,endpoint,origin,mode='rollback'] = process.argv.slice(2);
const speed=Number(process.argv[6] ?? 125);
assert([100,115,125,150].includes(speed));
assert(['delay','rollback'].includes(mode));
// Compare every committed frame, including frames revised by a late packet.
class TestLink extends Link {
  hashes=[];
  revisions=0;
  simulate(engine,f,...args) {
    const entry=super.simulate(engine,f,...args);
    if (f<this.frame) ++this.revisions;
    entry.actual=engine.checksum();
    return entry;
  }
  confirm(entry) {
    super.confirm(entry);
    this.hashes.push(entry.actual);
  }
}
class Socket extends WS { constructor(url) { super(url,{origin}); } }
const bytes = readFileSync(file);
const rom = bytes.subarray(bytes.length===262160 ? 16 : 0);
assert.equal(createHash('sha1').update(rom).digest('hex'),'ed8a0b142b42bb7571d97ca934ab58e7c3295716');
const wasm = readFileSync('build/web/game.wasm');
const module = await WebAssembly.compile(wasm);
const build = createHash('sha256').update(wasm).digest('hex').slice(0,12);
const code = roomCode();
const peers = [{},{}];
async function until(f) {
  const end = Date.now()+25000;
  while (!f()) {
    if (Date.now()>end) throw new Error('Timeout '+f);
    await wait(15);
  }
}
async function join(i) {
  const p=peers[i];
  const connection=await connect(endpoint,i===0,code,{pass:await (await testPlayer(endpoint,origin)).pass(),build,name:'Test '+(i+1),roomName:'Private test',team:i,speed:i===0?115:100},m=>{
    if (m.type==='room') p.room=m.room;
    if (m.type==='closed') p.closed=m.reason;
    if (m.type==='end') p.end=m.reason;
    if (m.type==='start') p.link=new TestLink(m,p.send);
    if (['input','pause','paused','resume'].includes(m.type)) p.link.receive(m);
  },Socket);
  Object.assign(p,connection);
}
try {
  await join(0);
  await join(1);
  const [a,b]=peers;
  await until(()=>a.room?.members.length===2 && b.room?.members.length===2);
  assert.equal(a.room.roomCode.replace('-',''),code);
  assert.equal(b.room.rules.awayTeam,1);
  console.log('Host and guest connected.');
  await assert.rejects(()=>connect(endpoint,false,code,{build,name:'Test',team:3},()=>{},Socket),/full/);
  assert.equal(a.room.rules.mode,'rollback');
  assert.equal(a.room.rules.inputDelay,1);
  assert.equal(b.room.rules.speed,115);
  const inputDelay=mode==='rollback'?1:8;
  a.send({type:'lobby_rules',rules:{ground:0,inputDelay,mode,speed,removeSlowdown:true}});
  b.send({type:'lobby_rules',rules:{ground:0,inputDelay,mode,speed:100,removeSlowdown:true}});
  b.send({type:'lobby_team',team:2});
  await until(()=>peers.every(p=>p.room.rules.awayTeam===2 && p.room.rules.mode===mode &&
    p.room.rules.inputDelay===inputDelay && p.room.rules.speed===speed));
  for (const p of peers) p.send({type:'lobby_ready',ready:true});
  await until(()=>a.room.members.every(m=>m.ready));
  a.send({type:'lobby_team',team:0,plan:12345600});
  await until(()=>peers.every(p=>p.room.rules.homePlan===12345600 && p.room.members.every(m=>!m.ready)));
  b.send({type:'lobby_team',team:2,plan:65432130});
  a.send({type:'lobby_team',team:0,plan:12344614}); // duplicated player
  a.send({type:'lobby_team',team:0,plan:12345603}); // illegal shot frequency
  await until(()=>peers.every(p=>p.room.rules.awayPlan===65432130));
  for(const p of peers)p.send({type:'lobby_ready',ready:true});
  await until(()=>a.room.members.every(m=>m.ready));
  a.send({type:'lobby_kickoff'});
  await until(()=>peers.every(p=>p.link));
  assert.equal(a.link.start.host,true,'Worker still serving old room protocol');
  assert.equal(b.link.start.host,false);
  for (const p of peers) assert.equal(p.link.start.rules.speed,speed);
  for(const p of peers){
    assert.equal(p.link.start.rules.homePlan,12345600);
    assert.equal(p.link.start.rules.awayPlan,65432130);
  }
  console.log('Game plans synchronized and ready reset');
  console.log('Both seats received the host speed',speed+'%');
  for (const p of peers) p.engine=await createEngine(module,rom,{screen:p===a?'wide':'4:3',smoothMotion:true,removeFlicker:true},p.link.start);
  const begin=Date.now();
  let pauses=0, due=performance.now();
  a.engine.zoom(0);
  while (peers.some(p=>p.link.frame<360)) {
    if (pauses<2 && !a.link.pause && !b.link.pause && Math.min(a.link.frame,b.link.frame)>=85+pauses*120) {
      const source=peers[pauses];
      if (!source.link.pending) source.link.togglePause();
    }
    if (peers.every(p=>p.link.pause?.ready)) {
      const by=pauses===0?'home':'away';
      assert.equal(a.link.pause.by,by);
      assert.equal(a.link.frame,b.link.frame);
      const at=a.link.frame;
      const hash=a.engine.checksum();
      for (const p of peers) {
        assert.equal(p.link.advance(p.engine,255),null);
        assert.equal(p.link.frame,at);
        assert.equal(p.engine.checksum(),hash);
      }
      await wait(200);
      peers[1-pauses].link.togglePause();
      await until(()=>peers.every(p=>!p.link.pause));
      console.log(by,'paused both players at',at,'and other player resumed');
      ++pauses;
    }
    for (const [i,p] of peers.entries()) {
      assert(!p.end && !p.closed,p.end||p.closed);
      assert(Date.now()-begin<40000,'Input timeout');
      if (p.link.frame>=360) continue;
      if (p.link.advance(p.engine,p.link.frame%44<21?i===0?129:66:4)!==null) {
        p.engine.draw();
      }
    }
    due=Math.max(due+1000/60.0988,performance.now()-50);
    await wait(Math.max(0,due-performance.now()));
  }
  assert.equal(pauses,2);
  a.link.togglePause();
  await until(()=>peers.every(p=>p.link.pause));
  await until(()=>{
    for (const p of peers) p.link.advance(p.engine,0);
    return peers.every(p=>p.link.pause?.ready);
  });
  assert(a.link.confirmed>=360);
  assert.equal(a.link.frame,a.link.confirmed);
  assert.equal(b.link.frame,b.link.confirmed);
  assert.deepEqual(a.link.hashes,b.link.hashes);
  console.log(mode, a.link.confirmed,'live match frames synchronized in', Date.now()-begin,
    'ms including pauses. Replayed frames per player:',peers.map(p=>p.link.revisions));
  b.link.send({type:'stop'});
  await until(()=>peers.every(p=>p.end && p.room.phase==='lobby'));
  a.close();
  await until(()=>b.closed);
  console.log('Match exit, rematch lobby and room closure passed.');
} finally {
  for (const p of peers) p.close?.();
}
