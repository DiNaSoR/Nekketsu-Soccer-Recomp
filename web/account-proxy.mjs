// Pages alone can set a first-party cookie for the launcher. Keep that session
// out of the page's JS, game sockets, public asset requests and browser storage.
const endpoint='__ACCOUNT_ENDPOINT__';
const cookie='__Host-nsr_session';
export default {
  async fetch(request,env){
    const url=new URL(request.url);
    if(url.pathname!=='/api/account')return env.ASSETS.fetch(request);
    const headers=new Headers({'Content-Type':'application/json','Cache-Control':'private, no-store',
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    if(request.method!=='POST'||request.headers.get('Origin')!==url.origin||
       request.headers.get('Content-Type')!=='application/json')
      return new Response(null,{status:403,headers});
    if(Number(request.headers.get('Content-Length'))>860000)
      return new Response(null,{status:413,headers});
    const value=(request.headers.get('Cookie')||'').split(';').map(s=>s.trim())
      .find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1);
    const upstream={'Content-Type':'application/json','Origin':url.origin};
    if(/^[a-f0-9]{64}$/.test(value||''))upstream.Authorization='Bearer '+value;
    const body=await request.arrayBuffer();
    if(body.byteLength>860000)return new Response(null,{status:413,headers});
    try{
      const response=await fetch(endpoint,{method:'POST',headers:upstream,body,redirect:'manual'});
      if(response.status>=300 && response.status<400)throw Error('Unexpected redirect');
      const result=await response.json();
      if(result.session||result.signedOut){
        const token=result.session||'';
        delete result.session;
        headers.set('Set-Cookie',cookie+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+(token?1209600:0));
      }
      return Response.json(result,{headers,status:response.status});
    }catch{
      return Response.json({error:'Could not reach your account. Try again.'},{status:503,headers});
    }
  }
};
