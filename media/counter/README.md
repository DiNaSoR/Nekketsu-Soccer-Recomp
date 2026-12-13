# Super-shot counters

## School guardians in v0.09.5

| School | Guardian | Crest | Signature effect |
| --- | --- | --- | --- |
| Nekketsu | Sun Dragon | 熱 | A solar disc with curling jets of orange fire |
| Shichifuku | Jade Lion | 福 | Emerald gusts carrying gold coins |
| Shiguma | Thunder Oni | 魔 | Forked violet lightning |
| Ipponzuri | Tidal Shark | 釣 | Breaking waves and white spray |
| Hattori | Shadow Fox | 忍 | A crimson eclipse with three crescent trails |

The counter reads the school of the player who returned the ball from match memory. Both moves use the same guardian. During the 84 frames, the captain appears first, then strikes the ball, then the guardian emerges on frame 49 and roars on frame 58. The same palette colors the ball, trail and radar after play resumes. The renderer mirrors the action for leftward returns and keeps the school name and speed readable. Unknown teams use a neutral ball. Replays and save restoration require no extra state.

The five 2048 × 1024 sheets in `guardians/` each contain a charging pose on the left and a roaring pose on the right. The five matching 1024 × 1024 shields in that folder feed the launcher WebPs and the HUD. Rebuild the HUD with `node tools/pack-hud.mjs` after changing the WebPs.

## Captain artwork and audio

The transparent sheets in `roster/captain-0.png` through `roster/captain-4.png` are 2304 × 1536 each. The top row shows the bicycle kick and the bottom row shows the diving header. From left to right the poses are close-up, launch and contact. Hattori keeps his mask and expresses the change through his eyes. The previous `roster/spirits.png` is a style reference. Audio retains the original filenames, with `tiger.wav` for the kick (くらえっ！！) and `falcon.wav` for the header (いっけぇぇっ！！).

Azure `gpt-image-2.5-sunburst` used the five matching portraits from `media/captain/kits/` as character references. Each new PNG has a JSON record with the prompt, settings, request ID and checksum. The game draws the ball, trails, sparks, speed lines and wipe at runtime.

The original MP3s and their JSON records contain the separate Eleven v4 vocals and ElevenLabs Sound Effects v2 layers. The two 24 kHz mono masters run for 84 frames, with contact at frame 34. Build tools read the packed sprites and WAV files directly. To replace the sources, run these from the project root.

- `node tools/pack-counter.mjs` compiles the ten field-player sheets and ten [keeper sheets](../keepers/README.md) into `sprites.bin`. Set `FFMPEG` if FFmpeg is outside the search path. The packer follows connected silhouettes on the player sheets and finds a clear column between the two guardian poses to preserve detached effects. Each of the 75 cels is 224 × 224 with a 96-entry palette including transparency.
- `python tools/mix_counter.py` mixes the two WAV files with NumPy and imageio-ffmpeg.
- After rebuilding the web engine, `node web/test-counter.mjs <local-copy.nes>` checks all 40 poses on both sides, the two attacks, return rallies, failed attempts, AI, save restoration and rollback.
