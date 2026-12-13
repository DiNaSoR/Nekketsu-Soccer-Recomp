# Match atmosphere

The five team tracks are ordered Nekketsu, Shichifuku, Shiguma, Ipponzuri and Hattori. The other calls are がんばれ (keep going), いけ (go) and 守れ (defend). The shared match clock selects a section of supporters and a recording. The stadium responds to the loudness of each syllable. The separate shot reaction has a cooldown so a blocked shot cannot trigger a roar on every frame.

The original ElevenLabs recordings and their request settings are in `source/`. The close supporters (`voices`) and stadium roar (`thunder`) use `eleven_text_to_sound_v2`. The earlier recordings use SFX v3. The rain comes from `../intro/audio/rain.mp3`. The extra Nippon take is an audition and stays out of the runtime rotation. Keep the raw takes separate from the mastered files in `mix/`.

Both Windows and WebAssembly builds use the same mono 12 kHz WAVs. The packer encodes them as logarithmic PCM in 200-sample blocks and writes the amplitude envelopes alongside the tracks. It requires only Python's standard library. The runtime seeks by simulation frame, including after a rollback. There are no network calls for audio during play.

Run `python tools/stands_audio.py --master` from the project root only when changing a source or the mix. Mastering uses NumPy and imageio-ffmpeg. Check the voice in-points and the ambience loop joins after replacing any take.

After rebuilding, run `node web/test-stands.mjs path/to/cartridge.nes`. It checks the identity of the opening call against each of the five masters and compares the mix, image and simulation checksum across rewinds on all six grounds.

`drive` is the Japanese attacking call and `rush` supplies the claps. At net contact `voices` and `thunder` fire together. The far stand answers with `eruption` during the cut to the winning section, followed by the scoring team's chant. The front row moves with the recorded voice and chant envelopes. Run `python tools/stands_audio.py --master voices thunder` to remaster only those two recordings.

Run `node web/test-goal.mjs path/to/cartridge.nes` to check the ball inside both nets, all three crowd layers, the eight goal calls and the return to play. To test pressure, applause and flag timing after a web build, run the following from the project root.

```powershell
& build/web-tools/ziglang/zig.exe cc -std=c11 -O2 -UNDEBUG -Isrc -Ithird_party/nesrecomp/runner/cyc -Ibuild/web tools/test-stands.c src/stands.c -o build/test-stands.exe
& build/test-stands.exe
```

Run `node tools/pack-flags.mjs` with FFmpeg on PATH or set the FFMPEG environment variable when replacing either launcher logo or any of the five crests. The output `flags.bin` stores BGRA pixels for both builds. The cloth deformation and the pole grips share the same projection in `src/terraces.c`.
