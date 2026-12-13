/* Full time belongs to the launcher. The score and lineup come from the completed
 * match. Neither the celebration nor its random particles touch the simulation. */
(() => {
  'use strict';
  const stage = document.getElementById('final-stage');
  const find = selector => stage.querySelector(selector);
  const canvas = find('.final-fx');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const back = find('#final-back'), celebrate = find('#final-celebrate');
  const teams = window.NSR_MATCH.TEAMS;
  const colors = ['#ff4054', '#53c3ff', '#dc8aff', '#54e4c1', '#ff883b'];
  const random = (lo, hi) => lo + Math.random() * (hi - lo);
  let raf = 0, lastBurst = -Infinity;

  function element(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function art(kind, team) {
    const image = element('img', 'final-' + kind);
    image.alt = '';
    image.src = 'assets/img/' + kind + '-' + team + '.webp';
    return image;
  }

  // Each piece leaves one of the two touchlines. Horizontal drag slows the
  // stream. Gravity and the changing broadside area make it tumble back down.
  function confetti(color, encore) {
    cancelAnimationFrame(raf);
    const ctx = canvas.getContext('2d');
    if (!ctx || reduced.matches) return;
    const palette = ['#ffcf35', '#fff3a3', '#fff', color, '#ff9332'];
    const fireworks = encore ? [
      [.12, .21, .08, color], [.83, .18, .37, '#ffce41'],
      [.44, .26, .77, '#fff29e'], [.22, .19, 1.46, '#ffce41'], [.93, .45, 1.7, color],
    ] : [];
    const bits = Array.from({ length: 164 }, (_, i) => {
      const left = i % 2 === 0;
      return {
        x: left ? -.02 : 1.02, y: random(.73, 1.05),
        vx: (left ? 1 : -1) * random(.16, .72), vy: random(-1.6, -.85),
        spin: random(4, 13), angle: random(0, 6.28), size: random(.005, .014),
        color: palette[i % palette.length], delay: i < 106 ? random(0, .16) : random(1.1, 1.35),
      };
    });
    const start = performance.now();
    let prev = start;
    function draw(now) {
      const age = (now - start) / 1000;
      const dt = Math.min(.05, (now - prev) / 1000);
      prev = now;
      const scale = Math.min(devicePixelRatio || 1, 1.5, 1600 / Math.max(canvas.clientWidth, 1));
      const w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.clearRect(0, 0, w, h);
      if (age > 6 || stage.hidden || reduced.matches) return;
      for (const [x, y, delay, tint] of fireworks) {
        const t = age - delay;
        if (t < 0 || t > 1.25) continue;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.translate(x * w, (y + t * t * .12) * h);
        ctx.globalAlpha = Math.pow(1 - t / 1.25, 1.5);
        ctx.lineWidth = Math.max(1.5, h * .004);
        for (let i = 0; i < 40; ++i) {
          const r = h * (.18 + .05 * (i % 3)) * (1 - Math.exp(-3 * t));
          ctx.rotate(Math.PI / 20);
          ctx.strokeStyle = i % 3 ? tint : '#fff';
          ctx.beginPath();
          ctx.moveTo(0, r);
          ctx.lineTo(0, r * (.69 + .23 * t));
          ctx.stroke();
        }
        ctx.restore();
      }
      for (const p of bits) {
        if (age < p.delay || p.y > 1.08) continue;
        p.angle += dt * p.spin;
        p.vx *= Math.exp(-.78 * dt);
        p.vy += (1.12 - .86 * p.vy * Math.abs(p.vy)) * dt;
        p.x += (p.vx + Math.cos(p.angle) * .054) * dt;
        p.y += p.vy * dt;
        const d = Math.max(2, p.size * h);
        ctx.save();
        ctx.translate(p.x * w, p.y * h);
        ctx.rotate(p.angle * .75);
        ctx.fillStyle = p.color;
        ctx.fillRect(-d, -d / 2, d * 2, d * Math.cos(p.angle));
        ctx.restore();
      }
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
  }

  function show({ players, score, slot }, leave, extend) {
    const winner = score[0] === score[1] ? -1 : Number(score[1] > score[0]);
    const draw = winner < 0, won = winner === slot;
    const hero = players[winner];
    const heading = draw ? 'DRAW' : won ? 'YOU WIN' : 'WINNER';
    const accent = draw ? '#67b7ff' : colors[hero.team];
    stage.classList.toggle('is-draw', draw);
    stage.style.setProperty('--team-color', accent);
    find('.final-portraits').replaceChildren(...(draw ? players : [hero]).map(p => art('captain', p.team)));
    find('#final-heading').replaceChildren(window.NSR_PIXEL.text(heading, {
      bold: true, bands: [['#fffde2', 2], ['#ffe66b', 3], ['#ffad25', 2]],
      outline: '#170f2d', shadow: '#ae3316', shadowOffset: [1, 1],
    }));
    find('#final-heading').setAttribute('aria-label', draw ? 'Draw' : heading + ' · ' + hero.name);
    const name = find('.final-honors bdi');
    name.textContent = draw ? '' : hero.name;
    name.classList.toggle('long', !draw && hero.name.length > 12);
    find('.final-honors span').textContent = draw ? '' :
      teams[hero.team].name + '  ·  ' + (winner === 0 ? 'Home' : 'Away');

    const board = find('.final-board');
    board.replaceChildren(...players.map((p, i) => {
      const side = element('div', 'final-side' + (winner === i ? ' leading' : ''));
      const label = element('div', 'final-label');
      const who = element('bdi', '', p.name);
      who.dir = 'auto';
      label.append(who, element('span', '', teams[p.team].name));
      side.append(art('crest', p.team), label, element('strong', '', score[i]));
      return side;
    }));

    back.onclick = leave;
    celebrate.hidden = !won;
    back.toggleAttribute('data-default', !won);
    celebrate.toggleAttribute('data-default', won);
    stage.hidden = false;
    if (draw) return;

    function burst(encore) {
      stage.classList.remove('lift');
      void stage.offsetWidth;
      stage.classList.add('lift');
      window.NSR_AUDIO?.sfx('crowd-roar', { gain: .7, gap: 2400 });
      confetti(accent, encore);
    }
    celebrate.onclick = () => {
      const now = performance.now();
      if (now - lastBurst < 1100) return;
      lastBurst = now;
      extend();
      burst(true);
    };
    burst(false);
  }

  function close() {
    cancelAnimationFrame(raf);
    canvas.width = canvas.height = 0;
    stage.hidden = true;
    stage.classList.remove('lift');
    back.onclick = celebrate.onclick = null;
    lastBurst = -Infinity;
  }
  window.NSR_FINISH = { show, close };
})();
