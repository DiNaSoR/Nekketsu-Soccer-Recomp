// Resample the two approved launcher logos for the waving cloth meshes.
// Run once if the originals change. The builds only need the packed pixels.
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';

const logos=[['ters-logo.webp',180,60],['athbistudio.png',96,88]];
for (let i=0;i<5;i++) logos.push(['crest-'+i+'.webp',112,112]);
const art=logos.map(([name,w,h])=>{
  const bytes=execFileSync(process.env.FFMPEG || 'ffmpeg',[
    '-v','error','-i','launcher/app/ui/assets/img/'+name,
    '-vf','scale='+w+':'+h+':flags=lanczos','-frames:v','1','-pix_fmt','bgra','-f','rawvideo','-'
  ]);
  if(bytes.length!==w*h*4) throw Error('Unexpected texture dimensions for '+name);
  return bytes;
});
writeFileSync('media/stands/flags.bin',Buffer.concat(art));
