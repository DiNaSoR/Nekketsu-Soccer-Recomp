// A controller for one seat. Its only observation is a delayed, quantized
// picture from its own camera. It receives no engine, human inputs or RNG state.
const levels={
  Easy:   {reaction:22,think:12,aim:17,lead:3,miss:.28},
  Normal: {reaction:15,think:8, aim:9, lead:7,miss:.14},
  Hard:   {reaction:10,think:6, aim:5, lead:11,miss:.06}
};
const PASS=128, SHOOT=64, JUMP=192;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
function direction(dx,dy) {
  const x=Math.abs(dx),y=Math.abs(dy);
  return (x>6 && x>y*.41 ? dx>0?1:2 : 0) | (y>6 && y>x*.41 ? dy>0?4:8 : 0);
}

export class Rival {
  constructor(side,profile,random=Math.random) {
    this.side=side;
    this.sign=side?-1:1;
    this.tuning=levels[profile.level] ?? levels.Normal;
    this.style=profile.style;
    this.random=random;
    this.queue=[];
    this.frame=this.next=this.move=this.action=this.released=this.cooldown=0;
    this.lane=0;
    this.laneUntil=this.still=0;
    this.wingBias=0;
    this.lastDefence=-100;
    this.breakUntil=this.feintUntil=0;
  }
  tick(picture) {
    const f=++this.frame;
    if (picture) this.queue.push({at:f+this.tuning.reaction,view:picture});
    let sample;
    while (this.queue[0]?.at<=f) sample=this.queue.shift();
    if (sample && f>=this.next) {
      this.next=f+this.tuning.think+Math.floor(this.random()*5);
      this.decide(sample.view);
    }
    if (f>this.next+18) this.move=0;
    return this.move | (f<this.released ? this.action : 0);
  }
  press(button) {
    if (this.frame<this.cooldown) return;
    this.action=button;
    this.released=this.frame+5+Math.floor(this.random()*5);
    this.cooldown=this.released+11+Math.floor(this.random()*14);
  }
  decide(view) {
    const players=[];
    let self,ball;
    for(let i=0;i<view.length;i+=4) {
      const type=view[i];
      if(type<0) continue;
      const p={x:view[i+1],y:view[i+2],z:view[i+3],type};
      if(type===3) self=p;
      else if(type===2 || type===4) ball=p;
      else players.push(p);
    }
    if(!self || !ball) { this.move=0; this.last=null; return; }
    const f=this.frame, s=this.sign, skill=this.tuning, rand=this.random;
    const prev=this.last;
    this.last={...ball,f,selfX:self.x};
    const edge=ball.type===4;
    const elapsed=prev ? f-prev.f : 1;
    const track=prev && !edge && prev.type===2 && elapsed<32 && dist(prev,ball)<115;
    const vx=track?clamp((ball.x-prev.x)/elapsed,-4,4):0;
    const vy=track?clamp((ball.y-prev.y)/elapsed,-3,3):0;
    this.still=track && dist(prev,ball)<5 ? this.still+elapsed : 0;
    const err=()=>skill.aim*(rand()*2-1);
    const distance=dist(self,ball);
    const inReach=!edge && distance<22 && ball.z<15;
    const attacking=this.style==='press', passer=this.style==='pass';
    const counter=this.style==='counter';
    const goal=s>0?887:137, toGoal=(goal-self.x)*s;
    const mates=players.filter(p=>p.type===this.side);
    const rivals=players.filter(p=>p.type!==this.side);
    const carrier=players.find(p=>!edge && ball.z<14 && dist(p,ball)<18);
    const threat=rivals.find(p=>(p.x-self.x)*s>-10 && (p.x-self.x)*s<72 && Math.abs(p.y-self.y)<36);
    // Learn which wing the other team keeps using from runs we actually saw.
    // A turnover opens a short opportunity to sprint beyond their back line.
    if(carrier && carrier.type!==this.side) {
      this.wingBias=this.wingBias*.92+.08*clamp(ball.y-244,-82,82);
      this.lastDefence=f;
    } else if(carrier || inReach) {
      if(f-this.lastDefence<50) this.breakUntil=f+95;
      this.lastDefence=-100;
    }
    const onBreak=counter && f<this.breakUntil;
    // Commit to a run or a lane for a while, instead of jittering every tick.
    if(f>=this.laneUntil) {
      this.lane=(rand()<.5?-1:1)*(28+rand()*48);
      if(onBreak && Math.abs(this.wingBias)>18) this.lane=-this.wingBias;
      this.laneUntil=f+55+Math.floor(rand()*75);
    }
    if(inReach) {
      const central=Math.abs(self.y-244)<64;
      const kickoff=Math.abs(ball.x-512)<8 && Math.abs(ball.y-244)<8 && this.still>=12;
      const support=mates.filter(p=>(p.x-self.x)*s>16 && !rivals.some(q=>dist(p,q)<38))
        .sort((a,b)=>Math.abs(a.y-244)-Math.abs(b.y-244))[0];
      let dy=244-self.y;
      if(threat && toGoal>100) {
        dy=threat.y>=self.y?-48:48;
        // Commit to a shoulder fake, then cut the other way.
        if(f>this.feintUntil+62 && rand()<.26) {
          this.feintUntil=f+24;
          this.feint=dy;
        }
      } else if(toGoal>165) dy+=this.lane;
      if(f<this.feintUntil) dy=f<this.feintUntil-14 ? -this.feint : this.feint;
      this.move=direction(s*(toGoal>30?64:10),dy+err());
      if(kickoff || this.still>48) this.press(PASS);
      else if(toGoal<(attacking?180:135) && central && rand()>skill.miss) {
        this.move=direction(s*64,244-self.y+err());
        this.press(SHOOT);
      } else if(support && (threat || passer && rand()<.23 || onBreak && rand()<.36) && rand()>skill.miss) {
        this.move=direction(support.x-self.x,support.y-self.y);
        this.press(PASS);
      } else if(threat && rand()<.22) this.press(JUMP);
      else if(toGoal<20) this.press(central?SHOOT:PASS);
      return;
    }
    if(carrier?.type===this.side && distance>40) {
      // Run into space. A and B can also call for a pass or a shot.
      this.move=direction(ball.x+s*(onBreak?185:115)-self.x,244+this.lane-self.y+err());
      if((goal-ball.x)*s<140 && Math.abs(ball.y-244)<65 && rand()<.44) this.press(SHOOT);
      else if(!threat && (self.x-ball.x)*s>26 && rand()<(passer ? .31 : .13)) this.press(PASS);
      return;
    }
    // Judge a fast incoming ball from successive delayed pictures. Settle
    // under a high ball, or run into a lower one for a diving header.
    const gap=(ball.x-self.x)*s, closing=-vx*s;
    if(track && closing>1.6 && gap>0 && gap<175 && ball.z>=12 &&
       Math.abs(ball.y+vy*Math.min(gap/closing,skill.lead)-self.y)<15) {
      const high=ball.z>=32;
      const run=clamp(s*(self.x-prev.selfX)/elapsed,-1.5,1.5);
      const remaining=gap-(closing+run)*skill.reaction;
      this.move=high ? 0 : direction(s*64,0);
      if(remaining<(high ? 74 : 99)+err() && rand()>skill.miss) this.press(JUMP);
      return;
    }
    const lead=skill.lead*Math.min(1,distance/55);
    let tx=ball.x+vx*lead, ty=ball.y+vy*lead;
    if(!attacking && distance>95 && carrier) {
      tx-=s*35;
      ty+=this.wingBias*.22;
    }
    this.move=direction(tx-self.x+err(),ty-self.y+err());
    if(edge) return;
    if(distance<42 && ball.z>=15 && rand()>skill.miss) this.press(JUMP);
    else if(distance<(attacking?54:42) && rand()>skill.miss) this.press(rand()<.65?SHOOT:PASS);
    else if(this.still>68) this.press(PASS);
  }
}

// Copy the visible sprites before the next CPU frame. Off-screen players
// have no coordinates in the decision buffer.
export function observe(e,side) {
  const ptr=e.rivalView(side);
  if (!ptr) return null;
  const view=new Int16Array(e.memory.buffer,ptr,52).slice();
  for(let i=0;i<52;i+=4) if(view[i]<0) view.fill(0,i+1,i+4);
  return view;
}

// The room manages the lobby. Both pads run against one local match, so
// there is no second ROM, network prediction or input delay in this mode.
export class RivalMatch {
  constructor(start,send) {
    this.start=start;
    this.send=message=>send({...message,epoch:start.epoch});
    this.next=0;
    this.opponent=new Rival(1-start.slot,start.ai);
  }
  advance(e,local,skipPicture=false) {
    const opponent=this.opponent;
    const button=e.cinematic?.() ? 0 : opponent.tick(this.next%3===0 ? observe(e,opponent.side) : null);
    const samples=opponent.side ? e.step(local,button,skipPicture) : e.step(button,local,skipPicture);
    this.next++;
    this.over=e.over();
    if (this.over) this.score=e.finalScore?.() ?? -1;
    return samples;
  }
}
