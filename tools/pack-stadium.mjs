// Pack the original stadium plates once. Both game builds embed the same bytes.
// The order follows cartridge $0507 rather than the order of the lobby buttons.
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../media/stadium/', import.meta.url));
const plates = ['grass','clay','slate','sand','ice','gravel','stand'];
const chunks = [];
for (const name of plates) {
    const path = root + name + '.png';
    const meta = JSON.parse(readFileSync(path + '.json','utf8').replace(/^\uFEFF/, ''));
    const src = readFileSync(path);
    const dims = [src.readUInt32BE(16),src.readUInt32BE(20)];
    if (createHash('sha256').update(src).digest('hex') !== meta.sha256 ||
        dims.join('x') !== meta.request.size || meta.request.background !== 'opaque')
        throw Error('Check the original ' + name + ' plate');
    const h = name === 'stand' ? 192 : 352;
    const pixels = execFileSync(process.env.FFMPEG || 'ffmpeg',[
        '-v','error','-i',path,'-filter_complex',
        'scale=1024:'+h+':flags=area,format=rgb24,split[a][b];[a]palettegen=max_colors=256:reserve_transparent=0[p];[b][p]paletteuse=dither=none',
        '-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-'
    ],{maxBuffer: 2**22});
    if (pixels.length !== 1024*h*3) throw Error('Bad plate dimensions');
    const colors = new Map(), palette = Buffer.alloc(768), indices = Buffer.alloc(1024*h);
    for (let i=0; i<indices.length; ++i) {
        const rgb = pixels.readUIntBE(i*3,3);
        if (!colors.has(rgb)) {
            palette.writeUIntBE(rgb,colors.size*3,3);
            colors.set(rgb,colors.size);
        }
        indices[i] = colors.get(rgb);
    }
    console.log(name, dims.join('x'), colors.size, 'colors');
    chunks.push(palette,indices);
}
writeFileSync(root+'stadium.bin',Buffer.concat(chunks));

// Lobby swatches use the same packed colours and cursor order as match.js.
// Draw an independent miniature with no cartridge data or captured sprites.
const ui = fileURLToPath(new URL('../launcher/app/ui/assets/img/', import.meta.url));
const manifest = JSON.parse(readFileSync(ui+'manifest.json','utf8'));
const names = ['Grass','Dirt','Sand','Rocky','Concrete','Ice'];
const order = [0,1,3,5,2,4];
for (const [index, g] of order.entries()) {
    const palette = chunks[g*2], plate = chunks[g*2+1];
    const swatch = Buffer.alloc(192*128*3);
    const dot = (x,y,rgb) => swatch.writeUIntBE(rgb,(y*192+x)*3,3);
    const coat = (c, light, a) => [16,8,0].reduce((rgb,s) =>
        rgb | (((c>>s&255)*(256-a) + (light>>s&255)*a)>>8)<<s,0);
    for(let y=0;y<128;y++) for(let x=0;x<192;x++) {
        const i = (112+y)*1024+416+x;
        let c = palette.readUIntBE(plate[i]*3,3);
        if(g===0) c = ((c>>16)*3/5<<16) | (Math.min(255,(c>>8&255)+16)<<8) | Math.min(255,(c&255)+48);
        if(g===1) c = coat(c,0xe97948,40);
        if(g===2) c = coat(c,0x6695b5,41);
        if(g===3) c = coat(c,0xb27639,49);
        if(g===4) c = coat(c,0x419edf,74);
        if(g===5) c = coat(c,0xb57839,45);
        const dx=x-95.5, dy=y-63.5, d=Math.hypot(dx,dy);
        const chalk = g===4?0x123767:0xf7fff1;
        if (Math.abs(d-50)<1.45 || Math.abs(dx)<1.1 || d<3.5) c=chalk;
        else if (Math.abs(Math.hypot(dx-1,dy-2)-50)<1.5 || Math.abs(dx-1)<1.1)
            c=coat(c,g===4?0xffffff:0x041734,128);
        dot(x,y,coat(c,0x041331,Math.max(0,d-58)));
    }
    if(g===5) {
        for(const [cx,cy,r] of [[18,19,11],[51,88,8],[169,60,9],[145,110,7],[85,35,6],[119,79,8],[157,27,6],[17,109,6]]) {
            for(let j=-r;j<=r;j++) for(let k=-r;k<=r;k++) {
                const a=(k+(cy%3-1)*j*.25)/r, b=j/r;
                const edge=Math.max((a-b*.46)*.98, -a-.38*b, b*1.64-a*.21, -b*1.26,
                    .8*a+.98*b,-.8*a-.96*b,-.68*a+1.21*b);
                if(edge>1) continue;
                dot(cx+k+3,cy+j+3,0x573629);
                let c=a>.32+b*.35 || b>.31-a*.26?0x6e4131:b<-.31+a*.29?0xffdf98:
                    a<-.25-b*.5?0xdd9952:0xa16845;
                if(edge>.85) c=j< -2?0xfff1bd:0x422731;
                dot(cx+k,cy+j,c);
            }
            dot(cx+r,cy-r,0xffdf98);
            dot(cx+r,cy-r+1,0x583829);
            dot(cx-r-2,cy+2,0x6d4421);
        }
    }
    const key='pitch-'+index+'.webp';
    execFileSync(process.env.FFMPEG || 'ffmpeg',[
        '-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-video_size','192x128','-i','-',
        '-vf','scale=768:512:flags=neighbor,format=bgra','-frames:v','1','-c:v','libwebp',
        '-lossless','1','-compression_level','6',ui+key
    ],{input:swatch});
    const meta=manifest.files[key];
    meta.bytes=readFileSync(ui+key).length;
    meta.colors=new Set(Array.from({length:192*128},(_,i)=>swatch.readUIntBE(i*3,3))).size;
    meta.notes=names[index]+' (cursor order '+index+'). Match surface with a miniature centre circle. 192x128 scaled 4x nearest-neighbour, lossless.';
}
writeFileSync(ui+'manifest.json',JSON.stringify(manifest,null,2)+'\n');
