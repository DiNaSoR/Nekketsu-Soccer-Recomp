import assert from 'node:assert/strict';

const queries=[];
globalThis.matchMedia=query=>{
  const media={query,matches:false,addEventListener(type,fn){this[type]=fn;}};
  queries.push(media);
  return media;
};
const dialog={open:false,showModal(){this.open=true;},close(){this.open=false;}};
const button={hidden:true};
const html={async requestFullscreen(){document.fullscreenElement=this;await document.fullscreenchange();}};
globalThis.document={
  documentElement:html,fullscreenEnabled:true,fullscreenElement:null,
  getElementById:id=>id==='rotate-device'?dialog:button,
  addEventListener(type,fn){this[type]=fn;},
  async exitFullscreen(){this.fullscreenElement=null;await this.fullscreenchange();}
};
let allowed=true;
const locks=[];
globalThis.screen={orientation:{async lock(mode){
  locks.push(mode);
  if (!allowed) throw new Error('Unsupported');
}}};

const {defaultScreen,portrait,mobileDevice,guardGameZoom}=await import('./display.mjs');
const [,touch,phone]=queries;
assert.equal(defaultScreen(),'4:3');
phone.matches=true;
assert.equal(defaultScreen(),'wide');
phone.matches=false;
touch.matches=true;
assert.equal(defaultScreen(),'wide');
// Desktop touchscreens and phone-sized desktop windows must not get a pad.
assert(!mobileDevice({userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',maxTouchPoints:10}));
assert(!mobileDevice({userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X)',maxTouchPoints:0}));
assert(!mobileDevice({userAgent:'Mozilla/5.0 (X11; Linux x86_64)',maxTouchPoints:0}));
assert(mobileDevice({userAgentData:{mobile:true}}));
assert(mobileDevice({userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'}));
assert(mobileDevice({userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X)',maxTouchPoints:5}));
assert(mobileDevice({userAgent:'Mozilla/5.0 (Linux; Android 14) Mobile'}));
assert(mobileDevice({userAgent:'Mozilla/5.0 (Linux; Android 14)',maxTouchPoints:5}));
const listeners={};
guardGameZoom({addEventListener(type,fn,opts){
  assert(opts.capture && !opts.passive);
  listeners[type]=fn;
}}, {contains:target=>target==='stick' || target==='pitch'});
function prevented(type,target,count,cancelable=true) {
  let blocked=false;
  listeners[type]({target,touches:{length:count},cancelable,preventDefault(){blocked=true;}});
  return blocked;
}
for (const type of ['touchstart','touchmove','touchend']) {
  assert(prevented(type,'stick',1));
  assert(prevented(type,'pitch',0));
  assert(prevented(type,'gamebar',2));
  assert(!prevented(type,'resume',1));
  assert(!prevented(type,'stick',1,false));
}
for (const type of ['gesturestart','gesturechange','gestureend']) assert(prevented(type,'pitch',2));
console.log('Passed mobile-only pad detection, touch gesture prevention and menu taps.');
assert(!dialog.open);
portrait.matches=true;
portrait.change();
assert(dialog.open && !button.hidden);
let blocked=false;
dialog.oncancel({preventDefault(){blocked=true;}});
assert(blocked);
await button.onclick();
assert.deepEqual(locks,['landscape']);
assert.equal(document.fullscreenElement,html);
portrait.matches=false;
portrait.change();
assert(!dialog.open);
await document.exitFullscreen();

allowed=false;
const gameView={};
document.fullscreenElement=gameView;
await document.fullscreenchange();
assert.equal(document.fullscreenElement,gameView);
await document.exitFullscreen();
portrait.matches=true;
portrait.change();
await button.onclick();
assert.equal(document.fullscreenElement,null);
assert(dialog.open && button.hidden);
portrait.matches=false;
portrait.change();
assert(!dialog.open);
console.log('Passed widescreen defaults, portrait blocking and fullscreen lock fallback.');
