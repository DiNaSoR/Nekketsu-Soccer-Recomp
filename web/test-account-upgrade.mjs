// Check the previous key-only schema against the real account code in memory.
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {Accounts} from './rooms/accounts.mjs';
const sql=new DatabaseSync(':memory:');
sql.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY, credential TEXT UNIQUE, name TEXT, avatar INTEGER);
  CREATE TABLE stats (id TEXT,season TEXT,wins INTEGER DEFAULT 0, PRIMARY KEY(id,season));`);
const legacy=randomBytes(32).toString('hex');
const credential=createHash('sha256').update(legacy).digest('hex');
sql.prepare("INSERT INTO accounts VALUES('original',?,'Captain',4)").run(credential);
sql.prepare("INSERT INTO stats VALUES('original','2025-01',33)").run();
const league={
  db:{exec(query,...args){
    if(query.startsWith('CREATE TABLE'))return sql.exec(query);
    const rows=sql.prepare(query).all(...args);
    return {toArray:()=>rows};
  }},
  ctx:{storage:{transactionSync(fn){
    sql.exec('BEGIN');
    try{const result=fn();sql.exec('COMMIT');return result;}
    catch(e){sql.exec('ROLLBACK');throw e;}
  }}},
  card:id=>sql.prepare('SELECT a.id,name,avatar,sum(wins) wins FROM accounts a join stats s ON s.id=a.id WHERE a.id=?').get(id)
};
const accounts=new Accounts(league);
const reg={action:'register',username:'captain_01',password:randomBytes(32).toString('hex'),legacy};
const {player,session}=await accounts.run(reg,'','local');
assert.equal(player.id,'original');
assert.equal(player.name,'Captain');
assert.equal(player.avatar,4);
assert.equal(player.wins,33);
assert.equal(sql.prepare('SELECT credential FROM accounts').get().credential,null);
await assert.rejects(accounts.run({...reg,username:'another'},'','local'),e=>e.code===400);
const ticket=await accounts.run({action:'pass',owner:player.id,purpose:'room'},session,'local');
assert(!accounts.consume(ticket.pass,'league'));
assert.equal(accounts.consume(ticket.pass,'room').id,player.id);
assert(!accounts.consume(ticket.pass,'room'));
const reserved=await accounts.run({action:'pass',owner:player.id,purpose:'league'},session,'local');
await accounts.run({action:'logout',owner:player.id},session,'local');
assert(!accounts.consume(reserved.pass,'league'));
sql.close();
console.log('A legacy profile retained its player ID, captain and old season wins. Key reuse, cross-purpose, duplicate and revoked passes rejected.');
