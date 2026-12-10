/* audio.js - the launcher's music and sound effects (assets/audio), through WebAudio.
 *
 * Each file is decoded once. A theme loops on the manifest's loopStart/loopEnd and crossfades into the next screen's;
 * an ambience (the crowd) can run under it, muffled behind the locker-room walls; a sting (kick-off, full time) ducks
 * the theme while it plays. Effects come with every interaction. A missing effect falls back to sound.js's
 * synthesized blips and whistle; missing music is silence. Music and Sounds volumes and Mute are this launcher's own
 * (localStorage), apart from the game's volume. Browsers start sound only after a click or key: until then the
 * wanted theme waits, and starts with the first one.
 */
(function () {
  'use strict';

  const A = window.NSR_ASSETS, SYN = window.NSR_SOUND;
  const KEY = 'nsr.launcher.audio';
  const prefs = (() => {
    try {
      return Object.assign({ music: 70, sounds: 80, mute: false }, JSON.parse(localStorage.getItem(KEY) || '{}'));
    } catch (_) {
      return { music: 70, sounds: 80, mute: false };
    }
  })();

  let ctx = null, master = null, musicBus = null, sfxBus = null;
  const decoded = {}, pending = {}, lastAt = {};
  let theme = null, amb = null, wantTheme = null, wantAmb = null, away = false, stings = 0, unlocked = false;
  const themes = new Set();

  const curve = (v) => Math.pow(Math.max(0, Math.min(100, Number(v) || 0)) / 100, 1.7);

  function context() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC({ latencyHint: 'interactive' });
    } catch (_) {
      return null;
    }
    master = ctx.createGain();
    master.connect(ctx.destination);
    musicBus = ctx.createGain();
    musicBus.connect(master);
    sfxBus = ctx.createGain();
    sfxBus.connect(master);
    levels(0.01);
    if (ctx.state === 'running') unlocked = true;
    ctx.onstatechange = () => {
      if (ctx.state === 'running') {
        unlocked = true;
        startTheme(wantTheme, 1.2);
        startAmbience(wantAmb);
      }
    };
    return ctx;
  }

  function levels(tc) {
    if (SYN) SYN.setVolume(prefs.mute ? 0 : prefs.sounds);
    if (!ctx) return;
    const t = ctx.currentTime;
    master.gain.setTargetAtTime(prefs.mute || away ? 0 : 1, t, tc || 0.05);
    musicBus.gain.setTargetAtTime(curve(prefs.music), t, 0.05);
    sfxBus.gain.setTargetAtTime(curve(prefs.sounds), t, 0.05);
  }

  /* ---------- files ---------- */

  function meta(name) {
    const e = (A && A.audioEntry(name)) || {};
    const num = (...keys) => {
      for (const k of keys) if (e[k] != null && Number.isFinite(+e[k])) return +e[k];
      return null;
    };
    let vol = num('volume', 'gain', 'suggestedVolume', 'level');
    const db = num('volumeDb', 'gainDb', 'db', 'suggestedVolumeDb');
    if (db != null) vol = Math.pow(10, db / 20);
    else if (vol != null) vol = vol < 0 ? Math.pow(10, vol / 20) : vol > 1.5 ? vol / 100 : vol;
    const loop = e.loop && typeof e.loop === 'object' ? e.loop : {};
    const ls = num('loopStart', 'loop_start', 'loopStartSec');
    const le = num('loopEnd', 'loop_end', 'loopEndSec');
    return {
      volume: vol == null ? 1 : Math.max(0, Math.min(2, vol)),
      loopStart: ls != null ? ls : loop.start != null ? +loop.start : null,
      loopEnd: le != null ? le : loop.end != null ? +loop.end : null,
    };
  }

  function buffer(name) {
    if (pending[name]) return pending[name];
    const c = context();
    if (!c || !A) return Promise.resolve(null);
    pending[name] = A.ready.then(async () => {
      for (const url of A.audioUrls(name)) {
        const data = await A.bytes(url);
        if (!data) continue;
        try {
          const buf = await c.decodeAudioData(data);
          decoded[name] = buf;
          return buf;
        } catch (_) {
          /* not a sound this browser can decode */
        }
      }
      decoded[name] = null;
      return null;
    });
    return pending[name];
  }

  function voice(buf, name, bus, loop, fade, scale) {
    const m = meta(name);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (loop) {
      src.loop = true;
      if (m.loopStart != null && m.loopStart < buf.duration) src.loopStart = m.loopStart;
      if (m.loopEnd != null && m.loopEnd > (m.loopStart || 0) && m.loopEnd <= buf.duration + 0.01) src.loopEnd = m.loopEnd;
    }
    const gain = ctx.createGain();
    const level = m.volume * (scale == null ? 1 : scale);
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(fade ? 0 : level, t);
    if (fade) gain.gain.linearRampToValueAtTime(level, t + fade);
    src.connect(gain);
    gain.connect(bus);
    src.start(t);
    return { name, src, gain, level };
  }

  function release(v, fade) {
    if (!v) return;
    const t = ctx.currentTime, f = fade || 0.3;
    v.gain.gain.cancelScheduledValues(t);
    v.gain.gain.setValueAtTime(v.gain.gain.value, t);
    v.gain.gain.linearRampToValueAtTime(0, t + f);
    try {
      v.src.stop(t + f + 0.05);
    } catch (_) {
      /* already stopped */
    }
  }

  /* A sound for now: at once if sound runs, after the context resumes if it was only paused (the game ran). */
  function ready() {
    const c = context();
    if (!c) return Promise.resolve(false);
    if (c.state === 'running') return Promise.resolve(true);
    if (!unlocked || away) return Promise.resolve(false);
    return c.resume().then(() => c.state === 'running', () => false);
  }

  /* A theme not heard for a while gives its decoded samples back (a minute and a half of music is ~35 MB). */
  function forgetLater(name) {
    setTimeout(() => {
      if (name === wantTheme || (theme && theme.name === name)) return;
      delete decoded[name];
      delete pending[name];
    }, 60000);
  }

  /* ---------- music ---------- */

  async function startTheme(name, fade) {
    const c = context();
    if (!c) return;
    if (theme && theme.name === name) return;
    if (theme) {
      release(theme, fade || 1);
      forgetLater(theme.name);
      theme = null;
    }
    if (!name || c.state !== 'running') return;
    const buf = await buffer(name);
    if (!buf || wantTheme !== name || (theme && theme.name === name) || c.state !== 'running') return;
    theme = voice(buf, name, musicBus, true, fade || 1, stings ? 0.2 : 1);
  }

  async function startAmbience(want) {
    const c = context();
    if (!c) return;
    if (!want) {
      if (amb) release(amb, 1);
      amb = null;
      return;
    }
    if (amb && amb.name === want.name) {
      const t = c.currentTime;
      amb.filter.frequency.setTargetAtTime(want.muffled ? 650 : 18000, t, 0.4);
      amb.gain.gain.setTargetAtTime(amb.base * (want.gain == null ? 0.35 : want.gain), t, 0.4);
      return;
    }
    if (amb) release(amb, 1);
    amb = null;
    if (c.state !== 'running') return;
    const buf = await buffer(want.name);
    if (!buf || !wantAmb || wantAmb.name !== want.name || amb || c.state !== 'running') return;
    const m = meta(want.name);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    if (m.loopStart != null) src.loopStart = m.loopStart;
    if (m.loopEnd != null && m.loopEnd > (m.loopStart || 0)) src.loopEnd = m.loopEnd;
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = want.muffled ? 650 : 18000;
    const gain = c.createGain();
    const level = m.volume * (want.gain == null ? 0.35 : want.gain);
    gain.gain.setValueAtTime(0, c.currentTime);
    gain.gain.linearRampToValueAtTime(level, c.currentTime + 1.5);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(musicBus);
    src.start();
    amb = { name: want.name, src, gain, filter, base: m.volume, level };
  }

  function duck(level, time) {
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const v of [theme, amb]) {
      if (!v) continue;
      v.gain.gain.cancelScheduledValues(t);
      v.gain.gain.setValueAtTime(v.gain.gain.value, t);
      v.gain.gain.linearRampToValueAtTime(v.level * level, t + time);
    }
  }

  /* ---------- effects ---------- */

  const SYNTH = {
    'ui-move': 'move', 'ui-select': 'select', 'ui-back': 'back', 'ui-toggle': 'select', 'ui-error': 'back', go: 'select',
    ready: 'select', unready: 'back', join: 'select', leave: 'back', copy: 'select', 'chat-pop': 'move',
    count: 'peep', whistle: 'kickoff', 'whistle-fulltime': 'fullTime',
  };

  function synth(name) {
    const fn = SYNTH[name];
    if (fn && SYN && SYN[fn] && !prefs.mute) SYN[fn]();
  }

  function play(name, opts) {
    const o = opts || {};
    const now = performance.now();
    if (now - (lastAt[name] || 0) < (o.gap == null ? 45 : o.gap)) return;
    lastAt[name] = now;
    if (prefs.mute || away) return;
    const c = context();
    if (!c || (c.state !== 'running' && !unlocked) || decoded[name] === null) {
      synth(name);
      return;
    }
    const go = (buf) => {
      if (!buf) return synth(name);
      if (c.state === 'running') voice(buf, name, sfxBus, false, 0, o.gain == null ? 1 : o.gain);
    };
    if (decoded[name] && c.state === 'running') go(decoded[name]);
    else Promise.all([ready(), decoded[name] || buffer(name)]).then(([ok, buf]) => { if (ok && performance.now() - now < 300) go(buf); });
  }

  /* ---------- public ---------- */

  window.NSR_AUDIO = {
    /* Starts sound after the first click, key or (where allowed) pad press. */
    unlock() {
      const c = context();
      if (SYN) SYN.unlock();
      if (!c) return;
      if (c.state === 'running') unlocked = true;
      else if (c.state === 'suspended' && !away) c.resume().then(() => { if (c.state === 'running') unlocked = true; }, () => {});
    },
    theme(name, fade) {
      wantTheme = name || null;
      startTheme(wantTheme, fade);
    },
    ambience(name, opts) {
      wantAmb = name ? Object.assign({ name }, opts) : null;
      startAmbience(wantAmb);
    },
    /* A one-off piece of music over the ducked theme. */
    sting(name) {
      if (prefs.mute || away) return Promise.resolve(false);
      return Promise.all([ready(), buffer(name)]).then(([ok, buf]) => {
        if (!ok || !buf || away || prefs.mute) return false;
        stings++;
        duck(0.18, 0.25);
        const v = voice(buf, name, musicBus, false, 0.02);
        v.src.onended = () => {
          stings = Math.max(0, stings - 1);
          if (!stings) duck(1, 1.4);
        };
        return true;
      });
    },
    sfx: play,
    /* The game runs (the window is hidden): everything fades out; and comes back. */
    away(on) {
      if (away === !!on) return;
      away = !!on;
      levels(on ? 0.18 : 0.35);
      if (!ctx) return;
      if (on)
        setTimeout(() => {
          if (away && ctx.state === 'running') ctx.suspend().catch(() => {});
        }, 1400);
      else if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    },
    preload(names) {
      const queue = names.slice();
      const next = () => {
        const n = queue.shift();
        if (n) buffer(n).then(() => setTimeout(next, 0));
      };
      next();
    },
    prefs: () => Object.assign({}, prefs),
    setPrefs(patch) {
      Object.assign(prefs, patch);
      try {
        localStorage.setItem(KEY, JSON.stringify(prefs));
      } catch (_) {
        /* private mode */
      }
      levels(0.05);
    },
    state: () => ({
      context: ctx ? ctx.state : 'none', theme: theme && theme.name, wantTheme, ambience: amb && amb.name, away,
      loop: theme ? [theme.src.loopStart, theme.src.loopEnd, +theme.level.toFixed(3)] : null,
      decoded: Object.keys(decoded).filter((k) => decoded[k]), missing: Object.keys(decoded).filter((k) => decoded[k] === null),
    }),
  };
})();
