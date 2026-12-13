// The live match only keeps a rolling strip of ball-camera frames. Predicted
// samples are owned by Link.history until the remote input confirms them.
const tags=['Open play','Bicycle counter','Diving counter','Guardian strike','Super save','Awakening','Keeper save'];
const weights=[0,4,4,5,6,3,1];
const fps=20;
export class Director {
  frames=[]; clips=[]; best=null; pending=null; lastKind=0; target=null;
  grace=0; recent=0; motion=[]; energy=0; peak=-1; saves=null;
  // The rolling camera used to allocate 4.6 MB of new pixel arrays / second.
  // Never recycle a buffer while a kept clip or the goal replay owns it.
  freeFrames=[]; freeSound=[];
  release(key,buffer){
    if(!buffer || this.best?.[key].includes(buffer) || this.pending?.[key].includes(buffer) ||
      this.clips.some(c=>c[key].includes(buffer)))return;
    const pool=key==='frames'?this.freeFrames:this.freeSound;
    if(pool.length<12)pool.push(buffer);
  }
  discard(s){
    if(!s)return;
    this.release('frames',s.pixels);
    this.release('audio',s.pcm);
  }
  sample(e,f,n){
    const age=e.goalAge(), cut=e.counter(), kind=(cut>>>8)&255;
    if(!age && !kind && !e.inMatch())return null;
    const still=e.cinematic() && (cut&255)>6;
    // Keep only the field action, with audio from the actual match.
    const ptr=!still && age<=12 && f%3===0 && e.replayCam();
    const view=ptr && !this.best?.weight && e.rivalView(0);
    const ball=view?new Int16Array(e.memory.buffer,view+96,4):null;
    let pixels=null,pcm=null;
    if(ptr){
      pixels=this.freeFrames.pop() ?? new Uint8ClampedArray(320*180*4);
      pixels.set(new Uint8ClampedArray(e.memory.buffer,ptr,pixels.length));
    }
    if(n && (!still || kind!==this.lastKind)){
      const index=this.freeSound.findIndex(buf=>buf.length===n);
      pcm=index<0 ? new Int16Array(n) : this.freeSound.splice(index,1)[0];
      pcm.set(new Int16Array(e.memory.buffer,e.sound(),n));
    }
    return {age,kind,still,saves:(e.duelStats(0)&255)+(e.duelStats(1)&255),
      ball:ball && ball[0]>=0 && ball[0]<4 ? ball.slice(1) : null,pixels,pcm};
  }
  commit(s){
    if(this.saves!==null && s.saves>this.saves && !s.kind && !this.target)
      this.target={kind:6,after:43};
    this.saves=s.saves;
    if(s.kind && s.kind!==this.lastKind){
      this.target={kind:s.kind,after:0};
    }
    this.lastKind=s.kind;
    if(s.kind){this.recent=s.kind;this.grace=18;}
    else if(this.grace && --this.grace===0)this.recent=0;
    if(s.age===1){
      const kind=this.recent || 0;
      this.target={kind,goal:true,after:0};
    }
    if(s.age>12){
      // Preserve the Japanese call and roar as the replay's sound bed.
      if(this.pending?.audio.length<120 && s.pcm)this.pending.audio.push(s.pcm);
      else this.release('audio',s.pcm);
      if(s.age>18 && s.age<118 && this.pending)this.instant={clip:this.pending,t:(s.age-18)/100};
      else this.instant=null;
      return;
    }
    this.instant=null;
    if(!s.age)this.pending=null;
    if(s.still){this.discard(s);return;}
    if(s.pixels){
      this.frames.push(s.pixels);
      if(this.frames.length>50)this.release('frames',this.frames.shift());
      if(!this.best?.weight){
        // A scoreless match still gets the most active passage of play.
        const a=this.ball,b=this.ball=s.ball;
        const step=a&&b?Math.min(48,Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1])+Math.abs(a[2]-b[2])):0;
        this.motion.push(step);
        this.energy+=step;
        if(this.motion.length>50)this.energy-=this.motion.shift();
      }
    }
    if(s.pcm){
      (this.sound ||= []).push(s.pcm);
      if(this.sound.length>150)this.release('audio',this.sound.shift());
    }
    if(this.target && (this.target.goal ? s.age>=11 : ++this.target.after>=79)){
      const {goal,kind}=this.target;
      const clip=this.keep(kind,goal);
      if(goal){
        this.pending=clip;
        this.frames=[];
        this.sound=[];
      }
      this.target=null;
    }
    if(s.pixels && !this.best?.weight && this.frames.length===50 && !this.target && this.energy>this.peak){
      this.peak=this.energy;
      this.keep(0,false);
    }
  }
  keep(kind,goal){
    if(this.frames.length<3)return null;
    const weight=(goal?10:0)+weights[kind];
    const name=goal?(kind?tags[kind]+' goal':'Goal'):tags[kind];
    const clip={frames:this.frames.slice(),audio:goal?[]:(this.sound||[]).slice(),name,weight,kind,goal};
    if(!this.best || weight>=this.best.weight)this.best=clip;
    this.clips=[clip,...this.clips.filter(c=>c.weight>0)].slice(0,3);
    return clip;
  }
  choices(){
    return Array.from(new Set([this.best,...this.clips])).filter(Boolean);
  }
}

const $=id=>document.getElementById(id);
let dialog,source,frameCtx,raf,session,music,rendering;
const surface=()=>{
  if(!source){source=document.createElement('canvas');source.width=320;source.height=180;frameCtx=source.getContext('2d');}
  return source;
};
function project(c,clip,t,small){
  const w=c.canvas.width,h=c.canvas.height;
  const f=clip.frames[Math.min(clip.frames.length-1,Math.floor(t*clip.frames.length))];
  const image=surface();
  frameCtx.putImageData(new ImageData(f,320,180),0,0);
  const ease=t*t*(3-2*t), zoom=1+.33*ease;
  const sw=320/zoom,sh=180/zoom;
  c.imageSmoothingEnabled=false;
  c.drawImage(image,(320-sw)/2,(180-sh)/2,sw,sh,0,0,w,h);
  c.fillStyle='#09102b';c.fillRect(0,0,w,small?4:11);c.fillRect(0,h-(small?5:13),w,14);
  c.fillStyle='#ffda3c';c.fillRect(0,h-(small?5:13),w*t,small?3:6);
  c.save();c.transform(1,0,-.15,1,0,0);
  c.fillStyle='#101634';c.fillRect(0,0,small?110:342,small?25:53);
  c.fillStyle='#ff324f';c.fillRect(0,0,small?69:179,small?25:53);
  c.fillStyle='#fff';c.font=small?'bold 14px sans-serif':'900 30px sans-serif';
  c.fillText('REPLAY',small?8:26,small?18:37);
  c.fillStyle='#ffda3c';c.font=small?'bold 12px sans-serif':'900 24px sans-serif';
  c.fillText(small?'½×':'SLOW  0.5×',small?79:191,small?17:36);
  if(!small){
    c.fillStyle='#101634';c.fillRect(88,464,545,53);
    c.fillStyle='#55ffcd';c.fillRect(88,464,8,53);
    c.fillStyle='white';c.font='900 26px sans-serif';c.fillText(clip.name.toUpperCase(),119,499);
    c.fillStyle='#111935';c.fillRect(846,464,200,53);
    c.fillStyle='#ffda3c';c.fillText('NSR',906,499);
  }
  c.restore();
}
export function instant(director){
  const c=$('instant');
  if(!director?.instant){if(!c.hidden)c.hidden=true;return;}
  const {clip,t}=director.instant;
  // The last second of play fills the two-second goal break.
  clip.finish ||= {frames:clip.frames.slice(-20)};
  project(c.getContext('2d'),clip.finish,t,true);
  if(c.hidden)c.hidden=false;
}
function stopMovie(){
  cancelAnimationFrame(raf);
  if(music){music.stop();music.disconnect();music=null;}
  if(rendering){
    if(rendering.state!=='inactive')rendering.stop();
    rendering=null;
  }
}
export function closeReel(){
  stopMovie();session=null;
  if(dialog?.open)dialog.close();
}
export function reelOpen(){return !!dialog?.open;}
function status(msg){$('reel-note').textContent=msg;}
function buttons(busy){
  for(const id of ['reel-save','reel-select','reel-play','reel-share'])$(id).disabled=busy;
}
function play(exporting=false){
  stopMovie();
  const s=session, canvas=$('reel-screen'), c=canvas.getContext('2d'), clip=s.clips[+$('reel-select').value];
  const duration=clip.frames.length*2000/fps;
  let dest;
  const ctx=s.audio;
  if(ctx?.state==='suspended')ctx.resume().catch(()=>{});
  project(c,clip,0,false);
  buttons(exporting);
  status(exporting?'Recording highlight…':'Play of the Match');
  if(exporting){
    let stream;
    try{
      const mimeType=['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/webm;codecs=vp8,opus','video/webm','video/mp4']
        .find(v=>MediaRecorder.isTypeSupported(v));
      stream=canvas.captureStream(30);
      if(ctx && clip.audio.length){
        dest=ctx.createMediaStreamDestination();
        stream.addTrack(dest.stream.getAudioTracks()[0]);
      }
      const rec=rendering=new MediaRecorder(stream,{...(mimeType?{mimeType}:{}),videoBitsPerSecond:4400000});
      const chunks=[];
      rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      rec.onerror=()=>{buttons(false);status('Recording unavailable in this browser.');};
      rec.onstop=()=>{
        stream.getTracks().forEach(track=>track.stop());
        if(s!==session)return;
        buttons(false);
        if(!chunks.length)return status('No video recorded. Try another browser.');
        const type=(rec.mimeType||chunks[0].type).split(';')[0];
        const file=s.file=new File(chunks,'NSR-'+Date.now()+(type==='video/mp4'?'.mp4':'.webm'),{type});
        $('reel-save').textContent='Download';
        $('reel-share').hidden=!navigator.canShare?.({files:[file]});
        status($('reel-share').hidden?'Video ready to download':'Video ready to save or share');
      };
      rec.start();
    }catch{
      stream?.getTracks().forEach(track=>track.stop());
      rendering=null;buttons(false);status('Video recording needs a browser with MediaRecorder and canvas capture.');
      return;
    }
  }
  if(ctx && clip.audio.length){
    const count=clip.audio.reduce((n,a)=>n+a.length,0);
    const buffer=ctx.createBuffer(1,count,48000), samples=buffer.getChannelData(0);
    let i=0;
    for(const a of clip.audio)for(const v of a)samples[i++]=v/32768;
    music=ctx.createBufferSource();music.buffer=buffer;
    const volume=ctx.createGain();volume.gain.value=s.volume;
    if(dest)music.connect(dest);
    music.connect(volume);volume.connect(ctx.destination);
    music.start(ctx.currentTime+Math.max(0,duration/1000-buffer.duration));
  }
  const start=performance.now();
  function tick(now){
    const t=Math.max(0,Math.min(1,(now-start)/duration));
    project(c,clip,t,false);
    if(t<1)raf=requestAnimationFrame(tick);
    else if(rendering)stopMovie();
  }
  raf=requestAnimationFrame(tick);
}

export function showReel(director,audio,volume){
  const clips=director?.choices();
  if(!clips?.length)return;
  closeReel();
  dialog=$('reel');
  session={clips,audio,volume};
  $('reel-select').replaceChildren(...clips.map((c,i)=>new Option((i?'#'+(i+1)+'  ':'★  ')+c.name,i)));
  const restart=()=>{
    session.file=null;$('reel-share').hidden=true;$('reel-save').textContent='Make video';play();
  };
  $('reel-select').onchange=restart;
  $('reel-play').onclick=()=>play();
  $('reel-save').onclick=()=>{
    const file=session.file;
    if(!file)return play(true);
    const a=document.createElement('a');a.download=file.name;a.href=URL.createObjectURL(file);
    document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  };
  $('reel-share').onclick=async()=>{
    try{await navigator.share({files:[session.file],title:'NSR • Play of the Match'});}
    catch(e){if(e.name!=='AbortError')status('Use Download to save the clip.');}
  };
  $('reel-close').onclick=closeReel;
  dialog.oncancel=closeReel;
  dialog.showModal();restart();
}
