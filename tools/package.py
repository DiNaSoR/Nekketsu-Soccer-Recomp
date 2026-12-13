#!/usr/bin/env python3
"""package.py --rom YOUR.nes [--build DIR] [--llvm DIR] [--no-zip] - the program as it is given away, without any part of the game.

    Nekketsu-Soccer-Recomp.exe   the launcher: settings, controls and online rooms (launcher/app, launcher/lobby)
    Nekketsu-Soccer-Recomp-Classic.exe   the first launcher and its settings window (src/launcher.c, src/settings.c)
    engine/       the program, without the game's code, and the picture it opens with (tools/intro.py)
    compiler/     NESRecomp and clang, with one header that holds all the compiled code needs
    licenses/     the terms of everything inside

The folder is made in package/out/Nekketsu-Soccer-Recomp and the versioned zip in package/. Then the folder is
searched: no 16 bytes in a row of the cartridge in any file, no drawing of it in any picture, and nothing that tells who built it.
The cartridge is only read for that search. Needs Python 3.11+ with numpy and Pillow, and the build of tools/build.ps1.

clang: the one of the Android NDK r29 (windows-x86_64), as in the 1.0 release; --llvm or NSR_LLVM may name another LLVM folder.
"""
import argparse, glob, io, json, os, re, shutil, subprocess, sys, zipfile
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NAME = "Nekketsu-Soccer-Recomp"
NES = os.path.join(ROOT, "third_party", "nesrecomp")
RUN = 16
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import facts, intro, release  # noqa: E402


def copy(out, source, *to):
    path = os.path.join(out, *to)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    shutil.copyfile(source, path)


def assemble(build, out, llvm):
    shutil.rmtree(out, ignore_errors=True)
    assert "game_cyc" not in open(os.path.join(build, "build.ninja"), encoding="utf-8").read(), "the program would hold the game's code"
    copy(out, os.path.join(build, NAME + ".exe"), NAME + ".exe")
    copy(out, os.path.join(build, NAME + "-Classic.exe"), NAME + "-Classic.exe")
    copy(out, os.path.join(build, "nes_game.exe"), "engine", "NekketsuSoccer.exe")
    for dll in glob.glob(os.path.join(build, "*.dll")): copy(out, dll, "engine", os.path.basename(dll))
    intro.make(os.path.join(out, "engine", "intro.png"))
    runner = os.path.join(NES, "runner")
    if llvm:
        copy(out, os.path.join(build, "nesrecomp-host", "NESRecomp.exe"), "compiler", "NESRecomp.exe")
        copy(out, os.path.join(build, "vcruntime140.dll"), "compiler", "vcruntime140.dll")
        for f in ("clang.exe", "libwinpthread-1.dll"): copy(out, os.path.join(llvm, "bin", f), "compiler", f)
        for f in ("game.toml", "cycle_seeds.txt"): copy(out, os.path.join(ROOT, f), "compiler", f)
        stubs = os.path.join(build, "stubs")
        os.makedirs(stubs, exist_ok=True)
        for h, text in (("stdio.h", "typedef struct FILE FILE;\n"), ("stdlib.h", ""), ("string.h", "void *memcpy(void *, const void *, __SIZE_TYPE__);\nvoid *memset(void *, int, __SIZE_TYPE__);\n")):
            open(os.path.join(stubs, h), "w").write("#pragma once\n#include <stddef.h>\n" + text)
        subprocess.run([os.path.join(llvm, "bin", "clang.exe")] + facts.FLAGS.split() + ["-I" + stubs] + ["-I" + d for d in (os.path.join(runner, "cyc"), os.path.join(runner, "include"), os.path.join(NES, "common"))]
                       + ["-E", "-P", "-dD", os.path.join(runner, "cyc", "cyc_recomp.h"), "-o", os.path.join(out, "compiler", "cyc_recomp.h")], check=True)
    with open(os.path.join(ROOT, "package", "README.txt"), encoding="utf-8") as src:
        with open(os.path.join(out, "README.txt"), "w", encoding="utf-8") as dest:
            dest.write(src.read().replace("@VERSION@", release.LABEL))
    copy(out, os.path.join(ROOT, "licenses", "README.txt"), "licenses", "README.txt")
    if llvm: copy(out, os.path.join(ROOT, "licenses", "winpthreads.txt"), "licenses", "winpthreads.txt")
    cores = os.path.join(NES, "external", "shared-cores")
    lics = [(os.path.join(NES, "LICENSE"), "nesrecomp.txt"), (os.path.join(NES, "PERMISSIONS.md"), "nesrecomp-permissions.md"), (os.path.join(runner, "cyc", "LICENSE.TriCNES"), "tricnes.txt"),
            (os.path.join(runner, "cyc", "vendor", "emu2413", "LICENSE"), "emu2413.txt"), (os.path.join(cores, "recomp-persistence-core", "third_party", "zlib", "LICENSE"), "zlib.txt"),
            (os.path.join(runner, "external", "SDL2", "COPYING.txt"), "sdl2.txt"),
            (os.path.join(NES, "lib", "recomp-net", "LICENSE"), "recomp-net.txt"), (os.path.join(NES, "lib", "retcomm-rbengine", "LICENSE"), "retcomm-rbengine.txt")]
    if llvm: lics.append((os.path.join(llvm, "NOTICE"), "llvm.txt"))
    for source, name in lics: copy(out, source, "licenses", name)
    crates(os.path.join(out, "licenses", "launcher-crates.txt"))
    with open(os.path.join(out, "licenses", "shared-cores.txt"), "w", encoding="utf-8") as f:
        for core in ("audio", "diagnostics", "input", "mod", "persistence", "presentation"):
            d = os.path.join(cores, "recomp-%s-core" % core)
            for t in [os.path.join(d, "LICENSE"), os.path.join(d, "LICENSE-SCOPE.md")] + sorted(glob.glob(os.path.join(d, "LICENSES", "*MIT*"))):
                f.write("==== recomp-%s-core: %s ====\n\n%s\n\n" % (core, os.path.basename(t), open(t, encoding="utf-8").read()))


def crates(path):
    """The Rust crates inside the launcher (what it uses on Windows x64), with their terms as each crate gives them."""
    meta = json.loads(subprocess.run(["cargo", "metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc",
                                      "--manifest-path", os.path.join(ROOT, "launcher", "app", "Cargo.toml")], capture_output=True, check=True).stdout)
    packages, nodes = {p["id"]: p for p in meta["packages"]}, {n["id"]: n for n in meta["resolve"]["nodes"]}
    used, todo = set(), [meta["resolve"]["root"]]
    while todo:                                                                 # normal dependencies only: no build tools, no tests
        for d in nodes[todo.pop()]["deps"]:
            if d["pkg"] not in used and any(k["kind"] is None for k in d["dep_kinds"]):
                used.add(d["pkg"]); todo.append(d["pkg"])
    rows, texts, bare = [], {}, []
    for p in sorted((packages[i] for i in used if packages[i]["source"]), key=lambda p: (p["name"], p["version"])):
        rows.append("%-34s %-12s %s" % (p["name"], p["version"], p["license"] or "see its licence file"))
        folder, found = os.path.dirname(p["manifest_path"]), False
        for name in sorted(os.listdir(folder)):
            if re.match(r"(?i)(licen[cs]e|copying|notice|copyright|unlicense)", name) and os.path.isfile(os.path.join(folder, name)):
                text = open(os.path.join(folder, name), encoding="utf-8", errors="replace").read().strip()
                texts.setdefault(text, []).append("%s %s (%s)" % (p["name"], p["version"], name))
                found = True
        if not found:
            bare.append("%s %s: %s, source and terms at %s" % (p["name"], p["version"], p["license"], p["repository"] or "https://crates.io/crates/" + p["name"]))
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("The launcher, Nekketsu-Soccer-Recomp.exe, is made with these Rust crates.\n\n%s\n" % "\n".join(rows))
        if bare:
            f.write("\nThese crates carry no licence text of their own; their terms are those named, in their source:\n%s\n" % "\n".join(bare))
        for text, owners in texts.items():
            f.write("\n\n==== %s ====\n\n%s\n" % (", ".join(owners), text))


# ---- the search ----

def grams(b, step=1):                                                           # every 8 bytes in a row, as a number
    a = np.frombuffer(b, np.uint8)
    if len(a) < 8: return np.zeros(0, np.uint64)
    return np.lib.stride_tricks.sliding_window_view(a, 8)[::step].copy().view(np.uint64).ravel()


def rich(b):                                                                   # not a few repeated values, not plain counting
    return len(set(b)) >= 7 and not any(len(set(b[i] - b[i - d] & 255 for i in range(k + d, len(b), w))) == 1 and (w == 1 or len(set(b[k ^ 1::2])) == 1) for d, w, k in ((1, 1, 0), (2, 2, 0), (2, 2, 1)))


def leaks(data, roms):
    """(offset, length) of each long enough piece of a cartridge in data."""
    mine, out = grams(data), []
    for rom, table in roms:
        at = np.flatnonzero(np.isin(mine, table))
        runs = np.split(at, np.flatnonzero(np.diff(at) > 1) + 1) if len(at) else []
        for r in runs:
            n = len(r) + 7
            if n < RUN: continue
            for i in range(int(r[0]), int(r[0]) + n - RUN + 1):                 # the same 8s in a row need not be one piece
                piece = data[i:i + RUN]
                if rich(piece) and piece in rom: out.append((i, piece.hex())); break
    return out


def scan(folder, rom):
    from PIL import Image
    data = open(rom, "rb").read()
    roms = [(data[16:] if data[:4] == b"NES\x1a" else data,)]
    roms = [(r[0], np.unique(grams(r[0]))) for r in roms]
    bad, count = [], 0
    others = {"clang.exe", "llvm.txt", "launcher-crates.txt", "SDL2.dll", "libwinpthread-1.dll"}                     # made by others, long before
    user = os.environ.get("USERNAME", "")
    names = {os.environ.get("USERPROFILE", ""), *subprocess.run(["git", "config", "user.email"], cwd=ROOT, capture_output=True, text=True).stdout.split()}
    if len(user) > 3 and user.lower() not in {"user", "admin", "owner", "guest", "runner"}: names.add(user)
    who = [w.encode() for w in names if len(w) > 3]
    for path in sorted(glob.glob(folder + "/**/*", recursive=True)):
        name = os.path.basename(path)
        if path.startswith(os.path.join(folder, "game")): continue                  # the player's own, once chosen (the package is made without)
        if os.path.isdir(path) or name in others or re.match(r"(msvcp|vcruntime|concrt)140", name): continue
        data = open(path, "rb").read()
        count += 1
        for w in who:
            if w.lower() in data.lower() or w.decode().encode("utf-16le") in data: bad.append("%s: tells who built it" % name)
        for at, piece in leaks(data, roms): bad.append("%s: at %X, a piece of the cartridge" % (os.path.relpath(path, folder), at))
        if name.endswith(".png"):                                               # a drawing of the game is a pattern table again
            px = np.array(Image.open(io.BytesIO(data)).convert("RGB").quantize(64).convert("L"))
            bad += tiles(px, roms, os.path.relpath(path, folder))
        if name.endswith((".nes", ".fds", ".o")): bad.append(name + ": does not belong here")
    return count, bad


def tiles(px, roms, name):
    """Drawings that are the cartridge's own: 8x8 squares, anywhere on a grid of 8, that only change its colours."""
    chrs, hit, seen = [roms[0][0][0x20000:]], 0, 0
    if not hasattr(tiles, "known"):
        t = np.frombuffer(chrs[0], np.uint8).reshape(-1, 16)
        bits = np.unpackbits(t, axis=1).reshape(-1, 2, 64)
        tiles.known = {shape(v) for v in bits[:, 0] + 2 * bits[:, 1]} - {None}
    h, w = px.shape
    for y in range(0, h - 7, 8):
        for x in range(0, w - 7, 8):
            s = shape(px[y:y + 8, x:x + 8].ravel())
            if s is None: continue
            seen += 1
            hit += s in tiles.known
    return ["%s: %d of its %d squares are drawings of the game" % (name, hit, seen)] if hit > max(2, seen // 20) else []


def shape(v):
    """The square without its colours; None if there is next to nothing in it, or only straight stripes: the edge of anything."""
    values, first, back, count = np.unique(v, return_index=True, return_inverse=True, return_counts=True)
    if len(values) < 3 or len(values) > 4 or count.max() > 48: return None
    if (v.reshape(8, 8) == v[:8]).all() or (v.reshape(8, 8).T == v[::8]).all(): return None
    order = np.argsort(np.argsort(first))
    return bytes(order[back].astype(np.uint8))


def main():
    ndk = (sorted(glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\Android\Sdk\ndk\29.*\toolchains\llvm\prebuilt\windows-x86_64"))) or [""])[-1]
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--rom", required=True, help="your own copy of the game, only for the search")
    p.add_argument("--build", default=os.path.join(ROOT, "build"))
    p.add_argument("--llvm", default=os.environ.get("NSR_LLVM") or ndk)
    p.add_argument("--no-compiler", action="store_true", help="portable package without compiler/clang (plays via interpreter)")
    p.add_argument("--no-zip", action="store_true")
    a = p.parse_args()
    llvm = None if a.no_compiler else a.llvm
    if llvm is not None and not os.path.exists(os.path.join(llvm, "bin", "clang.exe")): sys.exit("no clang: give --llvm an LLVM folder (or --no-compiler for a portable package without native recompile)")
    out = os.path.join(ROOT, "package", "out", NAME)
    assemble(a.build, out, llvm)
    count, bad = scan(out, a.rom)
    print("\n".join(bad) or "%d files searched: nothing of the game, nothing of the builder" % count)
    if bad: sys.exit(1)
    if not a.no_zip:
        zip_name = f"{NAME}-{release.LABEL}" + ("-Portable.zip" if a.no_compiler else ".zip")
        zip_path = os.path.join(ROOT, "package", zip_name)
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for f in sorted(glob.glob(out + "/**/*", recursive=True)):
                if os.path.isfile(f): z.write(f, os.path.join(NAME, os.path.relpath(f, out)))
        print("%s: %.1f MB" % (zip_path, os.path.getsize(zip_path) / 1e6))


if __name__ == "__main__": main()
