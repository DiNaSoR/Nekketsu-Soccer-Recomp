# Nekketsu Soccer in the browser

[Open the launcher](https://nsr-7mq.pages.dev/) and choose or drop your own [supported Japanese .nes file](../README.md#supported-game). After the cartridge goes in, the 30-second opening plays in the same tab. Click or tap anywhere on the movie to skip it, or press **Enter**, **Space** or **Esc**. If the browser starts it muted, tap **Sound on** to listen. At the title screen press **Enter**, then choose **Kick off**.

If your phone returns from Files without loading the game, tap **Choose file** again. If the file cannot be read, download it to the phone first and select the local copy. **Continue** appears when the browser finishes reading an existing save.

## Accounts and saves

Choose **Sign in → Create account** in the footer. On Windows, choose **Sign in** from the main menu for cloud play, or **World League** from the LAN browser. Online matches require a player account. You can play solo locally as a guest.

Use a unique username of 3–20 letters, digits or underscores and a password of at least 15 characters. Save the recovery code somewhere private. **Forgot password?** takes your username and code. Resetting your password signs out old sessions and issues a replacement code. Sign in with the new password. If you lost the code but know your password, **Change password** issues another code. There is no email reset.

Check **Link an old World League account** during registration. The old key is filled in automatically if available. You can also paste your key from a different device. Linking keeps your original player ID, captain and season results. The key stops working after linking.

Select your name in the footer or **Profile → My progress** to see all-season totals, stats by mode, your 12 most recent online results and the solo save status. Quick, AI and friendly games use the relayed full-time score and are separate from ranking. Training and unfinished casual matches are excluded.

Signed-in solo play saves on pause, every minute, when the tab is hidden and on **Save and exit to launcher**. Wait for sync confirmation in your account before closing the tab or switching devices. Your device uses the cartridge and account ID to encrypt a compressed snapshot. Select the same cartridge to **Continue** on another device. If two devices saved independently, choose which copy to keep in your account. Use **Retry sync** after an interruption. An empty account can copy an existing guest save without erasing it.

Each account has its own save slot. Sign out on shared computers. Browser sessions expire after 14 days. Windows World League keeps the session in memory for the current window. Native Windows offline play and LAN use local data. The browser and World League share cloud saves. Controller and display settings stay local.

## Controls

Hold your device sideways throughout the website. The launcher, lobby and game all require landscape. Mobile play defaults to **Widescreen 16:9**. Choose another ratio in **Settings** to save a preference. If you turn your device upright during a game, the game pauses for everyone. Turn it sideways again and choose **Resume**.

Phones and tablets show the on-screen controller during gameplay. Drag the stick with one thumb while tapping **Pass**, **Shoot** or **A+B** with the other. **Start** becomes **Pause** during a match. Choose **Hide pad** for a larger view or **Show pad** to bring it back. On desktop, use the keyboard or a physical controller.

Connect a DualSense over USB or Bluetooth and press a button with the tab focused. **Pad menus** switches on automatically for a recognized DualSense. In **Controls**, you can toggle physical gamepad navigation and reassign buttons, triggers and stick directions.

| Action | DualSense defaults | Keyboard |
|---|---|---|
| Move | Left stick or D-pad | Arrow keys |
| Pass | Cross (×) | Z |
| Shoot | Square (□) | X |
| Select | Create | Backslash |
| Start in the ROM menus | Options | Enter |
| Pause a match | Options or touchpad click if available | Enter or Esc |
| Choose in pause menu | Cross (×) | Enter |
| Resume directly | Options or Circle (○) | Esc |
| Switch player / ball camera | R3 | F4 |
| Change zoom | L3 or **Camera zoom** in pause | **Camera zoom** in pause |

The left stick maps to the game's eight movement directions, with a dead zone at the centre. Stick presses use the shortcuts above unless remapped. A controller that reports a generic layout may display generic button names.

**Super-shot counters** use **A+B** on touch, **Z + X** on keyboard or **Cross + Square** on DualSense. For a high shot, release the stick and press both buttons just before the ball arrives. For a lower shot, run toward it and press both buttons to dive. Time the kick or header to meet the ball in front of you. A clean hit returns it at **1.5×** speed. You can counter a return, too, up to the game's maximum ball speed. A mistimed contact can still knock you down. AI players use the same moves and timing.

The pitch starts at **70%** scale. Switch to **100%** for a closer view. The browser remembers your choice. The scoreboard stays below the pitch at both zoom levels. Its radar shows both teams, the ball in gold and a trail behind shots. The clock turns red for the last ten seconds. Team calls temporarily replace the badges. The compact 4:3 layout omits the two larger captain portraits.

Successful bicycle kicks and diving headers summon the [returning school's guardian](../media/counter/README.md). Both players see the same 84-frame cut-in. The ball, players and match clock hold during it. After the reveal, the guardian's signature trail follows the ball in your own camera view.

The two **GK** bars fill in 30 seconds of match time. A full keeper automatically sends a nearby incoming super back across the pitch with the school's guardian. Only another fully charged keeper can catch that shot. Both meters are spent in that case. The keeper who catches the ball keeps it and waits 5 match seconds for **CD** to finish before recharging. Pausing or watching a cut-in freezes both timers.

**Settings → Match speed** offers **100%, 115%, 125% and 150%**. The web default is **125%** with smooth motion enabled. Match speed changes the players, the ball and the match clock together. Music and menus keep their usual timing. Selecting a faster speed enables **Remove slowdown**. Turning that option off restores console timing at 100%.

In solo play, choose **Pause → Match speed** to cycle through the speeds without restarting. The browser remembers your selection. Profiles from before this update start with smooth motion and 125% speed, or 100% if you previously disabled **Remove slowdown**.

For guest solo play, choose **Pause → Save and exit to launcher** before closing the page. Select the file again and choose **Continue** in the same browser. Clearing site data removes local saves and settings.

## Stadium sound and weather

Home and away supporters take turns chanting in Japanese. Their scarves rise with the voices, and the crowd reacts to shots near goal. The match volume controls cover the crowd and weather too. The goal call and keeper sequences have priority over the chants.

Weather follows the pitch automatically. Grass gets passing showers and drifting petals, dirt gets leaves, and sand gets gusts of dust. Rain comes and goes on rock, splashes around boots on concrete and gives way to snow on ice. The effects leave the controls and ball physics unchanged.

## Team Awakening

Complete three passes to teammates or return a super shot with a perfect A+B counter. Three gold marks light up beside the team name. The next forward shot by an outfield player uses the charge automatically. The keeper gauge works separately. Both players and AI use the same rules.

| School | Guardian | Effect |
|---|---|---|
| Nekketsu | Sun Dragon | Adds 25% shot speed |
| Shichifuku | Jade Lion | Restores up to six seconds of keeper charge. An overflow or cooldown gives the shot 15% more speed |
| Shiguma | Thunder Oni | Adds 35% speed after eight game ticks |
| Ipponzuri | Tidal Shark | Curves toward the center of goal for 24 ticks |
| Hattori | Shadow Fox | Feints across the shooting line three times |

## Goals and full time

Goals switch to a 16:9 animation with the updated score. Both players hear the same Japanese call with music and crowd effects. Each match rotates through eight mixes in shuffled order, avoiding consecutive repeats even when the set starts over. The scene uses the existing goal break. Your camera and zoom return for kickoff. The match volume controls also apply to the announcer and music.

Matches against friends and AI captains finish with the final score, both players' names, and their team crests. A win puts the winning captain on the pitch with the trophy. The winner can press **Celebrate!** for fireworks on their own screen. A draw shows both captains.

Watch the instant replay during the goal break. **Pause → Watch highlight** and **Play of the Match** at full time open the slow-motion ball camera. Use the selector to review recent highlights. Choose **Make video**, then **Download** or **Share**. Recording requires browser support for canvas capture and MediaRecorder. File sharing appears when the operating system accepts that video format. The clips stay in memory on this device until a new game or reload. Save them first.

Choose **Back to lobby** or press Escape or Circle to return immediately. The scene closes automatically after 14 seconds. The lobby keeps the final score until the next kickoff.

## Game plan

In **Online**, choose your favourite school, then **Game plan**. Select two shirts to swap players. Position **1** is the keeper and **4** is the player you control. Away sees the pitch from the opposite end.

Open **Player status** and select a shirt to see the current position, running and diagonal speeds, starting contact strength and ordinary shot speed. Faces come from the cartridge loaded on this device. The keeper uses the game's goalkeeper pose. The figures are outfield drill results on grass, measured with each player in position 4. Bars compare the value with the highest observed across the 30 players. Return to **Tactics** to swap players.

Choose passing or dribbling, whether the keeper joins the attack, how often teammates shoot, and whether defenders tackle or mark tightly. **Apply plan** remembers the choices for that school and player on this device. **Defaults** restores the original lineup and tactics in the editor. Choose **Cancel** to discard edits.

Find Match and Ranked use your saved plan. In a friendly or AI room, choose **Game plan** beside Ready or Kick off to edit your side before play. A change clears both Ready votes.

## Find a player

**Find match** looks for a compatible public room with a low measured ping, then pairs waiting players. **Train vs AI** keeps the search open and switches you to the human match as soon as it is ready. Choose **Rematch** after a game. Both people must accept. An AI accepts immediately.

Keep the same tab open during brief interruptions. The relay holds a disconnected seat for about 20 seconds and restores missed messages in order. Reloading the page loses the running game.

### Ranked and profiles

Open **Profile** to choose a public name and captain. Your sign-in username stays the same when you change your player name.

**Ranked** pairs human players by relay ping, wait time and rating. Each UTC month starts at 1000 Elo. Bronze starts at 0, Silver at 1100, Gold at 1250, Diamond at 1450 and Legend at 1650. The leaderboard shows the top 100 and your own rank, with a season selector. Profiles count wins, draws, losses, goals, saves, counters and awakenings. Friendlies and training leave these totals unchanged.

The relay checks the engine build, input order, periodic state checksums, elapsed time and matching final reports from both players. It does not run a separate copy of the game, so agreement cannot rule out collusion. A failed start before the first shared checkpoint gives no points. Leaving after that or failing to reconnect counts as a forfeit. A forfeit records only the result and rating change.

Choose **Online → Open rooms**. Players waiting for a match appear above the AI captains. Select a player to join directly. The list updates as players come and go and shows only compatible game builds.

To appear here, enter your player name, choose **Public** (the default) and press **Host a room**. Anyone in the web lobby can see your player name, room name, team and match speed and join the open seat. Your room leaves the list when someone joins or you invite an AI. It returns when the seat opens again. Closing the room removes it.

Each visible public room shows your round-trip time to its server in milliseconds. The browser checks it without taking the seat and refreshes about every 10 seconds. Once you join, both players see each person's round trip over the room connection every 5 seconds. Green means up to 60 ms, yellow up to 120 ms, and red above 120 ms. A dash means there's no measurement yet. **Local** means your device runs the AI. Ping checks stop during play.

## Challenge an AI captain

Open **Online** and select a waiting captain. Sora prefers short passes and wide runs, Ren looks for counterattacks, and Taiga presses high and shoots early. The AI hosts take Home. Each challenger gets a separate room, so any number of players can choose the same captain independently.

In your own room, choose **Easy**, **Normal** or **Hard** and select **Invite AI** while the other seat is empty. You can change the difficulty before each **Kick off**. Choose **Return to lobby** for a rematch or **Remove AI** to reopen your room code for a friend.

Cloudflare handles the room. Your browser runs the AI controller against your local game. Each captain sees a delayed, low-precision view of the sprites in its own 16:9 camera and an edge indicator for a distant ball. Easy reacts after at least 22 frames, Normal after 15 and Hard after 10. They use the same eight directions and two action buttons as you. Difficulty changes decision timing, anticipation and accuracy. Both sides play at the same speed. Locker-room greetings and replies to “hi” and “gg” are scripted.

## Play with a friend

1. Both players open [the web launcher](https://nsr-7mq.pages.dev/) and select their own copies of the game.
2. One player chooses **Online → Code only → Host a room** and shares the eight-character code privately. This keeps the room off the public list.
3. The friend enters it under **Online → Join by code** and selects **Join**.
4. Pick teams. The host sets **Match speed** in the lobby for both players. Press **Ready** on both sides, then the host selects **Kick off**. Return to the lobby to change speed between matches.
5. Keep the game visible. Press **Options**, **Enter** or **Pause** to stop both players on the same frame. Either player can resume when both are paused. Changing camera zoom affects only your view.
6. **Return to lobby** ends the match for both players and keeps the room open for a rematch. A guest can leave for the launcher while the host stays in the lobby. When the host exits to the launcher, the room closes.

Each player uses their own Player 1 controls. **Online → World League** on Windows shares rooms with browsers. The Windows local network list remains separate. Keep both games visible during play.

New rooms default to **Rollback** with **1 frame** of input delay (about 17 ms). Your device predicts your friend's last held buttons for up to 12 frames (about 200 ms) and corrects the match when their inputs arrive. Long corrections run in smaller steps so the browser can still take input. A longer interruption pauses progress until packets arrive. Both players must reach the same confirmed frame before a shared pause completes. During a match, the game probes a silent connection and starts trying to recover the seat after roughly five seconds without a reply.

The host can select **0 frames** for the quickest local response or raise the delay if a shaky connection causes frequent corrections. **Delay** mode waits for both players' inputs before advancing every frame. Try it if a slower device struggles to replay corrections.

The WebAssembly engine runs on each device. Cloudflare Pages serves the launcher and engine. A separate Worker uses a Durable Object per room to relay lobby details, chat, button inputs and synchronization checksums. A directory per engine build lists open public rooms. The browser disconnects from this directory when it leaves the room list. Each player loads their own ROM. The league database holds accounts, results and encrypted solo saves. No port forwarding is needed.

## Build the web launcher

Run these PowerShell commands from the repository root with Python 3.11 or later. The build uses Zig 0.14.1 and the NESRecomp submodule. It does not require a ROM.

```powershell
git submodule update --init --recursive
py -3 -m pip install --target build/web-tools ziglang==0.14.1
py -3 tools/web.py --zig build/web-tools/ziglang/zig.exe
npx wrangler@4.168.0 pages dev build/web/public --ip 127.0.0.1 --port 8080 --compatibility-date 2026-05-01
```

Open [the local launcher](http://127.0.0.1:8080). For local accounts and multiplayer, use a second terminal with Node.js and npm installed.

```powershell
npx wrangler@4.168.0 dev --config web/rooms/wrangler.toml --local --port 8787 --var "ORIGIN:http://127.0.0.1:8080"
```

The build writes `build/web/public` and a versioned archive such as `package/NSR-Web-v0.18.zip`. The release number comes from the [desktop launcher manifest](../launcher/app/Cargo.toml). Use `--skip-compile` to restage launcher changes against the last Wasm build. The default room address is `ws://127.0.0.1:8787`.

## Check the build

These tests use Node.js 24. The controller test uses simulated inputs. The engine and room tests read your local ROM. The room test requires a running Worker and the `ws` package. It joins two players, rejects a third, compares 360 frames at different zoom levels, checks pause and resume from both sides, then exits while paused.

```powershell
$rom = 'C:\path\to\your-copy.nes'
node web/test-plans.mjs "$rom"
node web/test-pads.mjs
node web/test-controller.mjs
node web/test-display.mjs
node web/test-account-upgrade.mjs
node web/test-cloud.mjs $rom
node web/test-cartridge.mjs $rom
node web/test-engine.mjs $rom
node web/test-hud.mjs $rom
node web/test-speed.mjs $rom
node web/test-counter.mjs $rom
node web/test-keepers.mjs $rom
node web/test-goal.mjs $rom
node web/test-fulltime.mjs $rom
node web/test-rival-play.mjs $rom
node web/test-rollback.mjs $rom
node web/test-rollback.mjs $rom --budgeted
node web/test-stability.mjs
node web/test-latency.mjs $rom
node web/test-awaken.mjs $rom
npm install --prefix build/web-tools --no-save ws@8
$env:NODE_PATH = (Resolve-Path build/web-tools/node_modules).Path
node web/test-discovery.mjs ws://127.0.0.1:8787 http://127.0.0.1:8080
node web/test-room.mjs $rom ws://127.0.0.1:8787 http://127.0.0.1:8080
node web/test-room.mjs $rom ws://127.0.0.1:8787 http://127.0.0.1:8080 delay
node web/test-rival.mjs $rom ws://127.0.0.1:8787 http://127.0.0.1:8080
```

To compare rendering performance against a previous local build, save a copy of its `game.wasm` before rebuilding, then run `node web/test-performance.mjs $rom path/to/previous.wasm`. This compares pixels, audio and game state across four views and reports CPU time per frame. The timings exclude display and network latency.

For account and ranked tests, start the local Worker on port 8874 with `--var ORIGIN:http://127.0.0.1:8180`. Build with `--rooms ws://127.0.0.1:8874`, then serve Pages on port 8180. Run `node web/test-accounts.mjs`, `node web/test-account-proxy.mjs` and `node web/test-quick.mjs`. Set RANKED_BUILD in wrangler.toml to the 12-character hash printed by tools/web.py. Run `node web/test-league.mjs $rom` for a complete game with reconnect and rematch, or add `--short` to test a forfeit. The test uses only the local league database.

## Publish on Cloudflare

The commands below target the existing production projects. For another site, use your own Pages project, set the Worker name and exact Pages origin in [wrangler.toml](rooms/wrangler.toml), and use the resulting Worker address when building. The Worker allows that origin and the packaged Windows launcher. Also update the Windows launcher's CSP for a new relay.

Include `_worker.js` and `_routes.json` in the Pages upload. Only `/api/account` uses the session proxy. A static server alone cannot provide accounts. Preserve the League Durable Object and its SQLite data when deploying updates.

With Wrangler signed into the intended account, deploy the Worker when its code or configuration changes. Build and scan the static files before publishing them. Stop if the scan fails.

```powershell
py -3 -m pip install numpy pillow
py -3 tools/web.py --zig build/web-tools/ziglang/zig.exe --rooms wss://nsr-rooms.ters-games.workers.dev --check-rom $rom --desktop
if ($LASTEXITCODE) { throw 'Build or ROM scan failed' }
# Set RANKED_BUILD in wrangler.toml to the printed engine hash before deploying.
npx wrangler@4.168.0 deploy --config web/rooms/wrangler.toml
if ($LASTEXITCODE) { throw 'Worker deployment failed' }
npx wrangler@4.168.0 pages deploy build/web/public --project-name nsr --branch main
```

Only publish `build/web/public`. Keep local game files, build intermediates and Wrangler configuration outside that folder. The `--desktop` option stages the same client for Windows. Run tools/build.ps1 after staging so the launcher embeds it.
