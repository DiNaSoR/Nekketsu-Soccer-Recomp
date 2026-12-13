import {bits} from './pads.mjs';

const compass=[1,5,4,6,2,10,8,9];
const buttons={a:bits.a,b:bits.b,both:bits.a|bits.b,start:bits.start,select:bits.select};

// Read continuous travel, then quantize only the input sent to the NES. A small
// overlap between adjacent sectors avoids diagonal chatter during long runs.
export function direction(x,y,previous=0) {
  const radius=Math.hypot(x,y);
  if (radius < (previous ? .115 : .19)) return 0;
  const old=compass.indexOf(previous);
  if (old!==-1) {
    const angle=old*Math.PI/4;
    if ((x*Math.cos(angle)+y*Math.sin(angle))/radius > Math.cos(Math.PI*.15)) return previous;
  }
  return compass[Math.round(Math.atan2(y,x)*4/Math.PI)&7];
}

export function controller(root, pauseMatch) {
  const base=root.querySelector('.pad-stick');
  const thumb=base.querySelector('.stick-thumb');
  const marks=Array.from(base.querySelectorAll('i'));
  const keys=Array.from(root.querySelectorAll('[data-key]'));
  const held=new Map();
  let drag=null, pending=0, dir=0, flick=0, lit=-1, lastKeys=0;
  let lastX=0,lastY=0;

  function position(x,y,mask) {
    const scale=49/Math.max(1,Math.hypot(x,y));
    const index=compass.indexOf(mask);
    if (lit!==index) {
      marks[lit]?.classList.remove('lit');
      marks[index]?.classList.add('lit');
      lit=index;
    }
    if (lastX===x && lastY===y) return;
    lastX=x; lastY=y;
    base.classList.toggle('moving',!!(x||y));
    thumb.style.transform='translate3d('+x*scale+'%,'+y*scale+'%,0)';
  }
  function move(e) {
    if (drag?.id!==e.pointerId) return;
    const x=(e.clientX-drag.x)/drag.radius, y=(e.clientY-drag.y)/drag.radius;
    dir=direction(x,y,dir);
    flick=dir;
    position(x,y,dir);
  }
  function release(e) {
    if (drag?.id===e.pointerId) {
      drag=null;
      // Preserve a deliberate thumb flick between samples. A cancellation
      // or lost capture must never inject motion after the gesture ends.
      if(e.type!=='pointerup')flick=0;
      dir=0;
      position(0,0,0);
    }
    held.delete(e.pointerId);
  }
  function reset() {
    drag=null;
    held.clear();
    pending=flick=dir=0;
    position(0,0,0);
    display(0);
  }
  function start(e) {
    if (e.button!==0 || root.hidden || root.closest('[inert]')) return;
    e.preventDefault();
    if (e.currentTarget===base) {
      if (drag) return;
      const r=base.getBoundingClientRect();
      const x=r.left+r.width/2, y=r.top+r.height/2, radius=r.width*.27;
      // A thumb landing near centre can rest slightly off-axis. An outer tap
      // moves straight away, with no need to grab the cap precisely.
      const centre=Math.hypot(e.clientX-x,e.clientY-y)<radius*.42;
      drag={id:e.pointerId,x:centre?e.clientX:x,y:centre?e.clientY:y,radius};
      move(e);
    } else {
      const key=e.currentTarget.dataset.key;
      if (key==='start' && pauseMatch()) return;
      const mask=buttons[key];
      held.set(e.pointerId,mask);
      pending|=mask;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  for (const target of [base,...keys]) {
    target.onpointerdown=start;
    target.onpointerup=target.onlostpointercapture=release;
    target.onpointercancel=e=>{
      const mask=held.get(e.pointerId);
      release(e);
      if (mask) pending&=~mask;
    };
    if (target!==base) target.onclick=e=>{
      // Assistive technology and keyboard activation have no pointerdown.
      if (e.detail || e.pointerType || root.hidden || root.closest('[inert]')) return;
      const key=target.dataset.key;
      if (key!=='start' || !pauseMatch()) pending|=buttons[key];
    };
  }
  base.onpointermove=move;
  root.oncontextmenu=e=>e.preventDefault();
  function read() {
    let mask=(dir || flick)|pending;
    for (const value of held.values()) mask|=value;
    return mask;
  }
  function display(mask,axes) {
    if (root.hidden) return;
    if (!drag) {
      const d=mask&15;
      let x=Number(!!(d&1))-Number(!!(d&2)), y=Number(!!(d&4))-Number(!!(d&8));
      if (axes && d && direction(axes[0],axes[1],d)===d) [x,y]=axes;
      position(x,y,d);
    }
    if (lastKeys===mask) return;
    lastKeys=mask;
    for (const key of keys) {
      const bit=buttons[key.dataset.key];
      key.classList.toggle('pressed',(mask&bit)===bit);
    }
  }
  return {
    read,display,reset,
    // Keep quick taps until a frame actually runs, even at high refresh rates.
    consumed(){pending=flick=0;},
    show(visible) { reset(); root.hidden=!visible; }
  };
}
