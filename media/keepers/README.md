# Keeper supers in v0.10.2

Each GK bar fills after 30 seconds of match time. A charged keeper automatically counters a nearby incoming super, including a return by a field player. If the opposing keeper has a full meter when the ball reaches the box, that keeper catches the shot, spends the meter and enters a 5-second cooldown. Possession resumes with the defending keeper. Otherwise the guardian carries the ball through the goal.

The first clash between two fully charged keepers produces a save. The attacker has already started charging again during the flight. The defender waits out the cooldown first. The two meters follow the 32 subdivisions per second of the game clock, so pauses and cinematic holds spend no time.

| Index | School | Guardian | Japanese voice ID |
| --- | --- | --- | --- |
| 0 | Nekketsu | Sun Dragon | Mv8AjrYZCBkdsmDHNwcB |
| 1 | Shichifuku | Jade Lion | 4oeIbMTUt5QeJy4ZX1FC |
| 2 | Shiguma | Thunder Oni | D3L9PtKnIVJXdgK444Ey |
| 3 | Ipponzuri | Tidal Shark | eRD4wLHoHH7P30TZIexm |
| 4 | Hattori | Shadow Fox | Z7x6vTWwfdHCalSvpKNn |

## Artwork

The ten transparent PNG sheets in `art/` were created with Azure `gpt-image-2.5-sunburst`. For v0.10.1 each keeper was matched to the sixth player in the kickoff lineup, labelled **06 / GK**. The three poses show the same player calling, catching and punching the ball. The guardian keeps its own four full-body motion frames.

| Keeper | Appearance at kickoff and in the cut-in |
| --- | --- |
| Nekketsu | Short black flat top, white kit with blue trim |
| Shichifuku | Smooth bald head, strong eyebrows, green kit |
| Shiguma | Rolled black pompadour, bright pink and black kit |
| Ipponzuri | Cropped black hair, white headband, red kit |
| Hattori | Small tied black ponytail, purple kit |

Each keeper's grip has its own ball position. The near glove covers the ball and the far glove supports it. The keeper cut-in lasts 108 frames and the save lasts 72 frames.

The guardian shares the players' depth order and dives back under the turf before reaching the goal. The game checks contacts in pitch coordinates. A player on either team hit by the keeper super goes through the normal fall and recovery once. The launching keeper and a fully charged defending keeper are exempt. A charged save ends the shot before the net. Only a confirmed goal bends and tears the mesh during the 12 frames before the celebration.

## Sound

The files in `voice/` are Japanese ElevenLabs `eleven_v4` performances, named by school and take. The six calls per keeper rotate from a shared match-dependent starting point. The eight `eleven_text_to_sound_v3` effects in `fx/` include one per guardian, glove contact, the super save and the ground break. The six `music_v2_5` instrumentals in `music/` include five team cues and one save chord. Each original has an adjacent JSON record. The 36 mono WAV files in `mix/` contain 30 attacks, five flights and one catch. Each school's music ducks under the voice and continues from the same point when the camera returns to the pitch.

## Rebuilding and testing

Run these from the repository root with FFmpeg available.

1. Run `node tools/pack-counter.mjs` after artwork changes. This rebuilds the shared indexed sprite file.
2. Run `python tools/mix_keepers.py` after replacing a voice or effect. This uses NumPy and imageio-ffmpeg.
3. Rebuild the desktop and browser engines. Both use `tools/counter_assets.py` to embed the same animation and audio.
4. Run `node web/test-keepers.mjs <local-copy.nes>`. It checks all schools, off-centre shots, paired seats, cooldown, the clock, save restoration and rollback. The short shot scenarios seed the meters. The timing test runs the clock from kickoff.
