/* assets.js - the launcher's painted art and its sounds (assets/img, assets/audio), with their manifests.
 *
 * Every file is optional: until it exists, or if it fails to load, the screens keep their CSS, SVG and pixel art.
 * A picture that loaded marks <html> with art-<name>, a missing one with no-<name>. The first screen's pictures load
 * at once (warm), the others while the launcher idles (idle). Manifests are read leniently: the art and sound agents
 * describe sizes, the TV's screen rectangle, the pad's button centres, durations, loop points and volumes.
 */
(function () {
  'use strict';

  const IMG = 'assets/img/', AUD = 'assets/audio/';
  const known = {}, loading = {}, sizes = {};
  let imgMan = null, audMan = null;

  function xhr(url, type) {
    return new Promise((resolve) => {
      try {
        const x = new XMLHttpRequest();
        x.open('GET', url);
        x.responseType = type;
        x.onload = () => resolve(x.status === 200 || (x.status === 0 && x.response) ? x.response : null);
        x.onerror = () => resolve(null);
        x.send();
      } catch (_) {
        resolve(null);
      }
    });
  }

  /* fetch where it works (the launcher, a web server); XHR for a page opened from the disk */
  const getJSON = (url) => fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => xhr(url, 'json'));
  const bytes = (url) => fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => xhr(url, 'arraybuffer'));

  /* ---------- lenient manifest reading ---------- */

  const FILEISH = /\.(webp|png|jpe?g|avif|ogg|opus|oga|mp3|wav|m4a|flac)$/i;
  const stem = (s) => String(s || '').toLowerCase().replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/, '');

  function entries(man) {
    const out = [];
    const visit = (obj, depth) => {
      if (!obj || typeof obj !== 'object' || depth > 4) return;
      if (Array.isArray(obj)) {
        for (const v of obj) if (v && typeof v === 'object') out.push([v.file || v.name || v.id || v.path || '', v]);
        return;
      }
      for (const [k, v] of Object.entries(obj)) {
        if (!v || typeof v !== 'object') continue;
        const looksLikeFile = FILEISH.test(k) || (!Array.isArray(v) && (v.file || v.path || v.duration != null || v.width != null || v.size != null || v.bytes != null));
        if (looksLikeFile && !Array.isArray(v)) out.push([k, v]);
        else visit(v, depth + 1);
      }
    };
    visit(man, 0);
    return out;
  }

  function find(man, name) {
    for (const [k, v] of entries(man)) {
      const f = v.file || v.path || (FILEISH.test(k) ? k : '');
      if (stem(f || k) === name || stem(k) === name || stem(v.name) === name || stem(v.id) === name) return Object.assign({}, v, { file: f || null });
    }
    return null;
  }

  function dims(e) {
    if (!e) return null;
    const s = e.size || e.dimensions || e.resolution;
    if (Array.isArray(s) && s.length >= 2) return { w: +s[0], h: +s[1] };
    if (typeof s === 'string') {
      const m = /(\d+)\s*[x×*]\s*(\d+)/.exec(s);
      if (m) return { w: +m[1], h: +m[2] };
    }
    if (s && typeof s === 'object' && (s.width || s.w)) return { w: +(s.width || s.w), h: +(s.height || s.h) };
    if (e.width && e.height) return { w: +e.width, h: +e.height };
    if (e.w && e.h) return { w: +e.w, h: +e.h };
    return null;
  }

  function rect(r) {
    if (!r) return null;
    if (Array.isArray(r)) return r.length >= 4 && r.slice(0, 4).every((n) => Number.isFinite(+n)) ? { x: +r[0], y: +r[1], w: +r[2], h: +r[3] } : null;
    if (typeof r === 'string') {
      const m = r.match(/-?\d+(\.\d+)?/g);
      return m && m.length >= 4 ? { x: +m[0], y: +m[1], w: +m[2], h: +m[3] } : null;
    }
    if (typeof r !== 'object') return null;
    const pick = (...keys) => { for (const k of keys) if (r[k] != null && Number.isFinite(+r[k])) return +r[k]; return null; };
    const x = pick('x', 'left', 'x1', 'x0'), y = pick('y', 'top', 'y1', 'y0');
    let w = pick('w', 'width'), h = pick('h', 'height');
    const x2 = pick('x2', 'right'), y2 = pick('y2', 'bottom');
    if (w == null && x2 != null && x != null) w = x2 - x;
    if (h == null && y2 != null && y != null) h = y2 - y;
    return [x, y, w, h].every((n) => n != null && Number.isFinite(n)) && w > 0 && h > 0 ? { x, y, w, h } : null;
  }

  function point(p) {
    if (!p) return null;
    if (Array.isArray(p) && p.length >= 2) return { x: +p[0], y: +p[1] };
    if (typeof p === 'object') {
      const x = p.x != null ? p.x : p.cx != null ? p.cx : p.centerX, y = p.y != null ? p.y : p.cy != null ? p.cy : p.centerY;
      if (x != null && y != null) return { x: +x, y: +y, r: p.r != null ? +p.r : p.radius != null ? +p.radius : null };
    }
    return null;
  }

  /* The first value under a key matching `re`, anywhere in `obj`, that `conv` accepts. */
  function deep(obj, re, conv, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 5) return null;
    for (const [k, v] of Object.entries(obj)) {
      if (re.test(k)) {
        const c = conv(v);
        if (c) return c;
      }
    }
    for (const v of Object.values(obj)) {
      const c = deep(v, re, conv, (depth || 0) + 1);
      if (c) return c;
    }
    return null;
  }

  /* ---------- pictures ---------- */

  function imgFile(name) {
    const e = imgMan && find(imgMan, name);
    return e && e.file ? e.file.replace(/^.*[\\/]/, '') : name + '.webp';
  }

  const url = (name) => IMG + imgFile(name);

  function mark(name, ok) {
    known[name] = ok;
    const root = document.documentElement;
    root.classList.toggle('art-' + name, ok);
    root.classList.toggle('no-' + name, !ok);
    window.dispatchEvent(new CustomEvent('nsr-art', { detail: { name, ok } }));
  }

  function img(name) {
    if (loading[name]) return loading[name];
    loading[name] = ready.then(() => new Promise((resolve) => {
      const im = new Image();
      im.decoding = 'async';
      im.onload = () => {
        sizes[name] = { w: im.naturalWidth, h: im.naturalHeight };
        mark(name, true);
        resolve(im);
      };
      im.onerror = () => {
        mark(name, false);
        resolve(null);
      };
      im.src = url(name);
    }));
    return loading[name];
  }

  /* <img data-art="name"> gets its source once the picture loaded, so a missing file never shows a broken icon. */
  function bind(root) {
    for (const el of (root || document).querySelectorAll('img[data-art]')) {
      if (el.dataset.artBound) continue;
      el.dataset.artBound = '1';
      img(el.dataset.art).then((im) => {
        if (!im) return;
        el.src = im.src;
        el.classList.add('on');
      });
    }
  }

  /* A fresh <img> for a picture, or null when it is known to be missing (callers then draw their own). */
  function make(name, cls) {
    if (known[name] === false) return null;
    const el = document.createElement('img');
    el.alt = '';
    el.className = (cls ? cls + ' ' : '') + 'art-img';
    el.decoding = 'async';
    el.draggable = false;
    if (known[name]) {
      el.src = url(name);
      el.classList.add('on');
    } else
      img(name).then((im) => {
        if (im) {
          el.src = im.src;
          el.classList.add('on');
        } else el.remove();
      });
    return el;
  }

  const warm = (names) => Promise.all(names.map(img));

  function idle(names) {
    const queue = names.slice();
    const next = () => {
      const batch = queue.splice(0, 2);
      if (!batch.length) return;
      Promise.all(batch.map(img)).then(() => schedule(next));
    };
    const schedule = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 800 }) : setTimeout(fn, 60));
    schedule(next);
  }

  function size(name) {
    return sizes[name] || dims(imgMan && find(imgMan, name)) || DEFAULT_SIZE[name] || null;
  }

  const DEFAULT_SIZE = { 'crt-room': { w: 1920, h: 1088 }, keyart: { w: 1920, h: 1088 }, controller: { w: 1300, h: 800 } };

  /* The TV's screen in crt-room pixels: the manifest's, or a guess (centre-right) until it is there. */
  function screen() {
    const e = imgMan && find(imgMan, 'crt-room');
    const raw = e && (e.screen || e.screenRect || e.tv || e.crt);
    const r = e && (rect(raw) || deep(e, /screen|crt|tv/i, rect) || rect(e.rect));
    if (!r) return { x: 1090, y: 300, w: 560, h: 420, guess: true };
    const extra = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    r.radius = Number.isFinite(+extra.radius) ? +extra.radius : null;
    r.inner = rect(extra.inner || extra.safe || null);
    return r;
  }

  /* The pad's buttons in controller pixels: up, down, left, right, a, b, select, start. */
  const BUTTON_NAMES = {
    up: /^(d-?pad)?[-_ ]?up$|dpad[-_ ]?up|^up$/i,
    down: /^(d-?pad)?[-_ ]?down$|dpad[-_ ]?down|^down$/i,
    left: /^(d-?pad)?[-_ ]?left$|dpad[-_ ]?left|^left$/i,
    right: /^(d-?pad)?[-_ ]?right$|dpad[-_ ]?right|^right$/i,
    a: /^(button[-_ ]?)?a$|^a[-_ ]?button$|^btn[-_ ]?a$/i,
    b: /^(button[-_ ]?)?b$|^b[-_ ]?button$|^btn[-_ ]?b$/i,
    select: /select/i,
    start: /start/i,
  };

  function buttons() {
    const e = imgMan && find(imgMan, 'controller');
    const out = {};
    let src = e && deep(e, /button|centre|center|hotspot/i, (v) => (v && typeof v === 'object' ? v : null));
    if (src && Array.isArray(src)) {
      const o = {};
      for (const b of src) if (b && (b.name || b.id || b.button)) o[b.name || b.id || b.button] = b;
      src = o;
    }
    if (src)
      for (const [k, v] of Object.entries(src)) {
        const p = point(v);
        if (!p) continue;
        for (const [act, re] of Object.entries(BUTTON_NAMES)) if (!out[act] && re.test(k)) out[act] = p;
        if (/^d-?pad$|^cross$|^dpad[-_ ]?cent(er|re)$/i.test(k)) out.dpad = p;
      }
    if (out.dpad && !(out.up && out.down && out.left && out.right)) {
      const d = out.dpad, r = d.r || (size('controller') || DEFAULT_SIZE.controller).w * 0.045;
      out.up = out.up || { x: d.x, y: d.y - r };
      out.down = out.down || { x: d.x, y: d.y + r };
      out.left = out.left || { x: d.x - r, y: d.y };
      out.right = out.right || { x: d.x + r, y: d.y };
    }
    const guess = { up: { x: 300, y: 340 }, down: { x: 300, y: 500 }, left: { x: 220, y: 420 }, right: { x: 380, y: 420 },
      select: { x: 560, y: 470 }, start: { x: 720, y: 470 }, b: { x: 905, y: 455 }, a: { x: 1060, y: 455 } };
    for (const k of Object.keys(guess)) if (!out[k]) {
      out[k] = guess[k];
      out.guess = true;
    }
    return out;
  }

  /* ---------- sounds ---------- */

  function audioEntry(name) {
    return audMan && find(audMan, name);
  }

  function audioUrls(name) {
    const e = audioEntry(name);
    if (e && e.file) return [AUD + e.file.replace(/^.*[\\/]/, '')];
    return [AUD + name + '.ogg', AUD + name + '.opus', AUD + name + '.mp3'];
  }

  const ready = Promise.all([
    getJSON(IMG + 'manifest.json').then((m) => { imgMan = m; }),
    getJSON(AUD + 'manifest.json').then((m) => { audMan = m; }),
  ]).catch(() => {});

  window.NSR_ASSETS = {
    ready, img, bind, make, warm, idle, url, size, screen, buttons, audioEntry, audioUrls, bytes,
    has: (name) => known[name],
    manifests: () => ({ img: imgMan, audio: audMan }),
  };
})();
