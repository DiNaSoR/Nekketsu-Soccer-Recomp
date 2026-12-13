/* app.js - the launcher's screens and everything they do.
 *
 * Talks to the Rust side only through window.__TAURI__ (core.invoke, event.listen) with the commands and events of
 * the launcher contract. In a plain browser, without Tauri, mock.js stands in for it so every screen can be previewed.
 * Plays well with a mouse, a keyboard (arrows move, Enter chooses, Esc goes back) and a gamepad (D-pad or stick
 * moves, A chooses, B goes back, LB/RB switch the player on the controls screen).
 */
(function () {
  'use strict';

  const P = window.NSR_PIXEL, K = window.NSR_KEYS;
  /* The painted art and the music and sounds (assets.js, audio.js); everything still works without them. */
  const A = window.NSR_ASSETS || null;
  const AU = window.NSR_AUDIO || {
    unlock() {}, theme() {}, ambience() {}, sting: () => Promise.resolve(false), sfx() {}, away() {}, preload() {},
    prefs: () => ({ music: 70, sounds: 80, mute: false }), setPrefs() {}, state: () => ({}),
  };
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
  /* Each screen's painted scene, theme and crowd: a game room at night, the title, the option screens, the floodlit
   * stands, the locker room (the crowd heard through its walls). */
  const SCENE = { 'first-run': 'room', home: 'title', settings: 'options', controls: 'options', browse: 'stadium', room: 'locker' };
  const MUSIC = { home: 'title', settings: 'menu', controls: 'menu', browse: 'lobby', room: 'lobby' };
  const CROWD = { browse: { gain: 1 }, room: { gain: 0.85, muffled: true } };
  const ART_FIRST = ['crt-room', 'console', 'cartridge'];
  const ART_TITLE = ['keyart', 'logo'];
  const ART_LATER = ['controller', 'stadium-night', 'locker-room', 'vs-burst', 'referee', 'trophy',
    'captain-0', 'captain-1', 'captain-2', 'captain-3', 'captain-4', 'crest-0', 'crest-1', 'crest-2', 'crest-3', 'crest-4',
    'pitch-0', 'pitch-1', 'pitch-2', 'pitch-3', 'pitch-4', 'pitch-5'];
  const SFX = ['ui-move', 'ui-select', 'ui-back', 'ui-toggle', 'ui-error'];
  const SFX_LATER = ['chat-pop', 'copy', 'join', 'leave', 'ready', 'unready', 'count', 'go', 'whistle', 'whistle-fulltime',
    'crowd-roar', 'vs-slam', 'cartridge', 'power-on'];
  const ATTRACT_MS = 45000;
  const TEAM = { home: ['#e03131', '#a51d1d'], away: ['#1c7ed6', '#0f4f8f'] };
  const MATCH = window.NSR_MATCH || { TEAMS: [], GROUNDS: [] };
  const TEAM_COUNT = MATCH.TEAMS.length || 5, GROUND_COUNT = MATCH.GROUNDS.length || 6;

  let invoke = null, listen = null;

  const S = {
    booted: false, status: null, settings: null, screen: null, lastFocus: {},
    rooms: [], room: null, roomKey: null, hostInfo: null, joinVia: null, chatSig: '',
    ctrlPlayer: 0, capture: null, swallowKeyUp: null, match: null, matchTimer: 0, endedAt: -1e9, refreshQueued: false, refreshedAt: -1e9,
    mySeat: undefined, enteredByMe: false, teamChangeAt: -1e9, result: null, awaitResult: false, awaitUntil: 0, kickAtMs: -1, playMarkAt: -1, matchReason: null,
    running: false, busy: new Set(), roomNameTouched: false, whistleAt: -1e9, padHeldKey: '',
    lineup: null, final: null,
    attract: false, idleAt: 0, inserting: false, vs: null, kbHeld: new Set(), padHeld: new Set(), liveKey: '',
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
    vsbig: { bold: true, bands: [['#ffffff', 2], ['#ffe066', 3], ['#ffa94d', 2]], outline: P.INK, shadow: '#7a0f0f', shadowOffset: [1, 1] },
    push: { bold: true, bands: [['#ffffff', 2], ['#ffe066', 3], ['#ffc23d', 2]], outline: P.INK, shadow: '#000', shadowOffset: [1, 1] },
    tv: { bold: true, bands: [['#ffffff', 3], ['#d0ebff', 2], ['#a5d8ff', 2]], outline: '#0b1a5e', shadow: '#000', shadowOffset: [1, 1] },
  };

  /* A painted picture with its drawn stand-in: the stand-in shows until the picture has loaded, and for good without it. */
  function artPair(cls, name, fallback) {
    const box = h('span', { class: 'art-pair' + (cls ? ' ' + cls : '') });
    const im = A ? A.make(name) : null;
    if (im) box.append(im);
    if (fallback) box.append(fallback);
    return box;
  }

  const pitchThumb = (i, cls) => artPair('pitch-thumb' + (cls ? ' ' + cls : ''), 'pitch-' + i, P.ground(i));
  const crestArt = (t, cls) => artPair(cls || 'crest-slot', 'crest-' + t, P.crest(t));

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
    if (kind !== 'info') AU.sfx('ui-error', { gap: 300 });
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
    closeCredits();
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
    S.idleAt = performance.now();
    if (name === 'browse' && from !== 'browse') S.rooms = [];
    S.attract = name === 'home' && !!o.attract;
    if (name === 'home' && S.attract) S.lastFocus.home = null;
    music(name);
    wipe(() => {
      if (S.screen !== name) return;
      for (const n in SCREENS) {
        const el = screenEl(n), on = n === name;
        el.hidden = !on;
        el.inert = !on;
        el.classList.toggle('enter', on && !!from && !still.matches);
      }
      document.body.dataset.screen = name;
      setScene(name);
      $('#scr-home').classList.toggle('attract', S.attract);
      render(name);
      focusScreen(name, o.focus);
      renderHints();
    }, !!from && !o.instant);
  }

  /* The painting behind a screen (its pictures load now if they were not yet). */
  function setScene(name) {
    const scene = SCENE[name] || 'title';
    document.body.dataset.scene = scene;
    for (const el of $$('#scenes .scene')) el.classList.toggle('on', el.dataset.scene === scene);
    if (A) {
      A.bind($('#scenes .scene[data-scene="' + scene + '"]'));
      A.bind(screenEl(name));
    }
    if (name === 'first-run') placeTv();
    stadiumNeeded();
  }

  /* The pixel stadium only stands in for a missing title or stands painting; otherwise it rests. */
  function stadiumNeeded() {
    const st = window.NSR_STADIUM;
    if (!st || !st.pause) return;
    const scene = document.body.dataset.scene;
    const painted = (scene === 'title' && A && A.has('keyart')) || (scene === 'stadium' && A && A.has('stadium-night'));
    st.pause(painted || (scene !== 'title' && scene !== 'stadium'));
  }

  /* Each screen's theme, crossfading; online, the crowd under it. Silent while the game runs. */
  function music(name) {
    AU.theme(MUSIC[name] || null, 1.2);
    AU.ambience(CROWD[name] ? 'crowd-loop' : null, CROWD[name]);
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
        if (S.attract) return $('#push-start');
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
        if (window.NSR_WEB && S.room?.phase !== 'lobby') return S.room?.ai ? $('#leave-btn') : $('#room-code');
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
        AU.sfx('ui-back');
        o.opts.cancel();
      }
      return;
    }
    if (S.capture) {
      cancelCapture();
      return;
    }
    if (S.screen === 'settings' || S.screen === 'controls' || S.screen === 'browse') {
      AU.sfx('ui-back');
      go('home');
    } else if (S.screen === 'room') leaveRoom();
  }

  /* ---------- status, footer, home ---------- */

  function onStatus(st) {
    if (!st) return;
    S.status = st;
    renderHome();
    renderFooter();
    if (!S.booted) return;
    if (st.rom === 'missing' && S.screen !== 'first-run' && !S.room) go('first-run');
    else if (st.rom === 'ready' && S.screen === 'first-run') insertCartridge();
  }

  function renderFooter() {
    const st = S.status;
    if (!st) return;
    // Both hosts report the launcher package version. The engine hash is for room compatibility.
    const [major, minor, patch] = st.version.split('.');
    const label = 'v' + major + '.' + minor.padStart(2, '0') + (patch && patch !== '0' ? '.' + patch : '');
    $('#ver').textContent = label;
    $('#ver').title = [st.build && 'Engine ' + st.build, st.root].filter(Boolean).join(' · ');
    $('#credits-version').textContent = label;
  }

  function closeCredits() {
    const notices = $('#license-dialog');
    if (notices && !notices.hidden) closeLicenses();
    const credits = $('#credits-dialog');
    if (!credits.hidden) closeOverlay(credits);
  }

  function closeLicenses() {
    $('#credits-dialog').inert = false;
    closeOverlay($('#license-dialog'));
    $('#credits-licenses').focus();
  }

  function showLicenses() {
    const notices = $('#license-dialog');
    if (!notices) {
      quietly(call('open_folder', { what: 'licenses' }));
      return;
    }
    $('#credits-dialog').inert = true;
    openOverlay(notices, { cancel: closeLicenses });
    window.NSR_WEB.loadLicenses();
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

  /* The title waits behind PUSH START: when the launcher opens, and again after a while with nobody at the controls.
   * That first press is also what lets a browser start the music. */
  function pressStart() {
    if (!S.attract || S.screen !== 'home') return;
    S.attract = false;
    S.idleAt = performance.now();
    AU.unlock();
    AU.sfx('go');
    $('#scr-home').classList.remove('attract');
    focusScreen('home', defaultFocus('home'));
    renderHints();
  }

  function attractAgain() {
    if (S.screen !== 'home' || S.attract || topOverlay() || S.running) return;
    S.attract = true;
    S.lastFocus.home = null;
    $('#scr-home').classList.add('attract');
    focusScreen('home', $('#push-start'));
    renderHints();
  }

  /* An old TV switching on: a dot, a line, the picture. */
  function crtOn() {
    if (still.matches) return;
    const fx = $('#crt-fx');
    fx.classList.remove('on');
    void fx.offsetWidth;
    fx.classList.add('on');
    later('crt', 1000, () => fx.classList.remove('on'));
  }

  async function play(resume) {
    if (S.running) return;
    S.running = true;
    openOverlay($('#ov-running'), {});
    clearTimeout(timers.flush);
    later('away', 900, () => { if (S.running) AU.away(true); });
    await serial(flush);
    try {
      await invoke('play', { resume });
    } catch (e) {
      S.running = false;
      clearTimeout(timers.away);
      AU.away(false);
      closeOverlay($('#ov-running'));
      toast(errText(e));
    }
  }

  function onEngineExited(p) {
    const e = p || {};
    refreshSettings();
    clearTimeout(timers.away);
    AU.away(false);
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

  /* ---------- first run: the TV in the game room ---------- */

  /* The room painting covers the window, centred, like its <img>: picture pixels to window pixels. */
  function roomMap() {
    if (!A || !A.has('crt-room')) return null;
    const sz = A.size('crt-room');
    if (!sz || !sz.w || !sz.h) return null;
    const W = window.innerWidth, H = window.innerHeight;
    const s = Math.max(W / sz.w, H / sz.h);
    const box = $('#screens').getBoundingClientRect();
    return { s, k: sz.w / 1920, ox: (W - sz.w * s) / 2 - box.left, oy: (H - sz.h * s) / 2 - box.top };
  }

  /* The painted TV's screen (from the art's manifest) becomes the drop zone. */
  function placeTv() {
    const m = roomMap(), tv = $('#tv');
    if (!m) return;
    const r = A.screen();
    tv.style.setProperty('--tv-x', Math.round(m.ox + r.x * m.s) + 'px');
    tv.style.setProperty('--tv-y', Math.round(m.oy + r.y * m.s) + 'px');
    tv.style.setProperty('--tv-w', Math.round(r.w * m.s) + 'px');
    tv.style.setProperty('--tv-h', Math.round(r.h * m.s) + 'px');
    if (r.radius) tv.style.setProperty('--tv-r', Math.round(r.radius * m.s) + 'px');
    placeCart(m);
  }

  /* The cartridge waits on the tatami beside the painted console, and goes into its slot (both measured on the
   * painting, in its 1920-wide pixels: the bottom centre of the cartridge, and the middle of the slot's opening). */
  const CART_REST = { x: 905, y: 885, w: 190 }, CART_SLOT = { x: 1185, y: 766, w: 146 };

  function placeCart(map) {
    const m = map || roomMap();
    const cart = $('.prop-cart');
    if (!m || !cart) return;
    const cs = A.size('cartridge') || { w: 800, h: 900 };
    const u = m.s * m.k, w = CART_REST.w * u, h = (w * cs.h) / cs.w;
    const scale = CART_SLOT.w / CART_REST.w;
    cart.style.setProperty('--cart-x', (m.ox + CART_REST.x * u - w / 2).toFixed(1) + 'px');
    cart.style.setProperty('--cart-y', (m.oy + CART_REST.y * u - h).toFixed(1) + 'px');
    cart.style.setProperty('--cart-w', w.toFixed(1) + 'px');
    cart.style.setProperty('--in-dx', ((CART_SLOT.x - CART_REST.x) * u).toFixed(1) + 'px');
    cart.style.setProperty('--in-dy', ((CART_SLOT.y - CART_REST.y) * u).toFixed(1) + 'px');
    cart.style.setProperty('--in-s', scale.toFixed(3));
    cart.style.setProperty('--in-dd', (0.58 * h * scale).toFixed(1) + 'px');
  }

  /* Into the TV: the room grows around its screen until the screen is the whole window. */
  function zoomIntoTv() {
    const r = $('#dropzone').getBoundingClientRect();
    if (!r.width || !r.height) return;
    const W = window.innerWidth, H = window.innerHeight;
    const s = Math.min(8, Math.max(W / r.width, H / r.height) * 1.04);
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const body = document.body;
    $('#scr-first').classList.remove('enter');
    body.style.setProperty('--zx', ((W / 2 - s * cx) / (1 - s)).toFixed(1) + 'px');
    body.style.setProperty('--zy', ((H / 2 - s * cy) / (1 - s)).toFixed(1) + 'px');
    body.style.setProperty('--zs', s.toFixed(3));
    body.classList.add('tv-zoom');
  }

  // Start loading during the cartridge animation, only after the ROM is accepted.
  // Leaving by click, natural end, or a failed download always runs the same cleanup.
  let skipOpening = null;
  function prepareOpening(film) {
    const src = film.dataset.src;
    film.preload = 'auto';
    // Pages and the embedded asset handler can answer a byte range with
    // the whole file. Give iOS and the Windows webview a seekable local URL.
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    if (!ios && !window.__TAURI__) {
      film.src = src;
      return null;
    }
    const controller = new AbortController();
    const ready = fetch(src, { signal: controller.signal })
      .then(r => r.ok ? r.blob() : null).catch(() => null);
    return { ready, controller };
  }

  function playOpening(file, next) {
    const layer = $('#opening'), film = $('#opening-film');
    const skip = $('#opening-skip'), sound = $('#opening-sound');
    const prefs = AU.prefs();
    const upright = window.NSR_WEB && matchMedia('(orientation: portrait)');
    const covered = () => document.hidden || upright?.matches;
    let timer, attempt = 0, localUrl;
    function finish() {
      if (skipOpening !== finish) return;
      skipOpening = null;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', sync);
      upright?.removeEventListener('change', sync);
      film.onended = film.onerror = film.onplaying = film.ontimeupdate = null;
      skip.onclick = sound.onclick = null;
      layer.hidden = sound.hidden = true;
      layer.classList.remove('is-playing');
      film.pause();
      film.removeAttribute('src');
      film.load();
      file?.controller.abort();
      if (localUrl) URL.revokeObjectURL(localUrl);
      AU.away(false);
      next();
    }
    function heartbeat() {
      clearTimeout(timer);
      if (!covered()) timer = setTimeout(finish, file && !localUrl ? 25000 : 10000);
    }
    async function sync() {
      const id = ++attempt;
      heartbeat();
      if (covered()) { film.pause(); return; }
      try {
        if (file && !localUrl) {
          const bytes = await file.ready;
          if (skipOpening !== finish || id !== attempt) return;
          if (!bytes?.size) return finish();
          localUrl = URL.createObjectURL(bytes.slice(0, bytes.size, 'video/mp4'));
          film.src = localUrl;
          heartbeat();
        }
        await film.play();
      } catch (err) {
        if (skipOpening !== finish || id !== attempt) return;
        // Some mobile browsers require a second gesture for audible playback.
        if (err.name !== 'NotAllowedError' || film.muted) return finish();
        film.muted = true;
        sound.hidden = false;
        sync();
      }
    }
    skipOpening = finish;
    if (film.error) return finish();
    layer.hidden = false;
    AU.away(true);
    film.muted = prefs.mute || prefs.music === 0;
    try { film.volume = Math.max(0, Math.min(1, prefs.music / 100)); } catch { /* Hardware volume only. */ }
    film.onended = film.onerror = skip.onclick = finish;
    film.onplaying = () => layer.classList.add('is-playing');
    film.ontimeupdate = heartbeat;
    sound.onclick = () => {
      film.muted = false;
      sound.hidden = true;
      skip.focus({ preventScroll: true });
      sync();
    };
    document.addEventListener('visibilitychange', sync);
    upright?.addEventListener('change', sync);
    skip.focus({ preventScroll: true });
    sync();
  }

  function insertCartridge() {
    if (S.inserting || S.screen !== 'first-run') return;
    S.inserting = true;
    $('#app').inert = true;
    const file = prepareOpening($('#opening-film'));
    const calm = still.matches;
    const tv = $('#tv'), props = $('.props');
    AU.unlock();
    placeCart();
    props.classList.add('insert');
    later('ins0', calm ? 0 : 380, () => AU.sfx('cartridge'));
    later('ins1', calm ? 450 : 1150, () => {
      AU.sfx('power-on');
      tv.classList.add('power');
    });
    if (!calm) later('ins2', 1900, zoomIntoTv);
    later('ins3', calm ? 1200 : 2750, () => playOpening(file, () => {
      $('#app').inert = false;
      S.inserting = false;
      if (S.screen !== 'first-run') return;
      go('home', { instant: true, attract: true });
      crtOn();
      requestAnimationFrame(() => {
        document.body.classList.remove('tv-zoom');
        tv.classList.remove('power');
        props.classList.remove('insert');
      });
    }));
  }
  async function chooseRom() {
    // Browser pickers report selections via rom-result and may close silently.
    const btn = $('#choose-rom');
    if (btn.classList.contains('busy')) return;
    if (!window.NSR_WEB) btn.classList.add('busy');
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
    const msg = $('#rom-msg'), tv = $('#tv');
    if (r.ok) {
      msg.dataset.kind = 'ok';
      msg.textContent = r.message || 'Your copy of the game is ready.';
      tv.classList.add('accepted');
      insertCartridge();
      quietly(invoke('status')).then((st) => st && onStatus(st));
    } else if (r.message) {
      msg.dataset.kind = 'bad';
      msg.textContent = r.message;
      tv.classList.remove('shake');
      void tv.offsetWidth;
      tv.classList.add('shake');
      AU.sfx('ui-error');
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

  function speedControl(id, change) {
    return h('div', { id, class: 'seg seg--small speeds', role: 'radiogroup', 'aria-label': 'Match speed' },
      window.NSR_WEB.matchSpeeds.map(speed => h('button', {
        type: 'button', role: 'radio', 'data-speed': speed, onclick: () => change(speed)
      }, speed + '%')));
  }

  function renderSettings() {
    const st = S.settings;
    if (!st) return;
    for (const b of $$('.shape')) b.setAttribute('aria-checked', String(b.dataset.value === st.screen));
    for (const b of $$('#seg-full button')) b.setAttribute('aria-checked', String((b.dataset.full === '1') === !!st.fullscreen));
    for (const b of $$('#match-speed button')) b.setAttribute('aria-checked', String(+b.dataset.speed === st.speed));
    $('#sw-smooth').setAttribute('aria-checked', String(!!st.smoothMotion));
    $('#sw-slowdown').setAttribute('aria-checked', String(!!st.removeSlowdown));
    $('#sw-flicker').setAttribute('aria-checked', String(!!st.removeFlicker));
    const vol = $('#volume');
    if (document.activeElement !== vol || !vol.dataset.dragging) vol.value = String(st.volume);
    paintVolume(Number(vol.value));
    renderAudioPrefs();
  }

  function paintVolume(v) {
    $('#volume').style.setProperty('--fill', v + '%');
    $('#volume-out').textContent = v + '%';
  }

  /* The launcher's own Music and Sounds levels and Mute: kept on this computer (localStorage), not in the game's files. */
  function renderAudioPrefs() {
    const p = AU.prefs();
    $('#sw-mute').setAttribute('aria-checked', String(!!p.mute));
    $('.sound-panel').classList.toggle('is-muted', !!p.mute);
    for (const [id, out, key] of [['#music-vol', '#music-out', 'music'], ['#sfx-vol', '#sfx-out', 'sounds']]) {
      const el = $(id);
      if (!el.dataset.dragging) el.value = String(p[key]);
      el.style.setProperty('--fill', el.value + '%');
      $(out).textContent = el.value + '%';
    }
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
    if (window.NSR_WEB) {
      el.textContent = window.NSR_WEB.psNames ? 'Left stick or D-pad to move · Options to pause · L3 to zoom · R3 for camera. Select a binding to change it.' :
        'Left stick or D-pad to move. Start pauses a match. Select a binding to change it.';
      return;
    }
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
      AU.sfx('ui-toggle');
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
    const why = window.NSR_WEB && name === 'F4' ? 'the camera' :
      window.NSR_WEB && (name === 'Return' || name === 'Keypad Enter') && c.action !== 'start' ? 'pause' : K.reservedFor(name);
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
    if (window.NSR_WEB?.psMarks) {
      for (const el of svg.querySelectorAll('text')) {
        const part = el.previousElementSibling.dataset.part;
        const mark = window.NSR_WEB.psMarks[part.replace(/trigger$/, 'trigger+')];
        if (mark) el.textContent = mark;
      }
    }
    $('#pad-art').replaceChildren(svg);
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
    const act = row && st ? row.dataset.action : null;
    $$('#pad8-hots .hot').forEach((x) => x.classList.toggle('hl', x.dataset.act === act));
    const tag = $('#hot-tag');
    if (tag) {
      const hot = act && $('#pad8-hots .hot[data-act="' + act + '"]');
      tag.hidden = !hot;
      if (hot) {
        tag.textContent = ACTION_NAME[act];
        tag.style.setProperty('--x', hot.style.getPropertyValue('--x'));
        tag.style.setProperty('--y', hot.style.getPropertyValue('--y'));
      }
    }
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
    S.padHeld = new Set(pads.flatMap((p) => K.padHeld(p)).map(bindKey));
    if (window.NSR_WEB) {
      const mask = window.NSR_WEB.stick(pads[S.ctrlPlayer]);
      for (const [i,dir] of ['right','left','down','up'].entries()) if (mask & (1 << i)) S.padHeld.add('dp' + dir);
    }
    liveActions();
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

  /* The game's own pad, painted: a light on each of its eight buttons where the art's manifest says they are. Gold for
   * the row in focus; green while the key or button bound to it is held, so players can try their setup. */
  const HOT_SIZE = { up: 6.5, down: 6.5, left: 6.5, right: 6.5, a: 10, b: 10, select: 7, start: 7 };
  const bindKey = (v) => String(v || '').toLowerCase().replace(/^((left|right)trigger)\+$/, '$1');

  function buildPad8() {
    $('#pad8-hots').replaceChildren(...ACTIONS.map((a) => h('i', { class: 'hot', 'data-act': a })),
      h('span', { class: 'hot-tag', id: 'hot-tag', hidden: true }));
    placePad8();
  }

  function placePad8() {
    if (!A) return;
    const sz = A.size('controller'), btn = A.buttons();
    if (!sz || !sz.w) return;
    for (const el of $$('#pad8-hots .hot')) {
      const p = btn[el.dataset.act];
      if (!p) continue;
      el.style.setProperty('--x', ((p.x / sz.w) * 100).toFixed(2) + '%');
      el.style.setProperty('--y', ((p.y / sz.h) * 100).toFixed(2) + '%');
      el.style.setProperty('--d', (p.r ? ((p.r * 2.3) / sz.w) * 100 : HOT_SIZE[el.dataset.act]).toFixed(2) + '%');
    }
    const row = document.activeElement && document.activeElement.closest && document.activeElement.closest('.bind-row');
    if (S.screen === 'controls') showPadFor(row);
  }

  function liveActions() {
    const st = S.settings;
    if (!st || S.screen !== 'controls') return;
    const pc = st.controls[S.ctrlPlayer], on = sourceOf(S.ctrlPlayer);
    const held = new Set();
    for (const a of ACTIONS) {
      if (on.kb && !K.isNone(pc.keyboard[a]) && S.kbHeld.has(bindKey(pc.keyboard[a]))) held.add(a);
      if (on.pad && !K.isNone(pc.gamepad[a]) && S.padHeld.has(bindKey(pc.gamepad[a]))) held.add(a);
    }
    const key = Array.from(held).join();
    if (key === S.liveKey) return;
    S.liveKey = key;
    $$('#pad8-hots .hot').forEach((x) => x.classList.toggle('live', held.has(x.dataset.act)));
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
    if (window.NSR_WEB) room.placeholder = defaultRoomName(st.netplay.name);
    else if (!S.roomNameTouched && document.activeElement !== room) room.value = defaultRoomName(st.netplay.name);
    const fav = favouriteTeam(), t = teamInfo(fav);
    for (const b of $$('.fav-team')) b.setAttribute('aria-checked', String(Number(b.dataset.team) === fav));
    $('#fav-name').replaceChildren(h('b', { lang: 'ja', text: t.jp }), h('span', { text: t.name }));
  }

  /* The favourite school: the team this player brings to Home or Away when taking a seat. */
  function buildFavourites() {
    $('#fav-teams').replaceChildren(...MATCH.TEAMS.map((t, i) => h('button', {
      class: 'fav-team', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-team': String(i), title: t.name + ' · ' + t.jp + ' · ' + t.guardian,
      'aria-label': t.name + ', ' + t.jp, onclick: () => save((st) => { st.netplay.team = i; }, 'team'),
    }, crestArt(i, 'fav-crest'))));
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

  function roomParts(r) {
    if (r.listed) {
      const team=teamInfo(r.team);
      return [
        h('span',{class:'rival-portrait'},A?.make('captain-'+r.team) || crestArt(r.team)),
        h('span',{class:'rr-main'},
          h('span',{class:'rr-name',dir:'auto',text:r.hostName}),
          h('span',{class:'rr-sub',dir:'auto',text:r.roomName}),
          h('span',{class:'host-team',text:team.name+' · '+r.speed+'%'})),
        h('span',{class:'room-link'},
          h('span',{class:'open-seat'},h('i'),'1/2'),
          pingEl(r.pingMs)),
        h('span',{class:'rival-join'},'Join ',P.icon('arrow'))
      ];
    }
    if (r.ai) {
      const ai = r.ai;
      return [
        h('span', { class: 'rival-portrait' }, A?.make('captain-' + ai.team) || crestArt(ai.team)),
        h('span', { class: 'rr-main' },
          h('span', { class: 'rr-name' }, ai.name, h('small', { text: 'AI' })),
          h('span', { class: 'rr-sub', text: ai.tagline })),
        h('span',{class:'room-link'},
          h('span', { class: 'rival-level', text: ai.level }),
          pingEl(null,true)),
        h('span', { class: 'rival-join' }, 'Join ', P.icon('arrow'))
      ];
    }
    const seated = Math.max(0, Math.min(2, r.players | 0));
    const phase = !r.compatible ? ['old', 'Other version'] : r.phase === 'playing' ? ['playing', 'Playing'] : r.phase === 'countdown' ? ['countdown', 'Kick-off'] : ['lobby', seated >= 2 ? 'Seats full' : 'Open'];
    const sub = 'Hosted by ' + r.hostName + ' · ' + plural(r.members | 0, 'person', 'people') + ' in it' + (r.compatible ? '' : ' · build ' + r.build);
    return [
      h('span', { class: 'rr-ball' }, P.icon('ball')),
      h('span', { class: 'rr-main' }, h('span', { class: 'rr-name', text: r.roomName }), h('span', { class: 'rr-sub', text: sub })),
      h('span', { class: 'rr-seats', title: seated + ' of 2 seats taken' }, h('i', { class: seated >= 1 ? 'home' : '' }), h('i', { class: seated >= 2 ? 'away' : '' })),
      h('span', { class: 'phase phase--' + phase[0], text: phase[1] }),
      pingEl(r.pingMs),
    ];
  }

  function renderRooms() {
    const ul = $('#rooms');
    const rooms = window.NSR_WEB ? S.rooms : S.rooms.slice().sort((a, b) => (b.compatible ? 1 : 0) - (a.compatible ? 1 : 0) || (PHASE_RANK[a.phase] || 0) - (PHASE_RANK[b.phase] || 0) || String(a.roomName).localeCompare(String(b.roomName)));
    const have = new Map($$('.room-row', ul).map((b) => [b.dataset.key, b]));
    const items = rooms.map((r) => {
      const key = roomKey(r);
      let btn = have.get(key);
      if (!btn) btn = h('button', { class: 'room-row', type: 'button', 'data-key': key, onclick: () => joinFromList(key) });
      have.delete(key);
      btn.classList.toggle('is-off', !r.compatible);
      btn.setAttribute('aria-disabled', String(!r.compatible));
      btn.setAttribute('aria-label', r.roomName + ', hosted by ' + r.hostName + ', ' + (r.players | 0) + ' of 2 seats taken' + (r.compatible ? '' : ', other version of the game') + (r.pingMs == null ? '' : ', ping ' + r.pingMs + ' ms'));
      if (!r.ai) btn.title = window.NSR_WEB ? 'Your ping to the room server' : 'Your ping to the host';
      if (r.listed) {
        btn.classList.add('public-host');
        btn.setAttribute('aria-label',roomLabel(r));
      }
      if (r.ai) {
        btn.dataset.level = r.ai.level;
        btn.setAttribute('aria-label', 'Join ' + r.ai.name + ' · Local AI host · ' + r.ai.level + ' · ' + r.ai.tagline);
      }
      btn.replaceChildren(...roomParts(r));
      return btn;
    });
    const focusKey = document.activeElement && ul.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    for (const b of have.values()) b.parentElement.remove();
    const current = $$('.room-row', ul).map((b) => b.dataset.key).join('\n');
    const wanted = items.map((b) => b.dataset.key).join('\n');
    if (current !== wanted || have.size) {
      const rows=items.map(b=>b.parentElement?.tagName==='LI'?b.parentElement:h('li',null,b));
      const firstAI=rooms.findIndex(r=>r.ai);
      if (firstAI>=0) rows.splice(firstAI,0,h('li',{class:'ai-divider',text:'AI captains'}));
      ul.replaceChildren(...rows);
    }
    if (focusKey && !ul.contains(document.activeElement)) {
      const f = ul.querySelector('[data-key="' + CSS.escape(focusKey) + '"]');
      if (f) f.focus({ preventScroll: true });
      else focusScreen('browse');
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
    const btn = $('#host-btn');
    setBusy('lobby', true, btn);
    try {
      await commitName();
      const name = ($('#room-name').value.trim() || defaultRoomName(S.settings.netplay.name)).slice(0, 24);
      forgetRoom();
      S.enteredByMe = true;
      const visibility=window.NSR_WEB ? {listed:$('#host-public').getAttribute('aria-checked')==='true'} : {};
      S.hostInfo = await call('lobby_host', { roomName: name, ...visibility });
      S.joinVia = null;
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
      toast(window.NSR_WEB ? 'Enter the room code first.' : 'Type the room code or the host\'s address first.', 'info');
      $('#join-target').focus();
      return;
    }
    if (S.busy.has('lobby')) return;
    const b = btn || $('#join-btn');
    setBusy('lobby', true, b);
    try {
      await commitName();
      forgetRoom();
      S.enteredByMe = true;
      await call('lobby_join', { target: t });
      S.hostInfo = null;
      S.joinVia = via || t;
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
    if (snap?.phase === 'playing' && prev?.phase !== 'playing') {
      // The lobby may change seats before both engines finish closing.
      const v = roomView(snap), mt = matchOf(snap.rules);
      S.lineup = [
        { team: mt.home, name: v.home?.name || 'Home' },
        { team: mt.away, name: v.away?.name || 'Away' },
      ];
    }
    if (!S.booted) return;
    if (!snap) {
      forgetRoom();
      vsClose(true);
      if (S.screen === 'room') go('browse');
      return;
    }
    trackResult(prev, snap);
    if (S.screen !== 'room') go('room');
    else renderRoom();
    // The web room's lobby snapshot follows the match-end message. Wait until
    // Ready is enabled before restoring focus so phones don't open chat.
    if (window.NSR_WEB && prev?.phase === 'playing' && snap.phase === 'lobby' && !S.match) {
      focusScreen('room', defaultFocus('room'));
    }
    if (window.NSR_WEB && prev && !!prev.ai !== !!snap.ai && snap.phase === 'lobby')
      focusScreen('room', snap.ai ? $('#kickoff-btn') : $('#invite-ai'));
    roomSounds(prev, snap);
    phaseChange(prev, snap);
    seatMoves(snap);
    readyCleared(prev, snap);
    const plan = $('#ov-plan');
    if (!plan.hidden && (snap.phase !== 'lobby' || S.mySeat !== plan.dataset.seat ||
        String(matchOf(snap.rules)[S.mySeat]) !== plan.dataset.team)) closeOverlay(plan);
    const picker = $('#ov-team');
    if (!picker.hidden && (snap.phase !== 'lobby' || S.mySeat !== picker.dataset.seat)) closeOverlay(picker);
    const pitches = $('#ov-pitch');
    if (!pitches.hidden && (snap.phase !== 'lobby' || (snap.you !== snap.hostId && !snap.ai))) closeOverlay(pitches);
  }

  /* The room's comings and goings, heard: someone joins or leaves, a player gets ready (or not), a line on the board. */
  function roomSounds(prev, snap) {
    if (!prev || prev.roomCode !== snap.roomCode) {
      AU.sfx('join');
      return;
    }
    const was = new Map(prev.members.map((m) => [m.id, m]));
    const now = new Set(snap.members.map((m) => m.id));
    if (snap.members.some((m) => !was.has(m.id))) {
      AU.sfx('join');
      return;
    }
    if (prev.members.some((m) => !now.has(m.id))) {
      AU.sfx('leave');
      return;
    }
    if (prev.phase === 'lobby' && snap.phase === 'lobby')
      for (const m of snap.members) {
        const w = was.get(m.id);
        if (w && m.seat !== 'bench' && w.seat === m.seat && w.ready !== m.ready) {
          AU.sfx(m.ready ? 'ready' : 'unready');
          return;
        }
      }
    const pc = (prev.chat || []).length, nc = (snap.chat || []).length;
    if (nc > pc) AU.sfx('chat-pop', { gain: snap.chat[nc - 1].system ? 0.55 : 1 });
  }

  function onClosed(p) {
    const reason = (p && p.reason) || 'The room closed.';
    S.room = null;
    forgetRoom();
    vsClose(true);
    if (S.match && (S.match.phase !== 'ended' || p?.launcher)) closeMatch();
    for (const id of ['#ov-team', '#ov-pitch', '#ov-plan']) if (!$(id).hidden) closeOverlay($(id));
    if (window.NSR_WEB && p?.launcher) { go('home'); return; }
    toast(reason, 'bad');
    if (S.screen === 'room') go('browse');
  }

  /* What belonged to the room just left. */
  function forgetRoom() {
    S.lineup = S.final = null;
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
    const plan = window.NSR_PLANS.preferred(fav);
    if (mt[seat] === fav && (snap.rules[seat + 'Plan'] ?? window.NSR_PLANS.defaultPlan) === plan) return;
    S.teamChangeAt = performance.now();
    quietly(call('lobby_team', { team: fav, plan }));
  }

  /* The room clears both players' Ready when the teams or the pitch change; say why, unless it was this player. */
  function readyCleared(prev, snap) {
    if (!prev || snap.phase !== 'lobby') return;
    const was = prev.members.find((m) => m.id === prev.you), now = snap.members.find((m) => m.id === snap.you);
    if (!was || !now || !was.ready || now.ready || was.seat !== now.seat) return;
    const a = matchOf(prev.rules), b = matchOf(snap.rules);
    if (performance.now() - S.teamChangeAt < 3000) return;
    if (a.home === b.home && a.away === b.away && a.ground === b.ground) {
      if (prev.rules.homePlan !== snap.rules.homePlan || prev.rules.awayPlan !== snap.rules.awayPlan)
        toast('Game plan changed. Ready up again!', 'info');
      return;
    }
    toast('The match is now ' + fixture(b) + '. Get ready again!', 'info');
  }

  /* The result line of the last match: the room's own line in the chat after full time (or the match's reason). */
  const RESULTISH = /\d+\s*[-–:]\s*\d+|full[ -]?time|final|\bwins?\b|draw|result/i;

  function trackResult(prev, snap) {
    const chat = snap.chat || [];
    const lastAt = chat.length ? chat[chat.length - 1].atMs : -1;
    const was = prev ? prev.phase : null;
    if (snap.phase === 'countdown' || snap.phase === 'playing') {
      if (was === 'lobby' && S.match?.phase === 'ended') closeMatch();
      S.final = null;
      if (S.kickAtMs < 0 || (was === 'lobby' && snap.phase === 'countdown')) {
        S.kickAtMs = lastAt;
        S.result = null;
        S.matchReason = null;
        S.awaitResult = false;
      }
      if (snap.phase === 'playing') S.playMarkAt = lastAt;
      return;
    }
    if (S.final) return; // A later room status line must not overwrite the engine score.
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

  function roomLabel(r) {
    const ping=r.pingMs==null?'Ping pending':'Your ping '+r.pingMs+' ms';
    return 'Join '+r.hostName+' · '+r.roomName+' · '+teamInfo(r.team).name+' · '+r.speed+'% · 1 open seat · '+ping;
  }

  function pingEl(ms, local=false) {
    if (local) return h('span',{class:'local-ai',title:'This AI runs on your device',text:'Local'});
    const q = ms == null ? 0 : ms <= 30 ? 4 : ms <= 60 ? 3 : ms <= 120 ? 2 : 1;
    const target=window.NSR_WEB?'room server':'host';
    const title=ms==null?'Waiting for ping':'Round trip to the '+target+' is '+ms+' ms';
    return h('span', { class:'ping', title, 'aria-label':title, 'data-q':String(q) },
      h('span', {class:'sig','data-q':String(q),'aria-hidden':'true'},h('i'),h('i'),h('i'),h('i')),
      ms==null?'—':ms+' ms');
  }

  // Replace just the meter. A measurement should never move focus or
  // reset a player's chat, team selection or ready state.
  function onPing({roomCode,id,ms}) {
    if (roomCode && S.screen==='browse') {
      const r=S.rooms.find(room=>room.roomCode===roomCode);
      const card=$('.public-host[data-key="'+CSS.escape(roomCode)+'"]');
      if (!r || !card) return;
      r.pingMs=ms;
      card.setAttribute('aria-label',roomLabel(r));
      $('.ping',card)?.replaceWith(pingEl(ms));
    } else if (id && S.screen==='room') {
      const member=S.room?.members.find(m=>m.id===id);
      if (!member || member.ai) return;
      member.pingMs=ms;
      $('#scr-room [data-member="'+id+'"] .m-ping')?.replaceChildren(pingEl(ms));
    }
  }

  function memberCard(m, v, compact) {
    const kick = v.isHost && !m.ai && m.id !== v.you && v.phase === 'lobby'
      ? h('button', { class: 'kick', type: 'button', 'data-key': 'kick-' + m.id, title: 'Send ' + m.name + ' off', 'aria-label': 'Send ' + m.name + ' off the room', onclick: () => kickMember(m) }, h('i', { class: 'red-card' }))
      : null;
    const name = [
      h('span', { class: 'm-name', text: m.name, title: m.name }),
      m.isHost ? h('span', { class: 'm-crown', title: 'Host' }, P.icon('crown')) : null,
      m.id === v.you ? h('span', { class: 'tag tag--you', text: 'You' }) : null,
    ];
    if (compact)
      return h('div', { class: 'member member--line' + (m.id === v.you ? ' is-you' : ''), 'data-member': String(m.id) },
        h('div', { class: 'm-main' }, name), h('span', { class: 'm-ping' }, pingEl(m.pingMs,m.ai)), kick);
    return h('div', { class: 'member' + (m.id === v.you ? ' is-you' : ''), 'data-member': String(m.id) },
      h('div', { class: 'm-main' }, name),
      h('div', { class: 'm-meta' },
        m.seat !== 'bench' ? h('span', { class: 'ready-pill' + (m.ready || v.r.ai ? ' on' : '') }, h('i'), m.ready || v.r.ai ? 'Ready' : 'Not ready') : null,
        h('span', { class: 'm-ping' }, pingEl(m.pingMs,m.ai)),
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
        crestArt(team), names, h('span', { class: 'team-change', 'aria-hidden': 'true' }, h('span', { class: 'team-change-t', text: 'Change' }), P.icon('arrow')));
    return h('div', { class: 'team-row', title: t.name + kit + ' · ' + t.jp }, crestArt(team), names);
  }

  /* A seat: its school's captain stepping out of the panel (when painted), the school, and who sits there. */
  function seatPanel(seat, m, v) {
    const n = seat === 'home' ? 1 : 2;
    const label = seat === 'home' ? 'Home' : 'Away';
    const mt = matchOf(v.r.rules);
    const team = seat === 'home' ? mt.home : mt.away;
    const cap = A ? A.make('captain-' + team) : null;
    return [
      h('span', { class: 'seat-tab', 'aria-hidden': 'true' }, label + ' · Player ' + n),
      cap ? h('div', { class: 'captain', 'aria-hidden': 'true' }, cap, crestArt(team, 'patch')) : null,
      h('div', { class: 'seat-body' },
        teamRow(seat, team, v, mt.home === mt.away),
        m ? memberCard(m, v) : h('div', { class: 'seat-empty' }, h('span', { text: 'Open seat' }),
          h('button', { class: 'btn btn--small', type: 'button', 'data-key': 'take-' + seat, disabled: v.phase !== 'lobby', onclick: () => seatTo(seat) }, 'Take ' + label))),
    ];
  }

  async function openGamePlan(inRoom) {
    // World League and the browser already have the verified cartridge.
    // Native LAN uses the same local bridge on first open and keeps just the faces.
    const squad = window.NSR_SQUAD;
    if (!window.NSR_WEB && !window.__NSR_MOCK__ && !squad.ready()) {
      const bytes = await quietly(call('league_cartridge'));
      if (!bytes || S.screen !== (inRoom ? 'room' : 'browse') || topOverlay()) return;
      squad.load(bytes);
    }
    const seat = inRoom ? S.mySeat : '';
    if (inRoom && (S.room?.phase !== 'lobby' || !['home', 'away'].includes(seat))) return;
    const team = inRoom ? matchOf(S.room.rules)[seat] : favouriteTeam();
    const plans = window.NSR_PLANS;
    const initial = inRoom ? S.room.rules[seat + 'Plan'] ?? plans.defaultPlan : plans.preferred(team);
    const el = $('#ov-plan'), cancel = () => closeOverlay(el);
    plans.edit(team, seat, initial, cancel, plan => {
      cancel();
      if (inRoom && (S.room?.phase !== 'lobby' || S.mySeat !== seat || matchOf(S.room.rules)[seat] !== team)) return;
      plans.remember(team, plan);
      if (inRoom && plan !== initial) {
        S.teamChangeAt = performance.now();
        call('lobby_team', { team, plan }).catch(e => toast(String(e), 'error'));
      } else if (!inRoom) toast(teamInfo(team).name + ' game plan saved.', 'info');
    });
    openOverlay(el, { cancel });
  }

  function openTeamPicker(seat) {
    const r = S.room;
    if (!r) return;
    const mt = matchOf(r.rules), cur = seat === 'home' ? mt.home : mt.away, fav = favouriteTeam();
    const ov = $('#ov-team');
    ov.dataset.seat = seat;
    $('#team-pick-sub').textContent = (seat === 'home' ? 'Home' : 'Away') + ' · ' + groundName(mt.ground) +
      ' · Changing teams resets ready status. In a mirror match, Away wears the second kit.';
    const cards = MATCH.TEAMS.map((t, i) => h('button', {
      class: 'team-card', type: 'button', role: 'radio', 'aria-checked': String(i === cur), 'data-team': String(i),
      'aria-label': t.name + ', ' + t.jp + ', ' + t.guardian + (i === fav ? ', your favourite' : ''), onclick: () => chooseTeam(seat, i),
    }, crestArt(i, 'card-crest'), h('b', { class: 'team-jp', lang: 'ja', text: t.jp }), h('span', { class: 'team-en', text: t.name }),
    h('span', { class: 'team-guardian', text: t.guardian }),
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
    quietly(call('lobby_team', { team: i, plan: window.NSR_PLANS.preferred(i) }));
  }

  /* The host's choice of ground: six cards, one for each pitch (a change asks both players to get ready again). */
  function openPitchPicker() {
    const r = S.room;
    if (!r || (r.you !== r.hostId && !r.ai) || r.phase !== 'lobby') return;
    const cur = matchOf(r.rules).ground;
    const ov = $('#ov-pitch');
    const cards = Array.from({ length: GROUND_COUNT }, (_, i) => h('button', {
      class: 'pitch-card', type: 'button', role: 'radio', 'aria-checked': String(i === cur), 'data-ground': String(i),
      'aria-label': groundName(i) + (groundJp(i) ? ', ' + groundJp(i) : ''), onclick: () => choosePitch(i),
    }, pitchThumb(i), h('span', { class: 'pitch-card-name' }, ...groundLabel(i))));
    $('#pitch-cards').replaceChildren(...cards);
    openOverlay(ov, { cancel: () => closeOverlay(ov) });
    if (cards[cur]) cards[cur].focus();
  }

  function choosePitch(i) {
    closeOverlay($('#ov-pitch'));
    if (!S.room || matchOf(S.room.rules).ground === i) return;
    S.teamChangeAt = performance.now();
    sendRules({ ground: i });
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

  let inviteLevel = 'Normal';
  function setupRivals() {
    const visibility=h('div',{id:'host-visibility',class:'seg seg--small',role:'radiogroup','aria-label':'Room visibility'});
    for (const [id,label] of [['public','Public'],['code','Code only']]) {
      visibility.append(h('button',{id:'host-'+id,type:'button',role:'radio','aria-checked':String(id==='public'),
        onclick:event=>{
          for (const b of visibility.children) b.setAttribute('aria-checked',String(b===event.currentTarget));
        }},label));
    }
    $('#host-btn').before(visibility);
    const levels = h('div', { class: 'seg seg--small', role: 'radiogroup', 'aria-label': 'AI difficulty', id: 'ai-levels' },
      ['Easy','Normal','Hard'].map(level => h('button', { type:'button', role:'radio', 'data-level':level, onclick: () => {
        if (!S.room || S.room.phase !== 'lobby') return;
        inviteLevel = level;
        if (S.room.ai) quietly(call('lobby_ai', {level}));
        else renderRivals(roomView(S.room));
      } },level)));
    $('.room-actions').before(h('div', {id:'rival-bar', hidden:true},
      h('button',{class:'btn btn--gold',id:'invite-ai',type:'button',onclick:()=>quietly(call('lobby_ai',{level:inviteLevel}))},P.icon('plus'),'Invite AI'),
      h('b',{id:'ai-name'}), levels,
      h('button',{id:'remove-ai',class:'btn btn--small',type:'button',onclick:()=>quietly(call('lobby_ai',{remove:true}))},'Remove AI')));
  }

  function renderRivals(v) {
    const {r,me}=v, ai=r.ai;
    const show=!!ai || v.isHost && r.members.length===1 && me && me.seat!=='bench';
    $('#rival-bar').hidden=!show;
    $('#invite-ai').hidden=!!ai;
    $('#invite-ai').disabled=v.phase!=='lobby';
    $('#ai-name').hidden=!ai;
    $('#ai-name').textContent=ai ? ai.name+' · AI' : '';
    $('#remove-ai').hidden=!ai || ai.hosted;
    $('#remove-ai').disabled=v.phase!=='lobby';
    for (const b of $$('#ai-levels button')) {
      b.disabled=v.phase!=='lobby';
      b.setAttribute('aria-checked',String(b.dataset.level===(ai?.level || inviteLevel)));
    }
    $('#scr-room').classList.toggle('has-rival',!!ai);
    $('#room-code').hidden=!!ai;
    $('#bench').hidden=!!ai;
    $('#ready-btn').hidden=!!ai;
    $('#rule-mode').hidden=!!ai;
    $('#rule-delay').parentElement.hidden=!!ai;
    $('#delay-note').hidden=!!ai;
    if (ai) $('#mode-note').textContent=ai.tagline+'. Both teams use the same match rules and speed.';
  }

  function renderRoom() {
    const r = S.room;
    if (!r) return;
    const v = roomView(r);

    $('#room-h').textContent = r.roomName;
    const sub = r.ai ? [r.ai.hosted ? 'Hosted by '+r.ai.name+' · AI' : 'AI friendly',r.ai.tagline] :
      [v.host ? (v.isHost ? 'You host this room' : 'Hosted by ' + v.host.name) : null, plural(r.members.length, 'person', 'people') + ' here'];
    if (window.NSR_WEB && !r.ai) sub.push(r.listed?'Public':'Code only');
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
      delete live.dataset.result;
      live.textContent = 'Match in progress: ' + teamInfo(mt.home).name + (v.home ? ' (' + v.home.name + ')' : '') + ' vs ' + teamInfo(mt.away).name + (v.away ? ' (' + v.away.name + ')' : '') + ' on ' + groundName(mt.ground);
    } else if (r.phase === 'lobby' && S.result && live.dataset.result !== S.result) {
      live.className = 'room-live room-live--result';
      live.dataset.result = S.result;
      live.replaceChildren(artPair('result-cup', 'trophy', P.icon('cup')), h('span', { class: 'result-k', text: 'Last match' }), h('span', { class: 'result-t', text: S.result }));
    }
    live.hidden = !(r.phase === 'playing' || (r.phase === 'lobby' && S.result));

    const vsp = $('#vs-pitch');
    if (vsp.dataset.ground !== String(mt.ground)) {
      vsp.dataset.ground = String(mt.ground);
      vsp.replaceChildren(pitchThumb(mt.ground));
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
        if (slot) slot.replaceChildren(pingEl(m.pingMs,m.ai));
      }
    }

    const ready = $('#ready-btn');
    const seated = !!(v.me && v.me.seat !== 'bench');
    $('#room-plan').hidden = !seated;
    $('#room-plan').disabled = r.phase !== 'lobby';
    const readyNow = !!(v.me && v.me.ready);
    ready.disabled = !!r.ai || !seated || r.phase !== 'lobby';
    ready.setAttribute('aria-checked', String(readyNow));
    $('#ready-label').textContent = !seated ? 'Take a seat to play' : readyNow ? 'Ready!' : 'Ready?';

    const kick = $('#kickoff-btn');
    kick.hidden = !v.isHost && !r.ai;
    const both = !!(v.home && v.away && v.home.ready && v.away.ready);
    kick.disabled = (!both && !r.ai) || r.phase !== 'lobby';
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
    $('#kickoff-why').textContent = r.ai && r.phase==='lobby' ? r.ai.name+' is ready. '+r.ai.tagline+'.' : why;

    renderRules(r.rules, !r.duel && (v.isHost || !!r.ai), r.phase);
    if (window.NSR_WEB) renderRivals(v);
    window.NSR_WEB?.arena?.room(r);
    renderChat(r);
  }

  function renderRules(rules, isHost, phase) {
    const can = isHost && phase === 'lobby';
    const mt = matchOf(rules);
    renderPitchPick(mt.ground, can);
    for (const b of $$('#rule-speed button')) {
      b.setAttribute('aria-checked', String(+b.dataset.speed === rules.speed));
      b.disabled = !can;
    }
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
    if (window.NSR_WEB && !rules.removeSlowdown) rules.speed = 100;
    S.room.rules = rules;
    renderRules(rules, S.room.you === S.room.hostId || !!S.room.ai, S.room.phase);
    if (S.room.ai) renderRivals(roomView(S.room));
    quietly(call('lobby_rules', { rules }));
  }

  /* The chosen ground as a card in the rules; the host opens the six pitches from it. */
  function renderPitchPick(ground, can) {
    const box = $('#rule-pitch');
    const sig = ground + '|' + can;
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    const focused = box.contains(document.activeElement);
    const btn = h('button', {
      class: 'pitch-btn', type: 'button', 'data-key': 'pitch', disabled: !can, title: groundName(ground) + (groundJp(ground) ? ' · ' + groundJp(ground) : ''),
      'aria-label': 'Pitch: ' + groundName(ground) + (can ? '. Press to choose another.' : ''), onclick: openPitchPicker,
    }, pitchThumb(ground), h('span', { class: 'pitch-name' }, ...groundLabel(ground)),
    can ? h('span', { class: 'team-change', 'aria-hidden': 'true' }, h('span', { class: 'team-change-t', text: 'Change' }), P.icon('arrow')) : null);
    box.replaceChildren(btn);
    if (focused) {
      if (can) btn.focus();
      else focusScreen('room', defaultFocus('room'));
    }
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
    const ok = await confirmBox(r.ai ? {title:'Leave this match?',text:'Return to the online rooms.',yes:'Leave',no:'Stay'} : host
      ? { title: 'Close the room?', text: 'You host it: everybody in it goes back to the list of rooms.', yes: 'Close room', no: 'Stay', danger: true }
      : { title: 'Leave the room?', text: 'You can join again while it is open.', yes: 'Leave', no: 'Stay' });
    if (!ok) return;
    try {
      await call('lobby_leave');
      AU.sfx('leave');
    } catch (_) {
      /* shown */
    }
    S.room = null;
    forgetRoom();
    vsClose(true);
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
      AU.sfx('copy');
      toast('Room code ' + code + ' copied. Send it to your friend!', 'info');
    }
  }

  /* ---------- kick-off: the VS splash, the referee's count, the whistle; full time ---------- */

  function whistle(name) {
    const now = performance.now();
    if (now - S.whistleAt < 1500) return false;
    S.whistleAt = now;
    AU.sfx(name);
    return true;
  }

  function fullTimeSounds() {
    if (whistle('whistle-fulltime')) AU.sting('fulltime');
  }

  function phaseChange(prev, snap) {
    const was = prev ? prev.phase : 'lobby';
    if (snap.phase === 'countdown') {
      if (was !== 'countdown' || prev.countdown !== snap.countdown) vsCount(snap.countdown);
    } else if (was === 'countdown') {
      if (snap.phase === 'playing') vsKick();
      else vsClose(true);
    }
    if (was === 'playing' && snap.phase === 'lobby') {
      if (S.match && S.match.phase !== 'ended') onMatch({ phase: 'ended', slot: S.match.slot, reason: null });
      else if (!S.match && performance.now() - S.endedAt > 60000) fullTimeSounds();
    }
  }

  /* Both captains slam in (Away mirrored), the schools and the pitch along the bottom. */
  function vsFill() {
    if (!S.room) return;
    const v = roomView(S.room), mt = matchOf(S.room.rules);
    const captain = (seat, t) => {
      const [c, d] = seat === 'home' ? TEAM.home : TEAM.away;
      return [A ? A.make('captain-' + t) : null, h('span', { class: 'vs-cap-px' }, P.jersey(seat === 'home' ? 1 : 2, c, d), P.crest(t))];
    };
    $('#vs-cap-home').replaceChildren(...captain('home', mt.home));
    $('#vs-cap-away').replaceChildren(...captain('away', mt.away));
    const school = (seat, t, m) => [crestArt(t, 'vs-crest'), h('span', { class: 'vs-names' },
      h('b', { class: 'vs-jp', lang: 'ja', text: teamInfo(t).jp }),
      h('span', { class: 'vs-en', text: teamInfo(t).name + ' · ' + (seat === 'away' && mt.home === mt.away ? '2nd kit' : teamInfo(t).guardian) }),
      h('span', { class: 'vs-who', text: m ? m.name : seat === 'home' ? 'Home' : 'Away' }))];
    $('#vs-school-home').replaceChildren(...school('home', mt.home, v.home));
    $('#vs-school-away').replaceChildren(...school('away', mt.away, v.away));
    $('#vs-pitch-card').replaceChildren(pitchThumb(mt.ground), h('b', null, ...groundLabel(mt.ground)));
    $('#vs-ref').replaceChildren(...[A ? A.make('referee') : null, P.icon('whistle')].filter(Boolean));
    if (A) A.bind($('#ov-vs'));
  }

  function vsOpen() {
    if (S.vs) return;
    closeCredits();
    S.vs = { kicked: false };
    vsFill();
    const ov = $('#ov-vs');
    ov.className = 'overlay ov-vs';
    ov.hidden = false;
    void ov.offsetWidth;
    ov.classList.add('go', 'slam');
    AU.unlock();
    AU.sfx('vs-slam');
    later('vsref', still.matches ? 0 : 650, () => { if (S.vs) ov.classList.add('ref'); });
  }

  function vsNumber(content, word) {
    const num = $('#vs-count');
    num.classList.remove('word', 'pop');
    num.classList.toggle('word', !!word);
    num.replaceChildren(content);
    void num.offsetWidth;
    num.classList.add('pop');
  }

  function vsCount(n) {
    vsOpen();
    const s = String(n == null ? '' : n);
    vsNumber(P.supports(s, true) ? P.text(s, PX.countBig) : P.text(s, PX.count), false);
    $('#vs-say').textContent = 'Kick-off in ' + s + '. ' + (S.room ? fixture(matchOf(S.room.rules)) : '');
    AU.sfx('count');
  }

  /* KICK OFF: the whistle, the crowd, the fanfare; then the splash fades into the match. */
  function vsKick() {
    vsOpen();
    if (S.vs.kicked) return;
    S.vs.kicked = true;
    const ov = $('#ov-vs');
    ov.classList.add('ref');
    ov.classList.remove('whistled');
    void ov.offsetWidth;
    ov.classList.add('whistled');
    vsNumber(P.text('KICK OFF!', PX.count), true);
    $('#vs-say').textContent = 'Kick off!';
    whistle('whistle');
    AU.sfx('crowd-roar');
    AU.sting('kickoff');
    later('vsout', still.matches ? 1000 : 1900, () => vsClose());
  }

  function vsClose(now) {
    clearTimeout(timers.vsout);
    clearTimeout(timers.vsref);
    const ov = $('#ov-vs');
    const done = () => {
      clearTimeout(timers.vshide);
      ov.hidden = true;
      ov.className = 'overlay ov-vs';
      const was = S.vs;
      S.vs = null;
      if (was && S.match && $('#ov-match').hidden) showMatch();
    };
    if (!S.vs || now === true || still.matches || ov.hidden) {
      done();
      return;
    }
    ov.classList.add('out');
    later('vshide', 450, done);
  }

  function onMatch(m) {
    if (!m) return;
    S.match = m;
    S.final = null;
    clearTimeout(S.matchTimer);
    if (m.phase === 'starting' || m.phase === 'playing') {
      closeCredits();
      if (S.vs && !S.vs.kicked) vsKick();
      if (m.phase === 'playing') later('away', 2600, () => { if (S.match && S.match.phase === 'playing') AU.away(true); });
    }
    if (m.phase === 'ended') {
      vsClose(true);
      clearTimeout(timers.away);
      AU.away(false);
      const full = /^full[ -]?time$/i.test(m.reason || '');
      if (full) fullTimeSounds();
      refreshSettings();
      if (m.reason) S.matchReason = m.reason;
      S.endedAt = performance.now();
      if (window.NSR_WEB && m.reason === 'A player ended the match.') {
        closeMatch();
        return;
      }
      if (full && S.lineup && Array.isArray(m.score) && m.score.length === 2 &&
          m.score.every(n => Number.isInteger(n) && n >= 0 && n <= 99)) {
        S.final = { players: S.lineup, score: m.score, slot: m.slot };
        S.result = S.lineup.map((player, i) => player.name + ' ' + m.score[i]).join('  ·  ');
        S.awaitResult = false;
        if (S.room?.phase === 'lobby') renderRoom();
      }
      S.matchTimer = setTimeout(closeMatch, S.final ? 14000 : 9000);
    }
    if (S.vs) return;
    showMatch();
  }

  function showMatch() {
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
    if (S.final && m.phase === 'ended') {
      if ($('#final-stage').hidden) {
        $('#match-card').replaceChildren();
        $('#match-card').hidden = true;
        $('#ov-match').setAttribute('aria-labelledby', 'final-heading');
        window.NSR_FINISH.show(S.final, closeMatch, () => {
          clearTimeout(S.matchTimer);
          S.matchTimer = setTimeout(closeMatch, 14000);
        });
        window.NSR_WEB?.arena?.final();
      }
      return;
    }
    const v = S.room ? roomView(S.room) : null;
    const mt = matchOf(S.room && S.room.rules);
    const mine = m.slot === 0 ? mt.home : m.slot === 1 ? mt.away : null;
    const side = m.slot === 0 ? 'Home (player 1)' : m.slot === 1 ? 'Away (player 2)' : null;
    const ended = m.phase === 'ended';
    const fullTime = ended && /^full[ -]?time$/i.test(m.reason || '');
    const title = ended ? (fullTime ? 'FULL TIME' : 'MATCH OVER') : m.phase === 'starting' ? 'KICK OFF!' : 'MATCH ON';
    const card = $('#match-card');
    const team = (which, t, player) => h('div', { class: 'match-side match-side--' + which }, crestArt(t, 'ms-crest'),
      h('span', { class: 'ms-names' }, h('b', { text: teamInfo(t).name }), h('small', { text: player })));
    const vs = h('div', { class: 'match-vs' },
      team('home', mt.home, v && v.home ? v.home.name : 'Home'),
      h('span', { class: 'vs-mark', text: 'VS' }),
      team('away', mt.away, v && v.away ? v.away.name : 'Away'));
    const kids = [
      ended && fullTime ? artPair('match-trophy' + (card.querySelector('.match-trophy') ? '' : ' fresh'), 'trophy', P.icon('cup')) : null,
      h('h2', { class: 'sr', id: 'match-h', text: title }),
      h('div', { class: 'match-title', 'aria-hidden': 'true' }, P.text(title, PX.title)),
      vs,
      h('p', { class: 'match-pitch' }, pitchThumb(mt.ground, 'ms-pitch'), ...groundLabel(mt.ground)),
    ];
    const you = side ? 'You play ' + side + ' with ' + teamInfo(mine).name + '. ' : '';
    if (m.phase === 'starting') {
      kids.push(h('p', { class: 'sub', text: 'Straight to kick-off: no title, no menus.' }), h('p', { class: 'detail', text: you }));
    } else if (m.phase === 'playing') {
      kids.push(h('p', { class: 'sub', text: window.NSR_WEB ? 'Starting your match…' : 'Match in progress, in the game\'s own window.' }),
        h('p', { class: 'detail', text: you + (window.NSR_WEB ? 'Press Enter or Options to pause for both players.' : 'At full time you come back here. Escape ends the match for both of you.') }));
    } else {
      const reason = S.result || (fullTime ? 'Good game!' : m.reason ? capital(m.reason) : 'Returning to the lobby…');
      kids.push(h('p', { class: 'sub', text: reason }),
        h('button', { class: 'btn btn--gold', type: 'button', 'data-default': '', onclick: closeMatch }, 'Back to the room'),
        h('small', { class: 'auto', text: 'Back to the room by itself in a few seconds.' }));
    }
    const focused = document.activeElement && card.contains(document.activeElement);
    card.classList.toggle('ended', ended && fullTime);
    card.replaceChildren(...kids.filter(Boolean));
    if (focused) {
      const f = card.querySelector('[data-default]');
      if (f) f.focus();
    }
  }

  function closeMatch() {
    clearTimeout(S.matchTimer);
    S.match = null;
    closeOverlay($('#ov-match'));
    window.NSR_FINISH.close();
    $('#match-card').hidden = false;
    $('#ov-match').setAttribute('aria-labelledby', 'match-h');
    if (S.room && S.screen === 'room' && !topOverlay()) focusScreen('room', defaultFocus('room'));
  }
  /* ---------- hints bar ---------- */

  function renderHints() {
    const pad = document.documentElement.dataset.input === 'pad';
    const k = (pk, kk) => (pad ? (window.NSR_WEB?.psMarks?.[pk.toLowerCase()] || pk) : kk);
    let items;
    if (S.capture) items = [[S.capture.device === 'gamepad' ? 'Esc' : k('B', 'Esc'), 'Cancel', S.capture.device === 'gamepad' ? false : pad]];
    else if (topOverlay()) items = [[k('A', 'Enter'), 'Choose'], [k('B', 'Esc'), 'Back']];
    else if (S.screen === 'home' && S.attract) items = [[k('Start', 'Enter'), 'Push start']];
    else {
      items = [[k('A', 'Enter'), 'Choose']];
      if (S.screen !== 'home' && S.screen !== 'first-run') items.push([k('B', 'Esc'), S.screen === 'room' ? 'Leave' : 'Back']);
      items.push([k('D-pad', '← ↑ → ↓'), 'Move']);
      if (S.screen === 'controls' && pad) items.push([window.NSR_WEB?.psMarks ? 'L1 R1' : 'LB RB', 'Player']);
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
      AU.sfx('ui-move');
    }
  }

  const QUIET_KEYS = /^(Tab|Shift|Control|Alt|Meta|AltGraph|CapsLock|NumLock|ScrollLock|ContextMenu|F\d+|Unidentified)$/;

  function onKeyDown(e) {
    if (skipOpening) {
      if (QUIET_KEYS.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target === $('#opening-sound') && (e.key === 'Enter' || e.key === ' ')) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) skipOpening();
      return;
    }
    if (window.NSR_WEB?.arena?.busy()) return;
    setInput('keys');
    AU.unlock();
    S.untouched = false;
    S.idleAt = performance.now();
    if (S.capture) {
      captureKey(e);
      return;
    }
    if (S.screen === 'controls' && !e.repeat) {
      const n = K.sdlName(e.code);
      if (n) {
        S.kbHeld.add(bindKey(n));
        liveActions();
      }
    }
    if (S.screen === 'home' && S.attract && !topOverlay() && !$('#footer').contains(e.target) && !QUIET_KEYS.test(e.key)) {
      e.preventDefault();
      if (!e.repeat) pressStart();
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
      if (t.id === 'license-text' && (dir === 'up' || dir === 'down')) return;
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
    if (S.kbHeld.size) {
      const n = K.sdlName(e.code);
      if (n) S.kbHeld.delete(bindKey(n));
      liveActions();
    }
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
    if (window.NSR_WEB?.playing) { GP.locked = true; return; }
    if (S.screen === 'home' && !S.attract && !topOverlay() && now - S.idleAt > ATTRACT_MS) attractAgain();
    const pads = window.NSR_WEB ? window.NSR_WEB.pads() :
      navigator.getGamepads ? Array.from(navigator.getGamepads()).filter((p) => p && p.connected) : [];
    if (window.NSR_WEB?.updatePads(pads)) {
      buildPadArt();
      renderHints();
      if (S.screen === 'controls') renderControls();
    }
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
    if (window.NSR_WEB && !window.NSR_WEB.padMenus) return;
    if (GP.locked) {
      if (pads.some(p => K.padBusy(p))) return;
      GP.locked = false;
      GP.prev = {};
      GP.dir = null;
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
      S.idleAt = now;
    }
    if (S.inserting) {
      if (skipOpening && (edge(0) || edge(1) || edge(9))) skipOpening();
      GP.prev = down;
      GP.dir = dir;
      return;
    }
    if (S.screen === 'home' && S.attract && !topOverlay() && !$('#footer').contains(document.activeElement) && (edge(0) || edge(1) || edge(9))) {
      AU.unlock();
      pressStart();
      GP.prev = down;
      GP.dir = dir;
      return;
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
      AU.sfx('ui-toggle');
    }
    GP.prev = down;
  }

  function padDir(dir) {
    const a = document.activeElement;
    if (a.id === 'license-text' && (dir === 'up' || dir === 'down')) {
      a.scrollTop += dir === 'up' ? -80 : 80;
      return;
    }
    if (isRange(a) && (dir === 'left' || dir === 'right')) {
      const step = Number(a.max) >= 100 ? 5 : 1;
      const v = Math.min(Number(a.max), Math.max(Number(a.min), Number(a.value) + (dir === 'left' ? -step : step)));
      if (v !== Number(a.value)) {
        a.value = String(v);
        a.dispatchEvent(new Event('input', { bubbles: true }));
        a.dispatchEvent(new Event('change', { bubbles: true }));
        AU.sfx('ui-move');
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
        if (window.NSR_WEB && n === 'start' && c.action !== 'start') {
          hint('Start / Options pauses the match. Choose another button.', 'warn');
          return;
        }
        finishCapture(n);
        return;
      }
    }
  }

  /* ---------- wiring ---------- */

  /* A sound for every press: back for the ways out, a toggle for switches and tabs, a select for the rest. */
  const BACKISH = '[data-back], #leave-btn, #team-cancel, #pitch-cancel, #cf-no, #run-hide, #mi-quit';

  function clickSound(e) {
    const b = e.target.closest && e.target.closest('button');
    if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true' || b.closest('[data-sfx="none"]')) return;
    if (S.attract && b.id === 'push-start') return;
    if (b.matches(BACKISH)) AU.sfx('ui-back');
    else if (b.matches('[role="switch"], [role="tab"], [role="radio"]')) AU.sfx('ui-toggle');
    else AU.sfx('ui-select');
  }

  /* The title painting follows the mouse a little. */
  let tilt = 0;
  function onPointerMove(e) {
    if (S.screen !== 'home' || still.matches || tilt) return;
    tilt = requestAnimationFrame(() => {
      tilt = 0;
      const box = $('#scenes .scene--title .parallax');
      if (!box) return;
      box.style.setProperty('--px', ((e.clientX / window.innerWidth - 0.5) * -22).toFixed(1) + 'px');
      box.style.setProperty('--py', ((e.clientY / window.innerHeight - 0.5) * -12).toFixed(1) + 'px');
    });
  }

  /* Film grain for the painted scenes: a tile of noise made here (no image file). */
  function makeGrain() {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 160;
      const g = c.getContext('2d');
      const img = g.createImageData(160, 160);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = (Math.random() * 255) | 0;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      document.documentElement.style.setProperty('--grain', 'url(' + c.toDataURL('image/png') + ')');
    } catch (_) {
      /* no grain */
    }
  }

  function wire() {
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', () => {
      S.kbHeld.clear();
      liveActions();
    });
    window.addEventListener('pointerdown', (e) => {
      setInput('pointer');
      AU.unlock();
      S.untouched = false;
      S.idleAt = performance.now();
      if (S.capture && !S.capture.btn.contains(e.target)) cancelCapture();
    }, true);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('click', clickSound, true);
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());
    window.addEventListener('contextmenu', (e) => { if (!isTyping(e.target)) e.preventDefault(); });
    window.addEventListener('resize', () => { if (S.screen === 'first-run') placeTv(); });
    window.addEventListener('nsr-art', (e) => {
      const d = e.detail || {};
      if (d.name === 'crt-room' && S.screen === 'first-run') placeTv();
      if (d.name === 'controller' && d.ok) placePad8();
      if (d.name === 'keyart' || d.name === 'stadium-night') stadiumNeeded();
    });

    for (const b of $$('[data-back]')) b.addEventListener('click', back);
    $('#choose-rom').addEventListener('click', chooseRom);

    $('#push-start').addEventListener('click', pressStart);
    $('#scr-home').addEventListener('click', () => { if (S.attract) pressStart(); });
    $('#mi-kickoff').addEventListener('click', () => play(false));
    $('#mi-continue').addEventListener('click', () => play(true));
    $('#mi-online').addEventListener('click', () => {
      if (window.NSR_WEB) window.NSR_WEB.account.online(() => go('browse'));
      else go('browse');
    });
    $('#mi-settings').addEventListener('click', () => go('settings'));
    $('#mi-controls').addEventListener('click', () => go('controls'));
    $('#mi-quit').addEventListener('click', () => quietly(call('quit')));
    const help = (e) => {
      const mi = e.target.closest && e.target.closest('.mi');
      if (mi) $('#menu-help').textContent = mi.dataset.help;
    };
    $('#menu').addEventListener('focusin', help);
    $('#menu').addEventListener('mouseover', help);
    $('#open-root').addEventListener('click', () => quietly(call('open_folder', { what: 'root' })));
    $('#credits-btn').addEventListener('click', () => openOverlay($('#credits-dialog'), { cancel: closeCredits }));
    $('#credits-close').addEventListener('click', closeCredits);
    $('#credits-licenses').addEventListener('click', showLicenses);
    $('#license-close')?.addEventListener('click', closeLicenses);
    $('#ters-badge').addEventListener('click', () => quietly(call('open_url', { url: 'https://ters.co' })));
    $('#run-hide').addEventListener('click', () => closeOverlay($('#ov-running')));

    if (window.NSR_WEB?.matchSpeeds) {
      setupRivals();
      $('#hw-h').textContent = 'Match speed';
      $('#hw-h').after(speedControl('match-speed', speed => save(st => {
        st.speed = speed;
        st.removeSlowdown = true;
      }, 'speed')), h('p', { class: 'note', text: 'Players, ball and match clock speed up together. Music keeps its tempo.' }));
      $('#slow-d').textContent = 'Switch off for original console timing at 100%.';
      $('#smooth-d').textContent = 'Smooth movement between game updates.';
      $('#rule-pitch').parentElement.after(h('div', { class: 'speed-row' },
        h('span', { class: 'pitch-l', text: 'Match speed' }),
        speedControl('rule-speed', speed => sendRules({ speed, removeSlowdown: true }))));
    }
    $$('#seg-full button').forEach((b) => b.addEventListener('click', () => {
      const v = b.dataset.full === '1';
      save((st) => { st.fullscreen = v; }, 'fullscreen');
    }));
    for (const [id, key] of [['#sw-smooth', 'smoothMotion'], ['#sw-slowdown', 'removeSlowdown'], ['#sw-flicker', 'removeFlicker']])
      $(id).addEventListener('click', () => {
        if (!S.settings) return;
        const v = !S.settings[key];
        save((st) => {
          st[key] = v;
          if (window.NSR_WEB && key === 'removeSlowdown' && !v) st.speed = 100;
        }, key);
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
    $('#sw-mute').addEventListener('click', () => {
      const mute = !AU.prefs().mute;
      AU.setPrefs({ mute });
      renderAudioPrefs();
      if (!mute) AU.sfx('ui-toggle');
    });
    for (const [id, key] of [['#music-vol', 'music'], ['#sfx-vol', 'sounds']]) {
      const el = $(id);
      el.addEventListener('input', () => {
        el.dataset.dragging = '1';
        AU.setPrefs({ [key]: Number(el.value) });
        renderAudioPrefs();
        if (key === 'sounds') AU.sfx('ui-move', { gap: 90 });
      });
      el.addEventListener('change', () => {
        delete el.dataset.dragging;
        AU.setPrefs({ [key]: Number(el.value) });
        renderAudioPrefs();
      });
    }
    $('#reset').addEventListener('click', restoreDefaults);
    /* Back from the game, or from another window: the files may have changed meanwhile. */
    const wake = () => {
      if (!S.booted || document.hidden || performance.now() - S.refreshedAt < 500) return;
      refreshSettings();
    };
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    /* Hidden while the game plays: the music fades out, and comes back with the window. */
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) AU.away(true);
      else if (!S.running && !(S.match && S.match.phase === 'playing')) AU.away(false);
    });

    $$('.ptab').forEach((t) => t.addEventListener('click', () => setPlayer(Number(t.dataset.player))));

    const name = $('#name');
    name.addEventListener('input', () => { $('#name-count').textContent = name.value.length + '/16'; });
    name.addEventListener('change', commitName);
    $('#room-name').addEventListener('input', () => { S.roomNameTouched = true; });
    $('#host-btn').addEventListener('click', hostRoom);
    $('#join-btn').addEventListener('click', () => joinRoom($('#join-target').value));

    $('#leave-btn').addEventListener('click', leaveRoom);
    $('#fav-plan').addEventListener('click', () => openGamePlan(false));
    $('#room-plan').addEventListener('click', () => openGamePlan(true));
    $('#team-cancel').addEventListener('click', () => closeOverlay($('#ov-team')));
    $('#pitch-cancel').addEventListener('click', () => closeOverlay($('#ov-pitch')));
    $('#room-code').addEventListener('click', copyCode);
    $('#ready-btn').addEventListener('click', () => {
      const me = S.room && S.room.members.find((m) => m.id === S.room.you);
      if (!me) return;
      quietly(call('lobby_ready', { ready: !me.ready }));
    });
    $('#kickoff-btn').addEventListener('click', () => quietly(call('lobby_kickoff')));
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

  /* What the first screen shows loads first; the rest while the launcher idles. */
  function loadMedia(first) {
    const music = MUSIC[first];
    AU.preload(SFX.concat(music ? [music] : []));
    if (!A) return;
    A.warm(first === 'first-run' ? ART_FIRST.concat(ART_TITLE) : ART_TITLE);
    setTimeout(() => {
      A.idle(ART_LATER.concat(ART_FIRST, ART_TITLE));
      AU.preload(SFX_LATER);
    }, 1200);
  }

  /* Superior launch splash for Ters Network (شبكة ترس): fade in, glint, fade out; any click/key/pad skips. */
  function playTersSplash(onFadeOut) {
    const el = $('#ters-splash');
    if (!el) {
      if (onFadeOut) onFadeOut();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let closing = false, done = false, timer = 0, padRaf = 0;
      const finish = (fast) => {
        if (closing) return;
        closing = true;
        clearTimeout(timer);
        cancelAnimationFrame(padRaf);
        window.removeEventListener('keydown', onKey, true);
        el.removeEventListener('pointerdown', onSkip);
        if (onFadeOut) onFadeOut();
        if (fast) el.classList.add('fast');
        el.classList.remove('in');
        el.classList.add('out');
        setTimeout(() => {
          if (done) return;
          done = true;
          el.hidden = true;
          el.className = '';
          resolve();
        }, still.matches ? 20 : fast ? 260 : 680);
      };
      const onSkip = () => finish(true);
      const onKey = (e) => {
        if (QUIET_KEYS.test(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      };
      const pollPad = () => {
        if (closing) return;
        if (window.NSR_WEB && !window.NSR_WEB.padMenus) return;
        const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter((p) => p && p.connected) : [];
        if (pads.some((p) => p.buttons && p.buttons.some((b) => b && b.pressed))) { finish(true); return; }
        padRaf = requestAnimationFrame(pollPad);
      };
      el.className = '';
      el.hidden = false;
      void el.offsetWidth;
      el.classList.add('in');
      el.addEventListener('pointerdown', onSkip);
      window.addEventListener('keydown', onKey, true);
      padRaf = requestAnimationFrame(pollPad);
      timer = setTimeout(() => finish(false), still.matches ? 900 : 2550);
    });
  }

  async function boot() {
    if (!window.__TAURI__ && !window.NSR_WEB) {
      try {
        await loadScript('mock.js');
      } catch (_) {
        /* nothing to talk to */
      }
    }
    const backend = window.NSR_WEB || window.__TAURI__;
    if (!backend?.core || !backend?.event) {
      document.body.classList.add('ready');
      toast('The launcher\'s window could not reach the program. Start Nekketsu-Soccer-Recomp.exe again.', 'bad', { ms: 600000 });
      return;
    }
    invoke = backend.core.invoke;
    listen = backend.event.listen;
    if (!window.NSR_WEB && !window.__NSR_MOCK__) {
      fetch('world/config.js').then(async response => {
        if (!response.ok || !(await response.text()).startsWith('export const BUILD')) return;
        const world = h('button', {class:'btn btn--gold', text:'World League'});
        world.onclick = async () => {
          world.disabled = true;
          try { await call('lobby_browse', {on:false}); } catch {}
          location.assign('world/index.html');
        };
        $('#scr-browse .tag--lan').after(world);
        const account = h('button', {class:'linkbtn world-account', text:'Sign in'});
        account.title = 'World League account and cloud saves';
        account.onclick = () => location.assign('world/index.html#account');
        $('#credits-btn').after(account);
      }).catch(() => {});
    }
    window.NSR_WEB?.setupArena({
      commit:commitName,home:()=>go('home'),refresh:refreshSettings,notify:text=>toast(text,'bad'),
      extend:()=>clearTimeout(S.matchTimer),
      finish:()=>{if(S.match?.phase==='ended')closeMatch();}
    });
    makeGrain();
    pixelize(document);
    buildShapes();
    buildBindRows();
    buildPadArt();
    buildPad8();
    buildFavourites();
    $('#rooms-led').replaceChildren(P.led(window.NSR_WEB ? 'OPEN ROOMS' : 'ROOMS ON YOUR NETWORK'));
    $('#rooms-marquee').replaceChildren(P.led(window.NSR_WEB ? '1 VS 1' : 'LOOKING FOR ROOMS'));
    wire();
    renderHints();

    await Promise.all([
      listen('status', (e) => onStatus(e.payload)),
      listen('rom-result', (e) => onRomResult(e.payload)),
      listen('drop-hover', (e) => onDropHover(e.payload)),
      listen('lobby-rooms', (e) => onRooms(e.payload)),
      listen('lobby-ping', (e) => onPing(e.payload)),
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
    const desktopLeague = window.NSR_WEB && window.__TAURI__;
    const first = !status || status.rom === 'missing' ? 'first-run' : S.room ? 'room' : desktopLeague ? (location.hash === '#account' ? 'home' : 'browse') : SCREENS[mock.start] ? mock.start : 'home';
    const wantSplash = !desktopLeague && (!window.__NSR_MOCK__ || mock.scenario === 'splash');
    loadMedia(first);
    const reveal = () => {
      document.body.classList.add('ready');
      if (S.room) {
        trackResult(null, S.room);
        seatMoves(S.room);
      }
      go(first, { instant: true, attract: first === 'home' && !desktopLeague && !mock.menu });
      if (desktopLeague) void window.NSR_WEB.account.open();
      if (first === 'home') {
        crtOn();
        AU.sfx('power-on', { gain: 0.5 });
      }
      if (S.room) phaseChange(null, S.room);
    };
    const splash = wantSplash ? playTersSplash(reveal) : Promise.resolve();
    if (A) await Promise.race([A.ready, sleep(400)]);
    if (window.NSR_STADIUM) window.NSR_STADIUM.start();
    if (wantSplash) await splash;
    else reveal();
    requestAnimationFrame(padFrame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
