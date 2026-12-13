// Offline sprite compiler. Node and ffmpeg are only needed to replace the art.
// Each cell gets a 96-colour palette. Index zero is the transparent pen.
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';

const size=224, colors=96;
// Sleeves, hair and outstretched boots sometimes cross the grid. Follow
// each connected silhouette so those details only appear in its own frame.
function separate(sheet,w,h) {
  const seen=new Uint8Array(w*h), queue=new Uint32Array(w*h), cells=[];
  for(let seed=0;seed<w*h;seed++) {
    if(seen[seed] || sheet[4*seed+3]<128) continue;
    let left=w,top=h,right=0,bottom=0,n=1;
    queue[0]=seed;
    seen[seed]=1;
    for(let j=0;j<n;j++) {
      const p=queue[j], x=p%w, y=Math.floor(p/w);
      left=Math.min(left,x); right=Math.max(right,x);
      top=Math.min(top,y); bottom=Math.max(bottom,y);
      for(let v=Math.max(0,y-1);v<=Math.min(h-1,y+1);v++) {
        for(let u=Math.max(0,x-1);u<=Math.min(w-1,x+1);u++) {
          const q=v*w+u;
          if(!seen[q] && sheet[4*q+3]>=128) {
            seen[q]=1;
            queue[n++]=q;
          }
        }
      }
    }
    if(n<10000) continue; // small detached highlights
    const index=(w/768)*Math.floor((top+bottom)/1536)+Math.floor((left+right)/1536);
    if(cells[index]) throw Error('Overlapping counter poses in cell '+index);
    cells[index]={left,top,right,bottom,indices:queue.slice(0,n)};
  }
  return cells;
}

function pack(sheet,w,{left,top,right,bottom,indices}) {
  const span=Math.max(right-left+1,bottom-top+1);
  // Area-average before quantising to keep fine facial ink at game size.
  const sums=new Uint32Array(size*size*4);
  for(const p of indices) {
    const x=Math.floor(size/2+(p%w-(left+right)/2)*size/span);
    const y=Math.floor(size/2+(Math.floor(p/w)-(top+bottom)/2)*size/span);
    const k=4*(y*size+x);
    for(let c=0;c<3;c++) sums[k+c]+=sheet[4*p+c];
    sums[k+3]++;
  }
  const points=[];
  const threshold=0.35*(span/size)**2;
  for(let k=0;k<sums.length;k+=4) {
    const n=sums[k+3];
    if(n>=threshold) points.push([sums[k]/n,sums[k+1]/n,sums[k+2]/n,k/4]);
  }
  function group(list) {
    const range=[0,1,2].map(c=>{
      let lo=255,hi=0;
      for(const p of list) { lo=Math.min(lo,p[c]); hi=Math.max(hi,p[c]); }
      return hi-lo;
    });
    const width=Math.max(...range);
    return {list,axis:range.indexOf(width),weight:width*Math.sqrt(list.length)};
  }
  const groups=[group(points)];
  while(groups.length<colors-1) {
    groups.sort((a,b)=>a.weight-b.weight || a.list.length-b.list.length);
    const {list,axis}=groups.pop();
    list.sort((a,b)=>a[axis]-b[axis]);
    const cut=list.length>>1;
    groups.push(group(list.slice(0,cut)),group(list.slice(cut)));
  }
  const palette=Buffer.alloc(colors*3), pixels=Buffer.alloc(size*size);
  groups.forEach(({list},i)=>{
    for(let c=0;c<3;c++)
      palette[(i+1)*3+c]=Math.round(list.reduce((a,p)=>a+p[c],0)/list.length);
    for(const p of list) pixels[p[3]]=i+1;
  });
  return Buffer.concat([palette,pixels]);
}

function read(name,w,h) {
  const rgba=execFileSync(process.env.FFMPEG || 'ffmpeg',['-loglevel','error','-i','media/'+name+'.png',
    '-f','rawvideo','-pix_fmt','rgba','-'],{maxBuffer:20000000});
  if(rgba.length!==w*h*4) throw Error('Unexpected sheet dimensions for '+name);
  return rgba;
}

// School order matches the HUD. Each row has a face, a launch and a strike.
const data=[];
for(let i=0;i<5;i++) {
  const sheet=read('counter/roster/captain-'+i,2304,1536);
  const cells=separate(sheet,2304,1536);
  for(let j=0;j<6;j++) {
    if(!cells[j]) throw Error('Missing counter pose '+j+' for school '+i);
    data.push(pack(sheet,2304,cells[j]));
  }
}
// Keep detached sparks, spray and whiskers. Find a clear dividing column
// near the middle rather than cutting through the oni's lightning.
for(const name of ['sun-dragon','jade-lion','thunder-oni','tidal-shark','shadow-fox']) {
  const sheet=read('counter/guardians/'+name,2048,1024);
  const clear=x=>{
    for(let y=0;y<1024;y++) if(sheet[(y*2048+x)*4+3]>=128) return false;
    return true;
  };
  let split=1024;
  for(let gap=1;!clear(split);gap++) {
    if(gap>64) throw Error('No separation between poses for '+name);
    split=1024+(gap%2?1:-1)*Math.ceil(gap/2);
  }
  for(const [left,right] of [[0,split-1],[split,2047]]) {
    const indices=[];
    for(let y=0;y<1024;y++) for(let x=left;x<=right;x++) {
      const p=y*2048+x;
      if(sheet[4*p+3]>=128) indices.push(p);
    }
    if(indices.length<100000) throw Error('Missing guardian in '+name);
    data.push(pack(sheet,2048,{left,top:0,right,bottom:1023,indices}));
  }
}
// Three keeper poses followed by a four-frame full-body run/swim cycle.
for(let i=0;i<5;i++) {
  for(const [role,w,h,count] of [['keeper',2304,768,3],['beast',1536,1536,4]]) {
    const sheet=read('keepers/art/'+role+'-'+i,w,h);
    const cells=separate(sheet,w,h);
    for(let j=0;j<count;j++) {
      if(!cells[j]) throw Error(`Missing ${role} ${i} pose ${j}`);
      data.push(pack(sheet,w,cells[j]));
    }
  }
}
writeFileSync('media/counter/sprites.bin',Buffer.concat(data));
