/* sound.js - a referee's whistle and a few soft blips, made by WebAudio: there are no sound files.
 *
 * A whistle is a high tone whose pitch and loudness flutter about 30 times a second (the pea in it rattles),
 * with a little breath noise. The level follows the game's volume setting.
 */
(function () {
  'use strict';

  let ctx = null, master = null, noise = null, level = 1;

  function audio() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try {
        ctx = new AC();
      } catch (e) {
        return null;
      }
      master = ctx.createGain();
      master.gain.value = level;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function breath(c) {
    if (!noise) {
      noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    return noise;
  }

  function blast(after, dur, loud) {
    const c = audio();
    if (!c || level <= 0) return;
    const t = c.currentTime + 0.03 + after, end = t + dur;
    const peak = 0.2 * (loud == null ? 1 : loud);

    const out = c.createGain();
    out.gain.setValueAtTime(0, t);
    out.gain.linearRampToValueAtTime(peak, t + 0.018);
    out.gain.setValueAtTime(peak, Math.max(t + 0.02, end - 0.06));
    out.gain.linearRampToValueAtTime(0, end);
    out.connect(master);

    const flutter = c.createOscillator();
    flutter.frequency.value = 27 + Math.random() * 8;
    const pitchDepth = c.createGain();
    pitchDepth.gain.value = 150;
    flutter.connect(pitchDepth);

    const base = 2850 + Math.random() * 180;
    const tone = c.createOscillator();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(base, t);
    tone.frequency.linearRampToValueAtTime(base * 1.015, end);
    pitchDepth.connect(tone.frequency);

    const over = c.createOscillator();
    over.type = 'triangle';
    over.frequency.setValueAtTime(base * 2, t);
    const overDepth = c.createGain();
    overDepth.gain.value = 300;
    flutter.connect(overDepth);
    overDepth.connect(over.frequency);
    const overLevel = c.createGain();
    overLevel.gain.value = 0.08;

    const shake = c.createGain();
    shake.gain.value = 0.72;
    const shakeDepth = c.createGain();
    shakeDepth.gain.value = 0.28;
    flutter.connect(shakeDepth);
    shakeDepth.connect(shake.gain);

    const air = c.createBufferSource();
    air.buffer = breath(c);
    air.loop = true;
    const band = c.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 3300;
    band.Q.value = 1.4;
    const airLevel = c.createGain();
    airLevel.gain.value = 0.22;

    tone.connect(shake);
    over.connect(overLevel);
    overLevel.connect(shake);
    air.connect(band);
    band.connect(airLevel);
    airLevel.connect(shake);
    shake.connect(out);

    for (const n of [flutter, tone, over, air]) {
      n.start(t);
      n.stop(end + 0.05);
    }
  }

  function blip(freq, dur, gain, type) {
    const c = audio();
    if (!c || level <= 0) return;
    const t = c.currentTime + 0.005;
    const o = c.createOscillator();
    o.type = type || 'square';
    o.frequency.setValueAtTime(freq, t);
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  window.NSR_SOUND = {
    /* Browsers start sound only after the person did something: called on the first click or key. */
    unlock: () => { audio(); },
    setVolume(v) {
      level = Math.max(0, Math.min(1, (Number(v) || 0) / 100));
      if (master) master.gain.value = level;
    },
    peep: () => blast(0, 0.17, 0.75),
    kickoff: () => { blast(0, 0.2, 0.85); blast(0.3, 0.95, 1); },
    fullTime: () => { blast(0, 0.34); blast(0.5, 0.34); blast(1.0, 1.15); },
    move: () => blip(660, 0.045, 0.018),
    select: () => { blip(784, 0.05, 0.022); setTimeout(() => blip(1175, 0.07, 0.02), 55); },
    back: () => blip(392, 0.07, 0.02),
  };
})();
