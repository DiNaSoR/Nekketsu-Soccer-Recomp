// Use the browser's standard layout for both USB and Bluetooth. Some Windows
// browsers also expose a raw HID layout with a hat axis instead of d-pad keys.
export const isSony = pad => !!pad && /dualsense|playstation 5|ps5|054c.*(?:0ce6|0df2)|^wireless controller\s*$/i.test(pad.id);
export const psNames = {
  a:'Cross', b:'Circle', x:'Square', y:'Triangle', leftshoulder:'L1', rightshoulder:'R1',
  'lefttrigger+':'L2', 'righttrigger+':'R2', leftstick:'L3', rightstick:'R3',
  start:'Options',back:'Create',guide:'PS',touchpad:'Touchpad',
};
export const psMarks = {...psNames,a:'×',b:'○',x:'□',y:'△',start:'OPTIONS',back:'CREATE'};
const button = value=>({value,pressed:value>0.5});
export function normalize(pad) {
  if (pad.mapping==='standard' || !isSony(pad) || pad.axes.length<10 || pad.buttons.length<14) return pad;
  const a=pad.axes, b=pad.buttons;
  const hat=Math.round((a[9]+1)*3.5);
  const buttons=[b[1],b[2],b[0],b[3],b[4],b[5],button((a[3]+1)/2),button((a[4]+1)/2),b[8],b[9],b[10],b[11],
    ...[[7,0,1],[3,4,5],[5,6,7],[1,2,3]].map(dir=>button(+dir.includes(hat))),b[12],b[13]];
  return {id:pad.id,index:pad.index,connected:true,mapping:'standard',buttons,axes:[a[0],a[1],a[2],a[5]]};
}
export function pads() {
  const all=Array.from(navigator.getGamepads?.() || []).filter(p=>p?.connected).map(normalize);
  return all.sort((a,b)=>Number(isSony(b))-Number(isSony(a)));
}

// Convert the left stick's full circle to the eight directions the cartridge
// understands. Hysteresis near neutral filters drift and release jitter.
export function stick(pad, wasMoving=false) {
  if (!pad) return 0;
  const [x=0,y=0]=pad.axes;
  if (Math.hypot(x,y)<(wasMoving?0.25:0.36)) return 0;
  return [1,5,4,6,2,10,8,9][Math.round(Math.atan2(y,x)*4/Math.PI) & 7];
}
export const bits = {a:128,b:64,select:32,start:16,up:8,down:4,left:2,right:1};

// Pass and shoot are sampled by the game just once per movement update.
// Count submitted frames, not screen refreshes. Never extend a direction or
// combine a released action with a later, distinct press.
export class MatchTap {
  constructor() { this.clear(); }
  clear() { this.previous=this.action=this.left=0; }
  sample(mask,frames) {
    const down=mask & (bits.a|bits.b);
    if (down & ~this.previous) {
      this.action=down;
      this.left=frames;
    }
    this.previous=down;
    return this.left ? mask|this.action : mask;
  }
  sent(count) { this.left=Math.max(0,this.left-count); }
}
const bindings=Object.entries(bits);
const directions=bindings.filter(([,bit])=>bit<16);
export function readControls(control, keys, held, analog, touch=0) {
  const {source,keyboard,gamepad}=control;
  if (source==='0') return 0;
  let mask=touch;
  for (const [key,bit] of bindings) {
    if ((source==='1' && keys.has(keyboard[key])) || held.includes(gamepad[key])) mask|=bit;
  }
  // Physical direction keys win over the stick. Respect custom axis bindings.
  if (!(mask&15)) for (const [key,bit] of directions) {
    if (gamepad[key]==='dp'+key) mask|=analog&bit;
  }
  if ((mask&3)===3) mask&=~3;
  if ((mask&12)===12) mask&=~12;
  return mask;
}

// Keep a held Options, Cross or stick from immediately acting in the next menu.
export function edges(previous, current) {
  return current.filter(v=>!previous.includes(v));
}
