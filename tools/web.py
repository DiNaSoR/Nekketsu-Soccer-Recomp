"""Build a ROM-free web distribution with Python 3.11 and Zig 0.14.1."""
from pathlib import Path
import argparse, hashlib, shutil, subprocess, tomllib, zipfile, json, re
import counter_assets, goal_audio, hud_assets, release, stadium_assets, stands_audio

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "build" / "web"
OUT = BUILD / "public"
NES = ROOT / "third_party" / "nesrecomp"
WEB = ROOT / "web"
UI = ROOT / "launcher" / "app" / "ui"


def compile_engine(zig):
    goal_audio.emit(BUILD)
    stands_audio.emit(BUILD)
    counter_assets.emit(BUILD)
    hud_assets.emit(BUILD)
    stadium_assets.emit(BUILD)
    # From the supported cartridge's public identity and game.toml, no game code.
    hooks = tomllib.loads((ROOT / "game.toml").read_text("utf8"))["mod_function_hook"]
    # Web only, after the controller port reads and before the game's edge detection.
    hooks.append(dict(id="web.pads", addr=0xFE1B, length=8, crc32=0xCBA16F4D))
    sites = "\n".join('    { "%s", %#x, %d, %#xu },' %
                      (h["id"], h["addr"], h["length"], h["crc32"]) for h in hooks)
    (BUILD / "web_hooks.inc").write_text("""
const CycHookSite cyc_native_hook_sites[] = {
%s
};
const uint32_t cyc_native_hook_site_count = %d;
const uint32_t cyc_native_prg_hash = 0xe9445891u;
const uint32_t cyc_native_cart_hash = 0x0729cf51u;
""" % (sites, len(hooks)), encoding="utf8")
    runner = NES / "runner"
    cyc = runner / "cyc"
    sources = """cpu6502 cpu6502_interp hw_machine hw_mapper vendor/emu2413/emu2413 hw_ppu hw_apu hw_palette
                 cyc_trace cyc_ring cyc_run cyc_ramview cyc_hooks cyc_mod cyc_state cyc_video cyc_render
                 cyc_disk_none""".split()
    files = [cyc / (name + ".c") for name in sources]
    files += [runner / "src" / name for name in ("mod_function_hooks.c", "mod_savestate.c")]
    files += [ROOT / "src" / name for name in ("picture.c", "pitch.c", "surface.c", "stands.c",
              "terraces.c", "weather.c", "pace.c", "match.c", "counter.c", "counter_scene.c", "goal.c", "hud.c")]
    files.append(WEB / "engine.c")
    inc = [cyc, runner / "include", runner / "src", ROOT / "src", BUILD,
           NES / "external/shared-cores/recomp-persistence-core/include"]
    flags = """-DNDEBUG -DNESRECOMP_DEBUG_RINGS=0 -DNESRECOMP_NATIVE_INTERVALS=1
               -DNESRECOMP_NATIVE_WAIT_LOOPS=1 -DNESRECOMP_APU_OPERATION=1 -DNESRECOMP_PPU_HLE=1
               -DNESRECOMP_PPU_NATIVE=1 -DNESRECOMP_BUILD_INPUT_PATHS=0""".split()
    subprocess.run([zig, "cc", "-target", "wasm32-wasi", "-mexec-model=reactor", "-std=c11",
                    "-O3", "-flto", "-mbulk-memory", "-fno-strict-aliasing", "-Wl,-z,stack-size=4194304", "-s",
                    *flags, *["-I"+str(p) for p in inc], *files, "-o", BUILD / "game.wasm"],
                   cwd=BUILD, check=True)


def package(rooms):
    if not re.fullmatch(r'wss://[\w.-]+|ws://(?:127\.0\.0\.1|localhost):\d+', rooms):
        raise ValueError("Use the room Worker's wss:// address, or a localhost socket")
    # Always stage from an explicit list. No ROM, generated game sources, native
    # bin directory, testing tools or Cloudflare account files in the upload.
    if OUT.exists():
        if OUT.resolve() != ROOT / "build/web/public":
            raise ValueError("Unexpected output path")
        for child in OUT.iterdir():
            if child.resolve().parent != OUT:
                raise ValueError("Unexpected link in output directory")
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink()
    OUT.mkdir(exist_ok=True)
    for name in ("app.js", "assets.js", "audio.js", "errtrap.js", "finish.css", "finish.js", "keys.js", "match.js",
                 "pixel.js", "sound.js", "stadium.js", "style.css", "squad.js", "tactics.js", "tactics.css"):
        shutil.copyfile(UI / name, OUT / name)
    movie = UI / "assets/video/kunio-opening.mp4"
    for f in (UI / "assets").rglob("*"):
        if f.is_file() and (f.suffix in (".webp", ".json", ".ogg") or f.name == "athbistudio.png" or f == movie):
            dest = OUT / f.relative_to(UI)
            dest.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(f, dest)
    for name in ("account.css","account.mjs","cloud.mjs","arena.css","arena.mjs","replay.mjs","web.css","controller.css","web.mjs","play.mjs","engine.mjs","net.mjs","rival.mjs","pads.mjs","controller.mjs","display.mjs","cartridge.mjs"):
        shutil.copyfile(WEB / name, OUT / name)
    shutil.copyfile(BUILD / "game.wasm", OUT / "game.wasm")
    shutil.copyfile(ROOT / "src/ball.ico", OUT / "favicon.ico")
    build = hashlib.sha256((OUT / "game.wasm").read_bytes()).hexdigest()[:12]
    (OUT / "config.mjs").write_text(
        f"export const BUILD = '{build}', VERSION = '{release.VERSION}', ROOMS = {json.dumps(rooms)};\n", encoding="utf8")
    html = (UI / "index.html").read_text("utf8")
    tag = '<script src="app.js" defer></script>'
    assert html.count(tag)==1
    html = html.replace(tag, '<link rel="stylesheet" href="web.css">\n  <link rel="stylesheet" href="controller.css">\n  <script type="module" src="web.mjs"></script>')
    html = html.replace('</head>', '<link rel="stylesheet" href="arena.css">\n  <link rel="stylesheet" href="account.css">\n</head>')
    html = html.replace('</body>', (WEB / 'play.html').read_text('utf8') + '\n</body>')
    html = html.replace('<div class="ctl-top">', '<div class="ctl-top"><button class="btn btn--small" id="pad-menu" aria-pressed="false">Pad menus off</button>')
    (OUT / "index.html").write_text(html,encoding="utf8")
    terms = [ROOT/'LICENSE'] + [ROOT/'licenses'/n for n in
        ('nesrecomp.txt','nesrecomp-permissions.md','shared-cores.txt','tricnes.txt','emu2413.txt','llvm.txt',
         'wasi-libc.txt')]
    (OUT / 'credits.txt').write_text(
        f'Nekketsu Soccer Recomp {release.LABEL}\nGame recompilation by AthbiStudio\n'
        'Desktop and web launcher and lobby by Ters.co\nhttps://github.com/q8fft/Nekketsu-Soccer-Recomp\n'
        'NESRecomp by Matthew Stanley. Independent noncommercial fan project. No game data included.\n\n'
        + '\n\n'.join(f.name+'\n'+f.read_text('utf8') for f in terms), encoding='utf8')
    (OUT / '_headers').write_text(f"""/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' {rooms} http{rooms[2:]}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'
/game.wasm
  Content-Type: application/wasm
/*.mjs
  Content-Type: text/javascript
""", encoding="utf8")
    proxy = (WEB / 'account-proxy.mjs').read_text('utf8')
    (OUT / '_worker.js').write_text(proxy.replace('__ACCOUNT_ENDPOINT__', 'http'+rooms[2:]+'/account'), encoding='utf8')
    (OUT / '_routes.json').write_text(json.dumps({
        'version': 1, 'include': ['/api/account'], 'exclude': []
    }), encoding='utf8')
    archive = ROOT / f'package/NSR-Web-{release.LABEL}.zip'
    archive.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as z:
        for f in sorted(OUT.rglob('*')):
            if f.is_file():
                z.write(f, f.relative_to(OUT))
    print(archive, build)


def stage_desktop():
    # Only embed the public client. No remote page receives native IPC access.
    # The Windows asset protocol recognizes JS module scripts by .js suffix.
    target = UI / "world"
    if target.resolve() != ROOT / "launcher/app/ui/world":
        raise ValueError("Unexpected desktop output directory")
    if target.exists():
        if not (target / "config.js").is_file():
            raise ValueError("Not a generated desktop client")
        shutil.rmtree(target)
    target.mkdir()
    for src in OUT.rglob("*"):
        if not src.is_file() or src.name in ("_headers", "_worker.js", "_routes.json", "kunio-opening.mp4"):
            continue
        dest = target / src.relative_to(OUT)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if src.suffix in (".html", ".mjs"):
            if src.suffix == ".mjs":
                dest = dest.with_suffix(".js")
            data = src.read_text("utf8").replace(".mjs", ".js")
            # The launcher already bundles the intro. Share it with World League.
            if src.name == "index.html":
                data = data.replace('data-src="assets/video/', 'data-src="../assets/video/')
            dest.write_text(data, encoding="utf8")
        else:
            shutil.copyfile(src, dest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zig", default=shutil.which("zig") or ROOT / "build/web-tools/ziglang/zig.exe")
    parser.add_argument("--skip-compile", action="store_true")
    parser.add_argument("--desktop", action="store_true", help="Also bundle World League into the Windows launcher")
    parser.add_argument("--rooms", default="ws://127.0.0.1:8787")
    parser.add_argument("--check-rom", type=Path, help="Check every packaged file for cartridge fragments")
    args = parser.parse_args()
    BUILD.mkdir(parents=True, exist_ok=True)
    if not args.skip_compile:
        zig = shutil.which(str(args.zig)) or args.zig
        compile_engine(Path(zig).resolve())
    print("Engine:", (BUILD / "game.wasm").stat().st_size, "bytes")
    package(args.rooms)
    if args.check_rom:
        import package as desktop
        data = args.check_rom.read_bytes()
        if data[:4] == b"NES\x1a":
            data = data[16:]
        if hashlib.sha1(data).hexdigest() != "ed8a0b142b42bb7571d97ca934ab58e7c3295716":
            raise ValueError("Not the supported ROM")
        roms = [(data,desktop.np.unique(desktop.grams(data)))]
        files = [p for p in OUT.rglob("*") if p.is_file()]
        for p in files:
            if p.suffix in (".nes", ".o", ".exe") or desktop.leaks(p.read_bytes(),roms):
                raise ValueError(f"Cartridge data or unexpected file in {p.name}")
        print(f"{len(files)} files checked, including the Wasm engine. No ROM fragments found.")
    if args.desktop:
        stage_desktop()


if __name__ == "__main__":
    main()
