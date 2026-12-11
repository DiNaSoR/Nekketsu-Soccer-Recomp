//! The room's sockets and threads: the listener, a reader and a writer per connection, the room
//! thread that owns the [`Room`], and the advertiser.

use crate::bridge::{self, MatchRelay, RelayTcpOut};
use crate::discovery::{self, AdvertiserSetup};
use crate::net::{self, ConnAddrs};
use crate::room::{self, ConnId, Effect, Room, Setup, Summary, Timing};
use crate::session;
use crate::util::{self, LiveGuard};
use crate::wire::{self, ClientMsg, Hello, LineReader, Read1, ServerMsg, MAX_HANDSHAKE_LINE, MAX_MEMBER_LINE};
use crate::{code, LobbyEvent, ServerConfig, DEFAULT_GAME_PORT, DISCOVERY_PORT};
use std::collections::HashMap;
use std::io::{self, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Connections at once (two threads each). A room holds 8 members; the rest of the places serve
/// connections that have not said hello yet, and refused ones on their way out.
pub(crate) const MAX_CONNECTIONS: usize = 32;
/// Connections that have not said hello yet: they cannot take the places members need.
pub(crate) const MAX_PENDING: usize = 16;
pub(crate) const MAX_PENDING_PER_IP: usize = 4;
/// Connections from one address of another PC (this PC's own launchers are not limited).
pub(crate) const MAX_CONNECTIONS_PER_IP: usize = 8;
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const ACCEPT_POLL: Duration = Duration::from_millis(15);
/// Messages the room thread handles before its changes go out.
const BATCH: usize = 64;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Options {
    pub bind_ip: Ipv4Addr,
    pub discovery_port: u16,
    pub timing: Timing,
    /// Force bridged matches even on loopback (tests).
    pub force_relay: bool,
    /// Bind the host's UDP relay socket (false in tests to simulate UDP blocked -> TCP fallback).
    pub relay_udp: bool,
}

impl Options {
    pub fn new(bind_ip: Ipv4Addr) -> Options {
        Options {
            bind_ip,
            discovery_port: DISCOVERY_PORT,
            timing: Timing::default(),
            force_relay: false,
            relay_udp: true,
        }
    }
}

/// What the connections tell the room thread.
enum ToRoom {
    Hello { conn: ConnId, addrs: ConnAddrs, hello: Hello, out: Sender<Out> },
    Msg(ConnId, ClientMsg),
    /// A game datagram from the host's UDP relay whose destination peer has not reached UDP yet.
    RelayTcp(RelayTcpOut),
    Gone(ConnId),
    Shutdown,
}

/// What the room thread tells a connection's writer.
enum Out {
    Line(String),
    Close,
}

/// Counts connections, in all and by source address, and turns away those that would take the
/// places members need.
#[derive(Default)]
pub(crate) struct Gate {
    state: Mutex<GateState>,
}

#[derive(Default)]
struct GateState {
    total: usize,
    pending: usize,
    by_ip: HashMap<Ipv4Addr, PerIp>,
}

#[derive(Clone, Copy, Default)]
struct PerIp {
    total: usize,
    pending: usize,
}

impl Gate {
    /// A place for a new connection from `ip`, which has not said hello yet; None if it has none.
    pub fn admit(self: &Arc<Gate>, ip: Ipv4Addr) -> Option<Ticket> {
        let mut state = util::lock(&self.state);
        let here = state.by_ip.get(&ip).copied().unwrap_or_default();
        if state.total >= MAX_CONNECTIONS
            || state.pending >= MAX_PENDING
            || here.pending >= MAX_PENDING_PER_IP
            || (!ip.is_loopback() && here.total >= MAX_CONNECTIONS_PER_IP)
        {
            return None;
        }
        state.total += 1;
        state.pending += 1;
        let here = state.by_ip.entry(ip).or_default();
        here.total += 1;
        here.pending += 1;
        Some(Ticket { gate: Arc::clone(self), ip, pending: AtomicBool::new(true) })
    }
}

/// A connection's place: freed when the last of its two threads ends.
pub(crate) struct Ticket {
    gate: Arc<Gate>,
    ip: Ipv4Addr,
    pending: AtomicBool,
}

impl Ticket {
    /// The connection said hello: it no longer counts as pending.
    pub fn greeted(&self) {
        if self.pending.swap(false, Ordering::SeqCst) {
            let mut state = util::lock(&self.gate.state);
            state.pending = state.pending.saturating_sub(1);
            if let Some(here) = state.by_ip.get_mut(&self.ip) {
                here.pending = here.pending.saturating_sub(1);
            }
        }
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let pending = usize::from(*self.pending.get_mut());
        let mut state = util::lock(&self.gate.state);
        state.total = state.total.saturating_sub(1);
        state.pending = state.pending.saturating_sub(pending);
        if let Some(here) = state.by_ip.get_mut(&self.ip) {
            here.total = here.total.saturating_sub(1);
            here.pending = here.pending.saturating_sub(pending);
            if here.total == 0 {
                state.by_ip.remove(&self.ip);
            }
        }
    }
}

pub(crate) struct Inner {
    local_addr: SocketAddr,
    bind_ip: Ipv4Addr,
    primary: Ipv4Addr,
    room_code: String,
    build: String,
    host_key: String,
    timing: Timing,
    to_room: Sender<ToRoom>,
    stop: Arc<AtomicBool>,
    /// Connection threads still running.
    live: Arc<AtomicUsize>,
    room_thread: Mutex<Option<JoinHandle<()>>>,
    threads: Mutex<Vec<JoinHandle<()>>>,
    shut: AtomicBool,
}

impl Inner {
    pub fn start(config: ServerConfig, options: Options) -> io::Result<Inner> {
        let game_port = match config.game_port {
            0 => DEFAULT_GAME_PORT,
            u16::MAX => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "The game port must be below 65535: the second player uses the next one.",
                ))
            }
            port => port,
        };
        let listener = match TcpListener::bind((options.bind_ip, config.lobby_port)) {
            Ok(listener) => listener,
            Err(e) if e.kind() == io::ErrorKind::AddrInUse && config.lobby_port != 0 => {
                TcpListener::bind((options.bind_ip, 0))?
            }
            Err(e) => {
                return Err(io::Error::new(
                    e.kind(),
                    format!("Could not open the room on port {}: {e}", config.lobby_port),
                ))
            }
        };
        listener.set_nonblocking(true)?;
        let local_addr = listener.local_addr()?;
        let port = local_addr.port();
        let primary = if options.bind_ip.is_unspecified() {
            net::primary_ipv4(&net::local_ipv4s(), net::route_probe())
        } else {
            options.bind_ip
        };
        let room_code = code::encode(SocketAddrV4::new(primary, port));
        let build = room::clean_build(&config.build);
        let host_key = util::random_hex(2);
        let timing = options.timing;
        let room = Room::new(
            Setup {
                room_name: config.room_name.clone(),
                host_name: config.host_name.clone(),
                room_code: room_code.clone(),
                build: build.clone(),
                game_port,
                rules: config.rules.clone(),
                host_key: host_key.clone(),
                timing,
                force_relay: options.force_relay,
            },
            Instant::now(),
        );
        let first_summary = room.summary();
        let (to_room, inbox) = mpsc::channel();
        let inner = Inner {
            local_addr,
            bind_ip: options.bind_ip,
            primary,
            room_code: room_code.clone(),
            build: build.clone(),
            host_key,
            timing,
            to_room,
            stop: Arc::new(AtomicBool::new(false)),
            live: Arc::new(AtomicUsize::new(0)),
            room_thread: Mutex::new(None),
            threads: Mutex::new(Vec::new()),
            shut: AtomicBool::new(false),
        };
        // From here on, an error drops `inner`, which shuts down whatever already runs.
        let (summaries, summary_rx) = if config.advertise {
            let (tx, rx) = mpsc::channel();
            (Some(tx), Some(rx))
        } else {
            (None, None)
        };
        let stop = Arc::clone(&inner.stop);
        let to_room_relay = inner.to_room.clone();
        let (bind_ip, relay_udp) = (options.bind_ip, options.relay_udp);
        let room_thread = util::spawn("nsr-lobby-room", move || {
            run_room(room, inbox, to_room_relay, bind_ip, relay_udp, stop, summaries)
        })?;
        *util::lock(&inner.room_thread) = Some(room_thread);

        if let Some(summary_rx) = summary_rx {
            let setup = AdvertiserSetup {
                bind_ip: options.bind_ip,
                port: options.discovery_port,
                id: util::random_hex(1),
                lobby_port: port,
                room_code,
                build,
            };
            let stop = Arc::clone(&inner.stop);
            let advertiser =
                util::spawn("nsr-lobby-advertiser", move || discovery::advertise(setup, first_summary, summary_rx, stop))?;
            util::lock(&inner.threads).push(advertiser);
        }

        let ctx = ConnCtx {
            to_room: inner.to_room.clone(),
            stop: Arc::clone(&inner.stop),
            live: Arc::clone(&inner.live),
            timing,
        };
        let acceptor = util::spawn("nsr-lobby-accept", move || accept_loop(listener, ctx, Arc::new(Gate::default())))?;
        util::lock(&inner.threads).push(acceptor);
        Ok(inner)
    }

    pub fn host_session(&self, name: &str, events: Sender<LobbyEvent>) -> io::Result<session::Inner> {
        if self.shut.load(Ordering::SeqCst) || self.stop.load(Ordering::SeqCst) {
            return Err(io::Error::new(io::ErrorKind::NotConnected, room::ROOM_CLOSED));
        }
        let ip = if self.bind_ip.is_unspecified() { Ipv4Addr::LOCALHOST } else { self.bind_ip };
        let options =
            session::Options { client: session::client_key(), host_key: self.host_key.clone(), timing: self.timing };
        session::Inner::connect_any(&[SocketAddrV4::new(ip, self.local_addr.port())], name, &self.build, events, options)
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    pub fn room_code(&self) -> String {
        self.room_code.clone()
    }

    pub fn addresses(&self) -> Vec<String> {
        let port = self.local_addr.port();
        if !self.bind_ip.is_unspecified() {
            return vec![SocketAddrV4::new(self.bind_ip, port).to_string()];
        }
        net::lobby_addresses(&net::local_ipv4s(), self.primary, port)
    }

    pub fn shutdown(&self) {
        if self.shut.swap(true, Ordering::SeqCst) {
            return;
        }
        // The room thread says bye to every member, then stops everything else.
        let _ = self.to_room.send(ToRoom::Shutdown);
        let room_thread = util::lock(&self.room_thread).take();
        if let Some(thread) = room_thread {
            let _ = thread.join();
        }
        self.stop.store(true, Ordering::SeqCst);
        let threads = std::mem::take(&mut *util::lock(&self.threads));
        for thread in threads {
            let _ = thread.join();
        }
        // Members read their bye and hang up at once; a silent one is cut after `linger`.
        let live = &self.live;
        util::wait_until(self.timing.linger + Duration::from_millis(500), || live.load(Ordering::SeqCst) == 0);
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn connection_threads(&self) -> usize {
        self.live.load(Ordering::SeqCst)
    }
}

impl Drop for Inner {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct ActiveRelay {
    session_id: u32,
    conns: [ConnId; 2],
    relay: MatchRelay,
}

fn run_room(
    mut room: Room,
    inbox: Receiver<ToRoom>,
    to_room: Sender<ToRoom>,
    bind_ip: Ipv4Addr,
    relay_udp: bool,
    stop: Arc<AtomicBool>,
    summaries: Option<Sender<Summary>>,
) {
    let mut conns: HashMap<ConnId, Sender<Out>> = HashMap::new();
    let mut active_relay: Option<ActiveRelay> = None;
    let mut announced: Option<Summary> = None;
    loop {
        let wait = room.next_deadline().saturating_duration_since(Instant::now());
        let mut next = match inbox.recv_timeout(wait) {
            Ok(msg) => Some(msg),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => Some(ToRoom::Shutdown),
        };
        // Whatever else is already waiting goes in the same batch: a burst makes one snapshot.
        let mut handled = 0;
        while let Some(msg) = next.take() {
            handle(&mut room, &mut conns, &active_relay, msg);
            handled += 1;
            if handled < BATCH && !room.is_closed() {
                next = inbox.try_recv().ok();
            }
        }
        room.tick(Instant::now());
        for effect in room.take_effects() {
            match effect {
                Effect::Send(conn, msg) => {
                    if let (Some(out), Some(line)) = (conns.get(&conn), wire::line(&msg)) {
                        let _ = out.send(Out::Line(line));
                    }
                }
                Effect::Close(conn) => {
                    if let Some(out) = conns.remove(&conn) {
                        let _ = out.send(Out::Close);
                    }
                }
                Effect::StartRelay { session_id, key, port, conns: rconns } => {
                    drop(active_relay.take());
                    let tx = to_room.clone();
                    let relay = MatchRelay::start(
                        bind_ip,
                        port,
                        session_id,
                        key,
                        move |pkt| {
                            let _ = tx.send(ToRoom::RelayTcp(pkt));
                        },
                        relay_udp,
                    );
                    active_relay = Some(ActiveRelay { session_id, conns: rconns, relay });
                }
                Effect::StopRelay => {
                    active_relay = None;
                }
            }
        }
        if let Some(summaries) = &summaries {
            let summary = room.summary();
            if announced.as_ref() != Some(&summary) {
                let _ = summaries.send(summary.clone());
                announced = Some(summary);
            }
        }
        if room.is_closed() {
            break;
        }
    }
    drop(active_relay);
    stop.store(true, Ordering::SeqCst);
}

fn handle(room: &mut Room, conns: &mut HashMap<ConnId, Sender<Out>>, active_relay: &Option<ActiveRelay>, msg: ToRoom) {
    let now = Instant::now();
    match msg {
        ToRoom::Hello { conn, addrs, hello, out } => {
            conns.insert(conn, out);
            room.hello(conn, addrs, hello, now);
        }
        ToRoom::Msg(conn, ClientMsg::Game { session_id, data }) => {
            // Fast path: if the destination peer already reached our UDP relay, deliver over UDP directly.
            if let Some(ar) = active_relay {
                if ar.session_id == session_id {
                    let from_slot = if ar.conns[0] == conn {
                        Some(0u8)
                    } else if ar.conns[1] == conn {
                        Some(1u8)
                    } else {
                        None
                    };
                    if let Some(slot) = from_slot {
                        if let Some(bytes) = bridge::decode_b64(&data) {
                            if ar.relay.try_deliver_udp(slot, 1 - slot, &bytes) {
                                room.heard(conn, now);
                                return;
                            }
                        }
                    }
                }
            }
            room.message(conn, ClientMsg::Game { session_id, data }, now);
        }
        ToRoom::Msg(conn, msg) => room.message(conn, msg, now),
        ToRoom::RelayTcp(pkt) => {
            if let Some(ar) = active_relay {
                if ar.session_id == pkt.session_id && pkt.to_slot < 2 {
                    let to_conn = ar.conns[usize::from(pkt.to_slot)];
                    let msg = ServerMsg::Game { session_id: pkt.session_id, data: pkt.data };
                    if let (Some(out), Some(line)) = (conns.get(&to_conn), wire::line(&msg)) {
                        let _ = out.send(Out::Line(line));
                    }
                }
            }
        }
        ToRoom::Gone(conn) => {
            room.gone(conn, now);
            conns.remove(&conn);
        }
        ToRoom::Shutdown => room.close(room::HOST_CLOSED),
    }
}

/// What every connection thread shares.
#[derive(Clone)]
struct ConnCtx {
    to_room: Sender<ToRoom>,
    stop: Arc<AtomicBool>,
    live: Arc<AtomicUsize>,
    timing: Timing,
}

fn accept_loop(listener: TcpListener, ctx: ConnCtx, gate: Arc<Gate>) {
    let mut next_conn: ConnId = 1;
    while !ctx.stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, SocketAddr::V4(peer))) => {
                // Without a place, it is closed at once.
                let Some(ticket) = gate.admit(*peer.ip()) else {
                    continue;
                };
                let conn = next_conn;
                next_conn += 1;
                let guard = LiveGuard::new(&ctx.live);
                let ctx = ctx.clone();
                let _ = util::spawn("nsr-lobby-conn", move || {
                    let _guard = guard;
                    serve(stream, conn, Arc::new(ticket), ctx);
                });
            }
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => std::thread::sleep(ACCEPT_POLL),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => std::thread::sleep(ACCEPT_POLL * 4),
        }
    }
}

/// One connection: reads its lines for the room thread; its writer thread sends the room's.
fn serve(stream: TcpStream, conn: ConnId, ticket: Arc<Ticket>, ctx: ConnCtx) {
    let ConnCtx { to_room, stop, live, timing } = ctx;
    // On Windows an accepted socket inherits the listener's non-blocking mode.
    if stream.set_nonblocking(false).is_err() || stream.set_read_timeout(Some(timing.poll)).is_err() {
        return;
    }
    let _ = stream.set_nodelay(true);
    let (Ok(SocketAddr::V4(peer)), Ok(SocketAddr::V4(local))) = (stream.peer_addr(), stream.local_addr()) else {
        return;
    };
    let addrs = ConnAddrs { observed: *peer.ip(), local: *local.ip() };
    let Ok(write_half) = stream.try_clone() else {
        return;
    };
    let reader_done = Arc::new(AtomicBool::new(false));
    let (out, out_rx) = mpsc::channel();
    {
        let guard = LiveGuard::new(&live);
        let reader_done = Arc::clone(&reader_done);
        let ticket = Arc::clone(&ticket);
        let spawned = util::spawn("nsr-lobby-conn-send", move || {
            let _guard = guard;
            let _ticket = ticket;
            write_loop(write_half, out_rx, &reader_done, timing);
        });
        if spawned.is_err() {
            return;
        }
    }

    // A few hundred bytes are a hello; whoever sends more, or too slowly, is not a member.
    let mut reader = LineReader::new(stream, MAX_HANDSHAKE_LINE);
    let Some(hello) = read_hello(&mut reader, &stop, timing) else {
        reader_done.store(true, Ordering::SeqCst);
        return;
    };
    ticket.greeted();
    reader.set_max(MAX_MEMBER_LINE);
    let mut forwarding = match to_room.send(ToRoom::Hello { conn, addrs, hello, out }) {
        Ok(()) => true,
        Err(mpsc::SendError(ToRoom::Hello { out, .. })) => {
            if let Some(line) = wire::line(&ServerMsg::Refused { reason: room::ROOM_CLOSED.into() }) {
                let _ = out.send(Out::Line(line));
            }
            false
        }
        Err(_) => false,
    };

    // Until the member hangs up, or the writer gave up on it and shut the socket. (A member that
    // only trickles bytes never completes a message: the room drops it as silent.)
    let mut stop_seen: Option<Instant> = None;
    loop {
        match reader.next() {
            Ok(Read1::Line(line)) => {
                if forwarding {
                    if let Ok(msg) = serde_json::from_str::<ClientMsg>(&line) {
                        forwarding = to_room.send(ToRoom::Msg(conn, msg)).is_ok();
                    }
                }
            }
            Ok(Read1::Pending) => {}
            Ok(Read1::Eof) | Err(_) => break,
        }
        if stop.load(Ordering::SeqCst) && stop_seen.get_or_insert_with(Instant::now).elapsed() > timing.linger * 2 {
            break;
        }
    }
    reader_done.store(true, Ordering::SeqCst);
    let _ = to_room.send(ToRoom::Gone(conn));
}

/// The first line, if it comes before the handshake's deadline and the room's end.
fn read_hello(reader: &mut LineReader, stop: &AtomicBool, timing: Timing) -> Option<Hello> {
    let deadline = Instant::now() + timing.handshake;
    loop {
        if stop.load(Ordering::SeqCst) || Instant::now() >= deadline {
            return None;
        }
        match reader.next() {
            Ok(Read1::Line(line)) => return Hello::parse(&line),
            Ok(Read1::Pending) => {}
            Ok(Read1::Eof) | Err(_) => return None,
        }
    }
}

/// Sends what the room thread queues. On `Close` (or when the room forgets the connection) it
/// shuts the sending side and lets the member read everything and hang up first: on Windows,
/// closing a socket with unread data resets it, and the member could lose its last lines.
fn write_loop(stream: TcpStream, out: Receiver<Out>, reader_done: &AtomicBool, timing: Timing) {
    let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
    let mut healthy = true;
    'send: while let Ok(first) = out.recv() {
        let mut batch = String::new();
        let mut closing = false;
        let mut next = Some(first);
        while let Some(item) = next {
            match item {
                Out::Line(line) => batch.push_str(&line),
                Out::Close => {
                    closing = true;
                    break;
                }
            }
            next = out.try_recv().ok();
        }
        if !batch.is_empty() && (&stream).write_all(batch.as_bytes()).is_err() {
            healthy = false;
            break 'send;
        }
        if closing {
            break;
        }
    }
    if healthy {
        let _ = stream.shutdown(Shutdown::Write);
        util::wait_until(timing.linger, || reader_done.load(Ordering::SeqCst));
    }
    let _ = stream.shutdown(Shutdown::Both);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> Ipv4Addr {
        text.parse().unwrap()
    }

    fn greeted(ticket: Ticket) -> Ticket {
        ticket.greeted();
        ticket
    }

    #[test]
    fn the_gate_keeps_places_for_members() {
        let gate = Arc::new(Gate::default());
        let lan = ip("192.168.1.50");
        let waiting: Vec<Ticket> = (0..MAX_PENDING_PER_IP).map(|_| gate.admit(lan).expect("a place")).collect();
        assert!(gate.admit(lan).is_none(), "too many from one address before their hello");
        assert!(gate.admit(ip("192.168.1.51")).is_some(), "another address is not affected");
        // Saying hello frees the waiting place, not the connection's.
        let waiting: Vec<Ticket> = waiting.into_iter().map(greeted).collect();
        let more: Vec<Ticket> =
            (0..MAX_CONNECTIONS_PER_IP - MAX_PENDING_PER_IP).map(|_| greeted(gate.admit(lan).expect("a place"))).collect();
        assert!(gate.admit(lan).is_none(), "too many from one other PC");
        drop(more);
        drop(waiting);
        assert!(util::lock(&gate.state).by_ip.is_empty());
        assert_eq!(util::lock(&gate.state).total, 0);

        // This PC's own launchers are limited by the totals only.
        let local: Vec<Ticket> = (0..10).map(|_| greeted(gate.admit(Ipv4Addr::LOCALHOST).expect("a place"))).collect();
        assert!(local.len() > MAX_CONNECTIONS_PER_IP);
        // Waiting connections from many addresses: no more than MAX_PENDING at once.
        let mut waiting = Vec::new();
        for i in 0..MAX_PENDING {
            waiting.push(gate.admit(Ipv4Addr::new(10, 0, 0, (i / MAX_PENDING_PER_IP) as u8)).expect("a place"));
        }
        assert!(gate.admit(ip("10.0.0.200")).is_none(), "too many waiting");
        waiting.pop();
        assert!(gate.admit(ip("10.0.0.200")).is_some());
        // And no more than MAX_CONNECTIONS in all.
        let mut all = Vec::new();
        while let Some(ticket) = gate.admit(Ipv4Addr::LOCALHOST) {
            all.push(greeted(ticket));
        }
        assert_eq!(local.len() + waiting.len() + all.len(), MAX_CONNECTIONS);
    }
}