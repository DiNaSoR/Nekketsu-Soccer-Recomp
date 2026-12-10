/* pixel.js - the launcher's own pixel lettering and small pixel drawings, made into SVG at run time.
 *
 * Everything here was drawn for this launcher: a 5x7 type and a few icons written as text below. No images,
 * no fonts and nothing from the game. CSS sizes a drawing with --u (one pixel) times its --w and --h.
 */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';

  const FONT = {
    A: '.###.|#...#|#...#|#####|#...#|#...#|#...#',
    B: '####.|#...#|#...#|####.|#...#|#...#|####.',
    C: '.###.|#...#|#....|#....|#....|#...#|.###.',
    D: '####.|#...#|#...#|#...#|#...#|#...#|####.',
    E: '#####|#....|#....|####.|#....|#....|#####',
    F: '#####|#....|#....|####.|#....|#....|#....',
    G: '.###.|#...#|#....|#.###|#...#|#...#|.####',
    H: '#...#|#...#|#...#|#####|#...#|#...#|#...#',
    I: '###|.#.|.#.|.#.|.#.|.#.|###',
    J: '..###|...#.|...#.|...#.|...#.|#..#.|.##..',
    K: '#...#|#..#.|#.#..|##...|#.#..|#..#.|#...#',
    L: '#....|#....|#....|#....|#....|#....|#####',
    M: '#...#|##.##|#.#.#|#.#.#|#...#|#...#|#...#',
    N: '#...#|#...#|##..#|#.#.#|#..##|#...#|#...#',
    O: '.###.|#...#|#...#|#...#|#...#|#...#|.###.',
    P: '####.|#...#|#...#|####.|#....|#....|#....',
    Q: '.###.|#...#|#...#|#...#|#.#.#|#..#.|.##.#',
    R: '####.|#...#|#...#|####.|#.#..|#..#.|#...#',
    S: '.####|#....|#....|.###.|....#|....#|####.',
    T: '#####|..#..|..#..|..#..|..#..|..#..|..#..',
    U: '#...#|#...#|#...#|#...#|#...#|#...#|.###.',
    V: '#...#|#...#|#...#|#...#|#...#|.#.#.|..#..',
    W: '#...#|#...#|#...#|#.#.#|#.#.#|#.#.#|.#.#.',
    X: '#...#|#...#|.#.#.|..#..|.#.#.|#...#|#...#',
    Y: '#...#|#...#|.#.#.|..#..|..#..|..#..|..#..',
    Z: '#####|....#|...#.|..#..|.#...|#....|#####',
    0: '.###.|#...#|#..##|#.#.#|##..#|#...#|.###.',
    1: '..#..|.##..|..#..|..#..|..#..|..#..|.###.',
    2: '.###.|#...#|....#|...#.|..#..|.#...|#####',
    3: '#####|...#.|..#..|...#.|....#|#...#|.###.',
    4: '...#.|..##.|.#.#.|#..#.|#####|...#.|...#.',
    5: '#####|#....|####.|....#|....#|#...#|.###.',
    6: '..##.|.#...|#....|####.|#...#|#...#|.###.',
    7: '#####|....#|...#.|..#..|.#...|.#...|.#...',
    8: '.###.|#...#|#...#|.###.|#...#|#...#|.###.',
    9: '.###.|#...#|#...#|.####|....#|...#.|.##..',
    '-': '....|....|....|####|....|....|....',
    ':': '.|#|.|.|.|#|.',
    '!': '#|#|#|#|#|.|#',
    '?': '.###.|#...#|....#|...#.|..#..|.....|..#..',
    '.': '.|.|.|.|.|.|#',
    ',': '..|..|..|..|..|.#|#.',
    "'": '#|#|.|.|.|.|.',
    '/': '....#|....#|...#.|..#..|.#...|#....|#....',
    '+': '.....|..#..|..#..|#####|..#..|..#..|.....',
    '&': '.##..|#..#.|#.#..|.#...|#.#.#|#..#.|.##.#',
    '*': '.....|#.#.#|.###.|#####|.###.|#.#.#|.....',
    ' ': '...|...|...|...|...|...|...',
  };

  const GLYPHS = {};
  for (const [ch, art] of Object.entries(FONT)) {
    const rows = art.split('|');
    GLYPHS[ch] = { w: rows[0].length, rows };
  }

  /* Big numerals (8 x 11, two-pixel strokes) for the kick-off countdown. */
  const BIG_ART = {
    0: '.######.|########|##....##|##....##|##....##|##....##|##....##|##....##|##....##|########|.######.',
    1: '...##...|..###...|.####...|...##...|...##...|...##...|...##...|...##...|...##...|.######.|.######.',
    2: '.######.|########|##....##|......##|.....###|...####.|.####...|###.....|##......|########|########',
    3: '.######.|########|##....##|......##|...####.|...####.|......##|......##|##....##|########|.######.',
    4: '.....##.|....###.|...####.|..##.##.|.##..##.|##...##.|########|########|.....##.|.....##.|.....##.',
    5: '########|########|##......|##......|#######.|########|......##|......##|##....##|########|.######.',
    6: '.######.|########|##......|##......|#######.|########|##....##|##....##|##....##|########|.######.',
    7: '########|########|......##|.....##.|....##..|...##...|...##...|...##...|...##...|...##...|...##...',
    8: '.######.|########|##....##|##....##|.######.|.######.|##....##|##....##|##....##|########|.######.',
    9: '.######.|########|##....##|##....##|##....##|########|.#######|......##|......##|########|.######.',
  };
  const BIG = {};
  for (const [ch, art] of Object.entries(BIG_ART)) {
    const rows = art.split('|');
    BIG[ch] = { w: rows[0].length, rows };
  }

  /* A line of text as a bitmap: { w, h, bits } with bits[y * w + x] = 1 where lit. `bold` doubles the stems. */
  function compose(text, bold, spacing, big) {
    const font = big ? BIG : GLYPHS;
    const sp = spacing == null ? (big ? 2 : 1) : spacing;
    const glyphs = Array.from(String(text).toUpperCase(), (c) => font[c] || GLYPHS['?']);
    const extra = bold && !big ? 1 : 0;
    let w = 0;
    glyphs.forEach((g, i) => { w += g.w + extra + (i ? sp : 0); });
    const h = big ? 11 : 7, bits = new Uint8Array(Math.max(1, w) * h);
    let x0 = 0;
    glyphs.forEach((g, i) => {
      if (i) x0 += sp;
      const top = h - g.rows.length;
      for (let y = 0; y < g.rows.length; y++)
        for (let x = 0; x < g.w; x++)
          if (g.rows[y][x] === '#') {
            bits[(y + top) * w + x0 + x] = 1;
            if (extra) bits[(y + top) * w + x0 + x + 1] = 1;
          }
      x0 += g.w + extra;
    });
    return { w, h, bits };
  }

  function supports(text, big) {
    return Array.from(String(text).toUpperCase()).every((c) => (big ? BIG : GLYPHS)[c]);
  }

  /* Every lit pixel grown by one in all eight directions: the outline. */
  function dilate(bm) {
    const w = bm.w + 2, h = bm.h + 2, bits = new Uint8Array(w * h);
    for (let y = 0; y < bm.h; y++)
      for (let x = 0; x < bm.w; x++)
        if (bm.bits[y * bm.w + x])
          for (let dy = 0; dy <= 2; dy++)
            for (let dx = 0; dx <= 2; dx++) bits[(y + dy) * w + x + dx] = 1;
    return { w, h, bits };
  }

  function runs(bits, w, h, ox, oy, test) {
    let d = '';
    for (let y = 0; y < h; y++) {
      let x = 0;
      while (x < w) {
        if (!test(bits[y * w + x])) { x++; continue; }
        const s = x;
        while (x < w && test(bits[y * w + x])) x++;
        d += 'M' + (s + ox) + ' ' + (y + oy) + 'h' + (x - s) + 'v1h' + (s - x) + 'z';
      }
    }
    return d;
  }

  function el(name, attrs) {
    const e = document.createElementNS(NS, name);
    if (attrs) for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    return e;
  }

  function sheet(w, h, cls) {
    const svg = el('svg', { viewBox: '0 0 ' + w + ' ' + h, class: 'px' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true',
      focusable: 'false', 'shape-rendering': 'crispEdges', preserveAspectRatio: 'xMidYMid meet' });
    svg.style.setProperty('--w', w);
    svg.style.setProperty('--h', h);
    return svg;
  }

  let uid = 0;

  /* Pixel lettering. opts: bold, big (the countdown's numerals), spacing, fill (a colour, 'currentColor' by default),
   * bands ([[colour, rows]...] from the top), outline (colour), shadow (colour), shadowOffset ([x, y]), class. */
  function text(str, opts) {
    const o = opts || {};
    const bm = compose(str, !!o.bold, o.spacing, !!o.big);
    const pad = o.outline ? 1 : 0;
    const off = o.shadow ? (o.shadowOffset || [1, 1]) : [0, 0];
    const W = bm.w + pad * 2 + off[0], H = bm.h + pad * 2 + off[1];
    const svg = sheet(W, H, o.class);
    let fill = o.fill || 'currentColor';
    if (o.bands) {
      const id = 'pxg' + ++uid;
      const g = el('linearGradient', { id, x1: 0, y1: pad, x2: 0, y2: pad + bm.h, gradientUnits: 'userSpaceOnUse' });
      let row = 0;
      for (const [colour, n] of o.bands) {
        g.append(el('stop', { offset: row / bm.h, 'stop-color': colour }));
        row += n;
        g.append(el('stop', { offset: Math.min(1, row / bm.h), 'stop-color': colour }));
      }
      const defs = el('defs');
      defs.append(g);
      svg.append(defs);
      fill = 'url(#' + id + ')';
    }
    if (o.outline) {
      const big = dilate(bm);
      if (o.shadow) svg.append(el('path', { d: runs(big.bits, big.w, big.h, off[0], off[1], Boolean), fill: o.shadow }));
      svg.append(el('path', { d: runs(big.bits, big.w, big.h, 0, 0, Boolean), fill: o.outline }));
    } else if (o.shadow) {
      svg.append(el('path', { d: runs(bm.bits, bm.w, bm.h, off[0], off[1], Boolean), fill: o.shadow }));
    }
    svg.append(el('path', { d: runs(bm.bits, bm.w, bm.h, pad, pad, Boolean), fill }));
    return svg;
  }

  /* Dot-matrix lettering, as on a stadium scoreboard: lit dots over a field of dark ones. */
  function led(str, opts) {
    const o = opts || {};
    const bm = compose(str, false, o.spacing == null ? 1 : o.spacing);
    const m = o.margin == null ? 1 : o.margin;
    const W = bm.w + m * 2, H = bm.h + m * 2;
    const svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'px led' + (o.class ? ' ' + o.class : ''), 'aria-hidden': 'true', focusable: 'false' });
    svg.style.setProperty('--w', W);
    svg.style.setProperty('--h', H);
    const r = 0.36;
    const dot = (x, y) => 'M' + (x + 0.5 - r) + ' ' + (y + 0.5) + 'a' + r + ' ' + r + ' 0 1 0 ' + 2 * r + ' 0a' + r + ' ' + r + ' 0 1 0 ' + -2 * r + ' 0';
    let lit = '', dark = '';
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const bx = x - m, by = y - m;
        const on = bx >= 0 && by >= 0 && bx < bm.w && by < bm.h && bm.bits[by * bm.w + bx];
        if (on) lit += dot(x, y); else dark += dot(x, y);
      }
    const id = 'pxl' + ++uid;
    const defs = el('defs');
    const f = el('filter', { id, x: '-20%', y: '-40%', width: '140%', height: '180%' });
    f.append(el('feGaussianBlur', { stdDeviation: 0.35, result: 'b' }));
    const merge = el('feMerge');
    merge.append(el('feMergeNode', { in: 'b' }), el('feMergeNode', { in: 'SourceGraphic' }));
    f.append(merge);
    defs.append(f);
    svg.append(defs);
    svg.append(el('path', { d: dark, fill: o.off || 'rgba(255,190,60,.10)' }));
    svg.append(el('path', { d: lit, fill: o.on || '#ffc23d', filter: 'url(#' + id + ')' }));
    return svg;
  }

  /* A drawing written as rows of letters; each letter is a colour of `palette`, '.' is empty. */
  function art(rows, palette, cls) {
    const h = rows.length, w = Math.max(...rows.map((r) => r.length));
    const svg = sheet(w, h, cls);
    const keys = new Set(rows.join(''));
    keys.delete('.');
    for (const k of keys) {
      const colour = palette[k];
      if (!colour) continue;
      let d = '';
      rows.forEach((row, y) => {
        let x = 0;
        while (x < row.length) {
          if (row[x] !== k) { x++; continue; }
          const s = x;
          while (x < row.length && row[x] === k) x++;
          d += 'M' + s + ' ' + y + 'h' + (x - s) + 'v1h' + (s - x) + 'z';
        }
      });
      svg.append(el('path', { d, fill: colour }));
    }
    return svg;
  }

  const INK = '#0b0f2e', CHALK = '#f7f3e6';

  const ART = {
    ball: [
      '....oooo....',
      '..oowwwwoo..',
      '.owwwkkwwwo.',
      '.owwkkkkwwo.',
      'okwwwkkwwwko',
      'okkwwwwwwkko',
      'owwwwwwwwwso',
      'owwwkkwwwwso',
      '.owkkkkwwso.',
      '.owwkkwwsso.',
      '..oowwssoo..',
      '....oooo....',
    ],
    crown: [
      '.o...o...o.',
      'oyo.oyo.oyo',
      'oyyoyyyoyyo',
      'oyyyyryyyyo',
      'oyyyyyyyyyo',
      'ooooooooooo',
    ],
    lock: [
      '..ooooo..',
      '.oo...oo.',
      '.o.....o.',
      '.o.....o.',
      'ccccccccc',
      'ccccccccc',
      'cccc.cccc',
      'cccc.cccc',
      'ccccccccc',
      'ccccccccc',
    ],
    gear: [
      '....ccc....',
      '.cc.ccc.cc.',
      '.ccccccccc.',
      '..ccccccc..',
      'cccc...cccc',
      'cccc...cccc',
      'cccc...cccc',
      '..ccccccc..',
      '.ccccccccc.',
      '.cc.ccc.cc.',
      '....ccc....',
    ],
    globe: [
      '...ccccc...',
      '..c..c..c..',
      '.c..c.c..c.',
      'ccccccccccc',
      'c..c...c..c',
      'c..c...c..c',
      'c..c...c..c',
      'ccccccccccc',
      '.c..c.c..c.',
      '..c..c..c..',
      '...ccccc...',
    ],
    pad: [
      '.ccccccccccc.',
      'ccc.ccccc.ccc',
      'cc...ccc.c.cc',
      'ccc.ccccc.ccc',
      'ccccccccccccc',
      'cccc.....cccc',
      '.cc.......cc.',
    ],
    power: [
      '.....c.....',
      '..cc.c.cc..',
      '.cc..c..cc.',
      'cc...c...cc',
      'c....c....c',
      'c.........c',
      'c.........c',
      'cc.......cc',
      '.cc.....cc.',
      '..ccccccc..',
    ],
    resume: [
      'cc.c.....',
      'cc.cc....',
      'cc.ccc...',
      'cc.cccc..',
      'cc.ccccc.',
      'cc.cccc..',
      'cc.ccc...',
      'cc.cc....',
      'cc.c.....',
    ],
    back: [
      '...c....',
      '..cc....',
      '.ccccccc',
      'cccccccc',
      '.ccccccc',
      '..cc....',
      '...c....',
    ],
    copy: [
      'cccccc...',
      'c....c...',
      'c..cccccc',
      'c..c....c',
      'c..c....c',
      'cccc....c',
      '...c....c',
      '...cccccc',
    ],
    check: [
      '........c',
      '.......cc',
      'c.....cc.',
      'cc...cc..',
      '.cc.cc...',
      '..ccc....',
      '...c.....',
    ],
    speaker: [
      '....c......',
      '...cc...c..',
      'cccc.c...c.',
      'c..c.c.c..c',
      'c..c.c.c..c',
      'c..c.c.c..c',
      'cccc.c...c.',
      '...cc...c..',
      '....c......',
    ],
    window: [
      'ccccccccccc',
      'ccccccccccc',
      'c.........c',
      'c.........c',
      'c.........c',
      'c.........c',
      'ccccccccccc',
    ],
    full: [
      'ccc.....ccc',
      'c.........c',
      'c.........c',
      '...........',
      'c.........c',
      'c.........c',
      'ccc.....ccc',
    ],
    whistle: [
      '..........cc',
      '.cccccccc..c',
      'cccccccccc.c',
      'ccc..ccccc..',
      'cc....cc....',
      'cc....cc....',
      'ccc..ccc....',
      '.cccccc.....',
    ],
    play: [
      'cc.......',
      'cccc.....',
      'cccccc...',
      'cccccccc.',
      'cccccc...',
      'cccc.....',
      'cc.......',
    ],
    plus: [
      '..ccc..',
      '..ccc..',
      'ccccccc',
      'ccccccc',
      'ccccccc',
      '..ccc..',
      '..ccc..',
    ],
    arrow: [
      'c......',
      'cc.....',
      'ccc....',
      'cccc...',
      'ccc....',
      'cc.....',
      'c......',
    ],
    cup: [
      '...oooooooooo...',
      'oooyyyyyyyyyyooo',
      'oyoywyyyyyyyyoyo',
      'oyoywyyyyyyyyoyo',
      'ooooywyyyyyyoooo',
      '...oywyyyyyyo...',
      '....oyyyyyyo....',
      '.....oyyyyo.....',
      '......oyyo......',
      '......oyyo......',
      '.....oyyyyo.....',
      '....oooooooo....',
      '....onnnnnno....',
      '....onyyyyno....',
      '....onnnnnno....',
      '....oooooooo....',
    ],
    cartridge: [
      '..oooooooooooooooooo..',
      '.owwwwwwwwwwwwwwwwwwo.',
      'owwsswwwwwwwwwwwwsswwo',
      'owwwwrrrrrrrrrrrrwwwwo',
      'owwwwrnnnnnnnnnnrwwwwo',
      'owwwwrnnnnnbbnnnrwwwwo',
      'owwwwrnnnnbkkbnnrwwwwo',
      'owwwwrnnnnbkkbnnrwwwwo',
      'owwwwrnnnnnbbnnnrwwwwo',
      'owwwwrnnnnnnnnnnrwwwwo',
      'owwwwrnyyyyyyyynrwwwwo',
      'owwwwrnnnnnnnnnnrwwwwo',
      'owwwwrrrrrrrrrrrrwwwwo',
      'owwwwwwwwwwwwwwwwwwwwo',
      'owsswsswsswsswsswsswso',
      'owwwwwwwwwwwwwwwwwwwwo',
      'ooowwwwwwwwwwwwwwwwooo',
      '..owggggggggggggggwo..',
      '..oooooooooooooooooo..',
    ],
  };

  const PALETTE = {
    o: INK, w: CHALK, k: '#151833', s: '#b9bfd8', c: 'currentColor', y: '#ffd43b', r: '#e03131',
    n: '#1d2a6b', b: '#f7f3e6', g: '#c9a227',
  };

  function icon(name, cls, palette) {
    return art(ART[name], palette ? Object.assign({}, PALETTE, palette) : PALETTE, cls);
  }

  const DIGITS = {
    1: ['.w.', 'ww.', '.w.', '.w.', 'www'],
    2: ['www', '..w', 'www', 'w..', 'www'],
  };

  /* A shirt with its number, in a team's colours (13 x 13). */
  function jersey(number, colour, dark, cls) {
    const d = DIGITS[number] || ['...', '...', '...', '...', '...'];
    const r = (s, n) => s.repeat(n);
    const body = (row) => '..o' + 'cc' + row.replace(/\./g, 'c') + 'cc' + 'o..';
    const rows = [
      '..' + r('o', 4) + '.' + r('o', 4) + '..',
      '.o' + r('c', 4) + 'o' + r('c', 4) + 'o.',
      'o' + r('c', 11) + 'o',
      'o' + r('c', 11) + 'o',
      'ooo' + r('c', 7) + 'ooo',
      body(d[0]), body(d[1]), body(d[2]), body(d[3]), body(d[4]),
      '..o' + r('c', 7) + 'o..',
      '..o' + r('d', 7) + 'o..',
      '..' + r('o', 9) + '..',
    ];
    return art(rows, { o: INK, c: colour, d: dark, w: CHALK }, cls);
  }

  /* The schools' crests, drawn for this launcher (no game art): a shield in the school's colours with an emblem
   * from its name: a flame (熱血, hot blood), a lucky seven (七福, seven lucky gods), a horned skull (死愚魔, a
   * delinquent's demon), a fish (一本釣水産, a fisheries school), a ninja star (服部). Team menu order. */
  const SHIELD = [
    'oooooooooooooooooo',
    'oPPPPPPPPPPPPPPPPo',
    'oPSSSSSSSSSSSSSSPo',
    'oPSSSSSSSSSSSSSSPo',
    'oPPPPPPPPPPPPPPPPo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    'oPPPPPPPPPPPPPPPDo',
    '.oPPPPPPPPPPPPPDo.',
    '..oPPPPPPPPPPPDo..',
    '...ooPPPPPPPPoo...',
    '.....ooPPPPoo.....',
    '.......oooo.......',
  ];
  const CRESTS = [
    { P: '#d62828', D: '#a51d1d', S: '#f7f3e6', c: '#ffc23d', w: '#fff3bf', k: INK, emblem: [
      '....c.....',
      '....cc....',
      '...ccc..c.',
      '...cccc.cc',
      '..ccwcccc.',
      '.cccwwccc.',
      '.ccwwwwcc.',
      'ccwwwwwwcc',
      '.cwwwwwwc.',
      '..cccccc..',
    ] },
    { P: '#6a1fb0', D: '#4d1585', S: '#ffd43b', c: '#ffd43b', w: '#fff7d6', k: '#3b0f68', emblem: [
      '..cccccc..',
      '.cwwwwwwc.',
      'cwkkkkkkwc',
      'cwwwwwkkwc',
      'cwwwwkkwwc',
      'cwwwkkwwwc',
      'cwwwkkwwwc',
      'cwwkkwwwwc',
      '.cwwwwwwc.',
      '..cccccc..',
    ] },
    { P: '#2a2b40', D: '#1b1c2c', S: '#a3285c', c: '#c2306c', w: '#efe9dc', k: INK, emblem: [
      'c........c',
      'cc......cc',
      '.cwwwwwwc.',
      '.wwwwwwww.',
      '.wkkwwkkw.',
      '.wkkwwkkw.',
      '.wwwkkwww.',
      '..wwwwww..',
      '..wkwkwk..',
      '...wwww...',
    ] },
    { P: '#0b7285', D: '#085766', S: '#e3fafc', c: '#74c0fc', w: '#f1f3f5', k: INK, emblem: [
      '..........',
      '...wwww...',
      '.wwwwwww.w',
      'wkwwwwwwww',
      'wwwwwwwwww',
      '.wwwwwww.w',
      '...wwww...',
      '..........',
      'c.cc.cc.cc',
      '.c..c..c..',
    ] },
    { P: '#2b4a35', D: '#1d3324', S: '#9aa3ad', c: '#adb5bd', w: '#e9ecef', k: INK, emblem: [
      '....w.....',
      '...www....',
      '...www....',
      '.wwwkwww..',
      'wwwkkkwww.',
      '.wwwkwww..',
      '...www....',
      '...www....',
      '....w.....',
      '..........',
    ] },
  ];

  function crest(team, cls) {
    const c = CRESTS[team] || CRESTS[0];
    const rows = SHIELD.map((r) => r.split(''));
    c.emblem.forEach((line, y) => {
      for (let x = 0; x < line.length; x++) if (line[x] !== '.') rows[5 + y][4 + x] = line[x];
    });
    return art(rows.map((r) => r.join('')), { o: INK, P: c.P, D: c.D, S: c.S, c: c.c, w: c.w, k: c.k }, 'crest' + (cls ? ' ' + cls : ''));
  }

  /* The six grounds' swatches, in pitch-select order (match.js names them): grass, dirt, sand, a rocky pitch full of
   * stones to trip on, concrete, ice. Drawn for this launcher. */
  const GROUNDS = [
    { look: 'grass', a: '#2f9e48', b: '#278a3d' },
    { look: 'dirt', a: '#9c6b43', b: '#845832', c: '#b88a5e', line: '#f3e6cc' },
    { look: 'sand', a: '#d9b166', b: '#bf9650', c: '#efd59e' },
    { look: 'rocky', a: '#7f6c5c', b: '#695747', c: '#b5ada3', line: '#f3e6cc' },
    { look: 'concrete', a: '#979da4', b: '#7a8087', c: '#b3b8bd' },
    { look: 'ice', a: '#cfe9f7', b: '#9fc8e2', c: '#ffffff', line: '#4f7fa8' },
  ];
  const STONES = [[6, 7, 2.6, 1.8], [15, 22, 2, 1.4], [33, 6, 3, 2], [41, 21, 2.3, 1.6], [19, 11, 1.6, 1.2], [8, 25, 1.8, 1.3],
    [30, 24, 2.4, 1.6], [43, 10, 1.6, 1.2], [27, 16, 1.4, 1]];

  function ground(index, cls) {
    const g = GROUNDS[index] || GROUNDS[0];
    const svg = el('svg', { viewBox: '0 0 48 30', class: 'swatch' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true', focusable: 'false', preserveAspectRatio: 'xMidYMid slice' });
    const add = (name, attrs) => {
      const e = el(name, attrs);
      svg.append(e);
      return e;
    };
    let seed = index * 97 + 13;
    const specks = (n, colour) => {
      let d = '';
      for (let i = 0; i < n; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        d += 'M' + (seed % 48) + ' ' + ((seed >> 8) % 30) + 'h1v1h-1z';
      }
      add('path', { d, fill: colour, 'shape-rendering': 'crispEdges' });
    };
    add('rect', { width: 48, height: 30, fill: g.a });
    if (g.look === 'grass') {
      let d = '';
      for (let x = 6; x < 48; x += 12) d += 'M' + x + ' 0h6v30h-6z';
      add('path', { d, fill: g.b, 'shape-rendering': 'crispEdges' });
    } else if (g.look === 'dirt') {
      specks(64, g.b);
      specks(20, g.c);
    } else if (g.look === 'sand') {
      let d = '';
      for (let y = 4; y < 30; y += 6) {
        d += 'M0 ' + y;
        for (let x = 0; x < 48; x += 6) d += 'q1.5 -1.5 3 0q1.5 1.5 3 0';
      }
      add('path', { d, fill: 'none', stroke: g.b, 'stroke-width': 0.9 });
      specks(16, g.c);
    } else if (g.look === 'rocky') {
      specks(34, g.b);
      for (const [x, y, rx, ry] of STONES) {
        add('ellipse', { cx: x, cy: y, rx, ry, fill: g.c, stroke: '#4a3f35', 'stroke-width': 0.7 });
        add('ellipse', { cx: x - rx * 0.3, cy: y - ry * 0.35, rx: rx * 0.35, ry: ry * 0.3, fill: '#ddd7cf' });
      }
    } else if (g.look === 'concrete') {
      add('path', { d: 'M12 0v30M36 0v30M0 10h48M0 20h48', stroke: g.b, 'stroke-width': 0.8, fill: 'none' });
      specks(18, g.c);
      add('path', { d: 'M30 3l2 3-1.5 3 3 2.5 1 4M8 14l2.5 2 0.5 3.5 3 1.5', stroke: '#62686e', 'stroke-width': 0.6, fill: 'none' });
    } else if (g.look === 'ice') {
      add('path', { d: 'M8 0h5l-9 30h-5zM27 0h3l-9 30h-3zM43 0h4l-9 30h-4z', fill: g.c, opacity: 0.5 });
      add('path', { d: 'M33 3l2.5 4-2 3.5 3.5 2.5M10 17l3 2 1 4 3 1M40 22l-3 2 1 3', stroke: g.b, 'stroke-width': 0.7, fill: 'none' });
    }
    const line = { fill: 'none', stroke: g.line || '#f7f3e6', 'stroke-width': 1.4 };
    add('rect', Object.assign({ x: 2, y: 2, width: 44, height: 26 }, line));
    add('line', Object.assign({ x1: 24, y1: 2, x2: 24, y2: 28 }, line));
    add('circle', Object.assign({ cx: 24, cy: 15, r: 5 }, line));
    return svg;
  }

  window.NSR_PIXEL = { compose, supports, text, led, art, icon, jersey, crest, ground, INK, CHALK };
})();
