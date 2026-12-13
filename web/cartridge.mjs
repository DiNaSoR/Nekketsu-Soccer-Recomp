// The native picker may stay open as long as the player needs. Only time out
// work on a file the browser has already returned to the page.
async function within(promise,ms) {
  let timer;
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('Timed out')),ms);
    })]);
  } finally { clearTimeout(timer); }
}

async function readFile(file) {
  try { return await within(file.arrayBuffer(),2500); }
  catch {
    // Some mobile document providers leave the first read pending. Retry the
    // same selection through the event-based reader before asking for a copy.
    const reader=new FileReader();
    try {
      return await within(new Promise((resolve,reject)=>{
        reader.onload=()=>resolve(reader.result);
        reader.onerror=reader.onabort=()=>reject(reader.error);
        reader.readAsArrayBuffer(file);
      }),7500);
    } finally {
      if (reader.readyState===FileReader.LOADING) reader.abort();
    }
  }
}

async function cartridge(file) {
  const invalid={ok:false,message:'Choose the Japanese Soccer Hen .nes file.'};
  const unreadable={ok:false,message:'Download the file to your device and retry.'};
  if (!file.size) return unreadable;
  if (![262160,262144].includes(file.size)) return invalid;
  let bytes;
  try { bytes=await readFile(file); }
  catch { return unreadable; }
  if (bytes.byteLength!==file.size) return unreadable;
  if (bytes.byteLength===262160 && new DataView(bytes).getUint32(0)!==0x4e45531a) return invalid;
  const payload=new Uint8Array(bytes,bytes.byteLength-262144);
  if (!crypto.subtle) return {ok:false,message:'Use HTTPS or localhost to check your file.'};
  const hash=new Uint8Array(await within(crypto.subtle.digest('SHA-1',payload),5000));
  if (Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')!=='ed8a0b142b42bb7571d97ca934ab58e7c3295716') return invalid;
  return {ok:true,message:'Game ready!',payload};
}

export function cartridgePicker(input,progress,finish) {
  let waiting=false,version=0;
  async function accept(file) {
    waiting=false;
    if (!file) return;
    const id=++version;
    progress('Reading file…');
    const result=await cartridge(file).catch(()=>({ok:false,message:'Could not check the file. Try again.'}));
    if (id===version) finish(result);
  }
  function selected() {
    if (waiting && input.files?.length) void accept(input.files[0]);
  }
  // A picker can return via input, change, or just a page resume. Consume the
  // first real selection once. A focus event alone does not mean cancellation.
  input.oninput=input.onchange=selected;
  input.oncancel=()=>{ waiting=false; };
  window.addEventListener('focus',selected);
  window.addEventListener('pageshow',selected);
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) selected(); });
  function choose() {
    if (waiting && input.files?.length) return selected();
    ++version;
    progress('');
    input.value='';
    waiting=true;
    // Return immediately so a lost picker callback can never disable retry.
    input.click();
  }
  return {choose,accept};
}
