/* mock.js - a pretend backend for previewing the launcher's UI in a plain browser, without Tauri.
 *
 * app.js loads it only when window.__TAURI__ is absent. It implements every command and event of the launcher
 * contract (section 4) with made-up data, checks the arguments the UI sends, and plays out rooms, kick-offs and
 * matches by itself. Pick a scenario with the URL hash (changing it reloads):
 *
 *   #first-run  no copy of the game yet, the TV in the game room (drop a .nes on the window or choose one: it is
 *               really checked; #first-run-ok plays the cartridge going in with a pretend copy)
 *   #home       the title waiting behind PUSH START, the game being prepared for this computer
 *   #menu       the title with its menu open
 *   #settings   #controls   #browse      those screens directly
 *   #room-host  your own room, a friend at Away who is ready
 *   #room-guest someone else's room, you at Away
 *   #room-teams your own room with other schools and pitch chosen (Shiguma vs Hattori on the rocky pitch)
 *   #countdown  the VS splash: a kick-off counting down, then the match      #playing  a match in progress
 *   #final-whistle  you play Home; full time comes a moment later: the trophy, then the result in the room
 *   #full-time  watching from the bench as a match ends: the result line comes back to the room
 *
 * In a room, chat "/close" (the host closes the room) or "/kick" (you are sent off) tries those paths. From the console,
 * __NSR_MOCK__.emit(event, payload) sends any event, .status(patch) changes the status, .engineWrites(patch) changes
 * the stored settings as the engine would, .changeMatch({ homeTeam, awayTeam, ground }) changes the room's match as
 * someone else would, and .calls lists the commands invoked.
 */
(function () {
  'use strict';
  if (window.__TAURI__) return;

  const SCENARIOS = ['splash', 'first-run', 'first-run-ok', 'home', 'menu', 'settings', 'controls', 'browse', 'room-host', 'room-guest', 'room-teams', 'countdown',
    'playing', 'final-whistle', 'full-time'];
  const scenario = SCENARIOS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  window.addEventListener('hashchange', () => location.reload());
  /* What app.js may read in a preview: where to start, and what a real session would have told it before. */
  window.__NSR_MOCK__ = { scenario, start: ['settings', 'controls', 'browse'].includes(scenario) ? scenario : null, menu: scenario === 'menu' };
  const firstRun = scenario === 'first-run' || scenario === 'first-run-ok';

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  const need = (ok, message) => {
    if (!ok) throw message;
  };

  /* ---------- events ---------- */

  const listeners = new Map();
  let eventId = 1;

  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const cb of Array.from(set)) setTimeout(() => cb({ event, id: eventId++, payload: clone(payload) }), 0);
  }

  async function listen(event, cb) {
    need(typeof event === 'string' && typeof cb === 'function', 'listen(event, handler)');
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(cb);
    setTimeout(() => onListen(event), 60);
    return () => listeners.get(event).delete(cb);
  }

  /* ---------- settings ---------- */

  const ACTIONS = ['up', 'down', 'left', 'right', 'a', 'b', 'start', 'select'];
  const MATCH = window.NSR_MATCH || { TEAMS: [], GROUNDS: [] };
  const TEAM_COUNT = 5, GROUND_COUNT = 6;
  const teamName = (i) => (MATCH.TEAMS[i] ? MATCH.TEAMS[i].name : 'Team ' + (i + 1));
  const groundName = (i) => (MATCH.GROUNDS[i] ? MATCH.GROUNDS[i].name : 'Pitch ' + (i + 1));
  const KEYS1 = { up: 'Up', down: 'Down', left: 'Left', right: 'Right', a: 'Z', b: 'X', start: 'Return', select: '\\' };
  const PAD = { up: 'dpup', down: 'dpdown', left: 'dpleft', right: 'dpright', a: 'a', b: 'x', start: 'start', select: 'back' };
  const NONE = Object.fromEntries(ACTIONS.map((a) => [a, 'None']));
  const RESERVED = ['escape', 'tab', 'f3', 'f7', 'f8', 'f11', 'f12'];
  const PAD_NAMES = ['a', 'b', 'x', 'y', 'back', 'guide', 'start', 'leftstick', 'rightstick', 'leftshoulder', 'rightshoulder', 'dpup', 'dpdown',
    'dpleft', 'dpright', 'lefttrigger+', 'righttrigger+', 'leftx-', 'leftx+', 'lefty-', 'lefty+', 'rightx-', 'rightx+', 'righty-', 'righty+'];

  const usual = () => ({
    screen: '4:3', fullscreen: false, smoothMotion: false, removeSlowdown: true, removeFlicker: true, volume: 100,
    controls: [
      { source: '1', keyboard: Object.assign({}, KEYS1), gamepad: Object.assign({}, PAD) },
      { source: '2', keyboard: Object.assign({}, NONE), gamepad: Object.assign({}, PAD) },
    ],
  });

  let settings = Object.assign(usual(), { netplay: { name: 'Player', lobbyPort: 47778, gamePort: 47779, mode: 'rollback', delay: 2, team: 0 } });
  if (!firstRun) {
    settings.screen = 'wide';
    settings.smoothMotion = true;
    settings.volume = 80;
    settings.netplay.name = 'Daichi';
    settings.netplay.team = 2;
  }

  function normalize(s) {
    need(s && typeof s === 'object', 'save_settings: settings missing');
    const n = clone(s);
    need(['4:3', 'wide', '21:9', '32:9'].includes(n.screen), 'save_settings: bad screen ' + n.screen);
    for (const k of ['fullscreen', 'smoothMotion', 'removeSlowdown', 'removeFlicker']) need(typeof n[k] === 'boolean', 'save_settings: ' + k + ' must be true or false');
    need(typeof n.volume === 'number', 'save_settings: volume must be a number');
    n.volume = Math.max(0, Math.min(100, Math.round(n.volume)));
    need(Array.isArray(n.controls) && n.controls.length === 2, 'save_settings: controls must hold two players');
    n.controls.forEach((c, p) => {
      need(['0', '1', '2'].includes(c.source), 'save_settings: bad source for player ' + (p + 1));
      need(p === 1 || c.source !== '0', 'save_settings: player 1 cannot be nobody');
      for (const d of ['keyboard', 'gamepad']) for (const a of ACTIONS) need(typeof c[d][a] === 'string', 'save_settings: ' + d + '.' + a + ' missing');
    });
    need(n.netplay && typeof n.netplay.name === 'string', 'save_settings: netplay.name missing');
    n.netplay.name = n.netplay.name.trim().slice(0, 16) || 'Player';
    n.netplay.delay = Math.max(0, Math.min(10, Math.round(Number(n.netplay.delay) || 0)));
    need(['rollback', 'delay'].includes(n.netplay.mode), 'save_settings: bad netplay.mode');
    need(Number.isInteger(n.netplay.team) && n.netplay.team >= 0 && n.netplay.team < TEAM_COUNT, 'save_settings: netplay.team must be 0..' + (TEAM_COUNT - 1));
    return n;
  }

  function bind({ player, device, action, value }) {
    need(player === 0 || player === 1, 'bind_control: player must be 0 or 1');
    need(device === 'keyboard' || device === 'gamepad', 'bind_control: device must be keyboard or gamepad');
    need(ACTIONS.includes(action), 'bind_control: unknown action ' + action);
    need(typeof value === 'string' && value, 'bind_control: value missing');
    if (device === 'keyboard') need(!RESERVED.includes(value.toLowerCase()), value + ' is one of the game\'s own keys. Choose another one.');
    else need(PAD_NAMES.includes(value.toLowerCase()), 'bind_control: ' + value + ' is not a gamepad name the engine knows');
    const was = settings.controls[player][device][action];
    for (let w = 0; w < 2; w++)
      for (const k of ACTIONS)
        if ((device === 'keyboard' || w === player) && settings.controls[w][device][k].toLowerCase() === value.toLowerCase()) settings.controls[w][device][k] = was;
    settings.controls[player][device][action] = value;
    return settings;
  }

  /* ---------- status and the game file ---------- */

  const BUILD = '3fa9c1d2e4b7';
  const status = {
    rom: firstRun ? 'missing' : 'ready',
    engine: 'packaged',
    native: firstRun ? { state: 'unavailable', done: 0, total: 0, message: null } : { state: 'compiling', done: 37, total: 112, message: null },
    hasPlace: !firstRun,
    version: '0.12.0',
    build: BUILD,
    root: 'C:\\Games\\Nekketsu-Soccer-Recomp',
  };

  let compiling = 0;
  function compile(from) {
    clearInterval(compiling);
    status.native = { state: 'compiling', done: from, total: 112, message: null };
    emit('status', status);
    compiling = setInterval(() => {
      status.native.done += 1;
      if (status.native.done >= status.native.total) {
        status.native = { state: 'done', done: 112, total: 112, message: null };
        clearInterval(compiling);
      }
      emit('status', status);
    }, 450);
  }
  if (status.native.state === 'compiling') setTimeout(() => compile(status.native.done), 400);

  const GAME_SHA1 = 'ed8a0b142b42bb7571d97ca934ab58e7c3295716';
  const NOT_IT = 'This file is not the game, or not its unmodified Japanese original. Choose another one.';

  async function checkFile(file) {
    if (!/\.nes$/i.test(file.name)) return { ok: false, message: 'That is not a .nes file. Choose your copy of the game.' };
    const bytes = new Uint8Array(await file.arrayBuffer());
    const headered = bytes.length === 262160 && bytes[0] === 0x4e && bytes[1] === 0x45 && bytes[2] === 0x53 && bytes[3] === 0x1a;
    const data = headered ? bytes.subarray(16) : bytes.length === 262144 ? bytes : null;
    if (!data || !window.crypto || !crypto.subtle) return { ok: false, message: NOT_IT };
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', data));
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    if (hex !== GAME_SHA1) return { ok: false, message: NOT_IT };
    status.rom = 'ready';
    status.native = { state: 'waiting', done: 0, total: 0, message: null };
    emit('status', status);
    setTimeout(() => compile(0), 1500);
    return { ok: true, message: 'Your copy of the game is ready. Have a good match!' };
  }

  function chooseFile() {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.nes';
      input.addEventListener('change', async () => {
        const f = input.files && input.files[0];
        resolve(f ? await checkFile(f) : { ok: false, message: '' });
      });
      input.addEventListener('cancel', () => resolve({ ok: false, message: '' }));
      input.click();
    });
  }

  /* The real launcher gets dropped files from the window itself; here the browser's drag and drop stands in. */
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (dragDepth++ === 0) emit('drop-hover', { active: true });
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) {
      dragDepth = 0;
      emit('drop-hover', { active: false });
    }
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    emit('drop-hover', { active: false });
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) emit('rom-result', await checkFile(f));
  });

  /* ---------- the LAN: rooms announced nearby ---------- */

  const LAN = [
    { roomName: 'Friday Night Futsal', hostName: 'Kenji', address: '192.168.1.23:47778', roomCode: 'KQ7M-4XPB', players: 1, members: 2, phase: 'lobby', build: BUILD, compatible: true },
    { roomName: 'Lunch Break Cup', hostName: 'Aiko', address: '192.168.1.31:47778', roomCode: 'KQ7N-2HDA', players: 2, members: 3, phase: 'playing', build: BUILD, compatible: true },
    { roomName: 'Rainy Day League', hostName: 'Marco', address: '192.168.1.57:47778', roomCode: 'KQ8C-77QK', players: 2, members: 2, phase: 'lobby', build: BUILD, compatible: true },
    { roomName: 'Old Boys Derby', hostName: 'Sam', address: '192.168.1.40:47778', roomCode: 'KQ7P-9TRE', players: 0, members: 1, phase: 'lobby', build: '91c0ffee5e7a', compatible: false },
  ];
  let browsing = 0, tick = 0;

  function announce() {
    tick++;
    const list = LAN.map((r, i) => Object.assign({}, r, { ageMs: i === 3 ? 2600 + ((tick * 700) % 2600) : Math.floor(Math.random() * 900) }));
    list[2].phase = tick % 10 >= 7 ? 'countdown' : 'lobby';
    if (tick > 6) list.push({ roomName: 'After School Club', hostName: 'Yuki', address: '10.0.0.7:47778', roomCode: 'C9XA-3MPL', players: 0, members: 1, phase: 'lobby', build: BUILD, compatible: true, ageMs: 200 });
    emit('lobby-rooms', list);
  }

  /* ---------- a room, played out ---------- */

  const ME = 1;
  let room = null, roomStart = 0, roomTimers = [], pinging = 0;

  const after = (ms, fn) => roomTimers.push(setTimeout(fn, ms));
  const member = (id) => room && room.members.find((m) => m.id === id);
  const seated = (seat) => room && room.members.find((m) => m.seat === seat);
  const me = () => member(ME);
  /* Exactly the contract's RoomSnapshot: the mock's own bookkeeping (a member's usual ping) stays here. */
  const snapshot = () => Object.assign({}, room, {
    members: room.members.map((m) => ({ id: m.id, name: m.name, seat: m.seat, ready: m.ready, isHost: m.isHost, pingMs: m.pingMs, inMatch: m.inMatch })),
  });
  const push = () => room && emit('lobby-room', snapshot());
  const sys = (text) => room.chat.push({ from: null, name: '', text, system: true, atMs: Date.now() - roomStart });
  const say = (id, text) => {
    const m = member(id);
    if (m) room.chat.push({ from: id, name: m.name, text, system: false, atMs: Date.now() - roomStart });
  };

  function open(o) {
    close();
    roomStart = Date.now() - (o.age || 0);
    room = {
      roomName: o.roomName, roomCode: o.roomCode, you: ME, hostId: o.hostId, members: o.members,
      rules: Object.assign({ mode: 'rollback', inputDelay: 2, removeSlowdown: true, homeTeam: 0, awayTeam: 1, ground: 0 }, o.rules),
      chat: [], phase: 'lobby', countdown: null, build: BUILD, matchesPlayed: o.played || 0,
    };
    pinging = setInterval(() => {
      if (!room) return;
      for (const m of room.members) if (m.pingMs != null) m.pingMs = Math.max(2, Math.round(m.base + (Math.random() - 0.5) * m.base * 0.5));
      push();
    }, 2500);
  }

  /* Contract section 6: a change of either team or of the ground clears both seated players' Ready. The pretend
   * players get ready again after a moment. */
  function changeMatch(patch) {
    const r = room.rules, before = [r.homeTeam, r.awayTeam, r.ground, r.homePlan, r.awayPlan].join();
    Object.assign(r, patch);
    if ([r.homeTeam, r.awayTeam, r.ground, r.homePlan, r.awayPlan].join() === before) return false;
    for (const m of room.members) {
      if (m.seat === 'bench' || !m.ready) continue;
      m.ready = false;
      if (m.id !== ME)
        after(2600, () => {
          if (!room || room.phase !== 'lobby' || m.seat === 'bench' || !member(m.id)) return;
          m.ready = true;
          push();
        });
    }
    return true;
  }

  const matchLine = () => teamName(room.rules.homeTeam) + ' vs ' + teamName(room.rules.awayTeam) + ' on ' + groundName(room.rules.ground);

  function close() {
    roomTimers.forEach(clearTimeout);
    roomTimers = [];
    clearInterval(pinging);
    room = null;
  }

  const person = (id, name, seat, extra) => Object.assign({ id, name, seat, ready: false, isHost: false, pingMs: null, inMatch: false, base: 20 }, extra);
  const pinged = (ms) => ({ pingMs: ms, base: ms });

  function hostScenario(o) {
    open({ roomName: settings.netplay.name + "'s room", roomCode: 'KQ7J-3MWD', hostId: ME, age: 192000, played: 1, rules: o.rules, members: [
      person(ME, settings.netplay.name, 'home', { isHost: true, ready: !!o.ready }),
      person(2, 'Kenji', 'away', Object.assign({ ready: true }, pinged(14))),
      person(3, 'Aiko', 'bench', pinged(31)),
      person(4, 'Marco', 'bench', pinged(88)),
    ] });
    room.chat.push(
      { from: null, name: '', text: settings.netplay.name + ' opened the room.', system: true, atMs: 0 },
      { from: null, name: '', text: 'Kenji joined.', system: true, atMs: 21000 },
      { from: 2, name: 'Kenji', text: 'evening! I\'ll take Away', system: false, atMs: 26000 },
      { from: null, name: '', text: 'Aiko joined.', system: true, atMs: 64000 },
      { from: 3, name: 'Aiko', text: 'watching from the bench, winner plays me', system: false, atMs: 70000 },
      { from: null, name: '', text: 'Full time: Nekketsu 3 - 1 Shichifuku.', system: true, atMs: 150000 },
      { from: null, name: '', text: 'Marco joined.', system: true, atMs: 171000 },
      { from: 4, name: 'Marco', text: 'gl hf', system: false, atMs: 180000 });
    window.__NSR_MOCK__.hostInfo = { roomCode: room.roomCode, addresses: ['192.168.1.20:47778', '10.0.0.5:47778'], port: 47778 };
  }

  function guestScenario() {
    open({ roomName: 'Friday Night Futsal', roomCode: 'KQ7M-4XPB', hostId: 2, age: 95000, members: [
      person(2, 'Kenji', 'home', { isHost: true, ready: true }),
      person(ME, settings.netplay.name, 'away', pinged(23)),
      person(3, 'Aiko', 'bench', pinged(41)),
    ] });
    room.chat.push(
      { from: null, name: '', text: 'Kenji opened the room.', system: true, atMs: 0 },
      { from: null, name: '', text: 'Aiko joined.', system: true, atMs: 30000 },
      { from: null, name: '', text: settings.netplay.name + ' joined.', system: true, atMs: 88000 },
      { from: 2, name: 'Kenji', text: 'Away is yours, ready up when you are', system: false, atMs: 92000 });
    window.__NSR_MOCK__.joinVia = '192.168.1.23:47778';
  }

  function countdown() {
    room.phase = 'countdown';
    room.countdown = 3;
    push();
    after(1000, () => { room.countdown = 2; push(); });
    after(2000, () => { room.countdown = 1; push(); });
    after(3000, kickoff);
  }

  function slotOfMe() {
    const m = me();
    return m && m.seat === 'home' ? 0 : m && m.seat === 'away' ? 1 : null;
  }

  function kickoff() {
    room.phase = 'playing';
    room.countdown = null;
    for (const m of room.members) m.inMatch = m.seat !== 'bench';
    push();
    const slot = slotOfMe();
    if (slot != null) {
      emit('match', { phase: 'starting', slot, reason: null });
      after(800, () => emit('match', { phase: 'playing', slot, reason: null }));
    }
    after(9000, () => fullTime('full time'));
  }

  function fullTime(reason) {
    if (!room) return;
    const slot = slotOfMe();
    const score = scenario === 'final-whistle' ? [3, 1] : scenario === 'playing' ? [0, 2] : [1, 1];
    if (slot != null) {
      emit('engine-exited', { code: 0, back: true, online: true });
      emit('match', { phase: 'ended', slot, reason, score });
    }
    room.phase = 'lobby';
    room.matchesPlayed += 1;
    for (const m of room.members) {
      m.ready = false;
      m.inMatch = false;
    }
    push();
    /* The room's own result line follows a moment later, as each engine reports. */
    after(300, () => {
      sys('Full time: ' + teamName(room.rules.homeTeam) + ' ' + score[0] + ' - ' + score[1] + ' ' + teamName(room.rules.awayTeam) + '.');
      push();
    });
  }

  function onListen(event) {
    if (event === 'lobby-room' && room) push();
    if (event === 'match' && (scenario === 'playing' || scenario === 'final-whistle') && room) {
      emit('match', { phase: 'playing', slot: 0, reason: null });
      after(scenario === 'final-whistle' ? 1200 : 15000, () => fullTime('full time'));
    }
    /* The preview's own way to see the cartridge go in: a pretend copy, accepted a moment after the TV is up. */
    if (event === 'rom-result' && scenario === 'first-run-ok')
      setTimeout(() => {
        status.rom = 'ready';
        status.native = { state: 'waiting', done: 0, total: 0, message: null };
        emit('rom-result', { ok: true, message: 'Your copy of the game is ready. Have a good match!' });
        emit('status', status);
      }, 1400);
    if (event === 'lobby-room' && scenario === 'countdown' && room && room.phase === 'lobby') after(200, countdown);
    if (event === 'lobby-room' && scenario === 'full-time' && room && room.phase === 'playing') after(900, () => fullTime('full time'));
  }

  if (scenario === 'room-host') hostScenario({});
  if (scenario === 'room-guest') guestScenario();
  if (scenario === 'room-teams') hostScenario({ rules: { homeTeam: 2, awayTeam: 4, ground: 3 } });
  if (scenario === 'countdown') hostScenario({ ready: true });
  if (scenario === 'playing' || scenario === 'final-whistle') {
    hostScenario({ ready: true, rules: scenario === 'final-whistle' ? { homeTeam: 0, awayTeam: 2, ground: 5 } : undefined });
    room.phase = 'playing';
    for (const m of room.members) m.inMatch = m.seat !== 'bench';
  }
  if (scenario === 'full-time') {
    open({ roomName: 'Lunch Break Cup', roomCode: 'KQ7N-2HDA', hostId: 5, age: 420000, played: 2, rules: { homeTeam: 3, awayTeam: 0, ground: 2 }, members: [
      person(5, 'Aiko', 'home', { isHost: true, ready: true, inMatch: true }),
      person(6, 'Ren', 'away', Object.assign({ ready: true, inMatch: true }, pinged(19))),
      person(ME, settings.netplay.name, 'bench', pinged(25)),
    ] });
    room.phase = 'playing';
    room.chat.push(
      { from: null, name: '', text: 'Aiko opened the room.', system: true, atMs: 0 },
      { from: null, name: '', text: 'Full time: Ipponzuri 1 - 1 Nekketsu.', system: true, atMs: 160000 },
      { from: null, name: '', text: settings.netplay.name + ' joined.', system: true, atMs: 300000 },
      { from: 6, name: 'Ren', text: 'rematch! same teams', system: false, atMs: 330000 },
      { from: null, name: '', text: 'Aiko kicked off.', system: true, atMs: 360000 });
    window.__NSR_MOCK__.joinVia = '192.168.1.31:47778';
  }

  /* ---------- commands ---------- */

  const isTarget = (t) => /^[a-z0-9]{4}-?[a-z0-9]{4}$/i.test(t) || /^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?$/.test(t) || /^[a-z0-9.-]+:\d{1,5}$/i.test(t);

  const COMMANDS = {
    status: () => status,
    get_settings: () => settings,
    save_settings: (a) => (settings = normalize(a.settings)),
    reset_settings: () => {
      settings = Object.assign(usual(), { netplay: settings.netplay });
      return settings;
    },
    bind_control: (a) => bind(a),
    choose_rom: () => chooseFile(),
    import_rom: (a) => {
      need(typeof a.path === 'string', 'import_rom: path missing');
      return { ok: false, message: 'The preview cannot open files by their path: drop the file on the window instead.' };
    },
    play: (a) => {
      need(typeof a.resume === 'boolean', 'play: resume must be true or false');
      need(status.rom === 'ready', 'Choose your copy of the game first.');
      need(!a.resume || status.hasPlace, 'There is no game to go on with yet.');
      setTimeout(() => {
        status.hasPlace = true;
        emit('engine-exited', { code: 0, back: true, online: false });
        emit('status', status);
      }, 3500);
    },
    lobby_browse: (a) => {
      need(typeof a.on === 'boolean', 'lobby_browse: on must be true or false');
      clearInterval(browsing);
      browsing = 0;
      if (a.on) {
        tick = 0;
        announce();
        browsing = setInterval(announce, 1000);
      }
    },
    lobby_host: async (a) => {
      need(typeof a.roomName === 'string' && a.roomName.trim(), 'lobby_host: roomName missing');
      need(!room, 'You are in a room already.');
      await wait(400);
      open({ roomName: a.roomName.trim(), roomCode: 'KQ7J-3MWD', hostId: ME, members: [person(ME, settings.netplay.name, 'home', { isHost: true })] });
      sys(settings.netplay.name + ' opened the room.');
      push();
      after(1500, () => { room.members.push(person(2, 'Kenji', 'bench', pinged(14))); sys('Kenji joined.'); push(); });
      after(2600, () => { member(2).seat = 'away'; push(); });
      after(3000, () => { changeMatch({ awayTeam: 4 }); push(); });
      after(3400, () => { say(2, 'hi! Away is mine, Hattori as always'); push(); });
      after(5200, () => { member(2).ready = true; push(); });
      after(7000, () => { room.members.push(person(3, 'Aiko', 'bench', pinged(37))); sys('Aiko joined.'); push(); });
      return { roomCode: room.roomCode, addresses: ['192.168.1.20:47778', '10.0.0.5:47778'], port: 47778 };
    },
    lobby_join: async (a) => {
      need(typeof a.target === 'string' && a.target.trim(), 'lobby_join: target missing');
      need(!room, 'You are in a room already.');
      const t = a.target.trim();
      await wait(600);
      const known = LAN.find((r) => r.address === t || r.roomCode.toLowerCase() === t.toLowerCase().replace(/^(\w{4})(\w{4})$/, '$1-$2') || r.address.split(':')[0] === t);
      if (!known && !isTarget(t)) throw 'No room answered at "' + t + '". Check the code or the address.';
      if (known && !known.compatible) throw 'That room runs another build of the game (' + known.build + '). Online play needs the very same one on both computers.';
      if (known && known.phase === 'playing') {
        open({ roomName: known.roomName, roomCode: known.roomCode, hostId: 5, members: [
          person(5, known.hostName, 'home', { isHost: true, ready: true, inMatch: true }),
          person(6, 'Ren', 'away', Object.assign({ ready: true, inMatch: true }, pinged(19))),
          person(7, 'Mio', 'bench', pinged(28)),
          person(ME, settings.netplay.name, 'bench', pinged(25)),
        ] });
        room.phase = 'playing';
        sys(settings.netplay.name + ' joined.');
        push();
        after(6000, () => fullTime('full time'));
        return;
      }
      guestScenario();
      room.chat.push({ from: null, name: '', text: settings.netplay.name + ' joined.', system: true, atMs: Date.now() - roomStart });
      me().seat = 'bench';
      push();
    },
    lobby_leave: () => {
      need(room, 'You are not in a room.');
      close();
      emit('lobby-room', null);
    },
    lobby_seat: (a) => {
      need(['home', 'away', 'bench'].includes(a.seat), 'lobby_seat: bad seat ' + a.seat);
      need(room && room.phase === 'lobby', 'Seats change only between matches.');
      const taken = a.seat !== 'bench' && seated(a.seat);
      need(!taken || taken.id === ME, 'That seat is taken.');
      me().seat = a.seat;
      me().ready = false;
      push();
    },
    lobby_ready: (a) => {
      need(typeof a.ready === 'boolean', 'lobby_ready: ready must be true or false');
      need(room && me().seat !== 'bench', 'Take a seat first.');
      me().ready = a.ready;
      push();
      const home = seated('home'), away = seated('away');
      if (a.ready && room.hostId !== ME && home && away && home.ready && away.ready)
        after(1600, () => {
          const h = seated('home'), w = seated('away');
          if (!room || room.phase !== 'lobby' || !h || !w || !h.ready || !w.ready) return;
          sys(member(room.hostId).name + ' kicked off.');
          countdown();
        });
    },
    lobby_chat: (a) => {
      need(typeof a.text === 'string' && a.text.trim(), 'lobby_chat: text missing');
      need(room, 'You are not in a room.');
      const text = a.text.trim();
      if (text === '/close' || text === '/kick') {
        setTimeout(() => {
          close();
          emit('lobby-closed', { reason: text === '/close' ? 'The host closed the room.' : 'The host sent you off.' });
          emit('lobby-room', null);
        }, 300);
        return;
      }
      say(ME, text);
      push();
      const other = room.members.find((m) => m.id !== ME);
      if (other && Math.random() < 0.7)
        after(1400, () => {
          say(other.id, ['ha, nice', 'gg', 'ok!', 'let\'s go', 'one more after this?'][Math.floor(Math.random() * 5)]);
          push();
        });
    },
    lobby_rules: (a) => {
      const r = a.rules;
      const index = (v, n) => Number.isInteger(v) && v >= 0 && v < n;
      need(r && ['rollback', 'delay'].includes(r.mode), 'lobby_rules: mode must be rollback or delay');
      need(Number.isInteger(r.inputDelay) && r.inputDelay >= 0 && r.inputDelay <= 10, 'lobby_rules: inputDelay must be 0..10');
      need(typeof r.removeSlowdown === 'boolean', 'lobby_rules: removeSlowdown must be true or false');
      need(index(r.homeTeam, TEAM_COUNT) && index(r.awayTeam, TEAM_COUNT), 'lobby_rules: homeTeam and awayTeam must be 0..' + (TEAM_COUNT - 1));
      need(index(r.ground, GROUND_COUNT), 'lobby_rules: ground must be 0..' + (GROUND_COUNT - 1));
      need(room && room.hostId === ME, 'Only the host sets the rules.');
      need(room.phase === 'lobby', 'The rules change only between matches.');
      const rules = room.rules;
      Object.assign(rules, { mode: r.mode, inputDelay: r.inputDelay, removeSlowdown: r.removeSlowdown });
      if (changeMatch({ homeTeam: r.homeTeam, awayTeam: r.awayTeam, ground: r.ground })) sys('The match is now ' + matchLine() + '. Get ready again.');
      else sys('Rules: ' + rules.mode + ', input delay ' + rules.inputDelay + ', slowdown ' + (rules.removeSlowdown ? 'removed' : 'as on the console') + '.');
      push();
    },
    lobby_team: (a) => {
      need(Number.isInteger(a.team) && a.team >= 0 && a.team < TEAM_COUNT, 'lobby_team: team must be 0..' + (TEAM_COUNT - 1));
      need(room, 'You are not in a room.');
      const seat = me().seat;
      need(seat === 'home' || seat === 'away', 'Take Home or Away first: the bench has no team.');
      need(room.phase === 'lobby', 'Teams change only between matches.');
      if (changeMatch({ [seat + 'Team']: a.team, [seat + 'Plan']: a.plan }))
        sys(settings.netplay.name + ' picked ' + teamName(a.team) + ' for ' + (seat === 'home' ? 'Home' : 'Away') + '.');
      push();
    },
    lobby_kick: (a) => {
      need(Number.isInteger(a.member), 'lobby_kick: member must be a member id');
      need(room && room.hostId === ME, 'Only the host can send players off.');
      need(a.member !== ME, 'You cannot send yourself off.');
      const m = member(a.member);
      need(m, 'Nobody with that id is in the room.');
      room.members = room.members.filter((x) => x.id !== a.member);
      sys(m.name + ' was sent off.');
      push();
    },
    lobby_kickoff: () => {
      need(room && room.hostId === ME, 'Only the host kicks off.');
      need(room.phase === 'lobby', 'The match is on already.');
      const home = seated('home'), away = seated('away');
      need(home && away && home.ready && away.ready, 'Home and Away must both be seated and ready.');
      countdown();
    },
    open_folder: (a) => {
      need(['root', 'diagnostics', 'licenses'].includes(a.what), 'open_folder: unknown folder');
      console.info('[mock] would open', a.what === 'root' ? status.root : status.root + '\\' + a.what);
    },
    open_url: (a) => {
      need(a.url === 'https://ters.co' || a.url === 'https://ters.co/', 'open_url: unsupported url');
      console.info('[mock] would open URL', a.url);
    },
    quit: () => {
      setTimeout(() => {
        document.body.innerHTML = '';
        const p = document.createElement('p');
        p.textContent = 'The launcher closed (preview). Reload to open it again.';
        p.style.cssText = 'font: 600 18px Bahnschrift, sans-serif; color: #f7f3e6; text-align: center; margin-top: 40vh';
        document.body.append(p);
      }, 150);
    },
  };

  async function invoke(cmd, args) {
    window.__NSR_MOCK__.calls.push(cmd);
    await wait(40 + Math.random() * 110);
    const fn = COMMANDS[cmd];
    if (!fn) throw 'Unknown command: ' + cmd;
    return clone(await fn(args || {}));
  }

  window.__TAURI__ = { core: { invoke }, event: { listen }, __mock: true };
  /* For trying states by hand in the console: emit any event; change the status (stops the pretend compiler). */
  window.__NSR_MOCK__.emit = emit;
  window.__NSR_MOCK__.status = (patch) => {
    clearInterval(compiling);
    Object.assign(status, patch);
    emit('status', status);
  };
  /* The engine writes config.ini during a game (F11 saves Fullscreen): change the stored settings behind the UI's back. */
  window.__NSR_MOCK__.engineWrites = (patch) => { Object.assign(settings, patch); };
  /* Someone else changes the match (the host's rules, or the other player's team): Ready clears for both seats. */
  window.__NSR_MOCK__.changeMatch = (patch) => {
    if (!room || !changeMatch(patch)) return;
    sys('The match is now ' + matchLine() + '. Get ready again.');
    push();
  };
  window.__NSR_MOCK__.calls = [];
  console.info('[mock] Preview backend, scenario "' + scenario + '". Others: ' + SCENARIOS.map((s) => '#' + s).join(' '));
})();
