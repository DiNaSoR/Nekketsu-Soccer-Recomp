//! `--netplay-selftest [--ticks N]`: lobby matches on this computer, as two players would play them on a LAN.
//!
//! A room is opened on 127.0.0.1 only (not announced, so no firewall question) and the host joins it as Home; a
//! second member connects over 127.0.0.1 as Away; both take their seats, get ready, and the host kicks off. Each
//! LaunchPlan then starts the engine the way tools/netplay_loopback.ps1 starts a peer: from a folder of its own (the
//! engine, its DLLs, config.ini, mods\ and game\native-*), with the plan's environment and `--match` (the engine goes
//! straight to that kick-off), no picture or sound (SDL's dummy drivers), scripted pads (NES_NET_TEST_PAD, and
//! NES_NET_TEST_INPUT: both seats play) and N ticks (NES_NET_MATCH_TICKS: both drain and quit there). Each peer logs
//! the digest of the state it confirmed at tick N-300 (NES_NET_SHOT_TICK, NET_TICK_DIGEST ... master=). Two matches
//! are played in the room: `--match 0,1,0`, then a mirror match on another pitch. A pass: for both, both peers
//! connected, drained the match and quit with 0, no fork or desync, and the same digest.
use crate::engine::{self, Engine, Kind};
use crate::{rom, settings, win};
use nsr_lobby::{LaunchPlan, LobbyEvent, RoomSnapshot, Rules, Seat, Server, ServerConfig, Session};
use std::fs;
use std::net::{Ipv4Addr, UdpSocket};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const DEFAULT_TICKS: u32 = 2700;
pub const MIN_TICKS: u32 = 300;
pub const MAX_TICKS: u32 = 216_000;
/// The confirmed tick that is compared, this many before the match's end.
const SHOT_BEFORE_END: u32 = 300;
/// The matches played in the room (home team, away team, pitch): the usual one, then a mirror match on the last pitch.
const MATCHES: [(u8, u8, u8); 2] = [(0, 1, 0), (4, 4, 5)];

struct Peer {
    name: &'static str,
    session: Session,
    rx: Receiver<LobbyEvent>,
    room: Option<RoomSnapshot>,
    plan: Option<LaunchPlan>,
    closed: Option<String>,
}

impl Peer {
    fn new(name: &'static str, session: Session, rx: Receiver<LobbyEvent>) -> Peer {
        Peer { name, session, rx, room: None, plan: None, closed: None }
    }

    fn take(&mut self, event: LobbyEvent) {
        match event {
            LobbyEvent::Room(room) => self.room = Some(room),
            LobbyEvent::Launch(plan) => self.plan = Some(plan),
            LobbyEvent::Closed { reason } => self.closed = Some(reason),
        }
    }

    /// Everything that arrived, waiting up to `wait` for something.
    fn pump(&mut self, wait: Duration) {
        loop {
            match self.rx.try_recv() {
                Ok(event) => self.take(event),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => return,
            }
        }
        if let Ok(event) = self.rx.recv_timeout(wait) {
            self.take(event);
        }
    }

    fn seat_of(&self, id: Option<u32>) -> Option<(Seat, bool)> {
        let room = self.room.as_ref()?;
        room.members.iter().find(|m| Some(m.id) == id).map(|m| (m.seat, m.ready))
    }

    fn me(&self) -> Option<u32> {
        self.room.as_ref().map(|r| r.you)
    }
}

fn until(home: &mut Peer, away: &mut Peer, what: &str, seconds: u64, done: impl Fn(&Peer, &Peer) -> bool) -> Result<(), String> {
    let start = Instant::now();
    loop {
        home.pump(Duration::from_millis(25));
        away.pump(Duration::from_millis(25));
        if done(home, away) {
            return Ok(());
        }
        for peer in [&*home, &*away] {
            if let Some(reason) = &peer.closed {
                return Err(format!("{} was put out of the room while waiting for {what}: {reason}", peer.name));
            }
        }
        if start.elapsed() > Duration::from_secs(seconds) {
            return Err(format!("no {what} after {seconds} s"));
        }
    }
}

/// Two free UDP ports in a row for the engines, from a base that changes from run to run: a leftover peer of an
/// earlier run must not reach this one.
fn free_ports() -> Result<u16, String> {
    let seed = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.subsec_nanos()) ^ std::process::id().rotate_left(16);
    for i in 0..200u32 {
        let base = 20_000 + (seed.wrapping_add(i.wrapping_mul(7919)).wrapping_mul(2_654_435_761) % 20_000) as u16 * 2;
        if UdpSocket::bind(("127.0.0.1", base)).is_ok() && UdpSocket::bind(("127.0.0.1", base + 1)).is_ok() {
            return Ok(base);
        }
    }
    Err("no two free UDP ports in a row on 127.0.0.1".into())
}

fn mentions(file: &Path, what: &[u8]) -> bool {
    fs::read(file).is_ok_and(|bytes| bytes.windows(what.len()).any(|w| w == what))
}

/// What each seat presses (NES_NET_TEST_INPUT: "tick PAD GAME", held until the next line). With `--match` the session
/// starts at the kick-off, so there are no menus to go through: from tick 60 each seat runs, dribbles, passes and
/// shoots or tackles on its own beat (the beats of tools/netplay_loopback.ps1) until `until`, never pressing Start or
/// Select. The engine takes at most 4096 lines, every tick after the one before.
pub fn seat_script(slot: u8, until: u32) -> String {
    fn pad(names: &str) -> u8 {
        let bit = |name: &str| match name {
            "A" => 0x80,
            "B" => 0x40,
            "UP" => 0x08,
            "DOWN" => 0x04,
            "LEFT" => 0x02,
            "RIGHT" => 0x01,
            _ => 0,
        };
        names.split('+').fold(0, |pad, name| pad | bit(name))
    }
    let beat: &[(u32, &str)] = if slot == 0 {
        &[(0, "RIGHT"), (40, "RIGHT+B"), (46, "RIGHT"), (80, "UP+RIGHT"), (110, "A"), (116, "DOWN"), (150, "")]
    } else {
        &[(10, "LEFT"), (60, "LEFT+B"), (66, "DOWN+LEFT"), (100, "A"), (106, "UP"), (140, "")]
    };
    let mut steps = Vec::new();
    let mut from = 60;
    while from < until && steps.len() + beat.len() < 4000 {
        steps.extend(beat.iter().map(|&(t, names)| (from + t, names)));
        from += 160;
    }
    let mut text = String::from("# tick pad game\r\n");
    for (tick, names) in steps {
        text.push_str(&format!("{tick} {:02X} 0\r\n", pad(names)));
    }
    text
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &to.join(entry.file_name()))?;
        } else {
            fs::copy(entry.path(), to.join(entry.file_name()))?;
        }
    }
    Ok(())
}

/// A folder of the peer's own, as tools/netplay_loopback.ps1 makes it: the engine, its DLLs, config.ini, mods\ and
/// the game compiled on this PC (game\native-*); what an engine writes beside itself stays its own.
fn copy_peer(root: &Path, engine: &Engine, dir: &Path) -> Result<PathBuf, String> {
    let fail = |e: std::io::Error| format!("cannot copy the engine into {}: {e}", dir.display());
    fs::create_dir_all(dir).map_err(fail)?;
    let exe = dir.join(engine.exe.file_name().unwrap_or_default());
    fs::copy(&engine.exe, &exe).map_err(fail)?;
    for entry in fs::read_dir(&engine.dir).map_err(fail)?.filter_map(Result::ok) {
        let path = entry.path();
        if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("dll")) {
            fs::copy(&path, dir.join(entry.file_name())).map_err(fail)?;
        }
    }
    if engine.config().is_file() {
        fs::copy(engine.config(), dir.join("config.ini")).map_err(fail)?;
    }
    if engine.dir.join("mods").is_dir() {
        copy_tree(&engine.dir.join("mods"), &dir.join("mods")).map_err(fail)?;
    }
    for entry in fs::read_dir(root.join("game")).into_iter().flatten().filter_map(Result::ok) {
        if entry.file_type().is_ok_and(|t| t.is_dir()) && entry.file_name().to_string_lossy().starts_with("native-") {
            copy_tree(&entry.path(), &dir.join("game").join(entry.file_name())).map_err(fail)?;
        }
    }
    Ok(exe)
}

fn remove_dir(dir: &Path) {
    for _ in 0..20 {
        if fs::remove_dir_all(dir).is_ok() || !dir.exists() {
            return;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn plan_line(plan: &LaunchPlan) -> String {
    let env: Vec<String> = plan.env.iter().map(|(k, v)| format!("{k}={v}")).collect();
    format!("slot {}: {}", plan.slot, env.join(" "))
}

struct Run {
    codes: Vec<Option<i32>>,
    logs: Vec<PathBuf>,
    seconds: u64,
}

fn run_engines(root: &Path, engine: &Engine, settings: &settings::Settings, plans: &[&LaunchPlan], ticks: u32) -> Result<Run, String> {
    let work = root.join("launcher-data").join("netplay-selftest");
    remove_dir(&work);
    let diagnostics = root.join("diagnostics");
    fs::create_dir_all(&diagnostics).map_err(|e| format!("{}: {e}", diagnostics.display()))?;
    let stamp = win::local_stamp();
    let cartridge = root.join(rom::CARTRIDGE).display().to_string();
    let mut children: Vec<Child> = Vec::new();
    let mut logs = Vec::new();
    let started = (|| {
        for plan in plans {
            let dir = work.join(format!("peer{}", plan.slot));
            let exe = copy_peer(root, engine, &dir)?;
            let seat = dir.join("seat.txt");
            fs::write(&seat, seat_script(plan.slot, ticks + 600)).map_err(|e| format!("{}: {e}", seat.display()))?;
            let log = diagnostics.join(format!("netplay-selftest-{stamp}-slot{}.log", plan.slot));
            let mut env = plan.env.clone();
            env.extend(
                [
                    ("SDL_VIDEODRIVER", "dummy".to_string()),
                    ("SDL_AUDIODRIVER", "dummy".to_string()),
                    ("NES_NET_TEST_PAD", plan.slot.to_string()),
                    ("NES_NET_TEST_INPUT", seat.display().to_string()),
                    ("NES_NET_MATCH_TICKS", ticks.to_string()),
                    ("NES_NET_SHOT_TICK", (ticks - SHOT_BEFORE_END).to_string()),
                ]
                .map(|(k, v)| (k.to_string(), v)),
            );
            let args = engine::online_args(settings, &cartridge, &plan.rules);
            println!("engine   peer {}: {} -> {}", plan.slot, args[1..].join(" "), log.display());
            children.push(engine::start(&exe, &args, &dir, &env, Some(&log)).map_err(|e| format!("the engine did not start: {e}"))?);
            logs.push(log);
        }
        Ok::<(), String>(())
    })();
    let limit = Duration::from_secs(u64::from(ticks) / 60 + 90);
    let start = Instant::now();
    let mut codes: Vec<Option<i32>> = vec![None; children.len()];
    if started.is_ok() {
        while codes.iter().any(Option::is_none) && start.elapsed() < limit {
            for (child, code) in children.iter_mut().zip(codes.iter_mut()) {
                if code.is_none() {
                    if let Ok(Some(status)) = child.try_wait() {
                        *code = Some(status.code().unwrap_or(-1));
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    for (child, code) in children.iter_mut().zip(codes.iter()) {
        if code.is_none() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    remove_dir(&work);
    let _ = fs::remove_dir(root.join("launcher-data"));
    started?;
    Ok(Run { codes, logs, seconds: start.elapsed().as_secs() })
}

/// `name=<number>` in the last `NETPLAY_DRIVER` line of a log.
fn driver(log: &str, name: &str) -> Option<u64> {
    let line = log.lines().rfind(|l| l.starts_with("NETPLAY_DRIVER "))?;
    line.split_whitespace().find_map(|w| w.strip_prefix(name)?.strip_prefix('=')?.parse().ok())
}

fn verdict(run: &Run, ticks: u32) -> Result<String, String> {
    let shot = ticks - SHOT_BEFORE_END;
    let texts: Vec<String> = run.logs.iter().map(|l| String::from_utf8_lossy(&fs::read(l).unwrap_or_default()).into_owned()).collect();
    if !texts.iter().any(|t| t.contains("nes_netplay")) {
        return Err("the engines ran but never started netplay: this engine ignores NES_NETPLAY".into());
    }
    let mut why = Vec::new();
    let mut digests = Vec::new();
    let number = |n: Option<u64>| n.map_or("-".to_string(), |n| n.to_string());
    println!("result   peer exit  connected drained digest@{shot} episodes resim desyncs forks ticks");
    for (slot, (code, text)) in run.codes.iter().zip(&texts).enumerate() {
        let connected = text.contains("boot barrier passed");
        let drained = text.contains("RB quiesced");
        let digest = engine::tick_digest(text, shot);
        let desyncs = driver(text, "desyncs");
        let forks = text.lines().filter(|l| l.contains(" FORK ")).count();
        println!(
            "result   {slot:<4} {:<5} {:<9} {:<7} {:<10} {:<8} {:<5} {:<7} {:<5} {}",
            code.map_or("-".to_string(), |c| c.to_string()),
            connected,
            drained,
            digest.as_deref().unwrap_or("none"),
            number(driver(text, "episodes")),
            number(driver(text, "resim_ticks")),
            number(desyncs),
            forks,
            number(driver(text, "sim")),
        );
        for pattern in ["nsr: ", "match refused", "peer gone", "peers not connected", "start refused", "BOOT DIGEST MISMATCH", " FORK ", "RB quiesce TIMED OUT"] {
            for line in text.lines().filter(|l| l.contains(pattern)).take(2) {
                println!("         peer {slot}: {}", line.trim());
            }
        }
        match code {
            None => why.push(format!("peer {slot} did not quit by itself (stopped after {} s)", run.seconds)),
            Some(0) => {}
            Some(c) => why.push(format!("peer {slot} exited with {c} ({})", engine::outcome(*c, text))),
        }
        if !connected {
            why.push(format!("peer {slot} never started the match"));
        }
        if !drained {
            why.push(format!("peer {slot} did not drain the match"));
        }
        if digest.is_none() {
            why.push(format!("peer {slot} logged no digest for tick {shot}"));
        }
        if forks > 0 || desyncs.is_some_and(|d| d > 0) {
            why.push(format!("peer {slot} saw the states differ"));
        }
        digests.push(digest);
    }
    if let (Some(Some(a)), Some(Some(b))) = (digests.first(), digests.get(1)) {
        if a != b {
            why.push(format!("the digests of tick {shot} differ ({a} and {b})"));
        }
    }
    if !why.is_empty() {
        return Err(why.join("; "));
    }
    Ok(format!("both peers drained the match and quit cleanly; tick {shot} is {} on both ({} s)", digests[0].as_deref().unwrap_or_default(), run.seconds))
}

fn test(root: &Path, ticks: u32) -> Result<String, String> {
    let engine = Engine::detect(root);
    if engine.kind == Kind::Missing {
        return Err(format!("no engine in {} (engine\\NekketsuSoccer.exe or nes_game.exe)", root.display()));
    }
    if !rom::is_game(&root.join(rom::CARTRIDGE), crate::NSR_ROM_SHA1) {
        return Err("game\\cartridge.nes is missing or is not the game: start the launcher once and choose your copy".into());
    }
    let build = engine::build_id(&engine.exe).map_err(|e| format!("{}: {e}", engine.exe.display()))?;
    let netplay = mentions(&engine.exe, b"NES_NETPLAY");
    let direct = mentions(&engine.exe, b"--match");
    println!(
        "engine   {} ({}), build {build}{}{}",
        engine.exe.display(),
        engine.kind_name(),
        if netplay { "" } else { ", WITHOUT netplay" },
        if direct { "" } else { ", WITHOUT --match" }
    );
    let settings = settings::Files::new(root, engine.config()).load();
    let base = crate::lobby::rules_of(&settings);
    let rules_for = |(home_team, away_team, ground): (u8, u8, u8)| Rules { home_team, away_team, ground, ..base.clone() };
    let game_port = free_ports()?;
    let config = ServerConfig {
        room_name: "Self-test".into(),
        host_name: "Home".into(),
        lobby_port: 0,
        game_port,
        build: build.clone(),
        rules: rules_for(MATCHES[0]),
        advertise: false,
    };
    let server = Server::start_on(config, Ipv4Addr::LOCALHOST).map_err(|e| format!("the room did not open: {e}"))?;
    let port = server.local_addr().port();
    println!(
        "lobby    room on 127.0.0.1:{port}, engines on UDP {game_port} and {}; rules: {:?}, input delay {}, {}",
        game_port + 1,
        base.mode,
        base.input_delay,
        if base.remove_slowdown { "steady pace" } else { "console pace" }
    );
    let (tx, rx) = channel();
    let mut home = Peer::new("Home", server.host_session("Home", tx).map_err(|e| format!("the host could not join: {e}"))?, rx);
    let (tx, rx) = channel();
    let session = Session::connect(&format!("127.0.0.1:{port}"), "Away", &build, tx).map_err(|e| format!("Away could not join: {e}"))?;
    let mut away = Peer::new("Away", session, rx);
    let outcome = (|| {
        until(&mut home, &mut away, "two members", 10, |h, a| h.room.as_ref().is_some_and(|r| r.members.len() >= 2) && a.room.is_some())?;
        home.session.set_seat(Seat::Home);
        away.session.set_seat(Seat::Away);
        until(&mut home, &mut away, "the seats", 10, |h, a| {
            h.seat_of(h.me()).is_some_and(|(s, _)| s == Seat::Home) && h.seat_of(a.me()).is_some_and(|(s, _)| s == Seat::Away)
        })?;
        let mut last_session = None;
        let mut played = Vec::new();
        for (n, &matchup) in MATCHES.iter().enumerate() {
            let label = format!("match {} (--match {},{},{})", n + 1, matchup.0, matchup.1, matchup.2);
            let set = |r: &RoomSnapshot| (r.rules.home_team, r.rules.away_team, r.rules.ground) == matchup;
            if n > 0 {
                home.session.set_rules(rules_for(matchup));
            }
            (home.plan, away.plan) = (None, None);
            until(&mut home, &mut away, "the teams and pitch of the match", 10, |h, a| h.room.as_ref().is_some_and(set) && a.room.as_ref().is_some_and(set))?;
            home.session.set_ready(true);
            away.session.set_ready(true);
            until(&mut home, &mut away, "both ready", 10, |h, a| {
                h.room.as_ref().is_some_and(set) && h.seat_of(h.me()).is_some_and(|(_, r)| r) && h.seat_of(a.me()).is_some_and(|(_, r)| r)
            })?;
            println!("lobby    {label}: Home and Away seated and ready; kickoff");
            home.session.kickoff();
            until(&mut home, &mut away, "launch plans", 20, |h, a| h.plan.is_some() && a.plan.is_some())?;
            let plans = [home.plan.as_ref().unwrap(), away.plan.as_ref().unwrap()];
            for plan in plans {
                println!("plan     {}", plan_line(plan));
            }
            if plans[0].slot == plans[1].slot || plans[0].session_id != plans[1].session_id {
                return Err(format!("{label}: the two launch plans do not make one match (same slot, or different sessions)"));
            }
            if last_session == Some(plans[0].session_id) {
                return Err(format!("{label}: the room gave it the session id of the match before"));
            }
            last_session = Some(plans[0].session_id);
            for plan in plans {
                crate::lobby::check_plan(plan).map_err(|odd| format!("{label}: the launcher would refuse the plan of slot {}: {odd}", plan.slot))?;
                if (plan.rules.home_team, plan.rules.away_team, plan.rules.ground) != matchup {
                    return Err(format!("{label}: the plan of slot {} has other teams or another pitch: {:?}", plan.slot, plan.rules));
                }
            }
            if !netplay {
                return Err(format!("the lobby works, but {} was built without netplay: it ignores NES_NETPLAY", engine.exe.display()));
            }
            if !direct {
                return Err(format!("the lobby works, but {} does not know --match yet (contract §6)", engine.exe.display()));
            }
            println!("engines  {label}: {ticks} ticks, digest of tick {}", ticks - SHOT_BEFORE_END);
            let run = run_engines(root, &engine, &settings, &plans, ticks)?;
            let outcomes: Vec<String> = run
                .logs
                .iter()
                .zip(&run.codes)
                .map(|(l, c)| engine::outcome(c.unwrap_or(1), &String::from_utf8_lossy(&fs::read(l).unwrap_or_default())))
                .collect();
            home.session.match_over(&outcomes[0]);
            away.session.match_over(&outcomes[1]);
            let result = verdict(&run, ticks).map_err(|why| format!("{label}: {why}"))?;
            until(&mut home, &mut away, "the room back after the match", 10, |h, _| {
                h.room.as_ref().is_some_and(|r| r.phase == nsr_lobby::Phase::Lobby && r.matches_played as usize > n)
            })?;
            if let Some(line) = home.room.as_ref().and_then(|room| room.chat.iter().rev().find(|c| c.system)) {
                println!("lobby    {}", line.text);
            }
            println!("ok       {label}: {result}");
            played.push(format!("{},{},{}", matchup.0, matchup.1, matchup.2));
        }
        Ok(format!("{} matches ({}): both peers of each drained it and quit cleanly with the same digest", played.len(), played.join(" then ")))
    })();
    away.session.leave();
    home.session.leave();
    server.shutdown();
    outcome
}

/// Prints the run and PASS or FAIL; the exit code is 0 for a pass.
pub fn run(root: &Path, ticks: u32) -> i32 {
    println!("netplay self-test in {}, {} matches of {ticks} ticks", root.display(), MATCHES.len());
    let outcome = catch_unwind(AssertUnwindSafe(|| test(root, ticks))).unwrap_or_else(|panic| {
        let why = panic.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| panic.downcast_ref::<String>().cloned()).unwrap_or_default();
        Err(format!("the lobby failed: {why}"))
    });
    match outcome {
        Ok(what) => {
            println!("PASS: {what}");
            0
        }
        Err(why) => {
            println!("FAIL: {why}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seat_scripts_play_from_the_kick_off() {
        let home = seat_script(0, 2700 + 600);
        let away = seat_script(1, 2700 + 600);
        let lines = |s: &str| s.lines().skip(1).map(str::to_string).collect::<Vec<_>>();
        assert_eq!(&lines(&home)[..8], ["60 01 0", "100 41 0", "106 01 0", "140 09 0", "170 80 0", "176 04 0", "210 00 0", "220 01 0"]);
        assert_eq!(&lines(&away)[..7], ["70 02 0", "120 42 0", "126 06 0", "160 80 0", "166 08 0", "200 00 0", "230 02 0"]);
        for script in [&home, &away] {
            let ticks: Vec<u32> = lines(script).iter().map(|l| l.split(' ').next().unwrap().parse().unwrap()).collect();
            assert!(ticks.windows(2).all(|w| w[0] < w[1]) && ticks.len() < 4096);
            // Start (0x10) or Select (0x20) would pause the match or change it.
            assert!(lines(script).iter().all(|l| u8::from_str_radix(l.split(' ').nth(1).unwrap(), 16).unwrap() & 0x30 == 0));
        }
        assert!(seat_script(0, MAX_TICKS + 600).lines().count() < 4096);
    }
}
