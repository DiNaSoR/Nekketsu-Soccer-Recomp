import {ROOMS} from './config.mjs';
import {saveSlots} from './cloud.mjs';

const legacyKey='nsr.league.account.v1';
const legacy=()=>{try{return localStorage.getItem(legacyKey)||'';}catch{return '';}};
const when=t=>new Date(t).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const node=(tag,cls,text)=>{
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  return el;
};
function button(label,fn,cls='acc-link'){
  const b=node('button',cls,label);
  b.type='button';
  b.onclick=fn;
  return b;
}
const gold='btn btn--gold acc-submit';
const teams=['Nekketsu','Shichifuku','Shiguma','Ipponzuri','Hattori'];
const colors=['#176be4','#009465','#a2299a','#dc3420','#5c36b8'];

export function createAccount({rom,disk,show,notify,options,identity}){
  const desktop=!!window.__TAURI__;
  const endpoint=desktop?ROOMS.replace(/^ws/,'http')+'/account':'/api/account';
  const entry=button('Sign in',()=>open(),'linkbtn');
  entry.id='account-button';
  entry.setAttribute('aria-haspopup','dialog');
  entry.setAttribute('aria-controls','player-account');
  document.getElementById('credits-btn').after(entry);
  const panel=node('dialog','account');
  panel.id='player-account';
  panel.setAttribute('aria-labelledby','account-title');
  const art=node('div','acc-art'), captain=node('img'), badge=node('img','acc-crest');
  captain.alt=badge.alt='';
  art.append(badge,captain);
  const main=node('section','acc-main'),content=node('div','acc-content');
  const heading=node('h2');heading.id='account-title';
  const note=node('div','acc-note');
  note.setAttribute('role','status');
  const close=button('×',()=>dismiss(),'acc-close');
  close.ariaLabel='Close account';
  main.append(node('small','acc-label','World League'),heading,content,note);
  panel.append(art,main,close);
  document.body.append(panel);

  let user=null, bearer='', after, locked=false, busy=false, screen='', revision=0;
  const slots=saveSlots({rom,disk,show,request,notify});
  const owner=()=>user?.player.id;
  async function request(action,fields={}){
    const headers={'Content-Type':'application/json'};
    if(desktop && bearer)headers.Authorization='Bearer '+bearer;
    const ctrl=new AbortController();
    const timer=setTimeout(()=>ctrl.abort(),action==='session'?5000:15000);
    try{
      const res=await fetch(endpoint,{method:'POST',headers,signal:ctrl.signal,
        credentials:desktop?'omit':'same-origin',cache:'no-store',referrerPolicy:'no-referrer',
        body:JSON.stringify({action,owner:owner(),...fields})});
      const data=await res.json();
      if(!res.ok)throw Object.assign(Error(data.error||'Try again in a moment.'),{status:res.status});
      if(desktop && data.session)bearer=data.session;
      if(data.signedOut)bearer='';
      return data;
    }catch(e){
      if(e.status)throw e;
      throw Error('Could not reach your account. Check your connection and try again.');
    }finally{clearTimeout(timer);}
  }
  function update(player){
    if(!player || owner()!==player.id)return;
    const renamed=player.name!==user.player.name;
    user.player=player;
    entry.textContent=player.name;
    entry.title='Account and progress';
    entry.setAttribute('aria-label','Account and progress for '+player.name);
    if(renamed)identity(player);
  }
  function session(data){
    const previous=owner();
    if(data?.player){
      user={username:data.username,player:data.player};
      update(data.player);
    }else{
      user=null;
      entry.textContent='Sign in';
      entry.title='Sign in or create an account';
      entry.removeAttribute('aria-label');
    }
    if(owner()!==previous){
      identity(user?.player);
      if(rom())void slots.select(owner());
    }
  }
  const boot=desktop?Promise.resolve():request('session').then(session).catch(()=>{});
  async function cartridge(){
    await boot;
    if(rom())await slots.select(owner());
  }
  function stage(page,title){
    screen=page;
    ++revision;
    const i=user?.player.avatar??options().netplay.team;
    panel.style.setProperty('--club',colors[i]);
    panel.dataset.page=page;
    captain.src='assets/img/captain-'+i+'.webp';
    badge.src='assets/img/crest-'+i+'.webp';
    heading.textContent=title;
    content.replaceChildren();
    note.textContent='';
    main.scrollTop=0;
    locked=page==='recovery';
    close.hidden=locked;
    if(!panel.open)panel.showModal();
  }
  function dismiss(resume=false){
    if(locked||busy)return;
    const next=after;after=null;
    ++revision;
    panel.close();
    content.replaceChildren();
    if(resume)next?.();
  }
  panel.oncancel=e=>{e?.preventDefault();dismiss();};
  async function task(fn){
    if(busy)return;
    busy=true;
    note.textContent='Please wait…';
    content.inert=true;
    try{
      await fn();
      if(note.textContent==='Please wait…')note.textContent='';
    }catch(e){
      note.textContent=e.message;
      note.scrollIntoView({block:'nearest'});
    }finally{busy=false;content.inert=false;}
  }
  function recovery(data,username){
    stage('recovery','Save your recovery code');
    const code=node('output','acc-code',data.recovery);
    const copy=button('Copy code',async()=>{
      try{await navigator.clipboard.writeText(code.textContent);copy.textContent='Copied';}
      catch{
        const range=document.createRange();range.selectNodeContents(code);
        const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
        note.textContent='Copy the selected code and keep it private.';
      }
    });
    const done=button('I saved my code',()=>{
      locked=false;
      if(data.reset)form('login',username);
      else dismiss(true);
    },gold);
    content.append(node('p','','Keep this code in a safe place. You’ll need it with your username if you forget your password.'),
      node('strong','acc-username',username),code,copy,
      node('p','','This code appears once. A new code replaces it after a password change or reset.'),done);
    requestAnimationFrame(()=>copy.focus());
  }
  function form(mode='login',prefill=''){
    const sign=mode==='login',register=mode==='register',reset=mode==='reset',change=mode==='change';
    const title=sign?'Sign in':register?'Create account':reset?'Forgot password?':'Change password';
    stage(mode,title);
    const formEl=node('form','acc-form');
    const fields={};
    function add(name,label,autocomplete,kind='password',parent=formEl){
      const wrap=node('label','acc-field',label);
      const input=fields[name]=node('input');
      Object.assign(input,{type:kind,name,required:true,autocomplete,spellcheck:false,
        autocapitalize:'off',maxLength:name==='username'?40:256});
      input.setAttribute('autocorrect','off');
      wrap.append(input);
      parent.append(wrap);
      return input;
    }
    if(sign)content.append(node('p','',after?'Sign in to play online and track your matches.':'Keep your saves and match history across devices.'));
    if(!change)add('username','Username','username','text').value=prefill;
    if(change)add('current','Current password','current-password');
    if(reset)add('code','Recovery code','off').placeholder='Code saved when you registered';
    const pass=add('password',sign||register?'Password':'New password',sign?'current-password':'new-password');
    if(!sign){
      pass.placeholder='At least 15 characters';
      add('confirm','Confirm password','new-password');
    }
    const tools=node('div','acc-tools');
    const toggle=button('Show passwords',()=>{
      const visible=pass.type==='text';
      for(const name of ['password','current','confirm'])if(fields[name])fields[name].type=visible?'password':'text';
      toggle.textContent=(visible?'Show':'Hide')+(sign?' password':' passwords');
      toggle.setAttribute('aria-pressed',String(!visible));
    });
    if(sign)toggle.textContent='Show password';
    tools.append(toggle);
    if(sign)tools.append(button('Forgot password?',()=>form('reset',fields.username.value)));
    formEl.append(tools);
    if(register){
      const old=legacy();
      const more=node('details','acc-legacy');
      more.append(node('summary','',old?'Existing profile found · Link account':'Link an old World League account'));
      const key=add('legacy','Old account key (optional)','off','password',more);
      key.maxLength=64;key.required=false;key.value=old;
      more.append(node('p','','Keep your ranking with your old key. Leave blank to start fresh.'));
      formEl.append(more);
      formEl.append(node('p','','Username is public until changed in Profile.'));
    }
    const submit=node('button',gold,reset?'Reset password':title);
    submit.type='submit';
    formEl.append(submit);
    const next=button(sign?'Create account':change?'Back to progress':'Back to sign in',()=>{
      if(change)return progress();
      form(sign?'register':'login',fields.username?.value);
    },'acc-link acc-other');
    content.append(formEl,next);
    formEl.onsubmit=e=>{
      e.preventDefault();
      const values=Object.fromEntries(new FormData(formEl));
      if(!sign && values.password!==values.confirm){
        note.textContent='The passwords don’t match.';fields.confirm.focus();return;
      }
      if(!sign && [...values.password.normalize('NFC')].length<15){
        note.textContent='Use at least 15 characters. Try a short sentence.';pass.focus();return;
      }
      delete values.confirm;
      if(register){
        values.avatar=options().netplay.team;
        values.legacy=values.legacy.trim();
      }
      void task(async()=>{
        const data=await request(mode,values);
        if(register && values.legacy && values.legacy===legacy())try{localStorage.removeItem(legacyKey);}catch{}
        if(!reset)session(data);
        if(data.recovery)recovery(data,data.username||values.username);
        else {busy=false;dismiss(true);}
      });
    };
    if(!desktop && navigator.maxTouchPoints===0)requestAnimationFrame(()=>(fields.username||fields.current).focus());
  }
  function saves(target){
    const slot=slots.slot;
    const row=node('div','acc-tools');
    target.replaceChildren(node('h3','','Solo save'));
    if(!rom()){
      target.append(node('p','','Insert your game to sync this save.'));
      return;
    }
    if(slot?.id!==owner())return;
    target.append(node('p','',slot.status+(slot.save?.saved?' · '+when(slot.save.saved):'')));
    const choice=(action,text)=>row.append(button(text,()=>task(async()=>{
      await slots.resolve(action);saves(target);
    })));
    if(slot.cloud){
      target.append(node('p','','Choose which save to keep. This replaces the other copy.'));
      choice('local','This device');
      choice('remote','Cloud · '+when(slot.cloud.saved));
    }else if(slot.offline||slot.save?.pending)choice('retry','Retry sync');
    else if(!slot.save){
      void disk(null,'continue').then(guest=>{
        if(guest && slot===slots.slot && !slot.save)choice('import','Copy guest save to account');
      }).catch(()=>{});
    }
    target.append(row);
  }
  function results(data,target){
    const rows=[{...data.ranked,mode:'Ranked'},...data.casual];
    const sum=key=>rows.reduce((n,r)=>n+(r[key]||0),0);
    const total=sum('wins')+sum('draws')+sum('losses');
    const summary=node('div','acc-stats');
    for(const [label,value] of [['Matches',total],['Wins',sum('wins')],['Draws',sum('draws')],['Losses',sum('losses')]]){
      const cell=node('div');cell.append(node('b','',value),node('small','',label));summary.append(cell);
    }
    target.replaceChildren(node('h3','','All seasons'),summary,
      node('p','',[sum('goals')+' goals',sum('saves')+' saves',sum('counters')+' counters',sum('awakenings')+' awakenings'].join('  ·  ')));
    const modes=node('div','acc-records');
    for(const r of rows){
      const line=node('div');
      line.append(node('span','',r.mode),node('b','',r.wins+' W   '+r.draws+' D   '+r.losses+' L'));
      modes.append(line);
    }
    if(total)target.append(modes);
    target.append(node('h3','','Recent matches'));
    if(!data.recent.length)target.append(node('p','','Your first finished online match will appear here.'));
    const history=node('div','acc-records');
    for(const g of data.recent){
      const row=node('div');
      const result=g.forfeit||(g.goals>g.conceded?'Win':g.goals===g.conceded?'Draw':'Loss');
      row.dataset.outcome=result;
      row.append(node('span','',g.mode+(teams[g.team]?' · '+teams[g.team]:'')),node('time','',when(g.at_ms)),
        node('b','',result+'  '+(g.forfeit?'(forfeit)':g.goals+'–'+g.conceded)));
      history.append(row);
    }
    target.append(history);
  }
  async function progress(){
    stage('progress',user.player.name);
    const page=revision;
    const controls=node('div','acc-tools');
    const info=node('p','','@'+user.username+'   ·   '+user.player.rating+' pts');
    const save=node('section','acc-save'),stats=node('section','acc-summary','Checking match history…');
    controls.append(button('Change password',()=>form('change')),button('Sign out',()=>task(async()=>{
      await request('logout');
      session(null);
      busy=false;dismiss();
      if(document.body.dataset.screen==='browse')identity(null,true);
    })));
    content.append(info,controls,save,stats);
    slots.ready().then(()=>{if(page===revision)saves(save);});
    try{
      const data=await request('progress');
      if(page!==revision)return;
      update(data.player);
      heading.textContent=user.player.name;
      info.textContent='@'+user.username+'   ·   '+data.player.rating+' pts'+(data.player.rank?'   ·   #'+data.player.rank:'');
      results(data,stats);
    }catch(e){
      if(page!==revision)return;
      if(e.status===401){
        const previous=user.username;
        session(null);form('login',previous);
        note.textContent='Sign in again to access your saves.';
      }else stats.replaceChildren(node('p','',e.message),button('Retry',progress));
    }
  }
  async function open(){
    await boot;
    if(panel.open)return;
    if(user)void progress();
    else form(legacy()?'register':'login');
  }
  async function online(next){
    await boot;
    if(user)return next();
    after=next;
    await open();
  }
  async function pass(purpose){
    if(!user){void open();throw Error('Sign in to play online.');}
    try{return (await request('pass',{purpose})).pass;}
    catch(e){
      if(e.status===401){
        session(null);
        if(document.body.dataset.screen==='browse')identity(null,true);
      }
      throw e;
    }
  }
  window.addEventListener('online',()=>{
    if(user && slots.slot?.save?.pending && !slots.slot.cloud)void slots.resolve('retry').catch(()=>{});
  });
  return {
    panel,open,online,pass,update,cartridge,save:slots.save,
    get user(){return user;},
    async ready(){await boot;await slots.slot?.ready;},
    async checkpoint(capture){
      if(!user || !rom() || slots.slot?.id!==owner())return;
      try{
        const data=capture();
        if(data)await slots.save(data);
      }catch{notify('Could not save this checkpoint.');}
    }
  };
}
