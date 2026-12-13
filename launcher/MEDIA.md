# Launcher art, music and sounds

Assets in `launcher/app/ui/assets/` were prepared for the launcher (images, music and sound effects).
The game's own ROM data is not part of the launcher (see README.md).

- Images: supplied title and captain artwork plus OpenAI-generated illustrations for the current set; earlier sets used Azure OpenAI. Finished with Pillow and OpenCV.
- Music: ElevenLabs `music_v2_5`; sound effects: ElevenLabs `eleven_text_to_sound_v3`; edited with ffmpeg.
- The working files named below (prompts, sidecars, raw takes, analysis scripts) were kept outside the repository.

## Launcher art - provenance

The initial 27 images in `launcher/app/ui/assets/img/` were generated with Azure OpenAI image models through the `azure-imagegen` skill script (`azure_imagegen.py`, v1 Images API, endpoint `https://baladia-test-ai-resource.services.ai.azure.com/openai/v1`), then finished locally with Pillow/NumPy. Generated 2026-12-10; subsequent replacements are listed below.

- Models: `gpt-image-2.5-flare` for drafts and explorations, `gpt-image-2.5-sunburst` for every final (quality `high`; transparent assets with `background=transparent`, PNG output, alpha verified).
- Reference-guided steps used the edits endpoint with `--image` (each image's role is labelled inside the prompt); masked fixes used `--mask` and were composited back locally so unmasked pixels stay identical.
- Prompts (UTF-8, envelope: Use case / Asset type / Primary request / Input images / Style and composition / Text / Constraints / Avoid) are in `files/media-work/img/prompts/`; every call has a `.json` sidecar next to its PNG (prompt, settings, hashes, request id). Local tools are in `files/media-work/img/tools/` (`finalize.py` builds the finals and manifest).
- Finals: 27 WebP files, 3,813,546 bytes (3.64 MiB) - budget 7 MB.

### Per asset

#### captain-0..4.webp

A master style sheet of all five original captains (lineup-v2: waist-up, facing right, 1990 box-art / late-80s sports-anime cel style, thick ink, two-tone shadows, halftone, warm key + cool rim light) was generated first; each captain was then redrawn on its own with the lineup as subject/style reference, transparent background. Captain 3 (Ipponzuri) needed three more passes because his arm was cut by the frame: v1/v2 rejected, an outpaint (v3) was used only as identity reference for the final compact pose (v4). Final picks: 0-v1, 1-v1, 2-v1, 3-v4, 4-v1.

- Prompts: `prompts/lineup-v2.txt, captain-N-v1.txt, captain-3-v2/v4.txt, captain-3-outpaint.txt`
- Post-processing: Alpha levels snapped (generated alpha tops out at 253-254), uniform scale 1024x1408 -> 800x1100 (same ratio); captain-1 moved down 17 px so every waist cut sits on the bottom edge. Lossy WebP q84, alpha q90.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| lineup-v2-sunburst.png | gpt-image-2.5-sunburst | generate | 3072x1280 | high | - | - | 35219b9c-620c-4f12-9d38-fb8ffd0344e1 |
| captain-0-v1-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-v2-sunburst.png | 70aa2075-f427-49b0-8d44-43a875f5759c |
| captain-1-v1-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-v2-sunburst.png | fb70fd5d-5846-4d00-8a9c-83709da1c459 |
| captain-2-v1-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-v2-sunburst.png | 2eb91b79-bb78-4856-8c44-d0cf5c933fd9 |
| captain-3-v1-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-v2-sunburst.png | 1fe3c7ec-bee5-4d56-b94f-772a4b5935ac |
| captain-3-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-v2-sunburst.png | 14ba92df-7b64-4a0f-9923-8f3c540d06b9 |
| captain-3-v3-outpaint-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | captain-3-canvas.png, captain-3-mask.png (mask) | a537ce8c-ec9d-45c3-98e0-3b345b7bf7ea |
| captain-3-v4-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-v2-sunburst.png, ref-captain-3.png | 7e2189af-487e-498f-bede-9615b0d045a0 |
| captain-4-v1-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-v2-sunburst.png | 944baa14-03c8-401e-b6a5-1d492c62c356 |

#### keyart.webp

Nekketsu captain (captain-0 used as subject reference, flattened on grey: work/ref-captain-0.png) in an overhead bicycle kick smashing a flaming ball, three teammates charging, floodlit stadium at dusk, speed lines, halftone. v2 had the wrong pose; v3 got the bicycle kick; v4 = v3 re-painted with layout fixes (hero >= 46% of the width, smaller teammates, calm left 40% and bottom 25%).

- Prompts: `prompts/keyart-v1..v4.txt`
- Post-processing: WebP q80, 1920x1088 as generated.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| keyart-v1-flare.png | gpt-image-2.5-flare | edit | 1920x1088 | medium | - | ref-captain-0.png | f3c97dec-8807-41bf-bd26-8fcf5de7add5 |
| keyart-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1920x1088 | high | - | ref-captain-0.png | 6656688f-5abd-4229-a447-ffe1bfe1666d |
| keyart-v3-sunburst.png | gpt-image-2.5-sunburst | edit | 1920x1088 | high | - | ref-captain-0.png | f3984eae-ae31-4afa-a5cb-834316eed1d6 |
| keyart-v4-sunburst.png | gpt-image-2.5-sunburst | edit | 1920x1088 | high | - | keyart-v3-sunburst.png, ref-captain-0.png | f209878b-4a94-4e1f-a797-24b989ce8ba8 |

#### logo.webp

Original title logo, text-only prompt: "NEKKETSU" / "SOCCER" in heavy slanted flame-chrome capitals with black + white outlines and a cobalt extrusion, "RECOMP" on a red ribbon, a red hanko stamp with 熱 over 血. Spelling checked visually letter by letter and with RapidOCR (RECOMP 0.985, 熱 0.87; 血 confirmed visually).

- Prompts: `prompts/logo-v1.txt`
- Post-processing: Trimmed to content, fitted into 1400x760 with 12 px margin, WebP q84/alpha q90.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| logo-v1-flare.png | gpt-image-2.5-flare | generate | 1792x976 | medium | transparent | - | 4b28aad0-b4f8-4eff-8f60-26d4a4d667b6 |
| logo-v1-sunburst.png | gpt-image-2.5-sunburst | generate | 1792x976 | high | transparent | - | 03721d4b-43e6-40d3-99ef-c40da2a06a87 |

#### crt-room.webp

1990 Japanese game room at night: wood-grain CRT centre-right with a flat solid-blue screen, the console and pads from this set (refs: work/ref-console.png, work/ref-controller.png) on the tatami, chabudai with cola bottles and chips, zabuton, shoji, posters of the captain-0 hero (ref: work/ref-captain-0.png) and a flaming ball, city-night window. A masked edit (work/crt-room-mask.png) replaced the contour-shaped bottles with generic straight bottles and cleaned the pennant; only those two boxes were composited back locally (tools/patch.py, feathered), so the rest - including the screen - is pixel-identical to v2.

- Prompts: `prompts/crt-room-v1.txt, crt-room-v2.txt, crt-room-v3-fix.txt`
- Post-processing: WebP q80. Screen rect measured on the final (see manifest.json).
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| crt-room-v1-flare.png | gpt-image-2.5-flare | generate | 1920x1088 | medium | - | - | 1585e1d1-4ddc-43fa-919b-522c5ef691ba |
| crt-room-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1920x1088 | high | - | ref-console.png, ref-controller.png, ref-captain-0.png | 03256126-2b0d-4c2c-a657-fe0229a647ab |
| crt-room-v3-fix-sunburst.png | gpt-image-2.5-sunburst | edit | 1920x1088 | high | - | crt-room-v2-sunburst.png, crt-room-mask.png (mask) | 0bf83a5a-0460-4097-8984-2e7c367e1f78 |

#### cartridge.webp

Original cartridge shape (chamfered top, grip ribs, side ridges, gold contacts) with a painted soccer-brawl label. The v2 label showed three-stripe sleeves, so the label area was re-painted with a mask (work/cartridge-mask.png) as the same brawl in plain kits (v3 attempt lost the brawl; v5 kept it). Only the label box was composited back onto v2, keeping v2's alpha.

- Prompts: `prompts/cartridge-v1.txt, cartridge-v2.txt, cartridge-v3-fix.txt, cartridge-v5-fix.txt`
- Post-processing: Fitted into 800x900, WebP q84/alpha q90.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| cartridge-v1-flare.png | gpt-image-2.5-flare | generate | 1024x1152 | medium | transparent | - | 3cd65ebf-c382-41ad-afef-6748dce140e6 |
| cartridge-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1152 | high | transparent | ref-cartridge-v1.png | 23dea7d9-7e40-4c09-a0db-457d277f9349 |
| cartridge-v3-fix-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1152 | high | transparent | cartridge-v2-sunburst.png, cartridge-mask.png (mask) | ae695948-fd9a-48dd-9dab-6a90de7c03ca |
| cartridge-v5-fix-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1152 | high | transparent | cartridge-v4-composite.png, ref-cartridge-v2.png, cartridge-mask.png (mask) | 514b64c0-5e2f-4403-b993-5c2cab9c6faf |

#### console.webp

Original ivory/cobalt wedge console with a top-loading slot and dust flap, front-left 3/4 view; the flare draft was the design reference for the sunburst re-render.

- Prompts: `prompts/console-v1.txt, console-v2.txt`
- Post-processing: Fitted into 1100x700, WebP q84/alpha q90.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| console-v1-flare.png | gpt-image-2.5-flare | generate | 1536x976 | medium | transparent | - | 9e3ae508-cd2c-42dd-8f60-b34f56a47036 |
| console-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1536x976 | high | transparent | console-v1-flare.png | b049187a-d645-4036-b692-526ca0deac4d |

#### controller.webp

Original top-down corded pad: rounded-trapezoid ivory body, cobalt face plate, red pinstripe, D-pad, two red buttons (right one higher), Select/Start pills. v1 was too close to a classic rectangular pad and was dropped.

- Prompts: `prompts/controller-v1.txt, controller-v2.txt`
- Post-processing: Fitted into 1300x800, WebP q84/alpha q90. Button centres measured on the final (see manifest.json).
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| controller-v1-flare.png | gpt-image-2.5-flare | generate | 1664x1024 | medium | transparent | - | 105b58fe-07ee-4d51-88c7-d5056e21863c |
| controller-v2-flare.png | gpt-image-2.5-flare | generate | 1664x1024 | medium | transparent | - | 9fc1c229-0918-4d27-a3da-05476deebf99 |
| controller-v2-sunburst.png | gpt-image-2.5-sunburst | generate | 1664x1024 | high | transparent | - | 48377ffe-34d7-4183-bb8b-01b3e20b4eca |

#### stadium-night.webp

From the players' tunnel into a floodlit night stadium, flag-waving crowd, scoreboard of lamp dots only. v2 was too photographic; v3 = v2 composition re-painted in the gouache/ink look of the CRT room (crt-room-v4-composite.png as style reference only).

- Prompts: `prompts/stadium-night-v1..v3.txt`
- Post-processing: WebP q80.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| stadium-night-v1-flare.png | gpt-image-2.5-flare | generate | 1920x1088 | medium | - | - | f0ea7838-8582-41e7-98a3-93498789653a |
| stadium-night-v2-sunburst.png | gpt-image-2.5-sunburst | generate | 1920x1088 | high | - | - | 1d696492-87e9-4d89-ac39-609ae4ebff29 |
| stadium-night-v3-sunburst.png | gpt-image-2.5-sunburst | edit | 1920x1088 | high | - | stadium-night-v2-sunburst.png, crt-room-v4-composite.png | 5f7d6b25-feeb-4dbd-8c5a-a6be49512b5e |

#### locker-room.webp

Locker room at dusk: blue lockers, bench with towels, plain boots and ball, chalkboard with X/O tactics (no words).

- Prompts: `prompts/locker-room-v1.txt, v2.txt`
- Post-processing: WebP q80.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| locker-room-v1-flare.png | gpt-image-2.5-flare | generate | 1920x1088 | medium | - | - | e27e7677-7b47-46b2-b88d-d200186bb788 |
| locker-room-v2-sunburst.png | gpt-image-2.5-sunburst | generate | 1920x1088 | high | - | - | 59ddb376-d032-49af-98a7-04de5ec0bf8b |

#### vs-burst.webp

Red vs cobalt halves, flames meet lightning in a white impact flash, radial speed lines, halftone, no text.

- Prompts: `prompts/vs-burst-v1.txt`
- Post-processing: WebP q80.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| vs-burst-v1-flare.png | gpt-image-2.5-flare | generate | 1920x1088 | medium | - | - | 4b01b2f5-f96f-4bcd-9d4c-390555561b91 |
| vs-burst-v1-sunburst.png | gpt-image-2.5-sunburst | generate | 1920x1088 | high | - | - | 5766466e-9379-448d-aec6-fa03d299040a |

#### referee.webp

Original referee (moustache, black shirt with white collar) blowing a whistle with his right arm raised. The first flare attempt (prompts/referee-v1.txt) was refused by the output safety filter as "self-harm" (a false positive; request af74c3e1-a401-43c1-a87a-ca4cdd4f1e10, no image produced); the reworded v2 draft served as design reference for the sunburst final.

- Prompts: `prompts/referee-v1..v3.txt`
- Post-processing: Scaled to 1000 px high and centre-cropped to 700 wide (legs cut at mid-thigh), WebP.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| referee-v2-flare.png | gpt-image-2.5-flare | generate | 1024x1456 | medium | transparent | - | 5fe0b554-2caf-4345-8793-e558663e37d9 |
| referee-v3-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1456 | high | transparent | ref-referee-v2.png | c79c36a4-5073-4acf-a874-5b507761c819 |

#### trophy.webp

Gold school trophy with ball finial, black two-tier base, blank plaque, red/white ribbons.

- Prompts: `prompts/trophy-v1.txt, trophy-v2.txt`
- Post-processing: Fitted into 700x900, WebP q84/alpha q90.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| trophy-v1-flare.png | gpt-image-2.5-flare | generate | 1024x1312 | medium | transparent | - | 1fc89349-dbbe-4cea-8595-36a185141dcd |
| trophy-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1312 | high | transparent | ref-trophy-v1.png | 0aa5dd09-74c3-4033-b3d3-1ac47ef5b805 |

#### crest-0..4.webp

Embroidered heater-shield patches: 熱 + flame, 福 on a treasure-ship sail, horned skull + 魔, 釣 + sea bream + hook, shuriken + crescent + 忍. Flare drafts fixed the layouts; sunburst re-rendered each with its draft as reference. Kanji verified visually stroke by stroke and with RapidOCR (熱 0.87, 忍 1.00; 釣 read as its simplified form 钓 0.97 by the Chinese OCR model; 福 and 魔 confirmed visually).

- Prompts: `prompts/crest-N-v1.txt (drafts), crest-N-v2.txt (finals)`
- Post-processing: Trimmed and fitted into 512x512 with 10 px margin, WebP q84/alpha q90.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| crest-0-v1-flare.png | gpt-image-2.5-flare | generate | 1024x1024 | medium | transparent | - | 93cc9b39-1450-4627-b0ec-a52d380deadd |
| crest-1-v1-flare.png | gpt-image-2.5-flare | generate | 1024x1024 | medium | transparent | - | cb27291f-4825-4f3a-a75f-5bd17fa362aa |
| crest-2-v1-flare.png | gpt-image-2.5-flare | generate | 1024x1024 | medium | transparent | - | 4cb47168-bb94-4b9f-8354-93f1e14fe3c0 |
| crest-3-v1-flare.png | gpt-image-2.5-flare | generate | 1024x1024 | medium | transparent | - | 9fe89b44-abab-4019-a283-6de0b7c88502 |
| crest-4-v1-flare.png | gpt-image-2.5-flare | generate | 1024x1024 | medium | transparent | - | 34c2502e-3e7c-4841-aaa8-5188836048b1 |
| crest-0-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1024 | high | transparent | ref-crest-0-v1.png | c395d83c-395f-45f8-a2bb-796ce4f496d3 |
| crest-1-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1024 | high | transparent | ref-crest-1-v1.png | 3b0befba-0e89-4c2f-a217-e69adef183b8 |
| crest-2-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1024 | high | transparent | ref-crest-2-v1.png | 392ba30e-5090-4c5e-b315-a18c0ff513b7 |
| crest-3-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1024 | high | transparent | ref-crest-3-v1.png | 79a49da3-0737-4329-8b32-ec581684ea59 |
| crest-4-v2-sunburst.png | gpt-image-2.5-sunburst | edit | 1024x1024 | high | transparent | ref-crest-4-v1.png | e0d0c3e5-8b5a-413d-bc31-f139d36ca966 |

#### pitch-0..5.webp

Top-down 16-bit-style ground textures without lines (grass stripes, dirt, sand ripples, rocky ground with trip-stones, concrete slabs, ice). The model's "pixel art" is not on a clean grid, so the sunburst textures were only used as source material for tools/pixelate.py.

- Prompts: `prompts/pitch-N-v1.txt`
- Post-processing: tools/pixelate.py: 8x8 block-median sampling to a 192x128 grid, k-means palette (14-16 colours, rocky 18 with line shadows), one orphan-pixel cleanup pass, halfway line + centre spot + part of the centre circle drawn pixel-exact in code (worn chalk pixels, 1-px drop shadow from the palette), x4 nearest-neighbour to 768x512, lossless WebP. Every 4x4 block verified uniform (manifest "crisp": true).
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| pitch-0-v1-flare.png | gpt-image-2.5-flare | generate | 1536x1024 | medium | - | - | 98999f6f-b120-42f8-af9a-fab662fd12af |
| pitch-1-v1-flare.png | gpt-image-2.5-flare | generate | 1536x1024 | medium | - | - | 23cadbc9-57c4-411b-ba37-2991755bb92e |
| pitch-2-v1-flare.png | gpt-image-2.5-flare | generate | 1536x1024 | medium | - | - | be892820-5238-43bf-a58f-fe8c6f5e4c9a |
| pitch-3-v1-flare.png | gpt-image-2.5-flare | generate | 1536x1024 | medium | - | - | 33e8567a-468c-4b85-bd9d-dfd70ee4bad5 |
| pitch-4-v1-flare.png | gpt-image-2.5-flare | generate | 1536x1024 | medium | - | - | 105490b1-9162-40ec-b5b0-55a6e52b0c70 |
| pitch-5-v1-flare.png | gpt-image-2.5-flare | generate | 1536x1024 | medium | - | - | 643121c0-51b2-4283-b3e4-2183c804efa7 |
| pitch-0-v1-sunburst.png | gpt-image-2.5-sunburst | generate | 1536x1024 | high | - | - | aa010291-893b-4c4e-a4bd-a5af1e193843 |
| pitch-1-v1-sunburst.png | gpt-image-2.5-sunburst | generate | 1536x1024 | high | - | - | dc05c393-9b1a-4db5-a34d-c7faf5400f71 |
| pitch-2-v1-sunburst.png | gpt-image-2.5-sunburst | generate | 1536x1024 | high | - | - | 974eacf2-0653-485a-afc5-c83c220651df |
| pitch-3-v1-sunburst.png | gpt-image-2.5-sunburst | generate | 1536x1024 | high | - | - | d9ff6e67-a926-4fe3-9f98-5feb68b5523f |
| pitch-4-v1-sunburst.png | gpt-image-2.5-sunburst | generate | 1536x1024 | high | - | - | 508580ac-c4b5-4f38-b88f-8bb676b9d755 |
| pitch-5-v1-sunburst.png | gpt-image-2.5-sunburst | generate | 1536x1024 | high | - | - | 57ebcdef-3595-4392-b631-51838635f252 |

### Other calls (explorations not in any final)

| output | model | mode | size | quality | background | request id |
|---|---|---|---|---|---|---|
| alpha-test-flare.png | gpt-image-2.5-flare | generate | 1024x1536 | medium | transparent | 20985973-85fd-488d-ab92-7c3b500fc3d0 |
| lineup-v1-flare.png | gpt-image-2.5-flare | generate | 3072x1280 | medium | - | 350be426-7cae-4828-92db-77778450c5b8 |
| (none - refused) | gpt-image-2.5-flare | generate | 1024x1456 | medium | transparent | af74c3e1-a401-43c1-a87a-ca4cdd4f1e10 (referee-v1, output moderation false positive) |

### Known limits

- The logo text and all five crest kanji came out exactly right; nothing had to be typeset by hand.
- Captain portraits fill their canvas: elbows of captains 0, 2 and 3 graze the right edge for a few pixels and every waist cut lies on the bottom edge - place them in a frame or anchor them to the bottom.
- `crt-room.webp` screen: the blue area is a rounded rectangle with slightly bulging CRT sides; use the `inner` rect as the safe drawing area and the outer rect + radius to cover the glass completely.

### v2.1 — Super-deformed early-90s box-art refresh

On 2026-12-11, eight character/hero assets (`captain-0..4.webp`, `keyart.webp`, `referee.webp`, `cartridge.webp`) were regenerated into a cohesive early-1990s Japanese Famicom sports-manga super-deformed (SD / chibi, ~2.5-head-tall) box-art illustration style with bold hand-inked outlines, Copic marker + smooth airbrush shading, specular highlights, and subtle halftone accents. The other 19 launcher images were kept unchanged; total size of all 27 WebPs dropped to 3,717,126 bytes (3.54 MiB).

- Model & settings: Azure OpenAI `gpt-image-2.5-sunburst`, quality `high`, PNG output (`background=transparent` for `captain-0..4`, `referee`, `cartridge`), via `azure_imagegen.py` against `https://baladia-test-ai-resource.services.ai.azure.com/openai/v1`.
- Originality & inputs: **zero external, internet, or copyrighted images were used as inputs**. The master 5-captain lineup (`lineup-sd-v1.png`) was generated text-only with 100% original designs (no flat-top pompadour, no knee bandage, no real console/brand logos or existing characters); every subsequent `edit` call referenced only newly generated images from this same v2.1 run.
- Post-processing (Pillow/NumPy): transparent assets had alpha snapped (`>245 -> 255`, `<12 -> 0`, zeroed RGB on transparent pixels) and were saved as WebP `q84` / `alpha_q90` (`captain-0..4` scaled `1024x1408 -> 800x1100` bottom-anchored; `referee` scaled uniformly `1024x1536 -> 667x1000` and horizontally centered in `700x1000` bottom-anchored; `cartridge` scaled `1024x1152 -> 800x900`). `keyart.webp` was saved opaque at `1920x1088` WebP `q82`.
- Calls (in order):

| output | model | mode | size | quality | background | inputs | request id |
|---|---|---|---|---|---|---|---|
| lineup-sd-v1.png | gpt-image-2.5-sunburst | generate | 3072x1280 | high | - | - | 884202c4-4966-4c8a-afa0-4825dd8e9cf1 |
| captain-0-sd-v1.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-sd-v1.png | ab1427d0-664f-4782-a601-ff3bf7ee7d26 |
| captain-1-sd-v1.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-sd-v1.png | 885ca89f-f6b1-47ad-9bf0-9131ade54208 |
| captain-2-sd-v1.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-sd-v1.png | 94740c16-ea5e-4aca-966c-afaacdf393a6 |
| captain-3-sd-v1.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-sd-v1.png | 3170cee8-24e1-499d-8f81-6c7731a0ac2a |
| captain-4-sd-v1.png | gpt-image-2.5-sunburst | edit | 1024x1408 | high | transparent | lineup-sd-v1.png | c4187bd4-e228-497f-823f-5a0c2409653f |
| referee-sd-v1.png | gpt-image-2.5-sunburst | edit | 1024x1536 | high | transparent | lineup-sd-v1.png | f6b86f31-ac0f-4398-ab46-31052cb7daf3 |
| keyart-sd-v1.png | gpt-image-2.5-sunburst | edit | 1920x1088 | high | - | ref-sd-captain-0.png | a0bd471e-5394-4691-a2dd-090316b4eef0 |
| cartridge-sd-v1.png | gpt-image-2.5-sunburst | edit | 1024x1152 | high | transparent | keyart-sd-v1.png | 03b7e2a2-3523-4593-96fd-1ce809d44658 |

### Print-style captain and title refresh

On 2026-12-11, OpenAI image generation redrew `captain-0.webp` using the v2.1 launcher captain as the character reference and the three covers in `launcher/image-refreances/` as print and palette references. The new portrait then served as the character reference for `keyart.webp`. The lobby seat panel and VS screen share the transparent 800x1100 portrait. The opaque 1920x1088 title illustration keeps the volley on the right, with margins for parallax and clear space for the live logo and menu. The other 25 images are unchanged from v2.1.

### Current cover and team portraits

The v0.09.3 portraits follow the five schools in kickoff order. Nekketsu wears white with blue trim and keeps his swept forelock without a headband. Shichifuku has a shaved head and a green outfield kit. Shiguma has a black pompadour and his original purple stripes. Ipponzuri wears red and retains his white headband. Hattori wears purple and makes a ninja hand sign below his red scarf. The original references in `launcher/image-refreances/` remain unchanged.

The v0.09.3 cover came from the author's `title.jpg`, scaled to 1920×1080 with four edge rows repeated above and below. Two masked edits restored the hairline and the sky behind the ear, then changed the shirt and shorts. This cover and the Nekketsu portrait served as references for the v0.09.4 illustration.

The supplied portraits are the identity references. Each 1280×1760 cutout is framed and reduced to 800×1100 at WebP quality 90. The lobby, matchup and results screens share these portraits. Run `node tools/pack-hud.mjs` with FFmpeg available to refresh the in-match portraits in `media/hud/teams.bin` before building the web and Windows engines.

These edits used Azure `gpt-image-2.5-sunburst` at high quality. Prompts, masks, source renders and request metadata are in `media/captain/`. Only the finished WebPs and packed match graphics ship.

| Edit | Prompt | Request ID |
| --- | --- | --- |
| Portrait and stance | `captain-0-v2.txt` | `2928e3c5-dc83-4fee-a02a-962588d2c39c` |
| Portrait hairline | `bare-hair.txt` | `e7ebe9dc-ca28-403e-9e06-5a9f9b361ee8` |
| Cover hairline and sky | `cover.txt` | `6bfcd452-8085-4429-b68f-71e03094c33c` |
| Nekketsu white kit | `kits/captain-0.txt` | `a475aaf9-91a1-4ec3-944a-bc3265eb57ef` |
| Shichifuku outfield player | `kits/captain-1.txt` | `72b8c28c-25c3-4e67-b5af-9080e3cbf420` |
| Shiguma pompadour | `kits/captain-2.txt` | `92786270-1303-4f12-9b39-21ddaa612ce2` |
| Ipponzuri red kit | `kits/captain-3.txt` | `d927bd19-0bea-4929-be99-182c96ebd998` |
| Hattori pose and purple kit | `kits/captain-4.txt` | `14b9da01-3fb4-4a7b-b601-9d3bc13df958` |
| Cover kit | `kits/cover.txt` | `4b5df528-3280-4227-a46b-36ebab89793f` |

### Cover, school crests and trophy in v0.09.4

The review of all 29 launcher images led to nine replacement WebPs. The new cover matches the captain's inkwork, blue trim and uncovered hairline. The cover appears on the title screen, the insertable cartridge, both cartridges on the table, the room poster and the pennant. The room and cartridge retain their alpha channels and use WebP quality 91. The new trophy and five crests use the same ink shading and gold highlights. The school characters in kickoff order are 熱, 福, 魔, 釣 and 忍.

`media/captain/print/` holds the 1920×1088 cover, 1008×1296 trophy and five 1024×1024 crests. Each PNG has an adjacent JSON record with the prompt, references, settings, checksum and Azure request ID for `gpt-image-2.5-sunburst` at high quality. The existing five portraits also serve as the references for the [counter scenes](../media/counter/README.md).

The earlier illustrations used the three cover references for their inkwork and palette and the launcher's existing designs for team identities and hardware. The six field thumbnails retain the 192×128 pixel grid, integer scaling and lossless encoding. `app/ui/assets/img/manifest.json` records final sizes, alpha coverage, CRT glass bounds, console slot and gamepad button positions.

### Guardian shields in v0.09.5

The five [school guardians](../media/counter/README.md) appear on the team picker, matchup and result screens and on the live scoreboard. Their shields replace the five v0.09.4 crests. Each keeps its school's kanji and uses the same creature as the counter scene. The new art used Azure `gpt-image-2.5-sunburst` at high quality. The original 1024 × 1024 transparent shields, prompts, reference paths and request records are under `media/counter/guardians/`. The launcher uses 512 × 512 WebPs encoded at quality 92.

## Launcher audio - provenance

All music and sound effects for `launcher/app/ui/assets/audio/` were generated for this project with ElevenLabs (account tier "pro") on 2026-12-10 and edited with ffmpeg 8.1 (gyan.dev full build, libopus) and Python (numpy/scipy/librosa). The API key was read from `ELEVENLABS_API_KEY` and never written to any file.

### Models and settings

- Music: `POST https://api.elevenlabs.io/v1/music?output_format=auto` (returns MP3 48 kHz 192 kb/s), `model_id: music_v2_5`. Prompt mode with `force_instrumental: true` and `music_length_ms`, or a `composition_plan` (chunks with bar-aligned `duration_ms`; seeds 1990-2003) - see the request bodies below and `specs/*.json`. The response header `song-id` is the song ID; `x-trace-id` is the request ID (no `request-id` header is returned).
- Sound effects: `POST https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128`, `model_id: eleven_text_to_sound_v3` for every effect (v3 accepted every request; nothing was rejected). `x-trace-id` is the request ID, `character-cost` the cost.
- Loops: the music models hold the tempo exactly (onset-envelope cross-correlation between repeats: 0.00 ms drift), so loop points are exact bar lines. The decoded MP3s start ~22 ms before the first downbeat (encoder delay), so every music take is trimmed by 18 ms and the loop points are multiples of the bar length. The last 15 ms before loopEnd are crossfaded (equal power) with the 15 ms before loopStart, so a sample-accurate loop of [loopStart, loopEnd) is seamless.
- Loudness: music -16.0 LUFS integrated by a static gain only (no compressor/limiter, so the seam stays seamless; true peak <= -1.8 dBTP). SFX: 30 Hz high-pass (200 Hz for go), silence trimmed (40 dB below the peak at the start, 50 dB at the end), 2 ms fade-in, short fade-out, static gain to -3 dBFS true peak (4x oversampled); cartridge and power-on have their opening transient limited (6 / 12 dB) first so the body is audible. Suggested volumes come from each file's maximum momentary loudness against per-sound targets.
- Encoding: Ogg Opus 48 kHz stereo, VBR, `-application audio -compression_level 10`; music 96 kb/s, sfx 64 kb/s. Decoded lengths equal the edited WAVs sample for sample (ffprobe prints +6.5 ms: Opus pre-skip).

### Finals

| file | source take | request id (x-trace-id) | song-id | duration s | loop s | size | volume |
|---|---|---|---|---|---|---|---|
| title.ogg | title-d | 826a535b1d5321a917bd618e990caef6 | tjd0gCxARznZyP3NBJmX | 102.400 | 12.8-102.4 | 1248.1 KiB | 0.7 |
| lobby.ogg | lobby-c | 1482207d02d2cd1e60efbadc7c1a3770 | OHVKuy5GQ6dlOW9ufFWv | 94.286 | 4.285708-94.285708 | 1298.0 KiB | 0.6 |
| menu.ogg | menu-b-glue | c60b0430a45c06686d4260be72e92ec1 | PNyjwgUEgbxIr2jJyBYU | 70.000 | 10.0-70.0 | 922.9 KiB | 0.55 |
| kickoff.ogg | kickoff-c | c96bdb312c7a48f243f5cb00efe1fda7 | rHi652bDfO0B1mEizn6Q | 7.000 | - | 87.7 KiB | 0.8 |
| fulltime.ogg | fulltime-c | 689ba533116b597221afda9d61f63b0f | GIMKo5tXpLOt9zi8mKtn | 8.000 | - | 100.4 KiB | 0.8 |
| ui-move.ogg | sfx-ui-move-a | d3b38e6865dce2169e1341bab163066e | - | 0.099 | - | 1.7 KiB | 0.58 |
| ui-select.ogg | sfx-ui-select-a | 87437b1d5e8a7c1d236e3e3367376a9f | - | 0.320 | - | 4.1 KiB | 0.31 |
| ui-back.ogg | sfx-ui-back-d | db2115b14d2ba26609db436433a44971 | - | 0.226 | - | 2.6 KiB | 0.28 |
| ui-error.ogg | sfx-ui-error-b | 84402a01a0eefd6d107cafd7ba9061b3 | - | 0.250 | - | 2.4 KiB | 0.43 |
| ui-toggle.ogg | sfx-ui-toggle-a | d307d882c5ea891646ace03ecc0868d2 | - | 0.130 | - | 1.8 KiB | 0.5 |
| chat-pop.ogg | sfx-chat-pop-a | af5dd8722d229e48c34ec255081af560 | - | 0.267 | - | 3.3 KiB | 0.49 |
| copy.ogg | sfx-copy-a | bbd0eaca20a1c42222e28bfdfd251625 | - | 0.406 | - | 5.0 KiB | 0.2 |
| join.ogg | sfx-join-a | 9b64c317dc8331169d05bea72972e506 | - | 0.603 | - | 7.3 KiB | 0.36 |
| leave.ogg | sfx-leave-a | 7233cb1d4048f84b25b8eb2a183fe085 | - | 0.381 | - | 4.0 KiB | 0.29 |
| ready.ogg | sfx-ready-b | ba0ca5808a9437d98aa87d0f8dfcfebe | - | 0.543 | - | 6.5 KiB | 0.36 |
| unready.ogg | sfx-unready-a | 360b2bffdc00a354186a01c76805e47c | - | 0.127 | - | 1.5 KiB | 0.44 |
| count.ogg | sfx-count-a | 7eb752cac40d7f93d4492a5401619f4e | - | 0.108 | - | 1.7 KiB | 0.91 |
| go.ogg | sfx-go-a | 7d96e86e8f78be0fb1d5ba994bcc67d6 | - | 0.800 | - | 9.6 KiB | 0.35 |
| whistle.ogg | sfx-whistle-b | 804d1ba8559d0c0867f8e42e0077e6dd | - | 1.028 | - | 9.9 KiB | 0.33 |
| whistle-fulltime.ogg | sfx-whistle-fulltime-a | 55736609cb2a797cd702c49a04f2f920 | - | 2.610 | - | 24.6 KiB | 0.3 |
| crowd-roar.ogg | sfx-crowd-roar-a | 2f885ed811ae36ad9273cda18c1740ae | - | 4.470 | - | 33.4 KiB | 0.43 |
| crowd-loop.ogg | sfx-crowd-loop-a | 344694dab30018404bf24d26418c5de8 | - | 20.000 | 0.0-20.0 | 143.9 KiB | 0.16 |
| cartridge.ogg | sfx-cartridge-a | 84009e16c81849e7149e46a08512c27b | - | 1.010 | - | 9.0 KiB | 1.0 |
| power-on.ogg | sfx-power-on-a | 56704bd88e18cb1d1c5f210b9ba5f232 | - | 2.388 | - | 18.8 KiB | 1.0 |
| vs-slam.ogg | sfx-vs-slam-a | c034960bf94cb628cf65c8248ce51d3a | - | 1.210 | - | 8.7 KiB | 0.93 |

Total: 3.86 MiB (budget 7 MB).

### Prompts of the finals

#### title.ogg <- title-d

music_v2_5, prompt mode, music_length_ms=102400, force_instrumental=true:

> 8-bit chiptune title-screen theme for a hot-blooded 1990 high-school soccer video game, played entirely on an authentic late-1980s home-console sound chip: a loud square-wave lead melody with vibrato, a second square-wave channel playing harmony and fast arpeggios, a triangle-wave bass bouncing in octaves, and noise-channel percussion (short hissy snares and hi-hat ticks, no deep kick drum). 150 BPM, D major, heroic and triumphant, sunny Saturday-morning energy. Structure: a 4-bar snare-roll intro, a catchy heroic main theme, a contrasting second theme with call-and-response, a short half-time bridge, then the main theme returns at full power and leads straight back into the start of the main theme. Melody-driven and memorable, clean and bright, instrumental, no fade out. Not EDM, no modern dance drums, no sub bass.

#### lobby.ogg <- lobby-c

music_v2_5, prompt mode, music_length_ms=98571, force_instrumental=true:

> 8-bit chiptune groove for the locker room of a 1990 high-school soccer team before the big match, played entirely on an authentic late-1980s console sound chip: a funky syncopated triangle-wave bassline with octave jumps, a cool laid-back square-wave lead melody, short square-wave chord stabs on the offbeats, and noise-channel drums (short hissy snare, ticking 16th-note hi-hats, small clicky kick). 112 BPM, A minor, cool, confident and a little mischievous. Structure: a 2-bar bass-and-drums intro, groove A, groove B with call-and-response, a breakdown with just bass and drums, then groove A returns and leads straight back into the start of groove A. Instrumental, clean and punchy, no fade out. Not EDM, no modern dance drums, no sub bass.

#### menu.ogg <- menu-b-glue

music_v2_5, composition plan:

```json
{
 "chunks": [
  {
   "song_id": "11aPbU420QTDtjfl77hf",
   "range": {
    "start_ms": 0,
    "end_ms": 65000
   }
  },
  {
   "text": "[Transition]",
   "duration_ms": 5000,
   "positive_styles": [
    "8-bit chiptune on an authentic late-1980s console sound chip",
    "gentle arpeggiated square-wave chords",
    "soft round triangle-wave bass",
    "96 BPM",
    "two bars on a Cmaj7 chord",
    "smooth transition back to the opening",
    "the noise-channel hi-hats drop out",
    "the texture thins back to the gentle opening arpeggios"
   ],
   "negative_styles": [
    "vocals",
    "fade out",
    "ending",
    "final chord",
    "silence",
    "EDM",
    "heavy drums",
    "ritardando"
   ],
   "context_adherence": "high"
  },
  {
   "song_id": "11aPbU420QTDtjfl77hf",
   "range": {
    "start_ms": 10000,
    "end_ms": 20000
   }
  }
 ]
}
```

Source song menu-b (song-id 11aPbU420QTDtjfl77hf), prompt mode, music_length_ms=75000, force_instrumental=true, store_for_inpainting=true:

> 8-bit chiptune options-menu music for a 1990 home-console soccer game, played entirely on an authentic late-1980s console sound chip: gentle arpeggiated square-wave chords, a soft sweet square-wave melody with light vibrato, a round triangle-wave bass and light noise-channel hi-hat ticks. 96 BPM, F major, calm, cozy and a little wistful, like a lazy Saturday afternoon in 1990. A warm nostalgic chord progression with major-seventh colour (Fmaj7, Em7, Dm7, Gm7, C7). Structure: a two-bar arpeggio intro, theme A, theme B, then theme A again leading straight back to the start of theme A. Clean, bright and soft, instrumental, no fade out. Not EDM, no heavy drums, no sub bass.

#### kickoff.ogg <- kickoff-c

music_v2_5, prompt mode, music_length_ms=6400, force_instrumental=true:

> 8-bit chiptune kickoff fanfare for a 1990 high-school soccer video game, played entirely on an authentic late-1980s console sound chip: two square-wave leads in harmony, triangle-wave bass and white-noise drums. 150 BPM, D major, hot-blooded and heroic. Bars 1 and 2: a bold rising trumpet-like fanfare call on the square waves over a driving triangle bass. Bar 3: a quick noise snare roll building up. Bar 4: one big final unison hit of the whole band on the downbeat, which rings out briefly and decays to silence. About 6 seconds, instrumental, no fade out, not EDM.

#### fulltime.ogg <- fulltime-c

music_v2_5, prompt mode, music_length_ms=7500, force_instrumental=true:

> 8-bit chiptune victory jingle for the end of a match in a 1990 high-school soccer video game, played entirely on an authentic late-1980s console sound chip: two square-wave leads in harmony, triangle-wave bass and white-noise drums. 140 BPM, C major, triumphant and joyful. A bright, memorable celebratory melody that climbs over four bars with a bouncy triangle bass and a snare fill, then a final major chord hit that rings out and decays naturally to silence over about one second. About 7 seconds in total, instrumental, not EDM.

#### Sound effects (eleven_text_to_sound_v3)

| file | take | duration_seconds | prompt_influence | loop | text |
|---|---|---|---|---|---|
| ui-move.ogg | sfx-ui-move-a | 0.5 | 0.7 | false | A single tiny menu-cursor blip: one very short, soft, high square-wave tick, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| ui-select.ogg | sfx-ui-select-a | 0.6 | 0.7 | false | A menu confirm sound: two very quick rising square-wave notes, a bright cheerful "bling", from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| ui-back.ogg | sfx-ui-back-d | 0.5 | 0.8 | false | A short "back" blip for a retro game menu: one quick square-wave note that slides down in pitch, a soft descending "bwoop", under a quarter of a second, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| ui-error.ogg | sfx-ui-error-b | 0.5 | 0.8 | false | An 8-bit game console "error" sound: two short low square-wave buzz tones in quick succession, the second slightly lower, gritty but clean tones, no noise hiss, completely dry, no music. |
| ui-toggle.ogg | sfx-ui-toggle-a | 0.5 | 0.7 | false | A switch toggle sound: one crisp short square-wave click-blip with a tiny upward pitch jump, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| chat-pop.ogg | sfx-chat-pop-a | 0.5 | 0.7 | false | A chat message arrives: one short bubbly rising "bloop" pop, friendly and light, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| copy.ogg | sfx-copy-a | 0.6 | 0.7 | false | A "copied" confirmation: a quick sparkly three-note rising arpeggio, tiny and light, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| join.ogg | sfx-join-a | 0.9 | 0.7 | false | A "player joined" jingle: a cheerful rising three-note arpeggio with a short triangle-wave bass note under it, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| leave.ogg | sfx-leave-a | 0.9 | 0.7 | false | A "player left" sound: a descending three-note arpeggio, a little sad, short, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| ready.ogg | sfx-ready-b | 0.6 | 0.8 | false | A bright "ready!" confirmation jingle: two quick rising square-wave notes, the second one a fifth higher and held a little longer, cheerful and punchy, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| unready.ogg | sfx-unready-a | 0.6 | 0.7 | false | A "not ready" cancel: a short muted two-note blip stepping down, soft, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| count.ogg | sfx-count-a | 0.5 | 0.8 | false | One countdown beep: a single clean square-wave beep at a mid-high pitch, a fifth of a second long, like a race-start countdown, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| go.ogg | sfx-go-a | 0.8 | 0.8 | false | The final "GO" start beep: one long bright square-wave beep an octave higher than a countdown beep, held for about half a second, with a short white-noise burst at its start, from a late-1980s 8-bit game console sound chip, square-wave tone, completely dry, no reverb, no music. |
| whistle.ogg | sfx-whistle-b | 1.2 | 0.7 | false | A soccer referee blows one single blast on a metal pea whistle: one sharp, loud, trilling blast about 0.7 seconds long and then silence, outdoors on a grass pitch, close-up, no crowd, no voices. |
| whistle-fulltime.ogg | sfx-whistle-fulltime-a | 3.0 | 0.6 | false | A soccer referee blows the full-time whistle on a metal pea whistle: exactly three blasts, two short sharp blasts and then one long final blast, outdoors on a grass pitch, close-up, no crowd, no voices. |
| crowd-roar.ogg | sfx-crowd-roar-a | 4.5 | 0.5 | false | A packed stadium crowd erupts into a huge cheering roar after a goal, with whistles and clapping, the roar peaks and then starts to settle, outdoor evening stadium. No announcer, no music, no referee whistle. |
| crowd-loop.ogg | sfx-crowd-loop-a | 20.0 | 0.4 | true | Continuous ambience of a big stadium crowd during a soccer match: steady murmuring and cheering, rhythmic clapping, distant drums and wordless chanting, outdoor evening stadium, even level throughout. No announcer, no music, no referee whistle. |
| cartridge.ogg | sfx-cartridge-a | 1.2 | 0.6 | false | A chunky plastic video game cartridge is pushed firmly down into the top slot of a home game console: a short plastic slide and scrape, then one solid click-clunk as it seats. Close-up, small quiet room, no music. |
| power-on.ogg | sfx-power-on-a | 2.5 | 0.6 | false | An old 1980s CRT television is switched on: first a mechanical power-switch thunk, then the rising high-pitched whine of the picture tube and a short burst of crackling static that fades out. Close-up in a small quiet room, no music, no voices. |
| vs-slam.ogg | sfx-vs-slam-a | 1.6 | 0.6 | false | A dramatic arcade "versus" screen slam: a fast whoosh, then one huge punchy impact boom with a metallic crash and a short deep rumble tail. Energetic, no voice, no music. |

### All takes

| take | model | x-trace-id | song-id | raw s | note |
|---|---|---|---|---|---|
| fulltime-a | music_v2_5 | 71ca591cec224ad9866610ec9d6172bb | 9tqD0FgXSQM4Q7EmUlZB | 10.03 | rejected: repetitive vamp, 10 s |
| fulltime-b | music_v2_5 | a2b0476a84106c0d4407e5836b313921 | e7AzWYSmlab7xFtFCjmT | 7.51 | rejected: the final chord is cut off by the end of the file |
| fulltime-c | music_v2_5 | 689ba533116b597221afda9d61f63b0f | GIMKo5tXpLOt9zi8mKtn | 9.50 | SELECTED -> fulltime.ogg (C-F-Am-G-C, drum fill, final chord rings out) |
| fulltime-d | music_v2_5 | f0ed8357aa29aba640f313161415ec0a | 01IneWtGz5gh7rnYKaWz | 7.51 | rejected: abrupt ending, flatter |
| kickoff-a | music_v2_5 | 67155f93c40ea7e133ec259101f35a67 | AMtYrDpFqXvm6TZLFmCW | 6.50 | rejected: one repeated note under a snare roll, hit at 3.3 s - not much of a fanfare |
| kickoff-b | music_v2_5 | ac8c4a44c96d669c63159a94f92a18cf | O6BR4e266iFKNLOHa6ue | 9.02 | rejected: steady groove with a weak ending, 9 s |
| kickoff-c | music_v2_5 | c96bdb312c7a48f243f5cb00efe1fda7 | rHi652bDfO0B1mEizn6Q | 7.82 | SELECTED -> kickoff.ogg (Dm-C-Bb-A descending build, one big D-major hit on bar 5) |
| kickoff-d | music_v2_5 | def62f74aff02fe6197dfba8a9e6ce20 | vdLl1bVgbbPXTNbmyf6n | 6.62 | rejected: dense, noisy texture, melody unclear |
| lobby-a | music_v2_5 | ade83b974c0f57a11723753f97a037ca | O9T9wgvsvYKWiK3yy1ei | 98.66 | rejected: listener: "late 2000s EDM ... deep, punchy electronic kick" |
| lobby-b | music_v2_5 | a4f558e6ed06e5fa92af9bcc70288b28 | RoiCPtshiataYnlYui2k | 98.66 | rejected: retro and usable, but its form never returns to the opening groove (weaker loop) |
| lobby-c | music_v2_5 | 1482207d02d2cd1e60efbadc7c1a3770 | OHVKuy5GQ6dlOW9ufFWv | 98.59 | SELECTED -> lobby.ogg (one-chord A funk groove, A-B-A form; the A groove returns, so bars 2-44 loop naturally) |
| menu-a | music_v2_5 | 43a6cd931ef7033a759f904cded35852 | gu0N4AdAmjAOa2vzvobP | 75.02 | rejected (fallback): retro and calm but a plain C/F triad vamp |
| menu-b | music_v2_5 | 364d18cc60445c2b364e0e9b1516f3a9 | 11aPbU420QTDtjfl77hf | 75.02 | source of menu.ogg (Fmaj7/Cmaj7 arpeggios, A-B-C build with no return); stored for inpainting |
| menu-b-glue | music_v2_5 | c60b0430a45c06686d4260be72e92ec1 | PNyjwgUEgbxIr2jJyBYU | 80.04 | SELECTED -> menu.ogg: inpainting plan = menu-b 0-65 s + 5 s generated transition + menu-b 10-20 s; the transition thins the full texture back to the opening arpeggios, so 10 s -> 70 s loops (out[70..] vs out[10..] differ by ~1.1 dB log-mel, less than two bars of the same section) |
| sfx-cartridge-a | eleven_text_to_sound_v3 | 84009e16c81849e7149e46a08512c27b | - | 1.20 | SELECTED |
| sfx-chat-pop-a | eleven_text_to_sound_v3 | af5dd8722d229e48c34ec255081af560 | - | 0.48 | SELECTED |
| sfx-copy-a | eleven_text_to_sound_v3 | bbd0eaca20a1c42222e28bfdfd251625 | - | 0.60 | SELECTED |
| sfx-count-a | eleven_text_to_sound_v3 | 7eb752cac40d7f93d4492a5401619f4e | - | 0.48 | SELECTED -> count.ogg (C6 ~1046 Hz) |
| sfx-count-b | eleven_text_to_sound_v3 | 8dd4cb8bd956da715627ee6f610e9f2f | - | 0.48 | rejected: low 263 Hz boop |
| sfx-crowd-loop-a | eleven_text_to_sound_v3 | 344694dab30018404bf24d26418c5de8 | - | 20.00 | SELECTED |
| sfx-crowd-roar-a | eleven_text_to_sound_v3 | 2f885ed811ae36ad9273cda18c1740ae | - | 4.48 | SELECTED -> crowd-roar.ogg (peaks after 0.5 s, settles to -43 dB) |
| sfx-crowd-roar-b | eleven_text_to_sound_v3 | dbfcd802b799f04eac8beb1b97192f31 | - | 5.00 | rejected: same shape, flatter |
| sfx-go-a | eleven_text_to_sound_v3 | 7d96e86e8f78be0fb1d5ba994bcc67d6 | - | 0.80 | SELECTED -> go.ogg (E6 ~1318 Hz, above the count beep; rumble removed with a 200 Hz high-pass, faded) |
| sfx-go-b | eleven_text_to_sound_v3 | 2c589c480a8d216100a386265cef0929 | - | 0.80 | rejected: 524 Hz, below the count beep |
| sfx-go-c | eleven_text_to_sound_v3 | de3e39bc4e1071da59d5a4e635015aa7 | - | 0.68 | rejected: 440 Hz, below the count beep |
| sfx-go-d | eleven_text_to_sound_v3 | 7fabe581408b0f590840f2f26c7eb90a | - | 0.68 | rejected: 440 Hz, below the count beep |
| sfx-join-a | eleven_text_to_sound_v3 | 9b64c317dc8331169d05bea72972e506 | - | 0.88 | SELECTED |
| sfx-leave-a | eleven_text_to_sound_v3 | 7233cb1d4048f84b25b8eb2a183fe085 | - | 0.88 | SELECTED |
| sfx-power-on-a | eleven_text_to_sound_v3 | 56704bd88e18cb1d1c5f210b9ba5f232 | - | 2.48 | SELECTED -> power-on.ogg (thunk, rising whine, static; transient limited 12 dB so the whine is audible) |
| sfx-power-on-b | eleven_text_to_sound_v3 | 4abf11452feb00f6a5c95ec7449b0076 | - | 2.48 | rejected: listener heard only a click and a thunk |
| sfx-ready-a | eleven_text_to_sound_v3 | 9eaab16567b9e3affdea209e70b00b5a | - | 0.80 | rejected: one low blip, not a rising figure |
| sfx-ready-b | eleven_text_to_sound_v3 | ba0ca5808a9437d98aa87d0f8dfcfebe | - | 0.60 | SELECTED -> ready.ogg (rising ~660 Hz -> ~1 kHz) |
| sfx-ui-back-a | eleven_text_to_sound_v3 | 39aa49703955ea98567be7cd4a185463 | - | 0.48 | rejected: single flat tone, very quiet |
| sfx-ui-back-b | eleven_text_to_sound_v3 | 921a997b36b84d5ce0da7c67554a3dd3 | - | 0.48 | rejected: single flat tone, 0.28 s |
| sfx-ui-back-c | eleven_text_to_sound_v3 | 2a4eedb35397948f0c2c6ebf48cd698c | - | 0.48 | rejected: flat tone with a stutter |
| sfx-ui-back-d | eleven_text_to_sound_v3 | db2115b14d2ba26609db436433a44971 | - | 0.48 | SELECTED -> ui-back.ogg (v3 did not render a falling two-note figure in 4 takes; a short low blip below ui-move/ui-select reads as "back") |
| sfx-ui-error-a | eleven_text_to_sound_v3 | 7f0d4e9e40738e313c125459da1aabdc | - | 0.60 | rejected: one continuous broadband noise buzz |
| sfx-ui-error-b | eleven_text_to_sound_v3 | 84402a01a0eefd6d107cafd7ba9061b3 | - | 0.48 | SELECTED -> ui-error.ogg (two short buzzes) |
| sfx-ui-move-a | eleven_text_to_sound_v3 | d3b38e6865dce2169e1341bab163066e | - | 0.48 | SELECTED |
| sfx-ui-select-a | eleven_text_to_sound_v3 | 87437b1d5e8a7c1d236e3e3367376a9f | - | 0.60 | SELECTED |
| sfx-ui-toggle-a | eleven_text_to_sound_v3 | d307d882c5ea891646ace03ecc0868d2 | - | 0.48 | SELECTED |
| sfx-unready-a | eleven_text_to_sound_v3 | 360b2bffdc00a354186a01c76805e47c | - | 0.60 | SELECTED -> unready.ogg (short muted ~440 Hz blip, below ready) |
| sfx-unready-b | eleven_text_to_sound_v3 | 0f16655f9ec48b661a2363e7cb9b2e94 | - | 0.48 | rejected: 786 Hz, higher than ready starts |
| sfx-unready-c | eleven_text_to_sound_v3 | 78520621c4e62af79305eb385df54e27 | - | 0.48 | rejected: low flat blip, too close to ui-back |
| sfx-unready-d | eleven_text_to_sound_v3 | 229b06b2db9fc075e569682ac9a7dbd7 | - | 0.48 | rejected: low flat blip, too close to ui-back |
| sfx-vs-slam-a | eleven_text_to_sound_v3 | c034960bf94cb628cf65c8248ce51d3a | - | 1.60 | SELECTED |
| sfx-whistle-a | eleven_text_to_sound_v3 | f235dcc6b70e71d2fea7dfc152d3ed9c | - | 1.20 | rejected: a short blast then a long one (two blasts) |
| sfx-whistle-b | eleven_text_to_sound_v3 | 804d1ba8559d0c0867f8e42e0077e6dd | - | 1.20 | SELECTED -> whistle.ogg (one ~0.8 s blast) |
| sfx-whistle-fulltime-a | eleven_text_to_sound_v3 | 55736609cb2a797cd702c49a04f2f920 | - | 3.00 | SELECTED |
| title-a | music_v2_5 | ca8f0d51ab4d6d1c85a198cb4e6b4548 | ehPMpAwbq91gqaDcT2v3 | 102.43 | rejected: modern EDM four-on-the-floor sub kick (~80% of the energy below 120 Hz), melody buried; listener: "high-energy electronic ... deep, punchy electronic kick" |
| title-b | music_v2_5 | 47ed5de5a1b0a50c623f4e9445d1232d | UXZfCfFhUbudCSkNjOFo | 102.43 | rejected: same dance-kick problem (plan with anti-EDM styles), and the last 6 s are silent |
| title-c | music_v2_5 | 722cc20637711941b0b717646f9abcff | ky2n6Mpa6euLCD2tz315 | 102.43 | rejected: listener: "techno or trance ... steady four-on-the-floor kick" |
| title-d | music_v2_5 | 826a535b1d5321a917bd618e990caef6 | tjd0gCxARznZyP3NBJmX | 102.43 | SELECTED -> title.ogg (prompt mode gave the most authentic chip sound: D major, I-V-IV-V phrases, fills every 8 bars, the last bar is a V7 fill that resolves into bar 8) |

In the first batch of kickoff/fulltime requests four calls returned HTTP 429 `concurrent_limit_exceeded` (account limit: 2 concurrent requests) and were re-sent two at a time; no request was refused for content.

### Checks

#### Numeric (all finals)

- ffprobe: every file is Ogg/Opus, 48 kHz, 2 channels; decoded sample counts equal the edited WAVs.
- EBU R128 (ffmpeg ebur128): music -16.0/-16.0/-15.9/-16.0/-16.0 LUFS (title, lobby, menu, kickoff, fulltime); SFX true peaks -2.7 to -3.4 dBFS.
- Loop seams, measured on the decoded Opus: sample step across the seam vs the 99th percentile step of the file, and spectral flux at the seam vs the flux at every other bar line of the loop:

| loop | seam step | p99 step | seam flux | bar-line flux median / p90 / max |
|---|---|---|---|---|
| title | 0.0336 | 0.113 | 351.9 | 425.2 / 508.5 / 583.9 |
| lobby | 0.0007 | 0.0774 | 670.5 | 615.3 / 693.3 / 735.2 |
| menu | 0.0103 | 0.0476 | 66.6 | 482.1 / 542.2 / 569.2 |
| crowd-loop | 0.0186 | 0.0514 | 42.9 | (every 0.5 s) 54.8 / 70.1 / - |

  Every seam is smoother than a typical downbeat of the same track (no click, no level jump). The seams were also inspected as CQT spectrograms (`checks/seams.png`): the beat grid and the voices continue across them (title: V7 fill -> I, lobby: same groove, menu: Cmaj7 -> Fmaj7 arpeggios, crowd: continuous).
- Takes were compared by band-energy balance, CQT piano rolls, bar self-similarity matrices, per-bar chord and bass analysis and RMS envelopes (scripts in this folder).

#### Listening (Azure OpenAI gpt-audio-1.5)

Deployment `gpt-audio-1.5` on baladia-test-ai-resource (`/openai/v1/chat/completions`), WAV input (24 kHz mono 16-bit). Text-only output made this deployment answer with pseudo tool-call JSON (`{"analyze_audio": true}`), so checks request `modalities: ["text","audio"]` and use the spoken answer's transcript. Calibration showed the limits of this listener:

- 3 synthetic beeps (two 1 kHz + one longer 1.5 kHz): answers ranged from "three beeps, last one longer" to "four beeps" with invented pitches; without a short system prompt it sometimes refused.
- Clip comparisons: it described whichever clip came first as "classic 8-bit" and the second as the "heavy modern kick" in both orders (position bias).
- A deliberately bad splice (off-grid by ~0.2 s, no crossfade) was reported as "flows naturally".

So its verdicts are coarse evidence (genre/era, vocals, obvious content); seams and counts were verified numerically. Useful signals it did give: it flagged takes title-a, title-c and lobby-a as modern EDM/techno, heard only "click + thunk" in power-on-b, and did not simply agree everywhere (it called the GO beep "short").

| check | verdict (abridged) |
|---|---|
| cartridge | I hear a short, mechanical click with a slight sliding sound beforehand, suggesting something being inserted and then locking into place. It does resemble the sound of a plastic game cartridge being pushed into a console slot and clicking into place. |
| chat-pop | I hear a short, high-pitched, bubbly electronic tone that sounds like a playful notification. Yes, it does sound like a short bubbly retro pop sound suitable for a chat message. |
| copy | I hear a brief, bright electronic tone sequence that sounds like a few quick synthesized notes ascending. The mood is positive and light. Yes, it does sound like a short sparkly retro confirmation arpeggio. |
| count | I hear a brief, high-pitched electronic tone that lasts for a very short duration. The mood is neutral and functional. Yes, it sounds like a single short electronic beep. |
| crowd-loop | I hear a large crowd cheering and chanting, with a constant background of voices and occasional whistles, creating an energetic and lively atmosphere. There is no discernible announcer or music present. Yes, it sounds like a steady stadium crowd ambience without an announcer or music. |
| crowd-roar | I hear a large group of people cheering loudly, with a continuous roar of voices that sounds energetic and excited. It does resemble a stadium crowd roaring, and the volume seems to swell and then settle slightly, though it remains generally loud throughout. |
| fulltime | I hear a brief, upbeat chiptune melody with a few ascending notes that resolve neatly, giving a positive and celebratory feel. Yes, it sounds like a short triumphant 8-bit victory jingle with a clean ending. |
| go | I hear a short, high-pitched electronic tone, lasting only a brief moment. The mood is neutral and functional. No, this is not a single longer electronic beep; it's a short beep. |
| join | I hear a short, electronic melody with a bright, synthesized tone that ascends in pitch, giving it a light and upbeat feel. Yes, it sounds like a cheerful, rising retro jingle that might indicate someone has joined. |
| kickoff | I hear a brief, chiptune-style melody with bright, synthesized tones that sounds cheerful and celebratory. It concludes with a single, more pronounced final note. Yes, it is a short 8-bit fanfare that ends on one big final hit. |
| leave | I hear a short, synthesized melody with a descending pitch, reminiscent of old-school video game sounds. The mood is light and playful. Yes, it does sound like a falling retro jingle, which could imply someone left. |
| lobby | I hear a bright, electronic melody with a steady, syncopated rhythm, reminiscent of retro video game music. The mood is upbeat and playful. Yes, it sounds like a funky, syncopated 8-bit chiptune groove that could fit a locker-room lobby. There are no vocals and no noticeable distortion. |
| menu | I hear a calm, arpeggiated 8-bit chiptune melody with a steady, gentle rhythm. The mood is relaxed and nostalgic. This would be suitable for an options menu, and there are no vocals or distortion present. |
| power-on | I hear a brief, low-pitched thunk followed by a short high-pitched whine and a bit of static-like noise. Yes, it does sound like an old CRT television being switched on. |
| ready | I hear a short, electronic tone that rises in pitch, reminiscent of classic video game sounds. The mood is upbeat and alert. Yes, it does sound like a bright, rising retro "ready" blip. |
| seam-crowd-loop | I hear a crowd of people cheering and chanting in a lively, energetic atmosphere. Regarding the loop point, I don't detect any noticeable click, jump, or level change in the middle of the clip. The transition sounds smooth and continuous. |
| seam-lobby | The clip features a calm, ambient music track with soft synth pads and gentle melodic elements, creating a soothing mood. I listened closely for any unnatural transitions, and I did not hear any clicks, stutters, or jumps at the loop point; the loop sounds smooth. |
| seam-menu | The clip features a calm, ambient electronic track with soft synth pads and a steady, gentle beat, creating a relaxed mood. Listening closely, I do not hear any clicks, stutters, or unnatural jumps at the loop point; the transition sounds smooth. |
| seam-title | I hear a short, upbeat electronic music loop with a steady rhythm and some melodic synth elements, giving it a light, energetic mood. I do not hear any clicks, stutters, or unnatural jumps at the loop point; it sounds smooth. |
| title | I hear a synthesized, retro-sounding melody with simple electronic tones and a steady rhythm, giving off a bright, upbeat mood. It does sound like an instrumental 8-bit chiptune with a square-wave lead, triangle bass, and noise-based drums, and the overall feel is indeed heroic and nostalgic. There  |
| ui-back | I hear a single, short electronic blip with a slightly hollow, digital tone. The mood is neutral and functional. Yes, it sounds like a short retro video-game menu cancel/back blip. |
| ui-error | I hear a short, harsh electronic buzz that sounds synthetic and abrupt, with a somewhat jarring mood. Yes, it does resemble a retro video-game error buzz. |
| ui-move | I hear a very short, high-pitched electronic tone with a clean, digital timbre. The mood is neutral and functional. Yes, it sounds like a tiny retro video-game menu blip. |
| ui-select | I hear a short, high-pitched electronic tone, almost like a digital beep, with a clean and simple timbre. The mood is neutral and functional. Yes, it could very well be a retro video-game menu confirm sound. |
| ui-toggle | I hear a short, crisp electronic click, like a small button being pressed, with a neutral mood. Yes, it does sound like a tiny retro toggle or switch blip. |
| unready | I hear a very short, soft electronic blip with a muted, retro feel. The mood is neutral and functional. Yes, it sounds like a short muted retro "cancel" blip. |
| vs-slam | I hear a single, heavy metallic slam with a deep resonance, like a large door or gate being forcefully shut. The mood is intense and impactful. Yes, this sound is big and punchy enough to be suitable for a "versus" screen. |
| whistle-fulltime | I hear a sharp, high-pitched whistle sound, likely from a sports referee whistle, with a clear and energetic tone. Yes, it sounds like a referee whistle. There are three separate blasts, and the third blast is the longest. |
| whistle | I hear a short, high-pitched whistle sound that is sharp and clear, with a neutral mood. Yes, it sounds like a referee whistle, and there is one distinct blast. |

Earlier per-take listening answers are in `checks/*-open.json`, `*-desc.json` and `*-edit.json`.

### Files in this folder

- `raw/` every generated take (+ `.json` sidecar: request body, response headers, sha256, ffprobe).
- `specs/` request bodies; `plans.py`, `sfxplans.py` write them; `el.py` calls ElevenLabs.
- `final/` the Opus finals and `items.json`; `finalize.py` rebuilds them (and their float WAV masters, deleted to save space) from `raw/`, `verify.py` checks them, `manifest.py` copies them to the launcher and writes its manifest.
- `checks/` listening answers (`listen.py`, `listen_all.py`), seam clips (`seam-*.wav`; `verify.py` also writes intro+2x-loop renders `loop2-*.wav`, deleted to save space), `verify.json`, `seams.png`; `work/` analysis plots and the calibration clips (`calib-3beeps.wav`, `title-d-badseam.wav`).
