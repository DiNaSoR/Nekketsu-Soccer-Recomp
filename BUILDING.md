# Building Nekketsu Soccer Recomp from source

For the browser edition, follow the [web build and Cloudflare instructions](web/README.md#build-the-web-launcher).
The rest of this page covers the Windows edition.

The desktop and web launchers share the version in [launcher/app/Cargo.toml](launcher/app/Cargo.toml).
The public label pads the minor number to two digits and omits a zero patch number. For example, `0.1.0` appears as
`v0.01` on both launchers and their packages. Engine identifiers remain separate for online compatibility.

You need your own copy of the [supported game](README.md#supported-game) to build and play.

## What you need

- Windows 10 or later, 64-bit
- [Visual Studio 2022](https://visualstudio.microsoft.com/) with *Desktop development with C++* (MSVC, CMake and Ninja come with it).
  The 1.0 release was built with MSVC 14.43 (Visual Studio 17.13).
- [Python](https://www.python.org/) 3.11 or later; for the package also `pip install numpy pillow`
- [Git](https://git-scm.com/)
- [Rust](https://rustup.rs) (stable, with its MSVC toolchain) for the launcher. Without it, `build.ps1 -NoLauncher` builds the engine
  and the Classic launcher only.
- For the package only: the [Android NDK r29](https://developer.android.com/ndk/downloads), whose `clang.exe` compiles the
  player's copy of the game on the player's own computer. Any LLVM folder with `bin\clang.exe` and `bin\libwinpthread-1.dll` can be
  given instead (`--llvm`); the 1.0 release has the NDK r29's.
- Your own copy of the game (`.nes`). It is read while building and is not copied anywhere.

## Build

```powershell
git clone --recursive https://github.com/q8fft/Nekketsu-Soccer-Recomp.git
cd Nekketsu-Soccer-Recomp
.\tools\build.ps1 -Rom C:\path\to\your-copy.nes
python tools\package.py --rom C:\path\to\your-copy.nes
```

The Windows build script uses the fully optimized `release` profile by default. Add `-BuildProfile quick` for faster development builds.

`build.ps1` builds in `build\`: the engine (`nes_game.exe`), the launcher (`Nekketsu-Soccer-Recomp.exe`, from `launcher\app`), the
Classic launcher (`Nekketsu-Soccer-Recomp-Classic.exe`) and NESRecomp itself.
NESRecomp translates your copy into C there, in `build\cycle-nes_game\generated\`, only to learn where the hooks of `game.toml` are;
that code is not compiled into the programs. You can open `build\Nekketsu-Soccer-Recomp.exe` directly to test without packaging
(it runs `nes_game.exe` beside it and skips background native compilation when `compiler\clang.exe` is absent). `package.py` puts
everything together in `package\out\Nekketsu-Soccer-Recomp\` and `package\Nekketsu-Soccer-Recomp-v0.09.zip`,
and then searches the folder for any piece of your copy and for your user name. Open `Nekketsu-Soccer-Recomp.exe` there and choose
your copy, as with the release.

Use `--no-compiler` to build `Nekketsu-Soccer-Recomp-v0.09-Portable.zip` without the native compiler.

The programs built from this source do what the 1.0 release does, and also play online matches. One difference: 1.0 also declared
one hook site in `game.toml` that it never used, which is left out here. So the game compiled on a player's computer gets another
name, and a package built from this source compiles it once more on its first start instead of using what 1.0 compiled.

## Testing online matches

```powershell
.\tools\netplay_loopback.ps1 -Rom C:\path\to\your-copy.nes          # two engines on this PC: the same game, frame by frame?
.\tools\netplay_loopback.ps1 -Rom C:\path\to\your-copy.nes -LatencyMs 40 -JitterMs 10 -LossPct 2
.\tools\netplay_loopback.ps1 -Rom C:\path\to\your-copy.nes -Match 1,3,4 -FullTime   # straight to kick-off, to full time
.\tools\netplay_loopback.ps1 -Rom C:\path\to\your-copy.nes -Match 0,1,0/0,1,2       # different matches must be refused
.\build\Nekketsu-Soccer-Recomp.exe --netplay-selftest               # the same, through the launcher's own rooms
cargo test --manifest-path launcher\lobby\Cargo.toml                # the rooms
```

Two launchers on one PC can also play each other: open `build\Nekketsu-Soccer-Recomp.exe` twice, host a room in one and join it
from the other (rooms on the same PC appear in the list too). Both players of a match need byte-identical engines: every build
of `nes_game.exe` is another one.

## What is where

| | |
|---|---|
| `src/game.c` | the engine's options, the opening picture, the original 4:3 picture, the way back to the settings |
| `src/picture.c`, `src/pitch.c` | the picture without flicker or disappearing characters, smooth motion, the wide views, and each online player's independent camera (`--camera`, F4) |
| `src/stadium.h`, `media/stadium/` | [Stadium artwork and packing](media/stadium/README.md). Both builds use the same plates. Run `node web/test-stadium.mjs path/to/cartridge.nes` after building the web engine to check cameras, materials and keeper effects |
| `src/surface.c` | Ground contact, wind, boot impressions, ball grooves and particles. Run the standalone [surface checks](media/stadium/README.md#surface-checks) without a cartridge |
| `src/stands.c`, `src/terraces.c`, `src/weather.c` | Crowd audio, flag animation and pitch weather. After a web build, run `node web/test-stands.mjs path/to/cartridge.nes` to check the team chants and replay. Both hosts use the [same recordings](media/stands/README.md) |
| `src/pace.c` | matches without the hardware's slowdown |
| `src/counter.c` | timed bicycle kicks and diving headers against incoming super shots on desktop and web |
| `src/counter_scene.c` | The five school guardians, cut-ins, sounds, ground effects and net deformation. See [counter assets](media/counter/README.md) for the offline art and audio tools |
| `src/hud.c` | Shared scoreboard, native teammate calls and radar. After changing the five launcher captains or crests, run `node tools/pack-hud.mjs` with a WebP-capable FFmpeg on PATH or in `FFMPEG` to refresh `media/hud/teams.bin` |
| `src/goal.c` | animated goal scene and rotating commentary. Both builds embed the eight WAV files in `media/goal/mixes/` using `tools/goal_audio.py` |
| `src/overlay.c` | frame rate and timing over the picture (F3) |
| `src/native.c` | loads the game as compiled on the player's computer |
| `src/online.c` | online matches: what both computers must share, leaving a match |
| `src/match.c` | `--match`: a practice match straight from power-on, the game's own menus played unseen with the room's teams and pitch; online, the end of the session at full time |
| `launcher/app` | the program people open (Tauri, Rust): choosing their copy, settings, controls, online rooms, compiling in the background; `ui/` is its window, `ui/assets/` its own art, music and sounds (how they were made: `launcher/MEDIA.md`) |
| `launcher/lobby` | online rooms on the network: finding them, seats, chat, and how a match starts |
| `src/launcher.c`, `src/settings.*` | the Classic launcher: the same without online rooms, for a PC whose WebView2 is missing |
| `game.toml`, `cycle_seeds.txt` | what NESRecomp needs to know of the game: where the hooks are, where code starts (addresses only) |
| `tools/` | build, package, the online test (`netplay_loopback.ps1`), and the two small generators they use |
| `third_party/nesrecomp` | [NESRecomp](https://github.com/mstan/nesrecomp), as a Git submodule, unchanged |

## Licence

See [LICENSE](LICENSE), [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and [licenses](licenses). NESRecomp is under the PolyForm
Noncommercial License 1.0.0 with its additional permissions: nothing built from it may be sold.
