# Nekketsu Soccer Recomp

**Nekketsu Koukou Dodgeball-bu: Soccer-hen (Famicom, 1990) as a native Windows program.**

By **[AthbiStudio](https://athbistudio.pages.dev/)**

The original drawings, animations, music, physics and timing, without the slowdown, the flicker and the disappearing
characters of the old hardware. Widescreen and smooth motion are there for those who want them.

![A match in the original 4:3 picture](screenshots/original.png)

> [!IMPORTANT]
> **You need your own, legally obtained copy of the game.** This program contains no game data, no graphics, no music and no
> game code, and it does not work without your copy. Please do not ask for one here.

## Supported game

Only this one game works. Compare your file before you download:

| | |
|---|---|
| ROM | **Nekketsu Koukou Dodgeball-bu - Soccer Hen (Japan).nes** |
| Japanese title | 熱血高校ドッジボール部 サッカー編 |
| Platform, year, region | Famicom / NES, 1990, Japan |
| Format | iNES (`.nes`): a 16-byte header that begins with `4E 45 53 1A` ("NES"), then the game's 262,144 bytes |
| File size | **262,160 bytes** (with the header) |

**The whole file, with the usual header** (what most tools show):

| | |
|---|---|
| Size | 262,160 bytes |
| CRC32 | `4E6E3334` |
| MD5 | `9C05CE01FD6026D6D25ED6C9788F02CD` |
| SHA-1 | `A8D78B7FCFDCE87BBCBF8D34824F42AA7A98B182` |
| SHA-256 | `64FDC94955110C3B0683C6556E08D51A568EFDC39F33CD6BA466E99F7D95A7C1` |

**The game data only, without the header** (the program checks this SHA-1):

| | |
|---|---|
| Size | 262,144 bytes |
| CRC32 | `64FD3BA6` |
| MD5 | `D3CFA3FFD3414A94B6CE768E27D729EE` |
| SHA-1 | `ED8A0B142B42BB7571D97CA934AB58E7C3295716` |
| SHA-256 | `558897A4E2083B95BD77D230E1F2CF932800A01B0BA246F1D84C3AA64B236F21` |

The usual header is `4E 45 53 1A 08 10 40 00 00 00 00 00 00 00 00 00`. A correct copy whose header differs has other hashes for the
whole file and still works; so does a copy without a header.

> [!WARNING]
> **The sequel, *Kunio-kun no Nekketsu Soccer League*, is not supported.** It is a different game. *Nintendo World Cup*, the
> version made for other countries, is not supported either.

## Features

| | By default | Can be changed to |
|---|---|---|
| Picture | Original 4:3 | 16:9, 21:9 or 32:9, showing more of the pitch |
| Motion | The original's steps | Smooth, 60 pictures a second |
| Hardware slowdown | Removed | As on the original hardware |
| Flicker and disappearing characters | Removed | As on the original hardware |
| Window | Window | Full screen |

Also: volume, keyboard and gamepad buttons for two players, and [online matches](#online-matches) against a friend. Every change is
saved at once, in one window. There are no commands to type and no files to edit. The launcher's artwork, music and sounds
were prepared separately for this project ([how](launcher/MEDIA.md)); none is extracted from the game ROM.

| Widescreen 16:9 | Settings |
|---|---|
| ![A match in widescreen](screenshots/widescreen.png) | ![The settings window](screenshots/settings.png) |

https://github.com/user-attachments/assets/456a6bba-7cdb-448a-8677-d0571c7ef0b5



## Installation

1. Download **Nekketsu-Soccer-Recomp-1.0.zip** from [Releases](../../releases).
2. Extract the whole zip file, for example to the desktop.
3. Open **Nekketsu-Soccer-Recomp.exe**.
4. Choose your copy of the game once: the unmodified Japanese version, as an `.nes` file ([which one exactly](#supported-game)).

You can play at once. The first time, the program also prepares the game for your computer in the background, which takes a few
minutes. To remove the program, delete its folder.

**Requirements:** Windows 10 or later, 64-bit. Nothing else has to be installed. The launcher's window is drawn by Microsoft Edge
WebView2, which comes with Windows 11 and an up-to-date Windows 10. Where it is missing, the Classic launcher opens instead, with
every setting but without online rooms.

**If Windows shows "Windows protected your PC":** the program is not signed with a paid certificate. Choose *More info*, then
*Run anyway*, if you downloaded it from this page. The SHA-256 of the zip file is in the release notes.

## Controls

| | Keyboard | Gamepad |
|---|---|---|
| Move | Arrow keys | D-pad or left stick |
| Pass | Z | A |
| Shoot | X | X |
| Start, pause | Enter | Start |
| Select | \\ | Back |
| Back to the launcher (your place is kept) | Escape | |
| Full screen | F11 | |
| Switch camera (your own player / ball) | F4 | |

All buttons can be changed in the settings.

## Online matches

Two players, each with this program and their own copy of the game, can play each other over a network.

1. One player opens **Online** and hosts a room. The room shows a short code and its addresses.
2. On the same network, the room appears by itself in the other player's **Online** list. Otherwise, type its code or address.
3. One player takes the **Home** seat (player 1), the other the **Away** seat (player 2), and each picks a school. The host
   picks the pitch: grass, dirt, sand, rocky, concrete or ice. Both press **Ready**, and the host kicks off: the match starts at
   once, without the game's menus.

At full time, both players come back to the room for a rematch. Escape, or closing the game's window, ends the match earlier,
for both.

- Both players need the same version of the program.
- **Rollback**, the default, keeps your own moves instant on a slow connection; **Delay** waits for both players' moves instead.
- The room decides whether the hardware's slowdown is removed. The picture, smooth motion, camera and the other settings stay
  each player's own: online, each player's camera follows their own character (with an edge arrow when the ball is off-screen;
  **F4** switches between your own camera and the shared ball camera).
- Windows asks once whether the program may use the network: allow it.
- Over the internet, the host forwards **TCP 47778** (and optionally **UDP 47779** for lowest-latency direct UDP; if only
  TCP 47778 is forwarded, the launcher tunnels the match over it automatically), and the other player simply enters the host's
  public IP—no port forwarding needed on the guest's side. Alternatively, both players can join the same virtual network (such
  as [Tailscale](https://tailscale.com) or [ZeroTier](https://www.zerotier.com)).

## Questions

**My file is refused.** It has to be exactly the [supported game](#supported-game), not its sequel. Translated, patched or otherwise changed files are not accepted.

**Does my copy of the game leave my computer?** No. It is copied into the program's folder and used only there. In an online
match, only the buttons pressed travel between the two computers: each player needs their own copy.

**Why is there a compiler inside?** The program is given away without any game code. Your computer makes that from your own copy.

## Source code

The source of this program is in this repository; [BUILDING.md](BUILDING.md) says how to build it. It contains no part of the
game either: building it needs your own copy, as playing does.

## Licence and credits

Free of charge for noncommercial use; it may not be sold. The source code here is under the same terms ([LICENSE](LICENSE)). The program is built with
[NESRecomp](https://github.com/mstan/nesrecomp) by Matthew Stanley, under the
[PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0) and its
[additional permissions](https://github.com/mstan/nesrecomp/blob/main/PERMISSIONS.md).
It also contains work of the SDL, LLVM, TriCNES, emu2413, zlib and mingw-w64 projects and others:
see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and the folder [licenses](licenses).

This is an independent fan project. It is not made, approved or supported by the owners of the original game. The game, its name
and its characters belong to their owners; the screenshots only show what the program does.
