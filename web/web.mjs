// Web implementation of the launcher command/event interface. This is a separate
// entry point so the Windows release still uses Tauri, including its LAN rooms.
import * as player from './play.mjs';
import {createAccount} from './account.mjs';
import {arena} from './arena.mjs';
import {matchSpeed,matchSpeeds} from './engine.mjs';
import {connect,roomCode} from './net.mjs';
import {BUILD,ROOMS,VERSION} from './config.mjs';
import {pads,isSony,stick,psNames,psMarks} from './pads.mjs';
import {defaultScreen,portrait,mobileDevice} from './display.mjs';
import {cartridgePicker} from './cartridge.mjs';

const $ = id=>document.getElementById(id);
const handlers = new Map();
const emit = (key,payload)=>handlers.get(key)?.({payload:structuredClone(payload)});
const status={version:VERSION,build:BUILD,engine:'wasm',rom:'missing',hasPlace:false};
let rom, state, socket, match, options, league, publicRooms=[];
const key='nsr.web.settings.v1';
const defaults=()=>{
  const pad={up:'dpup',down:'dpdown',left:'dpleft',right:'dpright',a:'a',b:'x',start:'start',select:'back'};
  return {
    screen:defaultScreen(),autoScreen:true,fullscreen:false,speed:125,smoothMotion:true,removeSlowdown:true,removeFlicker:true,volume:100,
    controls:[
      {source:'1',keyboard:{up:'Up',down:'Down',left:'Left',right:'Right',a:'Z',b:'X',start:'Return',select:'\\'},gamepad:{...pad}},
      {source:'2',keyboard:{up:'W',down:'S',left:'A',right:'D',a:'G',b:'H',start:'T',select:'Y'},gamepad:{...pad}}
    ],
    netplay:{name:'Player',team:0}
  };
};
try { options=JSON.parse(localStorage.getItem(key)); } catch {}
if (!options?.controls?.[1]?.keyboard || !options.netplay) options=defaults();
// Migrate the previous stepped default once. Keep explicit console timing.
if (!matchSpeeds.includes(options.speed)) {
  options.speed=matchSpeed(options);
  options.smoothMotion=true;
}
// Older profiles also saved the old 4:3 default on unrelated settings changes.
options.autoScreen ??= options.screen==='4:3';
function displayOptions() {
  if (options.autoScreen) options.screen=defaultScreen();
  return structuredClone(options);
}
function store(value) {
  options=structuredClone(value);
  if(!account.user)guestName=options.netplay.name;
  try { localStorage.setItem(key,JSON.stringify({...value,netplay:{...value.netplay,name:guestName}})); } catch {}
  return options;
}

function savedGame(data,slot='continue') {
  return new Promise((resolve,reject)=>{
    const db=indexedDB.open('nsr-local',1);
    let tx,expired=false;
    const timer=setTimeout(()=>{
      expired=true;
      reject(new Error('Storage busy.'));
      try { tx?.abort(); } catch {}
    },5000);
    const fail=error=>{
      clearTimeout(timer);
      expired=true;
      reject(error);
    };
    db.onupgradeneeded=()=>db.result.createObjectStore('game');
    db.onerror=()=>fail(db.error);
    db.onblocked=()=>fail(new Error('Storage busy.'));
    db.onsuccess=()=>{
      try {
        if (expired) return;
        tx=db.result.transaction('game',data?'readwrite':'readonly');
        const games=tx.objectStore('game');
        const req=data?games.put(data,slot):games.get(slot);
        tx.oncomplete=()=>{ clearTimeout(timer); resolve(req.result); };
        tx.onabort=()=>fail(tx.error);
      } catch (error) { fail(error); }
      finally { db.result.close(); }
    };
  });
}
let launcher,guestName=options.netplay.name;
const account=createAccount({
  rom:()=>rom,disk:savedGame,options:displayOptions,
  show(save){
    state=save;
    const changed=status.hasPlace!==!!save;
    status.hasPlace=!!save;
    if(changed && rom)emit('status',status);
  },
  notify:text=>launcher?.notify(text),
  identity(player,exit){
    if(exit)return launcher?.home();
    options.netplay.name=player?.name||guestName;
    launcher?.refresh();
  }
});
function checkpoint(){void account.checkpoint(player.checkpoint);}
setInterval(checkpoint,60000);
document.addEventListener('visibilitychange',()=>{if(document.hidden)checkpoint();});

// Keep a real file control in the page while the phone switches to Files.
const fileInput=document.createElement('input');
fileInput.type='file';
fileInput.hidden=true;
if (!mobileDevice(navigator)) fileInput.accept='.nes';
document.body.append(fileInput);
const picker=cartridgePicker(fileInput,text=>{
  const message=$('rom-msg');
  message.dataset.kind='pending';
  message.textContent=text;
},({payload,...result})=>{
  if (result.ok) {
    rom=payload;
    window.NSR_SQUAD.load(rom);
    status.rom='ready';
    player.prepareEngine().catch(()=>{});
    // Read the player's slot in parallel with cartridge insertion and the opening.
    void account.cartridge();
  }
  emit('rom-result',result);
});
window.addEventListener('dragover',e=>{
  e.preventDefault();
  if (!rom && !portrait.matches) emit('drop-hover',{active:true});
});
window.addEventListener('dragleave',e=>{ if (!e.relatedTarget) emit('drop-hover',{active:false}); });
window.addEventListener('drop',e=>{
  e.preventDefault();
  emit('drop-hover',{active:false});
  if (!rom && !portrait.matches) void picker.accept(e.dataTransfer.files[0]);
});
function bind({player:p,device,action,value}) {
  const old=options.controls[p][device][action];
  options.controls.forEach((control,i)=>{
    if (device!=='keyboard' && i!==p) return;
    for (const [name,v] of Object.entries(control[device])) if (v===value) control[device][name]=old;
  });
  options.controls[p][device][action]=value;
  return store(options);
}

function finish(reason) {
  if (!match) return;
  const score=reason==='Full time' ? player.finalScore() : null;
  player.stop();
  const slot=match.slot;
  match=null;
  emit('match',{phase:'ended',reason,slot,score});
}
function dispatch(m) {
  if (m.type==='connection'){
    player.connection(m);
    if(!match) {
      $('link-warning').hidden=!m.waiting;
      $('link-warning').textContent=m.self?'Reconnecting…':'Opponent reconnecting…';
    }
  }
  if (m.type==='room') emit('lobby-room',m.room);
  if (m.type==='latency') emit('lobby-ping',m);
  if (m.type==='closed') {
    $('link-warning').hidden=true;
    socket=null;
    finish(m.reason);
    emit('lobby-closed',m);
  }
  if (m.type==='start') {
    if (typeof m.host!=='boolean') return socket?.close('Room server updating. Refresh and try again.');
    match=m;
    emit('match',{phase:'playing',slot:m.slot});
    player.play(rom,displayOptions(),null,m,socket.send,(_,error,exit)=>{
      if (exit==='launcher') {
        socket?.close();
        socket=null;
        match=null;
        player.stop();
        emit('lobby-closed',{launcher:true});
      } else socket?.close(error);
    }).catch(error=>{
      socket?.close(error.message);
    });
  }
  if (['input','pause','paused','resume'].includes(m.type)) player.receive(m);
  if (m.type==='end') finish(m.reason);
}
async function enter(host,code,roomName,listed=false,extra={}) {
  if (!rom || socket) throw new Error('Choose a game and leave your current room first.');
  if(!extra.ticket)extra={...extra,pass:await account.pass('room')};
  if (!rom || socket) throw new Error('Another room is already open.');
  const {name,team}=options.netplay;
  socket=await connect(ROOMS,host,code,{name,team,plan:window.NSR_PLANS.preferred(team),roomName,listed,build:BUILD,speed:matchSpeed(options),...extra},dispatch);
  return {addresses:[]};
}

// Keep the public feed separate from the room socket. Stop all discovery
// traffic as soon as the player leaves Online, including during a match.
let stopDiscovery;
function discover(on) {
  stopDiscovery?.();
  if (!on) { publicRooms=[];league?.cancel();return; }
  const status=$('open-status'), live=$('rooms-h').querySelector('.live');
  const note=$('rooms-empty').querySelector('small');
  let people=[], bots=[], feed, retry, pulse, aiRetry, aiRequest, stopped=false;
  let delay=1000;
  const probes=new Map();
  // A directory socket may terminate in a different region from the
  // actual match. Time a small request to each visible room itself.
  async function measure(code,entry) {
    const request=entry.request=new AbortController();
    const timeout=setTimeout(()=>request.abort(),3500);
    const then=performance.now();
    let ms=null;
    try {
      const path='/ping/'+code.replace('-','')+'?build='+BUILD;
      const response=await fetch(ROOMS.replace(/^ws/,'http')+path,{signal:request.signal,cache:'no-store'});
      if (response.status===204) ms=Math.max(1,Math.round(performance.now()-then));
    } catch { /* A busy or unreachable room should never show a stale reading. */ }
    finally { clearTimeout(timeout); }
    if (stopped || probes.get(code)!==entry || entry.request!==request) return;
    entry.request=null;
    entry.next=performance.now()+(entry.first?1500:10000);
    entry.first=false;
    entry.ms=ms;
    const room=people.find(r=>r.roomCode===code);
    if (room) {
      room.pingMs=ms;
      emit('lobby-ping',{roomCode:code,ms});
    }
  }
  function checkVisible() {
    if (stopped || document.hidden || !probes.size) return;
    const clip=$('rooms').parentElement.getBoundingClientRect();
    let free=3;
    for (const entry of probes.values()) if (entry.request) --free;
    for (const card of document.querySelectorAll('.room-row.public-host')) {
      if (!free) break;
      const code=card.dataset.key, entry=probes.get(code);
      if (!entry || entry.request || entry.next>performance.now()) continue;
      const rect=card.getBoundingClientRect();
      if (rect.bottom<=Math.max(0,clip.top) || rect.top>=Math.min(innerHeight,clip.bottom)) continue;
      --free;
      measure(code,entry);
    }
  }
  const meter=setInterval(checkVisible,500);
  function visibility() {
    if (!document.hidden) return checkVisible();
    // A phone may resume on a different network after switching apps.
    for (const room of people) {
      const entry=probes.get(room.roomCode);
      entry.request?.abort();
      Object.assign(entry,{request:null,next:0,first:true,ms:null});
      if (room.pingMs==null) continue;
      room.pingMs=null;
      emit('lobby-ping',{roomCode:room.roomCode,ms:null});
    }
  }
  document.addEventListener('visibilitychange',visibility);
  function clearRemoved(active) {
    for (const [code,entry] of probes) if (!active.has(code)) {
      probes.delete(code);
      entry.request?.abort();
    }
  }
  function render() {
    publicRooms=people;
    if (!stopped) emit('lobby-rooms',[...people,...bots]);
  }
  function heading(text,waiting) {
    live.classList.toggle('connecting',waiting);
    live.lastChild.textContent=text;
    status.hidden=people.length>0;
    status.textContent=waiting?'Looking for players…':'No open rooms yet. Host one to play someone new.';
  }
  function watch() {
    if (stopped) return;
    const ws=feed=new WebSocket(ROOMS+'/browse/'+BUILD);
    let last=Date.now();
    pulse=setInterval(()=>{
      if (Date.now()-last>30000) ws.close();
      else if (ws.readyState===1) ws.send('ping');
    },12000);
    ws.onmessage=event=>{
      if (stopped || feed!==ws) return;
      last=Date.now();
      if (event.data==='pong') return;
      const list=JSON.parse(event.data);
      delay=1000;
      clearRemoved(new Set(list.map(room=>room.roomCode)));
      people=list.map(room=>{
        const code=room.roomCode;
        if (!probes.has(code)) probes.set(code,{next:0,first:true,ms:null});
        return {...room,compatible:true,players:1,phase:'lobby',listed:true,pingMs:probes.get(code).ms};
      });
      heading(people.length+' waiting',false);
      render();
      checkVisible();
    };
    ws.onclose=()=>{
      if (stopped || feed!==ws) return;
      clearInterval(pulse);
      clearRemoved(new Set());
      people=[];
      heading('Reconnecting',true);
      render();
      retry=setTimeout(watch,delay);
      delay=Math.min(15000,delay*2);
    };
  }
  async function rivals() {
    const request=aiRequest=new AbortController();
    const timer=setTimeout(()=>request.abort(),8000);
    try {
      const response=await fetch(ROOMS.replace(/^ws/,'http')+'/ai',{signal:request.signal});
      if (!response.ok) throw Error();
      bots=(await response.json()).map(bot=>({
        roomCode:'ai-'+bot.id,roomName:bot.name,hostName:bot.name,compatible:true,players:1,phase:'lobby',ai:bot
      }));
      render();
    } catch {
      if (!stopped) {
        note.textContent='AI captains unavailable. Retrying…';
        aiRetry=setTimeout(rivals,10000);
      }
    } finally { clearTimeout(timer); }
  }
  stopDiscovery=()=>{
    stopped=true;
    clearTimeout(retry);
    clearInterval(pulse);
    clearInterval(meter);
    document.removeEventListener('visibilitychange',visibility);
    clearRemoved(new Set());
    clearTimeout(aiRetry);
    aiRequest?.abort();
    feed?.close();
    stopDiscovery=null;
  };
  heading('Connecting',true);
  note.textContent='Finding AI captains…';
  rivals();
  watch();
}
async function invoke(cmd,a={}) {
  switch (cmd) {
    case 'status': return {...status};
    case 'get_settings': return displayOptions();
    case 'save_settings':
      if (a.settings.screen!==options.screen) a.settings.autoScreen=false;
      return structuredClone(store(a.settings));
    case 'reset_settings': return structuredClone(store({...defaults(),netplay:options.netplay}));
    case 'bind_control': return structuredClone(bind(a));
    case 'choose_rom': if (!rom) picker.choose(); return;
    case 'quit':
      if (window.__TAURI__) return location.replace('../index.html');
      rom=null;
      window.NSR_SQUAD.load(null);
      fileInput.value='';
      $('rom-msg').textContent='';
      $('tv').classList.remove('accepted');
      status.rom='missing';
      emit('status',status);
      return;
    case 'open_url':
      if (a.url==='https://ters.co') location.assign(a.url);
      return;
    case 'play':
      if (!rom) throw new Error('Choose a cartridge first.');
      await account.ready();
      if (a.resume && !state)throw new Error('No save available for this player.');
      return player.play(rom,displayOptions(),a.resume?state:null,null,null,async (data,error)=>{
        if (data) {
          try { await account.save(data); }
          catch { error='Your save is available in this tab only.'; }
        }
        emit('engine-exited',{online:false,code:0});
        emit('status',status);
        if (error) emit('rom-result',{ok:false,message:error});
      });
    case 'lobby_browse': return discover(a.on);
    case 'lobby_host': return enter(true,roomCode(),a.roomName,a.listed);
    case 'lobby_join': return enter(false,a.target);
    case 'lobby_leave':
      socket?.close();
      socket=null;
      return;
    default:
      if (cmd.startsWith('lobby_') && socket) return socket.send({type:cmd,...a});
      throw new Error('The room is no longer connected.');
  }
}

const padMenu=$('pad-menu');
async function loadLicenses() {
  const text=$('license-text');
  text.scrollTop=0;
  if (text.dataset.loaded) return;
  text.textContent='Loading licenses…';
  try {
    const response=await fetch('credits.txt');
    if (!response.ok) throw new Error('Missing licenses');
    text.textContent=await response.text();
    text.dataset.loaded='true';
  } catch { text.textContent='Could not load licenses. Go back and try again.'; }
}
padMenu.title='Use the gamepad to navigate menus. The game itself always accepts configured controls.';
let sony=false, menuOverride;
function updateMenu() {
  const enabled=menuOverride ?? sony;
  padMenu.setAttribute('aria-pressed',String(enabled));
  padMenu.textContent=enabled?'Pad menus on':'Pad menus off';
}
padMenu.onclick=()=>{
  menuOverride=padMenu.getAttribute('aria-pressed')!=='true';
  updateMenu();
};
// Expose the optional DualSense touchpad click to the same binding UI.
window.NSR_KEYS.BUTTONS.push('touchpad');
window.NSR_WEB={
  account,checkpoint,
  core:{invoke},event:{listen:(name,cb)=>handlers.set(name,cb)},
  pads,stick,matchSpeeds,
  saveSpeed(speed) { store({...options,speed,removeSlowdown:true}); },
  updatePads(connected) {
    const detected=isSony(connected[0]);
    if (detected===sony) return false;
    sony=detected;
    document.querySelector('#push-start small').textContent=sony?'Enter · × · Options · click':'Enter · Ⓐ · Start · click';
    updateMenu();
    return true;
  },
  get psNames(){return sony?psNames:null;},
  get psMarks(){return sony?psMarks:null;},
  get playing(){return portrait.matches || player.active() || league?.busy();},
  get arena(){return league;},
  setupArena(app){
    launcher=app;
    const warning=document.createElement('strong');
    warning.id='link-warning';warning.hidden=true;
    document.querySelector('.room-actions').prepend(warning);
    league=arena({
      ...app,account,options:displayOptions,rooms:()=>publicRooms,send:type=>invoke(type),
      highlights:player.highlights,watch:player.watch,
      join:async ({room,ticket,slot})=>{
        await enter(false,room,'',false,ticket?{ticket,slot}:{});
        if(!ticket)socket?.send({type:'lobby_ready',ready:true});
      },
      practice:done=>{
        const homeTeam=options.netplay.team,awayTeam=(homeTeam+1)%5;
        const rules={homeTeam,awayTeam,homePlan:window.NSR_PLANS.preferred(homeTeam),ground:0,speed:125,removeSlowdown:true};
        const ai={name:'Ren',style:'counter',level:'Normal',seat:'away',team:awayTeam};
        return player.play(rom,displayOptions(),null,{practice:true,ai,slot:0,rules},()=>{},
          (_,error,exit)=>done(exit==='practice-over'));
      },
      stopPractice:player.stop
    });
  },
  get padMenus(){return padMenu.getAttribute('aria-pressed')==='true';},
  loadLicenses
};
let resumeBrowse=false;
window.addEventListener('pagehide',()=>{
  resumeBrowse=!!stopDiscovery;
  stopDiscovery?.();
  socket?.close('Room closed.');
});
window.addEventListener('pageshow',e=>{
  if (e.persisted && resumeBrowse && !stopDiscovery) discover(true);
});
$('open-root').hidden=true;
$('mi-quit').dataset.help='Remove the cartridge from this tab. Your saved game stays on this device.';
const label=$('mi-quit').querySelector('.mi-label');
label.dataset.px='EJECT';
label.textContent='Eject';
$('mi-online').dataset.help='Join an open room, host a match or challenge an AI captain.';
document.querySelector('.privacy').lastChild.textContent='Your ROM stays on this device. Sign in to sync saves and play online.';
document.querySelector('.drop-lead').textContent='Use your own .nes file';
document.querySelector('.tag--lan').textContent='Players + AI';
document.querySelector('#rooms-h .sr').textContent='Open rooms';
document.querySelector('#rooms-h .live').setAttribute('aria-live','polite');
const openStatus=document.createElement('div');
openStatus.id='open-status';
$('rooms').before(openStatus);
$('rooms-empty').querySelector('b').textContent='AI captains';
$('name-note').textContent='Public rooms show your player and room names.';
$('join-h').textContent='Join by code';
$('join-target').placeholder='ABCD-2345';
$('run-h').textContent='Loading your game…';
$('ov-running').querySelector('p').textContent='Press Esc for pause and exit options.';
$('run-hide').hidden=true;
if (window.__TAURI__) {
  const back=document.createElement('button');
  back.className='btn btn--gold';
  back.textContent='Windows launcher';
  back.onclick=()=>location.replace('../index.html');
  document.querySelector('.tag--lan').replaceWith(back);
  $('mi-quit').dataset.help='Return to the Windows launcher and local network games.';
  label.dataset.px='RETURN';
  label.textContent='Return';
  try {
    rom=new Uint8Array(await window.__TAURI__.core.invoke('league_cartridge'));
    window.NSR_SQUAD.load(rom);
    status.rom='ready';
    player.prepareEngine().catch(()=>{});
    void account.cartridge();
  } catch {
    location.replace('../index.html');
  }
}
await import('./app.js');
