import {scrypt, timingSafeEqual, createHash, randomBytes} from 'node:crypto';

const digest=value=>createHash('sha256').update(value).digest('hex');
const random=n=>randomBytes(n).toString('hex');
const hex=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
const now=()=>Date.now();
const lifetime=14*86400000;
const equal=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const stretch=(value,salt)=>new Promise((resolve,reject)=>{
  scrypt(value,salt,32,{N:16384,r:8,p:5,maxmem:32*1024*1024},
    (err,data)=>err?reject(err):resolve(data.toString('hex')));
});
class Failure extends Error {
  constructor(code,message){super(message);this.code=code;}
}
function fail(status,text){throw new Failure(status,text);}
const invalid=()=>fail(401,'Check your username and password.');
const expired=()=>fail(401,'Sign in again to continue.');
const safeName=s=>String(s||'').normalize('NFKC').trim().toLowerCase();
function password(value){
  if(typeof value!=='string' || value.length>256 || [...value.normalize('NFC')].length<15 ||
     !value.trim() || /^(.)\1+$|^(password|1234567890|qwerty)+[\d!]*$/iu.test(value))
    fail(400,'Choose a longer passphrase with at least 15 characters.');
  return value.normalize('NFC');
}

// Separate tables leave every previous account, fixture and seasonal result in place.
export class Accounts {
  constructor(league){
    this.league=league;
    this.db=league.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS identities(
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL,
      verifier TEXT NOT NULL, recovery TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, id TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS session_owner ON sessions(id);
      CREATE TABLE IF NOT EXISTS passes(token TEXT PRIMARY KEY, session TEXT, purpose TEXT, expires INTEGER);
      CREATE TABLE IF NOT EXISTS attempts(bucket TEXT PRIMARY KEY, count INTEGER, until_ms INTEGER);
      CREATE TABLE IF NOT EXISTS progress(id TEXT PRIMARY KEY, rev INTEGER, saved INTEGER, payload TEXT);
      CREATE TABLE IF NOT EXISTS games(
        id TEXT, match_id TEXT, at_ms INTEGER, mode TEXT, team INTEGER, opponent INTEGER,
        goals INTEGER, conceded INTEGER, saves INTEGER, counters INTEGER, awakenings INTEGER,
        PRIMARY KEY(id,match_id));
      CREATE INDEX IF NOT EXISTS games_recent ON games(id,at_ms DESC);`);
  }
  one(q,...args){return this.db.exec(q,...args).toArray()[0];}
  transaction(fn){return this.league.ctx.storage.transactionSync(fn);}
  rate(key,max,ms){
    const k=digest(key),t=now();
    const row=this.one('SELECT * FROM attempts WHERE bucket=?',k);
    if(row && row.until_ms>t && row.count>=max)fail(429,'Too many tries. Please wait a few minutes.');
    if(!row || row.until_ms<=t)this.db.exec('INSERT OR REPLACE INTO attempts VALUES(?,1,?)',k,t+ms);
    else this.db.exec('UPDATE attempts SET count=count+1 WHERE bucket=?',k);
  }
  session(hash){
    return this.one('SELECT id FROM sessions WHERE token=? AND expires>?',hash,now())?.id;
  }
  consume(pass,purpose){
    if(!hex(pass))return null;
    const key=digest(pass);
    const row=this.one('SELECT session FROM passes WHERE token=? AND purpose=? AND expires>?',key,purpose,now());
    if(!row)return null;
    this.db.exec('DELETE FROM passes WHERE token=?',key);
    const id=this.session(row.session);
    return id?{id,session:row.session}:null;
  }
  publicProfile(id){
    this.db.exec('INSERT OR IGNORE INTO stats (id,season) VALUES(?,?)',id,new Date().toISOString().slice(0,7));
    const identity=this.one('SELECT username FROM identities WHERE id=?',id);
    const save=this.one('SELECT rev,saved FROM progress WHERE id=?',id);
    return {username:identity.username,player:this.league.card(id),rev:save?.rev||0,saved:save?.saved||0};
  }
  issue(id){
    const session=random(32);
    this.db.exec('INSERT INTO sessions VALUES(?,?,?)',digest(session),id,now()+lifetime);
    return {...this.publicProfile(id),session};
  }
  // Only server-side match settlement can write game records. Casual games never award Elo.
  record(id,match,mode,team,opponent,goals,conceded,stats){
    if(!id)return;
    this.db.exec('INSERT OR IGNORE INTO games VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      id,match,now(),mode,team,opponent,goals,conceded,...stats);
  }
  career(id){
    const columns='SUM(wins) wins,SUM(draws) draws,SUM(losses) losses,SUM(goals) goals,SUM(saves) saves,SUM(counters) counters,SUM(awakenings) awakenings';
    const ranked=this.one('SELECT '+columns+' FROM stats WHERE id=?',id);
    const casual=this.db.exec(`SELECT mode, SUM(goals>conceded) wins, SUM(goals=conceded) draws,
      SUM(goals<conceded) losses, SUM(goals) goals, SUM(saves) saves,SUM(counters) counters,
      SUM(awakenings) awakenings FROM games WHERE id=? GROUP BY mode`,id).toArray();
    const recent=this.db.exec(`SELECT at_ms,mode,team,opponent,goals,conceded FROM games WHERE id=?
      ORDER BY at_ms DESC LIMIT 12`,id).toArray();
    const rankedGames=this.db.exec(`SELECT at_ms,score,home FROM results WHERE home=? OR away=?
      ORDER BY at_ms DESC LIMIT 12`,id,id).toArray();
    for(const g of rankedGames){
      const side=Number(id!==g.home);
      const score=g.score.split('-').map(Number);
      recent.push({mode:'Ranked',at_ms:g.at_ms,...(g.score.startsWith('F')?
        {forfeit:Number(g.score[1])===side?'Loss':'Win'}:{goals:score[side],conceded:score[1-side]})});
    }
    return {...this.publicProfile(id),ranked,casual,recent:recent.sort((a,b)=>b.at_ms-a.at_ms).slice(0,12)};
  }
  async run(m,bearer,ip){
    const action=m.action, username=safeName(m.username), token=hex(bearer)?digest(bearer):'';
    let id=token && this.session(token);
    if(!this.swept || now()>this.swept+60000){
      this.swept=now();
      this.db.exec('DELETE FROM attempts WHERE until_ms<=?',now());
      this.db.exec('DELETE FROM sessions WHERE expires<=?',now());
      this.db.exec('DELETE FROM passes WHERE expires<=?',now());
    }
    if(action==='logout'){
      if(id && id!==m.owner)expired();
      if(token)this.db.exec('DELETE FROM sessions WHERE token=?',token);
      return {signedOut:true};
    }
    if(action==='session')return id?this.publicProfile(id):{signedOut:true};
    if(['register','login','reset','change'].includes(action)){
      if(action==='change' && (!id||id!==m.owner))expired();
      if(action!=='change' && !/^[\p{L}\p{N}_]{3,20}$/u.test(username))
        fail(400,'Use 3–20 letters, numbers or underscores for your username.');
      const scope=action==='change'?id:username;
      this.rate('ip:'+ip,40,300000);
      this.rate(action+':'+scope,action==='login'?10:6,300000);
      const auth=action==='change'?this.one('SELECT * FROM identities WHERE id=?',id):
        this.one('SELECT * FROM identities WHERE username=?',username);
      if(action==='login'||action==='change'){
        const given=action==='login'?m.password:m.current;
        if(typeof given!=='string'||given.length>256)invalid();
        const check=await stretch(given.normalize('NFC'),auth?.salt||random(16));
        if(!auth||!equal(auth.verifier,check))invalid();
        if(action==='login'){
          if(this.one('SELECT verifier FROM identities WHERE id=?',auth.id)?.verifier!==auth.verifier)invalid();
          this.db.exec('DELETE FROM attempts WHERE bucket=?',digest('login:'+scope));
          return this.issue(auth.id);
        }
      }
      if(action==='register' && auth)fail(409,'This username is taken. Choose another or sign in.');
      if(action==='reset'){
        const secret=String(m.code||'').replace(/[\s-]/g,'').toLowerCase();
        if(!auth || !/^[0-9a-f]{32}$/.test(secret) || !equal(auth.recovery,digest(secret)))
          fail(400,'Check your username and recovery code.');
      }
      const salt=random(16), code=random(16);
      const verifier=await stretch(password(m.password),salt);
      return this.transaction(()=>{
        if(action==='register'){
          if(this.one('SELECT id FROM identities WHERE username=?',username))fail(409,'Username already in use.');
          if(m.legacy){
            id=hex(m.legacy)&&this.one('SELECT id FROM accounts WHERE credential=?',digest(m.legacy))?.id;
            if(!id || this.one('SELECT id FROM identities WHERE id=?',id))
              fail(400,'Check your old account key. If already linked, sign in.');
            this.db.exec('UPDATE accounts SET credential=NULL WHERE id=?',id);
          }else{
            id=crypto.randomUUID();
            const avatar=Number.isInteger(m.avatar)&&m.avatar>=0&&m.avatar<5?m.avatar:0;
            this.db.exec('INSERT INTO accounts VALUES(?,NULL,?,?)',id,[...username].slice(0,16).join(''),avatar);
          }
          this.db.exec('INSERT INTO identities VALUES(?,?,?,?,?,?)',id,username,salt,verifier,digest(code),now());
        }else{
          id=auth.id;
          const current=this.one('SELECT * FROM identities WHERE id=?',id);
          if(current.verifier!==auth.verifier || current.recovery!==auth.recovery ||
              (action==='change' && this.session(token)!==id))expired();
          this.db.exec('DELETE FROM sessions WHERE id=?',id);
          this.db.exec('UPDATE identities SET salt=?,verifier=?,recovery=? WHERE id=?',salt,verifier,digest(code),id);
          this.league.queue.delete(id);
        }
        const recovery=code.toUpperCase().match(/.{4}/g).join('-');
        return action==='reset'?{reset:true,recovery}:{...this.issue(id),recovery};
      });
    }
    if(!id || m.owner!==id)expired();
    if(action==='progress')return this.career(id);
    if(action==='pass' && ['league','room'].includes(m.purpose)){
      this.rate('pass:'+id,80,60000);
      const pass=random(32);
      this.db.exec('INSERT INTO passes VALUES(?,?,?,?)',digest(pass),token,m.purpose,now()+45000);
      return {pass};
    }
    if(action==='load')return this.one('SELECT * FROM progress WHERE id=?',id)||{rev:0};
    if(action==='save'){
      this.rate('save:'+id,40,60000);
      if(typeof m.payload!=='string'||m.payload.length>850000||!/^v1\.[A-Za-z0-9+/=]+$/.test(m.payload))
        fail(400,'Invalid save.');
      const row=this.one('SELECT rev FROM progress WHERE id=?',id);
      if(m.rev!==(row?.rev||0))fail(409,'Another device saved first. Choose which save to keep.');
      const saved=now(),rev=m.rev+1;
      this.db.exec('INSERT OR REPLACE INTO progress VALUES(?,?,?,?)',id,rev,saved,m.payload);
      return {rev,saved};
    }
    fail(400,'Unknown account action.');
  }
  async request(req){
    let result,status=200;
    try{
      const body=await req.text();
      if(body.length>860000)fail(413,'Save too large.');
      let data;
      try{data=JSON.parse(body);}catch{fail(400,'Invalid request.');}
      if(!data||typeof data.action!=='string'||(data.action!=='save'&&body.length>4096))fail(400,'Invalid request.');
      result=await this.run(data,(req.headers.get('Authorization')||'').replace(/^Bearer /,''),
        req.headers.get('CF-Connecting-IP')||'local');
    }catch(e){
      status=e instanceof Failure?e.code:503;
      if(status===503)console.error('Account service error',e.name,e.code);
      result={error:status===503?'Account service busy. Try again.':e.message};
    }
    return Response.json(result,{status,headers:{'Cache-Control':'no-store'}});
  }
}
