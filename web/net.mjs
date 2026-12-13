// Only confirmed inputs count toward match results, digests and shared pauses.
// In rollback mode we can display a few frames ahead of that boundary.
export class Link {
  constructor(start, send) {
    this.start = start;
    this.send = msg => send({...msg,epoch:start.epoch});
    this.frame = this.next = 0;
    this.confirmed = this.lastRemote = 0;
    this.history = [];
    this.over = false;
    this.score = -1;
    this.rollback = start.rules.mode==='rollback';
    this.mine = [];
    this.theirs = [];
    this.pause = null;
    this.pending = false;
  }
  togglePause() {
    if (this.pending || (this.pause && !this.pause.ready)) return;
    this.pending = true;
    this.send(this.pause ? {type:'resume',id:this.pause.id} : {type:'pause'});
  }
  receive(msg) {
    if (msg.type==='pause') {
      this.pending=false;
      this.pause={...msg,ready:false,parked:false};
      // WebSocket ordering guarantees all accepted frames precede the pause.
      // Forget locally queued buttons the room didn't accept.
      if (this.next>msg.frame) {
        this.mine.length=Math.max(0,msg.frame-this.frame);
        this.next=msg.frame;
      }
      return;
    }
    if (msg.type==='paused' && msg.id===this.pause?.id) { this.pause.ready=true; return; }
    if (msg.type==='resume' && msg.id===this.pause?.id) {
      this.pause=null;
      this.pending=false;
      return;
    }
    if (msg.type!=='input') return;
    if (msg.frame !== this.confirmed + this.theirs.length || this.theirs.length >= 60) throw new Error('Input order lost.');
    this.theirs.push(msg.pad);
  }
  simulate(engine,f,local,remote,predict,skipPicture=false) {
    if (predict && !engine.checkpoint()) throw new Error('Could not record match frame.');
    const samples = this.start.slot === 0 ? engine.step(local,remote,skipPicture) : engine.step(remote,local,skipPicture);
    const hash = (f+1)%120===0 ? engine.checksum()>>>0 : null;
    const over=engine.over();
    const shot=this.director?.sample(engine,f,samples);
    const report=this.start.ranked && over ? {
      frame:f+1,hash:engine.checksum()>>>0,
      stats:[0,1].map(i=>{const v=engine.duelStats(i);return [v&255,v>>>8&255,v>>>16&255];})
    } : null;
    return {local,remote,samples,hash,over,shot,report,score:engine.finalScore?.() ?? -1};
  }
  confirm(entry) {
    if(this.over)return;
    if(entry.shot)this.director.commit(entry.shot);
    if(entry.report)this.report=entry.report;
    this.lastRemote=entry.remote;
    this.over ||= entry.over;
    // The other peer can finish first. Keep the last confirmed score at 0:00
    // even if this browser is still showing the cartridge's result screen.
    if (entry.score >= 0) this.score = entry.score;
    ++this.confirmed;
    if (entry.hash!==null) this.send({type:'digest',frame:this.confirmed,hash:entry.hash});
  }
  reconcile(engine) {
    const h=this.history;
    // The room may have stopped accepting inputs while this peer ran ahead.
    if (this.pause && this.frame>this.pause.frame) {
      this.frame=this.pause.frame;
      h.length=this.frame-this.confirmed;
      if (!engine.rewindFrame(this.frame)) throw new Error('Missed pause frame.');
    }
    const count=Math.min(h.length,this.theirs.length);
    if (!count) return;
    // Batch all arrivals into one correction. Neither draw nor play audio for
    // replayed frames. Never publish a checksum from a predicted timeline.
    let i=0;
    while (i<count && h[i].remote===this.theirs[i]) ++i;
    if (i<count) {
      if (!engine.rewindFrame(this.confirmed+i)) throw new Error('Missed rollback frame.');
      for (;i<h.length;i++) {
        const remote=this.theirs[Math.min(i,count-1)];
        h[i]=this.simulate(engine,this.confirmed+i,h[i].local,remote,i>=count,i+1<h.length);
      }
    }
    for (i=0;i<count;i++) this.confirm(h[i]);
    h.splice(0,count);
    this.theirs.splice(0,count);
  }
  advance(engine, buttons) {
    if (this.history.length) this.reconcile(engine);
    if (this.over)return 0;
    if (this.pause && this.frame===this.pause.frame) {
      if (!this.pause.parked && this.confirmed===this.frame) {
        this.pause.parked=true;
        this.send({type:'parked',id:this.pause.id,hash:engine.checksum()>>>0});
      }
      return null;
    }
    while (this.mine.length <= this.start.rules.inputDelay && (!this.pause || this.next<this.pause.frame)) {
      this.send({type:'input',frame:this.next++,pad:buttons});
      this.mine.push(buttons);
    }
    const predict=!this.theirs.length;
    if (predict && (!this.rollback || this.pause || this.history.length>=engine.historySize())) return null;
    const entry=this.simulate(engine,this.frame,this.mine.shift(),predict?this.lastRemote:this.theirs.shift(),predict);
    ++this.frame;
    if (predict) this.history.push(entry);
    else this.confirm(entry);
    return entry.samples;
  }
}

export function roomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(8)),v=>alphabet[v&31]).join('');
}

export function connect(endpoint, host, code, hello, dispatch, WebSocketType = WebSocket) {
  const ai=!host && /^ai-[a-z]+$/.test(code);
  const path=ai ? '/ai/'+code.slice(3) : null;
  code = code.toUpperCase().replace(/[\s-]/g,'');
  if (!ai && !/^[A-HJ-NP-Z2-9]{8}$/.test(code)) throw new Error('Enter the eight characters of the room code.');
  const first=endpoint+(path ?? (hello.ticket?'/duel/':host?'/host/':'/join/')+code);
  return new Promise((resolve,reject)=>{
    let ws, ready=false, closed=false, seat, reconnectAt=0, timer, last=Date.now();
    let rx=0,tx=0;
    const pending=[];
    const write=data=>ws.send(JSON.stringify(data));
    const send=data=>{
      if(closed)throw new Error('Room closed.');
      if(seat){
        if(pending.length>=240)throw new Error('Room connection interrupted.');
        data={...data,_n:++tx,_ack:rx};
        pending.push(data);
        if(reconnectAt)return;
      }
      if(ws.readyState!==1 || ws.bufferedAmount>65536){
        if(seat)return recover();
        throw new Error('Room connection interrupted.');
      }
      write(data);
    };
    function close(reason){
      if(closed)return;
      closed=true;
      clearInterval(heartbeat);
      clearTimeout(timer);
      if(ws?.readyState===1 && !reconnectAt){
        try{write(seat?{type:'bye',_n:++tx,_ack:rx}:{type:'bye'});}catch{}
      }
      ws?.close();
      if(!ready)reject(new Error(reason||'Could not reach the room.'));
      else if(reason)dispatch({type:'closed',reason});
    }
    function recover(){
      if(closed)return;
      if(!seat || !ready)return close('Connection lost.');
      if(!reconnectAt){
        reconnectAt=Date.now();
        dispatch({type:'connection',self:true,waiting:true});
      }
      const elapsed=Date.now()-reconnectAt;
      if(elapsed>=19500)return close('Reconnect timed out.');
      clearTimeout(timer);
      ws.onclose=ws.onmessage=ws.onerror=ws.onopen=null;
      ws.close();
      timer=setTimeout(()=>open(true),elapsed<1500?250:900);
    }
    const heartbeat=setInterval(()=>{
      if(reconnectAt)return;
      if(Date.now()-last>(ready?seat?11500:35000:10000)) {
        if(ready && seat)return recover();
        return close('Room connection timed out.');
      }
      if(ready && ws.readyState===1)send({type:'ping'});
    },5000);
    function open(resuming){
      try{ws=new WebSocketType(resuming?endpoint+'/resume/'+code:first);}
      catch{return resuming?recover():close('Could not reach the room.');}
      if(resuming)timer=setTimeout(recover,3000);
      ws.onopen=()=>write(resuming?{type:'resume-seat',id:seat.id,secret:seat.secret,ack:rx}:
        {...hello,type:'hello',rollback:true,measurePing:true,recover:!ai});
      ws.onclose=event=>{
        if(closed)return;
        if(event.code>=4000 && event.code!==4002)return close(event.reason||'Room closed.');
        recover();
      };
      ws.onerror=()=>{if(!ready)close('Could not reach the room server.');};
      ws.onmessage=event=>{
        if(closed)return;
        last=Date.now();
        const msg=JSON.parse(event.data);
        if(msg.type==='seat'){seat=msg;return;}
        if(msg.type==='restored'){
          clearTimeout(timer);
          if(!reconnectAt || !Number.isInteger(msg.ack) || msg.ack<tx-pending.length || msg.ack>tx)
            return close('Missed room updates.');
          while(pending.length && pending[0]._n<=msg.ack)pending.shift();
          reconnectAt=0;
          for(const data of pending)write(data);
          dispatch({type:'connection',self:true,waiting:false});
          return;
        }
        if(seat){
          if(msg._n!==rx+1)return close('Missed room updates.');
          ++rx;
          while(pending.length && pending[0]._n<=msg._ack)pending.shift();
        }
        if(msg.type==='probe')return send({type:'probe-ack',seq:msg.seq});
        if(msg.type==='room' && !ready){
          ready=true;
          resolve({send,close});
          queueMicrotask(()=>dispatch(msg));
        }else dispatch(msg);
      };
    }
    open(false);
  });
}
