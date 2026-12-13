// Offline only. Extract close-ups and shields from the launcher's own artwork.
// The eye lines stay near the middle of a 112 x 68 window.
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';

const strips=[];
function sample(name,region,w,h) {
  const bytes=execFileSync(process.env.FFMPEG || 'ffmpeg',[
    '-loglevel','error','-i','launcher/app/ui/assets/img/'+name+'.webp',
    '-vf',region+'scale='+w+':'+h+':flags=lanczos','-frames:v','1','-pix_fmt','bgra','-f','rawvideo','-'
  ]);
  if(bytes.length!==4*w*h) throw new Error('Unexpected dimensions for '+name);
  strips.push(bytes);
}
const eyes=[[70,128],[40,66],[60,102],[30,126],[31,160]];
for(const [i,[x,y]] of eyes.entries()) {
  sample('captain-'+i,'crop=672:408:'+x+':'+y+',',112,68);
  sample('crest-'+i,'',32,32);
}
mkdirSync('media/hud',{recursive:true});
writeFileSync('media/hud/teams.bin',Buffer.concat(strips));
