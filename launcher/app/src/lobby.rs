//! The LAN lobby (crate nsr_lobby) in the window: browsing, hosting, joining, the room's events for the page, and
//! the engine each seated player starts when the host kicks off (the contract's §2 "Online").
use crate::app::{emit_status, hide, lock, show, Exited, Shared};
use crate::engine::{self, Kind};
use crate::settings::{GROUNDS, TEAMS};
use crate::{rom, win};
use nsr_lobby::{Browser, LaunchPlan, LobbyEvent, NetMode, RoomInfo, RoomSnapshot, Rules, Seat, Server, ServerConfig, Session};
use serde::Serialize;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::SocketAddrV4;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const NOT_IN_ROOM: &str = "You are not in a room.";
pub const NO_ENGINE: &str = "The game's engine is missing. Make sure you extracted the whole folder.";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    pub room_code: String,
    pub addresses: Vec<String>,
    pub port: u16,
}

#[derive(Clone, Debug, Serialize)]
struct MatchEvent {
    phase: &'static str,
    slot: Option<u8>,
    reason: Option<String>,
    score: Option<[u8; 2]>,
}

#[derive(Default)]
struct Room {
    /// Bumped whenever the room changes hands: events of an older session are not this room's.
    generation: u64,
    session: Option<Session>,
    server: Option<Server>,
    snapshot: Option<RoomSnapshot>,
}

#[derive(Default)]
pub struct Lobby {
    room: Mutex<Room>,
    browser: Mutex<Option<Browser>>,
    browsing: Arc<AtomicU64>,
    matches: Mutex<Matches>,
}

/// The session ids of the match whose engine runs now and of the last match this launcher started.
#[derive(Default)]
struct Matches {
    running: Option<u32>,
    last: Option<u32>,
}

/// While a match's thread runs: then `Matches::running` is cleared, whatever happened in it.
struct Running<'a>(&'a Mutex<Matches>);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        lock(self.0).running = None;
    }
}

/// The launcher hidden while an engine plays; dropping it shows the window again, whatever happened meanwhile.
struct Hidden<'a>(&'a AppHandle);

impl<'a> Hidden<'a> {
    fn new(app: &'a AppHandle) -> Hidden<'a> {
        hide(app);
        Hidden(app)
    }
}

impl Drop for Hidden<'_> {
    fn drop(&mut self) {
        show(self.0);
    }
}

/// What a plan must look like before an engine is started with it (the contract's §2); the lobby checks it too.
pub(crate) fn check_plan(plan: &LaunchPlan) -> Result<(), String> {
    if plan.slots != nsr_lobby::SLOTS || plan.slot >= plan.slots {
        return Err(format!("slot {} of {}", plan.slot, plan.slots));
    }
    if !(2..=i32::MAX as u32).contains(&plan.session_id) {
        return Err(format!("session id {}", plan.session_id));
    }
    check_match(&plan.rules)?;
    for (what, addr) in [("bind", &plan.bind), ("peer", &plan.peer)] {
        if addr.parse::<SocketAddrV4>().map_or(true, |a| a.port() == 0) {
            return Err(format!("{what} address {addr:?}"));
        }
    }
    let want = [
        ("NES_NETPLAY", "1".to_string()),
        ("NES_NET_SLOTS", plan.slots.to_string()),
        ("NES_NET_SLOT", plan.slot.to_string()),
        ("NES_NET_SESSION_ID", plan.session_id.to_string()),
        ("NES_NET_BIND", plan.bind.clone()),
        ("NES_NET_PEER", plan.peer.clone()),
        ("NES_NET_EXIT_ON_RETURN", "1".to_string()),
    ];
    for (key, value) in &want {
        if !plan.env.iter().any(|(k, v)| k == key && v == value) {
            return Err(format!("{key} is not {value}"));
        }
    }
    // Only the engine's netplay settings, never its test knobs (they read and write files) nor anything else.
    const TEST_KNOBS: [&str; 5] = ["NES_NET_TEST_", "NES_NET_SHOT_", "NES_NET_FINAL_STATE", "NES_NET_SCREENSHOT", "NES_NET_MATCH_TICKS"];
    for (key, value) in &plan.env {
        let named = (key == "NES_NETPLAY" || key.starts_with("NES_NET_")) && key.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_');
        if !named || TEST_KNOBS.iter().any(|t| key.starts_with(t)) || value.is_empty() || value.len() > 64 || value.chars().any(char::is_control) {
            return Err(format!("environment {key}={value:?}"));
        }
    }
    Ok(())
}

/// Whether this launcher starts an engine for `plan`: never a second one beside the one of a running match, nor
/// the same match twice.
fn admit(matches: &Mutex<Matches>, plan: &LaunchPlan) -> Result<(), String> {
    check_plan(plan).map_err(|odd| format!("not a plan for this engine: {odd}"))?;
    let mut m = lock(matches);
    if let Some(running) = m.running {
        return Err(format!("the engine of match {running} is still running"));
    }
    if m.last == Some(plan.session_id) {
        return Err(format!("match {} was started already", plan.session_id));
    }
    m.running = Some(plan.session_id);
    m.last = Some(plan.session_id);
    Ok(())
}

/// A line in diagnostics\launcher.log.
fn note(root: &Path, line: &str) {
    let dir = root.join("diagnostics");
    let file = std::fs::create_dir_all(&dir).and_then(|_| std::fs::OpenOptions::new().create(true).append(true).open(dir.join("launcher.log")));
    if let Ok(mut file) = file {
        let _ = writeln!(file, "{} {line}", win::local_stamp());
    }
}

/// Calls into nsr_lobby; a panic there becomes an error for the page instead of a dead launcher.
fn guard<T>(what: &str, f: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(f)).map_err(|panic| {
        let why = panic.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| panic.downcast_ref::<String>().cloned()).unwrap_or_default();
        format!("The lobby failed ({what}: {why}).")
    })
}

/// The engine's build id, which the room checks; an error when there is no engine to play with.
fn build_of(shared: &Shared) -> Result<String, String> {
    let build = shared.build();
    if build.is_empty() {
        return Err(NO_ENGINE.into());
    }
    Ok(build)
}

/// The rules of a room this player opens: the [Netplay] settings, and the favourite team at Home (the host usually
/// sits there) against the usual opponent, on the first pitch.
pub fn rules_of(settings: &crate::settings::Settings) -> Rules {
    let favourite = settings.netplay.team.min(TEAMS - 1);
    Rules {
        mode: if settings.netplay.mode == "delay" { NetMode::Delay } else { NetMode::Rollback },
        input_delay: settings.netplay.delay.min(10),
        remove_slowdown: settings.remove_slowdown,
        home_team: favourite,
        away_team: if favourite == 1 { 0 } else { 1 },
        ground: 0,
        ..Rules::default()
    }
}

/// Teams and pitch the game has (contract §6).
fn check_match(rules: &Rules) -> Result<(), String> {
    if !nsr_lobby::valid_plan(rules.home_plan) || !nsr_lobby::valid_plan(rules.away_plan) {
        return Err("Invalid game plan.".into());
    }
    for (what, value, count) in [("home team", rules.home_team, TEAMS), ("away team", rules.away_team, TEAMS), ("pitch", rules.ground, GROUNDS)] {
        if u32::from(value) >= u32::from(count) {
            return Err(format!("There is no {what} {value} (0 to {}).", count - 1));
        }
    }
    Ok(())
}

pub fn browse(app: &AppHandle, shared: &Arc<Shared>, on: bool) -> Result<(), String> {
    let mut browser = lock(&shared.lobby.browser);
    let generation = shared.lobby.browsing.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(old) = browser.take() {
        let _ = guard("Browser::stop", || old.stop());
    }
    if !on {
        return Ok(());
    }
    let build = shared.build();
    let (tx, rx) = channel::<Vec<RoomInfo>>();
    let started = guard("Browser::start", || Browser::start(&build, tx))?;
    *browser = Some(started.map_err(|e| format!("The rooms on the network cannot be listed: {e}"))?);
    let (app, browsing) = (app.clone(), shared.lobby.browsing.clone());
    std::thread::spawn(move || {
        coalesce(rx, ROOMS_EVERY, || browsing.load(Ordering::SeqCst) == generation, |mut rooms| {
            rooms.truncate(MAX_ROOMS);
            let _ = app.emit("lobby-rooms", rooms);
        })
    });
    Ok(())
}

/// The page gets the room list at most this often.
const ROOMS_EVERY: Duration = Duration::from_millis(250);
/// More rooms than any LAN has: a flood of announcements stays a short list.
const MAX_ROOMS: usize = 64;

/// Hands `emit` only the newest of what arrives on `rx`, at most once per `every`: whatever queued up meanwhile is
/// dropped, so a flood never piles up behind the page. Ends when the channel closes or `wanted` says no more.
fn coalesce<T>(rx: Receiver<T>, every: Duration, wanted: impl Fn() -> bool, mut emit: impl FnMut(T)) {
    let mut sent: Option<Instant> = None;
    while let Ok(mut latest) = rx.recv() {
        if let Some(due) = sent.map(|at| at + every) {
            while let Some(left) = due.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) {
                match rx.recv_timeout(left) {
                    Ok(newer) => latest = newer,
                    Err(_) => break,
                }
            }
        }
        while let Ok(newer) = rx.try_recv() {
            latest = newer;
        }
        if !wanted() {
            return;
        }
        emit(latest);
        sent = Some(Instant::now());
    }
}

fn install(app: &AppHandle, shared: &Arc<Shared>, session: Session, server: Option<Server>, rx: Receiver<LobbyEvent>) {
    let generation = {
        let mut room = lock(&shared.lobby.room);
        room.generation += 1;
        room.session = Some(session);
        room.server = server;
        room.snapshot = None;
        room.generation
    };
    let (app, shared) = (app.clone(), shared.clone());
    std::thread::spawn(move || forward(app, shared, generation, rx));
}

fn forward(app: AppHandle, shared: Arc<Shared>, generation: u64, rx: Receiver<LobbyEvent>) {
    for event in rx {
        match event {
            LobbyEvent::Room(snapshot) => {
                {
                    let mut room = lock(&shared.lobby.room);
                    if room.generation != generation {
                        continue;
                    }
                    room.snapshot = Some(snapshot.clone());
                }
                let _ = app.emit("lobby-room", snapshot);
            }
            LobbyEvent::Launch(plan) => {
                let summary = format!("match {} slot {} bind {} peer {}", plan.session_id, plan.slot, plan.bind, plan.peer);
                if lock(&shared.lobby.room).generation != generation {
                    note(&shared.root, &format!("launch ignored ({summary}): it came from a room this launcher has left"));
                    continue;
                }
                if let Err(why) = admit(&shared.lobby.matches, &plan) {
                    note(&shared.root, &format!("launch ignored ({summary}): {why}"));
                    continue;
                }
                note(&shared.root, &format!("launch ({summary})"));
                let (app2, shared2) = (app.clone(), shared.clone());
                if let Err(e) = std::thread::Builder::new().name("match".into()).spawn(move || online_match(&app2, &shared2, generation, plan)) {
                    lock(&shared.lobby.matches).running = None;
                    note(&shared.root, &format!("launch not started ({summary}): {e}"));
                }
            }
            LobbyEvent::Closed { reason } => {
                let (session, server) = {
                    let mut room = lock(&shared.lobby.room);
                    if room.generation != generation {
                        continue;
                    }
                    room.generation += 1;
                    room.snapshot = None;
                    (room.session.take(), room.server.take())
                };
                if let Some(server) = server {
                    let _ = guard("Server::shutdown", || server.shutdown());
                }
                drop(session);
                let _ = app.emit("lobby-closed", serde_json::json!({ "reason": reason }));
                let _ = app.emit("lobby-room", None::<RoomSnapshot>);
            }
        }
    }
}

pub fn host(app: &AppHandle, shared: &Arc<Shared>, room_name: &str) -> Result<HostInfo, String> {
    let build = build_of(shared)?;
    let settings = shared.settings();
    leave(app, shared, true);
    let name = settings.netplay.name.clone();
    let room_name = crate::settings::clean_name(room_name);
    let config = ServerConfig {
        room_name: if room_name.is_empty() { format!("{name}'s room") } else { room_name },
        host_name: name.clone(),
        lobby_port: settings.netplay.lobby_port,
        game_port: settings.netplay.game_port,
        build,
        rules: rules_of(&settings),
        advertise: true,
    };
    let server = guard("Server::start", || Server::start(config))?.map_err(|e| format!("The room could not be opened: {e}"))?;
    let (tx, rx) = channel();
    let session = guard("Server::host_session", || server.host_session(&name, tx))
        .and_then(|s| s.map_err(|e| format!("The room could not be opened: {e}")))
        .and_then(|session| {
            let info = guard("Server addresses", || HostInfo { room_code: server.room_code(), addresses: server.addresses(), port: server.local_addr().port() })?;
            Ok((session, info))
        });
    match session {
        Ok((session, info)) => {
            install(app, shared, session, Some(server), rx);
            Ok(info)
        }
        Err(why) => {
            let _ = guard("Server::shutdown", || server.shutdown());
            Err(why)
        }
    }
}

pub fn join(app: &AppHandle, shared: &Arc<Shared>, target: &str) -> Result<(), String> {
    let build = build_of(shared)?;
    let target = target.trim();
    if target.is_empty() {
        return Err("Type the host's address or the room's code.".into());
    }
    let name = shared.settings().netplay.name;
    leave(app, shared, true);
    let (tx, rx) = channel();
    let session = guard("Session::connect", || Session::connect(target, &name, &build, tx))?.map_err(|e| format!("The room could not be joined: {e}"))?;
    install(app, shared, session, None, rx);
    Ok(())
}

/// Leaves the room; the host's leaving closes it.
pub fn leave(app: &AppHandle, shared: &Arc<Shared>, tell_page: bool) {
    let (session, server) = {
        let mut room = lock(&shared.lobby.room);
        room.generation += 1;
        room.snapshot = None;
        (room.session.take(), room.server.take())
    };
    let had = session.is_some();
    if let Some(session) = &session {
        let _ = guard("Session::leave", || session.leave());
    }
    if let Some(server) = &server {
        let _ = guard("Server::shutdown", || server.shutdown());
    }
    if had && tell_page {
        let _ = app.emit("lobby-room", None::<RoomSnapshot>);
    }
}

/// The launcher goes: out of the room, no more browsing.
pub fn close_all(app: &AppHandle, shared: &Arc<Shared>) {
    leave(app, shared, false);
    let _ = browse(app, shared, false);
}

fn with_session<T>(shared: &Shared, what: &str, f: impl FnOnce(&Session, Option<&RoomSnapshot>) -> Result<T, String>) -> Result<T, String> {
    let room = lock(&shared.lobby.room);
    let session = room.session.as_ref().ok_or(NOT_IN_ROOM)?;
    guard(what, || f(session, room.snapshot.as_ref()))?
}

fn host_only(snapshot: Option<&RoomSnapshot>, what: &str) -> Result<(), String> {
    match snapshot {
        Some(s) if s.you != s.host_id => Err(format!("Only the host can {what}.")),
        _ => Ok(()),
    }
}

pub fn seat(shared: &Shared, seat: Seat) -> Result<(), String> {
    with_session(shared, "Session::set_seat", |s, _| {
        s.set_seat(seat);
        Ok(())
    })
}

pub fn ready(shared: &Shared, ready: bool) -> Result<(), String> {
    if ready {
        if shared.engine().kind == Kind::Missing {
            return Err(NO_ENGINE.into());
        }
        if !shared.rom_ready() {
            return Err(crate::app::NO_ROM.into());
        }
    }
    with_session(shared, "Session::set_ready", |s, _| {
        s.set_ready(ready);
        Ok(())
    })
}

pub fn chat(shared: &Shared, text: &str) -> Result<(), String> {
    let text: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>().trim().chars().take(200).collect();
    if text.is_empty() {
        return Ok(());
    }
    with_session(shared, "Session::chat", |s, _| {
        s.chat(&text);
        Ok(())
    })
}

pub fn rules(shared: &Shared, mut rules: Rules) -> Result<(), String> {
    rules.input_delay = rules.input_delay.min(10);
    check_match(&rules)?;
    with_session(shared, "Session::set_rules", |s, snapshot| {
        host_only(snapshot, "change the rules")?;
        s.set_rules(rules);
        Ok(())
    })
}

/// The team of the player's seat: Home picks the home team, Away the away team.
pub fn team(shared: &Shared, team: u8, plan: Option<u32>) -> Result<(), String> {
    if plan.is_some_and(|p| !nsr_lobby::valid_plan(p)) {
        return Err("Invalid game plan.".into());
    }
    if team >= TEAMS {
        return Err(format!("There is no team {team} (0 to {}).", TEAMS - 1));
    }
    with_session(shared, "Session::set_team", |s, snapshot| {
        if let Some(room) = snapshot {
            if room.members.iter().any(|m| m.id == room.you && m.seat == Seat::Bench) {
                return Err("Take the Home or the Away seat to pick a team.".into());
            }
        }
        if let Some(p) = plan { s.set_lineup(team, p); } else { s.set_team(team); }
        Ok(())
    })
}

pub fn kick(shared: &Shared, member: u32) -> Result<(), String> {
    with_session(shared, "Session::kick", |s, snapshot| {
        host_only(snapshot, "send a player away")?;
        s.kick(member);
        Ok(())
    })
}

pub fn kickoff(shared: &Shared) -> Result<(), String> {
    with_session(shared, "Session::kickoff", |s, snapshot| {
        host_only(snapshot, "kick off")?;
        if let Some(room) = snapshot {
            let set = |seat: Seat| room.members.iter().any(|m| m.seat == seat && m.ready);
            if !set(Seat::Home) || !set(Seat::Away) {
                return Err("Home and Away must both be seated and ready.".into());
            }
            if room.phase != nsr_lobby::Phase::Lobby {
                return Err("The match is already starting.".into());
            }
        }
        s.kickoff();
        Ok(())
    })
}

/// The end of the engine's log: enough to tell how the match ended.
fn log_tail(path: &PathBuf) -> String {
    let mut text = Vec::new();
    if let Ok(mut f) = std::fs::File::open(path) {
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        let _ = f.seek(SeekFrom::Start(len.saturating_sub(256 * 1024)));
        let _ = f.read_to_end(&mut text);
    }
    String::from_utf8_lossy(&text).into_owned()
}

fn match_over(shared: &Shared, generation: u64, outcome: &str) {
    let room = lock(&shared.lobby.room);
    if room.generation == generation {
        if let Some(session) = &room.session {
            let _ = guard("Session::match_over", || session.match_over(outcome));
        }
    }
}

/// One seated player's match (admitted by `admit`): the engine as one peer (plan.env), the window hidden until it
/// exits.
fn online_match(app: &AppHandle, shared: &Arc<Shared>, generation: u64, plan: LaunchPlan) {
    let _running = Running(&shared.lobby.matches);
    let slot = Some(plan.slot);
    let _ = app.emit("match", MatchEvent { phase: "starting", slot, reason: None, score: None });
    let engine = shared.engine();
    let started = if engine.kind == Kind::Missing {
        Err(NO_ENGINE.to_string())
    } else if !shared.rom_ready() {
        Err(crate::app::NO_ROM.to_string())
    } else {
        match shared.start_playing() {
            None => Err(crate::app::RUNNING.to_string()),
            Some(running) => {
                let settings = {
                    let _ini = lock(&shared.ini);
                    let files = shared.files();
                    let settings = files.load();
                    let _ = files.scaling(&settings.screen);
                    settings
                };
                let diagnostics = shared.root.join("diagnostics");
                let log = diagnostics.join(format!("netplay-{}-slot{}.log", win::local_stamp(), plan.slot));
                let args = engine::online_args(&settings, rom::CARTRIDGE, &plan.rules);
                let child = std::fs::create_dir_all(&diagnostics).and_then(|_| engine::start(&engine.exe, &args, &shared.root, &plan.env, Some(&log)));
                match child {
                    Ok(child) => Ok((child, log, running)),
                    Err(e) => Err(format!("{} ({e})", engine::DID_NOT_START)),
                }
            }
        }
    };
    match started {
        Err(why) => {
            match_over(shared, generation, "could not start the game");
            let _ = app.emit("match", MatchEvent { phase: "ended", slot, reason: Some(why), score: None });
            let _ = app.emit("engine-exited", Exited { code: 1, back: true, online: true });
        }
        Ok((mut child, log, running)) => {
            let hidden = Hidden::new(app);
            let _ = app.emit("match", MatchEvent { phase: "playing", slot, reason: None, score: None });
            let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(1);
            drop(running);
            let tail = log_tail(&log);
            let outcome = engine::outcome(code, &tail);
            let score = engine::final_score(code, &tail);
            match_over(shared, generation, &outcome);
            drop(hidden);
            let _ = app.emit("match", MatchEvent { phase: "ended", slot, reason: Some(outcome), score });
            let _ = app.emit("engine-exited", Exited { code, back: true, online: true });
        }
    }
    emit_status(app, shared);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(session_id: u32, slot: u8) -> LaunchPlan {
        let bind = format!("127.0.0.1:{}", 47779 + u16::from(slot));
        let peer = format!("127.0.0.1:{}", 47780 - u16::from(slot));
        let env = [
            ("NES_NETPLAY", "1".to_string()),
            ("NES_NET_MODE", "rollback".to_string()),
            ("NES_NET_DELAY", "2".to_string()),
            ("NES_NET_SLOTS", "2".to_string()),
            ("NES_NET_SLOT", slot.to_string()),
            ("NES_NET_SESSION_ID", session_id.to_string()),
            ("NES_NET_BIND", bind.clone()),
            ("NES_NET_PEER", peer.clone()),
            ("NES_NET_EXIT_ON_RETURN", "1".to_string()),
        ]
        .map(|(k, v)| (k.to_string(), v))
        .into();
        LaunchPlan { session_id, slot, slots: 2, bind, peer, rules: Rules::default(), env }
    }

    #[test]
    fn a_flood_of_lists_comes_out_as_the_latest() {
        let (tx, rx) = channel();
        for i in 0..1000 {
            tx.send(i).unwrap();
        }
        drop(tx);
        let mut out = Vec::new();
        coalesce(rx, Duration::from_millis(50), || true, |v| out.push(v));
        assert_eq!(out, [999]);
    }

    #[test]
    fn lists_go_out_a_few_times_a_second_and_the_last_always() {
        let (tx, rx) = channel();
        let producer = std::thread::spawn(move || {
            for i in 0..300 {
                tx.send(i).unwrap();
                std::thread::sleep(Duration::from_millis(1));
            }
        });
        let start = Instant::now();
        let mut out = Vec::new();
        coalesce(rx, Duration::from_millis(100), || true, |v| out.push((v, start.elapsed())));
        producer.join().unwrap();
        assert_eq!(out.last().map(|o| o.0), Some(299));
        assert!(out.windows(2).all(|w| w[0].0 < w[1].0), "{out:?}");
        // At most one list per interval; only the very last one goes out early, when the channel closes.
        assert!(out[..out.len() - 1].windows(2).all(|w| w[1].1 - w[0].1 >= Duration::from_millis(99)), "{out:?}");
        assert!(out.len() as u128 <= start.elapsed().as_millis() / 100 + 2, "{out:?}");
    }

    #[test]
    fn nothing_goes_out_once_not_wanted() {
        let (tx, rx) = channel();
        tx.send(1).unwrap();
        drop(tx);
        let mut out = Vec::new();
        coalesce(rx, Duration::from_millis(10), || false, |v: i32| out.push(v));
        assert!(out.is_empty());
    }

    #[test]
    fn odd_plans_are_refused() {
        assert_eq!(check_plan(&plan(123_456, 1)), Ok(()));
        let mut mirror = plan(8, 1);
        (mirror.rules.home_team, mirror.rules.away_team, mirror.rules.ground) = (TEAMS - 1, TEAMS - 1, GROUNDS - 1);
        assert_eq!(check_plan(&mirror), Ok(()));
        let mut extra = plan(7, 0);
        extra.env.push(("NES_NET_PREDICTION".into(), "6".into()));
        assert_eq!(check_plan(&extra), Ok(()));
        let mut odd: Vec<LaunchPlan> = vec![plan(1, 0), plan(3_000_000_000, 0)];
        for change in 0..9 {
            let mut p = plan(7, 0);
            match change {
                0 => p.slot = 2,
                1 => p.slots = 3,
                2 => p.peer = "somewhere:47780".into(),
                3 => p.env.push(("NSR_NATIVE".into(), r"C:\elsewhere".into())),
                4 => p.env.push(("NES_NET_TEST_INPUT".into(), "seat.txt".into())),
                5 => p.env.retain(|(k, _)| k != "NES_NET_EXIT_ON_RETURN"),
                6 => p.env[6].1 = "10.0.0.9:47779".into(),
                7 => p.rules.away_team = TEAMS,
                _ => p.rules.ground = GROUNDS,
            }
            odd.push(p);
        }
        for p in odd {
            assert!(check_plan(&p).is_err(), "{p:?}");
        }
    }

    #[test]
    fn a_host_plays_its_favourite_team_at_home() {
        let mut s = crate::settings::read(&crate::ini::Ini::new(false), &crate::ini::Ini::new(true));
        let r = rules_of(&s);
        assert_eq!((r.home_team, r.away_team, r.ground), (0, 1, 0), "the contract's defaults");
        s.netplay.team = 1;
        let r = rules_of(&s);
        assert_eq!((r.home_team, r.away_team), (1, 0));
        s.netplay.team = 4;
        let r = rules_of(&s);
        assert_eq!((r.home_team, r.away_team), (4, 1));
    }

    #[test]
    fn one_engine_at_a_time_and_never_the_same_match_twice() {
        let matches = Mutex::new(Matches::default());
        assert_eq!(admit(&matches, &plan(10, 0)), Ok(()));
        assert!(admit(&matches, &plan(11, 0)).unwrap_err().contains("still running"));
        assert!(admit(&matches, &plan(10, 0)).is_err());
        drop(Running(&matches));
        assert!(admit(&matches, &plan(10, 1)).unwrap_err().contains("started already"));
        assert!(admit(&matches, &plan(1, 1)).unwrap_err().contains("not a plan"));
        assert_eq!(admit(&matches, &plan(11, 1)), Ok(()));
    }
}
