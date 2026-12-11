//! A member's side of a room: finding it, the hello, and the reader and writer threads.

use crate::bridge::SessionBridge;
use crate::plan::{self, PlanEndpoints, Standing};
use crate::room::Timing;
use crate::util::{self, LiveGuard};
use crate::wire::{self, ClientMsg, Hello, LineReader, Read1, ServerMsg, MAX_HANDSHAKE_LINE, MAX_ROOM_LINE};
use crate::{code, LobbyEvent, Phase, Seat, DEFAULT_LOBBY_PORT, PROTOCOL_VERSION};
use std::io::{self, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub(crate) const LEFT: &str = "You left the room.";
pub(crate) const LOST: &str = "Lost the connection to the room.";
pub(crate) const SILENT: &str = "The room stopped answering.";
/// What the room hears of a plan this member did not run.
pub(crate) const PLAN_REFUSED: &str = "could not use the match plan";
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) struct Options {
    /// Sent in the hello; see [`client_key`].
    pub client: String,
    /// The room's secret for its host's own session; empty for guests.
    pub host_key: String,
    pub timing: Timing,
}

impl Options {
    pub fn guest() -> Options {
        Options { client: client_key(), host_key: String::new(), timing: Timing::default() }
    }
}

/// Random per launcher process: a room keeps out the launcher its host removed, until it restarts.
pub(crate) fn client_key() -> String {
    static KEY: OnceLock<String> = OnceLock::new();
    KEY.get_or_init(|| util::random_hex(1)).clone()
}

enum Cmd {
    Line(String),
    /// Say goodbye and close the sending side.
    Leave,
    Stop,
}

/// Guarantees the order of events: nothing after the one `Closed`.
struct Shared {
    state: Mutex<State>,
    bridge: Mutex<Option<SessionBridge>>,
}

struct State {
    closed: bool,
    events: Sender<LobbyEvent>,
    /// The player asked to be ready (and kept its seat) since the last match it was launched into:
    /// without that, no plan from the room starts its engine.
    asked_ready: bool,
    /// The seat the room last showed this member in.
    seat: Option<Seat>,
}

impl Shared {
    fn emit(&self, event: LobbyEvent) {
        let state = util::lock(&self.state);
        if !state.closed {
            let _ = state.events.send(event);
        }
    }

    /// Ends the session with `reason`; false if it had already ended.
    fn close(&self, reason: &str) -> bool {
        let mut state = util::lock(&self.state);
        if state.closed {
            return false;
        }
        state.closed = true;
        let _ = state.events.send(LobbyEvent::Closed { reason: reason.to_string() });
        true
    }

    fn is_closed(&self) -> bool {
        util::lock(&self.state).closed
    }

    fn saw_seat(&self, seat: Option<Seat>) {
        util::lock(&self.state).seat = seat;
    }

    /// Hands the plan to the launcher if the player still asks to play; that ask is used up.
    fn launch(&self, plan: crate::LaunchPlan) -> bool {
        let mut state = util::lock(&self.state);
        if state.closed || !state.asked_ready {
            return false;
        }
        state.asked_ready = false;
        let _ = state.events.send(LobbyEvent::Launch(plan));
        true
    }

    fn asked_ready(&self) -> bool {
        util::lock(&self.state).asked_ready
    }

    fn set_bridge(&self, bridge: SessionBridge) {
        let old = util::lock(&self.bridge).replace(bridge);
        drop(old);
    }

    fn stop_bridge(&self) {
        let old = util::lock(&self.bridge).take();
        drop(old);
    }

    fn deliver_tcp(&self, session_id: u32, data: &str) {
        if let Some(b) = util::lock(&self.bridge).as_ref() {
            if b.session_id() == session_id {
                b.deliver_tcp(data);
            }
        }
    }
}

pub(crate) struct Inner {
    shared: Arc<Shared>,
    cmds: Sender<Cmd>,
    /// Its reader and writer threads still running.
    threads: Arc<AtomicUsize>,
}

impl Inner {
    pub fn connect(target: &str, name: &str, build: &str, events: Sender<LobbyEvent>, options: Options) -> io::Result<Inner> {
        let target = parse_target(target).map_err(|msg| io::Error::new(io::ErrorKind::InvalidInput, msg))?;
        let candidates = resolve(&target)?;
        Inner::connect_any(&candidates, name, build, events, options)
    }

    pub fn connect_any(
        candidates: &[SocketAddrV4],
        name: &str,
        build: &str,
        events: Sender<LobbyEvent>,
        options: Options,
    ) -> io::Result<Inner> {
        let (stream, addr) = connect_first(candidates, options.timing.connect)?;
        Inner::handshake(stream, addr, name, build, events, options)
    }

    fn handshake(
        stream: TcpStream,
        addr: SocketAddrV4,
        name: &str,
        build: &str,
        events: Sender<LobbyEvent>,
        options: Options,
    ) -> io::Result<Inner> {
        let timing = options.timing;
        let failed = |kind: io::ErrorKind, text: String| io::Error::new(kind, text);
        let _ = stream.set_nodelay(true);
        stream.set_write_timeout(Some(WRITE_TIMEOUT))?;
        stream.set_read_timeout(Some(timing.poll))?;
        let hello = wire::line(&Hello::new(name, build, &options.client, &options.host_key))
            .ok_or_else(|| failed(io::ErrorKind::InvalidData, "Could not write the hello.".into()))?;
        (&stream)
            .write_all(hello.as_bytes())
            .map_err(|e| failed(e.kind(), format!("Could not talk to the room at {addr}: {e}")))?;

        let mut reader = LineReader::new(stream.try_clone()?, MAX_HANDSHAKE_LINE);
        let deadline = Instant::now() + timing.handshake;
        loop {
            if Instant::now() >= deadline {
                return Err(failed(io::ErrorKind::TimedOut, format!("The room at {addr} did not answer.")));
            }
            match reader.next() {
                Ok(Read1::Line(line)) => match serde_json::from_str::<ServerMsg>(&line) {
                    Ok(ServerMsg::Welcome { protocol, .. }) if protocol == PROTOCOL_VERSION => break,
                    Ok(ServerMsg::Welcome { protocol, .. }) => {
                        return Err(failed(
                            io::ErrorKind::Unsupported,
                            format!(
                                "The room speaks lobby protocol {protocol} and this launcher {PROTOCOL_VERSION}: you \
                                 need the same version of Nekketsu Soccer Recomp as the host."
                            ),
                        ))
                    }
                    Ok(ServerMsg::Refused { reason }) => return Err(failed(io::ErrorKind::ConnectionRefused, reason)),
                    Ok(_) => {}
                    Err(_) => return Err(not_a_room(addr)),
                },
                Ok(Read1::Pending) => {}
                Ok(Read1::Eof) => {
                    return Err(failed(
                        io::ErrorKind::ConnectionAborted,
                        format!("The room at {addr} closed the connection."),
                    ))
                }
                Err(e) if e.kind() == io::ErrorKind::InvalidData => return Err(not_a_room(addr)),
                Err(e) => return Err(failed(e.kind(), format!("Lost the connection to the room at {addr}: {e}"))),
            }
        }
        reader.set_max(MAX_ROOM_LINE);

        let state = State { closed: false, events, asked_ready: false, seat: None };
        let shared = Arc::new(Shared { state: Mutex::new(state), bridge: Mutex::new(None) });
        let threads = Arc::new(AtomicUsize::new(0));
        let (cmds, cmd_rx) = mpsc::channel();
        let write_half = stream.try_clone()?;
        let guard = LiveGuard::new(&threads);
        util::spawn("nsr-lobby-member-send", move || {
            let _guard = guard;
            write_loop(write_half, cmd_rx);
        })?;
        let (reader_shared, reader_cmds, guard) = (Arc::clone(&shared), cmds.clone(), LiveGuard::new(&threads));
        let room_ip = *addr.ip();
        let spawned = util::spawn("nsr-lobby-member", move || {
            let _guard = guard;
            read_loop(reader, stream, room_ip, reader_shared, reader_cmds, timing);
        });
        if let Err(e) = spawned {
            let _ = cmds.send(Cmd::Stop);
            return Err(e);
        }
        Ok(Inner { shared, cmds, threads })
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn threads_running(&self) -> usize {
        self.threads.load(Ordering::SeqCst)
    }

    pub fn send(&self, msg: ClientMsg) {
        if self.shared.is_closed() {
            return;
        }
        if let Some(line) = wire::line(&msg) {
            let _ = self.cmds.send(Cmd::Line(line));
        }
    }

    pub fn set_seat(&self, seat: Seat) {
        {
            // Changing seats clears ready in the room: the player has to ask again.
            let mut state = util::lock(&self.shared.state);
            if state.seat != Some(seat) {
                state.asked_ready = false;
            }
        }
        self.send(ClientMsg::Seat { seat });
    }

    pub fn set_ready(&self, ready: bool) {
        util::lock(&self.shared.state).asked_ready = ready;
        self.send(ClientMsg::Ready { ready });
    }

    pub fn match_over(&self, outcome: &str) {
        self.shared.stop_bridge();
        self.send(ClientMsg::MatchOver { outcome: outcome.to_string() });
    }

    pub fn leave(&self) {
        self.shared.stop_bridge();
        if self.shared.close(LEFT) {
            let _ = self.cmds.send(Cmd::Leave);
        }
    }
}

fn not_a_room(addr: SocketAddrV4) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("{addr} is not a Nekketsu Soccer Recomp room."))
}

impl Drop for Inner {
    fn drop(&mut self) {
        self.leave();
    }
}

fn write_loop(stream: TcpStream, cmds: Receiver<Cmd>) {
    while let Ok(cmd) = cmds.recv() {
        match cmd {
            Cmd::Line(line) => {
                if (&stream).write_all(line.as_bytes()).is_err() {
                    break;
                }
            }
            Cmd::Leave => {
                if let Some(line) = wire::line(&ClientMsg::Leave) {
                    let _ = (&stream).write_all(line.as_bytes());
                }
                let _ = stream.shutdown(Shutdown::Write);
                break;
            }
            Cmd::Stop => break,
        }
    }
}

fn read_loop(
    mut reader: LineReader,
    stream: TcpStream,
    room_ip: Ipv4Addr,
    shared: Arc<Shared>,
    cmds: Sender<Cmd>,
    timing: Timing,
) {
    let mut last_heard = Instant::now();
    let mut leaving_since: Option<Instant> = None;
    let mut standing = Standing::default();
    let mut launched: Vec<u32> = Vec::new();
    loop {
        if shared.is_closed() {
            // Left: read until the room closes too, so that nothing is reset under it.
            if leaving_since.get_or_insert_with(Instant::now).elapsed() > timing.linger {
                break;
            }
        }
        match reader.next() {
            Ok(Read1::Line(line)) => {
                last_heard = Instant::now();
                if shared.is_closed() {
                    continue;
                }
                match serde_json::from_str::<ServerMsg>(&line) {
                    Ok(ServerMsg::Room { room }) => {
                        if room.phase == Phase::Lobby {
                            shared.stop_bridge();
                        }
                        standing = Standing::of(&room);
                        shared.saw_seat(standing.seat);
                        shared.emit(LobbyEvent::Room(room));
                    }
                    Ok(ServerMsg::Launch { plan }) => {
                        let session_id = plan.session_id;
                        let ran = match plan::check(&plan, standing, shared.asked_ready(), &launched, plan::is_local) {
                            Ok(PlanEndpoints::Direct(bind, peer)) => {
                                shared.stop_bridge();
                                shared.launch(plan::launch_plan(plan, bind, peer))
                            }
                            Ok(PlanEndpoints::Relayed(relay)) => {
                                shared.stop_bridge();
                                let tcp_cmds = cmds.clone();
                                let tcp_send = Arc::new(move |data: String| {
                                    if let Some(line) = wire::line(&ClientMsg::Game { session_id, data }) {
                                        let _ = tcp_cmds.send(Cmd::Line(line));
                                    }
                                });
                                let relay_addr = SocketAddrV4::new(room_ip, relay.port);
                                match SessionBridge::start(session_id, plan.slot, relay.key, relay_addr, tcp_send) {
                                    Ok(bridge) => {
                                        let (bind, peer) = bridge.endpoints();
                                        shared.set_bridge(bridge);
                                        let ok = shared.launch(plan::launch_plan(plan, bind, peer));
                                        if !ok {
                                            shared.stop_bridge();
                                        }
                                        ok
                                    }
                                    Err(_) => false,
                                }
                            }
                            // The match is already being played: nothing to do.
                            Err(why) if why == plan::ALREADY_LAUNCHED => continue,
                            Err(_) => false,
                        };
                        if ran {
                            launched.push(session_id);
                        } else if let Some(line) = wire::line(&ClientMsg::MatchOver { outcome: PLAN_REFUSED.into() }) {
                            // Not run; a room that meant it must not wait for this player's engine.
                            let _ = cmds.send(Cmd::Line(line));
                        }
                    }
                    Ok(ServerMsg::Game { session_id, data }) => {
                        shared.deliver_tcp(session_id, &data);
                    }
                    Ok(ServerMsg::Ping { n }) => {
                        if let Some(pong) = wire::line(&ClientMsg::Pong { n }) {
                            let _ = cmds.send(Cmd::Line(pong));
                        }
                    }
                    Ok(ServerMsg::Bye { reason }) => {
                        shared.stop_bridge();
                        shared.close(&reason);
                        break;
                    }
                    Ok(ServerMsg::Welcome { .. } | ServerMsg::Refused { .. }) | Err(_) => {}
                }
            }
            Ok(Read1::Pending) => {
                // Only whole messages count: a room that trickles bytes is silent.
                if !shared.is_closed() && last_heard.elapsed() > timing.silence {
                    shared.close(SILENT);
                    break;
                }
            }
            Ok(Read1::Eof) | Err(_) => {
                shared.close(LOST);
                break;
            }
        }
    }
    shared.stop_bridge();
    let _ = cmds.send(Cmd::Stop);
    let _ = stream.shutdown(Shutdown::Both);
}

/// Where a typed target points.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Addr(SocketAddrV4),
    Host(String, u16),
}

/// "ip:port", "ip" (the default lobby port), a room code, "name:port" or "name".
pub(crate) fn parse_target(text: &str) -> Result<Target, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("Type the room's address or its room code.".into());
    }
    if let Ok(addr) = text.parse::<SocketAddrV4>() {
        return Ok(Target::Addr(addr));
    }
    if let Ok(ip) = text.parse::<Ipv4Addr>() {
        return Ok(Target::Addr(SocketAddrV4::new(ip, DEFAULT_LOBBY_PORT)));
    }
    if let Some(addr) = code::decode(text) {
        return Ok(Target::Addr(addr));
    }
    if code::looks_like_code(text) {
        return Err(format!("{text} is not a valid room code: check it for typos."));
    }
    let (host, port) = match text.rsplit_once(':') {
        Some((host, port)) => {
            let port = port.trim();
            match port.parse::<u16>() {
                Ok(p) if p != 0 => (host.trim(), p),
                _ => return Err(format!("\"{port}\" is not a port number.")),
            }
        }
        None => (text, DEFAULT_LOBBY_PORT),
    };
    let name_like = !host.is_empty()
        && host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_'));
    if !name_like {
        return Err(format!("\"{text}\" is neither an address nor a room code."));
    }
    Ok(Target::Host(host.to_string(), port))
}

fn resolve(target: &Target) -> io::Result<Vec<SocketAddrV4>> {
    let (host, port) = match target {
        Target::Addr(addr) => return Ok(vec![*addr]),
        Target::Host(host, port) => (host, *port),
    };
    let not_found = |detail: String| {
        io::Error::new(
            io::ErrorKind::NotFound,
            format!("Could not find \"{host}\": it is neither a room code nor a computer on this network{detail}."),
        )
    };
    let found: Vec<SocketAddrV4> = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|e| not_found(format!(" ({e})")))?
        .filter_map(|addr| match addr {
            SocketAddr::V4(v4) => Some(v4),
            SocketAddr::V6(_) => None,
        })
        .collect();
    if found.is_empty() {
        return Err(not_found(String::new()));
    }
    Ok(found)
}

fn connect_first(candidates: &[SocketAddrV4], timeout: Duration) -> io::Result<(TcpStream, SocketAddrV4)> {
    let mut last = io::Error::new(io::ErrorKind::NotFound, "No address to connect to.");
    for &addr in candidates {
        match TcpStream::connect_timeout(&SocketAddr::V4(addr), timeout) {
            Ok(stream) => return Ok((stream, addr)),
            Err(e) => {
                let text = match e.kind() {
                    io::ErrorKind::ConnectionRefused => format!("No room is open at {addr}."),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => format!(
                        "Nobody answered at {addr}. Check the address, and that the host's firewall lets \
                         Nekketsu Soccer Recomp in."
                    ),
                    _ => format!("Could not reach the room at {addr}: {e}"),
                };
                last = io::Error::new(e.kind(), text);
            }
        }
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(text: &str) -> Target {
        Target::Addr(text.parse().unwrap())
    }

    #[test]
    fn targets() {
        assert_eq!(parse_target(" 192.168.1.5 "), Ok(addr("192.168.1.5:47778")));
        assert_eq!(parse_target("192.168.1.5:5000"), Ok(addr("192.168.1.5:5000")));
        let code = code::encode("10.0.0.7:47790".parse().unwrap());
        assert_eq!(parse_target(&code), Ok(addr("10.0.0.7:47790")));
        assert_eq!(parse_target(&code.to_lowercase().replace('-', " ")), Ok(addr("10.0.0.7:47790")));
        assert_eq!(parse_target("localhost:5000"), Ok(Target::Host("localhost".into(), 5000)));
        assert_eq!(parse_target("gaming-pc"), Ok(Target::Host("gaming-pc".into(), DEFAULT_LOBBY_PORT)));
        assert_eq!(parse_target("my.pc.lan : 47778"), Ok(Target::Host("my.pc.lan".into(), 47_778)));
        assert!(parse_target("").is_err());
        assert!(parse_target("192.168.1.5:99999").unwrap_err().contains("99999"));
        assert!(parse_target("host:0").is_err());
        assert!(parse_target("two words").is_err());
        // A code with one symbol changed, in a way its check bits catch.
        let typo = (0..10)
            .flat_map(|i| "0123456789ABCDEFGHJKMNPQRSTVWXYZ".chars().map(move |c| (i, c)))
            .map(|(i, c)| {
                let mut symbols: Vec<char> = code.chars().filter(|&s| s != '-').collect();
                symbols[i] = c;
                symbols.into_iter().collect::<String>()
            })
            .find(|typo| code::decode(typo).is_none())
            .unwrap();
        assert!(parse_target(&typo).unwrap_err().contains("not a valid room code"));
    }

    #[test]
    fn unknown_names_and_closed_ports_say_why() {
        let e = resolve(&Target::Host("no-such-pc.invalid".into(), 47_778)).unwrap_err();
        assert!(e.to_string().contains("no-such-pc.invalid"), "{e}");
        // A port nobody listens on (bound, then closed). Windows takes about 2 s to refuse on loopback.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let e = connect_first(&[SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)], Duration::from_secs(8)).unwrap_err();
        assert_eq!(e.to_string(), format!("No room is open at 127.0.0.1:{port}."));
    }
}
