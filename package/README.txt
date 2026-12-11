Nekketsu Soccer Recomp 1.0
==========================

The original game as a native Windows program. The drawings, animations, music, physics and timing are the original's;
the slowdown, the flicker and the disappearing characters of the old hardware are gone.


Install
-------
1. Extract the whole zip file, for example to the desktop.
2. Open Nekketsu-Soccer-Recomp.exe.
3. Choose your own, legally obtained copy of the game once: Nekketsu Koukou Dodgeball-bu: Soccer-hen (Japan), an .nes file.

It can be played at once. The first time, it is also prepared for your computer in the background, for a few minutes.
Nothing is installed: to remove the program, delete its folder.


Play
----
Keyboard: arrows move, Z passes, X shoots, Enter starts and pauses, \ selects.
Gamepad:  D-pad or left stick moves, A passes, X shoots, Start starts and pauses, Back selects.
Escape comes back to the launcher, and CONTINUE goes on where you left off. F11 switches full screen.
The launcher itself also works with the keyboard or a gamepad: arrows or D-pad move, Enter or A chooses, Escape or B goes back.


Settings
--------
SETTINGS and CONTROLS in the launcher have them all, and save every change at once. Without a change, the picture is the
original's (4:3).

Shape               Original 4:3; or 16:9, 21:9 and 32:9, which show more of the pitch
Smooth motion       Off; on, players and the view also move between the game's own steps
Remove slowdown     On; off, matches slow down as on the original hardware
Remove flicker      On; off, characters flicker and disappear as on the original hardware
Also: window or full screen, volume, keyboard and gamepad buttons for two players.


Online
------
Two players, each with this program and their own copy of the game, can play each other over a network.
1. One opens ONLINE and hosts a room. The room shows a short code and its addresses.
2. On the same network the room appears in the other player's ONLINE list by itself; otherwise type its code or address.
3. One takes the HOME seat (player 1), the other AWAY (player 2), and each picks a school. The host picks the pitch: grass,
   dirt, sand, rocky, concrete or ice. Both press READY, and the host kicks off: the match starts at once, without menus.
At full time both players come back to the room. Escape, or closing the game's window, ends the match earlier, for both.

Both players need the same version of this program. Rollback (the default) keeps your own moves instant on a slow connection;
Delay waits for both players' moves. The room decides whether the slowdown is removed; everything else stays your own. Online,
each player's camera follows their own character (F4 switches between your own camera and the ball camera).
Windows asks once whether the program may use the network: allow it. Over the internet, the host forwards TCP 47778 (and
optionally UDP 47779 for lowest-latency direct UDP; if only TCP 47778 is open, the launcher tunnels the match automatically),
and the guest simply types the host's public IP—no port forwarding needed for the guest. (Virtual LANs like Tailscale or
ZeroTier also work.) Only the buttons pressed travel over the network: each player needs their own copy of the game.

If the launcher's window cannot open (Microsoft Edge WebView2 is missing), Nekketsu-Soccer-Recomp-Classic.exe opens instead:
every setting, no online rooms.


Rights
------
This program contains no part of the original game and works only with your own copy, which never leaves your computer.
It is an independent fan project, not made, approved or supported by the owners of the original game.
It is free of charge, for noncommercial use, and may not be sold. The licences of everything inside are in "licenses".
