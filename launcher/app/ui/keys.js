/* keys.js - names of keys and gamepad buttons as the engine (SDL 2) knows them, and as people read them.
 *
 * Keyboard: KeyboardEvent.code (where a key is, whatever is printed on it) -> SDL scancode name, which is what
 * config.ini holds and SDL_GetScancodeFromName reads. Gamepad: the browser's standard mapping -> SDL game
 * controller names.
 */
(function () {
  'use strict';

  const CODE = {
    Enter: 'Return', NumpadEnter: 'Keypad Enter', Space: 'Space', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl',
    AltLeft: 'Left Alt', AltRight: 'Right Alt', MetaLeft: 'Left GUI', MetaRight: 'Right GUI',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
    Backquote: '`', Comma: ',', Period: '.', Slash: '/',
    CapsLock: 'CapsLock', NumLock: 'Numlock', ScrollLock: 'ScrollLock', Pause: 'Pause', PrintScreen: 'PrintScreen',
    ContextMenu: 'Application', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    NumpadDivide: 'Keypad /', NumpadMultiply: 'Keypad *', NumpadSubtract: 'Keypad -', NumpadAdd: 'Keypad +',
    NumpadDecimal: 'Keypad .', NumpadEqual: 'Keypad =', NumpadComma: 'Keypad ,',
  };
  for (let i = 0; i < 26; i++) {
    const letter = String.fromCharCode(65 + i);
    CODE['Key' + letter] = letter;
  }
  for (let i = 0; i < 10; i++) {
    CODE['Digit' + i] = String(i);
    CODE['Numpad' + i] = 'Keypad ' + i;
  }
  for (let i = 1; i <= 24; i++) CODE['F' + i] = 'F' + i;

  /* The engine's own shortcuts: a game button there would do two things at once. */
  const RESERVED = {
    escape: 'back to the launcher', tab: 'fast forward', f3: 'the performance overlay', f7: 'saved states',
    f8: 'rewind', f11: 'full screen', f12: 'screenshots',
  };

  const sdlName = (code) => CODE[code] || null;
  const reservedFor = (name) => RESERVED[String(name).toLowerCase()] || null;
  const isNone = (v) => !v || String(v).toLowerCase() === 'none';

  const KEY_SHORT = {
    return: 'Enter', up: '↑', down: '↓', left: '←', right: '→', space: 'Space', backspace: 'Backspace',
    'left shift': 'L Shift', 'right shift': 'R Shift', 'left ctrl': 'L Ctrl', 'right ctrl': 'R Ctrl',
    'left alt': 'L Alt', 'right alt': 'R Alt', 'left gui': 'L Win', 'right gui': 'R Win', application: 'Menu',
    'keypad enter': 'Num Enter', pageup: 'Page Up', pagedown: 'Page Down', capslock: 'Caps Lock', numlock: 'Num Lock',
    scrolllock: 'Scroll Lock', printscreen: 'Print Scr', delete: 'Del', insert: 'Ins',
  };
  const KEY_LONG = {
    return: 'Enter', up: 'Up arrow', down: 'Down arrow', left: 'Left arrow', right: 'Right arrow', 'left gui': 'Left Windows key',
    'right gui': 'Right Windows key', application: 'Menu key', '\\': 'Backslash (\\)', '`': 'Backquote (`)', '-': 'Minus (-)',
    '=': 'Equals (=)', '[': 'Left bracket ([)', ']': 'Right bracket (])', ';': 'Semicolon (;)', "'": 'Quote (\')',
    ',': 'Comma (,)', '.': 'Period (.)', '/': 'Slash (/)',
  };

  /* Short text for a keycap. */
  function keyLabel(v) {
    if (isNone(v)) return '';
    const low = String(v).toLowerCase();
    if (KEY_SHORT[low]) return KEY_SHORT[low];
    if (low.startsWith('keypad ')) return 'Num ' + String(v).slice(7);
    return String(v).length === 1 ? String(v).toUpperCase() : String(v);
  }

  /* Words for a key, for sentences and screen readers. */
  function keyTitle(v) {
    if (isNone(v)) return 'nothing';
    const low = String(v).toLowerCase();
    return KEY_LONG[low] || (low.startsWith('keypad ') ? 'Keypad ' + String(v).slice(7) : String(v).length === 1 ? String(v).toUpperCase() : String(v));
  }

  /* Gamepad: the browser's standard mapping, button by button, and the first four axes. */
  const BUTTONS = ['a', 'b', 'x', 'y', 'leftshoulder', 'rightshoulder', 'lefttrigger+', 'righttrigger+', 'back', 'start',
    'leftstick', 'rightstick', 'dpup', 'dpdown', 'dpleft', 'dpright', 'guide'];
  const AXES = ['leftx', 'lefty', 'rightx', 'righty'];

  const PAD_LABEL = {
    a: 'A', b: 'B', x: 'X', y: 'Y', back: 'Back', start: 'Start', guide: 'Guide',
    leftshoulder: 'Left bumper', rightshoulder: 'Right bumper', 'lefttrigger+': 'Left trigger', 'righttrigger+': 'Right trigger',
    leftstick: 'Left stick press', rightstick: 'Right stick press',
    dpup: 'D-pad up', dpdown: 'D-pad down', dpleft: 'D-pad left', dpright: 'D-pad right',
    'leftx-': 'Left stick left', 'leftx+': 'Left stick right', 'lefty-': 'Left stick up', 'lefty+': 'Left stick down',
    'rightx-': 'Right stick left', 'rightx+': 'Right stick right', 'righty-': 'Right stick up', 'righty+': 'Right stick down',
  };

  function padLabel(v) {
    if (isNone(v)) return '';
    if (window.NSR_WEB?.psNames?.[v]) return window.NSR_WEB.psNames[v];
    return PAD_LABEL[String(v).toLowerCase()] || String(v);
  }

  /* What a gamepad glyph shows: { kind: face|dpad|shoulder|stick|menu, mark, dir } */
  function padGlyph(v) {
    const s = String(v || '').toLowerCase();
    const mark = window.NSR_WEB?.psMarks?.[s];
    if (mark) return { kind: ['a','b','x','y'].includes(s) ? 'face' : /shoulder|trigger/.test(s) ? 'shoulder' : 'menu', mark };
    if (['a', 'b', 'x', 'y'].includes(s)) return { kind: 'face', mark: s.toUpperCase() };
    if (s.startsWith('dp')) return { kind: 'dpad', dir: s.slice(2) };
    const SH = { leftshoulder: 'LB', rightshoulder: 'RB', 'lefttrigger+': 'LT', 'righttrigger+': 'RT' };
    if (SH[s]) return { kind: 'shoulder', mark: SH[s] };
    if (s === 'leftstick' || s === 'rightstick') return { kind: 'stick', mark: s[0] === 'l' ? 'L' : 'R', dir: 'press' };
    const m = /^(left|right)([xy])([+-])$/.exec(s);
    if (m) return { kind: 'stick', mark: m[1] === 'left' ? 'L' : 'R', dir: m[2] === 'x' ? (m[3] === '-' ? 'left' : 'right') : (m[3] === '-' ? 'up' : 'down') };
    if (s === 'start' || s === 'back' || s === 'guide') return { kind: 'menu', mark: s === 'guide' ? 'G' : s === 'start' ? 'START' : 'BACK' };
    return { kind: 'none', mark: '' };
  }

  const isOn = (b, i) => b && (i === 6 || i === 7 ? b.value > 0.5 : b.pressed || b.value > 0.5);

  /* The first thing pressed on this pad, as an SDL name, or null. */
  function padPressed(gp) {
    if (!gp) return null;
    for (let i = 0; i < BUTTONS.length && i < gp.buttons.length; i++) if (isOn(gp.buttons[i], i)) return BUTTONS[i];
    for (let i = 0; i < AXES.length && i < gp.axes.length; i++) {
      const v = gp.axes[i];
      if (v <= -0.6) return AXES[i] + '-';
      if (v >= 0.6) return AXES[i] + '+';
    }
    return null;
  }

  /* Anything at all held (lower thresholds: a binding waits until the pad is really let go). */
  function padBusy(gp) {
    if (!gp) return false;
    for (let i = 0; i < gp.buttons.length && i < BUTTONS.length; i++) {
      const b = gp.buttons[i];
      if (b && (b.pressed || b.value > 0.3)) return true;
    }
    for (let i = 0; i < AXES.length && i < gp.axes.length; i++) if (Math.abs(gp.axes[i]) > 0.4) return true;
    return false;
  }

  /* Everything held right now, as SDL names (for the live gamepad picture). */
  function padHeld(gp) {
    const out = [];
    if (!gp) return out;
    for (let i = 0; i < BUTTONS.length && i < gp.buttons.length; i++) if (isOn(gp.buttons[i], i)) out.push(BUTTONS[i]);
    for (let i = 0; i < AXES.length && i < gp.axes.length; i++) {
      const v = gp.axes[i];
      if (v <= -0.6) out.push(AXES[i] + '-');
      else if (v >= 0.6) out.push(AXES[i] + '+');
    }
    return out;
  }

  window.NSR_KEYS = { sdlName, reservedFor, isNone, keyLabel, keyTitle, padLabel, padGlyph, padPressed, padBusy, padHeld,
    BUTTONS, AXES, RESERVED: Object.keys(RESERVED) };
})();
