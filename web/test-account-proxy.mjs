// Run against a local Pages build connected to a local room Worker.
import assert from 'node:assert/strict';
import {random} from './test-account-client.mjs';
const origin='http://127.0.0.1:8180';
const site=await (await fetch(origin+'/config.mjs')).text();
assert.match(site,/ws:\/\/127\.0\.0\.1:\d+/);
let cookie='';
async function call(body,status=200,from=origin){
  const r=await fetch(origin+'/api/account',{method:'POST',headers:{Origin:from,'Content-Type':'application/json',Cookie:cookie},
    body:JSON.stringify(body)});
  assert.equal(r.status,status,body.action+' status '+r.status);
  assert.match(r.headers.get('Cache-Control'),/no-store/);
  if(status===403)return;
  const data=await r.json();
  assert(!Object.hasOwn(data,'session'));
  const header=r.headers.get('Set-Cookie');
  if(header){
    assert(/^__Host-nsr_session=/.test(header) && header.includes('HttpOnly') && header.includes('Secure') && header.includes('SameSite=Strict'));
    cookie=header.split(';')[0];
  }
  return data;
}
await call({action:'session'},403,'https://example.com');
assert((await call({action:'session'})).signedOut);
const username='qa_'+random().slice(0,12),password=random();
const first=await call({action:'register',username,password}),owner=first.player.id;
assert((await call({action:'session'})).player.id===owner);
assert(!('recovery' in await call({action:'session'})));
const payload='v1.'+random().repeat(2700);
await call({action:'save',owner,payload,rev:0});
await call({action:'logout',owner});
assert((await call({action:'session'})).signedOut);
await call({action:'load',owner},401);
await call({action:'login',username,password});
assert((await call({action:'load',owner})).payload===payload);
await call({action:'logout',owner});
console.log('First-party session, origin check, private cookie, save, sign-out and restore passed.');
