<#
netplay_loopback.ps1 - two peers of an online match on this PC, over UDP: do they compute the same game?

    tools\netplay_loopback.ps1 -Rom <your copy.nes>                         # rollback, input delay 2
    tools\netplay_loopback.ps1 -Rom $rom -Mode delay -Delay 3
    tools\netplay_loopback.ps1 -Rom $rom -LatencyMs 40 -JitterMs 10 -LossPct 2
    tools\netplay_loopback.ps1 -Rom $rom -View wide,4:3 -Motion smooth,steps -Sprites all,console
    tools\netplay_loopback.ps1 -Rom $rom -Pace steady,console               # the host's pace is the match's
    tools\netplay_loopback.ps1 -Rom $rom -Windowed -LeaveAfter 20 -Leaver 1 -LeaveWith close

Each peer runs from its own copy of the engine's folder (the exe, its DLLs, config.ini, mods\ and game\native-*) in a
temporary folder, started as the launcher starts an online engine: the player's display options and the room's --pace
on the command line; NES_NETPLAY=1, NES_NET_MODE, NES_NET_DELAY, NES_NET_SLOTS=2, NES_NET_SLOT, a fresh
NES_NET_SESSION_ID, NES_NET_BIND / NES_NET_PEER (slot s on port P+s), NES_NET_EXIT_ON_RETURN=1 and
NESRECOMP_REPLAY_RECORD=0 in the environment. For the test also: SDL's dummy video and audio (not with -Windowed),
NES_NET_TEST_PAD=<slot> and, unless -PadOnly, NES_NET_TEST_INPUT with each seat's buttons into a two-player practice
match and through it; NES_NET_MATCH_TICKS (both drain and quit at that tick; not with -LeaveAfter) and NES_NET_SHOT_TICK
(each peer logs the state digest of that tick: NET_TICK_DIGEST ... master=). -LatencyMs, -JitterMs and -LossPct are
recomp-net's link simulator (RNET_SIM_*), on each peer's receiving side; -Mispredict N is its validation injector on
peer 1 (NES_RB_FORCE_MISPREDICT: every Nth remote row is guessed wrong, so both peers roll back and replay).

-States: each peer writes the state it ended at into its folder (NES_NET_FINAL_STATE: the engine's save state, then 16
bytes of the seats' input), to look at with -Keep.

-Windowed -LeaveAfter S: real windows; after S seconds peer -Leaver leaves (-LeaveWith close: its window is closed;
escape: it gets the Escape key), and the other must end cleanly too. -LeaveWith kill (no window needed): its process is
stopped, as if it crashed; the other must notice and quit by itself.

Exit 0 only when both peers quit cleanly (exit code 0 after the match drained: "RB quiesced") and logged the same digest
for the shot tick. Peers still running at the end are stopped by their PID; the temporary folder is deleted unless -Keep.
#>
param(
    [Parameter(Mandatory = $true)][string]$Rom,
    [string]$Exe = '',
    [ValidateRange(300, 216000)][int]$Ticks = 2700,
    [ValidateSet('rollback', 'delay')][string]$Mode = 'rollback',
    [ValidateRange(0, 20)][int]$Delay = 2,
    [ValidateRange(0, 32)][int]$Prediction = 0,
    [ValidateRange(0, 1000)][int]$LatencyMs = 0,
    [ValidateRange(0, 1000)][int]$JitterMs = 0,
    [ValidateRange(0, 100)][int]$LossPct = 0,
    [ValidateRange(0, 100000)][int]$Mispredict = 0,
    [string[]]$Pace = @('steady'),                         # one for both peers, or peer 0's,peer 1's
    [string[]]$View = @('4:3'),
    [string[]]$Motion = @('steps'),
    [string[]]$Sprites = @('all'),
    [switch]$PadOnly,
    [switch]$States,
    [string]$Bind = '127.0.0.1',
    [string]$PeerHost = '',
    [ValidateRange(0, 65534)][int]$Port = 0,
    [int]$ShotTick = 0,
    [switch]$Windowed,
    [double]$LeaveAfter = 0,
    [ValidateRange(0, 1)][int]$Leaver = 1,
    [ValidateSet('close', 'escape', 'kill')][string]$LeaveWith = 'close',
    [int]$TimeoutSec = 0,
    [string]$WorkDir = '',
    [switch]$Keep
)
$ErrorActionPreference = 'Stop'
$code = 2

function Pick([string[]]$list, [int]$slot) { if ($list.Count -gt $slot) { $list[$slot] } else { $list[0] } }

# "a,b" is two values, however the script was started (powershell -File passes it as one string).
function Values([string]$name, [string[]]$given, [string[]]$allowed) {
    $list = @($given | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
    if ($list.Count -lt 1 -or $list.Count -gt 2) { throw "-${name}: one value, or one for each peer" }
    foreach ($v in $list) { if ($allowed -notcontains $v) { throw "-${name} ${v}: not one of $($allowed -join ', ')" } }
    , $list
}
$Pace = Values 'Pace' $Pace @('steady', 'console')
$View = Values 'View' $View @('4:3', 'narrow', 'wide', '21:9', '32:9', 'fit')
$Motion = Values 'Motion' $Motion @('steps', 'smooth')
$Sprites = Values 'Sprites' $Sprites @('all', 'console')

# ---- what each seat presses (NES_NET_TEST_INPUT: "tick PAD GAME", held until the next line) -----------------------------
# Title, practice match (2P), both take a team, no change of places, the plans (1P: Start; 2P: down to EXIT, A), kick-off
# at about tick 1500; then each runs, dribbles, passes and shoots or tackles on his own beat.
function Seat-Script([int]$slot, [int]$until) {
    $bit = @{ A = 0x80; B = 0x40; SELECT = 0x20; START = 0x10; UP = 0x08; DOWN = 0x04; LEFT = 0x02; RIGHT = 0x01 }
    if ($slot -eq 0) {
        $steps = @(@(150, 'START'), @(156, ''), @(330, 'DOWN'), @(336, ''), @(350, 'DOWN'), @(356, ''), @(380, 'START'), @(386, ''),
                   @(480, 'A'), @(486, ''), @(840, 'A'), @(846, ''), @(1000, 'START'), @(1006, ''))
        $beat = @(@(0, 'RIGHT'), @(40, 'RIGHT+B'), @(46, 'RIGHT'), @(80, 'UP+RIGHT'), @(110, 'A'), @(116, 'DOWN'), @(150, ''))
    } else {
        $steps = @(@(500, 'DOWN'), @(506, ''), @(520, 'A'), @(526, ''))
        for ($t = 1260; $t -le 1360; $t += 20) { $steps += , @($t, 'DOWN'); $steps += , @(($t + 6), '') }
        $steps += , @(1400, 'A'); $steps += , @(1406, '')
        $beat = @(@(10, 'LEFT'), @(60, 'LEFT+B'), @(66, 'DOWN+LEFT'), @(100, 'A'), @(106, 'UP'), @(140, ''))
    }
    for ($f = 1520; $f -lt $until; $f += 160) { foreach ($b in $beat) { $steps += , @(($f + $b[0]), $b[1]) } }
    $lines = @('# tick pad game')
    foreach ($s in $steps) {
        $pad = 0
        foreach ($name in ($s[1] -split '\+')) { if ($name) { $pad = $pad -bor $bit[$name] } }
        $lines += ('{0} {1:X2} 0' -f $s[0], $pad)
    }
    $lines
}

# ---- the peers -------------------------------------------------------------------------------------------------------------
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $Exe) { $Exe = Join-Path $root 'build\nes_game.exe' }
$Exe = (Resolve-Path $Exe).Path
$Rom = (Resolve-Path $Rom).Path
$from = Split-Path $Exe -Parent
if (-not $PeerHost) { if ($Bind -eq '0.0.0.0') { $PeerHost = '127.0.0.1' } else { $PeerHost = $Bind } }
if ($LeaveAfter -gt 0 -and -not $Windowed -and $LeaveWith -ne 'kill') { throw '-LeaveAfter needs -Windowed (a window to close or to give Escape)' }
$killed = $LeaveAfter -gt 0 -and $LeaveWith -eq 'kill'
if ($ShotTick -le 0) {
    if ($LeaveAfter -gt 0) { $ShotTick = [Math]::Max(60, [int](($LeaveAfter - 6) * 60)) } else { $ShotTick = $Ticks - 300 }
}
if ($TimeoutSec -le 0) {
    if ($LeaveAfter -gt 0) { $TimeoutSec = [int]$LeaveAfter + 60 } else { $TimeoutSec = [int]($Ticks / 60) + 90 }
}
if (-not $WorkDir) { $WorkDir = Join-Path ([System.IO.Path]::GetTempPath()) ('nsr-netplay-' + [guid]::NewGuid().ToString('N').Substring(0, 8)) }
if ($Port -eq 0) {
    $busy = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | ForEach-Object { $_.LocalPort })
    do { $Port = 2 * (Get-Random -Minimum 10000 -Maximum 29999) } while ($busy -contains $Port -or $busy -contains ($Port + 1))
}
$session = Get-Random -Minimum 2 -Maximum 2147483647
$names = @('NES_NETPLAY', 'NES_NET_MODE', 'NES_NET_DELAY', 'NES_NET_PREDICTION', 'NES_NET_SLOTS', 'NES_NET_SLOT', 'NES_NET_SESSION_ID',
           'NES_NET_BIND', 'NES_NET_PEER', 'NES_NET_EXIT_ON_RETURN', 'NESRECOMP_REPLAY_RECORD', 'NES_NET_TEST_PAD', 'NES_NET_TEST_INPUT',
           'NES_NET_MATCH_TICKS', 'NES_NET_SHOT_TICK', 'RNET_SIM_LATENCY_MS', 'RNET_SIM_JITTER_MS', 'RNET_SIM_LOSS_PCT',
           'NES_RB_FORCE_MISPREDICT', 'NES_NET_FINAL_STATE', 'SDL_VIDEODRIVER', 'SDL_AUDIODRIVER')
$saved = @{}
foreach ($n in $names) { $saved[$n] = [Environment]::GetEnvironmentVariable($n, 'Process') }

$peers = @()
try {
    New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
    $sim = ''
    if ($LatencyMs -or $JitterMs -or $LossPct) { $sim = " link: ${LatencyMs} ms +/-${JitterMs} ms, ${LossPct}% lost on each side" }
    if ($Mispredict) { $sim += " peer 1 mispredicts every $Mispredict remote rows" }
    Write-Host ("netplay_loopback: {0} D={1} ticks={2} shot={3} session={4} ports {5}:{6},{7}{8}" -f $Mode, $Delay, $Ticks, $ShotTick, $session, $Bind, $Port, ($Port + 1), $sim)
    foreach ($slot in 0, 1) {
        $dir = Join-Path $WorkDir "peer$slot"
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        Copy-Item $Exe $dir
        Get-ChildItem $from -Filter *.dll | Copy-Item -Destination $dir
        if (Test-Path (Join-Path $from 'config.ini')) { Copy-Item (Join-Path $from 'config.ini') $dir }
        if (Test-Path (Join-Path $from 'mods')) { Copy-Item (Join-Path $from 'mods') $dir -Recurse }
        foreach ($native in @(Get-ChildItem (Join-Path $from 'game') -Directory -Filter 'native-*' -ErrorAction SilentlyContinue)) {
            Copy-Item $native.FullName (Join-Path $dir "game\$($native.Name)") -Recurse
        }
        $opts = @('--view', (Pick $View $slot), '--motion', (Pick $Motion $slot), '--sprites', (Pick $Sprites $slot), '--pace', (Pick $Pace $slot))
        $vars = [ordered]@{
            NESRECOMP_REPLAY_RECORD = '0'; NES_NETPLAY = '1'; NES_NET_MODE = $Mode; NES_NET_DELAY = "$Delay"; NES_NET_SLOTS = '2'
            NES_NET_SLOT = "$slot"; NES_NET_SESSION_ID = "$session"; NES_NET_BIND = "${Bind}:$($Port + $slot)"
            NES_NET_PEER = "${PeerHost}:$($Port + 1 - $slot)"; NES_NET_EXIT_ON_RETURN = '1'
            NES_NET_TEST_PAD = "$slot"; NES_NET_SHOT_TICK = "$ShotTick"
        }
        if ($Prediction) { $vars['NES_NET_PREDICTION'] = "$Prediction" }
        if ($LeaveAfter -le 0) { $vars['NES_NET_MATCH_TICKS'] = "$Ticks" }
        if (-not $PadOnly) {
            $seatFile = Join-Path $dir 'seat.txt'
            Seat-Script $slot ($Ticks + 600) | Set-Content -Encoding ascii $seatFile
            $vars['NES_NET_TEST_INPUT'] = $seatFile
        }
        if ($LatencyMs) { $vars['RNET_SIM_LATENCY_MS'] = "$LatencyMs" }
        if ($JitterMs) { $vars['RNET_SIM_JITTER_MS'] = "$JitterMs" }
        if ($LossPct) { $vars['RNET_SIM_LOSS_PCT'] = "$LossPct" }
        if ($Mispredict) { if ($slot -eq 1) { $vars['NES_RB_FORCE_MISPREDICT'] = "$Mispredict" } else { $vars['NES_RB_FORCE_MISPREDICT'] = '0' } }
        if ($States) { $vars['NES_NET_FINAL_STATE'] = Join-Path $dir 'final.state' }
        if (-not $Windowed) { $vars['SDL_VIDEODRIVER'] = 'dummy'; $vars['SDL_AUDIODRIVER'] = 'dummy' }
        foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $null, 'Process') }
        foreach ($k in $vars.Keys) { [Environment]::SetEnvironmentVariable($k, $vars[$k], 'Process') }
        $exe = Join-Path $dir (Split-Path $Exe -Leaf)
        $arguments = (@("`"$Rom`"") + $opts) -join ' '
        $p = Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $dir -NoNewWindow -PassThru `
            -RedirectStandardOutput (Join-Path $dir 'out.log') -RedirectStandardError (Join-Path $dir 'err.log')
        $null = $p.Handle                                   # keeps the exit code readable
        $peers += [pscustomobject]@{ Slot = $slot; Process = $p; Dir = $dir; Options = ($opts -join ' ') }
        Write-Host ("  peer {0} pid {1}: {2}" -f $slot, $p.Id, ($opts -join ' '))
    }
    foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $saved[$n], 'Process') }

    $started = Get-Date
    if ($LeaveAfter -gt 0) {
        while (((Get-Date) - $started).TotalSeconds -lt $LeaveAfter -and -not ($peers | Where-Object { $_.Process.HasExited })) { Start-Sleep -Milliseconds 200 }
        $who = $peers[$Leaver].Process
        if (-not $who.HasExited) {
            $who.Refresh()
            for ($i = 0; $i -lt 50 -and $LeaveWith -ne 'kill' -and $who.MainWindowHandle -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 100; $who.Refresh() }
            if ($LeaveWith -eq 'kill') {
                Write-Host "  peer $Leaver leaves: its process is stopped (pid $($who.Id))"
                Stop-Process -Id $who.Id -Force
            } elseif ($LeaveWith -eq 'close') {
                Write-Host "  peer $Leaver leaves: its window is closed"
                $null = $who.CloseMainWindow()
            } else {
                Write-Host "  peer $Leaver leaves: Escape"
                if (-not ('NsrLoopback.Win' -as [type])) {
                    Add-Type -Namespace NsrLoopback -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);'
                }
                $null = [NsrLoopback.Win]::PostMessageW($who.MainWindowHandle, 0x0100, [IntPtr]0x1B, [IntPtr]0x00010001)
                Start-Sleep -Milliseconds 80
                $null = [NsrLoopback.Win]::PostMessageW($who.MainWindowHandle, 0x0101, [IntPtr]0x1B, [IntPtr]([long]0xC0010001))
            }
        }
    }
    foreach ($peer in $peers) {
        $left = $TimeoutSec * 1000 - [int]((Get-Date) - $started).TotalMilliseconds
        if (-not $peer.Process.WaitForExit([Math]::Max(1000, $left))) {
            Write-Host "  peer $($peer.Slot) still running after $TimeoutSec s: stopped (pid $($peer.Process.Id))"
            Stop-Process -Id $peer.Process.Id -Force -ErrorAction SilentlyContinue
            $null = $peer.Process.WaitForExit(5000)
            $peer | Add-Member -NotePropertyName Stopped -NotePropertyValue $true
        }
    }

    # ---- what each peer says -------------------------------------------------------------------------------------------
    $rows = @()
    foreach ($peer in $peers) {
        $log = @()
        foreach ($f in 'err.log', 'out.log') { $path = Join-Path $peer.Dir $f; if (Test-Path $path) { $log += @(Get-Content $path) } }
        $digest = ($log | Where-Object { $_ -match "^NET_TICK_DIGEST tick=$ShotTick " } | Select-Object -Last 1)
        if ($digest -match 'master=([0-9a-f]+)') { $digest = $Matches[1] } else { $digest = '' }
        $driver = ($log | Where-Object { $_ -match '^NETPLAY_DRIVER ' } | Select-Object -Last 1)
        $value = { param($name) if ($driver -match "$name=(\d+)") { [int64]$Matches[1] } else { $null } }
        $notes = @()
        foreach ($pattern in 'nsr: ', 'match refused', 'peer gone', 'peers not connected', 'start refused', 'BOOT DIGEST MISMATCH', ' FORK ', 'RB quiesce TIMED OUT') {
            $notes += @($log | Where-Object { $_ -cmatch [regex]::Escape($pattern) } | Select-Object -First 2)
        }
        $exit = $null
        if ($peer.Process.HasExited) { $exit = $peer.Process.ExitCode }
        $rows += [pscustomobject]@{
            Slot = $peer.Slot; Exit = $exit; Drained = [bool]($log | Where-Object { $_ -match 'RB quiesced' }); Stopped = [bool]$peer.Stopped
            Gone = [bool]($log | Where-Object { $_ -match 'peer gone' })
            Connected = [bool]($log | Where-Object { $_ -match 'boot barrier passed' })
            Digest = $digest; Episodes = (& $value 'episodes'); Resim = (& $value 'resim_ticks'); Desyncs = (& $value 'desyncs')
            Sim = (& $value 'sim'); Forks = @($log | Where-Object { $_ -cmatch ' FORK ' }).Count
            Config = (($log | Where-Object { $_ -match 'session_config="([^"]*)"' } | Select-Object -First 1) -replace '.*session_config="([^"]*)".*', '$1')
            Notes = ($notes | Select-Object -Unique)
        }
    }
    Write-Host ''
    Write-Host ('{0,-5}{1,-6}{2,-10}{3,-9}{4,-11}{5,-10}{6,-7}{7,-9}{8}' -f 'peer', 'exit', 'connected', 'drained', "tick $ShotTick", 'episodes', 'resim', 'desyncs', 'ticks')
    foreach ($r in $rows) {
        Write-Host ('{0,-5}{1,-6}{2,-10}{3,-9}{4,-11}{5,-10}{6,-7}{7,-9}{8}' -f $r.Slot, $r.Exit, $r.Connected, $r.Drained, $(if ($r.Digest) { $r.Digest } else { 'none' }), $r.Episodes, $r.Resim, $r.Desyncs, $r.Sim)
    }
    foreach ($r in $rows) {
        if ($r.Config) { Write-Host ("  peer {0} session: {1}" -f $r.Slot, $r.Config) }
        foreach ($n in $r.Notes) { Write-Host ("  peer {0}: {1}" -f $r.Slot, $n.Trim()) }
    }
    $why = @()
    foreach ($r in $rows) {
        if (-not $r.Connected) { $why += "peer $($r.Slot) never started the match" }
        if ($killed) {
            # The one stopped cannot drain; the other must see it gone and quit by itself.
            if ($r.Slot -ne $Leaver -and ($r.Stopped -or -not $r.Gone)) { $why += "peer $($r.Slot) did not notice the other was gone and quit" }
        } else {
            if ($r.Stopped) { $why += "peer $($r.Slot) did not quit by itself" }
            if ($r.Exit -ne 0) { $why += "peer $($r.Slot) exited with $($r.Exit)" }
            if (-not $r.Drained) { $why += "peer $($r.Slot) did not drain the match" }
        }
        if (-not $r.Digest) { $why += "peer $($r.Slot) logged no digest for tick $ShotTick" }
        if ($r.Forks -or $r.Desyncs) { $why += "peer $($r.Slot) saw the states differ" }
    }
    if ($rows[0].Digest -and $rows[1].Digest -and $rows[0].Digest -ne $rows[1].Digest) { $why += "the digests of tick $ShotTick differ" }
    if ($why) {
        Write-Host ("FAIL: " + ($why -join '; '))
        $code = 1
    } elseif ($killed) {
        $other = $rows | Where-Object { $_.Slot -ne $Leaver }
        Write-Host ("PASS: peer {0} saw peer {1} gone and quit by itself (exit {2}); tick {3} is {4} on both ({5:N0} s)" -f $other.Slot, $Leaver, $other.Exit, $ShotTick, $rows[0].Digest, ((Get-Date) - $started).TotalSeconds)
        $code = 0
    } else {
        Write-Host ("PASS: both peers drained the match and quit cleanly; tick {0} is {1} on both ({2:N0} s)" -f $ShotTick, $rows[0].Digest, ((Get-Date) - $started).TotalSeconds)
        $code = 0
    }
} finally {
    foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $saved[$n], 'Process') }
    foreach ($peer in $peers) {
        if (-not $peer.Process.HasExited) { Stop-Process -Id $peer.Process.Id -Force -ErrorAction SilentlyContinue; $null = $peer.Process.WaitForExit(5000) }
    }
    if ($Keep) { Write-Host "logs: $WorkDir" }
    elseif (Test-Path $WorkDir) { Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue }
}
exit $code
