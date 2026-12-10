/* stadium.js - the backdrop: a floodlit stadium at night, drawn at a low resolution and shown with big square
 * pixels. Procedural and original: sky, floodlights, a crowd that does the wave, scrolling LED boards, the pitch.
 * With prefers-reduced-motion it is drawn once and stays still.
 */
(function () {
  'use strict';

  const canvas = document.getElementById('stadium');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const P = window.NSR_PIXEL;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  const shade = (hex, f) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('');
  const dimAll = (list, f) => list.map((c) => shade(c, f));

  const C = {
    sky: ['#04061a', '#070a24', '#0b1031', '#10163f'],
    star: '#aab4ff', tower: '#161c48', towerEdge: '#252d6b', lamp: '#fff8d8', lampDim: '#d9c97a',
    wall: '#0a0e2a', tier: '#131942', tierEdge: '#1d255c', roof: '#05071a',
    skin: dimAll(['#f1c9a0', '#d9a06b', '#a8693e', '#f6dcc0', '#7a4a2a'], 0.62),
    home: dimAll(['#e03131', '#e03131', '#f7f3e6', '#c92a2a', '#ff8787'], 0.62),
    away: dimAll(['#1c7ed6', '#1c7ed6', '#f7f3e6', '#1864ab', '#74c0fc'], 0.62),
    mixed: dimAll(['#ffd43b', '#f7f3e6', '#8d96c9', '#e03131', '#1c7ed6', '#51cf66'], 0.62),
    board: '#05060f', boardEdge: '#1b2250', led: '#ffb627',
    grassA: [47, 158, 72], grassB: [39, 138, 61], line: '#d5dfcc',
  };

  let W = 0, H = 0, k = 3, yS = 0, yA = 0, yP = 0;
  let layerAll = null, layerStands = null, layerBanners = null, layerLight = null, ledStrip = null, people = [];
  let rnd = seeded(7);
  let raf = 0, lastDraw = 0, running = false;

  function seeded(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  const pick = (list) => list[Math.floor(rnd() * list.length)];

  function off(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];

  function sky(g) {
    const img = g.createImageData(W, Math.max(1, yS));
    const rgb = C.sky.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
    for (let y = 0; y < yS; y++) {
      const f = (y / Math.max(1, yS)) * (rgb.length - 1);
      const i = Math.min(rgb.length - 2, Math.floor(f)), frac = f - i;
      for (let x = 0; x < W; x++) {
        const c = frac * 16 > BAYER[y & 3][x & 3] ? rgb[i + 1] : rgb[i];
        const o = (y * W + x) * 4;
        img.data[o] = c[0];
        img.data[o + 1] = c[1];
        img.data[o + 2] = c[2];
        img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    for (let n = 0; n < W / 9; n++) {
      g.fillStyle = rnd() < 0.3 ? '#ffffff' : C.star;
      g.fillRect(Math.floor(rnd() * W), Math.floor(rnd() * yS * 0.8), 1, 1);
    }
  }

  function tower(g, x, big) {
    const lw = big ? 13 : 9, lh = big ? 6 : 4, top = big ? 3 : Math.max(3, yS - 10);
    const lx = Math.round(x - lw / 2);
    g.fillStyle = C.tower;
    g.fillRect(Math.round(x) - 1, top + lh, 2, yA - top - lh);
    g.fillStyle = C.towerEdge;
    g.fillRect(Math.round(x), top + lh, 1, yA - top - lh);
    g.fillStyle = C.tower;
    g.fillRect(lx - 1, top - 1, lw + 2, lh + 2);
    for (let yy = 0; yy < lh; yy++)
      for (let xx = 0; xx < lw; xx++) {
        g.fillStyle = (xx + yy) % 2 ? C.lampDim : C.lamp;
        g.fillRect(lx + xx, top + yy, 1, 1);
      }
    return { x, y: top + lh / 2, w: lw };
  }

  function glow(g, lamp) {
    const r = lamp.w * 4;
    const grad = g.createRadialGradient(lamp.x, lamp.y, 1, lamp.x, lamp.y, r);
    grad.addColorStop(0, 'rgba(255,248,216,0.5)');
    grad.addColorStop(0.35, 'rgba(255,236,170,0.14)');
    grad.addColorStop(1, 'rgba(255,236,170,0)');
    g.fillStyle = grad;
    g.fillRect(lamp.x - r, lamp.y - r, r * 2, r * 2);
  }

  function beam(g, lamp, toX) {
    const grad = g.createLinearGradient(0, lamp.y, 0, H);
    grad.addColorStop(0, 'rgba(255,244,200,0.10)');
    grad.addColorStop(1, 'rgba(255,244,200,0.0)');
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(lamp.x - 2, lamp.y);
    g.lineTo(lamp.x + 2, lamp.y);
    g.lineTo(toX + W * 0.16, H);
    g.lineTo(toX - W * 0.16, H);
    g.closePath();
    g.fill();
  }

  /* The floodlights' light is its own layer, added on top: the wave redraws a strip under it. */
  function light(g, sx, sy, sw, sh) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.drawImage(layerLight, sx, sy, sw, sh, sx, sy, sw, sh);
    g.restore();
  }

  function stands(g) {
    g.fillStyle = C.roof;
    g.fillRect(0, yS - 2, W, 2);
    g.fillStyle = C.wall;
    g.fillRect(0, yS, W, yA - yS);
    for (let y = yS + 3; y < yA; y += 3) {
      g.fillStyle = C.tier;
      g.fillRect(0, y, W, 1);
    }
    g.fillStyle = C.tierEdge;
    g.fillRect(0, yA - 1, W, 1);
  }

  function crowdPlan() {
    people = [];
    for (let y = yS + 6; y < yA - 1; y += 3)
      for (let x = (y / 3) & 1; x < W; x += 2) {
        if (rnd() < 0.1) continue;
        const side = x / W;
        const team = side < 0.36 ? C.home : side > 0.64 ? C.away : rnd() < 0.5 ? C.mixed : side < 0.5 ? C.home : C.away;
        people.push({ x, y, skin: pick(C.skin), shirt: pick(team) });
      }
  }

  /* One supporter: a head over a shirt; standing up for the wave (lift 1), arms up at its crest (lift 2). */
  function person(g, p, lift) {
    const up = lift ? 1 : 0;
    g.fillStyle = p.skin;
    g.fillRect(p.x, p.y - 2 - up, 1, 1);
    g.fillStyle = p.shirt;
    g.fillRect(p.x, p.y - 1 - up, 1, 1 + up);
    if (lift > 1) g.fillRect(p.x, p.y - 4, 1, 1);
  }

  function banner(g, x, word, colour, edge) {
    const bm = P.compose(word, false, 1);
    const w = bm.w + 6, h = 11, y = yA - h - 3;
    g.fillStyle = '#05071a';
    g.fillRect(x - 1, y + 1, w + 2, h);
    g.fillStyle = colour;
    g.fillRect(x, y, w, h);
    g.fillStyle = edge;
    g.fillRect(x, y, w, 1);
    g.fillRect(x, y + h - 1, w, 1);
    g.fillStyle = '#f7f3e6';
    for (let yy = 0; yy < bm.h; yy++)
      for (let xx = 0; xx < bm.w; xx++) if (bm.bits[yy * bm.w + xx]) g.fillRect(x + 3 + xx, y + 2 + yy, 1, 1);
  }

  function pitch(g) {
    const h = H - yP;
    const img = g.createImageData(W, h);
    const half = (t) => W * 0.5 * (0.9 + 0.55 * t);
    for (let y = 0; y < h; y++) {
      const t = y / h, hw = half(t), shade = 0.6 + 0.25 * t;
      for (let x = 0; x < W; x++) {
        const u = (x + 0.5 - W / 2) / hw;
        const col = Math.floor((u + 3) * 6.5) & 1 ? C.grassA : C.grassB;
        const i = (y * W + x) * 4;
        img.data[i] = col[0] * shade;
        img.data[i + 1] = col[1] * shade;
        img.data[i + 2] = col[2] * shade;
        img.data[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, yP);
    g.fillStyle = C.line;
    const seen = new Set();
    const plot = (u, t) => {
      const x = Math.round(W / 2 + u * half(t)), y = Math.round(yP + t * h);
      const key = x + ',' + y;
      if (x < 0 || x >= W || y < yP || y >= H || seen.has(key)) return;
      seen.add(key);
      g.fillRect(x, y, 1, 1);
    };
    const line = (u0, t0, u1, t1) => {
      const n = Math.ceil(Math.max(Math.abs(u1 - u0) * W, Math.abs(t1 - t0) * h) * 1.5) + 1;
      for (let i = 0; i <= n; i++) plot(u0 + ((u1 - u0) * i) / n, t0 + ((t1 - t0) * i) / n);
    };
    line(-1.6, 0.04, 1.6, 0.04);
    line(0, 0.04, 0, 1);
    for (const s of [-1, 1]) {
      line(s, 0.04, s, 1);
      line(s * 0.71, 0.2, s * 0.71, 0.92);
      line(s, 0.2, s * 0.71, 0.2);
      line(s, 0.92, s * 0.71, 0.92);
      line(s * 0.89, 0.38, s * 0.89, 0.74);
      line(s, 0.38, s * 0.89, 0.38);
      line(s, 0.74, s * 0.89, 0.74);
    }
    for (let a = 0; a < Math.PI * 2; a += 0.004) plot(Math.cos(a) * 0.16, 0.56 + Math.sin(a) * 0.27);
    g.fillRect(Math.round(W / 2) - 1, Math.round(yP + 0.56 * h), 2, 1);
  }

  function ledText() {
    const msg = '   NEKKETSU SOCCER RECOMP   *   HOT-BLOODED FOOTBALL   *   NO SLOWDOWN   *   NO FLICKER   *   KICK OFF!   *';
    const bm = P.compose(msg, false, 1);
    const c = off(bm.w, 7);
    const g = c.getContext('2d');
    g.fillStyle = C.led;
    for (let y = 0; y < 7; y++)
      for (let x = 0; x < bm.w; x++) if (bm.bits[y * bm.w + x]) g.fillRect(x, y, 1, 1);
    return c;
  }

  function build() {
    rnd = seeded(7);
    yS = Math.round(H * 0.15);
    yA = Math.round(H * 0.4);
    yP = yA + 9;

    layerStands = off(W, H);
    const s = layerStands.getContext('2d');
    sky(s);
    const lamps = [tower(s, W * 0.07, true), tower(s, W * 0.93, true), tower(s, W * 0.3, false), tower(s, W * 0.7, false)];
    stands(s);

    layerBanners = off(W, H);
    const b = layerBanners.getContext('2d');
    banner(b, Math.round(W * 0.15), 'FIGHT!', '#c92a2a', '#ff8787');
    banner(b, Math.round(W * 0.75), 'GO GO!', '#1864ab', '#74c0fc');

    crowdPlan();
    ledStrip = ledText();

    layerLight = off(W, H);
    const l = layerLight.getContext('2d');
    for (const lamp of lamps) glow(l, lamp);
    beam(l, lamps[0], W * 0.3);
    beam(l, lamps[1], W * 0.7);

    layerAll = off(W, H);
    const a = layerAll.getContext('2d');
    a.drawImage(layerStands, 0, 0);
    for (const p of people) person(a, p, 0);
    a.drawImage(layerBanners, 0, 0);
    a.fillStyle = C.boardEdge;
    a.fillRect(0, yA, W, 9);
    a.fillStyle = C.board;
    a.fillRect(0, yA + 1, W, 7);
    pitch(a);
    light(a, 0, 0, W, H);
  }

  function frame(now) {
    ctx.drawImage(layerAll, 0, 0);
    const moving = !still.matches;
    const t = now / 1000;
    if (moving) {
      const cycle = t % 16;
      if (cycle < 8) {
        const wx = (cycle / 8) * (W + 80) - 40;
        const x0 = Math.max(0, Math.floor(wx - 22)), x1 = Math.min(W, Math.ceil(wx + 22));
        if (x1 > x0) {
          ctx.drawImage(layerStands, x0, yS, x1 - x0, yA - 1 - yS, x0, yS, x1 - x0, yA - 1 - yS);
          for (const p of people) {
            if (p.x < x0 || p.x >= x1) continue;
            const d = Math.abs(p.x - wx);
            person(ctx, p, d < 5 ? 2 : d < 16 ? 1 : 0);
          }
          ctx.drawImage(layerBanners, x0, yS, x1 - x0, yA - yS, x0, yS, x1 - x0, yA - yS);
          light(ctx, x0, yS, x1 - x0, yA - yS);
        }
      }
      for (let n = 0; n < 2; n++) {
        if (Math.random() < 0.55) {
          const p = people[Math.floor(Math.random() * people.length)];
          if (p) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(p.x, p.y - 2, 1, 1);
          }
        }
      }
    }
    const shift = moving ? Math.floor(t * 14) % ledStrip.width : 0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, yA + 1, W, 7);
    ctx.clip();
    for (let x = -shift; x < W; x += ledStrip.width) ctx.drawImage(ledStrip, x, yA + 1);
    ctx.restore();
  }

  function loop(now) {
    raf = 0;
    if (!running || paused) return;
    if (now - lastDraw >= 50) {
      lastDraw = now;
      frame(now);
    }
    if (!still.matches && !document.hidden) raf = requestAnimationFrame(loop);
  }

  function resize() {
    const vw = window.innerWidth, vh = window.innerHeight;
    const nk = Math.max(3, Math.floor(Math.min(vw / 360, vh / 220)));
    const nw = Math.ceil(vw / nk), nh = Math.ceil(vh / nk);
    canvas.style.width = nw * nk + 'px';
    canvas.style.height = nh * nk + 'px';
    if (nw === W && nh === H && nk === k && layerAll) return;
    k = nk;
    W = nw;
    H = nh;
    canvas.width = W;
    canvas.height = H;
    build();
    frame(performance.now());
  }

  /* Not drawn while a painted scene covers it. */
  let paused = false;
  function pause(on) {
    paused = !!on;
    if (!paused && running && !raf && !still.matches && !document.hidden) raf = requestAnimationFrame(loop);
  }

  function start() {
    running = true;
    resize();
    if (!raf && !still.matches) raf = requestAnimationFrame(loop);
  }

  /* At once, not later: the window may be shown (or a screenshot taken) right after it changed size. */
  window.addEventListener('resize', () => { if (running) resize(); });
  document.addEventListener('visibilitychange', () => {
    if (running && !document.hidden && !raf && !still.matches) raf = requestAnimationFrame(loop);
  });
  const onMotionPref = () => {
    if (!running) return;
    frame(performance.now());
    if (!still.matches && !raf) raf = requestAnimationFrame(loop);
  };
  if (still.addEventListener) still.addEventListener('change', onMotionPref);

  window.NSR_STADIUM = { start, pause };
})();
