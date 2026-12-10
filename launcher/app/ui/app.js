/* app.js - the launcher's screens and everything they do.
 *
 * Talks to the Rust side only through window.__TAURI__ (core.invoke, event.listen) with the commands and events of
 * the launcher contract. In a plain browser, without Tauri, mock.js stands in for it so every screen can be previewed.
 * Plays well with a mouse, a keyboard (arrows move, Enter chooses, Esc goes back) and a gamepad (D-pad or stick
 * moves, A chooses, B goes back, LB/RB switch the player on the controls screen).
 */
(function () {
  'use strict';

  const P = window.NSR_PIXEL, K = window.NSR_KEYS, SND = window.NSR_SOUND;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  const ACTIONS = ['up', 'down', 'left', 'right', 'a', 'b', 'start', 'select'];
  const ACTION_NAME = { up: 'Up', down: 'Down', left: 'Left', right: 'Right', a: 'Pass', b: 'Shoot', start: 'Start', select: 'Select' };
  const ACTION_NOTE = { a: 'A', b: 'B' };
  const SHAPES = [
    { value: '4:3', name: 'Original', ratio: '4:3', ar: '4 / 3' },
    { value: 'wide', name: 'Widescreen', ratio: '16:9', ar: '16 / 9' },
    { value: '21:9', name: 'Ultrawide', ratio: '21:9', ar: '21 / 9' },
    { value: '32:9', name: 'Super ultrawide', ratio: '32:9', ar: '32 / 9' },
  ];
  const SOURCES = [
    [{ v: '1', name: 'Keyboard or gamepad' }, { v: '2', name: 'Gamepad only' }],
    [{ v: '2', name: 'Gamepad' }, { v: '1', name: 'Keyboard' }, { v: '0', name: 'Nobody' }],
  ];
  const SCREENS = { 'first-run': 'scr-first', home: 'scr-home', settings: 'scr-settings', controls: 'scr-controls', browse: 'scr-browse', room: 'scr-room' };
  const TEAM = { home: ['#e03131', '#a51d1d'], away: ['#1c7ed6', '#0f4f8f'] };
  const MATCH = window.NSR_MATCH || { TEAMS: [], GROUNDS: [] };
  const TEAM_COUNT = MATCH.TEAMS.length || 5, GROUND_COUNT = MATCH.GROUNDS.length || 6;

  let invoke = null, listen = null;

  const S = {
    booted: false, status: null, settings: null, screen: null, lastFocus: {},
    rooms: [], room: null, roomKey: null, hostInfo: null, joinVia: null, chatSig: '',
    ctrlPlayer: 0, capture: null, swallowKeyUp: null, match: null, matchTimer: 0, endedAt: -1e9, refreshQueued: false, refreshedAt: -1e9,
    mySeat: undefined, enteredByMe: false, teamChangeAt: -1e9, result: null, awaitResult: false, awaitUntil: 0, kickAtMs: -1, playMarkAt: -1, matchReason: null,
    running: false, busy: new Set(), roomNameTouched: false, whistleAt: 0, padHeldKey: '',
  };

  /* ---------- small helpers ---------- */

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props)
      for (const k in props) {
        const v = props[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
      }
    for (const kid of kids.flat(3)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const isTyping = (el) => !!el && el.matches && el.matches('input[type="text"], input:not([type]), textarea');
  const isRange = (el) => !!el && el.matches && el.matches('input[type="range"]');

  /* The match a room chose (contract section 6), with the defaults for rules from an older program. */
  const inRange = (v, n, usual) => (Number.isInteger(v) && v >= 0 && v < n ? v : usual);
  const teamInfo = (i) => MATCH.TEAMS[i] || { jp: '', name: 'Team ' + (Number(i) + 1) };
  const groundName = (i) => (MATCH.GROUNDS[i] && MATCH.GROUNDS[i].name) || 'Pitch ' + (Number(i) + 1);
  const groundJp = (i) => (MATCH.GROUNDS[i] && MATCH.GROUNDS[i].jp) || '';
  /* A ground's names for a label: English, then the game's own Japanese. */
  const groundLabel = (i) => [h('b', { text: groundName(i) }), groundJp(i) ? h('span', { class: 'jp', lang: 'ja', text: groundJp(i) }) : null];
  const matchOf = (rules) => {
    const r = rules || {};
    return { home: inRange(r.homeTeam, TEAM_COUNT, 0), away: inRange(r.awayTeam, TEAM_COUNT, 1), ground: inRange(r.ground, GROUND_COUNT, 0) };
  };
  const fixture = (mt) => teamInfo(mt.home).name + ' vs ' + teamInfo(mt.away).name + ' on ' + groundName(mt.ground);
  const favouriteTeam = () => inRange(S.settings && S.settings.netplay && S.settings.netplay.team, TEAM_COUNT, 0);

  function errText(e) {
    if (typeof e === 'string') return e;
    if (e && typeof e.message === 'string') return e.message;
    try {
      return JSON.stringify(e);
    } catch (_) {
      return String(e);
    }
  }

  async function call(cmd, args) {
    try {
      return await invoke(cmd, args);
    } catch (e) {
      toast(errText(e) || 'Something went wrong.', 'error');
      throw e;
    }
  }
  const quietly = (p) => p.catch(() => null);

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('cannot load ' + src));
      document.head.append(s);
    });
  }

  /* ---------- pixel lettering in the markup ---------- */

  const PX = {
    logo: { bold: true, bands: [['#fffbea', 2], ['#ffe066', 2], ['#ffa94d', 3]], outline: P.INK, shadow: '#c92a2a', shadowOffset: [1, 1] },
    head: { bold: true, bands: [['#ffffff', 3], ['#f7f3e6', 2], ['#ded7c2', 2]], outline: P.INK },
    plain: { bold: true, bands: [['#ffffff', 3], ['#f7f3e6', 2], ['#ded7c2', 2]], outline: P.INK, shadow: '#000', shadowOffset: [1, 1] },
    menu: { bold: true },
    vs: { bold: true, fill: '#ffd43b', outline: P.INK, shadow: '#000', shadowOffset: [1, 1] },
    count: { bold: true, bands: [['#ffffff', 2], ['#ffe066', 2], ['#ffa94d', 3]], outline: P.INK, shadow: '#c92a2a', shadowOffset: [1, 1] },
    countBig: { big: true, class: 'big', bands: [['#ffffff', 3], ['#ffe066', 4], ['#ffa94d', 4]], outline: P.INK, shadow: '#c92a2a', shadowOffset: [1, 1] },
    title: { bold: true, bands: [['#ffffff', 2], ['#ffe066', 3], ['#ffa94d', 2]], outline: P.INK, shadow: '#000', shadowOffset: [1, 1] },
  };

  function pixelize(root) {
    for (const el of $$('[data-px]', root)) {
      if (el.dataset.pxDone) continue;
      const style = PX[el.dataset.pxStyle] || (el.classList.contains('pxh--plain') ? PX.plain : PX.head);
      const label = el.textContent.trim();
      el.textContent = '';
      if (label) el.append(h('span', { class: 'sr', text: label }));
      el.append(P.text(el.dataset.px, style));
      el.dataset.pxDone = '1';
    }
    for (const el of $$('[data-icon]', root)) {
      if (el.dataset.iconDone) continue;
      el.append(P.icon(el.dataset.icon));
      el.setAttribute('aria-hidden', 'true');
      el.dataset.iconDone = '1';
    }
    for (const el of $$('[data-shirt]', root)) {
      if (el.dataset.shirtDone) continue;
      const n = Number(el.dataset.shirt);
      const [c, d] = n === 1 ? TEAM.home : TEAM.away;
      el.append(P.jersey(n, c, d));
      el.setAttribute('aria-hidden', 'true');
      el.dataset.shirtDone = '1';
    }
  }

  /* ---------- toasts: a referee's card for each message ---------- */

  function toast(message, kind, opts) {
    const o = opts || {};
    const box = $('#toasts');
    const t = h('div', { class: 'toast toast--' + (kind || 'error'), role: kind === 'info' ? 'status' : 'alert' },
      h('span', { class: 'toast-card', 'aria-hidden': 'true' }),
      h('span', { class: 'toast-text', text: message }));
    if (o.action)
      t.append(h('button', { class: 'btn btn--small', type: 'button', onclick: (e) => { e.stopPropagation(); o.action.run(); drop(); } }, o.action.label));
    let gone = false;
    const drop = () => {
      if (gone) return;
      gone = true;
      t.classList.add('out');
      setTimeout(() => t.remove(), still.matches ? 0 : 260);
    };
    t.addEventListener('click', drop);
    box.append(t);
    while (box.children.length > 3) box.firstElementChild.remove();
    setTimeout(drop, o.ms || (kind === 'info' ? 3800 : 6500));
  }

  /* ---------- overlays ---------- */

  const overlays = [];

  function openOverlay(el, opts) {
    if (!overlays.some((o) => o.el === el)) overlays.push({ el, opts: opts || {}, from: document.activeElement });
    el.hidden = false;
    $('#app').inert = true;
    const f = el.querySelector('[data-default]') || focusables(el)[0];
    if (f) f.focus();
    renderHints();
  }

  function closeOverlay(el) {
    const i = overlays.findIndex((o) => o.el === el);
    el.hidden = true;
    if (i < 0) return;
    const [o] = overlays.splice(i, 1);
    if (!overlays.length) {
      $('#app').inert = false;
      if (o.from && document.contains(o.from) && !o.from.disabled && visible(o.from)) o.from.focus();
      else focusScreen(S.screen);
    } else {
      const top = overlays[overlays.length - 1].el;
      const f = focusables(top)[0];
      if (f) f.focus();
    }
    renderHints();
  }

  const topOverlay = () => (overlays.length ? overlays[overlays.length - 1] : null);

  function confirmBox(o) {
    return new Promise((resolve) => {
      const ov = $('#ov-confirm'), yes = $('#cf-yes'), no = $('#cf-no');
      $('#cf-h').textContent = o.title;
      $('#cf-t').textContent = o.text || '';
      yes.textContent = o.yes || 'Yes';
      yes.className = 'btn ' + (o.danger ? 'btn--danger' : 'btn--gold');
      no.textContent = o.no || 'No';
      no.hidden = !!o.alert;
      const done = (v) => {
        yes.onclick = no.onclick = null;
        closeOverlay(ov);
        resolve(v);
      };
      yes.onclick = () => done(true);
      no.onclick = () => done(false);
      openOverlay(ov, { cancel: () => done(false) });
      (o.alert ? yes : no).focus();
    });
  }

  /* ---------- screens ---------- */

  const screenEl = (name) => document.getElementById(SCREENS[name]);

  function wipe(swap, animate) {
    const w = $('#wipe');
    if (!animate || still.matches) {
      swap();
      return;
    }
    w.classList.remove('go');
    void w.offsetWidth;
    w.classList.add('go');
    setTimeout(swap, 230);
    setTimeout(() => w.classList.remove('go'), 520);
  }

  function go(name, opts) {
    const o = opts || {};
    if (S.screen === name && !o.force) return;
    const from = S.screen;
    if (from && screenEl(from)) {
      const a = document.activeElement;
      S.lastFocus[from] = a && screenEl(from).contains(a) ? a : null;
    }
    if (S.capture) cancelCapture();
    if (from === 'browse' && name !== 'browse') quietly(invoke('lobby_browse', { on: false }));
    if (name === 'browse' && from !== 'browse') quietly(call('lobby_browse', { on: true }));
    S.screen = name;
    S.untouched = true;
    if (name === 'browse' && from !== 'browse') S.rooms = [];
    wipe(() => {
      if (S.screen !== name) return;
      for (const n in SCREENS) {
        const el = screenEl(n), on = n === name;
        el.hidden = !on;
        el.inert = !on;
        el.classList.toggle('enter', on && !!from && !still.matches);
      }
      document.body.dataset.screen = name;
      render(name);
      focusScreen(name, o.focus);
      renderHints();
    }, !!from && !o.instant);
  }

  function render(name) {
    if (name === 'home') renderHome();
    else if (name === 'settings') renderSettings();
    else if (name === 'controls') renderControls();
    else if (name === 'browse') renderBrowse();
    else if (name === 'room') renderRoom();
    renderFooter();
  }

  function defaultFocus(name) {
    const scr = screenEl(name);
    if (!scr) return null;
    switch (name) {
      case 'home': {
        const c = $('#mi-continue');
        return !c.hidden && !c.disabled ? c : $('#mi-kickoff').disabled ? $('#mi-online') : $('#mi-kickoff');
      }
      case 'settings': return $('.shape[aria-checked="true"]') || $('.shape');
      case 'controls': return $('.ptab[aria-selected="true"]');
      case 'browse': return $('.room-row:not(.is-off)') || $('#host-btn');
      case 'room': {
        const r = $('#ready-btn');
        if (!r.disabled) return r;
        const k = $('#kickoff-btn');
        if (!k.hidden && !k.disabled) return k;
        return $('.seat .btn:not(:disabled)') || $('#chat-input');
      }
      default: return scr.querySelector('[data-default]') || focusables(scr)[0] || null;
    }
  }

  function focusScreen(name, target) {
    if (topOverlay()) return;
    const last = S.lastFocus[name];
    const el = target || (last && document.contains(last) && !last.disabled && visible(last) ? last : null) || defaultFocus(name);
    if (!el) return;
    el.focus({ preventScroll: false });
    if (document.activeElement !== el)
      requestAnimationFrame(() => {
        const a = document.activeElement;
        if (S.screen === name && !topOverlay() && (!a || a === document.body)) el.focus();
      });
  }

  function back() {
    const o = topOverlay();
    if (o) {
      if (o.opts.cancel) {
        SND.back();
        o.opts.cancel();
      }
      return;
    }
    if (S.capture) {
      cancelCapture();
      return;
    }
    if (S.screen === 'settings' || S.screen === 'controls' || S.screen === 'browse') {
      SND.back();
      go('home');
    } else if (S.screen === 'room') leaveRoom();
  }

  /* ---------- status, footer, home ---------- */

  function onStatus(st) {
    if (!st) return;
    const prev = S.status;
    S.status = st;
    renderHome();
    renderFooter();
    if (!S.booted) return;
    if (st.rom === 'missing' && S.screen !== 'first-run' && !S.room) go('first-run');
    else if (st.rom === 'ready' && S.screen === 'first-run') {
      const wait = prev && prev.rom === 'missing' ? 1100 : 0;
      setTimeout(() => { if (S.screen === 'first-run') go('home'); }, wait);
    }
  }

  function renderFooter() {
    const st = S.status;
    $('#ver').textContent = st ? 'Version ' + st.version + (st.build ? ' · build ' + st.build : '') : '';
    $('#ver').title = st && st.root ? 'Program folder: ' + st.root : '';
  }

  function renderHome() {
    const st = S.status;
    if (!st) return;
    const noEngine = st.engine === 'missing';
    const cont = $('#mi-continue');
    cont.hidden = !st.hasPlace;
    $('#mi-kickoff').disabled = noEngine;
    cont.disabled = noEngine;
    $('#engine-missing').hidden = !noEngine;
    renderNative(st.native);
    if (S.screen === 'home' && document.activeElement && document.activeElement.hidden) focusScreen('home');
  }

  function renderNative(n) {
    const box = $('#native');
    if (!n || n.state === 'unavailable') {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.dataset.state = n.state;
    const total = Math.max(0, n.total | 0), done = Math.min(total, Math.max(0, n.done | 0));
    const pct = total ? Math.round((done * 100) / total) : 0;
    const more = $('#native-more');
    more.replaceChildren();
    let text = '', count = '';
    if (n.state === 'waiting') {
      text = 'Getting ready to prepare the game for this computer…';
      more.append('You can play now.');
    } else if (n.state === 'compiling') {
      text = 'Preparing the game for this computer';
      count = total ? done + ' / ' + total : '';
      more.append('You can play now; this goes on in the background.');
    } else if (n.state === 'done') {
      text = 'The game is prepared for this computer.';
    } else if (n.state === 'failed') {
      text = 'Preparing the game for this computer did not work. The game still plays.';
      if (n.message) more.append(h('span', { text: n.message }));
      more.append(h('button', { class: 'btn btn--small btn--ghost', type: 'button', onclick: () => quietly(call('open_folder', { what: 'diagnostics' })) }, 'Diagnostics'));
    }
    $('#native-text').textContent = text;
    $('#native-count').textContent = count;
    $('#native-fill').style.setProperty('--p', pct + '%');
    const bar = $('#native-bar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(total || 100));
    bar.setAttribute('aria-valuenow', String(done));
  }

  async function play(resume) {
    if (S.running) return;
    SND.select();
    S.running = true;
    openOverlay($('#ov-running'), {});
    clearTimeout(timers.flush);
    await serial(flush);
    try {
      await invoke('play', { resume });
    } catch (e) {
      S.running = false;
      closeOverlay($('#ov-running'));
      toast(errText(e));
    }
  }

  function onEngineExited(p) {
    const e = p || {};
    refreshSettings();
    if (!e.online) {
      S.running = false;
      closeOverlay($('#ov-running'));
      if (e.code !== 0)
        confirmBox({ alert: true, title: 'The game did not start', text: 'Make sure you extracted the whole folder.', yes: 'OK' });
      quietly(invoke('status')).then((st) => {
        if (st) onStatus(st);
        if (S.screen === 'home' && !topOverlay()) focusScreen('home', !$('#mi-continue').hidden ? $('#mi-continue') : null);
      });
    } else if (e.code !== 0 && !(S.match && S.match.phase === 'ended')) {
      toast('The game closed with an error (code ' + e.code + '). Its log is in the diagnostics folder.', 'error', {
        action: { label: 'Open', run: () => quietly(call('open_folder', { what: 'diagnostics' })) },
      });
    }
  }

  /* ---------- first run ---------- */

  async function chooseRom() {
    const btn = $('#choose-rom');
    if (btn.classList.contains('busy')) return;
    btn.classList.add('busy');
    try {
      onRomResult(await call('choose_rom'));
    } catch (_) {
      /* shown */
    } finally {
      btn.classList.remove('busy');
    }
  }

  function onRomResult(r) {
    if (!r) return;
    if (S.screen !== 'first-run') {
      if (r.message) toast(r.message, r.ok ? 'info' : 'error');
      return;
    }
    const msg = $('#rom-msg'), zone = $('#dropzone');
    if (r.ok) {
      msg.dataset.kind = 'ok';
      msg.textContent = r.message || 'Your copy of the game is ready.';
      zone.classList.add('accepted');
      whistle('kickoff');
      quietly(invoke('status')).then((st) => st && onStatus(st));
    } else if (r.message) {
      msg.dataset.kind = 'bad';
      msg.textContent = r.message;
      zone.classList.remove('shake');
      void zone.offsetWidth;
      zone.classList.add('shake');
    }
  }

  function onDropHover(p) {
    const on = !!(p && p.active);
    document.body.classList.toggle('drop-hover', on && S.screen === 'first-run');
    $('#dropzone').classList.toggle('hover', on);
  }

  /* ---------- settings ---------- */

  /* The settings live in files the engine writes too (F11 during a game saves Fullscreen, for one), so no copy here
   * is trusted for long. `base` is what the program last said the files hold; changes not saved yet wait in
   * `pending`, oldest first, and S.settings (what the screens show) is always base with them on top. Every read and
   * write of the settings takes its turn in one queue, and a save sends the settings as they are when its turn
   * comes: a save waiting behind a bind_control or a fresh read cannot bring back what they replaced. */
  let base = null, pending = [], queue = Promise.resolve();
  const timers = {};
  const later = (key, ms, fn) => {
    clearTimeout(timers[key]);
    timers[key] = setTimeout(fn, ms);
  };

  function serial(task) {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  function withPending() {
    const st = clone(base);
    for (const op of pending)
      try {
        op.fn(st);
      } catch (_) {
        /* a change that no longer fits these settings */
      }
    return st;
  }

  function showSettings() {
    SND.setVolume(S.settings.volume);
    renderSettings();
    renderControls();
    renderName();
  }

  /* What the program answered becomes the truth, under the changes still waiting. */
  function applySettings(st) {
    if (!st) return;
    base = st;
    S.settings = withPending();
    showSettings();
  }

  /* A change: shown at once, saved right away or, with `wait`, after that many ms of quiet (a slider being dragged).
   * A change with the same key replaces the one waiting before it. */
  function save(change, key, wait) {
    if (!base) return Promise.resolve();
    if (change) {
      const op = { key, fn: change };
      const i = key ? pending.findIndex((o) => o.key === key) : -1;
      if (i >= 0) pending[i] = op;
      else pending.push(op);
      S.settings = withPending();
      showSettings();
    }
    if (wait) {
      later('flush', wait, () => serial(flush));
      return Promise.resolve();
    }
    clearTimeout(timers.flush);
    return serial(flush);
  }

  /* Runs in the queue only. */
  async function flush() {
    if (!pending.length) return;
    const sent = pending.slice();
    S.settings = withPending();
    try {
      const norm = await invoke('save_settings', { settings: clone(S.settings) });
      pending = pending.filter((op) => !sent.includes(op));
      applySettings(norm || base);
      flashSaved();
    } catch (e) {
      pending = pending.filter((op) => !sent.includes(op));
      toast(errText(e));
      applySettings((await quietly(invoke('get_settings'))) || base);
    }
  }

  /* Reads the files again (after a game, or when the window comes back): changes waiting here stay on top. */
  function refreshSettings() {
    if (!base || S.refreshQueued) return;
    S.refreshQueued = true;
    S.refreshedAt = performance.now();
    serial(async () => {
      S.refreshQueued = false;
      const fresh = await quietly(invoke('get_settings'));
      if (fresh) applySettings(fresh);
    });
  }

  function flashSaved() {
    for (const el of $$('[data-saved]')) {
      if (!el.firstChild) el.append(P.icon('check'), 'Saved');
      el.classList.add('on');
    }
    later('saved', 1400, () => $$('[data-saved]').forEach((el) => el.classList.remove('on')));
  }

  function miniPitch() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 240 68');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('shape-rendering', 'crispEdges');
    const add = (name, attrs) => {
      const e = document.createElementNS(NS, name);
      for (const k in attrs) e.setAttribute(k, attrs[k]);
      svg.append(e);
      return e;
    };
    for (let i = 0; i < 12; i++) add('rect', { x: i * 20, y: 0, width: 20, height: 68, fill: i % 2 ? '#2f9e48' : '#278a3d' });
    const chalk = { fill: 'none', stroke: '#f7f3e6', 'stroke-width': 2 };
    add('rect', Object.assign({ x: 3, y: 4, width: 234, height: 60 }, chalk));
    add('line', Object.assign({ x1: 120, y1: 4, x2: 120, y2: 64 }, chalk));
    add('circle', Object.assign({ cx: 120, cy: 34, r: 12 }, chalk));
    add('rect', Object.assign({ x: 3, y: 16, width: 30, height: 36 }, chalk));
    add('rect', Object.assign({ x: 207, y: 16, width: 30, height: 36 }, chalk));
    add('rect', { x: 0, y: 27, width: 3, height: 14, fill: '#f7f3e6' });
    add('rect', { x: 237, y: 27, width: 3, height: 14, fill: '#f7f3e6' });
    const dot = (x, y, c) => add('rect', { x: x - 3, y: y - 3, width: 6, height: 6, fill: c, stroke: '#0b0f2e', 'stroke-width': 1.5 });
    [[14, 34], [52, 22], [58, 48], [88, 30], [104, 52]].forEach(([x, y]) => dot(x, y, '#e03131'));
    [[226, 34], [188, 20], [182, 46], [150, 38], [136, 16]].forEach(([x, y]) => dot(x, y, '#1c7ed6'));
    add('rect', { x: 118, y: 32, width: 4, height: 4, fill: '#ffffff', stroke: '#0b0f2e', 'stroke-width': 1 });
    return svg;
  }

  function buildShapes() {
    const box = $('#shapes');
    for (const s of SHAPES) {
      const view = h('span', { class: 'shape-view' }, miniPitch());
      view.style.setProperty('--ar', s.ar);
      box.append(h('button', { class: 'shape', role: 'radio', 'aria-checked': 'false', 'data-value': s.value, 'aria-label': s.name + ' ' + s.ratio, onclick: () => save((st) => { st.screen = s.value; }, 'screen') },
        h('span', { class: 'shape-check', 'aria-hidden': 'true' }, P.icon('check')),
        view,
        h('span', { class: 'shape-name', 'aria-hidden': 'true' }, h('b', { text: s.name }), h('small', { text: s.ratio }))));
    }
  }

  function renderSettings() {
    const st = S.settings;
    if (!st) return;
    for (const b of $$('.shape')) b.setAttribute('aria-checked', String(b.dataset.value === st.screen));
    for (const b of $$('#seg-full button')) b.setAttribute('aria-checked', String((b.dataset.full === '1') === !!st.fullscreen));
    $('#sw-smooth').setAttribute('aria-checked', String(!!st.smoothMotion));
    $('#sw-slowdown').setAttribute('aria-checked', String(!!st.removeSlowdown));
    $('#sw-flicker').setAttribute('aria-checked', String(!!st.removeFlicker));
    const vol = $('#volume');
    if (document.activeElement !== vol || !vol.dataset.dragging) vol.value = String(st.volume);
    paintVolume(Number(vol.value));
  }

  function paintVolume(v) {
    $('#volume').style.setProperty('--fill', v + '%');
    $('#volume-out').textContent = v + '%';
  }

  async function restoreDefaults() {
    const ok = await confirmBox({
      title: 'Restore defaults?',
      text: 'The picture, the sound and every button of both players go back to how they were at first. Your online name stays.',
      yes: 'Restore', no: 'Cancel', danger: true,
    });
    if (!ok) return;
    try {
      await serial(async () => {
        clearTimeout(timers.flush);
        pending = [];
        applySettings(await invoke('reset_settings'));
      });
      flashSaved();
      toast('Defaults restored.', 'info');
    } catch (e) {
      toast(errText(e));
    }
  }

  /* ---------- controls ---------- */

  function buildBindRows() {
    const box = $('#bind-rows');
    for (const a of ACTIONS) {
      const icon = { up: 'arrow', down: 'arrow', left: 'arrow', right: 'arrow' }[a];
      const act = h('span', { class: 'act', 'aria-hidden': 'true' }, icon ? P.icon('arrow') : (ACTION_NOTE[a] || (a === 'start' ? 'ST' : 'SE')));
      if (icon) act.firstChild.style.transform = { up: 'rotate(-90deg)', down: 'rotate(90deg)', left: 'rotate(180deg)', right: '' }[a];
      box.append(h('div', { class: 'bind-row', 'data-action': a },
        h('span', { class: 'bind-name' }, act, ACTION_NAME[a]),
        h('button', { class: 'keycap', type: 'button', 'data-device': 'keyboard', 'data-action': a, 'data-key': 'kb-' + a, onclick: (e) => startCapture('keyboard', a, e.currentTarget) }),
        h('button', { class: 'padbtn', type: 'button', 'data-device': 'gamepad', 'data-action': a, 'data-key': 'gp-' + a, onclick: (e) => startCapture('gamepad', a, e.currentTarget) })));
    }
    box.addEventListener('focusin', (e) => showPadFor(e.target.closest('.bind-row')));
    box.addEventListener('mouseover', (e) => showPadFor(e.target.closest('.bind-row')));
  }

  function padGlyphEl(v) {
    const g = K.padGlyph(v);
    switch (g.kind) {
      case 'face': return h('span', { class: 'g g-face', text: g.mark });
      case 'dpad': return h('span', { class: 'g g-dpad', 'data-dir': g.dir }, h('i'), h('i'));
      case 'shoulder': return h('span', { class: 'g g-sh', text: g.mark });
      case 'stick': return h('span', { class: 'g g-stick', 'data-dir': g.dir, text: g.mark });
      case 'menu': return h('span', { class: 'g g-menu', text: g.mark });
      default: return null;
    }
  }

  /* A keycap's face: the arrows as drawn arrows, everything else as its short name. */
  function keyCapContent(v) {
    const turn = { up: 90, down: -90, left: 0, right: 180 }[String(v || '').toLowerCase()];
    if (turn != null) {
      const arrow = P.icon('back');
      arrow.style.transform = 'rotate(' + turn + 'deg)';
      return h('span', { class: 'cap-arrow' }, arrow);
    }
    const label = K.keyLabel(v);
    return label ? h('span', { text: label }) : h('span', { class: 'none', text: 'none' });
  }

  function sourceOf(p) {
    const st = S.settings;
    const pc = st && st.controls[p];
    const src = pc ? String(pc.source) : p ? '2' : '1';
    return { src, kb: src === '1', pad: src !== '0' && !(p === 1 && src === '1') };
  }

  function renderControls() {
    const st = S.settings;
    if (!st) return;
    const p = S.ctrlPlayer, pc = st.controls[p];
    for (const t of $$('.ptab')) t.setAttribute('aria-selected', String(Number(t.dataset.player) === p));
    $('#binds').setAttribute('aria-labelledby', p ? 'tab-p2' : 'tab-p1');

    const seg = $('#source');
    const want = SOURCES[p].map((s) => s.v).join();
    if (seg.dataset.for !== want + p) {
      seg.dataset.for = want + p;
      seg.replaceChildren(...SOURCES[p].map((s) => h('button', { role: 'radio', type: 'button', 'data-v': s.v, 'data-key': 'src-' + p + s.v, onclick: () => save((x) => { x.controls[p].source = s.v; }, 'source' + p) }, s.name)));
    }
    for (const b of $$('button', seg)) b.setAttribute('aria-checked', String(b.dataset.v === String(pc.source)));

    const on = sourceOf(p);
    $('#binds').classList.toggle('kb-off', !on.kb);
    $('#binds').classList.toggle('pad-off', !on.pad);
    for (const row of $$('.bind-row')) {
      const a = row.dataset.action;
      const kb = row.querySelector('.keycap'), gp = row.querySelector('.padbtn');
      const cap = S.capture && S.capture.player === p && S.capture.action === a ? S.capture.device : null;
      const kv = pc.keyboard[a], gv = pc.gamepad[a];
      kb.disabled = !on.kb;
      gp.disabled = !on.pad;
      kb.classList.toggle('capturing', cap === 'keyboard');
      gp.classList.toggle('capturing', cap === 'gamepad');
      if (cap === 'keyboard') kb.replaceChildren('Press a key…');
      else {
        kb.replaceChildren(keyCapContent(kv));
        kb.classList.toggle('long', K.keyLabel(kv).length > 7);
      }
      kb.setAttribute('aria-label', ACTION_NAME[a] + ' on the keyboard: ' + K.keyTitle(kv) + '. Press to change.');
      if (cap === 'gamepad') gp.replaceChildren(S.capture.waitRelease ? 'Let go of the pad…' : 'Press a button…');
      else gp.replaceChildren(...(K.isNone(gv) ? [h('span', { class: 'none', text: 'none' })] : [padGlyphEl(gv), h('span', { class: 'lbl', text: K.padLabel(gv) })]));
      gp.setAttribute('aria-label', ACTION_NAME[a] + ' on the gamepad: ' + (K.padLabel(gv) || 'nothing') + '. Press to change.');
    }
    const row = document.activeElement && document.activeElement.closest && document.activeElement.closest('.bind-row');
    showPadFor(row);
    if (!S.capture) defaultHint();
  }

  function setPlayer(p) {
    if (S.capture) cancelCapture();
    S.ctrlPlayer = p;
    renderControls();
  }

  function defaultHint() {
    const el = $('#capture-hint');
    el.dataset.kind = '';
    el.textContent = 'Choose a button to change it. Esc, Tab, F3, F7, F8, F11 and F12 stay the game\'s own keys.';
  }

  function hint(text, kind) {
    const el = $('#capture-hint');
    el.dataset.kind = kind || '';
    el.textContent = text;
  }

  function startCapture(device, action, btn) {
    if (btn.disabled) return;
    if (S.capture) {
      const same = S.capture.device === device && S.capture.action === action;
      cancelCapture();
      if (same) return;
    }
    S.capture = { device, action, player: S.ctrlPlayer, btn, waitRelease: device === 'gamepad' };
    SND.select();
    if (device === 'keyboard') hint('Press a key for ' + ACTION_NAME[action] + ' (player ' + (S.ctrlPlayer + 1) + '). Esc cancels.', 'ask');
    else hint('Press a button or push a stick for ' + ACTION_NAME[action] + ' (player ' + (S.ctrlPlayer + 1) + '). Esc cancels.', 'ask');
    renderControls();
    btn.focus();
    renderHints();
  }

  function cancelCapture(message) {
    if (!S.capture) return;
    const btn = S.capture.btn;
    S.capture = null;
    renderControls();
    if (message) hint(message, 'warn');
    if (btn && document.contains(btn)) btn.focus();
    renderHints();
  }

  async function finishCapture(value) {
    const c = S.capture;
    if (!c) return;
    S.capture = null;
    renderControls();
    renderHints();
    try {
      /* In the queue: changes waiting are saved first, and nothing queued before can undo the swap afterwards. */
      const { before, st } = await serial(async () => {
        await flush();
        const was = clone(S.settings);
        const now = await invoke('bind_control', { player: c.player, device: c.device, action: c.action, value });
        applySettings(now);
        return { before: was, st: now };
      });
      flashSaved();
      const moved = [];
      for (let w = 0; w < 2; w++)
        for (const a of ACTIONS) {
          if (w === c.player && a === c.action) continue;
          const was = before.controls[w][c.device][a], now = st.controls[w][c.device][a];
          if (String(was).toLowerCase() !== String(now).toLowerCase())
            moved.push((w !== c.player ? 'player ' + (w + 1) + "'s " : '') + ACTION_NAME[a] + ' now uses ' + (c.device === 'keyboard' ? K.keyTitle(now) : K.padLabel(now) || 'nothing'));
        }
      const what = c.device === 'keyboard' ? K.keyTitle(value) : K.padLabel(value);
      hint(ACTION_NAME[c.action] + ': ' + what + '.' + (moved.length ? ' Swapped: ' + moved.join('; ') + '.' : ''), 'ok');
      SND.select();
    } catch (e) {
      toast(errText(e));
      defaultHint();
    }
    const btn = $('.bind-row[data-action="' + c.action + '"] ' + (c.device === 'keyboard' ? '.keycap' : '.padbtn'));
    if (btn) {
      if (S.screen === 'controls' && !topOverlay()) btn.focus();
      btn.classList.remove('flash');
      void btn.offsetWidth;
      btn.classList.add('flash');
    }
  }

  function captureKey(e) {
    e.preventDefault();
    e.stopPropagation();
    const c = S.capture;
    if (e.key === 'Escape' || e.code === 'Escape') {
      cancelCapture();
      return;
    }
    if (c.device !== 'keyboard' || e.repeat) return;
    const name = K.sdlName(e.code);
    if (!name) {
      hint('That key has no name the game knows. Choose another one, or Esc to cancel.', 'warn');
      return;
    }
    const why = K.reservedFor(name);
    if (why) {
      hint(K.keyTitle(name) + ' is the game\'s own key for ' + why + '. Choose another one.', 'warn');
      return;
    }
    S.swallowKeyUp = e.code;
    finishCapture(name);
  }

  /* The gamepad picture: an original two-grip pad drawn in SVG; parts light up for the chosen row and when held. */
  const PAD_PARTS = {
    lefttrigger: ['rect', { x: 58, y: 6, width: 54, height: 16, rx: 6 }, 'LT'],
    righttrigger: ['rect', { x: 208, y: 6, width: 54, height: 16, rx: 6 }, 'RT'],
    leftshoulder: ['rect', { x: 50, y: 24, width: 72, height: 16, rx: 7 }, 'LB'],
    rightshoulder: ['rect', { x: 198, y: 24, width: 72, height: 16, rx: 7 }, 'RB'],
    dpup: ['rect', { x: 69, y: 66, width: 20, height: 22, rx: 2 }],
    dpdown: ['rect', { x: 69, y: 106, width: 20, height: 22, rx: 2 }],
    dpleft: ['rect', { x: 47, y: 87, width: 22, height: 20, rx: 2 }],
    dpright: ['rect', { x: 89, y: 87, width: 22, height: 20, rx: 2 }],
    back: ['rect', { x: 132, y: 84, width: 22, height: 12, rx: 6 }],
    start: ['rect', { x: 166, y: 84, width: 22, height: 12, rx: 6 }],
    guide: ['circle', { cx: 160, cy: 62, r: 11 }],
    leftstick: ['circle', { cx: 122, cy: 136, r: 19 }, 'L'],
    rightstick: ['circle', { cx: 198, cy: 136, r: 19 }, 'R'],
    y: ['circle', { cx: 244, cy: 72, r: 12 }, 'Y'],
    x: ['circle', { cx: 222, cy: 96, r: 12 }, 'X'],
    b: ['circle', { cx: 266, cy: 96, r: 12 }, 'B'],
    a: ['circle', { cx: 244, cy: 120, r: 12 }, 'A'],
  };

  function buildPadArt() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 320 196');
    svg.setAttribute('aria-hidden', 'true');
    const add = (name, attrs, parent) => {
      const e = document.createElementNS(NS, name);
      for (const k in attrs) e.setAttribute(k, attrs[k]);
      (parent || svg).append(e);
      return e;
    };
    for (const k of ['lefttrigger', 'righttrigger', 'leftshoulder', 'rightshoulder']) {
      const [shape, attrs, label] = PAD_PARTS[k];
      add(shape, Object.assign({ class: 'part', 'data-part': k }, attrs));
      add('text', { class: 'lbl lbl--light', x: attrs.x + attrs.width / 2, y: attrs.y + attrs.height / 2 + 1 }).textContent = label;
    }
    const shell = 'M78 42 H242 C286 42 308 74 313 112 C318 152 302 186 272 188 C247 190 232 166 220 150 H100 C88 166 73 190 48 188 C18 186 2 152 7 112 C12 74 34 42 78 42 Z';
    add('path', { class: 'shell', d: shell });
    add('path', { class: 'shell-hi', d: 'M80 50 H240 C276 50 296 74 302 104' });
    for (const k in PAD_PARTS) {
      if (/trigger|shoulder/.test(k)) continue;
      const [shape, attrs, label] = PAD_PARTS[k];
      const face = ['a', 'b', 'x', 'y'].includes(k);
      add(shape, Object.assign({ class: 'part' + (face ? ' face' : ''), 'data-part': k }, attrs));
      if (label) {
        const cx = attrs.cx, cy = attrs.cy;
        add('text', { class: 'lbl' + (face ? '' : ' lbl--light'), x: cx, y: cy + 1 }).textContent = label;
      }
    }
    $('#pad-art').append(svg);
  }

  function partOf(v) {
    const s = String(v || '').toLowerCase().replace(/\+$/, '');
    if (/^left[xy][+-]?$/.test(s) || s === 'leftx' || s === 'lefty') return 'leftstick';
    if (/^right[xy][+-]?$/.test(s) || s === 'rightx' || s === 'righty') return 'rightstick';
    return s;
  }

  function showPadFor(row) {
    const st = S.settings;
    $$('#pad-art .part').forEach((p) => p.classList.remove('hl'));
    const cap = $('#pad-caption');
    if (!row || !st) {
      cap.textContent = '\u00a0';
      return;
    }
    const a = row.dataset.action, pc = st.controls[S.ctrlPlayer];
    const gv = pc.gamepad[a], kv = pc.keyboard[a];
    const part = $('#pad-art [data-part="' + partOf(gv) + '"]');
    const on = sourceOf(S.ctrlPlayer);
    if (part && on.pad) part.classList.add('hl');
    const bits = [];
    if (on.kb) bits.push('keyboard ' + (K.isNone(kv) ? 'none' : K.keyTitle(kv)));
    if (on.pad) bits.push('gamepad ' + (K.isNone(gv) ? 'none' : K.padLabel(gv)));
    cap.textContent = ACTION_NAME[a] + ': ' + (bits.join(' · ') || 'not used');
  }

  function livePad(pads) {
    const held = new Set();
    for (const p of pads) for (const n of K.padHeld(p)) held.add(partOf(n));
    const key = Array.from(held).sort().join() + '|' + pads.map((p) => p.id).join();
    if (key === S.padHeldKey) return;
    S.padHeldKey = key;
    $$('#pad-art .part').forEach((el) => el.classList.toggle('live', held.has(el.dataset.part)));
    const status = $('#pad-status');
    if (!pads.length) status.textContent = 'No gamepad yet: press a button on it to wake it up.';
    else {
      const name = pads[0].id.replace(/\s*\(.*$/, '').trim() || 'Gamepad';
      status.textContent = (pads.length > 1 ? pads.length + ' gamepads: ' : '') + name + (pads[0].mapping === 'standard' ? '' : ' (unusual layout)');
      status.title = pads.map((p) => p.id).join('\n');
    }
  }

  /* ---------- online: rooms on the network ---------- */

  const defaultRoomName = (name) => (String(name || 'Player') + "'s room").slice(0, 24);

  function renderName() {
    const st = S.settings;
    if (!st) return;
    const input = $('#name');
    if (document.activeElement !== input) input.value = st.netplay.name;
    $('#name-count').textContent = input.value.length + '/16';
    const room = $('#room-name');
    if (!S.roomNameTouched && document.activeElement !== room) room.value = defaultRoomName(st.netplay.name);
    const fav = favouriteTeam(), t = teamInfo(fav);
    for (const b of $$('.fav-team')) b.setAttribute('aria-checked', String(Number(b.dataset.team) === fav));
    $('#fav-name').replaceChildren(h('b', { lang: 'ja', text: t.jp }), h('span', { text: t.name }));
  }

  /* The favourite school: the team this player brings to Home or Away when taking a seat. */
  function buildFavourites() {
    $('#fav-teams').replaceChildren(...MATCH.TEAMS.map((t, i) => h('button', {
      class: 'fav-team', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-team': String(i), title: t.name + ' · ' + t.jp,
      'aria-label': t.name + ', ' + t.jp, onclick: () => { SND.select(); save((st) => { st.netplay.team = i; }, 'team'); },
    }, P.crest(i))));
  }

  function commitName() {
    if (!S.settings) return Promise.resolve();
    const input = $('#name');
    const v = input.value.trim().slice(0, 16);
    if (!v) {
      input.value = S.settings.netplay.name;
      toast('Your name needs at least one letter.', 'info');
      return Promise.resolve();
    }
    if (v === S.settings.netplay.name) return serial(flush);
    return save((st) => { st.netplay.name = v; }, 'name');
  }

  function renderBrowse() {
    renderName();
    renderRooms();
  }

  function onRooms(list) {
    S.rooms = Array.isArray(list) ? list : [];
    if (S.screen === 'browse') renderRooms();
  }

  const PHASE_RANK = { lobby: 0, countdown: 1, playing: 2 };
  const roomKey = (r) => r.address || r.roomCode || r.roomName;

  function signal(ageMs) {
    const a = Number(ageMs) || 0;
    return a <= 1500 ? 4 : a <= 3000 ? 3 : a <= 5000 ? 2 : 1;
  }

  function roomParts(r) {
    const seated = Math.max(0, Math.min(2, r.players | 0));
    const phase = !r.compatible ? ['old', 'Other version'] : r.phase === 'playing' ? ['playing', 'Playing'] : r.phase === 'countdown' ? ['countdown', 'Kick-off'] : ['lobby', seated >= 2 ? 'Seats full' : 'Open'];
    const sub = 'Hosted by ' + r.hostName + ' · ' + plural(r.members | 0, 'person', 'people') + ' in it' + (r.compatible ? '' : ' · build ' + r.build);
    const q = signal(r.ageMs);
    return [
      h('span', { class: 'rr-ball' }, P.icon('ball')),
      h('span', { class: 'rr-main' }, h('span', { class: 'rr-name', text: r.roomName }), h('span', { class: 'rr-sub', text: sub })),
      h('span', { class: 'rr-seats', title: seated + ' of 2 seats taken' }, h('i', { class: seated >= 1 ? 'home' : '' }), h('i', { class: seated >= 2 ? 'away' : '' })),
      h('span', { class: 'phase phase--' + phase[0], text: phase[1] }),
      h('span', { class: 'sig', 'data-q': String(q), title: 'Last heard ' + (Math.round((r.ageMs || 0) / 100) / 10) + ' s ago' }, h('i'), h('i'), h('i'), h('i')),
    ];
  }

  function renderRooms() {
    const ul = $('#rooms');
    const rooms = S.rooms.slice().sort((a, b) => (b.compatible ? 1 : 0) - (a.compatible ? 1 : 0) || (PHASE_RANK[a.phase] || 0) - (PHASE_RANK[b.phase] || 0) || String(a.roomName).localeCompare(String(b.roomName)));
    const have = new Map($$('.room-row', ul).map((b) => [b.dataset.key, b]));
    const items = rooms.map((r) => {
      const key = roomKey(r);
      let btn = have.get(key);
      if (!btn) btn = h('button', { class: 'room-row', type: 'button', 'data-key': key, onclick: () => joinFromList(key) });
      have.delete(key);
      btn.classList.toggle('is-off', !r.compatible);
      btn.setAttribute('aria-disabled', String(!r.compatible));
      btn.setAttribute('aria-label', r.roomName + ', hosted by ' + r.hostName + ', ' + (r.players | 0) + ' of 2 seats taken' + (r.compatible ? '' : ', other version of the game'));
      btn.replaceChildren(...roomParts(r));
      return btn;
    });
    const focusKey = document.activeElement && ul.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    for (const b of have.values()) b.parentElement.remove();
    const current = $$('.room-row', ul).map((b) => b.dataset.key).join('\n');
    const wanted = items.map((b) => b.dataset.key).join('\n');
    if (current !== wanted) {
      ul.replaceChildren(...items.map((b) => (b.parentElement && b.parentElement.tagName === 'LI' ? b.parentElement : h('li', null, b))));
      if (focusKey) {
        const f = ul.querySelector('[data-key="' + CSS.escape(focusKey) + '"]');
        if (f) f.focus({ preventScroll: true });
        else focusScreen('browse');
      }
    }
    $('#rooms-empty').hidden = rooms.length > 0;
    /* The list arrives a moment after the screen opens: if nobody moved yet, start on its first room. */
    if (S.untouched && document.activeElement === $('#host-btn')) {
      const first = $('.room-row:not(.is-off)', ul);
      if (first) {
        first.focus({ preventScroll: true });
        S.untouched = false;
      }
    }
  }

  function joinFromList(key) {
    const r = S.rooms.find((x) => roomKey(x) === key);
    if (!r) return;
    if (!r.compatible) {
      toast(r.roomName + ' runs another version of the game (build ' + r.build + '). Online play needs the very same one on both computers.', 'error');
      return;
    }
    joinRoom(r.address || r.roomCode, r.address, $('.room-row[data-key="' + CSS.escape(key) + '"]'));
  }

  function setBusy(key, on, btn) {
    if (on) S.busy.add(key);
    else S.busy.delete(key);
    if (btn) btn.classList.toggle('busy', on);
  }

  async function hostRoom() {
    if (S.busy.has('lobby') || !S.settings) return;
    await commitName();
    const name = ($('#room-name').value.trim() || defaultRoomName(S.settings.netplay.name)).slice(0, 24);
    const btn = $('#host-btn');
    setBusy('lobby', true, btn);
    forgetRoom();
    S.enteredByMe = true;
    try {
      S.hostInfo = await call('lobby_host', { roomName: name });
      S.joinVia = null;
      SND.select();
      if (S.room && S.screen !== 'room') go('room');
    } catch (_) {
      S.enteredByMe = false;
    } finally {
      setBusy('lobby', false, btn);
    }
  }

  async function joinRoom(target, via, btn) {
    const t = String(target || '').trim();
    if (!t) {
      toast('Type the room code or the host\'s address first.', 'info');
      $('#join-target').focus();
      return;
    }
    if (S.busy.has('lobby')) return;
    await commitName();
    const b = btn || $('#join-btn');
    setBusy('lobby', true, b);
    forgetRoom();
    S.enteredByMe = true;
    try {
      await call('lobby_join', { target: t });
      S.hostInfo = null;
      S.joinVia = via || t;
      SND.select();
      if (S.room && S.screen !== 'room') go('room');
    } catch (_) {
      S.enteredByMe = false;
    } finally {
      setBusy('lobby', false, b);
    }
  }

  /* ---------- the room ---------- */

  function onRoom(snap) {
    const prev = S.room;
    S.room = snap || null;
    if (!S.booted) return;
    if (!snap) {
      forgetRoom();
      hideCountdown();
      if (S.screen === 'room') go('browse');
      return;
    }
    trackResult(prev, snap);
    if (S.screen !== 'room') go('room');
    else renderRoom();
    phaseChange(prev, snap);
    seatMoves(snap);
    readyCleared(prev, snap);
    const picker = $('#ov-team');
    if (!picker.hidden && (snap.phase !== 'lobby' || S.mySeat !== picker.dataset.seat)) closeOverlay(picker);
  }

  function onClosed(p) {
    const reason = (p && p.reason) || 'The room closed.';
    S.room = null;
    forgetRoom();
    hideCountdown();
    if (S.match && S.match.phase !== 'ended') closeMatch();
    if (!$('#ov-team').hidden) closeOverlay($('#ov-team'));
    toast(reason, 'bad');
    if (S.screen === 'room') go('browse');
  }

  /* What belonged to the room just left. */
  function forgetRoom() {
    Object.assign(S, { roomKey: null, mySeat: undefined, enteredByMe: false, result: null, awaitResult: false, kickAtMs: -1, playMarkAt: -1, matchReason: null });
    if (!S.room) S.hostInfo = null;
  }

  /* Taking Home or Away brings the player's favourite school along (contract section 6). Only for a move made here
   * (a seat taken, or the room just hosted or joined), not for a seat found already taken after the page reloaded. */
  function seatMoves(snap) {
    const me = snap.members.find((m) => m.id === snap.you);
    const seat = me ? me.seat : null;
    const before = S.mySeat;
    S.mySeat = seat;
    const moved = before === undefined ? S.enteredByMe : before !== seat;
    S.enteredByMe = false;
    if (!moved || (seat !== 'home' && seat !== 'away') || snap.phase !== 'lobby') return;
    const fav = favouriteTeam(), mt = matchOf(snap.rules);
    if ((seat === 'home' ? mt.home : mt.away) === fav) return;
    S.teamChangeAt = performance.now();
    quietly(call('lobby_team', { team: fav }));
  }

  /* The room clears both players' Ready when the teams or the pitch change; say why, unless it was this player. */
  function readyCleared(prev, snap) {
    if (!prev || snap.phase !== 'lobby') return;
    const was = prev.members.find((m) => m.id === prev.you), now = snap.members.find((m) => m.id === snap.you);
    if (!was || !now || !was.ready || now.ready || was.seat !== now.seat) return;
    const a = matchOf(prev.rules), b = matchOf(snap.rules);
    if (a.home === b.home && a.away === b.away && a.ground === b.ground) return;
    if (performance.now() - S.teamChangeAt < 3000) return;
    toast('The match is now ' + fixture(b) + '. Get ready again!', 'info');
  }

  /* The result line of the last match: the room's own line in the chat after full time (or the match's reason). */
  const RESULTISH = /\d+\s*[-–:]\s*\d+|full[ -]?time|final|\bwins?\b|draw|result/i;

  function trackResult(prev, snap) {
    const chat = snap.chat || [];
    const lastAt = chat.length ? chat[chat.length - 1].atMs : -1;
    const was = prev ? prev.phase : null;
    if (snap.phase === 'countdown' || snap.phase === 'playing') {
      if (S.kickAtMs < 0 || (was === 'lobby' && snap.phase === 'countdown')) {
        S.kickAtMs = lastAt;
        S.result = null;
        S.matchReason = null;
        S.awaitResult = false;
      }
      if (snap.phase === 'playing') S.playMarkAt = lastAt;
      return;
    }
    if (was === 'playing') {
      S.awaitResult = true;
      S.awaitUntil = performance.now() + 8000;
      later('result', 8100, () => {
        if (!S.awaitResult || !S.room) return;
        trackResult(S.room, S.room);
        if (S.screen === 'room') renderRoom();
      });
    }
    if (!S.awaitResult) return;
    const after = (t) => chat.filter((l) => l.system && l.atMs > t);
    const line = after(S.kickAtMs).filter((l) => RESULTISH.test(l.text)).pop() || after(S.playMarkAt)[0];
    if (line) {
      S.result = line.text;
      S.awaitResult = false;
    } else if (performance.now() > S.awaitUntil) {
      S.result = S.matchReason ? capital(S.matchReason) : null;
      S.awaitResult = false;
    }
    if (S.result && S.match && S.match.phase === 'ended') renderMatch();
  }

  const capital = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1).replace(/\.?$/, '.');

  function roomView(r) {
    const me = r.members.find((m) => m.id === r.you) || null;
    return {
      r, me, you: r.you, isHost: r.you === r.hostId, phase: r.phase,
      host: r.members.find((m) => m.id === r.hostId) || null,
      home: r.members.find((m) => m.seat === 'home') || null,
      away: r.members.find((m) => m.seat === 'away') || null,
      bench: r.members.filter((m) => m.seat === 'bench'),
    };
  }

  function pingEl(ms) {
    if (ms == null) return h('span', { class: 'ping', title: 'Not measured yet' }, h('span', { class: 'sig', 'data-q': '0' }, h('i'), h('i'), h('i'), h('i')), '—');
    const q = ms <= 30 ? 4 : ms <= 60 ? 3 : ms <= 120 ? 2 : 1;
    return h('span', { class: 'ping', title: 'Round trip to the host: ' + ms + ' ms' }, h('span', { class: 'sig', 'data-q': String(q) }, h('i'), h('i'), h('i'), h('i')), ms + ' ms');
  }

  function memberCard(m, v, compact) {
    const kick = v.isHost && m.id !== v.you && v.phase === 'lobby'
      ? h('button', { class: 'kick', type: 'button', 'data-key': 'kick-' + m.id, title: 'Send ' + m.name + ' off', 'aria-label': 'Send ' + m.name + ' off the room', onclick: () => kickMember(m) }, h('i', { class: 'red-card' }))
      : null;
    const name = [
      h('span', { class: 'm-name', text: m.name, title: m.name }),
      m.isHost ? h('span', { class: 'm-crown', title: 'Host' }, P.icon('crown')) : null,
      m.id === v.you ? h('span', { class: 'tag tag--you', text: 'You' }) : null,
    ];
    if (compact)
      return h('div', { class: 'member member--line' + (m.id === v.you ? ' is-you' : ''), 'data-member': String(m.id) },
        h('div', { class: 'm-main' }, name), h('span', { class: 'm-ping' }, pingEl(m.pingMs)), kick);
    return h('div', { class: 'member' + (m.id === v.you ? ' is-you' : ''), 'data-member': String(m.id) },
      h('div', { class: 'm-main' }, name),
      h('div', { class: 'm-meta' },
        m.seat !== 'bench' ? h('span', { class: 'ready-pill' + (m.ready ? ' on' : '') }, h('i'), m.ready ? 'Ready' : 'Not ready') : null,
        h('span', { class: 'm-ping' }, pingEl(m.pingMs)),
        m.inMatch ? h('span', { class: 'tag', text: 'In the match' }) : null),
      kick);
  }

  /* A seat's school: shown to all; the player sitting there opens the team choice from it. When both sides chose the
   * same school, the Away side plays in its second kit. */
  function teamRow(seat, team, v, mirror) {
    const t = teamInfo(team);
    const kit = mirror && seat === 'away' ? ' · 2nd kit' : '';
    const names = h('span', { class: 'team-names' }, h('b', { class: 'team-jp', lang: 'ja', text: t.jp }), h('span', { class: 'team-en', text: t.name + kit }));
    if (v.me && v.me.seat === seat && v.phase === 'lobby')
      return h('button', { class: 'team-row is-mine', type: 'button', 'data-key': 'team-' + seat, title: 'Choose your team',
        'aria-label': 'Your team: ' + t.name + kit + ', ' + t.jp + '. Press to choose another.', onclick: () => openTeamPicker(seat) },
        P.crest(team), names, h('span', { class: 'team-change', 'aria-hidden': 'true' }, h('span', { class: 'team-change-t', text: 'Change' }), P.icon('arrow')));
    return h('div', { class: 'team-row', title: t.name + kit + ' · ' + t.jp }, P.crest(team), names);
  }

  function seatPanel(seat, m, v) {
    const n = seat === 'home' ? 1 : 2;
    const label = seat === 'home' ? 'Home' : 'Away';
    const mt = matchOf(v.r.rules);
    return [
      h('span', { class: 'seat-tab', 'aria-hidden': 'true' }, label + ' · Player ' + n),
      teamRow(seat, seat === 'home' ? mt.home : mt.away, v, mt.home === mt.away),
      m ? memberCard(m, v) : h('div', { class: 'seat-empty' }, h('span', { text: 'Open seat' }),
        h('button', { class: 'btn btn--small', type: 'button', 'data-key': 'take-' + seat, disabled: v.phase !== 'lobby', onclick: () => seatTo(seat) }, 'Take ' + label)),
    ];
  }

  function openTeamPicker(seat) {
    const r = S.room;
    if (!r) return;
    const mt = matchOf(r.rules), cur = seat === 'home' ? mt.home : mt.away, fav = favouriteTeam();
    const ov = $('#ov-team');
    ov.dataset.seat = seat;
    $('#team-pick-sub').textContent = (seat === 'home' ? 'Home, player 1' : 'Away, player 2') + ' · on ' + groundName(mt.ground) +
      '. A new team asks both players to get ready again; the same school on both sides is fine (Away wears its second kit).';
    const cards = MATCH.TEAMS.map((t, i) => h('button', {
      class: 'team-card', type: 'button', role: 'radio', 'aria-checked': String(i === cur), 'data-team': String(i),
      'aria-label': t.name + ', ' + t.jp + (i === fav ? ', your favourite' : ''), onclick: () => chooseTeam(seat, i),
    }, P.crest(i), h('b', { class: 'team-jp', lang: 'ja', text: t.jp }), h('span', { class: 'team-en', text: t.name }),
    i === fav ? h('span', { class: 'tag tag--fav', text: 'Favourite' }) : null));
    $('#team-cards').replaceChildren(...cards);
    openOverlay(ov, { cancel: () => closeOverlay(ov) });
    if (cards[cur]) cards[cur].focus();
  }

  function chooseTeam(seat, i) {
    closeOverlay($('#ov-team'));
    const r = S.room;
    if (!r) return;
    const mt = matchOf(r.rules);
    if ((seat === 'home' ? mt.home : mt.away) === i) return;
    S.teamChangeAt = performance.now();
    SND.select();
    quietly(call('lobby_team', { team: i }));
  }

  function benchPanel(v) {
    const onBench = !!(v.me && v.me.seat === 'bench');
    return [
      h('div', { class: 'bench-h' },
        h('h2', { class: 'panel-h' }, 'Bench', h('span', { class: 'count', text: String(v.bench.length) })),
        h('button', { class: 'btn btn--small', type: 'button', 'data-key': 'take-bench', disabled: onBench || v.phase !== 'lobby', onclick: () => seatTo('bench') }, onBench ? 'On the bench' : 'Sit here')),
      v.bench.length ? h('ul', { class: 'bench-list' }, v.bench.map((m) => h('li', null, memberCard(m, v, true)))) : h('p', { class: 'note', text: 'Nobody on the bench.' }),
    ];
  }

  function renderRoom() {
    const r = S.room;
    if (!r) return;
    const v = roomView(r);

    $('#room-h').textContent = r.roomName;
    const sub = [v.host ? (v.isHost ? 'You host this room' : 'Hosted by ' + v.host.name) : null, plural(r.members.length, 'person', 'people') + ' here'];
    if (r.matchesPlayed) sub.push(plural(r.matchesPlayed, 'match', 'matches') + ' played');
    $('#room-sub').textContent = sub.join(' · ');
    const phase = $('#room-phase');
    phase.className = 'board-phase phase phase--' + r.phase;
    phase.textContent = r.phase === 'playing' ? 'Playing' : r.phase === 'countdown' ? 'Kick-off' : 'Lobby';
    const led = $('#room-code-led');
    if (led.dataset.code !== r.roomCode) {
      led.dataset.code = r.roomCode;
      const code = String(r.roomCode || '').toUpperCase();
      led.replaceChildren(code && P.supports(code) && code.length <= 14 ? P.led(code) : h('span', { class: 'plain', text: code || '—' }));
      $('#room-code').setAttribute('aria-label', 'Room code ' + code.split('').join(' ') + '. Press to copy it.');
    }
    const addr = v.isHost ? (S.hostInfo && S.hostInfo.addresses) || [] : S.joinVia ? [S.joinVia] : [];
    $('#room-addr-k').textContent = v.isHost ? 'Others join at' : 'Joined at';
    $('#room-addr').textContent = addr.length ? addr.join('\n') : '—';
    $('#room-addr').parentElement.hidden = !addr.length;

    const mt = matchOf(r.rules);
    const live = $('#room-live');
    if (r.phase === 'playing') {
      live.className = 'room-live';
      live.textContent = 'Match in progress: ' + teamInfo(mt.home).name + (v.home ? ' (' + v.home.name + ')' : '') + ' vs ' + teamInfo(mt.away).name + (v.away ? ' (' + v.away.name + ')' : '') + ' on ' + groundName(mt.ground);
    } else if (r.phase === 'lobby' && S.result) {
      live.className = 'room-live room-live--result';
      live.replaceChildren(h('span', { class: 'result-k', text: 'Last match' }), P.icon('whistle'), h('span', { class: 'result-t', text: S.result }));
    }
    live.hidden = !(r.phase === 'playing' || (r.phase === 'lobby' && S.result));

    const vsp = $('#vs-pitch');
    if (vsp.dataset.ground !== String(mt.ground)) {
      vsp.dataset.ground = String(mt.ground);
      vsp.replaceChildren(P.ground(mt.ground));
    }
    $('#vs-pitch-name').replaceChildren(...groundLabel(mt.ground));
    $('#vs-col').title = 'Pitch: ' + groundName(mt.ground) + (groundJp(mt.ground) ? ' (' + groundJp(mt.ground) + ')' : '');

    const key = JSON.stringify([r.you, r.hostId, r.phase, mt, r.members.map((m) => [m.id, m.name, m.seat, m.ready, m.isHost, m.inMatch])]);
    if (key !== S.roomKey) {
      S.roomKey = key;
      const scr = $('#scr-room');
      const a = document.activeElement;
      const focusKey = a && scr.contains(a) && a.dataset ? a.dataset.key : null;
      $('#seat-home').replaceChildren(...seatPanel('home', v.home, v));
      $('#seat-away').replaceChildren(...seatPanel('away', v.away, v));
      $('#bench').replaceChildren(...benchPanel(v));
      if (focusKey && !document.contains(a)) {
        const f = scr.querySelector('[data-key="' + CSS.escape(focusKey) + '"]');
        if (f && !f.disabled) f.focus({ preventScroll: true });
        else focusScreen('room', defaultFocus('room'));
      } else if (a && a.disabled && scr.contains(a)) focusScreen('room', defaultFocus('room'));
    } else {
      for (const m of r.members) {
        const slot = $('#scr-room [data-member="' + m.id + '"] .m-ping');
        if (slot) slot.replaceChildren(pingEl(m.pingMs));
      }
    }

    const ready = $('#ready-btn');
    const seated = !!(v.me && v.me.seat !== 'bench');
    const readyNow = !!(v.me && v.me.ready);
    ready.disabled = !seated || r.phase !== 'lobby';
    ready.setAttribute('aria-checked', String(readyNow));
    $('#ready-label').textContent = !seated ? 'Take a seat to play' : readyNow ? 'Ready!' : 'Ready?';

    const kick = $('#kickoff-btn');
    kick.hidden = !v.isHost;
    const both = !!(v.home && v.away && v.home.ready && v.away.ready);
    kick.disabled = !both || r.phase !== 'lobby';
    kick.title = 'The game opens straight at kick-off: ' + fixture(mt) + '.';
    let why;
    if (r.phase === 'countdown') why = 'Kick-off: ' + fixture(mt) + '!';
    else if (r.phase === 'playing') why = 'The match is on. Back here at full time.';
    else if (!v.home || !v.away) why = 'Waiting for a player ' + (!v.home && !v.away ? 'on each side' : !v.home ? 'at Home' : 'at Away') + '.';
    else if (!v.home.ready || !v.away.ready) {
      const late = [v.home, v.away].filter((m) => !m.ready).map((m) => (m.id === v.you ? 'you' : m.name));
      why = 'Waiting for ' + late.join(' and ') + ' to get ready.';
    } else why = (v.isHost ? 'Both ready! Kick off and ' : 'Both ready: when the host kicks off, ') + fixture(mt) + ' starts at once, no menus.';
    if (!v.isHost && r.phase === 'lobby' && !(both)) why += ' The host kicks off.';
    $('#kickoff-why').textContent = why;

    renderRules(r.rules, v.isHost, r.phase);
    renderChat(r);
  }

  function renderRules(rules, isHost, phase) {
    const can = isHost && phase === 'lobby';
    const mt = matchOf(rules);
    for (const b of $$('#rule-pitch .pitch')) {
      b.setAttribute('aria-checked', String(Number(b.dataset.ground) === mt.ground));
      b.disabled = !can;
    }
    $('#pitch-name').replaceChildren(...groundLabel(mt.ground));
    for (const b of $$('#rule-mode button')) {
      b.setAttribute('aria-checked', String(b.dataset.mode === rules.mode));
      b.disabled = !can;
    }
    const d = $('#rule-delay');
    d.disabled = !can;
    if (!d.dataset.dragging) d.value = String(rules.inputDelay);
    paintDelay(Number(d.value));
    const sw = $('#sw-room-slowdown');
    sw.setAttribute('aria-checked', String(!!rules.removeSlowdown));
    sw.disabled = !can;
    $('#rules-who').textContent = isHost ? 'You set them' : 'Set by the host';
    $('#mode-note').textContent = rules.mode === 'rollback'
      ? 'Rollback: presses count at once; if the other side\'s arrive late, the game quietly puts things right.'
      : 'Delay: both games wait for each other\'s presses. Steady on a fast, wired network.';
    $('#delay-note').textContent = rules.mode === 'rollback'
      ? 'Frames a press waits before it counts. With rollback, 1 or 2 is plenty.'
      : 'Frames a press waits before it counts. Raise it if the game stutters; 2 to 4 suits most networks.';
  }

  function paintDelay(n) {
    $('#rule-delay').style.setProperty('--fill', n * 10 + '%');
    $('#rule-delay-out').textContent = plural(n, 'frame', 'frames');
  }

  function sendRules(patch) {
    if (!S.room) return;
    const mt = matchOf(S.room.rules);
    const rules = Object.assign({ homeTeam: mt.home, awayTeam: mt.away, ground: mt.ground }, S.room.rules, patch);
    S.room.rules = rules;
    renderRules(rules, S.room.you === S.room.hostId, S.room.phase);
    quietly(call('lobby_rules', { rules }));
  }

  /* The host's choice of ground: six swatches in the rules (a change asks both players to get ready again). */
  function buildPitches() {
    $('#rule-pitch').replaceChildren(...MATCH.GROUNDS.map((g, i) => h('button', {
      class: 'pitch', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-ground': String(i), title: groundName(i) + ' · ' + groundJp(i),
      'aria-label': groundName(i), onclick: () => {
        if (!S.room || matchOf(S.room.rules).ground === i) return;
        S.teamChangeAt = performance.now();
        SND.select();
        sendRules({ ground: i });
      },
    }, P.ground(i))));
  }

  function fmtAt(ms) {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0');
  }

  function renderChat(r) {
    const log = $('#chat-log');
    const lines = r.chat || [];
    const sig = lines.length + '|' + (lines.length ? lines[lines.length - 1].atMs + lines[lines.length - 1].text : '') + '|' + r.members.map((m) => m.id + m.seat).join();
    if (sig === S.chatSig) return;
    S.chatSig = sig;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
    log.replaceChildren(...lines.map((l) => {
      if (l.system) return h('li', { class: 'sys' }, P.icon('whistle'), h('span', { text: l.text }), h('time', { text: fmtAt(l.atMs) }));
      const m = r.members.find((x) => x.id === l.from);
      return h('li', null, h('b', { class: 'who who--' + (m ? m.seat : 'gone'), text: l.name }), h('span', { text: l.text }), h('time', { text: fmtAt(l.atMs) }));
    }));
    if (atEnd || lines.length < 3) log.scrollTop = log.scrollHeight;
  }

  async function sendChat(e) {
    e.preventDefault();
    const input = $('#chat-input');
    const text = input.value.trim();
    if (!text || !S.room) return;
    input.value = '';
    try {
      await call('lobby_chat', { text });
    } catch (_) {
      input.value = text;
    }
  }

  function seatTo(seat) {
    SND.select();
    quietly(call('lobby_seat', { seat }));
  }

  async function kickMember(m) {
    const ok = await confirmBox({ title: 'Send ' + m.name + ' off?', text: 'They leave the room. They can join again while it is open.', yes: 'Send off', no: 'Cancel', danger: true });
    if (ok) quietly(call('lobby_kick', { member: m.id }));
  }

  async function leaveRoom() {
    const r = S.room;
    if (!r) {
      go('browse');
      return;
    }
    const host = r.you === r.hostId;
    const ok = await confirmBox(host
      ? { title: 'Close the room?', text: 'You host it: everybody in it goes back to the list of rooms.', yes: 'Close room', no: 'Stay', danger: true }
      : { title: 'Leave the room?', text: 'You can join again while it is open.', yes: 'Leave', no: 'Stay' });
    if (!ok) return;
    try {
      await call('lobby_leave');
    } catch (_) {
      /* shown */
    }
    S.room = null;
    forgetRoom();
    hideCountdown();
    go('browse');
  }

  async function copyCode() {
    const code = S.room && S.room.roomCode;
    if (!code) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(code);
      ok = true;
    } catch (_) {
      const t = h('textarea', { class: 'sr' });
      t.value = code;
      document.body.append(t);
      t.select();
      try {
        ok = document.execCommand('copy');
      } catch (__) {
        ok = false;
      }
      t.remove();
      $('#room-code').focus();
    }
    $('#copy-text').textContent = ok ? 'Copied!' : 'Copy failed';
    later('copy', 1600, () => { $('#copy-text').textContent = 'Copy'; });
    if (ok) {
      SND.select();
      toast('Room code ' + code + ' copied. Send it to your friend!', 'info');
    }
  }

  /* ---------- kick-off: countdown, whistle, match ---------- */

  function whistle(kind) {
    const now = performance.now();
    if (kind !== 'peep' && now - S.whistleAt < 1500) return;
    if (kind !== 'peep') S.whistleAt = now;
    SND[kind]();
  }

  function phaseChange(prev, snap) {
    const was = prev ? prev.phase : 'lobby';
    if (snap.phase === 'countdown') {
      if (was !== 'countdown' || prev.countdown !== snap.countdown) showCountdown(snap.countdown);
    } else if (was === 'countdown') {
      if (snap.phase === 'playing' && !S.match) kickoffFlash();
      else hideCountdown();
    }
    if (was === 'playing' && snap.phase === 'lobby') {
      if (S.match && S.match.phase !== 'ended') onMatch({ phase: 'ended', slot: S.match.slot, reason: null });
      else if (!S.match && performance.now() - S.endedAt > 60000) whistle('fullTime');
    }
  }

  /* Who plays whom, where: under the countdown. */
  function fixtureLine() {
    const box = $('#count-match');
    if (!S.room) {
      box.replaceChildren();
      return;
    }
    const mt = matchOf(S.room.rules);
    box.replaceChildren(
      h('span', { class: 'fx-team' }, P.crest(mt.home), teamInfo(mt.home).name),
      h('span', { class: 'fx-vs', text: 'vs' }),
      h('span', { class: 'fx-team' }, teamInfo(mt.away).name, P.crest(mt.away)),
      h('span', { class: 'fx-pitch' }, P.ground(mt.ground), ...groundLabel(mt.ground)));
  }

  function showCountdown(n) {
    const ov = $('#ov-count'), num = $('#count-num');
    ov.hidden = false;
    $('#count-k').textContent = 'Kick-off in';
    const s = String(n == null ? '' : n);
    num.classList.remove('word', 'pop');
    num.replaceChildren(P.supports(s, true) ? P.text(s, PX.countBig) : P.text(s, PX.count));
    fixtureLine();
    void num.offsetWidth;
    num.classList.add('pop');
    whistle('peep');
  }

  function kickoffFlash() {
    const ov = $('#ov-count'), num = $('#count-num');
    ov.hidden = false;
    $('#count-k').textContent = 'Here we go';
    num.classList.remove('pop');
    num.classList.add('word');
    num.replaceChildren(P.text('KICK OFF!', PX.count));
    fixtureLine();
    void num.offsetWidth;
    num.classList.add('pop');
    whistle('kickoff');
    later('count', 1400, hideCountdown);
  }

  function hideCountdown() {
    clearTimeout(timers.count);
    $('#ov-count').hidden = true;
  }

  function onMatch(m) {
    if (!m) return;
    S.match = m;
    clearTimeout(S.matchTimer);
    if (m.phase === 'starting') {
      hideCountdown();
      whistle('kickoff');
    }
    if (m.phase === 'ended') {
      hideCountdown();
      whistle('fullTime');
      refreshSettings();
      if (m.reason) S.matchReason = m.reason;
      S.endedAt = performance.now();
      S.matchTimer = setTimeout(closeMatch, 9000);
    }
    renderMatch();
    const ov = $('#ov-match');
    if (ov.hidden) openOverlay(ov, { cancel: () => { if (S.match && S.match.phase === 'ended') closeMatch(); } });
    else {
      const f = ov.querySelector('[data-default]');
      if (f) f.focus();
    }
  }

  function renderMatch() {
    const m = S.match;
    if (!m) return;
    const v = S.room ? roomView(S.room) : null;
    const mt = matchOf(S.room && S.room.rules);
    const mine = m.slot === 0 ? mt.home : m.slot === 1 ? mt.away : null;
    const side = m.slot === 0 ? 'Home (player 1)' : m.slot === 1 ? 'Away (player 2)' : null;
    const fullTime = m.phase === 'ended' && (!m.reason || /full[ -]?time/i.test(m.reason));
    const title = m.phase === 'ended' ? (fullTime ? 'FULL TIME' : 'MATCH OVER') : m.phase === 'starting' ? 'KICK OFF!' : 'MATCH ON';
    const card = $('#match-card');
    const team = (which, t, player) => h('div', { class: 'match-side match-side--' + which }, P.crest(t),
      h('span', { class: 'ms-names' }, h('b', { text: teamInfo(t).name }), h('small', { text: player })));
    const vs = h('div', { class: 'match-vs' },
      team('home', mt.home, v && v.home ? v.home.name : 'Home'),
      h('span', { class: 'vs-mark', text: 'VS' }),
      team('away', mt.away, v && v.away ? v.away.name : 'Away'));
    const kids = [
      h('h2', { class: 'sr', id: 'match-h', text: title }),
      h('div', { class: 'match-title', 'aria-hidden': 'true' }, P.text(title, PX.title)),
      vs,
      h('p', { class: 'match-pitch' }, P.ground(mt.ground), ...groundLabel(mt.ground)),
    ];
    const you = side ? 'You play ' + side + ' with ' + teamInfo(mine).name + '. ' : '';
    if (m.phase === 'starting') {
      kids.push(h('p', { class: 'sub', text: 'Straight to kick-off: no title, no menus.' }), h('p', { class: 'detail', text: you }));
    } else if (m.phase === 'playing') {
      kids.push(h('p', { class: 'sub', text: 'The game plays in its own window.' }),
        h('p', { class: 'detail', text: you + 'At full time you come back here. Escape ends the match for both of you.' }));
    } else {
      const reason = S.result || (fullTime ? 'Good game!' : capital(m.reason));
      kids.push(h('p', { class: 'sub', text: reason }),
        h('button', { class: 'btn btn--gold', type: 'button', 'data-default': '', onclick: closeMatch }, 'Back to the room'),
        h('small', { class: 'auto', text: 'Back to the room by itself in a few seconds.' }));
    }
    const focused = document.activeElement && card.contains(document.activeElement);
    card.replaceChildren(...kids);
    if (focused) {
      const f = card.querySelector('[data-default]');
      if (f) f.focus();
    }
  }

  function closeMatch() {
    clearTimeout(S.matchTimer);
    S.match = null;
    closeOverlay($('#ov-match'));
    if (S.room && S.screen === 'room' && !topOverlay()) focusScreen('room', defaultFocus('room'));
  }

  /* ---------- hints bar ---------- */

  function renderHints() {
    const pad = document.documentElement.dataset.input === 'pad';
    const k = (pk, kk) => (pad ? pk : kk);
    let items;
    if (S.capture) items = [[S.capture.device === 'gamepad' ? 'Esc' : k('B', 'Esc'), 'Cancel', S.capture.device === 'gamepad' ? false : pad]];
    else if (topOverlay()) items = [[k('A', 'Enter'), 'Choose'], [k('B', 'Esc'), 'Back']];
    else {
      items = [[k('A', 'Enter'), 'Choose']];
      if (S.screen !== 'home' && S.screen !== 'first-run') items.push([k('B', 'Esc'), S.screen === 'room' ? 'Leave' : 'Back']);
      items.push([k('D-pad', '← ↑ → ↓'), 'Move']);
      if (S.screen === 'controls' && pad) items.push(['LB RB', 'Player']);
    }
    $('#hints').replaceChildren(...items.map(([key, what, asPad]) => h('span', { class: 'hint' }, h('span', { class: (asPad == null ? pad : asPad) ? 'padb' : 'kbd', text: key }), what)));
  }

  function setInput(mode) {
    const root = document.documentElement;
    if (root.dataset.input === mode) return;
    root.dataset.input = mode;
    renderHints();
  }

  /* ---------- moving around: arrows, D-pad, stick ---------- */

  function visible(el) {
    if (!el || !el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  function focusables(root) {
    return $$('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])', root).filter(
      (el) => !el.disabled && !el.closest('[hidden]') && !el.closest('[inert]') && visible(el));
  }

  function navRoot() {
    const o = topOverlay();
    return o ? o.el : $('#app');
  }

  function score(a, b, dir) {
    const acx = (a.left + a.right) / 2, acy = (a.top + a.bottom) / 2;
    const bcx = (b.left + b.right) / 2, bcy = (b.top + b.bottom) / 2;
    let gap, cross, centre;
    if (dir === 'down' || dir === 'up') {
      if (dir === 'down' ? bcy <= acy + 4 || b.bottom <= a.bottom : bcy >= acy - 4 || b.top >= a.top) return Infinity;
      gap = Math.max(0, dir === 'down' ? b.top - a.bottom : a.top - b.bottom);
      cross = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
      centre = Math.abs(acx - bcx);
    } else {
      if (dir === 'right' ? bcx <= acx + 4 || b.right <= a.right : bcx >= acx - 4 || b.left >= a.left) return Infinity;
      gap = Math.max(0, dir === 'right' ? b.left - a.right : a.left - b.right);
      cross = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
      centre = Math.abs(acy - bcy);
    }
    return gap * 1.5 + cross * 1.2 + centre * 0.1 + (cross > 0 ? 20 : 0);
  }

  function moveFocus(dir) {
    const root = navRoot();
    const list = focusables(root);
    const cur = document.activeElement;
    if (!cur || cur === document.body || !list.includes(cur)) {
      const f = topOverlay() ? list[0] : defaultFocus(S.screen) || list[0];
      if (f) f.focus();
      return;
    }
    const a = cur.getBoundingClientRect();
    let best = null, bestScore = Infinity;
    for (const el of list) {
      if (el === cur) continue;
      const s = score(a, el.getBoundingClientRect(), dir);
      if (s < bestScore) {
        bestScore = s;
        best = el;
      }
    }
    if (best) {
      best.focus({ preventScroll: true });
      best.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      SND.move();
    }
  }

  function onKeyDown(e) {
    setInput('keys');
    SND.unlock();
    S.untouched = false;
    if (S.capture) {
      captureKey(e);
      return;
    }
    const t = e.target;
    const typing = isTyping(t);
    if (e.key === 'Escape') {
      e.preventDefault();
      if (typing && t.value && t.id === 'chat-input') {
        t.value = '';
        return;
      }
      back();
      return;
    }
    const dir = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
    if (dir) {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if ((typing || isRange(t)) && (dir === 'left' || dir === 'right')) return;
      e.preventDefault();
      moveFocus(dir);
      return;
    }
    if (e.key === 'Backspace' && !typing) {
      e.preventDefault();
      back();
      return;
    }
    if (e.key === 'Enter' && typing && t.dataset.submit) {
      e.preventDefault();
      const b = $(t.dataset.submit);
      if (b && !b.disabled) b.click();
      return;
    }
    if (e.key === 'Enter' && t.id === 'name') {
      e.preventDefault();
      commitName();
    }
  }

  function onKeyUp(e) {
    if (S.capture || (S.swallowKeyUp && e.code === S.swallowKeyUp)) {
      e.preventDefault();
      e.stopPropagation();
      if (!S.capture) S.swallowKeyUp = null;
    }
  }

  /* ---------- the gamepad drives the launcher too ---------- */

  const GP = { prev: {}, dir: null, since: 0, last: 0 };

  function padFrame(now) {
    requestAnimationFrame(padFrame);
    const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter((p) => p && p.connected) : [];
    if (S.screen === 'controls') livePad(pads);
    if (!pads.length || !document.hasFocus()) {
      GP.prev = {};
      GP.dir = null;
      return;
    }
    if (S.capture && S.capture.device === 'gamepad') {
      padCapture(pads);
      GP.prev = { 0: true, 1: true };
      return;
    }
    const held = (i) => pads.some((p) => p.buttons[i] && p.buttons[i].pressed);
    const down = { 0: held(0), 1: held(1), 4: held(4), 5: held(5), 9: held(9) };
    const edge = (i) => down[i] && !GP.prev[i];
    let dir = held(12) ? 'up' : held(13) ? 'down' : held(14) ? 'left' : held(15) ? 'right' : null;
    if (!dir)
      for (const p of pads) {
        const x = p.axes[0] || 0, y = p.axes[1] || 0;
        if (Math.max(Math.abs(x), Math.abs(y)) > 0.6) {
          dir = Math.abs(x) > Math.abs(y) ? (x < 0 ? 'left' : 'right') : y < 0 ? 'up' : 'down';
          break;
        }
      }
    if (dir || Object.keys(down).some((i) => edge(i))) {
      setInput('pad');
      S.untouched = false;
    }
    if (S.capture) {
      if (edge(1)) cancelCapture();
      GP.prev = down;
      GP.dir = dir;
      return;
    }
    if (dir) {
      if (dir !== GP.dir) {
        GP.since = GP.last = now;
        padDir(dir);
      } else if (now - GP.since > 380 && now - GP.last > 115) {
        GP.last = now;
        padDir(dir);
      }
    }
    GP.dir = dir;
    if (edge(0) || edge(9)) padActivate();
    if (edge(1)) back();
    if (S.screen === 'controls' && !topOverlay() && (edge(4) || edge(5))) {
      setPlayer(edge(4) ? 0 : 1);
      SND.move();
    }
    GP.prev = down;
  }

  function padDir(dir) {
    const a = document.activeElement;
    if (isRange(a) && (dir === 'left' || dir === 'right')) {
      const step = a.id === 'volume' ? 5 : 1;
      const v = Math.min(Number(a.max), Math.max(Number(a.min), Number(a.value) + (dir === 'left' ? -step : step)));
      if (v !== Number(a.value)) {
        a.value = String(v);
        a.dispatchEvent(new Event('input', { bubbles: true }));
        a.dispatchEvent(new Event('change', { bubbles: true }));
        SND.move();
      }
      return;
    }
    moveFocus(dir);
  }

  function padActivate() {
    const a = document.activeElement;
    if (!a || a === document.body || !navRoot().contains(a)) {
      const f = topOverlay() ? focusables(navRoot())[0] : defaultFocus(S.screen);
      if (f) f.focus();
      return;
    }
    if (isRange(a)) return;
    if (isTyping(a)) {
      if (a.dataset.submit) {
        const b = $(a.dataset.submit);
        if (b && !b.disabled) b.click();
      } else if (a.form) a.form.requestSubmit();
      else if (a.id === 'name') commitName();
      return;
    }
    SND.select();
    a.click();
  }

  function padCapture(pads) {
    const c = S.capture;
    const busy = pads.some((p) => K.padBusy(p));
    if (c.waitRelease) {
      if (!busy) {
        c.waitRelease = false;
        renderControls();
      }
      return;
    }
    for (const p of pads) {
      const n = K.padPressed(p);
      if (n) {
        finishCapture(n);
        return;
      }
    }
  }

  /* ---------- wiring ---------- */

  function wire() {
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerdown', (e) => {
      setInput('pointer');
      SND.unlock();
      S.untouched = false;
      if (S.capture && !S.capture.btn.contains(e.target)) cancelCapture();
    }, true);
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());
    window.addEventListener('contextmenu', (e) => { if (!isTyping(e.target)) e.preventDefault(); });

    for (const b of $$('[data-back]')) b.addEventListener('click', back);
    $('#choose-rom').addEventListener('click', chooseRom);

    $('#mi-kickoff').addEventListener('click', () => play(false));
    $('#mi-continue').addEventListener('click', () => play(true));
    $('#mi-online').addEventListener('click', () => { SND.select(); go('browse'); });
    $('#mi-settings').addEventListener('click', () => { SND.select(); go('settings'); });
    $('#mi-controls').addEventListener('click', () => { SND.select(); go('controls'); });
    $('#mi-quit').addEventListener('click', () => { SND.back(); quietly(call('quit')); });
    const help = (e) => {
      const mi = e.target.closest && e.target.closest('.mi');
      if (mi) $('#menu-help').textContent = mi.dataset.help;
    };
    $('#menu').addEventListener('focusin', help);
    $('#menu').addEventListener('mouseover', help);
    $('#open-root').addEventListener('click', () => quietly(call('open_folder', { what: 'root' })));
    $('#run-hide').addEventListener('click', () => closeOverlay($('#ov-running')));

    $$('#seg-full button').forEach((b) => b.addEventListener('click', () => {
      const v = b.dataset.full === '1';
      save((st) => { st.fullscreen = v; }, 'fullscreen');
    }));
    for (const [id, key] of [['#sw-smooth', 'smoothMotion'], ['#sw-slowdown', 'removeSlowdown'], ['#sw-flicker', 'removeFlicker']])
      $(id).addEventListener('click', () => {
        if (!S.settings) return;
        const v = !S.settings[key];
        save((st) => { st[key] = v; }, key);
      });
    const vol = $('#volume');
    vol.addEventListener('input', () => {
      vol.dataset.dragging = '1';
      const v = Number(vol.value);
      paintVolume(v);
      save((st) => { st.volume = v; }, 'volume', 260);
    });
    vol.addEventListener('change', () => {
      delete vol.dataset.dragging;
      const v = Number(vol.value);
      save((st) => { st.volume = v; }, 'volume');
    });
    $('#reset').addEventListener('click', restoreDefaults);
    /* Back from the game, or from another window: the files may have changed meanwhile. */
    const wake = () => {
      if (!S.booted || document.hidden || performance.now() - S.refreshedAt < 500) return;
      refreshSettings();
    };
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);

    $$('.ptab').forEach((t) => t.addEventListener('click', () => setPlayer(Number(t.dataset.player))));

    const name = $('#name');
    name.addEventListener('input', () => { $('#name-count').textContent = name.value.length + '/16'; });
    name.addEventListener('change', commitName);
    $('#room-name').addEventListener('input', () => { S.roomNameTouched = true; });
    $('#host-btn').addEventListener('click', hostRoom);
    $('#join-btn').addEventListener('click', () => joinRoom($('#join-target').value));

    $('#leave-btn').addEventListener('click', leaveRoom);
    $('#team-cancel').addEventListener('click', () => closeOverlay($('#ov-team')));
    $('#room-code').addEventListener('click', copyCode);
    $('#ready-btn').addEventListener('click', () => {
      const me = S.room && S.room.members.find((m) => m.id === S.room.you);
      if (!me) return;
      SND.select();
      quietly(call('lobby_ready', { ready: !me.ready }));
    });
    $('#kickoff-btn').addEventListener('click', () => { SND.select(); quietly(call('lobby_kickoff')); });
    $$('#rule-mode button').forEach((b) => b.addEventListener('click', () => sendRules({ mode: b.dataset.mode })));
    $('#sw-room-slowdown').addEventListener('click', () => S.room && sendRules({ removeSlowdown: !S.room.rules.removeSlowdown }));
    const delay = $('#rule-delay');
    delay.addEventListener('input', () => {
      delay.dataset.dragging = '1';
      paintDelay(Number(delay.value));
      later('delay', 280, () => sendRules({ inputDelay: Number(delay.value) }));
    });
    delay.addEventListener('change', () => {
      delete delay.dataset.dragging;
      clearTimeout(timers.delay);
      sendRules({ inputDelay: Number(delay.value) });
    });
    $('#chat-form').addEventListener('submit', sendChat);
  }

  /* ---------- start ---------- */

  async function boot() {
    if (!window.__TAURI__) {
      try {
        await loadScript('mock.js');
      } catch (_) {
        /* nothing to talk to */
      }
    }
    if (!window.__TAURI__ || !window.__TAURI__.core || !window.__TAURI__.event) {
      document.body.classList.add('ready');
      toast('The launcher\'s window could not reach the program. Start Nekketsu-Soccer-Recomp.exe again.', 'bad', { ms: 600000 });
      return;
    }
    invoke = window.__TAURI__.core.invoke;
    listen = window.__TAURI__.event.listen;
    pixelize(document);
    buildShapes();
    buildBindRows();
    buildPadArt();
    buildFavourites();
    buildPitches();
    wire();
    renderHints();

    await Promise.all([
      listen('status', (e) => onStatus(e.payload)),
      listen('rom-result', (e) => onRomResult(e.payload)),
      listen('drop-hover', (e) => onDropHover(e.payload)),
      listen('lobby-rooms', (e) => onRooms(e.payload)),
      listen('lobby-room', (e) => onRoom(e.payload)),
      listen('lobby-closed', (e) => onClosed(e.payload)),
      listen('match', (e) => onMatch(e.payload)),
      listen('engine-exited', (e) => onEngineExited(e.payload)),
    ]);

    let status = null, settings = null;
    for (let i = 0; i < 6 && !(status && settings); i++) {
      try {
        [status, settings] = await Promise.all([invoke('status'), invoke('get_settings')]);
      } catch (e) {
        if (i === 5) toast(errText(e));
        else await sleep(300 + i * 200);
      }
    }
    if (settings) applySettings(settings);
    if (status) S.status = status;
    renderHome();
    renderFooter();

    const mock = window.__NSR_MOCK__ || {};
    if (mock.hostInfo) S.hostInfo = mock.hostInfo;
    if (mock.joinVia) S.joinVia = mock.joinVia;

    S.booted = true;
    if (window.NSR_STADIUM) window.NSR_STADIUM.start();
    requestAnimationFrame(padFrame);
    document.body.classList.add('ready');
    const first = !status || status.rom === 'missing' ? 'first-run' : S.room ? 'room' : SCREENS[mock.start] ? mock.start : 'home';
    if (S.room) {
      trackResult(null, S.room);
      seatMoves(S.room);
    }
    go(first, { instant: true });
    if (S.room) phaseChange(null, S.room);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
