import assert from 'node:assert/strict';
import {controller,direction} from './controller.mjs';

for (const [i,expected] of [1,5,4,6,2,10,8,9].entries()) {
  const a=i*Math.PI/4;
  assert.equal(direction(Math.cos(a),Math.sin(a)),expected);
}
assert.equal(direction(.1,.1),0);
assert.equal(direction(.14,0,1),1);
assert.equal(direction(.08,0,1),0);
assert.equal(direction(1,.46,1),1);
assert.equal(direction(1,.52,1),5);
assert.equal(direction(1,.40,5),5);

function el(key) {
  const classes=new Set();
  return {dataset:{key},style:{},classes,
    classList:{remove:c=>classes.delete(c),add:c=>classes.add(c),toggle:(c,on)=>on?classes.add(c):classes.delete(c)},
    setPointerCapture(id){this.id=id;}};
}
const thumb=el(), marks=Array.from({length:8},()=>el());
const base={...el(),querySelector:()=>thumb,querySelectorAll:()=>marks,
  getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})};
const keys=['a','b','both','start','select'].map(el);
const root={hidden:true,querySelector:()=>base,querySelectorAll:()=>keys,closest:()=>null};
let playing=false,pauses=0;
const virtual=controller(root,()=>{if (playing) pauses++;return playing;});
const down=(currentTarget,pointerId,clientX=50,clientY=50)=>
  currentTarget.onpointerdown({currentTarget,pointerId,clientX,clientY,button:0,preventDefault(){}});
down(base,1,89,50);
assert.equal(virtual.read(),0);
virtual.show(true);
down(base,1,54,50);
assert.equal(virtual.read(),0);
base.onpointermove({pointerId:1,clientX:108,clientY:-4});
assert.equal(virtual.read(),9);
assert(marks[7].classes.has('lit'));
down(base,2,10,50);
assert.equal(base.id,1);
down(keys[0],3);
down(keys[1],4);
assert.equal(virtual.read(),201);
virtual.display(virtual.read());
assert(keys[2].classes.has('pressed'));
virtual.consumed();
keys[0].onpointerup({pointerId:3});
assert.equal(virtual.read(),73);
keys[1].onpointercancel({pointerId:4});
assert.equal(virtual.read(),9);
base.onlostpointercapture({pointerId:1});
assert.equal(virtual.read(),0);
assert.equal(thumb.style.transform,'translate3d(0%,0%,0)');
down(keys[2],5);
keys[2].onpointerup({pointerId:5});
assert.equal(virtual.read(),192);
virtual.consumed();
assert.equal(virtual.read(),0);
down(keys[3],6);
assert.equal(virtual.read(),16);
virtual.reset();
playing=true;
down(keys[3],7);
assert.equal(pauses,1);
assert.equal(virtual.read(),0);
down(base,8,20,50);
down(keys[0],9);
virtual.show(false);
assert.equal(virtual.read(),0);
assert(root.hidden);
virtual.show(true);
down(base,10,88,50);
base.onpointerup({pointerId:10,type:'pointerup'});
assert.equal(virtual.read(),1,'A fast flick survives until the game submits it');
virtual.consumed();
assert.equal(virtual.read(),0);
down(base,11,50,84);
base.onpointercancel({pointerId:11,type:'pointercancel'});
assert.equal(virtual.read(),0);
virtual.display(129,[.65,0]);
assert(marks[0].classes.has('lit') && keys[0].classes.has('pressed'));
virtual.reset();
assert(!marks[0].classes.has('lit') && !keys[0].classes.has('pressed'));
console.log('Virtual controls passed: directions, hysteresis, capture, multi-touch, taps, pause, visibility and feedback.');
