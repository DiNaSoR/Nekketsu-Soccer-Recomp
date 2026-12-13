// Only a save snapshot enters this codec. The local cartridge contributes
// key material so a raw ROM or readable engine RAM never enters a request.
const text=new TextEncoder();
async function keyFor(rom,id){
  const root=await crypto.subtle.digest('SHA-256',rom);
  const bytes=new Uint8Array([...new Uint8Array(root),...text.encode('nsr.slot.v1/'+id)]);
  const key=await crypto.subtle.digest('SHA-256',bytes);
  return crypto.subtle.importKey('raw',key,{name:'AES-GCM'},false,['encrypt','decrypt']);
}
function base64(bytes){
  let str='';
  for(let i=0;i<bytes.length;i+=16384)str+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(str);
}
export async function encodeSave(save,rom,id){
  const data=new Uint8Array(save.data??save);
  if(!rom || !id || !data.length || data.length>600000)throw Error('Incompatible save.');
  const meta=text.encode(JSON.stringify([save.speed,save.phase,save.counter,data.length]));
  const contents=new Blob([Uint8Array.of(meta.length),meta,data,save.keeper??new Uint8Array()]);
  const packed=await new Response(contents.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},await keyFor(rom,id),packed);
  const result=new Uint8Array(12+cipher.byteLength);
  result.set(iv);result.set(new Uint8Array(cipher),12);
  return 'v1.'+base64(result);
}
export async function decodeSave(payload,rom,id){
  if(!payload.startsWith('v1.')||payload.length>850000)throw Error('Unsupported save.');
  const bytes=Uint8Array.from(atob(payload.slice(3)),c=>c.charCodeAt(0));
  const packed=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12)},await keyFor(rom,id),bytes.subarray(12));
  const stream=new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
  // A save is untrusted even after decryption. Bound expansion before allocating its contents.
  const reader=stream.getReader();
  const buffer=new Uint8Array(601000);
  let size=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    if(size+value.length>buffer.length){
      await reader.cancel();
      throw Error('Save too large.');
    }
    buffer.set(value,size);size+=value.length;
  }
  const raw=buffer.subarray(0,size);
  const i=raw[0]+1;
  const [speed,phase,counter,length]=JSON.parse(new TextDecoder().decode(raw.subarray(1,i)));
  if(!Number.isInteger(length)||length<1||length>600000||raw.length<i+length||raw.length>i+length+128)
    throw Error('Invalid game data.');
  return {data:raw.slice(i,i+length).buffer,keeper:raw.slice(i+length).buffer,speed,phase,counter};
}

// Each account owns a separate local slot. Revision checks prevent a device
// coming back online from silently overwriting another device's newer save.
export function saveSlots({rom,disk,show,request,notify}){
  let current;
  const active=slot=>slot===current;
  const write=async(slot,save)=>{
    try{await disk(save,slot.name);return true;}catch{return false;}
  };
  function select(id){
    const slot=current={id,name:id?'account:'+id:'continue',rev:0,save:null,status:'',cloud:null};
    show(null);
    slot.ready=restore(slot);
    return slot.ready;
  }
  async function restore(slot){
    if(!rom())return;
    const local=await disk(null,slot.name).catch(()=>null);
    if(!active(slot))return;
    slot.save=local;
    slot.rev=local?.rev||0;
    if(!slot.id){show(local);return;}
    slot.status='Checking cloud save…';
    try{
      const remote=await request('load');
      if(!active(slot))return;
      if(local?.pending){
        if(remote.rev!==slot.rev){slot.cloud=remote;slot.status='Save conflict';}
        else await upload(slot,local);
      }else if(remote.rev && (!local||remote.rev>slot.rev)){
        await useRemote(slot,remote);
      }else slot.status=local?'Saved on this device and in the cloud':'No solo save yet';
    }catch{
      slot.status=local?'Using local save · Retry sync':'Cloud save unavailable · Retry sync';
      slot.offline=true;
    }
    if(active(slot))show(slot.save);
  }
  async function useRemote(slot,remote){
    const save=await decodeSave(remote.payload,rom(),slot.id);
    if(!active(slot))return;
    slot.rev=remote.rev;
    slot.save={...save,rev:remote.rev,saved:remote.saved};
    slot.cloud=null;
    slot.offline=false;
    show(slot.save);
    slot.status=await write(slot,slot.save)?'Synced from cloud':'Cloud save loaded in this tab';
  }
  async function upload(slot,save){
    if(!active(slot)||!slot.id||slot.cloud)return;
    try{
      slot.status='Syncing…';
      const payload=await encodeSave(save,rom(),slot.id);
      if(!active(slot))return;
      const data=await request('save',{payload,rev:slot.rev});
      slot.rev=data.rev;
      slot.offline=false;
      if(slot.save===save){
        Object.assign(save,{...data,pending:false});
        slot.status='Saved to cloud';
        await write(slot,save);
      }
    }catch(e){
      if(!active(slot))return;
      slot.status='Sync pending';
      if(e.status===409){
        slot.cloud=await request('load').catch(()=>null);
        if(!active(slot)||!slot.cloud)return;
        slot.status='Save conflict';
        notify('Another device has a newer save. Choose a copy in your account.');
      }else if(e.status===401){
        slot.status='Sign in again to sync';
        notify('Your session expired. Sign in to sync this device’s save.');
      }
    }
  }
  async function save(data){
    const slot=current;
    if(!slot||!data)return;
    const snap=slot.id?{...data,rev:slot.rev,saved:Date.now(),pending:true}:data;
    slot.save=snap;
    show(snap);
    const ok=await write(slot,snap);
    if(slot.id && active(slot)){
      const queued=slot.queue||Promise.resolve();
      slot.queue=queued.then(async()=>{
        if(slot.save!==snap || !active(slot))return;
        snap.rev=slot.rev;
        await upload(slot,snap);
      });
    }
    if(!ok)notify('Local storage unavailable. Keep this tab open.');
  }
  async function resolve(choice){
    const slot=current;
    await slot.queue;
    if(!active(slot))return;
    if(choice==='remote' && slot.cloud)return useRemote(slot,slot.cloud);
    if(choice==='local' && slot.cloud){
      slot.rev=slot.cloud.rev;slot.cloud=null;
      await save(slot.save);
    }else if(choice==='import'&&!slot.save && !slot.offline){
      const guest=await disk(null,'continue');
      if(!guest)throw Error('No guest save on this device.');
      if(active(slot))await save(guest.data?guest:{data:guest});
    }else if(choice==='retry'){
      if(slot.save?.pending)await upload(slot,slot.save);
      else return select(slot.id);
    }
    await slot.queue;
  }
  return {select,save,resolve,get slot(){return current;},
    async ready(){const slot=current;await slot?.ready;await slot?.queue;}};
}
