// Decode the actual kickoff head and jaw from the local cartridge. These
// are the same piece placements, bank selection and palette as picture.c.
// No cartridge tiles are included in the launcher, saves, or room messages.
(() => {
  'use strict';
  const schools = [0,2,3,6,11];
  const colours = ['','#000000','#ffffff','#ff8433'];
  const kits = [
    ['#fff8e6','#a5cdf7','#3474e8','#15274e'],
    ['#29e990','#09a875','#fedd57','#0c2436'],
    ['#ff68da','#c830a1','#542062','#221535'],
    ['#ff5343','#b42236','#fff1d9','#fff6df'],
    ['#945cff','#5433ba','#31165a','#fff9e8'],
  ];
  const numbers = ['00100011000010000100001000010011111', '11110000010000101110100001000011111',
    '11110000010000101110000010000111110', '10010100101001011111000100001000010',
    '11111100001000011110000010000111110', '01110100001000011110100011000101110'];
  const width = 18, height = 14;
  let faces = null;
  function decode(rom,team,row,keeper) {
    const school = schools[team], head = school ? 10 + row : row;
    const bank = rom[0x1d273 + school];
    const pixels = new Uint8Array(width*height);
    // The action faces left in cartridge space. Display it facing right,
    // as in the home lineup. Only the two upper tile rows are needed.
    function piece(tile,dx,dy) {
      if (tile < 2 && head) tile = 0xbe + head*2 + tile;
      else if (tile === 2 && head) tile = 0xdd + head;
      else if (tile === 3 && [2,6,11].includes(school)) tile += 0xea;
      const page = tile < 0xc0 ? 0x60 + (tile >> 6) : bank;
      const base = 0x20000 + page*1024 + (tile & 63)*16;
      for (let y=0; y<8 && dy+y<height; y++) {
        for (let x=0; x<8; x++) {
          const col = 7 - dx - x;
          if (col<0 || col>=width) continue;
          const mask = 0x80 >> x;
          const v = (rom[base+y] & mask ? 1 : 0) | (rom[base+y+8] & mask ? 2 : 0);
          if (v) pixels[(dy+y)*width+col] = v;
        }
      }
    }
    if (keeper) { // pose 31
      piece(2,-10,0); piece(3,-2,0); piece(102,-13,13);
      piece(27,-8,8); piece(28,0,8);
    } else { // pose 0
      piece(0,-8,0); piece(1,0,0);
      piece(16,-8,8); piece(17,0,8);
    }
    return pixels;
  }

  function load(rom) {
    faces = null;
    if (!rom || rom.length !== 262144) return;
    faces = schools.map((_,team) => Array.from({length:6},(_,row) =>
      [decode(rom,team,row,false),decode(rom,team,row,true)]));
  }

  function portrait(team,row,slot) {
    const actor = document.createElement('span');
    actor.className = 'plan-actor';
    actor.setAttribute('aria-hidden','true');
    actor.style.setProperty('--beat',(-row * .69) + 's');
    const canvas = document.createElement('canvas');
    canvas.width=26;
    canvas.height=28;
    const ctx=canvas.getContext('2d');
    const rect=(colour,x,y,w,h) => {
      ctx.fillStyle=colour;
      ctx.fillRect(x,y,w,h);
    };
    // Keep the numbered team shirt separate from the unmodified face.
    const ink='#090c1d';
    const [kit,shade,trim,number]=slot===0 ? ['#79eaff','#288eca',kits[team][0],ink] : kits[team];
    const top=faces ? 14 : 8;
    const stripe=(colour,y,x,h) => rect(colour,x,top+y,26-2*x,h);
    stripe(ink,0,5,13);
    stripe(ink,1,3,5);
    stripe(ink,3,1,5);
    stripe(ink,5,0,3);
    stripe(shade,2,4,6);
    stripe(shade,4,2,3);
    stripe(shade,1,6,11);
    stripe(kit,1,6,4);
    stripe(kit,2,4,3);
    stripe(kit,3,7,8);
    // Bring the sleeves up to the jawline, covering the old bare shoulders.
    if (faces) {
      stripe('#000000',-4,8,4);
      stripe(ink,-3,6,4);
      stripe(ink,-1,4,4);
      stripe(kit,-2,7,5);
      stripe(kit,0,5,3);
      for (const x of [5,18]) {
        rect(trim,x,top-1,3,1);
        rect(trim,x<10?3:20,top+1,3,1);
      }
    }
    stripe(trim,0,8,1);
    stripe(trim,1,10,1);
    stripe(trim,2,12,1);
    for (const x of [2,21]) {
      rect(trim,x,top+5,3,1);
      rect(ink,x<10?5:20,top+5,1,3);
    }
    [...numbers[slot]].forEach((bit,i) => {
      if (bit==='1') rect(number,10+i%5,top+4+Math.floor(i/5),1,1);
    });
    if (faces) {
      const pixels=faces[team][row][Number(slot===0)];
      pixels.forEach((v,i) => {
        const x=(slot===0 ? 2 : 4)+i%width, y=Math.floor(i/width);
        // The last four scanlines share tiles with the arms and GK glove.
        if (!v || (y>=10 && (x<(y===10 ? 9 : 10) || x>(slot===0 ? 17 : [18,18,17,16][y-10])))) return;
        rect(colours[v],x,y,1,1);
      });
    }
    actor.append(canvas);
    return actor;
  }

  window.NSR_SQUAD = { portrait, load, decode, ready: () => faces !== null };
})();
