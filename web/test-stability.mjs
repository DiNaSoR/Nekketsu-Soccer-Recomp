// No server or ROM required. Simulate a blackholed connection whose WebSocket
// stays OPEN, then interrupt a write while replaying the reliable stream.
import assert from 'node:assert/strict';
import {connect,Link} from './net.mjs';
import {Director} from './replay.mjs';

async function reconnect(){
  const original={setTimeout,clearTimeout,setInterval,clearInterval}, dateNow=Date.now;
  let now=10000;
  const timers=new Set(), sockets=[], events=[];
  const schedule=(run,delay,repeat=false)=>{
    const timer={run,at:now+delay,repeat};
    timers.add(timer);
    return timer;
  };
  const tick=dt=>{
    const until=now+dt;
    while(timers.size){
      const t=[...timers].sort((a,b)=>a.at-b.at)[0];
      if(t.at>until)break;
      now=t.at;
      if(t.repeat)t.at+=t.repeat;
      else timers.delete(t);
      t.run();
    }
    now=until;
  };
  class Socket {
    sent=[];
    constructor(url){this.url=url;sockets.push(this);}
    open(){this.readyState=1;this.onopen();}
    send(packet){
      if(this.broken)throw new Error('Interrupted write');
      this.sent.push(JSON.parse(packet));
    }
    message(m){this.onmessage({data:JSON.stringify(m)});}
    close(){this.readyState=3;}
  }
  Date.now=()=>now;
  globalThis.setInterval=(run,delay)=>schedule(run,delay,delay);
  globalThis.setTimeout=schedule;
  globalThis.clearInterval=globalThis.clearTimeout=t=>timers.delete(t);
  try{
    const promise=connect('ws://localhost',true,'ABCDEFGH',{},m=>events.push(m),Socket);
    const first=sockets[0];
    first.open();
    assert(first.sent[0].recover);
    first.message({type:'seat',id:23,secret:'test'});
    first.message({type:'room',_n:1,_ack:0});
    const session=await promise;
    first.message({type:'start',_n:2,_ack:0});
    session.send({type:'input',frame:0});
    const stale=first.onmessage;
    tick(4000);
    assert(first.sent.some(m=>m.type==='ping'));
    assert.equal(first.readyState,1);
    tick(1000);
    assert.equal(first.readyState,3);
    assert.equal(events.at(-1).waiting,true);
    session.send({type:'input',frame:1});
    tick(250);
    const second=sockets[1];
    assert(second.url.endsWith('/resume/ABCDEFGH'));
    second.open();
    assert.deepEqual(second.sent[0],{type:'resume-seat',ack:2,id:23,secret:'test'});
    stale({data:'not JSON'});
    second.message({type:'restored',ack:1});
    assert.equal(events.at(-1).waiting,false);
    assert.deepEqual(second.sent.slice(1).map(m=>m._n),first.sent.slice(2).map(m=>m._n).concat(first.sent.length));
    const ack=second.sent.at(-1)._n;
    second.message({type:'pong',_n:3,_ack:ack});
    second.broken=true;
    session.send({type:'input',frame:2});
    assert.equal(events.at(-1).waiting,true);
    tick(250);
    const third=sockets[2];
    third.open();
    third.broken=true;
    third.message({type:'restored',ack});
    tick(250);
    const fourth=sockets[3];
    fourth.open();
    fourth.message({type:'restored',ack});
    assert.deepEqual(fourth.sent.slice(1),[{type:'input',frame:2,_n:ack+1,_ack:3}]);
    assert.equal(events.at(-1).waiting,false);
    session.close();
    assert.equal(timers.size,0);
    assert(!events.some(m=>m.type==='closed'));
  }finally{
    Object.assign(globalThis,original);
    Date.now=dateNow;
  }
}

// Pause while a long prediction is being repaired. Later inputs arrive between
// paints. A partially rebuilt state must never be reported as confirmed.
function pauseDuringRepair(){
  const sent=[],states=[0], start={epoch:3,slot:0,rules:{mode:'rollback',inputDelay:1}};
  const link=new Link(start,m=>sent.push(m));
  const snapshots=new Set();
  const engine={
    step(a,b){ states.push(states.at(-1)*7+a+b); return 1; },
    historySize:()=>12,
    checkpoint(){snapshots.add(states.length-1);return true;},
    rewindFrame(f){
      assert(snapshots.has(f));
      assert(f<states.length-1);
      states.length=f+1;
      return true;
    },
    over:()=>false,
    checksum:()=>states.at(-1)
  };
  const remote=f=>link.receive({type:'input',frame:f,pad:f+2});
  for(let i=0;i<12;i++)assert.equal(link.advance(engine,1),1);
  assert.equal(link.advance(engine,1),null);
  assert.equal(link.frame,12);
  link.receive({type:'input',epoch:2,frame:0,pad:99});
  remote(0);
  assert.equal(link.advance(engine,1,false,0),null);
  assert.equal(link.correcting,1);
  for(let i=1;i<=3;i++){
    remote(i);
    assert.equal(link.advance(engine,1,false,0),null);
    assert.equal(link.confirmed,0);
  }
  for(let i=4;i<7;i++)remote(i);
  link.receive({type:'pause',frame:7,id:4});
  for(let i=0;i<5 && !link.pause.parked;i++)assert.equal(link.advance(engine,1,false,0),null);
  assert.equal(link.confirmed,7);
  assert.equal(link.correcting,null);
  assert.equal(link.frame,7);
  let expected=0;
  for(let i=0;i<7;i++)expected=expected*7+1+i+2;
  assert.equal(engine.checksum(),expected);
  assert.equal(sent.filter(m=>m.type==='input').length,14);
  assert.equal(sent.at(-1).type,'parked');
  assert.equal(sent.at(-1).hash,expected);
}

function retainedReplays(){
  const memory={buffer:new ArrayBuffer(320*180*4+128)};
  const d=new Director(), e={
    memory, counter:()=>0, goalAge:()=>0, inMatch:()=>true,
    cinematic:()=>false, replayCam:()=>128, sound:()=>0, duelStats:()=>0, rivalView:()=>0
  };
  const pixels=new Uint8ClampedArray(memory.buffer,128);
  const samples=new Int16Array(memory.buffer,0,8);
  const arrays=new Set();
  for(let f=0;f<900;f++){
    pixels[0]=f%251;
    samples[0]=f;
    if(!(f%6))d.discard(d.sample(e,f,8));
    const shot=d.sample(e,f,8);
    if(shot.pixels)arrays.add(shot.pixels);
    d.commit(shot);
  }
  assert(arrays.size<110);
  assert.equal(d.best.frames[0][0],0);
  assert.equal(d.best.frames.at(-1)[0],147);
  assert.equal(d.best.audio.at(-1)[0],147);
  assert.equal(d.sound.at(-1)[0],899);
}
await reconnect();
pauseDuringRepair();
retainedReplays();
console.log('Silent disconnect, failed writes, retry, stale socket, sliced pause and retained replay checks passed.');
