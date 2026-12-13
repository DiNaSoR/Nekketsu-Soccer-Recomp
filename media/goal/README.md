# Stadium calls

## v0.07

Both builds play the eight masters in `mixes/`. Each is 2.58 seconds of 24 kHz mono 16-bit PCM. The game draws a fresh call on the first frame of the celebration and removes it from the available set. After all eight have played, the next draw excludes the last one heard. The selection uses the emulated clock. Browser rollback restores the selection history and the sample position together.

| Mix | Japanese call | Performance | Arrangement |
| --- | --- | --- | --- |
| 01 | ゴーーール！ | Ishibashi | Sustained shout over the arcade theme |
| 02 | 決まった！ ゴール！ | Ishibashi | Rock guitar and a closing power chord |
| 03 | ゴール！ ゴール！ | Ryu | Horn replies between the two calls |
| 04 | ゴーーール！ | Ryu | Low roar, drum roll and arena reflections |
| 05 | 来た！ ゴール！ | Akio | Rising reaction over a fast synth run |
| 06 | ゴール！ やった！ | Ishibashi | Guitar accent on the second shout |
| 07 | ゴール！ ゴール！ ゴール！ | Koichi | Two quick hits and a long third call |
| 08 | 入った！ ゴール！ | Koichi and Ishibashi | Second voice joins the sustained note |

`calls/` contains the nine individual Eleven v4 vocal performances and seven Music v2.5 cues. Each MP3 has a matching JSON record with its prompt, settings and IDs. The arrangements also use the existing net impact, stadium, crowd and arcade recordings below.

To remaster offline, run `python tools/mix_goals.py` with NumPy and imageio-ffmpeg installed. The mixer trims breaths, adjusts tempo, places reflections and ducks the crowd and instruments under each phrase. Normal builds use the committed WAV files directly. Run `node web/test-goal.mjs <local-copy.nes>` after building the web engine to check two complete sets against the masters.

## Archive

The v0.05 mix keeps the original Japanese call and adds a short instrumental cue and new stadium effects. Each source MP3 has a matching JSON file with its prompt, model, settings and available IDs.

| Source | ElevenLabs model | Use |
| --- | --- | --- |
| `long.mp3` | Eleven v4 | First shout, fading from 2.36 to 2.47 seconds. Reflections at 70, 118 and 171 ms. |
| `net-v3.mp3` | SFX v3 | Opening thump and air rush. The net snap aligns with the ball striking the mesh. |
| `cheer-v3.mp3` | SFX v3 | Crowd swell under the announcer. |
| `victory.mp3` | Music v2.5 | First two seconds of the arcade melody. |
| `fanfare.mp3` | Music v2.5 | Closing chord at 2 seconds. |

`goal.wav` is the 2.58-second mono 16-bit PCM mix at 24 kHz. Music and crowd levels dip under the voice. The game interpolates the mix to 48 kHz, lowers the cartridge audio during the call and restores it for kickoff. The original `stadium.mp3` is archived with the v0.04 source material and is absent from this mix.
