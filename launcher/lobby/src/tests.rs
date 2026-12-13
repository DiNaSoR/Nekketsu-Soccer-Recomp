//! The lobby over real sockets on 127.0.0.1: rooms, sessions and browsers together.

use crate::room::{Summary, Timing};
use crate::wire::{self, ClientMsg, Hello, ServerMsg, WirePlan};
use crate::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;
use std::time::{Duration, Instant};

const BUILD: &str = "0123456789ab";
const WAIT: Duration = Duration::from_secs(5);

fn config(room_name: &str) -> ServerConfig {
    ServerConfig {
        room_name: room_name.into(),
        host_name: "Ken".into(),
        lobby_port: 0,
        game_port: DEFAULT_GAME_PORT,
        build: BUILD.into(),
        rules: Rules::default(),
        advertise: false,
    }
}

/// Snappier than the real thing, for tests that wait on the clock.
fn quick() -> Timing {
    Timing {
        heartbeat: Duration::from_millis(100),
        silence: Duration::from_millis(900),
        countdown_step: Duration::from_millis(300),
        handshake: Duration::from_secs(3),
        connect: Duration::from_secs(3),
        poll: Duration::from_millis(20),
        linger: Duration::from_millis(400),
    }
}

/// A room on 127.0.0.1 only.
fn local_room(config: ServerConfig, timing: Timing) -> Server {
    let options = server::Options {
        bind_ip: Ipv4Addr::LOCALHOST,
        discovery_port: DISCOVERY_PORT,
        timing,
        force_relay: false,
        relay_udp: true,
    };
    Server { inner: server::Inner::start(config, options).expect("the room opens") }
}

/// A session, and everything it received.
struct Probe {
    name: String,
    session: Session,
    events: Receiver<LobbyEvent>,
    rooms: Vec<(Instant, RoomSnapshot)>,
    launches: Vec<(Instant, LaunchPlan)>,
    closed: Option<String>,
}

impl Probe {
    fn host(server: &Server, name: &str) -> Probe {
        let (tx, rx) = channel();
        let session = server.host_session(name, tx).expect("the host joins");
        Probe::new(name, session, rx)
    }

    fn join(target: &str, name: &str) -> Probe {
        Probe::try_join(target, name, BUILD, &util::random_hex(1)).expect("the guest joins")
    }

    /// `client`: the launcher's key, which a removal bans.
    fn try_join(target: &str, name: &str, build: &str, client: &str) -> io::Result<Probe> {
        let (tx, rx) = channel();
        let options = session::Options { client: client.into(), host_key: String::new(), timing: Timing::default() };
        let inner = session::Inner::connect(target, name, build, tx, options)?;
        Ok(Probe::new(name, Session { inner }, rx))
    }

    fn new(name: &str, session: Session, events: Receiver<LobbyEvent>) -> Probe {
        Probe { name: name.into(), session, events, rooms: Vec::new(), launches: Vec::new(), closed: None }
    }

    /// Takes one event, if one comes before `deadline`.
    fn pump(&mut self, deadline: Instant) -> bool {
        let Ok(event) = self.events.recv_timeout(deadline.saturating_duration_since(Instant::now())) else {
            return false;
        };
        assert!(self.closed.is_none(), "{}: {event:?} after Closed", self.name);
        match event {
            LobbyEvent::Room(room) => self.rooms.push((Instant::now(), room)),
            LobbyEvent::Launch(plan) => self.launches.push((Instant::now(), plan)),
            LobbyEvent::Closed { reason } => self.closed = Some(reason),
        }
        true
    }

    /// The latest snapshot, once it shows `what`.
    fn room(&mut self, what: &str, shows: impl Fn(&RoomSnapshot) -> bool) -> RoomSnapshot {
        let deadline = Instant::now() + WAIT;
        loop {
            if let Some((_, room)) = self.rooms.last() {
                if shows(room) {
                    return room.clone();
                }
            }
            assert!(self.closed.is_none(), "{}: closed ({:?}) before {what}", self.name, self.closed);
            if !self.pump(deadline) {
                panic!("{}: no snapshot with {what}; the last one: {:#?}", self.name, self.rooms.last());
            }
        }
    }

    fn launch(&mut self) -> (Instant, LaunchPlan) {
        let deadline = Instant::now() + WAIT;
        while self.launches.is_empty() {
            if !self.pump(deadline) {
                panic!("{}: no launch plan", self.name);
            }
        }
        self.launches.remove(0)
    }

    fn closed(&mut self) -> String {
        let deadline = Instant::now() + WAIT;
        while self.closed.is_none() {
            if !self.pump(deadline) {
                panic!("{}: never closed", self.name);
            }
        }
        self.closed.clone().unwrap_or_default()
    }

    /// Takes what arrives during `time`.
    fn settle(&mut self, time: Duration) {
        let deadline = Instant::now() + time;
        while self.pump(deadline) {}
    }

    /// Once closed, its threads end (and with them its socket).
    fn threads_end(&self) {
        let ended = util::wait_until(Duration::from_secs(2), || self.session.inner.threads_running() == 0);
        assert!(ended, "{}: {} threads still running", self.name, self.session.inner.threads_running());
    }
}

fn named<'a>(room: &'a RoomSnapshot, name: &str) -> &'a Member {
    room.members.iter().find(|m| m.name == name).unwrap_or_else(|| panic!("no {name} in {room:#?}"))
}

fn has_line(room: &RoomSnapshot, text: &str) -> bool {
    room.chat.iter().any(|line| line.text == text)
}

fn last_line(room: &RoomSnapshot) -> &str {
    room.chat.last().map(|line| line.text.as_str()).unwrap_or_default()
}

/// The hello, by hand; the room's answer.
fn raw_hello(target: &str, hello: &Hello) -> ServerMsg {
    let stream = TcpStream::connect(target).expect("connects");
    stream.set_read_timeout(Some(WAIT)).unwrap();
    (&stream).write_all(wire::line(hello).unwrap().as_bytes()).unwrap();
    let mut line = String::new();
    BufReader::new(&stream).read_line(&mut line).expect("an answer");
    serde_json::from_str(&line).expect("a lobby message")
}

fn wait_for_list(
    rooms: &Receiver<Vec<RoomInfo>>,
    within: Duration,
    wanted: impl Fn(&[RoomInfo]) -> bool,
) -> Option<Vec<RoomInfo>> {
    let deadline = Instant::now() + within;
    loop {
        match rooms.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(list) if wanted(&list) => return Some(list),
            Ok(_) => {}
            Err(_) => return None,
        }
    }
}

#[test]
fn a_whole_match_over_loopback() {
    let server = local_room(config("Friday night"), Timing::default());
    let port = server.local_addr().port();
    let target = server.local_addr().to_string();
    assert_eq!(target, format!("127.0.0.1:{port}"));
    assert_eq!(server.addresses(), std::slice::from_ref(&target));
    assert_eq!(decode_room_code(&server.room_code()), Some(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)));

    // Three ways in: as the host, by name and by room code.
    let mut ken = Probe::host(&server, "  Ken ");
    let mut ken2 = Probe::join(&format!("localhost:{port}"), "ken");
    let mut ryu = Probe::join(&server.room_code().to_lowercase(), "Ryu the Hurricane Kicker");
    let ryu_name = "Ryu the Hurrican";

    let room = ken.room("three members", |r| r.members.len() == 3);
    let names: Vec<&str> = room.members.iter().map(|m| m.name.as_str()).collect();
    assert_eq!(names, ["Ken", "ken 2", ryu_name]);
    let (ken_id, ken2_id, ryu_id) = (room.members[0].id, room.members[1].id, room.members[2].id);
    assert_eq!((room.you, room.host_id), (ken_id, ken_id));
    assert_eq!(room.members.iter().map(|m| m.is_host).collect::<Vec<_>>(), [true, false, false]);
    assert_eq!(
        (room.room_name.as_str(), room.room_code.clone(), room.build.as_str(), room.phase, room.matches_played),
        ("Friday night", server.room_code(), BUILD, Phase::Lobby, 0)
    );
    assert!(has_line(&room, "Ken opened the room.") && has_line(&room, "ken 2 joined."));
    assert_eq!(ken2.room("three members", |r| r.members.len() == 3).you, ken2_id);
    assert_eq!(ryu.room("three members", |r| r.members.len() == 3).you, ryu_id);

    // Seats: one member each.
    ken2.session.set_seat(Seat::Home);
    ken2.room("ken 2 at Home", |r| named(r, "ken 2").seat == Seat::Home);
    ryu.session.set_seat(Seat::Home);
    ryu.session.set_seat(Seat::Away);
    ken.session.set_seat(Seat::Home);
    ken.session.set_ready(true);
    ken.session.chat("  bench   is fine  ");
    let room = ken.room("Ken's line, Ryu at Away", |r| has_line(r, "bench is fine") && named(r, ryu_name).seat == Seat::Away);
    assert_eq!(named(&room, "ken 2").seat, Seat::Home);
    assert_eq!((named(&room, "Ken").seat, named(&room, "Ken").ready), (Seat::Bench, false));
    let line = room.chat.iter().find(|l| l.text == "bench is fine").unwrap();
    assert_eq!((line.from, line.name.as_str(), line.system), (Some(ken_id), "Ken", false));

    ryu.session.chat(&"x".repeat(500));
    let room = ken2.room("a long line", |r| r.chat.iter().any(|l| l.text.starts_with("xxx")));
    assert_eq!(room.chat.iter().find(|l| l.text.starts_with("xxx")).unwrap().text.len(), MAX_CHAT_CHARS);

    // The host's commands, from a guest, do nothing.
    ryu.session.set_rules(Rules { mode: NetMode::Delay, input_delay: 9, remove_slowdown: false, ..Rules::default() });
    ryu.session.kick(ken2_id);
    ryu.session.kickoff();
    ryu.session.chat("did that work?");
    let room = ken.room("Ryu's question", |r| has_line(r, "did that work?"));
    assert_eq!((room.rules.clone(), room.members.len(), room.phase), (Rules::default(), 3, Phase::Lobby));

    // The host's rules, clamped.
    ken.session.set_rules(Rules { mode: NetMode::Delay, input_delay: 42, remove_slowdown: false, ..Rules::default() });
    let room = ryu.room("the new rules", |r| r.rules.mode == NetMode::Delay);
    assert_eq!(room.rules.input_delay, MAX_INPUT_DELAY);
    assert_eq!(last_line(&room), "The host changed the rules: delay, input delay 10 frames, console slowdown.");
    let rules = Rules { mode: NetMode::Rollback, input_delay: 3, remove_slowdown: true, ..Rules::default() };
    ken.session.set_rules(rules.clone());
    ken2.room("the match's rules", |r| r.rules == rules);

    // Kickoff needs both players ready.
    ken2.session.set_ready(true);
    ken2.room("ken 2 ready", |r| named(r, "ken 2").ready);
    ken.session.kickoff();
    ken.session.chat("too early?");
    assert_eq!(ken.room("too early", |r| has_line(r, "too early?")).phase, Phase::Lobby);
    ryu.session.set_ready(true);
    ken.room("both ready", |r| named(r, ryu_name).ready);

    // 3, 2, 1, a second apart; then the seated players get their plans. (ken 2's events are
    // taken as they come, so their times are right.)
    let kickoff = Instant::now();
    ken.session.kickoff();
    let (home_at, home) = ken2.launch();
    let (_, away) = ryu.launch();
    let mut counted: Vec<(u8, Instant)> = Vec::new();
    for (at, room) in ken2.rooms.iter().filter(|(at, _)| *at >= kickoff) {
        if let Some(n) = room.countdown {
            if counted.last().map(|(last, _)| *last) != Some(n) {
                counted.push((n, *at));
            }
            assert_eq!(room.phase, Phase::Countdown);
        }
    }
    assert_eq!(counted.iter().map(|(n, _)| *n).collect::<Vec<_>>(), [3, 2, 1]);
    for pair in counted.windows(2) {
        let gap = pair[1].1 - pair[0].1;
        assert!(gap > Duration::from_millis(800) && gap < Duration::from_millis(1600), "{gap:?}");
    }
    let launched_after = home_at - kickoff;
    assert!(launched_after > Duration::from_millis(2800) && launched_after < Duration::from_secs(4), "{launched_after:?}");

    assert_eq!(home.session_id, away.session_id);
    assert!((2..=i32::MAX as u32).contains(&home.session_id), "{}", home.session_id);
    assert_eq!((home.slot, away.slot, home.slots, away.slots), (0, 1, SLOTS, SLOTS));
    assert_eq!((home.bind.as_str(), home.peer.as_str()), ("127.0.0.1:47779", "127.0.0.1:47780"));
    assert_eq!((away.bind.as_str(), away.peer.as_str()), (home.peer.as_str(), home.bind.as_str()));
    assert_eq!((&home.rules, &away.rules), (&rules, &rules));
    let env = |plan: &LaunchPlan| plan.env.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>();
    let expected = |slot: u8, bind: &str, peer: &str| {
        vec![
            "NES_NETPLAY=1".to_string(),
            "NES_NET_MODE=rollback".into(),
            "NES_NET_DELAY=3".into(),
            "NES_NET_SLOTS=2".into(),
            format!("NES_NET_SLOT={slot}"),
            format!("NES_NET_SESSION_ID={}", home.session_id),
            format!("NES_NET_BIND={bind}"),
            format!("NES_NET_PEER={peer}"),
            "NES_NET_EXIT_ON_RETURN=1".into(),
        ]
    };
    assert_eq!(env(&home), expected(0, "127.0.0.1:47779", "127.0.0.1:47780"));
    assert_eq!(env(&away), expected(1, "127.0.0.1:47780", "127.0.0.1:47779"));

    let room = ken.room("the match", |r| r.phase == Phase::Playing);
    assert_eq!(room.countdown, None);
    assert!(named(&room, "ken 2").in_match && named(&room, ryu_name).in_match && !named(&room, "Ken").in_match);
    assert!(ken.launches.is_empty(), "the bench does not play");

    // Full time, as both players report it.
    ken2.session.match_over("full time");
    let room = ken.room("ken 2's engine closed", |r| !named(r, "ken 2").in_match);
    assert_eq!(room.phase, Phase::Playing);
    ryu.session.match_over("full time");
    let room = ken.room("back in the lobby", |r| r.phase == Phase::Lobby);
    assert_eq!(room.matches_played, 1);
    assert!(room.members.iter().all(|m| !m.ready && !m.in_match));
    assert_eq!(named(&room, "ken 2").seat, Seat::Home);
    assert_eq!(last_line(&room), format!("Match over (ken 2 vs {ryu_name}): full time."));

    // Every member's ping was measured on the way.
    let room = ken.room("every ping", |r| r.members.iter().all(|m| m.ping_ms.is_some()));
    assert!(room.members.iter().all(|m| m.ping_ms < Some(500)), "{:?}", room.members);

    server.shutdown();
    for probe in [&mut ken, &mut ken2, &mut ryu] {
        assert_eq!(probe.closed(), "The host closed the room.");
    }
}

#[test]
fn the_host_removes_a_launcher_for_good() {
    let server = local_room(config("Kick"), quick());
    let target = server.local_addr().to_string();
    let mut ken = Probe::host(&server, "Ken");
    let mut ryu = Probe::try_join(&target, "Ryu", BUILD, "ryu-launcher").unwrap();
    let mut chun = Probe::try_join(&target, "Chun", BUILD, "chun-launcher").unwrap();
    let room = ken.room("three members", |r| r.members.len() == 3);
    let (ken_id, ryu_id) = (named(&room, "Ken").id, named(&room, "Ryu").id);

    chun.session.kick(ryu_id);
    ken.session.kick(ken_id);
    ken.session.kick(ryu_id);
    assert_eq!(ryu.closed(), "The host removed you from the room.");
    ryu.threads_end();
    let room = chun.room("Ryu gone", |r| r.members.len() == 2);
    assert_eq!(last_line(&room), "Ryu was removed by the host.");
    assert!(room.members.iter().any(|m| m.name == "Ken"), "the host stays");

    let refused = Probe::try_join(&target, "Ryu", BUILD, "ryu-launcher").err().expect("refused");
    assert_eq!((refused.kind(), refused.to_string()), (io::ErrorKind::ConnectionRefused, "The host removed you from this room.".into()));
    let mut other = Probe::try_join(&target, "Ryu", BUILD, "another-launcher").expect("another launcher is welcome");
    other.room("three members again", |r| r.members.len() == 3);
}

#[test]
fn the_countdown_stops_when_a_player_stands_up_or_goes() {
    let server = local_room(config("Cancel"), quick());
    let target = server.local_addr().to_string();
    let mut ken = Probe::host(&server, "Ken");
    let mut ryu = Probe::join(&target, "Ryu");
    let sit_down = |ken: &mut Probe, ryu: &mut Probe| {
        ken.session.set_seat(Seat::Home);
        ryu.session.set_seat(Seat::Away);
        ken.session.set_ready(true);
        ryu.session.set_ready(true);
        ken.room("both ready", |r| r.members.len() == 2 && r.members.iter().all(|m| m.ready));
    };

    sit_down(&mut ken, &mut ryu);
    ken.session.kickoff();
    ryu.room("the countdown", |r| r.countdown == Some(3));
    ryu.session.set_seat(Seat::Bench);
    let room = ken.room("the kickoff cancelled", |r| has_line(r, "Kickoff cancelled: Ryu left Away."));
    assert_eq!((room.phase, room.countdown), (Phase::Lobby, None));
    assert!(!named(&room, "Ryu").ready, "leaving a seat clears ready");

    sit_down(&mut ken, &mut ryu);
    ken.session.kickoff();
    ken.room("the countdown again", |r| r.phase == Phase::Countdown);
    ryu.session.leave();
    let room = ken.room("Ryu gone", |r| r.members.len() == 1);
    assert_eq!((room.phase, last_line(&room)), (Phase::Lobby, "Kickoff cancelled: Ryu left Away."));

    // Well past the countdown: nobody got a plan.
    ken.settle(quick().countdown_step * 4);
    assert!(ken.launches.is_empty() && ryu.launches.is_empty());
    assert_eq!(ryu.closed(), "You left the room.");
}

#[test]
fn refusals_say_why() {
    let server = local_room(config("Strict"), quick());
    let target = server.local_addr().to_string();
    let mut ken = Probe::host(&server, "Ken");

    let refused = Probe::try_join(&target, "Ryu", "fedcba987654", "a").err().expect("another build is refused");
    assert_eq!(refused.kind(), io::ErrorKind::ConnectionRefused);
    assert_eq!(
        refused.to_string(),
        format!(
            "This room plays game build {BUILD} and you have build fedcba987654: everybody needs the same version \
             of Nekketsu Soccer Recomp."
        )
    );

    let older = Hello { protocol: PROTOCOL_VERSION + 1, ..Hello::new("Old", BUILD, "b", "") };
    match raw_hello(&target, &older) {
        ServerMsg::Refused { reason } => {
            assert!(reason.starts_with(&format!("This room speaks lobby protocol {PROTOCOL_VERSION} and your launcher speaks {}", PROTOCOL_VERSION + 1)), "{reason}")
        }
        other => panic!("{other:?}"),
    }
    match raw_hello(&target, &Hello::new("Faker", BUILD, "c", "0123")) {
        ServerMsg::Refused { reason } => assert_eq!(reason, "Only the host's own launcher can join as the host."),
        other => panic!("{other:?}"),
    }
    let again = server.host_session("Ken", channel().0).err().expect("one host");
    assert_eq!(again.to_string(), "The room already has its host.");

    // Not a lobby at all: the room hangs up.
    let stream = TcpStream::connect(&target).unwrap();
    stream.set_read_timeout(Some(WAIT)).unwrap();
    (&stream).write_all(b"GET / HTTP/1.1\r\n\r\n").unwrap();
    let mut answer = Vec::new();
    let _ = (&stream).read_to_end(&mut answer);
    assert!(answer.is_empty());

    let mut guests: Vec<Probe> =
        (1..MAX_MEMBERS).map(|i| Probe::try_join(&target, "Guest", BUILD, &format!("guest-{i}")).unwrap()).collect();
    let full = Probe::try_join(&target, "Late", BUILD, "late").err().expect("the room is full");
    assert_eq!(full.to_string(), "The room is full (8 members).");
    let room = ken.room("eight members", |r| r.members.len() == MAX_MEMBERS);
    assert_eq!(room.members.last().map(|m| m.name.as_str()), Some("Guest 7"));
    guests.pop();
    ken.room("a free place", |r| r.members.len() == MAX_MEMBERS - 1);
    Probe::try_join(&target, "Late", BUILD, "late").expect("there is room again");
}

#[test]
fn closing_the_room_ends_every_session() {
    let server = local_room(config("Bye"), quick());
    let target = server.local_addr().to_string();
    let mut ken = Probe::host(&server, "Ken");
    let mut ryu = Probe::join(&target, "Ryu");
    let mut chun = Probe::join(&target, "Chun");
    ken.room("three members", |r| r.members.len() == 3);

    let started = Instant::now();
    server.shutdown();
    assert!(started.elapsed() < Duration::from_millis(800), "shutdown took {:?}", started.elapsed());
    assert_eq!(server.inner.connection_threads(), 0, "every connection of the room ended");
    for probe in [&mut ken, &mut ryu, &mut chun] {
        assert_eq!(probe.closed(), "The host closed the room.");
        probe.threads_end();
    }
    server.shutdown();
    assert!(Probe::try_join(&target, "Late", BUILD, "late").is_err(), "nobody listens any more");
    assert!(server.host_session("Ken", channel().0).is_err());

    // A closed session ignores its methods and stays silent.
    ryu.session.chat("anyone?");
    ryu.session.set_seat(Seat::Home);
    ryu.session.leave();
    ryu.settle(Duration::from_millis(300));
}

#[test]
fn the_host_leaving_closes_the_room() {
    let server = local_room(config("Leave"), quick());
    let mut ken = Probe::host(&server, "Ken");
    let mut ryu = Probe::join(&server.local_addr().to_string(), "Ryu");
    ryu.room("two members", |r| r.members.len() == 2);
    ken.session.leave();
    assert_eq!(ken.closed(), "You left the room.");
    assert_eq!(ryu.closed(), "The host closed the room.");
    ken.threads_end();
    ryu.threads_end();
    // The room closed by itself: its connections ended, and dropping the server is fine.
    assert!(util::wait_until(Duration::from_secs(2), || server.inner.connection_threads() == 0));
    drop(server);
}

#[test]
fn guests_leave_or_just_go() {
    let server = local_room(config("Door"), quick());
    let target = server.local_addr().to_string();
    let mut ken = Probe::host(&server, "Ken");
    let mut ryu = Probe::join(&target, "Ryu");
    let chun = Probe::join(&target, "Chun");
    ken.room("three members", |r| r.members.len() == 3);

    ryu.session.leave();
    assert_eq!(ryu.closed(), "You left the room.");
    ryu.threads_end();
    assert_eq!(last_line(&ken.room("Ryu gone", |r| r.members.len() == 2)), "Ryu left.");
    drop(chun);
    assert_eq!(last_line(&ken.room("Chun gone", |r| r.members.len() == 1)), "Chun left.");

    // A member that vanishes without a word.
    let stream = TcpStream::connect(&target).unwrap();
    (&stream).write_all(wire::line(&Hello::new("Zangief", BUILD, "z", "")).unwrap().as_bytes()).unwrap();
    ken.room("Zangief in", |r| r.members.len() == 2);
    drop(stream);
    assert_eq!(last_line(&ken.room("Zangief gone", |r| r.members.len() == 1)), "Zangief lost the connection.");
}

#[test]
fn a_silent_member_is_dropped() {
    let server = local_room(config("Quiet"), quick());
    let target = server.local_addr().to_string();
    let mut ken = Probe::host(&server, "Ken");
    // It says hello, then nothing: not even a pong.
    let stream = TcpStream::connect(&target).unwrap();
    (&stream).write_all(wire::line(&Hello::new("Mute", BUILD, "mute", "")).unwrap().as_bytes()).unwrap();
    ken.room("Mute in", |r| r.members.len() == 2);
    let joined = Instant::now();
    let room = ken.room("Mute out", |r| r.members.len() == 1);
    assert_eq!(last_line(&room), "Mute stopped answering.");
    assert!(joined.elapsed() >= quick().silence - quick().heartbeat, "{:?}", joined.elapsed());
    // The room told it, then hung up.
    stream.set_read_timeout(Some(WAIT)).unwrap();
    let mut text = String::new();
    let _ = (&stream).read_to_string(&mut text);
    let last: ServerMsg = serde_json::from_str(text.lines().last().unwrap_or_default()).expect("a last line");
    assert_eq!(last, ServerMsg::Bye { reason: "The room stopped hearing from your launcher.".into() });
}

#[test]
fn browsers_on_this_pc_see_a_room() {
    let (tx1, rooms1) = channel();
    let (tx2, rooms2) = channel();
    let (tx3, rooms3) = channel();
    let browser1 = Browser::start(BUILD, tx1).expect("browsing");
    let browser2 = Browser::start(BUILD, tx2).expect("a second browser on the same PC");
    let browser3 = Browser::start("another-build", tx3).expect("a third one");
    let server = Server::start_on(ServerConfig { advertise: true, ..config("Discovery test") }, Ipv4Addr::LOCALHOST)
        .expect("the room opens");
    let address = server.local_addr().to_string();
    let ours = |list: &[RoomInfo]| list.iter().find(|r| r.address == address).cloned();
    let within = Duration::from_secs(3);

    let measured = |l: &[RoomInfo]| ours(l).is_some_and(|r| r.ping_ms.is_some_and(|ms| ms > 0));
    let list = wait_for_list(&rooms1, within, measured).expect("browser 1 measures the room");
    let room = ours(&list).unwrap();
    assert_eq!(
        (room.room_name.as_str(), room.host_name.as_str(), room.room_code.clone(), room.build.as_str()),
        ("Discovery test", "Ken", server.room_code(), BUILD)
    );
    assert_eq!((room.players, room.members, room.phase, room.compatible), (0, 0, Phase::Lobby, true));
    assert!(room.age_ms < 1500, "{}", room.age_ms);
    wait_for_list(&rooms2, within, measured).expect("browser 2 measures it too");
    let other = wait_for_list(&rooms3, within, |l| ours(l).is_some()).expect("browser 3 lists it too");
    assert!(!ours(&other).unwrap().compatible, "another build cannot play");
    assert_eq!(ours(&other).unwrap().ping_ms, None);

    // The room's changes follow without waiting for the next second.
    let mut ken = Probe::host(&server, "Kenny");
    ken.session.set_seat(Seat::Home);
    let list = wait_for_list(&rooms1, within, |l| ours(l).is_some_and(|r| r.players == 1)).expect("the seat shows");
    assert_eq!((ours(&list).unwrap().host_name.as_str(), ours(&list).unwrap().members), ("Kenny", 1));

    // Closing takes the room off the lists at once, long before it would go stale.
    server.shutdown();
    let closed = Instant::now();
    wait_for_list(&rooms1, within, |l| ours(l).is_none()).expect("the room leaves the list");
    assert!(closed.elapsed() < Duration::from_millis(1500), "{:?}", closed.elapsed());
    assert_eq!(ken.closed(), "The host closed the room.");

    let stopping = Instant::now();
    browser1.stop();
    browser2.stop();
    drop(browser3);
    assert!(stopping.elapsed() < Duration::from_secs(1));
    browser1.stop();
}

/// The broadcasts and multicasts a room sends on a LAN reach the browsers of its own PC too.
/// Uses a private port, so that no real launcher hears the test.
#[test]
fn lan_announcements_reach_this_pc() {
    let locals = net::local_ipv4s();
    let Some(lan) = locals.iter().find(|l| net::subnet_broadcast(l.ip, l.prefix).is_some()).map(|l| l.ip) else {
        eprintln!("lan_announcements_reach_this_pc: no IPv4 network with broadcasts here, nothing to test");
        return;
    };
    let port = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
    let (tx, rooms) = channel();
    let browser =
        discovery::Browser::start(BUILD, tx, discovery::BrowseOptions { bind_ip: Ipv4Addr::UNSPECIFIED, port }).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let (_summaries, summary_rx) = channel();
    let setup = discovery::AdvertiserSetup {
        bind_ip: lan,
        port,
        id: util::random_hex(1),
        lobby_port: 50_000,
        room_code: "TEST-CODE-00".into(),
        build: BUILD.into(),
    };
    let summary = Summary { room_name: "LAN test".into(), host_name: "Ken".into(), players: 0, members: 1, phase: Phase::Lobby };
    let advertiser = {
        let stop = Arc::clone(&stop);
        std::thread::spawn(move || discovery::advertise(setup, summary, summary_rx, stop))
    };
    let list = wait_for_list(&rooms, Duration::from_secs(3), |l| l.iter().any(|r| r.room_name == "LAN test"));
    stop.store(true, Ordering::SeqCst);
    advertiser.join().unwrap();
    browser.stop();
    let list = list.unwrap_or_else(|| panic!("no beacon from {lan} reached this PC"));
    let room = list.iter().find(|r| r.room_name == "LAN test").unwrap();
    assert_eq!(room.address, format!("{lan}:50000"));
}

#[test]
fn handles_can_be_shared_between_threads() {
    fn shareable<T: Send + Sync>() {}
    shareable::<Server>();
    shareable::<Session>();
    shareable::<Browser>();
    shareable::<LobbyEvent>();
}

/// A connection from `from`, one of this PC's loopback addresses.
fn connect_from(from: Ipv4Addr, to: SocketAddr) -> TcpStream {
    use socket2::{Domain, Protocol, SockAddr, Socket, Type};
    let socket = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP)).unwrap();
    socket.bind(&SockAddr::from(SocketAddrV4::new(from, 0))).unwrap();
    socket.connect(&SockAddr::from(to)).unwrap();
    socket.into()
}

/// The other side has not closed the connection (it sends nothing before a hello).
fn still_open(stream: &TcpStream) -> bool {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(20)));
    match stream.peek(&mut [0u8; 1]) {
        Ok(n) => n > 0,
        Err(e) => wire::is_timeout(&e),
    }
}

/// Writes a byte to each stream every 10 ms, never a whole line, until stopped: more often than
/// the room's read timeout, so a reader that waited for whole lines would never come back.
fn trickle(streams: &[TcpStream]) -> (Arc<AtomicBool>, std::thread::JoinHandle<()>) {
    let streams: Vec<TcpStream> = streams.iter().map(|s| s.try_clone().unwrap()).collect();
    let going = Arc::new(AtomicBool::new(true));
    let thread = {
        let going = Arc::clone(&going);
        std::thread::spawn(move || {
            while going.load(Ordering::SeqCst) {
                for stream in &streams {
                    let _ = (&*stream).write_all(b"{");
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        })
    };
    (going, thread)
}

#[test]
fn trickling_connections_cannot_lock_members_out() {
    let timing = Timing { handshake: Duration::from_millis(1500), poll: Duration::from_millis(50), ..quick() };
    let server = local_room(config("Slow"), timing);
    let addr = server.local_addr();
    let mut ken = Probe::host(&server, "Ken");

    // Six connections from one address that never finish their hello.
    let slow: Vec<TcpStream> = (0..6).map(|_| connect_from(Ipv4Addr::new(127, 0, 0, 2), addr)).collect();
    let (going, trickler) = trickle(&slow);
    std::thread::sleep(Duration::from_millis(400));
    let open = slow.iter().filter(|s| still_open(s)).count();
    assert_eq!(open, server::MAX_PENDING_PER_IP, "the ones beyond the address's share are closed at once");

    // Meanwhile a player from elsewhere joins.
    let _ryu = Probe::join(&addr.to_string(), "Ryu");
    ken.room("Ryu in", |r| r.members.len() == 2);

    // The handshake's deadline closes the others, however steadily they trickle.
    assert!(util::wait_until(Duration::from_secs(4), || slow.iter().all(|s| !still_open(s))), "still open");
    going.store(false, Ordering::SeqCst);
    trickler.join().unwrap();

    // Trickling connections do not hold the room open either.
    let slow: Vec<TcpStream> = (0..4).map(|_| connect_from(Ipv4Addr::new(127, 0, 0, 3), addr)).collect();
    let (going, trickler) = trickle(&slow);
    std::thread::sleep(Duration::from_millis(200));
    assert!(slow.iter().all(still_open));
    let started = Instant::now();
    server.shutdown();
    assert!(started.elapsed() < Duration::from_millis(800), "shutdown took {:?}", started.elapsed());
    assert_eq!(server.inner.connection_threads(), 0, "every connection thread ended");
    assert!(util::wait_until(Duration::from_secs(2), || slow.iter().all(|s| !still_open(s))));
    going.store(false, Ordering::SeqCst);
    trickler.join().unwrap();
}

fn member_options(timing: Timing) -> session::Options {
    session::Options { client: util::random_hex(1), host_key: String::new(), timing }
}

/// A "room" on 127.0.0.1 that plays `script` with the first connection.
fn fake_room(script: impl FnOnce(TcpStream) + Send + 'static) -> (String, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let target = listener.local_addr().unwrap().to_string();
    let thread = std::thread::spawn(move || {
        if let Ok((stream, _)) = listener.accept() {
            script(stream);
        }
    });
    (target, thread)
}

#[test]
fn a_room_that_trickles_cannot_hold_a_member() {
    // Bytes come every 10 ms, well within the member's read timeout.
    let timing = Timing {
        handshake: Duration::from_millis(800),
        silence: Duration::from_millis(900),
        poll: Duration::from_millis(100),
        ..quick()
    };

    // No answer to the hello, a byte at a time.
    let (target, room) = fake_room(|stream| {
        for _ in 0..300 {
            if (&stream).write_all(b" ").is_err() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    });
    let started = Instant::now();
    let e = session::Inner::connect(&target, "Ryu", BUILD, channel().0, member_options(timing)).err().expect("no room");
    assert_eq!((e.kind(), e.to_string()), (io::ErrorKind::TimedOut, format!("The room at {target} did not answer.")));
    assert!(started.elapsed() < Duration::from_millis(1500), "{:?}", started.elapsed());
    room.join().unwrap();

    // An answer far longer than any hello's.
    let (target, room) = fake_room(|stream| {
        let _ = (&stream).write_all(&[b'x'; 64 * 1024]);
        std::thread::sleep(Duration::from_millis(500));
    });
    let started = Instant::now();
    let e = session::Inner::connect(&target, "Ryu", BUILD, channel().0, member_options(timing)).err().expect("no room");
    assert_eq!(e.to_string(), format!("{target} is not a Nekketsu Soccer Recomp room."));
    assert!(started.elapsed() < Duration::from_millis(500), "{:?}", started.elapsed());
    room.join().unwrap();

    // A welcome, then only bytes: a room that says nothing whole is silent.
    let (target, room) = fake_room(|stream| {
        let mut hello = String::new();
        let _ = BufReader::new(&stream).read_line(&mut hello);
        let welcome = wire::line(&ServerMsg::Welcome { protocol: PROTOCOL_VERSION, you: 2 }).unwrap();
        let _ = (&stream).write_all(welcome.as_bytes());
        for _ in 0..300 {
            if (&stream).write_all(b" ").is_err() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    });
    let (tx, rx) = channel();
    let inner = session::Inner::connect(&target, "Ryu", BUILD, tx, member_options(timing)).expect("welcomed");
    let mut ryu = Probe::new("Ryu", Session { inner }, rx);
    let welcomed = Instant::now();
    assert_eq!(ryu.closed(), "The room stopped answering.");
    assert!(welcomed.elapsed() < Duration::from_secs(2), "{:?}", welcomed.elapsed());
    ryu.threads_end();
    room.join().unwrap();
}

/// The far end of a member's connection, played by hand.
struct HandRoom {
    stream: TcpStream,
    reader: BufReader<TcpStream>,
}

impl HandRoom {
    fn send(&self, msg: &ServerMsg) {
        (&self.stream).write_all(wire::line(msg).unwrap().as_bytes()).unwrap();
    }

    /// The member's next message.
    fn hear(&mut self) -> ClientMsg {
        let mut line = String::new();
        self.reader.read_line(&mut line).expect("a message from the member");
        serde_json::from_str(&line).unwrap_or_else(|e| panic!("{e}: {line:?}"))
    }

    fn standing(&self, seat: Seat, ready: bool, phase: Phase) {
        let member = |id: u32, name: &str, seat: Seat, ready: bool| Member {
            id,
            name: name.into(),
            seat,
            ready,
            is_host: id == 1,
            ping_ms: None,
            in_match: false,
        };
        let room = RoomSnapshot {
            room_name: "Hand-made".into(),
            room_code: "TEST-CODE-00".into(),
            you: 2,
            host_id: 1,
            members: vec![member(1, "Host", Seat::Home, true), member(2, "Ryu", seat, ready)],
            rules: Rules::default(),
            chat: Vec::new(),
            phase,
            countdown: (phase == Phase::Countdown).then_some(1),
            build: BUILD.into(),
            matches_played: 0,
        };
        self.send(&ServerMsg::Room { room });
    }

    fn launch(&self, session_id: u32, bind: &str, peer: &str) {
        let plan =
            WirePlan { session_id, slot: 1, slots: 2, bind: bind.into(), peer: peer.into(), relay: None, rules: Rules::default() };
        self.send(&ServerMsg::Launch { plan });
    }
}

#[test]
fn a_room_cannot_start_a_players_engine_on_its_own() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let target = listener.local_addr().unwrap().to_string();
    let joining = std::thread::spawn(move || {
        let (tx, rx) = channel();
        let inner = session::Inner::connect(&target, "Ryu", BUILD, tx, member_options(Timing::default())).expect("welcomed");
        Probe::new("Ryu", Session { inner }, rx)
    });
    let (stream, _) = listener.accept().unwrap();
    stream.set_read_timeout(Some(WAIT)).unwrap();
    let mut room = HandRoom { reader: BufReader::new(stream.try_clone().unwrap()), stream };
    let mut hello = String::new();
    room.reader.read_line(&mut hello).unwrap();
    room.send(&ServerMsg::Welcome { protocol: PROTOCOL_VERSION, you: 2 });
    let mut ryu = joining.join().unwrap();
    let refused = ClientMsg::MatchOver { outcome: session::PLAN_REFUSED.into() };
    let (us, them) = ("127.0.0.1:47780", "127.0.0.1:47779");

    // On the bench, an engine listening everywhere and talking to somebody else.
    room.standing(Seat::Bench, false, Phase::Lobby);
    room.launch(1000, "0.0.0.0:47780", "203.0.113.9:47779");
    assert_eq!(room.hear(), refused);
    // Seated and ready as the room tells it, but the player never asked to play.
    room.standing(Seat::Away, true, Phase::Countdown);
    room.launch(1001, us, them);
    assert_eq!(room.hear(), refused);

    // The player asks: one match starts.
    ryu.session.set_ready(true);
    assert_eq!(room.hear(), ClientMsg::Ready { ready: true });
    room.standing(Seat::Away, true, Phase::Countdown);
    room.launch(1002, us, them);
    let (_, plan) = ryu.launch();
    assert_eq!((plan.session_id, plan.slot, plan.bind.as_str(), plan.peer.as_str()), (1002, 1, us, them));
    // The same plan again: nothing.
    room.launch(1002, us, them);
    // Another match right after, which the player did not ask for.
    room.standing(Seat::Away, true, Phase::Countdown);
    room.launch(1003, us, them);
    assert_eq!(room.hear(), refused);

    // Asked again, but its engine would listen on somebody else's address.
    ryu.session.set_ready(true);
    assert_eq!(room.hear(), ClientMsg::Ready { ready: true });
    room.standing(Seat::Away, true, Phase::Countdown);
    room.launch(1004, "192.0.2.1:47780", them);
    assert_eq!(room.hear(), refused);
    // A seat change takes the ask back.
    ryu.session.set_seat(Seat::Home);
    assert_eq!(room.hear(), ClientMsg::Seat { seat: Seat::Home });
    room.standing(Seat::Away, true, Phase::Countdown);
    room.launch(1005, us, them);
    assert_eq!(room.hear(), refused);

    ryu.settle(Duration::from_millis(200));
    assert!(ryu.launches.is_empty(), "{:?}", ryu.launches);
    // And the player can always leave.
    ryu.session.leave();
    assert_eq!(room.hear(), ClientMsg::Leave);
    assert_eq!(ryu.closed(), "You left the room.");
}

#[test]
fn a_beacon_flood_does_not_flood_the_launcher() {
    let port = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
    let (tx, lists) = channel();
    let options = discovery::BrowseOptions { bind_ip: Ipv4Addr::LOCALHOST, port };
    let browser = discovery::Browser::start(BUILD, tx, options).expect("browsing");
    // Thousands of made-up rooms a second, each with a new id.
    let sender = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let started = Instant::now();
    let mut sent = 0;
    while started.elapsed() < Duration::from_secs(2) {
        for _ in 0..20 {
            let beacon = serde_json::json!({
                "nsr": discovery::MARK, "protocol": PROTOCOL_VERSION, "id": util::random_hex(1),
                "roomName": "Spam", "lobbyPort": 1234, "build": BUILD,
            });
            let _ = sender.send_to(beacon.to_string().as_bytes(), (Ipv4Addr::LOCALHOST, port));
            sent += 1;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    browser.stop();
    let received: Vec<Vec<RoomInfo>> = lists.try_iter().collect();
    assert!(sent > 2000, "{sent}");
    assert!(received.iter().any(|list| !list.is_empty()), "the beacons were heard");
    // The first list at once, then one per LIST_EVERY, each of bounded length.
    assert!(received.len() <= 4, "{} lists", received.len());
    assert!(received.iter().all(|list| list.len() <= discovery::MAX_ROOMS));
}

#[test]
fn the_players_pick_the_match_and_the_plans_carry_it() {
    let server = local_room(config("Derby"), Timing { countdown_step: Duration::from_millis(100), ..quick() });
    let target = server.local_addr().to_string();
    let mut ken = Probe::host(&server, "Ken");
    let mut ryu = Probe::join(&target, "Ryu");
    let mut chun = Probe::join(&target, "Chun");
    let both_ready = |r: &RoomSnapshot| r.members.iter().filter(|m| m.ready).count() == 2;
    ryu.session.set_seat(Seat::Home);
    chun.session.set_seat(Seat::Away);
    ryu.session.set_ready(true);
    chun.session.set_ready(true);
    ken.room("both ready", both_ready);

    // Each seated player picks a team; the host, on the bench, cannot.
    ryu.session.set_team(2);
    chun.session.set_team(4);
    let room = ken.room("both teams", |r| (r.rules.home_team, r.rules.away_team) == (2, 4));
    assert!(room.members.iter().all(|m| !m.ready), "a new match clears Ready");
    assert!(has_line(&room, "Ryu picked 死愚魔高校 for Home.") && has_line(&room, "Chun picked 服部学園 for Away."));
    ken.session.set_team(0);
    ken.session.chat("my pick?");
    let room = ken.room("Ken's question", |r| has_line(r, "my pick?"));
    assert_eq!((room.rules.home_team, room.rules.away_team), (2, 4));

    // The host picks the pitch; ready again, and both plans carry the match.
    ken.session.set_rules(Rules { ground: 3, ..room.rules.clone() });
    ken.room("the pitch", |r| r.rules.ground == 3);
    ryu.session.set_ready(true);
    chun.session.set_ready(true);
    ken.room("ready again", both_ready);
    ken.session.kickoff();
    let (_, home) = ryu.launch();
    let (_, away) = chun.launch();
    for plan in [&home, &away] {
        assert_eq!((plan.rules.home_team, plan.rules.away_team, plan.rules.ground), (2, 4, 3));
        let keys: Vec<&str> = plan.env.iter().map(|(key, _)| key.as_str()).collect();
        assert_eq!(keys, PLAN_ENV_KEYS, "the environment itself is unchanged");
    }
}

const PLAN_ENV_KEYS: [&str; 9] = [
    "NES_NETPLAY",
    "NES_NET_MODE",
    "NES_NET_DELAY",
    "NES_NET_SLOTS",
    "NES_NET_SLOT",
    "NES_NET_SESSION_ID",
    "NES_NET_BIND",
    "NES_NET_PEER",
    "NES_NET_EXIT_ON_RETURN",
];

fn run_bridged_exchange(relay_udp: bool) {
    let udp_port = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
    let cfg = ServerConfig { game_port: udp_port, ..config("Internet") };
    let options = server::Options {
        bind_ip: Ipv4Addr::LOCALHOST,
        discovery_port: DISCOVERY_PORT,
        timing: Timing { countdown_step: Duration::from_millis(80), ..quick() },
        force_relay: true,
        relay_udp,
    };
    let server = Server { inner: server::Inner::start(cfg, options).expect("bridged room") };
    let target = server.local_addr().to_string();
    let mut host = Probe::host(&server, "Host");
    let mut friend = Probe::join(&target, "Friend");

    host.session.set_seat(Seat::Home);
    friend.session.set_seat(Seat::Away);
    host.session.set_ready(true);
    friend.session.set_ready(true);
    host.room("both ready", |r| r.members.iter().filter(|m| m.ready).count() == 2);
    host.session.kickoff();

    let (_, p0) = host.launch();
    let (_, p1) = friend.launch();
    assert_eq!(p0.session_id, p1.session_id);
    assert_eq!((p0.slot, p1.slot), (0, 1));
    // Both engines receive concrete loopback endpoints (so NATted guests never bind a public IP).
    let b0: SocketAddrV4 = p0.bind.parse().unwrap();
    let peer0: SocketAddrV4 = p0.peer.parse().unwrap();
    let b1: SocketAddrV4 = p1.bind.parse().unwrap();
    let peer1: SocketAddrV4 = p1.peer.parse().unwrap();
    assert!(b0.ip().is_loopback() && peer0.ip().is_loopback() && b0 != peer0);
    assert!(b1.ip().is_loopback() && peer1.ip().is_loopback() && b1 != peer1);

    // Fake engines bind their assigned NES_NET_BIND and talk strictly to their NES_NET_PEER.
    let e0 = UdpSocket::bind(b0).unwrap();
    let e1 = UdpSocket::bind(b1).unwrap();
    e0.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
    e1.set_read_timeout(Some(Duration::from_millis(50))).unwrap();

    let (mut got0, mut got1) = (false, false);
    let mut buf = [0u8; 256];
    let deadline = Instant::now() + Duration::from_secs(4);
    while (!got0 || !got1) && Instant::now() < deadline {
        if !got1 {
            let _ = e0.send_to(b"home-tick-1", peer0);
        }
        if !got0 {
            let _ = e1.send_to(b"away-tick-1", peer1);
        }
        if let Ok((n, src)) = e0.recv_from(&mut buf) {
            assert_eq!(src, SocketAddr::V4(peer0), "engine 0 only accepts from NES_NET_PEER");
            if &buf[..n] == b"away-tick-1" {
                got0 = true;
            }
        }
        if let Ok((n, src)) = e1.recv_from(&mut buf) {
            assert_eq!(src, SocketAddr::V4(peer1), "engine 1 only accepts from NES_NET_PEER");
            if &buf[..n] == b"home-tick-1" {
                got1 = true;
            }
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    assert!(got0 && got1, "relay_udp={relay_udp}: got0={got0} got1={got1}");

    host.session.match_over("full time");
    friend.session.match_over("full time");
    host.room("back to lobby", |r| r.phase == Phase::Lobby && r.matches_played == 1);
    server.shutdown();
}

#[test]
fn bridged_match_carries_datagrams_over_udp() {
    run_bridged_exchange(true);
}

#[test]
fn bridged_match_falls_back_to_tcp_when_udp_is_blocked() {
    run_bridged_exchange(false);
}

#[test]
#[ignore]
fn real_engines_play_through_udp_bridge_and_tcp_fallback() {
    use std::path::Path;
    use std::process::{Command, Stdio};

    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().parent().unwrap();
    let build = root.join("build");
    let exe = build.join("nes_game.exe");
    let rom = root.join("rom").join("Nekketsu Koukou Dodgeball-bu - Soccer Hen (Japan).nes");
    assert!(exe.exists() && rom.exists(), "needs built nes_game.exe and local ROM");

    for (label, relay_udp) in [("UDP-bridge", true), ("TCP-fallback", false)] {
        let udp_port = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        let cfg = ServerConfig { game_port: udp_port, ..config(label) };
        let options = server::Options {
            bind_ip: Ipv4Addr::LOCALHOST,
            discovery_port: DISCOVERY_PORT,
            timing: Timing { countdown_step: Duration::from_millis(80), ..quick() },
            force_relay: true,
            relay_udp,
        };
        let server = Server { inner: server::Inner::start(cfg, options).expect("room") };
        let target = server.local_addr().to_string();
        let mut host = Probe::host(&server, "Host");
        let mut friend = Probe::join(&target, "Friend");
        host.session.set_seat(Seat::Home);
        friend.session.set_seat(Seat::Away);
        host.session.set_ready(true);
        friend.session.set_ready(true);
        host.room("ready", |r| r.members.iter().filter(|m| m.ready).count() == 2);
        host.session.kickoff();
        let (_, p0) = host.launch();
        let (_, p1) = friend.launch();

        let base = std::env::temp_dir().join(format!("nsr_bridge_e2e_{}_{}", label, p0.session_id));
        let _ = std::fs::remove_dir_all(&base);
        let mut kids = Vec::new();
        for plan in [&p0, &p1] {
            let dir = base.join(format!("slot{}", plan.slot));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::copy(&exe, dir.join("nes_game.exe")).unwrap();
            for entry in std::fs::read_dir(&build).unwrap().flatten() {
                let p = entry.path();
                if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("dll")) {
                    std::fs::copy(&p, dir.join(entry.file_name())).unwrap();
                }
            }
            let mut cmd = Command::new(dir.join("nes_game.exe"));
            cmd.current_dir(&dir)
                .arg(&rom)
                .args(["--match", "0,1,0", "--view", "4:3", "--pace", "steady", "--sprites", "all"])
                .env("SDL_VIDEODRIVER", "dummy")
                .env("SDL_AUDIODRIVER", "dummy")
                .env("NESRECOMP_REPLAY_RECORD", "0")
                .env("NES_NET_TEST_PAD", plan.slot.to_string())
                .env("NES_NET_MATCH_TICKS", "900")
                .env("NES_NET_SHOT_TICK", "600")
                .stdout(Stdio::null())
                .stderr(Stdio::piped());
            for (k, v) in &plan.env {
                cmd.env(k, v);
            }
            kids.push((plan.slot, cmd.spawn().expect("spawn nes_game")));
        }

        let mut digests = Vec::new();
        for (slot, child) in kids {
            let out = child.wait_with_output().unwrap();
            let err = String::from_utf8_lossy(&out.stderr);
            let digest = err
                .lines()
                .rev()
                .find(|l| l.contains("NET_TICK_DIGEST tick=600 "))
                .and_then(|l| l.split("master=").nth(1))
                .and_then(|s| s.split_whitespace().next())
                .map(str::to_string);
            assert!(out.status.success(), "{label} slot {slot} exited {:?}:\n{err}", out.status.code());
            assert!(err.contains("RB quiesced"), "{label} slot {slot} did not drain:\n{err}");
            eprintln!("[{label}] slot {slot} exit=0 digest@600={digest:?}");
            digests.push(digest.expect("digest line"));
        }
        assert_eq!(digests[0], digests[1], "{label}: digests must match");
        host.session.match_over("full time");
        friend.session.match_over("full time");
        host.room("done", |r| r.phase == Phase::Lobby && r.matches_played == 1);
        server.shutdown();
        let _ = std::fs::remove_dir_all(&base);
    }
}
