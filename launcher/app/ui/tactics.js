// The six roster rows, in the order shown by the game's position menu.
(() => {
  'use strict';
  const rosters = [
    ['Kunio', 'Koji', 'Hiroshi', 'Mitsuhiro', 'Shinichi', 'Takashi'],
    ['Senkoji', 'Muryoi', 'Kosen', 'Zuinen', 'Domi', 'Amaguchi'],
    ['Saji', 'Yagizaki', 'Hoshina', 'Yasa', 'Soma', 'Kazato'],
    ['Kaizuki', 'Sakana', 'Mekata', 'Namako', 'Kaibuchi', 'Sameshima'],
    ['Yoritsune', 'Mitsusada', 'Kuwatari', 'Akaboshi', 'Mitsu', 'Tobita'],
  ];
  const choices = [
    ['Attack', 4, [['Pass', 0], ['Dribble', 4]]],
    ['Keeper joins attack', 16, [['Yes', 16], ['No', 0]]],
    ['Teammates shoot', 3, [['Often', 0], ['Sometimes', 1], ['Never', 2]]],
    ['Defense', 8, [['Tackle', 0], ['Mark tight', 8]]],
  ];
  const defaultPlan = 62314514;
  const slots = code => String(Math.floor(code / 100)).split('').map(Number);
  const memory = new Map();
  const key = team => 'nsr.plan.1.' + (window.NSR_WEB?.account?.user?.player.id || 'local') + '.' + team;
  function preferred(team) {
    const k = key(team);
    if (memory.has(k)) return memory.get(k);
    try {
      const n = Number(localStorage.getItem(k));
      if (Number.isInteger(n) && n % 100 <= 30 && (n % 100 & 3) !== 3 && slots(n).sort().join('') === '123456') return n;
    } catch {}
    return defaultPlan;
  }
  function remember(team, code) {
    const k = key(team);
    memory.set(k, code);
    try { localStorage.setItem(k, String(code)); } catch {}
  }

  // Outfield drills, one player at a time in the controlled slot on grass.
  // Straight run, per-axis diagonal run, starting contact and standard shot.
  // Use the roster row even after a swap. Four schools share a stat line.
  const drills = [
    [[3.75,3,40,7], [3,2.25,38,7], [3,2.25,30,7], [4,3.25,32,7], [3.5,2.75,32,7], [2.75,2,38,7]],
    [[2.75,2,24,7]], [[3,2.25,32,7]], [[3.25,2.5,44,7]], [[5,4.25,54,7]],
  ];
  const roles = ['Goalkeeper','Defender','Defender','Midfielder','Forward','Forward'];
  function playerStats(team, row) {
    const [pace, axis, contact, shot] = drills[team][row] || drills[team][0];
    return [
      ['Run speed', pace, 5],
      ['Diagonal speed', Math.hypot(axis, axis), Math.hypot(4.25,4.25)],
      ['Contact strength', contact, 54],
      ['Shot speed', shot, 7],
    ];
  }

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    if (tag === 'button') el.type = 'button';
    return el;
  }

  function edit(team, seat, code, cancel, apply) {
    const el = document.getElementById('ov-plan');
    const get = id => document.getElementById('plan-' + id);
    const roster = rosters[team], school = window.NSR_MATCH.TEAMS[team];
    const portrait = window.NSR_SQUAD.portrait;
    el.dataset.seat = seat;
    el.dataset.team = team;
    get('crest').src = 'assets/img/crest-' + team + '.webp';
    get('team').textContent = school.name + '  /  ' + (seat || 'Favourite');
    let order = slots(code), bits = code % 100, selected = -1, inspect = 3, status = false;
    const name = i => roster[order[i] - 1];
    const pads = [], options = [];
    const pitch = get('pitch');
    const tacticsTab = get('tactics-tab'), statusTab = get('status-tab');

    function showPlayer() {
      const row = order[inspect] - 1;
      const identity = node('div', 'plan-identity');
      identity.append(node('small','', school.name), node('strong','', name(inspect)),
        node('span','', roles[inspect] + (inspect === 3 ? ' \u00b7 You' : '')));
      const num = node('b', 'plan-number', String(inspect+1).padStart(2, '0'));
      num.setAttribute('aria-hidden','true');
      get('profile').replaceChildren(num, portrait(team,row,inspect), identity);
      const stats = playerStats(team,row).map(([label,value,max], i) => {
        const stat = node('div','plan-stat');
        const track = node('div','plan-track'), meter = node('i');
        meter.style.width = (100 * value / max) + '%';
        meter.style.animationDelay = (i*45) + 'ms';
        track.append(meter);
        stat.append(node('span','',label),node('b','',i === 2 ? value + ' pts' : value.toFixed(2)),track);
        return stat;
      });
      get('stats').replaceChildren(...stats);
    }

    function draw() {
      pads.forEach((pad,i) => {
        const row = order[i] - 1;
        if (pad.dataset.row !== String(row)) {
          pad.dataset.row = row;
          const player = node('span','plan-player'), tag = node('span','plan-tag',name(i));
          if (i === 0 || i === 3) tag.prepend(node('b','',i === 0 ? 'GK' : 'YOU'));
          player.append(portrait(team,row,i),tag);
          pad.replaceChildren(player);
          pad.setAttribute('aria-label', (i + 1) + ' ' + name(i) + (i === 0 ? ', keeper' : i === 3 ? ', you' : ''));
        }
        pad.setAttribute('aria-pressed', String((status ? inspect : selected) === i));
      });
      for (const {button, mask, value} of options)
        button.setAttribute('aria-pressed', String((bits & mask) === value));
      get('hint').textContent = status ? 'Select a player to view their stats.' :
        selected < 0 ? 'Select two players to swap positions.' : name(selected) + ' selected. Choose a teammate.';
      if (status) showPlayer();
    }
    function tab(next) {
      status = next;
      selected = -1;
      el.dataset.view = status ? 'status' : 'tactics';
      tacticsTab.setAttribute('aria-selected',String(!status));
      statusTab.setAttribute('aria-selected',String(status));
      get('options').hidden = status;
      get('status').hidden = !status;
      draw();
    }
    tacticsTab.onclick = () => tab(false);
    statusTab.onclick = () => tab(true);
    // Animate only the two swapped actors. The buttons stay in their slots
    // throughout, keeping focus and rapid taps stable.
    function swap(a,b) {
      [order[a],order[b]] = [order[b],order[a]];
      selected = -1;
      draw();
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const from = pads[a].getBoundingClientRect(), to = pads[b].getBoundingClientRect();
      for (const [i,sign] of [[a,1],[b,-1]]) {
        const actor = pads[i].firstChild;
        actor.style.setProperty('--dx', (to.left-from.left)*sign + 'px');
        actor.style.setProperty('--dy', (to.top-from.top)*sign + 'px');
        actor.style.setProperty('--arc', sign*17 + 'px');
        actor.classList.add('plan-switch');
      }
    }
    function choose(i) {
      inspect = i;
      if (!status) {
        if (selected >= 0 && selected !== i) return swap(selected,i);
        selected = selected === i ? -1 : i;
      }
      draw();
    }
    pitch.querySelectorAll('button').forEach(b => b.remove());
    for (let i = 0; i < 6; i++) {
      const pad = node('button');
      pad.dataset.slot = i + 1;
      if (i === 3) pad.dataset.default = '';
      pad.onclick = () => choose(i);
      pitch.append(pad);
      pads.push(pad);
    }
    get('options').replaceChildren();
    for (const [label, mask, entries] of choices) {
      const group = node('div');
      group.setAttribute('role','group');
      group.setAttribute('aria-label',label);
      group.append(node('strong','',label));
      for (const [text,value] of entries) {
        const button = node('button','',text);
        button.onclick = () => {
          bits = (bits & ~mask) | value;
          draw();
        };
        group.append(button);
        options.push({ button, mask, value });
      }
      get('options').append(group);
    }
    get('reset').onclick = () => {
      order = slots(defaultPlan);
      bits = defaultPlan % 100;
      selected = -1;
      inspect = 3;
      draw();
    };
    get('cancel').onclick = cancel;
    get('apply').onclick = () => apply(Number(order.join('')) * 100 + bits);
    tab(false);
  }

  window.NSR_PLANS = { preferred, remember, defaultPlan, edit, playerStats };
})();
