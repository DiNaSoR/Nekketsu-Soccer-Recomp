import {defaultPlan,validPlan} from './plans.mjs';
export {League} from './league.mjs';
import { DurableObject } from 'cloudflare:workers';

const range = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const speeds = [100,115,125,150];
const rivals = [
  {id:'sora',name:'Sora',team:1,level:'Easy',style:'pass',tagline:'Short passes & wide runs',hello:'I’ll take the wings. Ready when you are!'},
  {id:'ren',name:'Ren',team:3,level:'Normal',style:'counter',tagline:'Quick counterattacks',hello:'Give me a little space and I’ll run for goal.'},
  {id:'taiga',name:'Taiga',team:4,level:'Hard',style:'press',tagline:'High press & early shots',hello:'See you at the centre spot. I’m coming for that ball!'}
];
const byLevel = level=>rivals.find(r=>r.level===level);
const clean = (s, max) => typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f\u202a-\u202e]/g,'').trim().slice(0,max) : '';
const send = (p,data)=>{
  if(p.secret){
    data={...data,_n:++p.tx,_ack:p.rx};
    p.out.push(data);
    if(p.out.length>256)p.out.shift();
  }
  if(!p.offline && p.ws.readyState===1)p.ws.send(JSON.stringify(data));
};

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const origin=request.headers.get('Origin');
    const allowed=origin===env.ORIGIN || origin==='http://tauri.localhost' || origin==='https://tauri.localhost';
    if(url.pathname==='/account'){
      if(!allowed)return new Response(null,{status:403});
      const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Content-Type, Authorization',
        'Access-Control-Allow-Methods':'POST','Access-Control-Max-Age':'3600','Cache-Control':'no-store',Vary:'Origin'};
      if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
      if(request.method!=='POST'||request.headers.get('Content-Type')?.split(';')[0]!=='application/json')
        return new Response(null,{status:415,headers});
      const length=Number(request.headers.get('content-length'));
      if(!length || length>860000)return new Response(null,{status:413,headers});
      return env.LEAGUE.getByName('world').fetch(request).then(r=>
        new Response(r.body,{status:r.status,headers:{...headers,'Content-Type':'application/json'}}));
    }
    if (url.pathname==='/ai' && request.method==='GET' && allowed)
      return Response.json(rivals.map(({id,name,level,team,tagline})=>({id,name,level,team,tagline})),
        {headers:{'Access-Control-Allow-Origin':origin,'Cache-Control':'no-store'}});
    const browse=/^\/browse\/([a-f0-9]{12})$/.exec(url.pathname);
    const ping=/^\/ping\/([A-HJ-NP-Z2-9]{8})$/.exec(url.pathname);
    if (ping && request.method==='GET' && allowed)
      return env.ROOMS.get(env.ROOMS.idFromName(ping[1])).fetch(request);
    const rival=rivals.find(bot=>url.pathname==='/ai/'+bot.id);
    const match = /^\/(host|join|resume|duel)\/([A-HJ-NP-Z2-9]{8})$/.exec(url.pathname);
    const league=/^\/league\/[a-f0-9]{12}$/.test(url.pathname);
    if ((!league && !match && !rival && !browse) || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Game rooms', {status:404});
    if (!allowed) return new Response('Wrong site', {status:403});
    if (league) return env.LEAGUE.getByName('world').fetch(request);
    if (browse) return env.DIRECTORY.getByName(browse[1]).fetch(request);
    // Each challenger gets a separate session with the waiting AI host.
    if (rival) return env.ROOMS.get(env.ROOMS.newUniqueId()).fetch(request);
    return env.ROOMS.get(env.ROOMS.idFromName(match[2])).fetch(request);
  }
};

// One live board per compatible engine. Browsers can only watch. Only Room
// instances can publish via the internal binding. No chat or match data here.
export class Directory extends DurableObject {
  hosts = new Map();
  viewers = new Set();
  sweep = null;

  fetch() {
    const [client,ws]=Object.values(new WebSocketPair());
    ws.accept();
    this.viewers.add(ws);
    const leave=()=>this.viewers.delete(ws);
    ws.addEventListener('close',leave);
    ws.addEventListener('error',leave);
    ws.addEventListener('message',event=>{
      if (event.data==='ping') ws.send('pong');
      else ws.close(4000,'Read-only lobby');
    });
    ws.send(this.list());
    return new Response(null,{status:101,webSocket:client});
  }

  list() {
    return JSON.stringify(Array.from(this.hosts.values(),entry=>entry.row));
  }

  notify() {
    if (!this.hosts.size) {
      clearInterval(this.sweep);
      this.sweep=null;
    }
    if (!this.viewers.size) return;
    const data=this.list();
    for (const ws of this.viewers) {
      try {
        if (ws.readyState===1) ws.send(data);
        else this.viewers.delete(ws);
      } catch { this.viewers.delete(ws); }
    }
  }

  publish(code,session,row) {
    const old=this.hosts.get(code);
    if (!row) {
      if (old?.session!==session) return;
      this.hosts.delete(code);
    } else {
      this.hosts.set(code,{session,row,expires:Date.now()+35000});
      if (!this.sweep) this.sweep=setInterval(()=>{
        const count=this.hosts.size;
        for (const [id,entry] of this.hosts)
          if (entry.expires<=Date.now()) this.hosts.delete(id);
        if (count!==this.hosts.size) this.notify();
      },5000);
      if (old && JSON.stringify(old.row)===JSON.stringify(row)) return;
    }
    this.notify();
  }
}

// One ephemeral, two-player room per random code. Only the owner can change the
// pitch and timing. Inputs for a seat always come from its own socket.
export class Room extends DurableObject {
  players = new Map();
  epoch = 0;
  timer = null;
  updates = Promise.resolve();

  fetch(request) {
    const [,action,code] = new URL(request.url).pathname.split('/');
    // A browse probe must reach this particular relay without reserving a
    // seat, waking the host, or revealing the existence of private rooms.
    if (action==='ping') {
      const open=this.room?.listed && this.available() && new URL(request.url).searchParams.get('build')===this.room.build;
      return new Response(null,{status:open?204:404,headers:{
        'Access-Control-Allow-Origin':request.headers.get('Origin'),'Cache-Control':'no-store'
      }});
    }
    const [client,ws] = Object.values(new WebSocketPair());
    ws.accept();
    const response = new Response(null, {status:101,webSocket:client});
    if(action==='resume' || action==='duel'){
      this.pending(ws,action);
      return response;
    }
    const host = action !== 'join';
    if ((this.plan && (this.players.size || this.expires>Date.now())) ||
        (host ? this.players.size : !this.players.get(1)?.member || this.players.get(1)?.offline || this.players.size>=2 || this.room.ai)) {
      ws.close(4001,host?'Code in use. Try hosting again.':'Room not found or full. Check the code.');
      return response;
    }
    if(host){
      this.plan=null;
      this.init(code);
      if(action==='ai') {
        this.room.roomCode='AI-'+code.toUpperCase();
        this.room.hostId=2;
        this.setRival(rivals.find(b=>b.id===code),'home');
      }
    }
    this.player(ws,host?1:2);
    if(!host)this.advertise();
    return response;
  }

  reserve(plan){
    if(this.players.size || (this.plan && this.expires>Date.now()))return false;
    this.plan=plan;
    this.expires=Date.now()+25000;
    return true;
  }

  // A ticket is consumed only on the first hello. Reconnection keeps the
  // same player, so possession, input numbering, pause votes and role survive.
  pending(ws,action){
    const timer=setTimeout(()=>ws.close(4001,'Seat timed out.'),8000);
    ws.addEventListener('message',ev=>{
      clearTimeout(timer);
      try{
        if(typeof ev.data!=='string'||ev.data.length>1000)throw Error();
        const m=JSON.parse(ev.data);
        if(action==='resume'){
          const p=this.players.get(m.id);
          if(!p?.secret || m.secret!==p.secret || !range(m.ack,p.tx) || m.ack<p.tx-p.out.length)throw Error();
          const old=p.ws;
          p.ws=ws;p.offline=0;p.last=Date.now();p.left=300;p.reset=p.last+1000;
          if(old.readyState===1)old.close(4003,'Session resumed.');
          this.listen(p,ws);
          ws.send(JSON.stringify({type:'restored',ack:p.rx}));
          for(const data of p.out)if(data._n>m.ack)ws.send(JSON.stringify(data));
          this.advertise();
          for(const peer of this.players.values())if(peer!==p)send(peer,{type:'connection',waiting:false});
          return;
        }
        const plan=this.plan;
        if(!plan || !m.ticket || Date.now()>this.expires || !range(m.slot,1) || plan.build!==m.build ||
          plan.seats[m.slot].ticket!==m.ticket || this.players.has(1+m.slot) || m.type!=='hello')throw Error();
        const seat=plan.seats[m.slot];
        seat.ticket=null;
        if(!this.players.size){
          this.init(plan.room);
          Object.assign(this.room,{listed:false,build:m.build,duel:true,ranked:plan.ranked,
            roomName:plan.ranked?'Ranked match':'Quick match'});
          Object.assign(this.room.rules,{mode:'rollback',inputDelay:1,homePlan:plan.seats[0].plan,awayPlan:plan.seats[1].plan,homeTeam:plan.seats[0].team,
            awayTeam:plan.seats[1].team,ground:crypto.getRandomValues(new Uint8Array(1))[0]%6});
        }
        const p=this.player(ws,m.slot+1);
        this.enableStream(p);
        p.measures=true;
        p.account=seat.id;
        p.member={id:p.id,name:seat.name,avatar:seat.avatar,rating:seat.rating,isHost:!m.slot,
          seat:m.slot?'away':'home',ready:true,pingMs:null};
        this.snapshot();
        this.probe(p);
        if(this.players.size===2)this.begin();
      }catch{ws.close(4001,'Seat no longer available.');}
    },{once:true});
  }

  init(code){
    this.opened=Date.now();
    this.session=crypto.randomUUID();
    this.advertised=null;
    this.room={roomCode:code.slice(0,4)+'-'+code.slice(4),hostId:1,matchesPlayed:0,chat:[],
      rules:{mode:'delay',inputDelay:6,speed:125,removeSlowdown:true,homeTeam:0,awayTeam:1,homePlan:defaultPlan,awayPlan:defaultPlan,ground:0},phase:'lobby',countdown:null};
    this.watch=setInterval(()=>{
      const now=Date.now();
      for(const p of this.players.values()){
        if(this.room.duel && this.players.size<2 && now>this.expires)this.drop(p,'Opponent unavailable. Search again.');
        else if(p.offline && now-p.offline>20000)this.drop(p,'Reconnect timed out.');
        else if(now-p.last>(p.member?65000:10000))this.drop(p,'Connection timed out.');
      }
    },2000);
  }
  player(ws,id){
    const p={id,ws,last:Date.now(),left:0,reset:0};
    this.players.set(id,p);
    this.listen(p,ws);
    return p;
  }
  enableStream(p){
    p.secret=crypto.randomUUID();
    p.tx=p.rx=0;
    p.out=[];
    p.ws.send(JSON.stringify({type:'seat',secret:p.secret,id:p.id}));
  }
  listen(p,ws){
    ws.addEventListener('message',e=>{
      if(this.players.get(p.id)!==p || p.ws!==ws || p.offline)return;
      try{
        p.last=Date.now();
        if(p.last>=p.reset){ p.reset=p.last+1000;p.left=150; }
        if(--p.left<0 || typeof e.data!=='string' || e.data.length>1500)throw Error();
        const m=JSON.parse(e.data);
        if(p.secret){
          if(!range(m._ack,p.tx) || m._n!==p.rx+1)throw Error();
          p.rx=m._n;
          while(p.out.length && p.out[0]._n<=m._ack)p.out.shift();
        }
        if(m.type==='bye')return this.drop(p,'Player left.');
        if(!p.member && m.type==='hello'){
          if(!m.pass)return this.drop(p,'Sign in to play online.');
          if(p.signing)throw Error();
          p.signing=true;
          this.ctx.waitUntil(this.env.LEAGUE.getByName('world').roomPass(m.pass).then(id=>{
            if(!id || this.players.get(3-p.id)?.account===id)throw Error();
            if(this.players.get(p.id)!==p||ws.readyState!==1)return;
            p.account=id;p.signing=false;
            this.message(p,m);
          }).catch(()=>this.drop(p,'Sign in again.')));
          return;
        }
        if(p.signing)throw Error();
        this.message(p,m);
      }catch{this.drop(p,'Invalid room message.');}
    });
    const lost=()=>{
      if(this.players.get(p.id)!==p || p.ws!==ws || p.offline)return;
      if(!p.secret)return this.drop(p,'Player left.');
      p.offline=Date.now();
      this.advertise();
      for(const peer of this.players.values())if(peer!==p)send(peer,{type:'connection',waiting:true});
    };
    ws.addEventListener('close',lost);
    ws.addEventListener('error',lost);
  }

  begin(){
    const r=this.room;
    if(r.phase!=='lobby' || this.starting)return;
    delete r.verdict;
    for(const p of this.players.values()){p.rematch=false;p.report=null;}
    r.votes=[];
    if(!r.ranked)return this.countdown(3);
    const ids=this.plan.seats.map(s=>s.id),id=crypto.randomUUID(),season=new Date().toISOString().slice(0,7);
    this.starting=true;
    const league=this.env.LEAGUE.getByName('world');
    this.ctx.waitUntil(league.start(id,ids).then(ok=>{
      if(this.room!==r || this.players.size!==2) {
        if(ok)return league.settle(id,ids,season,null);
        return;
      }
      if(!ok)throw Error();
      this.fixture={id,ids,season};
      this.countdown(3);
    }).catch(()=>{
      if(this.room===r)this.drop(this.players.get(1),'League busy. Please try again.');
    }).finally(()=>{this.starting=false;}));
  }
  settle(report){
    const f=this.fixture;
    if(!f)return;
    this.fixture=null;
    const r=this.room;
    const done=async()=>{
      for(let i=0;i<3;i++){
        try{
          const res=await this.env.LEAGUE.getByName('world').settle(f.id,f.ids,f.season,report);
          if(r===this.room && r.phase==='lobby' && res && report) {
            r.verdict={delta:res.delta,forfeit:report.forfeit};
            this.snapshot();
          }
          return;
        }catch{}
      }
      if(r===this.room && r.phase==='lobby'){r.verdict={error:true};this.snapshot();}
    };
    this.ctx.waitUntil(done());
  }
  result(p,other,m){
    if(!m.full){
      if(this.room.ranked)this.forfeit(p);
      return this.end('A player ended the match.');
    }
    if(p.report)return;
    const {score,stats,frame,hash}=m;
    if(!Array.isArray(score)||score.length!==2||!score.every(n=>range(n,99)) ||
      !Array.isArray(stats)||stats.length!==2||!stats.every(s=>Array.isArray(s)&&s.length===3&&s.every(n=>range(n,255))) ||
      !range(frame,p.next) || frame<3600 || frame>30000 || !range(hash,0xffffffff) ||
      p.next-frame>15 || p.last-this.started<frame*14 || p.digests!==Math.floor(frame/120))
      return this.end('Result could not be verified.');
    p.report={score,stats,frame,hash};
    if(!other.report) {
      this.timer=setTimeout(()=>this.end('Missing opponent result.'),26000);
      return;
    }
    if(JSON.stringify(p.report)!==JSON.stringify(other.report))return this.end('Match reports disagree.');
    this.settle(p.report);
    this.end('Full time');
  }
  forfeit(p){
    if(!this.fixture || this.room.phase!=='playing' || p.report)return;
    // A failed load or a disconnect before the first agreed checkpoint is
    // a no-contest. It cannot grant points for cycling through new accounts.
    const other=this.players.get(3-p.id);
    if(!p.digests || !other?.digests || Date.now()-this.started<1800)return;
    this.settle({forfeit:p.id-1,score:[0,0],stats:[[0,0,0],[0,0,0]]});
  }

  available() {
    return !this.players.get(1)?.offline && this.players.get(1)?.member && this.players.size===1 && !this.room.ai && this.room.phase==='lobby';
  }

  advertise() {
    const r=this.room;
    if (!r.listed) return;
    const host=this.players.get(1)?.member;
    const row=this.available() ? {
      roomCode:r.roomCode,roomName:r.roomName,hostName:host.name,
      team:r.rules[host.seat==='away'?'awayTeam':'homeTeam'],speed:r.rules.speed
    } : null;
    const key=row && JSON.stringify(row);
    if (this.advertised===key && (!row || Date.now()<this.renewAt)) return;
    this.advertised=key;
    this.renewAt=Date.now()+12000;
    const session=this.session;
    // Serialize rapid leave/rejoin updates without delaying gameplay. Leases
    // also clear stale listings after an unexpected room server restart.
    this.updates=this.updates.then(()=>this.env.DIRECTORY.getByName(r.build)
      .publish(r.roomCode,session,row)).catch(()=>{
        if (this.session===session) this.renewAt=0;
      });
    this.ctx.waitUntil(this.updates);
  }

  say(text) {
    const r=this.room;
    r.chat.push({from:2,name:r.ai.name+' · AI',text,system:false,atMs:Date.now()-this.opened});
    if (r.chat.length>30) r.chat.shift();
  }

  setRival(profile,seat) {
    const r=this.room;
    r.ai={...profile,seat,hosted:r.hostId===2};
    r.rules[seat+'Team']=profile.team;
    r.rules[seat+'Plan']=defaultPlan;
    this.unready();
    this.say(profile.hello);
  }

  snapshot() {
    this.advertise();
    const members = Array.from(this.players.values(),p=>p.member).filter(Boolean);
    const ai=this.room.ai;
    if (ai) members.push({id:2,name:ai.name+' · AI',seat:ai.seat,ready:true,isHost:ai.hosted,ai:true,pingMs:null});
    for (const p of this.players.values()) if (p.member) send(p,{type:'room',room:{...this.room,members,you:p.id}});
  }

  // Measure the round trip over the actual room socket. A client only
  // echoes a sequence number. Its clock and reported latency are never used.
  probe(p) {
    if (!p.measures || this.room.phase!=='lobby') return;
    if (p.probeAt!=null) this.latency(p,null);
    p.probeAt=Date.now();
    p.sequence=(p.sequence||0)+1;
    send(p,{type:'probe',seq:p.sequence});
  }

  latency(p,ms) {
    if (p.member.pingMs===ms) return;
    p.member.pingMs=ms;
    for (const peer of this.players.values()) if (peer.member)
      send(peer,{type:'latency',id:p.id,ms});
  }

  drop(p,reason) {
    if (!p || this.players.get(p.id)!==p) return;
    if(this.fixture){this.forfeit(p);this.settle(null);}
    this.players.delete(p.id);
    this.advertise();
    if (p.ws.readyState===1) p.ws.close(4000,reason);
    if (p.id===1 || this.room.duel) {
      clearInterval(this.watch);
      clearTimeout(this.timer);
      const friend = this.players.get(3-p.id);
      if (friend) this.drop(friend,this.room.duel?'Opponent left.':'The host closed the room.');
    } else if (p.member && this.players.size) {
      if (this.room.listed) this.room.chat=[];
      this.end('Your friend left.');
      this.unready();
      this.snapshot();
    }
  }

  unready() {
    this.room.votes=[];
    for (const p of this.players.values()) {
      p.rematch=false;
      if (p.member) p.member.ready=false;
    }
  }

  end(reason) {
    const r=this.room;
    if (r.phase==='lobby') return;
    clearTimeout(this.timer);
    this.settle(null);
    if (r.phase==='playing') r.matchesPlayed++;
    r.phase='lobby';
    r.countdown=null;
    this.unready();
    if (r.ai && reason==='Full time') this.say(['Good game! Another round?', 'Rematch? I’ve got a new plan.'][r.matchesPlayed%2]);
    for (const p of this.players.values()) send(p,{type:'end',reason});
    this.snapshot();
  }

  countdown(n) {
    const r=this.room;
    r.phase=n ? 'countdown':'playing';
    r.countdown=n || null;
    this.snapshot();
    if (n) this.timer=setTimeout(()=>this.countdown(n-1),1000);
    else {
      this.started=Date.now();
      ++this.epoch;
      this.pause=null;
      this.serial=0;
      for (const p of this.players.values()) {
        p.next=0;
        p.digest=null;p.digests=0;p.report=null;
        send(p,{type:'start',epoch:this.epoch,host:p.id===r.hostId,slot:p.member.seat==='home'?0:1,rules:r.rules,ai:r.ai,ranked:!!r.ranked});
      }
    }
  }

  message(p,m) {
    const host=p.id===1, other=this.players.get(host?2:1), r=this.room;
    if (!p.member) {
      if (m.type!=='hello' || typeof m.build!=='string' || !/^[a-f0-9]{12}$/.test(m.build) || !range(m.team,4)) throw Error();
      if (host) {
        r.roomName=r.ai ? r.ai.name+' · AI room' : clean(m.roomName,24)||'Friendly match';
        r.build=m.build;
        // Launchers predating room visibility still create code-only rooms.
        r.listed=!r.ai && m.listed===true;
        if (speeds.includes(m.speed)) r.rules.speed=m.speed;
        // An already open launcher can still host using its original protocol.
        if (m.rollback===true) Object.assign(r.rules,{mode:'rollback',inputDelay:1});
      } else if (m.build!==r.build) return this.drop(p,'Versions differ. Refresh both pages.');
      const seat=(r.ai?.seat ?? other?.member?.seat)==='home'?'away':'home';
      p.member={id:p.id,name:clean(m.name,16)||'Player',isHost:p.id===r.hostId,seat,ready:false,pingMs:null};
      if (m.recover && !r.ai?.hosted)this.enableStream(p);
      p.measures=m.measurePing===true;
      r.rules[seat+'Team']=m.team;
      r.rules[seat+'Plan']=validPlan(m.plan)?m.plan:defaultPlan;
      this.unready();
      this.snapshot();
      return this.probe(p);
    }
    if (m.type==='ping') {
      if (host && r.listed && Date.now()>=this.renewAt) this.advertise();
      this.probe(p);
      return send(p,{type:'pong'});
    }
    if (m.type==='probe-ack') {
      if (p.probeAt==null || m.seq!==p.sequence) return;
      const ms=Date.now()-p.probeAt;
      p.probeAt=null;
      if (r.phase==='lobby') this.latency(p,ms>=0 && ms<5000 ? Math.max(1,ms) : null);
      return;
    }
    if (r.phase==='playing') {
      if (m.epoch!==this.epoch) return;
      if (m.type==='stop' && r.ranked) return this.result(p,other,m);
      if(m.type==='stop'){
        const {score,stats}=m;
        if(m.full && Array.isArray(score) && score.length===2 && score.every(n=>range(n,99)) &&
          Array.isArray(stats) && stats.length===2 && stats.every(s=>Array.isArray(s)&&s.length===3&&s.every(n=>range(n,255)))){
          const seats=[null,null];
          for(const peer of this.players.values())if(peer.account && peer.member?.seat!=='bench')
            seats[peer.member.seat==='home'?0:1]=peer.account;
          if(seats.some(Boolean)){
            const mode=r.ai?'AI':r.duel?'Quick':'Friendly';
            this.ctx.waitUntil(this.env.LEAGUE.getByName('world').casual(this.session+'-'+this.epoch,mode,seats,
              [r.rules.homeTeam,r.rules.awayTeam],score,stats));
          }
        }
        return this.end(m.full?'Full time':'A player ended the match.');
      }
      if (r.ai) return; // The single human pauses the local match directly.
      if (m.type==='pause' && !this.pause) {
        // Both peers have already received at most this many frames. Finish
        // delivering just this prefix, including when the delays differ.
        this.pause={id:++this.serial,frame:Math.max(p.next,other.next),by:p.member.seat};
        p.parked=other.parked=false;
        for (const peer of this.players.values()) send(peer,{type:'pause',...this.pause});
        return;
      }
      if (this.pause && m.id===this.pause.id) {
        if (m.type==='parked' && p.next===this.pause.frame && !p.parked) {
          p.parked=true;
          if (other.parked) {
            if (m.hash!==other.parkHash) return this.end('Games fell out of sync.');
            for (const peer of this.players.values()) send(peer,{type:'paused',id:m.id});
          }
          p.parkHash=m.hash;
        } else if (m.type==='resume' && p.parked && other.parked) {
          this.pause=null;
          for (const peer of this.players.values()) send(peer,{type:'resume',id:m.id});
        }
        return;
      }
      if (m.type==='input') {
        if (this.pause && p.next>=this.pause.frame) return;
        if (m.frame!==p.next || !range(m.pad,255) || p.next>other.next+48) return this.end('Input stream interrupted.');
        ++p.next;
        send(other,{type:'input',frame:m.frame,pad:m.pad});
      } else if (m.type==='digest' && range(m.frame,p.next) && m.frame%120===0 && range(m.hash,0xffffffff)) {
        if(r.ranked && m.frame!==(p.digests+1)*120)return this.end('Unexpected match digest.');
        ++p.digests;
        p.digest=m;
        if (other.digest?.frame===m.frame && other.digest.hash!==m.hash) this.end('Games fell out of sync.');
      }
      return;
    }
    if (r.phase!=='lobby') return;
    if(m.type==='lobby_rematch' && r.matchesPlayed && (r.ai || other?.member) && !this.starting){
      p.rematch=true;
      r.votes=[...this.players.values()].filter(x=>x.rematch).map(x=>x.id);
      if(r.ai || other?.rematch){for(const peer of this.players.values())peer.member.ready=true;return this.begin();}
      return this.snapshot();
    }
    if(r.duel && !['lobby_chat','lobby_team'].includes(m.type))return;
    if (m.type==='lobby_ai' && host && this.players.size===1 && p.member.seat!=='bench') {
      if (m.remove && r.ai && !r.ai.hosted) {
        delete r.ai;
        if (r.listed) r.chat=[];
        this.unready();
      } else if (byLevel(m.level)) {
        if (!r.ai) this.setRival(byLevel(m.level),p.member.seat==='home'?'away':'home');
        else if (r.ai.level!==m.level) {
          r.ai.level=m.level;
          this.unready();
        }
      }
    } else if (m.type==='lobby_team' && p.member.seat!=='bench' && range(m.team,4)) {
      const seat=p.member.seat;
      if(m.plan!==undefined && !validPlan(m.plan))return this.snapshot();
      const plan=m.plan??(r.rules[seat+'Team']===m.team?r.rules[seat+'Plan']:defaultPlan);
      if(r.rules[seat+'Team']!==m.team || r.rules[seat+'Plan']!==plan){
        r.rules[seat+'Team']=m.team;
        r.rules[seat+'Plan']=plan;
        this.unready();
      }
    } else if (m.type==='lobby_ready' && p.member.seat!=='bench') {
      p.member.ready=m.ready===true;
    } else if (m.type==='lobby_rules' && host) {
      const {ground,removeSlowdown,inputDelay,mode=r.rules.mode,speed=r.rules.speed}=m.rules;
      if (!range(ground,5) || typeof removeSlowdown!=='boolean' || !range(inputDelay,10)) throw Error();
      if (mode!=='delay' && mode!=='rollback') throw Error();
      if (!speeds.includes(speed)) return this.snapshot();
      Object.assign(r.rules,{ground,removeSlowdown,inputDelay,mode,speed:removeSlowdown?speed:100});
      this.unready();
    } else if (m.type==='lobby_chat') {
      const text=clean(m.text,200);
      if (!text || p.last < (p.nextChat||0)) return;
      p.nextChat=p.last+350;
      r.chat.push({from:p.id,name:p.member.name,text,system:false,atMs:Date.now()-this.opened});
      if (r.chat.length>30) r.chat.shift();
      if (r.ai && p.last>=(p.replyAt||0)) {
        p.replyAt=p.last+5000;
        const answer=/\bgg\b|good game/i.test(text)?'GG! One more?':/^(hi|hello|hey)\b/i.test(text)?'Hey! Good luck out there.':null;
        const ai=r.ai;
        if (answer) setTimeout(()=>{
          if (this.room===r && r.ai===ai && r.phase==='lobby' && this.players.get(1)===p) {
            this.say(answer);
            this.snapshot();
          }
        },1100);
      }
    } else if (!r.ai && m.type==='lobby_seat' && ['home','away','bench'].includes(m.seat)) {
      if (m.seat==='bench' || other?.member?.seat!==m.seat) {
        if(m.seat!==p.member.seat && p.member.seat!=='bench')r.rules[p.member.seat+'Plan']=defaultPlan;
        p.member.seat=m.seat;
      }
      this.unready();
    } else if (m.type==='lobby_kick' && host && other && m.member===2) {
      return this.drop(other,'The host removed you from the room.');
    } else if (m.type==='lobby_kickoff' && host && (r.ai || p.member.ready && other?.member?.ready)) {
      if (r.ai) p.member.ready=true;
      return this.begin();
    } else return;
    this.snapshot();
  }
}
