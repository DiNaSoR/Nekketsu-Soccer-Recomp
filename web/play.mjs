import {createEngine,captureGame,matchSpeed,matchSpeeds} from './engine.mjs';
import {BUILD} from './config.mjs';
import {Link} from './net.mjs';
import {Director,instant,showReel,closeReel,reelOpen} from './replay.mjs';
import {RivalMatch} from './rival.mjs';
import {pads,stick,readControls,edges,isSony,psMarks,MatchTap} from './pads.mjs';
import {controller} from './controller.mjs';
import {portrait,checkOrientation,mobileDevice,guardGameZoom} from './display.mjs';

const $ = id => document.getElementById(id);
const field = $('playfield'), canvas = $('game'), message = $('game-message');
const view = $('game-view');
const context = canvas.getContext('2d',{alpha:false});
const keys = new Set();
const newKeys = new Set(), released = new Set();
const interval = 1000 / 60.0988;
let game, audio, gain, nextSound, modulePromise,lastReel;
export function highlights(){return !!(game?.director||lastReel?.director)?.best;}
export function watch(){
  const g=game||lastReel;
  if(g)showReel(g.director,audio,g.muted?0:g.options.volume/100);
}
export function connection({self,waiting}){
  if(!game)return;
  game[self?'reconnecting':'missing']=waiting;
  const offline=game.reconnecting || game.missing;
  if(offline){
    message.textContent=game.reconnecting?'Reconnecting…':'Waiting for opponent to reconnect…';
    flushSound();
    clearInput();
  }else{
    game.last=game.due=performance.now();
    message.textContent='';
  }
}
const K = window.NSR_KEYS;
const mobile=mobileDevice(navigator);
const padToggle=$('toggle-pad');
const virtual=mobile ? controller($('virtual-pad'),()=>{
  if (!game || !inMatch(game)) return false;
  togglePause();
  return true;
}) : null;
let showPad=true;
function showController() {
  if (!virtual) return;
  virtual.show(!!window.NSR_WEB && field.open && !portrait.matches && showPad);
  padToggle.textContent=showPad?'Hide pad':'Show pad';
  padToggle.setAttribute('aria-expanded',String(showPad));
}
if (mobile) {
  guardGameZoom(field,$('play-surface'));
  padToggle.hidden=false;
  padToggle.onclick=()=>{
    showPad=!showPad;
    showController();
    canvas.focus();
  };
  window.addEventListener('resize',virtual.reset);
} else {
  $('virtual-pad').remove();
  padToggle.remove();
}

function unlock() {
  if (game && !field.open) return;
  try {
    if (!audio) {
      audio = new AudioContext({latencyHint:'interactive'});
      gain = audio.createGain();
      gain.connect(audio.destination);
    }
    if (audio.state==='suspended') audio.resume().catch(()=>{});
  } catch { /* Silent play is still possible. */ }
}

// A queued sound belongs to this timeline. Do not play it after a
// pause, reconnect or restart. Keep only a few completed native buffers.
const playingSources=new Set(), idleSound=[];
function flushSound(){
  for(const s of playingSources){s.stop();s.disconnect();}
  playingSources.clear();
  nextSound=0;
}
function sound(engine, count) {
  if (!audio || audio.state!=='running' || !count || !gain.gain.value) return;
  if (nextSound > audio.currentTime+0.09) return;
  const index=idleSound.findIndex(b=>b.length===count);
  const buffer=index<0 ? audio.createBuffer(1,count,48000) : idleSound.splice(index,1)[0];
  const samples = buffer.getChannelData(0), pcm = new Int16Array(engine.memory.buffer,engine.sound(),count);
  for (let i=0;i<count;i++) samples[i] = pcm[i]/32768;
  const source = audio.createBufferSource();
  source.buffer=buffer;
  source.connect(gain);
  // Start close to the picture. Give slower devices a little more room
  // when the sound queue has actually run dry during play.
  if (nextSound<audio.currentTime+0.003) nextSound=audio.currentTime+(nextSound ? 0.04 : 0.025);
  playingSources.add(source);
  source.onended=()=>{
    source.disconnect();
    playingSources.delete(source);
    if(idleSound.length<6)idleSound.push(buffer);
  };
  source.start(nextSound);
  nextSound+=buffer.duration;
}

function setVolume(g) {
  if (gain) gain.gain.value = g.muted || g.paused || portrait.matches ? 0 : g.options.volume/100;
  $('game-volume').textContent = g.muted ? 'Unmute' : 'Mute';
}
function expand() {
  if (document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  // Dialog elements can't enter fullscreen. Use the container with all controls.
  else if (view.requestFullscreen) view.requestFullscreen().catch(()=>{
    $('expand').title='Select Full screen during play to try again.';
  });
  canvas.focus();
}
$('expand').hidden = !document.fullscreenEnabled;
$('expand').onclick = expand;
document.addEventListener('fullscreenchange',()=>{
  $('expand').textContent = document.fullscreenElement ? 'Window' : 'Full screen';
  if (document.fullscreenElement===view && !game) document.exitFullscreen().catch(()=>{});
  if (game && field.open && !game.paused) canvas.focus();
});
$('game-volume').onclick=()=>{
  if (!game) return;
  game.muted=!game.muted;
  setVolume(game);
  canvas.focus();
};

const pauseScreen=$('pause-screen'), resume=$('resume-game');
const pauseChoices=()=>Array.from($('pause-actions').querySelectorAll('button:not([hidden]):not(:disabled)'));
function focusPause(step) {
  const choices=pauseChoices();
  const current=choices.indexOf(document.activeElement);
  choices[(Math.max(0,current)+step+choices.length)%choices.length]?.focus();
}
function updatePause(g) {
  const pause=g.link?.pause;
  resume.disabled=!!pause && (!pause.ready || g.link.pending);
  $('pause-info').textContent=!pause?'Your game is paused.':
    !pause.ready?'Waiting for both players…':
    (pause.by==='home'?'Home':'Away')+' paused the match for both players.';
  if (!resume.disabled && !pauseChoices().includes(document.activeElement)) resume.focus();
}
function setPause(g,paused) {
  g.paused=paused;
  pauseScreen.hidden=!paused;
  for (const child of view.children) if (child!==pauseScreen) child.inert=paused;
  clearInput();
  g.blockButtons=true;
  g.due=g.last=performance.now();
  flushSound();
  setVolume(g);
  if (!paused) { closeReel();canvas.focus(); return; }
  if (!g.link) window.NSR_WEB?.checkpoint();
  $('pause-reel').hidden=!highlights();
  message.textContent='';
  $('back-lobby').hidden=!g.link || !!g.link.start.practice;
  $('back-launcher').textContent=!g.link?'Save and exit to launcher':
    g.link.start.host?'Close room and exit to launcher':'Leave room and exit to launcher';
  $('zoom-scale').textContent=g.zoom?'70%':'100%';
  $('game-speed').hidden=!!g.link;
  $('speed-value').textContent=g.speed+'%';
  updatePause(g);
}
function togglePause() {
  const g=game;
  if (!g?.engine || g.finishing) return;
  if (!g.link || g.link.start.ai) return setPause(g,!g.paused);
  try {
    g.link.togglePause();
    if (g.paused) updatePause(g);
    else message.textContent='Pausing match…';
  } catch { leave(); }
}
// Keep pumping the room protocol until both engines reach the agreed frame.
// Never resume an existing pause just because the screen turned.
function pauseIfUpright() {
  if (portrait.matches && game?.engine && !game.paused && !game.link?.pause && !game.link?.pending) togglePause();
}
portrait.addEventListener('change',()=>{
  clearInput();
  if (!game || !field.open) return;
  game.previous=null;
  showController();
  setVolume(game);
  if (portrait.matches) pauseIfUpright();
  else if (game.paused) updatePause(game);
  else canvas.focus();
});
function toggleZoom() {
  const g=game;
  if (!g?.engine) return;
  g.zoom=!g.zoom;
  g.engine.zoom(g.zoom);
  $('zoom-scale').textContent=g.zoom?'70%':'100%';
  try { localStorage.setItem('nsr.camera.zoom',g.zoom?'70':'100'); } catch {}
  if (g.link?.correcting==null) draw(g);
}
$('return-game').onclick=resume.onclick=togglePause;
$('pause-reel').onclick=watch;
$('back-lobby').onclick=()=>leave();
$('back-launcher').onclick=()=>{
  if (game?.link) game.done(null,null,'launcher');
  else leave();
};
$('game-zoom').onclick=toggleZoom;
$('game-speed').onclick=()=>{
  const g=game;
  if (!g?.paused || g.link) return;
  g.speed=matchSpeeds[(matchSpeeds.indexOf(g.speed)+1)%matchSpeeds.length];
  g.engine.speed(g.speed);
  g.options.removeSlowdown=true;
  window.NSR_WEB.saveSpeed(g.speed);
  $('speed-value').textContent=g.speed+'%';
};
field.oncancel=e=>{e.preventDefault();togglePause();};

function inMatch(g) { return !!g.link || !!g.engine?.inMatch(); }
function hints(g,pad,playing=inMatch(g)) {
  const sony=isSony(pad);
  const sig=(playing?4:0)|(sony?2:0)|(pad?1:0);
  if (sig===g.hints) return;
  g.hints=sig;
  const {keyboard:k,gamepad:p}=g.options.controls[0];
  const label=key=>sony?(psMarks[p[key]] || K.padLabel(p[key])):pad?K.padLabel(p[key]):K.keyLabel(k[key]);
  const action=playing?'Pause':'Start';
  $('instructions').textContent=label('a')+' Pass   ·   '+label('b')+' Shoot   ·   '+label('start')+' '+action+'   ·   '+(pad?'R3':'F4')+' Camera';
  $('pause-hint').textContent=sony?'Stick / D-pad to move   ·   × Choose   ·   ○ Resume':
    pad?'D-pad to move   ·   A Choose   ·   B Resume':'↑ ↓ Move   ·   Enter Choose   ·   Esc Resume';
  if (virtual) field.querySelector('[data-key=start]').textContent=action;
}

// Poll the pad while the clock is stopped. Only new presses can act on a menu.
function input(g) {
  if (portrait.matches) return [0,0];
  const connected=pads();
  const playing=inMatch(g);
  hints(g,connected[0],playing);
  const result=[0,0], actions=[];
  const touch=virtual?.read() ?? 0;
  for (let i=0;i<(g.link?1:2);i++) {
    const c=g.options.controls[i];
    const pad=i && c.source!=='2'?null:connected[i];
    const held=K.padHeld(pad);
    const analog=g.stick[i]=stick(pad,!!g.stick[i]);
    if (held.includes('start') || held.includes(c.gamepad.start)) actions.push('start');
    if (held.includes('a')) actions.push('choose');
    if (held.includes('b')) actions.push('back');
    if (analog&8 || held.includes('dpup')) actions.push('up');
    if (analog&4 || held.includes('dpdown')) actions.push('down');
    const bound=g.bound[i];
    if (held.includes('rightstick') && !bound.includes('rightstick')) actions.push('camera');
    if (held.includes('leftstick') && !bound.includes('leftstick')) actions.push('zoom');
    if (isSony(pad) && held.includes('touchpad') && !bound.includes('touchpad')) actions.push('menu');
    result[i]=readControls(c,keys,held,analog,i?0:touch);
  }
  const pressed=edges(g.previous ?? actions,actions);
  g.previous=actions;
  if (g.paused) {
    if (pressed.includes('start') || pressed.includes('back') || pressed.includes('menu')) togglePause();
    else if (pressed.includes('up')) focusPause(-1);
    else if (pressed.includes('down')) focusPause(1);
    else if (pressed.includes('choose') && pauseChoices().includes(document.activeElement)) document.activeElement.click();
    return [0,0];
  }
  if (pressed.includes('camera')) g.engine.camera();
  if (pressed.includes('zoom')) toggleZoom();
  virtual?.display(result[0],connected[0]?.axes);
  if (pressed.includes('menu') || (playing && pressed.includes('start'))) togglePause();
  if (playing) { result[0]&=~16; result[1]&=~16; }
  if (g.blockButtons) {
    if (!actions.some(a=>['start','choose','back','menu'].includes(a))) g.blockButtons=false;
    else return [0,0];
  }
  for (let i=0;i<(g.link?1:2);i++) {
    if (playing && !g.paused) {
      const steady=(g.link?.start.rules ?? g.options).removeSlowdown;
      result[i]=g.taps[i].sample(result[i],steady===false ? 5 : 3);
    } else g.taps[i].clear();
  }
  return result;
}
function clearInput() {
  keys.clear();
  newKeys.clear();
  released.clear();
  game?.taps.forEach(tap=>tap.clear());
  virtual?.reset();
}
function consumed() {
  virtual?.consumed();
  for (const key of released) keys.delete(key);
  released.clear();
  newKeys.clear();
}
window.addEventListener('blur',clearInput);
document.addEventListener('visibilitychange',clearInput);
for (const event of ['keydown','keyup']) {
  window.addEventListener(event,e=>{
    if(reelOpen())return;
    if (portrait.matches) {
      e.stopImmediatePropagation();
      return;
    }
    if (event==='keydown' && !e.repeat && audio?.state!=='running') unlock();
    if (!game || !field.open) return;
    e.stopImmediatePropagation();
    if (e.metaKey || e.ctrlKey || e.altKey || e.key==='Tab') return;
    e.preventDefault();
    if (event==='keyup') {
      const name=K.sdlName(e.code);
      // A short press between frames must reach at least one input sample.
      if (newKeys.has(name)) released.add(name);
      else keys.delete(name);
      return;
    }
    if (e.repeat) return;
    if (e.key==='Escape') return togglePause();
    if (game.paused) {
      if (['ArrowUp','ArrowLeft'].includes(e.key)) focusPause(-1);
      if (['ArrowDown','ArrowRight'].includes(e.key)) focusPause(1);
      if (['Enter',' '].includes(e.key) && pauseChoices().includes(e.target)) e.target.click();
      return;
    }
    if (e.target.tagName==='BUTTON' && ['Enter',' '].includes(e.key)) return e.target.click();
    const name=K.sdlName(e.code);
    const start=game.options.controls.some((c,i)=>(!i || !game.link) && c.source==='1' && c.keyboard.start===name);
    if ((e.key==='Enter' || start) && inMatch(game)) return togglePause();
    if (e.key==='F4') return game.engine?.camera();
    if (e.key==='F11') return expand();
    released.delete(name);
    newKeys.add(name);
    keys.add(name);
  },true);
}
window.addEventListener('pointerdown',()=>{if(audio?.state!=='running')unlock();},true);
function draw(g) {
  const ptr=g.engine.draw(), buffer=g.engine.memory.buffer;
  const w=g.engine.renderWidth(), h=g.engine.renderHeight();
  if (buffer!==g.buffer || canvas.width!==w || canvas.height!==h || !g.image) {
    canvas.width=w;
    canvas.height=h;
    canvas.style.setProperty('--aspect',w===512 && h===288 ? 16/9 : g.aspect);
    g.buffer=buffer;
    g.image=new ImageData(new Uint8ClampedArray(buffer,ptr,canvas.width*canvas.height*4),canvas.width,canvas.height);
  }
  context.putImageData(g.image,0,0);
  instant(g.director);
}
function tick(g,now) {
  if (g!==game || g.finishing) return;
  try {
    if (document.hidden && !g.link) g.due=now+interval;
    if (now-g.due>95) g.due=now;
    let [local,second]=reelOpen()?[0,0]:input(g);
    if (g!==game || g.finishing) return;
    if (g.paused || g.reconnecting || g.missing) {
      g.due=now;
      g.raf=requestAnimationFrame(g.tick);
      return;
    }
    const started=performance.now();
    // Reserve time for the live step, compositing and user events. A
    // correction can span animation frames without showing a partial rewind.
    const deadline=started+interval*.60;
    let drew=false;
    for (let i=0; i<4 && g.due<=now+1; i++) {
      const before=g.link?.next;
      const skipPicture=i<3 && g.due+interval<=now+1 && performance.now()<deadline;
      const n=g.link ? g.link.advance(g.engine,local,skipPicture,deadline) : g.engine.step(local,second,skipPicture);
      if (n!==null && (!g.link || g.link.start.ai)) {
        const shot=g.director.sample(g.engine,g.number++,n);
        if(shot)g.director.commit(shot);
      }
      // During a network stall the next scheduled input can already be
      // queued. Hold any newer taps until they have actually been sent.
      const submitted=g.link ? g.link.next-before : 1;
      if (submitted) {
        consumed();
        for (const tap of g.taps) tap.sent(submitted);
      }
      // A write can start a reconnect synchronously inside advance().
      // Keep its notice visible and its audio queue empty until restore.
      if (g.reconnecting || g.missing) { drew=false; break; }
      if (n===null) {
        if (g.link.pause?.parked) { drew=true; setPause(g,true); break; }
        if (g.link.correcting!=null) { drew=false; break; }
        // Waiting for packets is not time the game must fast-forward on
        // return. Retain one frame of catch-up for the slower peer.
        g.due=Math.max(g.due,now-interval);
        if (now-g.last>420 && !message.textContent) message.textContent='Waiting for the other player…';
        if (now-g.last>34000) return leave();
        break;
      }
      g.last=now;
      if (message.textContent) message.textContent='';
      sound(g.engine,n);
      drew=true;
      g.due+=interval;
      if (g.link?.over) return leave(true);
      // Yield to rendering and new input after an expensive correction.
      if (!skipPicture && performance.now()-started>interval-2) break;
      // Refresh a consumed tap before the next actual frame, including
      // releases and a different direction on high refresh rate displays.
      if(submitted && i<3 && g.due<=now+1) {
        [local,second]=input(g);
        if (g!==game || g.finishing) return;
        if(g.paused || g.missing || g.reconnecting) break;
      }
    }
    if (drew) draw(g);
    g.raf=requestAnimationFrame(g.tick);
  } catch (err) {
    console.error(err);
    leave(false,'Game interrupted. Please try again.');
  }
}

export function checkpoint(){
  const g=game;
  return g?.engine && !g.finishing && !g.link ? captureGame(g.engine,g.speed) : null;
}
function leave(full=false,error='') {
  const g=game;
  if (!g || g.finishing) return;
  g.finishing=true;
  if (g.link) {
    if(g.link.start.practice)return g.done(null,error,full?'practice-over':'launcher');
    try {
      const stats=full && !g.link.start.ranked ? [0,1].map(i=>{
        const v=g.engine.duelStats(i);
        return [v&255,v>>>8&255,v>>>16&255];
      }) : undefined;
      g.link.send({type:'stop',full,score:finalScore(),stats,...g.link.report});
    } catch {}
    g.timeout=setTimeout(()=>g.done(null,error || 'The room stopped responding.'),g.link.start.ranked?30000:5000);
    message.textContent=error || 'Returning to the room…';
    return;
  }
  let state=null;
  if (g.engine && !error) {
    try {
      state=captureGame(g.engine,g.speed);
    } catch { error='Could not save your game.'; }
  }
  stop();
  g.done(state,error);
}
export function receive(msg) {
  const g=game;
  if (!g?.link || g.finishing || (msg.epoch!=null && msg.epoch!==g.link.start.epoch)) return;
  try { g.link.receive(msg); }
  catch (error) {
    console.error(error);
    return leave(false,'Room inputs fell out of sync. Please rejoin.');
  }
  if (msg.type==='paused' && g.paused) updatePause(g);
  if (msg.type==='resume' && g.paused) {
    setPause(g,false);
    pauseIfUpright();
  }
}
export function finalScore() {
  const score=game?.link?.score;
  return Number.isInteger(score) && score>=0 && score<10000 ? [Math.floor(score/100),score%100] : null;
}
export function stop() {
  if (!game) return;
  clearTimeout(game.timeout);
  clearTimeout(game.openTimer);
  cancelAnimationFrame(game.raf);
  closeReel();
  if(!game.link?.start.practice)lastReel={director:game.director,options:game.options,muted:game.muted};
  $('instant').hidden=true;
  $('end-training').hidden=true;
  game=null;
  virtual?.show(false);
  pauseScreen.hidden=true;
  for (const child of view.children) child.inert=false;
  clearInput();
  flushSound();
  if (gain) gain.gain.value=0;
  if (document.fullscreenElement===view) document.exitFullscreen().catch(()=>{});
  if (field.open) field.close();
  window.NSR_AUDIO.away(false);
}
export function active() { return !!game; }

export function prepareEngine(){
  // Compile while the local cartridge is ready and the player is choosing a
  // mode. A bad response or interrupted download must remain retryable.
  return modulePromise ||= fetch('game.wasm?build='+BUILD).then(r=>{
    if (!r.ok) throw new Error('Could not download the game engine.');
    if(WebAssembly.compileStreaming && r.headers.get('content-type')?.split(';')[0]==='application/wasm')
      return WebAssembly.compileStreaming(r);
    return r.arrayBuffer().then(bytes=>WebAssembly.compile(bytes));
  }).catch(err=>{modulePromise=null;throw err;});
}
export async function play(rom,options,state,match,send,done) {
  if (game) throw new Error('A game is already running.');
  const link=match?.ai ? new RivalMatch(match,send) : match ? new Link(match,send) : null;
  const g=game={options,done,link,muted:false,stick:[0,0],blockButtons:true,zoom:true,director:new Director(),number:0};
  if(link && !match.ai)link.director=g.director;
  if(!match?.practice)lastReel=null;
  g.speed=matchSpeed(match?.rules ?? options);
  g.taps=[new MatchTap(),new MatchTap()];
  g.bound=options.controls.map(c=>Object.values(c.gamepad));
  try { g.zoom=localStorage.getItem('nsr.camera.zoom')!=='100'; } catch {}
  const open=()=>{
    if (game!==g || g.finishing) return;
    $('end-training').hidden=!match?.practice;
    $('end-training').onclick=()=>g.done(null,null,'launcher');
    $('side').textContent=match?.practice ? 'Searching · AI warm-up' : match?.ai ? 'vs '+match.ai.name+' · AI '+match.ai.level :
      match ? (match.slot===0?'Home':'Away')+' · '+g.speed+'%' : 'Local';
    hints(g,pads()[0]);
    message.textContent='Starting…';
    canvas.width=1;
    field.showModal();
    showController();
    if (portrait.matches) checkOrientation();
    else canvas.focus();
    if (options.fullscreen && document.fullscreenEnabled && !document.fullscreenElement && !portrait.matches) expand();
    window.NSR_AUDIO.away(true);
    setVolume(g);
  };
  try {
    // Leave the launcher's VS animation on screen during the fast-forward to kick-off.
    if (!match) open();
    // Key the engine cache by the same build the room compares for both seats.
    g.engine=await createEngine(await prepareEngine(),rom,options,match,state);
    if (g!==game || g.finishing) return;
    const run=()=>{
      if (match) open();
      g.engine.zoom(g.zoom);
      canvas.width=g.engine.width();
      canvas.height=canvas.width===240 ? 224 : 240;
      g.aspect=options.screen==='wide' ? 16/9 : canvas.width===240 ? 4/3 : canvas.width/240;
      canvas.style.setProperty('--aspect',g.aspect);
      g.last=g.due=performance.now();
      nextSound=0;
      pauseIfUpright();
      g.tick=t=>tick(g,t);
      g.raf=requestAnimationFrame(g.tick);
    };
    if (match && !match.practice) g.openTimer=setTimeout(run,1800);
    else run();
  } catch (err) {
    if (g===game) stop();
    throw err;
  }
}
