//! Rooms announcing themselves on the LAN, and the browser that lists them.
//!
//! A room sends a JSON beacon about once a second (and soon after it changed) to UDP
//! [`DISCOVERY_PORT`]: a subnet broadcast on each of the PC's IPv4 networks, a multicast to
//! [`DISCOVERY_GROUP`] on each interface, and both on loopback (`127.255.255.255`, and the group on
//! `127.0.0.1`) for launchers on the same PC, which then hear the room even without a network. A
//! browser binds the port with `SO_REUSEADDR`, so every browser of the PC gets every broadcast and
//! multicast datagram. Each browser uses its own ephemeral port for unicast ping replies
//! because Windows would deliver them to only one listener on the shared discovery port.
//!
//! Anybody on the LAN can send beacons, and repeat a room's. So a room belongs to the address it
//! was first heard from (its origin): only beacons from there update it, keep it listed or close
//! it, and its address is the origin's (or loopback, once the room is heard through loopback: only
//! this PC sends from there). A browser also keeps bounded tables (at most 4 rooms per address, 64
//! in all, where the address with the most gives one up for a newcomer; 64 closed rooms), and sends
//! its list once per [`LIST_EVERY`] whatever arrives.

use crate::room::{clean_build, clean_line, clean_name, Summary, MAX_ROOM_NAME_CHARS};
use crate::{net, util, wire};
use crate::{Phase, RoomInfo, DISCOVERY_GROUP, DISCOVERY_PORT, MAX_MEMBERS, PROTOCOL_VERSION, SLOTS};
use serde::{Deserialize, Serialize};
use socket2::{Domain, Protocol, SockAddr, Socket, Type};
use std::collections::HashMap;
use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub(crate) const MARK: &str = "nsr-room";
const ANNOUNCE_EVERY: Duration = Duration::from_secs(1);
const SOON_AFTER_CHANGE: Duration = Duration::from_millis(150);
/// A room not heard from for this long is gone.
pub(crate) const STALE: Duration = Duration::from_millis(3500);
const REFRESH_INTERFACES: Duration = Duration::from_secs(5);
/// How often a browser sends its list: at least, and at most.
pub(crate) const LIST_EVERY: Duration = Duration::from_millis(900);
const POLL: Duration = Duration::from_millis(100);
const PING_EVERY: Duration = Duration::from_secs(5);
const PING_BUDGET: Duration = Duration::from_millis(200);
const LOOPBACK_BROADCAST: Ipv4Addr = Ipv4Addr::new(127, 255, 255, 255);
/// Rooms a browser tracks at once.
pub(crate) const MAX_ROOMS: usize = 64;
/// Rooms one address may announce at once (a PC hosts a room, a few when testing).
pub(crate) const MAX_ROOMS_PER_ADDRESS: usize = 4;
/// Closed rooms remembered.
const MAX_CLOSED: usize = 64;

/// One announcement. Every field defaults so that other versions' beacons still parse.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Beacon {
    pub nsr: String,
    pub protocol: u32,
    /// Random per room: the same room heard on several networks is one room.
    pub id: String,
    pub room_name: String,
    pub host_name: String,
    pub lobby_port: u16,
    pub room_code: String,
    pub players: u8,
    pub members: u8,
    pub phase: String,
    pub build: String,
    /// The beacon's source socket can answer a ping.
    pub ping: bool,
    /// The room just closed.
    pub closing: bool,
}

fn phase_name(phase: Phase) -> &'static str {
    match phase {
        Phase::Lobby => "lobby",
        Phase::Countdown => "countdown",
        Phase::Playing => "playing",
    }
}

fn parse_phase(name: &str) -> Phase {
    match name {
        "countdown" => Phase::Countdown,
        "playing" => Phase::Playing,
        _ => Phase::Lobby,
    }
}

pub(crate) struct AdvertiserSetup {
    pub bind_ip: Ipv4Addr,
    pub port: u16,
    pub id: String,
    pub lobby_port: u16,
    pub room_code: String,
    pub build: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Broadcast(Ipv4Addr),
    /// The group, through this interface.
    Multicast(Ipv4Addr),
}

/// Where a room listening on `bind_ip` announces itself: only where it can be reached.
pub(crate) fn targets(bind_ip: Ipv4Addr, locals: &[net::LocalV4]) -> Vec<Target> {
    let mut out = Vec::new();
    if bind_ip.is_unspecified() || bind_ip.is_loopback() {
        out.push(Target::Broadcast(LOOPBACK_BROADCAST));
        out.push(Target::Multicast(Ipv4Addr::LOCALHOST));
    }
    if bind_ip.is_loopback() {
        return out;
    }
    let mut interfaces = Vec::new();
    for local in locals.iter().filter(|l| bind_ip.is_unspecified() || l.ip == bind_ip) {
        if let Some(broadcast) = net::subnet_broadcast(local.ip, local.prefix) {
            if !out.contains(&Target::Broadcast(broadcast)) {
                out.push(Target::Broadcast(broadcast));
            }
        }
        // One multicast per interface, through its first address.
        let first_of_interface = match local.index {
            Some(index) if interfaces.contains(&index) => false,
            Some(index) => {
                interfaces.push(index);
                true
            }
            None => true,
        };
        if first_of_interface {
            out.push(Target::Multicast(local.ip));
        }
    }
    out
}

fn interfaces_for(bind_ip: Ipv4Addr) -> Vec<net::LocalV4> {
    if bind_ip.is_loopback() {
        Vec::new()
    } else {
        net::local_ipv4s()
    }
}

/// The advertiser thread: announces `summary` until `stop`, or until the room thread is gone; then
/// tells the browsers the room closed.
pub(crate) fn advertise(setup: AdvertiserSetup, first: Summary, summaries: Receiver<Summary>, stop: Arc<AtomicBool>) {
    let Ok(socket) = sender_socket(setup.bind_ip) else {
        return;
    };
    let mut echo = socket.try_clone().ok().map(UdpSocket::from).filter(|s| s.set_read_timeout(Some(POLL)).is_ok());
    let mut packet = [0u8; 4096];
    let mut summary = first;
    let mut targets = targets(setup.bind_ip, &interfaces_for(setup.bind_ip));
    let mut targets_at = Instant::now();
    let mut next = Instant::now();
    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let now = Instant::now();
        if now >= next {
            if now.duration_since(targets_at) >= REFRESH_INTERFACES {
                targets = self::targets(setup.bind_ip, &interfaces_for(setup.bind_ip));
                targets_at = now;
            }
            send(&socket, &targets, &beacon(&setup, &summary, false, echo.is_some()), setup.port);
            next = now + ANNOUNCE_EVERY;
        }
        // Wait on the beacon socket between announcements so replies do not
        // include the advertiser's polling interval in the measured RTT.
        let wait = if echo.is_some() { Duration::ZERO } else { POLL };
        match summaries.recv_timeout(wait) {
            Ok(changed) => {
                summary = changed;
                next = next.min(Instant::now() + SOON_AFTER_CHANGE);
            }
            Err(RecvTimeoutError::Timeout) => {
                if let Some(sock) = &echo {
                    match sock.recv_from(&mut packet) {
                        Ok((12, SocketAddr::V4(peer))) if packet.starts_with(b"NSR?") => {
                            packet[3] = b'!';
                            let _ = sock.send_to(&packet[..12], peer);
                        }
                        Err(e) if !wire::is_timeout(&e) && e.kind() != io::ErrorKind::ConnectionReset => {
                            // Keep announcing even if this interface cannot receive replies.
                            echo = None;
                        }
                        _ => {}
                    }
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    send(&socket, &targets, &beacon(&setup, &summary, true, false), setup.port);
}

fn sender_socket(bind_ip: Ipv4Addr) -> io::Result<Socket> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    socket.set_broadcast(true)?;
    let _ = socket.set_multicast_loop_v4(true);
    let _ = socket.set_multicast_ttl_v4(1);
    socket.bind(&SockAddr::from(SocketAddrV4::new(bind_ip, 0)))?;
    Ok(socket)
}

fn beacon(setup: &AdvertiserSetup, summary: &Summary, closing: bool, ping: bool) -> Vec<u8> {
    serde_json::to_vec(&Beacon {
        nsr: MARK.into(),
        protocol: PROTOCOL_VERSION,
        id: setup.id.clone(),
        room_name: summary.room_name.clone(),
        host_name: summary.host_name.clone(),
        lobby_port: setup.lobby_port,
        room_code: setup.room_code.clone(),
        players: summary.players,
        members: summary.members,
        phase: phase_name(summary.phase).into(),
        build: setup.build.clone(),
        ping,
        closing,
    })
    .unwrap_or_default()
}

fn send(socket: &Socket, targets: &[Target], payload: &[u8], port: u16) {
    for target in targets {
        match *target {
            Target::Broadcast(ip) => {
                let _ = socket.send_to(payload, &SockAddr::from(SocketAddrV4::new(ip, port)));
            }
            Target::Multicast(interface) => {
                if socket.set_multicast_if_v4(&interface).is_ok() {
                    let _ = socket.send_to(payload, &SockAddr::from(SocketAddrV4::new(DISCOVERY_GROUP, port)));
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct BrowseOptions {
    pub bind_ip: Ipv4Addr,
    pub port: u16,
}

impl Default for BrowseOptions {
    fn default() -> BrowseOptions {
        BrowseOptions { bind_ip: Ipv4Addr::UNSPECIFIED, port: DISCOVERY_PORT }
    }
}

pub(crate) struct Browser {
    stop: Arc<AtomicBool>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl Browser {
    pub fn start(build: &str, rooms: Sender<Vec<RoomInfo>>, options: BrowseOptions) -> io::Result<Browser> {
        let socket = listen_socket(options.bind_ip, options.port).map_err(|e| {
            io::Error::new(e.kind(), format!("Could not listen for rooms on UDP port {}: {e}", options.port))
        })?;
        let stop = Arc::new(AtomicBool::new(false));
        let build = clean_build(build);
        let thread = {
            let stop = Arc::clone(&stop);
            util::spawn("nsr-lobby-browser", move || browse(socket, options.bind_ip, build, rooms, stop))?
        };
        Ok(Browser { stop, thread: Mutex::new(Some(thread)) })
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        let thread = util::lock(&self.thread).take();
        if let Some(thread) = thread {
            let _ = thread.join();
        }
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        self.stop();
    }
}

fn listen_socket(bind_ip: Ipv4Addr, port: u16) -> io::Result<UdpSocket> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    socket.set_reuse_address(true)?;
    socket.bind(&SockAddr::from(SocketAddrV4::new(bind_ip, port)))?;
    let socket: UdpSocket = socket.into();
    socket.set_read_timeout(Some(POLL))?;
    Ok(socket)
}

/// Joins the group on loopback and on every interface; again later for new interfaces (joining
/// twice fails harmlessly).
fn join_group(socket: &UdpSocket, bind_ip: Ipv4Addr) {
    let mut interfaces = Vec::new();
    if bind_ip.is_unspecified() || bind_ip.is_loopback() {
        interfaces.push(Ipv4Addr::LOCALHOST);
    }
    if bind_ip.is_unspecified() {
        interfaces.extend(net::local_ipv4s().into_iter().map(|l| l.ip));
    } else if !bind_ip.is_loopback() {
        interfaces.push(bind_ip);
    }
    for interface in interfaces {
        let _ = socket.join_multicast_v4(&DISCOVERY_GROUP, &interface);
    }
}

struct Heard {
    beacon: Beacon,
    source_port: u16,
    next_ping: Instant,
    ping_ms: Option<u32>,
    /// Where the room was first heard from. Its beacons are public, so anybody can repeat them;
    /// only those from here update the room, keep it listed and close it.
    origin: Ipv4Addr,
    /// Last heard from the origin.
    last: Instant,
    /// Last heard through loopback while the origin is another address: the room is on this PC,
    /// and loopback reaches it (only this PC sends from loopback).
    via_loopback: Option<Instant>,
}

/// The rooms a browser knows, within bounds whatever arrives.
#[derive(Default)]
struct Table {
    rooms: HashMap<String, Heard>,
    /// Rooms that announced their end, so that a late beacon does not bring them back.
    closed: HashMap<String, Instant>,
}

impl Table {
    #[cfg(test)]
    fn hear(&mut self, data: &[u8], from: Ipv4Addr, now: Instant) {
        self.hear_from(data, SocketAddrV4::new(from, 0), now);
    }

    fn hear_from(&mut self, data: &[u8], source: SocketAddrV4, now: Instant) {
        let from = *source.ip();
        let Ok(beacon) = serde_json::from_slice::<Beacon>(data) else {
            return;
        };
        if beacon.nsr != MARK || beacon.lobby_port == 0 {
            return;
        }
        let key = match clean_line(&beacon.id, 64) {
            id if id.is_empty() => format!("{from}:{}", beacon.lobby_port),
            id => id,
        };
        if beacon.closing {
            if self.rooms.get(&key).is_some_and(|room| room.origin == from) {
                self.rooms.remove(&key);
                if self.closed.len() >= MAX_CLOSED {
                    if let Some(oldest) = self.closed.iter().min_by_key(|(_, at)| **at).map(|(key, _)| key.clone()) {
                        self.closed.remove(&oldest);
                    }
                }
                self.closed.insert(key, now);
            }
            return;
        }
        if self.closed.contains_key(&key) {
            return;
        }
        if let Some(room) = self.rooms.get_mut(&key) {
            if !same_lobby(&room.beacon, &beacon) {
                return;
            }
            if from == room.origin {
                if !beacon.ping {
                    room.ping_ms = None;
                }
                room.beacon = beacon;
                room.last = now;
            } else if from.is_loopback() {
                room.via_loopback = Some(now);
            }
            // From anywhere else, a repeat: it changes nothing.
            return;
        }
        self.make_room_for(from, now);
        self.rooms.insert(key, Heard {
            beacon, origin: from, last: now, via_loopback: None,
            source_port: source.port(), next_ping: now, ping_ms: None,
        });
    }

    /// One shared deadline for the whole batch. Only probe the original
    /// sender of a compatible beacon, never a target provided in its JSON.
    fn measure(&mut self, socket: &UdpSocket, build: &str, now: Instant) {
        let mut pending = HashMap::new();
        let mut packet = [0u8; 64];
        packet[..4].copy_from_slice(b"NSR?");
        for (key, room) in &mut self.rooms {
            let b = &room.beacon;
            if now < room.next_ping || !b.ping || b.protocol != PROTOCOL_VERSION || clean_build(&b.build) != build
                || room.source_port == 0 || room.origin.is_unspecified() || room.origin.is_multicast() || room.origin.is_broadcast()
            {
                continue;
            }
            room.next_ping = now + PING_EVERY;
            room.ping_ms = None;
            let peer = SocketAddrV4::new(room.origin, room.source_port);
            let token = util::random_u64().to_le_bytes();
            packet[4..12].copy_from_slice(&token);
            let sent = Instant::now();
            if socket.send_to(&packet[..12], peer).is_ok() {
                pending.insert(token, (key.clone(), peer, sent));
            }
        }
        let deadline = now + PING_BUDGET;
        while !pending.is_empty() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() || socket.set_read_timeout(Some(remaining)).is_err() {
                break;
            }
            match socket.recv_from(&mut packet) {
                Ok((12, SocketAddr::V4(from))) if packet.starts_with(b"NSR!") => {
                    let token: &[u8] = &packet[4..12];
                    if let Some((key, peer, sent)) = pending.get(token) {
                        if from == *peer {
                            self.rooms.get_mut(key).unwrap().ping_ms = Some((sent.elapsed().as_millis() as u32).max(1));
                            pending.remove(token);
                        }
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::ConnectionReset => continue,
                Err(_) => break,
                _ => {}
            }
        }
    }

    /// A place for a new room from `from`: within the address's share, then within the table,
    /// where the address announcing the most rooms gives one up. Whoever makes up ids thus only
    /// ever replaces its own rooms, and rooms opened later always find a place.
    fn make_room_for(&mut self, from: Ipv4Addr, now: Instant) {
        if self.rooms.values().filter(|room| room.origin == from).count() >= MAX_ROOMS_PER_ADDRESS {
            self.evict(|room| room.origin == from);
            return;
        }
        if self.rooms.len() >= MAX_ROOMS {
            self.prune(now);
        }
        if self.rooms.len() >= MAX_ROOMS {
            let mut by_origin: HashMap<Ipv4Addr, usize> = HashMap::new();
            for room in self.rooms.values() {
                *by_origin.entry(room.origin).or_default() += 1;
            }
            let most = by_origin.values().copied().max().unwrap_or(0);
            self.evict(|room| by_origin.get(&room.origin) == Some(&most));
        }
    }

    /// Forgets the least recently heard of the rooms `which` picks.
    fn evict(&mut self, which: impl Fn(&Heard) -> bool) {
        let stalest = self.rooms.iter().filter(|(_, room)| which(room)).min_by_key(|(_, room)| room.last).map(|(key, _)| key.clone());
        if let Some(key) = stalest {
            self.rooms.remove(&key);
        }
    }

    fn prune(&mut self, now: Instant) {
        self.rooms.retain(|_, room| now.duration_since(room.last) <= STALE);
        self.closed.retain(|_, at| now.duration_since(*at) <= STALE * 2);
    }

    fn list(&self, build: &str, now: Instant) -> Vec<RoomInfo> {
        let mut list: Vec<RoomInfo> = self
            .rooms
            .values()
            .filter(|heard| now.duration_since(heard.last) <= STALE)
            .map(|heard| {
                let ip = match heard.via_loopback {
                    Some(at) if now.duration_since(at) <= STALE => Ipv4Addr::LOCALHOST,
                    _ => heard.origin,
                };
                let beacon = &heard.beacon;
                let room_build = clean_build(&beacon.build);
                RoomInfo {
                    room_name: clean_line(&beacon.room_name, MAX_ROOM_NAME_CHARS),
                    host_name: clean_name(&beacon.host_name),
                    address: SocketAddrV4::new(ip, beacon.lobby_port).to_string(),
                    room_code: clean_line(&beacon.room_code, 16),
                    players: beacon.players.min(SLOTS),
                    members: beacon.members.min(MAX_MEMBERS as u8),
                    phase: parse_phase(&beacon.phase),
                    compatible: beacon.protocol == PROTOCOL_VERSION && room_build == build,
                    build: room_build,
                    ping_ms: heard.ping_ms,
                    age_ms: u64::try_from(now.duration_since(heard.last).as_millis()).unwrap_or(u64::MAX),
                }
            })
            .collect();
        list.sort_by(|a, b| {
            (!a.compatible, a.room_name.to_lowercase(), &a.address).cmp(&(!b.compatible, b.room_name.to_lowercase(), &b.address))
        });
        list
    }
}

/// Two beacons of one lobby: what a room never changes while it is open.
fn same_lobby(a: &Beacon, b: &Beacon) -> bool {
    a.protocol == b.protocol && a.lobby_port == b.lobby_port && a.room_code == b.room_code && a.build == b.build
}

fn browse(socket: UdpSocket, bind_ip: Ipv4Addr, build: String, out: Sender<Vec<RoomInfo>>, stop: Arc<AtomicBool>) {
    let mut table = Table::default();
    let meter = UdpSocket::bind(SocketAddrV4::new(bind_ip, 0)).ok();
    let mut join_at = Instant::now();
    let mut list_at = Instant::now();
    let mut errors = 0u32;
    let mut buf = [0u8; 4096];
    while !stop.load(Ordering::SeqCst) {
        if Instant::now() >= join_at {
            join_group(&socket, bind_ip);
            join_at = Instant::now() + REFRESH_INTERFACES;
        }
        match socket.recv_from(&mut buf) {
            Ok((n, SocketAddr::V4(from))) => {
                errors = 0;
                table.hear_from(&buf[..n], from, Instant::now());
            }
            Ok(_) => {}
            Err(e) if wire::is_timeout(&e) => {}
            // Such as a datagram too long for the buffer, or a reset reported for an earlier one:
            // keep listening, without spinning on an error that repeats.
            Err(_) => {
                errors = errors.saturating_add(1);
                if errors > 8 {
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        }
        // The list goes out once per LIST_EVERY, changed or not: a flood cannot flood the app.
        let now = Instant::now();
        if now >= list_at {
            table.prune(now);
            if let Some(socket) = &meter {
                table.measure(socket, &build, now);
            }
            if out.send(table.list(&build, Instant::now())).is_err() {
                break;
            }
            list_at = now + LIST_EVERY;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::LocalV4;

    fn ip(text: &str) -> Ipv4Addr {
        text.parse().unwrap()
    }

    #[test]
    fn announcement_targets() {
        let locals = [
            LocalV4 { ip: ip("192.168.1.88"), prefix: 24, index: Some(7) },
            LocalV4 { ip: ip("192.168.0.10"), prefix: 24, index: Some(7) },
            LocalV4 { ip: ip("100.82.29.91"), prefix: 32, index: Some(30) },
        ];
        use Target::*;
        assert_eq!(
            targets(Ipv4Addr::UNSPECIFIED, &locals),
            [
                Broadcast(LOOPBACK_BROADCAST),
                Multicast(Ipv4Addr::LOCALHOST),
                Broadcast(ip("192.168.1.255")),
                Multicast(ip("192.168.1.88")),
                Broadcast(ip("192.168.0.255")),
                Multicast(ip("100.82.29.91")),
            ]
        );
        assert_eq!(targets(Ipv4Addr::LOCALHOST, &locals), [Broadcast(LOOPBACK_BROADCAST), Multicast(Ipv4Addr::LOCALHOST)]);
        assert_eq!(targets(ip("192.168.0.10"), &locals), [Broadcast(ip("192.168.0.255")), Multicast(ip("192.168.0.10"))]);
    }

    fn beacon_bytes(id: &str, name: &str, build: &str, closing: bool) -> Vec<u8> {
        serde_json::to_vec(&Beacon {
            nsr: MARK.into(),
            protocol: PROTOCOL_VERSION,
            id: id.into(),
            room_name: name.into(),
            host_name: "Ken".into(),
            lobby_port: 47_778,
            room_code: "ABCD-EFGH-JK".into(),
            players: 1,
            members: 3,
            phase: "playing".into(),
            build: build.into(),
            ping: false,
            closing,
        })
        .unwrap()
    }

    fn copy_with(id: &str, edit: impl FnOnce(&mut Beacon)) -> Vec<u8> {
        let mut beacon: Beacon = serde_json::from_slice(&beacon_bytes(id, "Friday", "b1", false)).unwrap();
        edit(&mut beacon);
        serde_json::to_vec(&beacon).unwrap()
    }

    #[test]
    fn one_room_heard_many_ways() {
        let t0 = Instant::now();
        let mut table = Table::default();
        let ms = |n| t0 + Duration::from_millis(n);
        let friday = || beacon_bytes("r1", "Friday", "b1", false);
        // A room on a PC with several networks: its first beacon says where it is.
        table.hear(&friday(), ip("100.82.29.91"), ms(0));
        table.hear(&friday(), ip("192.168.1.88"), ms(1));
        table.hear(&friday(), ip("172.31.176.1"), ms(1));
        table.hear(&beacon_bytes("r2", "Another", "b2", false), ip("192.168.1.30"), ms(2));
        table.hear(b"not json", ip("192.168.1.30"), ms(3));
        table.hear(br#"{"nsr":"something else","lobbyPort":1}"#, ip("192.168.1.30"), ms(3));
        let list = table.list("b1", ms(500));
        assert_eq!(list.len(), 2);
        let room = &list[0];
        assert_eq!(
            (room.room_name.as_str(), room.address.as_str(), room.compatible, room.phase, room.age_ms),
            ("Friday", "100.82.29.91:47778", true, Phase::Playing, 500)
        );
        assert_eq!((list[1].room_name.as_str(), list[1].compatible), ("Another", false), "other builds come last");

        // Heard through loopback too: the room is on this PC, and loopback reaches it.
        table.hear(&friday(), Ipv4Addr::LOCALHOST, ms(600));
        assert_eq!(table.list("b1", ms(700))[0].address, "127.0.0.1:47778");
        // Only its origin keeps it listed.
        for at in [1000, 2000, 3000] {
            table.hear(&friday(), ip("100.82.29.91"), ms(at));
        }
        let later = table.list("b1", ms(4200));
        assert_eq!(later.len(), 1, "r2 went silent");
        assert_eq!(later[0].address, "100.82.29.91:47778", "loopback went silent: the origin again");
        table.hear(&friday(), ip("192.168.1.88"), ms(6000));
        assert!(table.list("b1", ms(6600)).is_empty(), "its origin went silent");

        // Closed, and a late beacon does not bring it back.
        let mut table = Table::default();
        table.hear(&friday(), Ipv4Addr::LOCALHOST, ms(0));
        table.hear(&copy_with("r1", |b| b.players = 2), Ipv4Addr::LOCALHOST, ms(50));
        assert_eq!(table.list("b1", ms(60))[0].players, 2, "the origin updates its room");
        table.hear(&beacon_bytes("r1", "Friday", "b1", true), Ipv4Addr::LOCALHOST, ms(100));
        table.hear(&friday(), Ipv4Addr::LOCALHOST, ms(101));
        assert!(table.list("b1", ms(200)).is_empty());
    }

    #[test]
    fn repeating_a_rooms_beacons_neither_closes_nor_changes_it() {
        let t0 = Instant::now();
        let at = |n| t0 + Duration::from_secs(n);
        let (real, other) = (ip("192.168.1.30"), ip("192.168.1.66"));
        let mut table = Table::default();
        table.hear(&beacon_bytes("r1", "Friday", "b1", false), real, at(0));
        let forged = copy_with("r1", |b| {
            b.room_name = "Free stuff".into();
            b.host_name = "Mallory".into();
            b.players = 0;
            b.phase = "lobby".into();
        });
        let elsewhere = copy_with("r1", |b| b.lobby_port = 1234);
        // The room announces itself every second; somebody else copies it and closes it, every second.
        for n in 1..20 {
            table.hear(&beacon_bytes("r1", "Friday", "b1", false), real, at(n));
            table.hear(&beacon_bytes("r1", "Friday", "b1", false), other, at(n));
            table.hear(&forged, other, at(n));
            table.hear(&elsewhere, real, at(n));
            table.hear(&beacon_bytes("r1", "Friday", "b1", true), other, at(n));
            let list = table.list("b1", at(n));
            assert_eq!(list.len(), 1, "at {n} s");
            let room = &list[0];
            assert_eq!(
                (room.room_name.as_str(), room.host_name.as_str(), room.address.as_str(), room.players, room.phase),
                ("Friday", "Ken", "192.168.1.30:47778", 1, Phase::Playing),
                "at {n} s"
            );
        }
        assert!(table.closed.is_empty());
        // The room itself closes it.
        table.hear(&beacon_bytes("r1", "Friday", "b1", true), real, at(20));
        assert!(table.list("b1", at(20)).is_empty());
    }

    #[test]
    fn made_up_rooms_cannot_crowd_out_real_ones() {
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        // One address announces 64 made-up rooms, each twice, well within the time rooms stay listed.
        let spammer = ip("192.168.1.66");
        let mut table = Table::default();
        for round in 0..2 {
            for i in 0..64 {
                table.hear(&beacon_bytes(&format!("fake-{i}"), "Spam", "b1", false), spammer, ms(round * 1000 + i));
            }
        }
        assert_eq!(table.rooms.len(), MAX_ROOMS_PER_ADDRESS);
        table.hear(&beacon_bytes("real", "Friday", "b1", false), ip("192.168.1.30"), ms(2500));
        assert!(table.list("b1", ms(2500)).iter().any(|room| room.room_name == "Friday"), "a room opened later is listed");

        // Many addresses fill the table with made-up rooms, again and again: a newcomer still
        // finds a place, given up by an address holding the most rooms.
        let mut table = Table::default();
        for round in 0..3 {
            for host in 0..40u8 {
                for i in 0..MAX_ROOMS_PER_ADDRESS {
                    let id = format!("fake-{host}-{i}");
                    table.hear(&beacon_bytes(&id, "Spam", "b1", false), Ipv4Addr::new(10, 0, 0, host), ms(round * 1000 + u64::from(host)));
                }
            }
        }
        assert_eq!(table.rooms.len(), MAX_ROOMS);
        let before: HashMap<Ipv4Addr, usize> = table.rooms.values().fold(HashMap::new(), |mut count, room| {
            *count.entry(room.origin).or_default() += 1;
            count
        });
        let most = before.values().copied().max().unwrap();
        table.hear(&beacon_bytes("real", "Friday", "b1", false), ip("192.168.1.30"), ms(3000));
        assert_eq!(table.rooms.len(), MAX_ROOMS);
        assert!(table.list("b1", ms(3000)).iter().any(|room| room.room_name == "Friday"));
        let gave_up = before
            .iter()
            .filter(|&(&origin, &rooms)| table.rooms.values().filter(|room| room.origin == origin).count() < rooms)
            .map(|(_, &rooms)| rooms)
            .collect::<Vec<_>>();
        assert_eq!(gave_up, [most], "one room, from an address with the most");
    }

    #[test]
    fn a_flood_of_made_up_rooms_stays_bounded() {
        let t0 = Instant::now();
        let mut table = Table::default();
        table.hear(&beacon_bytes("real", "Friday", "b1", false), ip("192.168.1.30"), t0);
        for i in 0..5000u64 {
            let at = t0 + Duration::from_micros(i * 200);
            table.hear(&beacon_bytes(&format!("fake-{i}"), "Spam", "b1", false), ip("192.168.1.66"), at);
            // ...and closing beacons for rooms it never announced.
            table.hear(&beacon_bytes(&format!("gone-{i}"), "Spam", "b1", true), ip("192.168.1.66"), at);
        }
        assert_eq!(table.rooms.len(), 1 + MAX_ROOMS_PER_ADDRESS);
        assert!(table.closed.is_empty(), "nothing it did not hear is remembered closed");
        assert!(table.list("b1", t0 + Duration::from_secs(1)).iter().any(|room| room.room_name == "Friday"));

        // Closed rooms are remembered within bounds too.
        let mut table = Table::default();
        for i in 0..500u64 {
            let id = format!("room-{i}");
            let at = t0 + Duration::from_millis(i);
            table.hear(&beacon_bytes(&id, "Brief", "b1", false), ip("192.168.1.66"), at);
            table.hear(&beacon_bytes(&id, "Brief", "b1", true), ip("192.168.1.66"), at);
        }
        assert!(table.closed.len() <= MAX_CLOSED, "{}", table.closed.len());
        assert!(table.rooms.is_empty());
    }
}
