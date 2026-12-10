/* errtrap.js - shows script errors on the page in the browser preview (ui/mock.js), where nobody watches the
 * console. Inside the real launcher they only go to the console. Loaded first, before everything else. */
(function () {
  'use strict';
  const seen = [];
  function show(text) {
    const tauri = window.__TAURI__;
    if (tauri && !tauri.__mock) return;
    seen.push(text);
    let box = document.getElementById('errtrap');
    if (!box && document.body) {
      box = document.createElement('div');
      box.id = 'errtrap';
      document.body.append(box);
    }
    if (!box) return;
    box.hidden = false;
    box.textContent = 'Script error (preview): ' + seen.slice(-3).join('  |  ');
  }
  window.addEventListener('error', (e) => {
    show((e.message || 'error') + (e.filename ? ' @ ' + e.filename.split('/').pop() + ':' + e.lineno : ''));
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    show('unhandled: ' + (r && r.message ? r.message : String(r)));
  });
  window.NSR_ERRORS = seen;
})();
