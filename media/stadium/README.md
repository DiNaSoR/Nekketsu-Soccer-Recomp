# Stadium art and animation

The six playing surfaces and the grandstand were generated with Azure `gpt-image-2.5-sunburst` at high quality. Each opaque PNG has its final prompt in a matching text file. Its JSON record includes generation settings, the request ID and the image SHA-256 digest.

| Lobby | Game value | Plate | Surface |
|---|---|---|---|
| 0 | 0 | grass.png | Grass |
| 1 | 1 | clay.png | Dirt |
| 2 | 3 | sand.png | Sand |
| 3 | 5 | gravel.png | Rocky |
| 4 | 2 | slate.png | Concrete |
| 5 | 4 | ice.png | Ice |

The playing surfaces measure 1536 × 720. The red and blue seating in `stand.png` measures 2112 × 704. All seven are full-bleed backgrounds. The game draws the boards, flags, lighting, goal frame, shadows and net in field coordinates.

## Rebuilding

From the repository root, run `node tools/pack-stadium.mjs` with a WebP-capable FFmpeg on PATH or set `FFMPEG` to its executable. The script verifies the original artwork, packs `stadium.bin` and writes the six lossless lobby swatches and their manifest entries. It needs no cartridge. Both builds embed the indexed plates through `tools/stadium_assets.py`. Players need only the regular release and their own cartridge.

The renderer reads the marking positions and rocky obstacles from the player's cartridge at runtime. The keeper effect has a ground pass below the players, a depth-sorted guardian, a moving front edge, surface-dependent debris and a goal-only net response. The effects follow the current flight, camera and impact frames. Replays never accumulate previous marks on the pitch.

After the web build, run `node web/test-stadium.mjs path/to/cartridge.nes` from the project root. This checks the six materials, all four screen shapes, both zoom settings, and replay of all five keeper effects. For the short keeper tests the meter starts charged.

## Surface checks

The visual simulation samples the twelve players and ball once per machine frame, even when a display frame is skipped. Positions come from the complete object list before either camera is applied. A fixed ring holds up to 384 contacts. The web rollback snapshots include this ring. Loading a saved game starts with fresh ground. Gameplay checksums and saved match formats stay unchanged.

Run the standalone checks from the repository root after the web toolchain has been installed. These exercise strides, recovery, jumps, landing, ball flight, movement discontinuities and overlapping camera views.

```powershell
& build/web-tools/ziglang/zig.exe cc -std=c11 -O2 -Isrc -Ithird_party/nesrecomp/runner/cyc tools/test-surface.c src/surface.c -o build/contacts.exe
& build/contacts.exe
```
