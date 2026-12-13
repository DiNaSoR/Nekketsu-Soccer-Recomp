// Generate throwaway players for local room tests only.
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
export const random=()=>randomBytes(16).toString('hex');
export async function testPlayer(endpoint,origin){
  assert.match(endpoint,/^ws:\/\/(127\.0\.0\.1|localhost):\d+$/);
  const url=endpoint.replace(/^ws/,'http')+'/account';
  const username='qa_'+random().slice(0,14);
  const password=random();
  let owner,key;
  async function post(action,fields={},status=200,bearer=key){
    const r=await fetch(url,{method:'POST',headers:{origin,'Content-Type':'application/json',
      ...(bearer?{Authorization:'Bearer '+bearer}:{})},body:JSON.stringify({action,owner,...fields})});
    assert.equal(r.status,status,action+' status '+r.status);
    assert.match(r.headers.get('Cache-Control'),/no-store/);
    return r.json();
  }
  const account=await post('register',{username,password});
  key=account.session;
  owner=account.player.id;
  return {username,password,post,key,owner,account,pass:async(purpose='room')=>(await post('pass',{purpose})).pass};
}
