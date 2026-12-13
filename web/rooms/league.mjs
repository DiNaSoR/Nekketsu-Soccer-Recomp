import {defaultPlan,validPlan} from './plans.mjs';
import {Accounts} from './accounts.mjs';
import {DurableObject} from 'cloudflare:workers';

const month=()=>new Date().toISOString().slice(0,7);
const send=(p,msg)=>{if(p.ws.readyState===1) p.ws.send(JSON.stringify(msg));};
const clean=s=>String(s||'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,16)||'Player';
const code=()=>Array.from(crypto.getRandomValues(new Uint8Array(8)),x=>'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x&31]).join('');
const fields='a.id,a.name,a.avatar,s.rating,s.wins,s.draws,s.losses,s.goals,s.saves,s.counters,s.awakenings';
const joined=' FROM stats s JOIN accounts a ON a.id=s.id WHERE s.season=?';
const fixtures='INSERT OR IGNORE INTO stats (id,season) VALUES (?,?)';

// Only the room binding can commit a result. The public socket has no score,
// rank or opponents parameter. Keys never appear in URLs or public records.
export class League extends DurableObject {
  queue=new Map();
  constructor(ctx,env) {
    super(ctx,env);
    this.db=ctx.storage.sql;
    this.db.exec(`CREATE TABLE IF NOT EXISTS accounts(
        id TEXT PRIMARY KEY, credential TEXT UNIQUE, name TEXT, avatar INTEGER);
      CREATE TABLE IF NOT EXISTS stats(
        id TEXT, season TEXT, rating INTEGER DEFAULT 1000, wins INTEGER DEFAULT 0,
        draws INTEGER DEFAULT 0, losses INTEGER DEFAULT 0, goals INTEGER DEFAULT 0,
        saves INTEGER DEFAULT 0, counters INTEGER DEFAULT 0, awakenings INTEGER DEFAULT 0,
        PRIMARY KEY(id,season));
      CREATE INDEX IF NOT EXISTS ladder ON stats(season,rating DESC,wins DESC,id);
      CREATE TABLE IF NOT EXISTS results(id TEXT PRIMARY KEY, season TEXT, home TEXT, away TEXT,
        score TEXT, delta INTEGER, at_ms INTEGER);
      CREATE TABLE IF NOT EXISTS playing(id TEXT PRIMARY KEY, match TEXT, expires INTEGER);`);
    this.accounts=new Accounts(this);
  }
  roomPass(pass){return this.accounts.consume(pass,'room')?.id||null;}
  casual(match,mode,seats,teams,score,stats){
    this.ctx.storage.transactionSync(()=>{
      for(let i=0;i<2;i++)this.accounts.record(seats[i],match,mode,teams[i],teams[1-i],score[i],score[1-i],stats[i]);
    });
  }
  one(query,...args){return this.db.exec(query,...args).toArray()[0];}
  card(id,season=month()){
    const row=this.one('SELECT '+fields+joined+' AND a.id=?',season,id);
    if(!row) return null;
    const ahead=this.one(`SELECT count(*) n FROM stats WHERE season=? AND wins+draws+losses>0 AND
      (rating>? OR (rating=? AND (wins>? OR (wins=? AND id<?))))`,season,row.rating,row.rating,row.wins,row.wins,id);
    return {...row,rank:row.wins+row.draws+row.losses?ahead.n+1:null};
  }
  board(p,which) {
    const season=/^\d{4}-\d{2}$/.test(which)?which:month();
    const rows=this.db.exec('SELECT '+fields+joined+
      ' AND s.wins+s.draws+s.losses>0 ORDER BY s.rating DESC,s.wins DESC,s.id LIMIT 100',season).toArray();
    const seasons=this.db.exec('SELECT DISTINCT season FROM stats ORDER BY season DESC LIMIT 12').toArray().map(s=>s.season);
    if(!seasons.includes(month())) seasons.unshift(month());
    send(p,{type:'board',season,seasons,current:month(),me:p.id?this.card(p.id,season):null,rows});
  }
  fetch(request){
    if(request.method==='POST')return this.accounts.request(request);
    const build=new URL(request.url).pathname.split('/')[2];
    const [client,ws]=Object.values(new WebSocketPair());
    ws.accept();
    const p={ws,build,last:Date.now(),sent:0,nonce:0,limit:0,reset:0};
    const leave=()=>{
      clearInterval(timer);
      if(this.queue.get(p.key)===p)this.queue.delete(p.key);
    };
    const timer=setInterval(()=>{
      if(Date.now()-p.last>24000){leave();ws.close(4000,'Connection timed out');}
      else this.probe(p);
    },5000);
    let work=Promise.resolve();
    ws.addEventListener('close',leave);
    ws.addEventListener('error',leave);
    ws.addEventListener('message',e=>{
      p.last=Date.now();
      if(p.last>p.reset){p.limit=16;p.reset=p.last+1000;}
      if(--p.limit<0 || typeof e.data!=='string'|| e.data.length>800) {leave();ws.close(4000,'Invalid request');return;}
      work=work.then(()=>this.handle(p,JSON.parse(e.data))).catch(()=>send(p,{type:'error',text:'League unavailable. Try again.'}));
    });
    this.probe(p);
    return new Response(null,{status:101,webSocket:client});
  }
  probe(p){
    p.sent=Date.now();
    send(p,{type:'pulse',n:++p.nonce});
  }
  async handle(p,m){
    if(p.ws.readyState!==1) return;
    if(m.type==='echo' && m.n===p.nonce && p.sent){
      const ms=Math.max(1,Date.now()-p.sent);
      p.sent=0;
      p.ms=p.ms?Math.round(.65*p.ms+.35*ms):ms;
      return;
    }
    if(p.session && this.accounts.session(p.session)!==p.id){
      this.queue.delete(p.id);
      p.ws.close(4001,'Sign in again.');return;
    }
    if(m.type==='board')return this.board(p,m.season);
    if(m.type==='cancel'){
      if(this.queue.get(p.key)===p)this.queue.delete(p.key);
      return;
    }
    if(!['login','create','edit','search'].includes(m.type) || p.pairing || this.queue.get(p.key)===p)return;
    const fail=text=>send(p,{type:'error',text});
    if(m.pass){
      const user=this.accounts.consume(m.pass,'league');
      if(!user)return fail('Sign in again to continue.');
      p.id=user.id;
      p.session=user.session;
      this.db.exec(fixtures,p.id,month());
    }else if(m.key || m.type==='create')return fail('Update the launcher and link your account key.');
    if(m.type==='edit' && p.id && Number.isInteger(m.avatar) && m.avatar>=0 && m.avatar<5)
      this.db.exec('UPDATE accounts SET name=?,avatar=? WHERE id=?',clean(m.name),m.avatar,p.id);
    if(m.type!=='search')return p.id?this.board(p):fail('Sign in first.');
    if(!Number.isInteger(m.team)||m.team<0||m.team>4)return fail('Select a team.');
    const ranked=m.ranked===true;
    if(ranked && p.build!==this.env.RANKED_BUILD)return fail('Refresh the game for this season.');
    if(!p.id)return fail('Sign in to play online.');
    const card=p.id?this.card(p.id):null;
    const key=p.id||crypto.randomUUID();
    if(this.queue.has(key))return fail('Already searching on another device.');
    if(p.id && this.one('SELECT id FROM playing WHERE id=? AND expires>?',p.id,Date.now()))return fail('You already have a ranked match.');
    if(p.ws.readyState!==1)return;
    Object.assign(p,{key,ranked,team:m.team,plan:validPlan(m.plan)?m.plan:defaultPlan,name:card?.name||clean(m.name),rating:card?.rating||1000,avatar:card?.avatar??m.team,at:Date.now()});
    this.queue.set(key,p);
    send(p,{type:'searching'});
    if(!this.scan)this.scan=setInterval(()=>this.pair(),500);
  }
  pair(){
    if(!this.queue.size){clearInterval(this.scan);this.scan=null;return;}
    const now=Date.now();
    for(const p of this.queue.values())if(p.session && this.accounts.session(p.session)!==p.id){
      this.queue.delete(p.key);p.ws.close(4001,'Sign in again.');
    }
    for(const a of this.queue.values()){
      if(!a.ms || now-a.at<500 || now-a.last>12000)continue;
      let best=null,cost=Infinity;
      for(const b of this.queue.values()){
        if(a===b||!b.ms||a.build!==b.build||a.ranked!==b.ranked||now-b.last>12000)continue;
        const diff=a.ranked?Math.abs(a.rating-b.rating):0;
        const waited=(now-Math.min(a.at,b.at))/1000;
        if(diff>200+waited*18 && waited<45)continue;
        const value=Math.max(a.ms,b.ms)+.5*Math.abs(a.ms-b.ms)+diff*.28-Math.min(60,waited);
        if(value<cost){cost=value;best=b;}
      }
      if(!best)continue;
      const pair=[a,best];
      for(const p of pair){this.queue.delete(p.key);p.pairing=true;}
      this.ctx.waitUntil(this.allocate(pair).catch(()=>{
        for(const p of pair){p.pairing=false;send(p,{type:'error',text:'Match expired. Search again.'});}
      }));
    }
  }
  async allocate(pair){
    const room=code(),id=crypto.randomUUID(),ranked=pair[0].ranked;
    const seats=pair.map(p=>({id:p.id||null,name:p.name,team:p.team,plan:p.plan,rating:p.rating,avatar:p.avatar,ticket:crypto.randomUUID()}));
    if(!await this.env.ROOMS.getByName(room).reserve({id,room,seats,ranked,build:pair[0].build}))throw Error();
    pair.forEach((p,i)=>send(p,{type:'found',room,slot:i,ticket:seats[i].ticket,opponent:seats[1-i].name}));
  }

  // All of the following methods are internal Durable Object RPCs.
  start(id,ids){
    if(ids.length!==2 || !ids[0] || ids[0]===ids[1])return false;
    const now=Date.now();
    return this.ctx.storage.transactionSync(()=>{
      for(const user of ids) if(this.one('SELECT id FROM playing WHERE id=? AND expires>?',user,now))return false;
      for(const user of ids) this.db.exec('INSERT OR REPLACE INTO playing VALUES(?,?,?)',user,id,now+20*60000);
      return true;
    });
  }
  settle(id,ids,season,report){
    return this.ctx.storage.transactionSync(()=>{
      const old=this.one('SELECT delta FROM results WHERE id=?',id);
      if(old)return old;
      const active=this.db.exec('SELECT id FROM playing WHERE match=?',id).toArray().map(r=>r.id);
      if(!ids.every(x=>active.includes(x)))return null;
      this.db.exec('DELETE FROM playing WHERE match=?',id);
      if(!report)return null;
      const {score,stats,forfeit}=report;
      for(const user of ids)this.db.exec(fixtures,user,season);
      const cards=ids.map(user=>this.card(user,season));
      const result=forfeit!=null?1-forfeit:score[0]===score[1] ? 0.5 : Number(score[0]>score[1]);
      const expected=1/(1+10**((cards[1].rating-cards[0].rating)/400));
      const delta=Math.round(32*(result-expected));
      for(let i=0;i<2;++i){
        const outcome=i?1-result:result;
        this.db.exec(`UPDATE stats SET rating=MAX(0,rating+?),wins=wins+?,draws=draws+?,losses=losses+?,
          goals=goals+?,saves=saves+?,counters=counters+?,awakenings=awakenings+? WHERE season=? AND id=?`,
          i?-delta:delta,+(outcome===1),+(outcome===.5),+(outcome===0),score[i],...stats[i],season,ids[i]);
      }
      this.db.exec('INSERT INTO results VALUES(?,?,?,?,?,?,?)',id,season,...ids,forfeit!=null?'F'+forfeit:score.join('-'),delta,Date.now());
      return {delta};
    });
  }
}
