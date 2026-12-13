// Viewport orientation also covers split-screen windows and rotation-locked browsers.
export const portrait=matchMedia('(orientation: portrait)');
const touch=matchMedia('(pointer: coarse)');
const phone=matchMedia('(max-width: 1024px) and (max-height: 600px), (max-width: 600px) and (max-height: 1024px)');
export const defaultScreen=()=>touch.matches || phone.matches ? 'wide' : '4:3';

// A small window or a touchscreen alone doesn't make a desktop a phone.
export function mobileDevice(nav) {
  const ua=nav.userAgent || '';
  if (nav.userAgentData?.mobile || /iPhone|iPad|iPod|Android.+Mobile|Windows Phone/i.test(ua)) return true;
  // iPadOS can identify as a Mac. Android tablets can report mobile=false.
  return nav.maxTouchPoints>1 && /Macintosh|Android/i.test(ua);
}

export function guardGameZoom(field, surface) {
  // Game controls use Pointer Events. Cancel only the browser's default
  // touch gestures, including two taps that land just outside a button.
  const prevent=e=>{ if (e.cancelable) e.preventDefault(); };
  const guard=e=>{
    if (e.touches.length>1 || surface.contains(e.target)) prevent(e);
  };
  const opts={capture:true,passive:false};
  for (const type of ['touchstart','touchmove','touchend']) field.addEventListener(type,guard,opts);
  for (const type of ['gesturestart','gesturechange','gestureend']) field.addEventListener(type,prevent,opts);
}

const prompt=document.getElementById('rotate-device');
const enter=document.getElementById('landscape-enter');
let lockFailed=false;
const canLock=()=>!lockFailed && touch.matches && typeof screen.orientation?.lock==='function';

// A modal covers the launcher, its dialogs and the full-screen game. Reopen it
// above a game that finished loading while the device was upright.
export function checkOrientation() {
  if (prompt.open) prompt.close();
  if (!portrait.matches) return;
  enter.hidden=!canLock() || !document.fullscreenEnabled || !!document.fullscreenElement;
  prompt.showModal();
}
prompt.oncancel=e=>e.preventDefault();
enter.onclick=async ()=>{
  try {
    await document.documentElement.requestFullscreen();
  } catch {
    lockFailed=true;
    enter.hidden=true;
  }
};
document.addEventListener('fullscreenchange',async ()=>{
  if (portrait.matches) checkOrientation();
  if (document.fullscreenElement && canLock()) {
    // Browsers can reject orientation lock even if they expose the API.
    try { await screen.orientation.lock('landscape'); }
    catch {
      // Undo only fullscreen entered from the rotate prompt. Keep a player's
      // independent choice to play the game itself in fullscreen.
      if (document.fullscreenElement===document.documentElement && portrait.matches) {
        lockFailed=true;
        await document.exitFullscreen().catch(()=>{});
      }
    }
  }
});
portrait.addEventListener('change',checkOrientation);
checkOrientation();
