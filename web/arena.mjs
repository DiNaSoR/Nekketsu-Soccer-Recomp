import {BUILD,ROOMS} from './config.mjs';
import {reelOpen,closeReel} from './replay.mjs';
const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{
  const e=document.createElement(tag);e.className=cls;
  if(text!=null)e.textContent=text;
  return e;
};
const art=(kind,n)=>{
  const img=node('img','league-'+kind);img.src='assets/img/'+kind+'-'+n+'.webp';img.alt='';return img;
};
const button=(label,click,cls='btn btn--small')=>{
  const b=node('button',cls,label);b.type='button';b.onclick=click;return b;
};
const teams=[
  ['Nekketsu','Sun Dragon','Burst forward with 25% more shot speed.','#ff804b'],
  ['Shichifuku','Jade Lion','Restore 6 seconds of keeper charge. Get a 15% speed boost on overflow or during cooldown.','#52ffb7'],
  ['Shiguma','Thunder Oni','A delayed bolt accelerates the ball by 35% after eight game ticks.','#c78aff'],
  ['Ipponzuri','Tidal Shark','Curve the ball toward the middle of the goal for 24 ticks.','#58e6ff'],
  ['Hattori','Shadow Fox','Zigzag across the shooting line in three quick feints.','#ff6689']
];
const divisions=[[0,'Bronze','#ffab79'],[1100,'Silver','#cbdeff'],[1250,'Gold','#ffd448'],[1450,'Diamond','#40f5ff'],[1650,'Legend','#ff73b8']];
const division=rating=>divisions.filter(([n])=>rating>=n).at(-1);
const saveKey='nsr.league.account.v1';
function token(){try{return localStorage.getItem(saveKey)||'';}catch{return '';}}
function store(value){try{if(value)localStorage.setItem(saveKey,value);else localStorage.removeItem(saveKey);return token()===value;}catch{return false;}}
function key(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');}
function dialog(id,cls,html){
  const el=node('dialog','arena-panel '+cls);el.id=id;el.innerHTML=html;
  document.body.append(el);return el;
}

export function arena(api){
  const controls=node('div','arena-bar');
  const quick=button('Find match',()=>start(false),'btn fast-play');
  const ranked=button('Ranked',()=>start(true),'btn ladder-play');
  const profile=button('Profile',()=>open('profile'),'btn league-card');
  const guide=button('Skills',()=>open('skills'),'btn skills-link');
  controls.append(quick,ranked,profile,guide);
  $('rooms-h').before(controls);
  const hub=dialog('world','hub',`
    <header class="league-head"><button id="hub-back" class="btn btn--small">Back</button>
      <nav><button data-tab="profile">Profile</button><button data-tab="rank">World top 100</button><button data-tab="skills">Awakening</button></nav>
      <select aria-label="Season" id="season"></select></header>
    <div id="league-body"></div><div class="league-line" role="status" id="league-line"></div>`);
  hub.setAttribute('aria-label','World league');
  const hunt=dialog('hunt','hunt',`
    <div class="queue-kit"></div><section><small id="hunt-kind"></small><h2 id="hunt-title">Finding a player</h2>
    <strong id="hunt-time">00:00</strong><p id="hunt-note" role="status"></p>
    <div class="queue-actions"><button class="btn btn--gold" id="warmup">Train vs AI</button>
    <button id="cancel-search" class="btn">Cancel</button></div></section>`);
  hunt.setAttribute('aria-label','Find match');
  const rematch=button('Rematch',()=>api.send('lobby_rematch'),'btn btn--gold');
  const highlights=button('Highlights',()=>api.watch());
  const verdict=node('strong','verdict');
  const actions=document.querySelector('.room-actions');
  actions.prepend(rematch,highlights,verdict);
  const finalReel=button('Play of the Match',()=>{api.extend();api.watch();},'btn');
  const again=button('Rematch',()=>{api.finish();api.send('lobby_rematch');},'btn');
  const winRow=node('div','final-extras');
  winRow.append(finalReel,again);
  document.querySelector('.final-actions').after(winRow);
  const body=$('league-body'),season=$('season');
  let tab,ws,me,board,pending,queue,warm=false,rankPending=false,delay,elapsed,timeout,clock;
  const say=text=>$('league-line').textContent=text;
  function closeSocket(){
    clearTimeout(timeout);clearInterval(clock);
    if(ws){ws.onclose=ws.onmessage=ws.onopen=null;ws.close();ws=null;}
  }
  function command(m){if(ws?.readyState===1)ws.send(JSON.stringify(m));else fail('Reconnect to the league.');}
  function contact(m){
    closeSocket();
    let last=performance.now();
    const server=ws=new WebSocket(ROOMS+'/league/'+BUILD);
    timeout=setTimeout(()=>fail('Could not reach the league. Try again.'),12000);
    clock=setInterval(()=>{if(performance.now()-last>19000)fail('Connection lost. Try again.');},3000);
    server.onclose=()=>fail('Connection lost. Try again.');
    server.onopen=()=>command(m);
    server.onmessage=e=>{
      if(server!==ws)return;
      last=performance.now();
      const msg=JSON.parse(e.data);
      if(msg.type==='pulse')return command({type:'echo',n:msg.n});
      clearTimeout(timeout);
      if(msg.type==='error')return fail(msg.text);
      if(msg.type==='board'){
        board=msg;
        if(pending && msg.me){
          if(!store(pending)){
            say('Browser storage is unavailable. Save your account key now.');
            recovery(pending);pending=null;return;
          }
          pending=null;
        }
        if(msg.current===msg.season)me=msg.me;
        season.replaceChildren(...msg.seasons.map(s=>new Option(s,s,false,s===msg.season)));
        render();
      }
      if(msg.type==='searching'){
        $('hunt-note').textContent=queue?.ranked?'Matching rating and ping. Training never affects rank.':'Looking for a human with a fast connection.';
      }
      if(msg.type==='found')void found(msg);
    };
  }
  function fail(text){
    pending=null;
    closeSocket();
    if(queue){
      cancel();
      api.notify(text);
    }else if(hub.open){
      say(text);
      if(!board && tab==='profile')profilePage();
    }
  }
  function dismiss(){
    closeSocket();hub.close();pending=null;rankPending=false;
    $('league-body').replaceChildren();
  }
  function open(which,rank=false){
    closeSocket();pending=null;
    tab=which;rankPending=rank;me=null;board=null;
    if(!hub.open)hub.showModal();
    render();
    if(which!=='skills')contact(token()?{type:'login',key:token()}:{type:'board'});
  }
  function avatarChoices(target,onChoose){
    const picks=node('div','avatar-choices');
    teams.forEach(([name],i)=>{
      const b=button('',()=>{target=i;onChoose(i);update();},'avatar-option');
      b.append(art('captain',i));b.title=name;b.setAttribute('aria-label',name);
      picks.append(b);
    });
    function update(){[...picks.children].forEach((el,i)=>el.setAttribute('aria-pressed',String(i===target)));}
    update();return picks;
  }
  function recovery(value){
    const box=node('section','league-auth');
    box.append(node('h2','',value?'Account key':'Sign in'),node('p','',value?
      'Keep this private. Anyone with this key can use your account. Save it to sign in on another device.':
      'Paste the account key you saved on your other device.'));
    const field=node('input','league-input');field.value=value||'';field.readOnly=!!value;
    field.autocomplete='off';field.spellcheck=false;field.type=value?'text':'password';field.maxLength=64;
    field.setAttribute('aria-label','Account key');box.append(field);
    if(value){
      box.append(button('Copy key',async()=>{field.select();try{await navigator.clipboard.writeText(value);say('Key copied.');}catch{say('Select and copy the key.');}}));
      if(token())box.append(button('Sign out on this device',()=>{store('');open('profile');}));
    }else box.append(button('Sign in',()=>{
      if(!/^[a-f0-9]{64}$/.test(field.value.trim()))return say('Enter all 64 characters.');
      pending=field.value.trim();contact({type:'login',key:pending});
    }));
    box.append(button('Back',()=>open('profile')));
    body.replaceChildren(box);field.focus();
  }
  function profilePage(edit=false){
    const own=me && !edit;
    let selected=me?.avatar??api.options().netplay.team;
    const layout=node('div','profile-layout'),hero=node('div','league-hero'),info=node('section','player-info');
    const set=i=>{
      selected=i;
      hero.style.setProperty('--team',teams[i][3]);
      hero.replaceChildren(art('captain',i),node('strong','',teams[i][0]));
    };
    set(selected);
    layout.append(hero,info);body.replaceChildren(layout);
    const row=node('div','player-actions');
    info.append(node('small','league-kicker',rankPending?'Ranked · Player account':'World league  /  '+(board?.current||'Profile')));
    if(own){
      const [,title,color]=division(me.rating);
      const name=node('h2','',me.name);name.dir='auto';
      const badge=node('strong','division',title+'   '+me.rating+'   ·   '+(me.rank?'#'+me.rank:'Unplaced'));
      badge.style.color=color;
      const grid=node('div','stat-grid');
      for(const [label,value] of [['Wins',me.wins],['Draws',me.draws],['Losses',me.losses],['Goals',me.goals],['Saves',me.saves],['Counters',me.counters],['Awakenings',me.awakenings]]){
        const stat=node('div','');stat.append(node('strong','',value),node('small','',label));grid.append(stat);
      }
      info.append(name,badge,grid);
      row.append(button('Play ranked',()=>{dismiss();start(true);},'btn btn--small btn--gold'),
        button('Edit',()=>profilePage(true)),button('Account key',()=>recovery(token())));
      say('Ranked matches only. A new season starts each month at 00:00 UTC.');
    }else{
      const input=node('input','league-input');
      input.value=me?.name||$('name').value||'Player';input.maxLength=16;input.setAttribute('aria-label','Public player name');
      info.append(node('h2','',edit?'Edit player':'Choose your captain'),input,avatarChoices(selected,set));
      row.append(button(edit?'Save profile':'Create profile',()=>{
        if(!input.value.trim())return say('Enter a player name.');
        pending=edit?token():key();
        contact({type:edit?'edit':'create',name:input.value,avatar:selected,key:pending});
      },'btn btn--small btn--gold'));
      if(!edit)row.append(button('Sign in',()=>recovery()));
      info.append(node('p','','Your player name, avatar and season stats are public. Save your private account key to play on other devices.'));
      if(rankPending)say('Create a profile or sign in to play ranked.');
    }
    info.append(row);
  }
  function table(){
    const list=node('div','ladder');
    const head=node('div','ladder-row head');
    for(const name of ['#','Captain','Division','W / D / L','Goals','Saves','Counters','Pts'])head.append(node('span','',name));
    list.append(head);
    const row=(r,i)=>{
      const line=node('div','ladder-row'+(r.id===board.me?.id?' mine':''));
      const who=node('span','leader');who.append(art('captain',r.avatar),node('bdi','',r.name));
      const [,title,color]=division(r.rating),badge=node('b','',title);badge.style.color=color;
      line.append(node('strong','',i),who,badge,...[r.wins+' / '+r.draws+' / '+r.losses,r.goals,r.saves,r.counters,r.rating].map(s=>node('span','',s)));
      list.append(line);
    };
    board.rows.forEach((r,i)=>row(r,i+1));
    if(board.me?.rank>100)row(board.me,board.me.rank);
    if(!board.rows.length)list.append(node('p','empty-season','No results yet. Complete a ranked match to take the first spot.'));
    const keys=node('div','division-list');
    for(const [n,title,color] of divisions){const b=node('strong','',title+' '+n+'+');b.style.color=color;keys.append(b);}
    body.replaceChildren(keys,list);
    say('Monthly seasons · Start at 1000 points · Results use Elo ratings.');
  }
  function render(){
    for(const b of hub.querySelectorAll('[data-tab]'))b.setAttribute('aria-pressed',String(tab===b.dataset.tab));
    season.hidden=tab!=='rank';say('');
    if(tab==='skills'){
      const cards=node('div','power-list');
      teams.forEach(([team,name,desc,tone],i)=>{
        const s=node('section','power-card');s.style.setProperty('--team',tone);
        s.append(art('crest',i),node('small','',team),node('h3','',name),node('p','',desc));cards.append(s);
      });
      body.replaceChildren(node('h2','skill-title','3 completed passes or 1 perfect counter'),cards);
      say('Fill the three gold marks beside your team name. Your next forward shot activates the guardian. Both sides follow the same rules.');
    }else if(!board)body.replaceChildren(node('p','empty-season','Checking season…'));
    else if(tab==='rank')table();
    else profilePage();
  }
  hub.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>open(b.dataset.tab));
  season.onchange=()=>command({type:'board',season:season.value});
  $('hub-back').onclick=dismiss;hub.oncancel=dismiss;
  function cancel(){
    clearInterval(elapsed);clearTimeout(delay);queue=null;
    if(warm)api.stopPractice();
    warm=false;hunt.close();closeSocket();
  }
  async function found(msg){
    if(!queue)return;
    cancel();
    try{await api.join(msg);}
    catch(e){api.notify(e.message);}
  }
  async function start(ranked){
    if(queue)return;
    if(ranked&&!token())return open('profile',true);
    queue={ranked,at:Date.now()};
    const current=queue;
    try{await api.commit();}catch{cancel();api.notify('Check your player name.');return;}
    if(queue!==current)return;
    const {name,team}=api.options().netplay;
    $('hunt-kind').textContent=ranked?'World league   /   Ranked':'Quick match   /   Friendly';
    $('hunt-title').textContent='Finding a player';
    $('hunt-note').textContent=ranked?'Checking your rating…':'Comparing room pings…';
    $('warmup').disabled=false;
    $('hunt-time').textContent='00:00';
    hunt.querySelector('.queue-kit').replaceChildren(art('captain',team));
    hunt.showModal();
    const look=()=>{
      if(queue!==current)return;
      const t=Date.now()-queue.at, sec=Math.floor(t/1000);
      $('hunt-time').textContent=[Math.floor(sec/60),sec%60].map(n=>String(n).padStart(2,'0')).join(':');
      if(!ranked && t>850){
        const open=api.rooms().filter(r=>r.pingMs>0).sort((a,b)=>a.pingMs-b.pingMs);
        if(open.length)void found({room:open[0].roomCode});
      }
    };
    elapsed=setInterval(look,350);
    delay=setTimeout(()=>contact({type:'search',team,name,ranked,...(ranked?{key:token()}:{})}),ranked?0:1250);
  }
  $('cancel-search').onclick=cancel;hunt.oncancel=cancel;
  $('warmup').onclick=async()=>{
    if(!queue || warm)return;
    warm=true;hunt.close();
    try{
      await api.practice((over)=>{
        if(!warm)return;
        api.stopPractice();warm=false;
        if(!over)return cancel();
        if(queue)hunt.showModal();
      });
    }catch{if(warm){warm=false;hunt.showModal();$('hunt-note').textContent='Training unavailable. Search continues.';}}
  };
  quick.setAttribute('aria-label','Find match');
  // Native modal dialogs are outside the launcher's spatial navigation tree.
  // Require a neutral pad when opening one to avoid reusing the opening press.
  let prev='',nextRepeat=0;
  function padDialog(){
    const panel=reelOpen()?$('reel'):hub.open?hub:hunt.open?hunt:null;
    if(!panel)return;
    requestAnimationFrame(padDialog);
    const web=window.NSR_WEB;
    if(!document.hasFocus() || !web?.padMenus)return;
    const p=web.pads()[0];
    if(!p)return;
    const held=i=>p.buttons[i]?.pressed;
    const action=held(1)?'back':held(0)||held(9)?'go':
      held(12)||p.axes[1]<-.6?'up':held(13)||p.axes[1]>.6?'down':
      held(14)||p.axes[0]<-.6?'left':held(15)||p.axes[0]>.6?'right':'';
    if(!action){prev='';return;}
    const now=performance.now();
    if(prev===null || (action===prev && (now<nextRepeat || action==='back'||action==='go')))return;
    nextRepeat=now+(prev===action?140:350);prev=action;
    const items=[...panel.querySelectorAll('button,input,select')].filter(b=>!b.disabled && b.getClientRects().length);
    const at=items.indexOf(document.activeElement),item=items[at];
    if(action==='back')return panel.oncancel();
    if(action==='go')return item?.click();
    const step=action==='up'||action==='left'?-1:1;
    if(item?.tagName==='SELECT' && (action==='left'||action==='right')){
      item.selectedIndex=(item.selectedIndex+step+item.length)%item.length;
      return item.onchange();
    }
    items[at<0?0:(at+items.length+step)%items.length]?.focus();
  }
  for(const panel of [hub,hunt,$('reel')]){
    new MutationObserver(()=>{if(panel.open){prev=null;requestAnimationFrame(padDialog);}})
      .observe(panel,{attributes:true,attributeFilter:['open']});
  }
  window.addEventListener('pagehide',()=>{cancel();dismiss();});
  return {
    cancel, busy:()=>hub.open||hunt.open||reelOpen(),
    room(r){
      const voted=r.votes?.includes(r.you);
      const available=r.phase==='lobby' && r.matchesPlayed && r.members.length===2 && r.members.every(m=>m.seat!=='bench');
      rematch.hidden=!available;
      rematch.disabled=!!voted;
      rematch.textContent=voted?'Requested':r.votes?.length?'Accept rematch':'Rematch';
      highlights.hidden=!r.matchesPlayed||!api.highlights();
      verdict.hidden=!r.verdict;
      if(r.verdict){
        const delta=r.verdict.delta*(r.you===1?1:-1);
        verdict.textContent=r.verdict.error?'Result pending':(r.verdict.forfeit!=null?'Forfeit · ':'')+(delta>0?'+':'')+delta+' pts';
      }
      $('scr-room').classList.toggle('auto-duel',!!r.duel);
      if(r.duel){
        $('room-code').hidden=true;
        $('kickoff-why').textContent=r.phase==='lobby'?'Both players must accept a rematch.':'Match found';
        $('rules-who').textContent='Matchmaking';
      }
      if(r.phase==='countdown'){closeReel();api.finish();}
    },
    final(){finalReel.hidden=!api.highlights();},
  };
}
