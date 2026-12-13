export const matchSpeeds=[100,115,125,150];
export const matchSpeed=rules=>rules.removeSlowdown===false ? 100 :
  matchSpeeds.includes(rules.speed) ? rules.speed : 125;

// WASI initialization and diagnostics. No file or network access.
export async function createEngine(module, rom, settings, match, resume) {
  let e;
  const memory = () => new DataView(e.memory.buffer);
  const denied = () => 8; // WASI EBADF
  const wasi = {
    fd_close: denied, fd_fdstat_get: denied, fd_fdstat_set_flags: denied,
    fd_prestat_get: denied, fd_prestat_dir_name: denied, fd_read: denied, fd_seek: denied, path_open: denied,
    environ_get: () => 0,
    random_get(ptr,size) {
      // The linked C runtime seeds its stack guard at initialization.
      crypto.getRandomValues(new Uint8Array(e.memory.buffer,ptr,size));
      return 0;
    },
    environ_sizes_get(a,b) {
      memory().setUint32(a,0,true);
      memory().setUint32(b,0,true);
      return 0;
    },
    clock_time_get(id, precision, ptr) {
      memory().setBigUint64(ptr,BigInt(Date.now()) * 1000000n,true);
      return 0;
    },
    fd_write(fd, vec, count, out) {
      if (fd !== 1 && fd !== 2) return 8;
      const view = memory();
      let total = 0;
      for (let i = 0; i < count; i++, vec += 8) {
        const size = view.getUint32(vec+4,true);
        total += size;
        if (size) console.debug(new TextDecoder().decode(new Uint8Array(view.buffer, view.getUint32(vec,true), size)).trim());
      }
      view.setUint32(out,total,true);
      return 0;
    },
    proc_exit(code) { throw new Error('Game initialization failed (' + code + ').'); },
  };
  e = (await WebAssembly.instantiate(module, {wasi_snapshot_preview1:wasi})).exports;
  e._initialize();
  if (rom.byteLength !== 262144) throw new Error('Invalid cartridge size.');
  new Uint8Array(e.memory.buffer, e.cartridge(), 262144).set(new Uint8Array(rom));
  const view = ['4:3','wide','21:9','32:9'].indexOf(settings.screen);
  const rules = match?.rules;
  const code = e.boot(view, +settings.smoothMotion, +settings.removeFlicker,
    +(rules?.removeSlowdown ?? settings.removeSlowdown), match?.slot ?? -1,
    rules?.homeTeam, rules?.awayTeam, rules?.ground,
    rules?.homePlan ?? 62314514, rules?.awayPlan ?? 62314514);
  if (code) throw new Error('Game initialization failed at step ' + code + '.');
  const speed=matchSpeed(rules ?? settings);
  e.speed?.(speed);
  if (resume) {
    // Earlier releases saved only the core's ArrayBuffer.
    const bytes=resume.data ?? resume;
    if (bytes.byteLength !== e.save()) throw new Error('Incompatible saved game. Choose Kick Off to start over.');
    new Uint8Array(e.memory.buffer, e.state(), bytes.byteLength).set(new Uint8Array(bytes));
    if (!e.restore()) throw new Error('Could not load this saved game. Choose Kick Off to start over.');
    e.restoreCounter?.(resume.counter ?? 0);
    // The v0.10 keeper save predates the twelve per-player impact ticks.
    if (resume.keeper && e.keeperSize && [14,26,e.keeperSize()].includes(resume.keeper.byteLength))
      new Uint8Array(e.memory.buffer,e.keeperData(),e.keeperSize()).set(new Uint8Array(resume.keeper));
    if (resume.speed===speed) e.restorePhase(resume.phase);
  }
  return e;
}

export function captureGame(e,speed) {
  const size=e.save(), start=e.state();
  if (!size) throw new Error('Could not save your game.');
  const keeper=e.keeperData && e.memory.buffer.slice(e.keeperData(),e.keeperData()+e.keeperSize());
  return {data:e.memory.buffer.slice(start,start+size),speed,phase:e.phase(),counter:e.counter?.() ?? 0,keeper};
}
