//! nsr_lobby - the LAN lobby of Nekketsu Soccer Recomp.
//!
//! One player hosts a room ([`Server`]); everybody, the host included, takes part through a
//! [`Session`]. Rooms announce themselves on the LAN and a [`Browser`] lists them. When the host
//! kicks off, the room counts down and hands every seated player a [`LaunchPlan`]: the exact
//! `NES_NET_*` environment that starts the engine as one peer of a NESRecomp netplay session.
//!
//! No Tauri and no async runtime: std threads and sockets. Every type the launcher's web UI sees
//! serializes in camelCase.
//!
//! THE SIGNATURES IN THIS FILE ARE A CONTRACT shared with the launcher app (launcher/app): keep
//! them; add to them if needed.
//!
//! # Wire protocol
//!
//! The lobby is one TCP connection per member, carrying newline-terminated JSON objects tagged by
//! `"t"` (see `wire.rs`). The member opens with `hello {protocol, name, build, client, hostKey}`;
//! the room answers `welcome {protocol, you}` or `refused {reason}` and closes. Then the room sends
//! `room {room}` (a [`RoomSnapshot`], after every change), `ping {n}` (every second, answered
//! with `pong {n}`: that is [`Member::ping_ms`]), `launch {plan}` (the engine's half of a
//! [`LaunchPlan`]: the member builds the environment itself) and `bye {reason}` before it closes
//! the connection. The member sends `seat`, `ready`, `team`, `chat`, `rules`, `kick`, `kickoff`,
//! `matchOver` and `leave`. Either side drops a peer it has not heard from for 6 seconds.
//!
//! Neither side trusts the other: the first line must come whole within 4 KB and 5 seconds; a
//! room lets at most 16 connections (4 per address) wait for their hello and 8 come from one
//! other PC, so they cannot take the places members need; only whole messages count as hearing
//! from a peer; and a member runs a `launch` only when its player asked for it (see
//! [`LobbyEvent::Launch`]).
//!
//! Rooms announce themselves once a second with a JSON datagram on UDP [`DISCOVERY_PORT`]: a
//! broadcast on every IPv4 network of the host (and on `127.255.255.255` for this PC) plus the
//! multicast group [`DISCOVERY_GROUP`]. Browsers bind the port with `SO_REUSEADDR`, so every
//! launcher on a PC hears every room; each keeps at most 64 rooms (4 per address), takes a room's
//! news and its end only from the address it first heard the room from, and sends its list once a
//! second.

use serde::{Deserialize, Serialize};
use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::mpsc::Sender;

mod bridge;
mod code;
mod discovery;
mod net;
mod plan;
mod room;
mod server;
mod session;
mod util;
mod wire;

#[cfg(test)]
mod tests;

/// Bumped whenever the wire protocol changes; a mismatch is refused with a readable reason.
/// 2: the rules carry the match (teams and pitch), and members pick their team.
/// 3: host UDP bridge with automatic TCP fallback for NAT and port-forwarded rooms.
/// 4: both team sheets travel with the match, including both players' tactics.
pub const PROTOCOL_VERSION: u32 = 4;
/// UDP port rooms announce themselves on.
pub const DISCOVERY_PORT: u16 = 47_777;
/// TCP port of a room's lobby, unless the host picks another.
pub const DEFAULT_LOBBY_PORT: u16 = 47_778;
/// First UDP port of the engines: the player in slot `s` uses `game_port + s`.
pub const DEFAULT_GAME_PORT: u16 = 47_779;
/// Players of a match: the game has two controller ports.
pub const SLOTS: u8 = 2;
/// Multicast group (organization-local scope) rooms announce themselves on, beside broadcasts.
pub const DISCOVERY_GROUP: Ipv4Addr = Ipv4Addr::new(239, 255, 77, 77);
/// Members a room holds, its host included.
pub const MAX_MEMBERS: usize = 8;
/// Longest member name, in characters (longer ones are cut).
pub const MAX_NAME_CHARS: usize = 16;
/// Longest chat line, in characters (longer ones are cut).
pub const MAX_CHAT_CHARS: usize = 200;
/// Chat lines a room keeps, its own lines included.
pub const CHAT_HISTORY: usize = 60;
/// Largest [`Rules::input_delay`]; larger values are clamped.
pub const MAX_INPUT_DELAY: u8 = 10;
/// Teams to choose from, numbered in the game's team-menu order: 0 熱血高校 (Nekketsu),
/// 1 七福学園高校 (Shichifuku), 2 死愚魔高校 (Shiguma), 3 一本釣水産高校 (Ipponzuri), 4 服部学園 (Hattori).
pub const TEAM_COUNT: u8 = 5;
/// Pitches to choose from, numbered in the pitch-select screen's cursor order.
pub const GROUND_COUNT: u8 = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NetMode {
    Rollback,
    Delay,
}

/// What every peer of a match must agree on: how they play together, and the match itself (the
/// engine starts straight at its kick-off with `--match homeTeam,awayTeam,ground`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rules {
    pub mode: NetMode,
    /// Frames of input delay, 0..=10 (`NES_NET_DELAY`).
    pub input_delay: u8,
    /// `--pace steady` on every peer. It changes the game's logic, so it is the room's choice,
    /// not a player's.
    pub remove_slowdown: bool,
    /// Home's team (player 1), 0..TEAM_COUNT; larger values are clamped.
    #[serde(default)]
    pub home_team: u8,
    /// Away's team (player 2), 0..TEAM_COUNT; larger values are clamped. Mirror matches are fine.
    #[serde(default = "default_away_team")]
    pub away_team: u8,
    /// The pitch, 0..GROUND_COUNT; larger values are clamped.
    #[serde(default)]
    pub ground: u8,
    #[serde(default = "default_plan")]
    pub home_plan: u32,
    #[serde(default = "default_plan")]
    pub away_plan: u32,
}

/// Six roster numbers in pitch order, then two decimal digits for the tactics byte.
pub const DEFAULT_PLAN: u32 = 62_314_514;
fn default_plan() -> u32 { DEFAULT_PLAN }

pub fn valid_plan(plan: u32) -> bool {
    let bits = plan % 100;
    if bits > 30 || bits & 3 == 3 { return false; }
    let mut code = plan / 100;
    let mut seen = 0;
    while code > 0 {
        let n = code % 10;
        if !(1..=6).contains(&n) || seen & (1 << n) != 0 { return false; }
        seen |= 1 << n;
        code /= 10;
    }
    seen == 0x7e
}

fn default_away_team() -> u8 {
    1
}

impl Default for Rules {
    fn default() -> Self {
        Rules { mode: NetMode::Rollback, input_delay: 2, remove_slowdown: true, home_team: 0, away_team: 1, ground: 0, home_plan: DEFAULT_PLAN, away_plan: DEFAULT_PLAN }
    }
}

/// Home is player 1 (slot 0), Away is player 2 (slot 1), Bench is everybody else.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Seat {
    Home,
    Away,
    Bench,
}

impl Seat {
    pub fn slot(self) -> Option<u8> {
        match self {
            Seat::Home => Some(0),
            Seat::Away => Some(1),
            Seat::Bench => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Lobby,
    Countdown,
    Playing,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub id: u32,
    pub name: String,
    pub seat: Seat,
    pub ready: bool,
    pub is_host: bool,
    /// Round trip to the host, once measured.
    pub ping_ms: Option<u32>,
    /// Their engine is running a match of this room.
    pub in_match: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatLine {
    /// Member id; None for the room's own lines (joins, leaves, full time...).
    pub from: Option<u32>,
    pub name: String,
    pub text: String,
    pub system: bool,
    /// Milliseconds since the room opened.
    pub at_ms: u64,
}

/// The whole room as one member sees it; sent after every change.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSnapshot {
    pub room_name: String,
    pub room_code: String,
    /// The member this snapshot was sent to.
    pub you: u32,
    pub host_id: u32,
    pub members: Vec<Member>,
    pub rules: Rules,
    pub chat: Vec<ChatLine>,
    pub phase: Phase,
    /// 3, 2, 1 while the phase is Countdown.
    pub countdown: Option<u8>,
    pub build: String,
    pub matches_played: u32,
}

/// A room found on the LAN.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomInfo {
    pub room_name: String,
    pub host_name: String,
    /// "ip:port" of the room's lobby, as this machine reaches it.
    pub address: String,
    pub room_code: String,
    /// Seated players (0..=2).
    pub players: u8,
    pub members: u8,
    pub phase: Phase,
    pub build: String,
    /// Same build as ours: only then can we play in it.
    pub compatible: bool,
    /// Since its last announcement.
    pub age_ms: u64,
    /// Measured round trip to the announcing host, when it supports discovery pings.
    #[serde(default)]
    pub ping_ms: Option<u32>,
}

/// What one seated player runs when the host kicks off.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchPlan {
    /// Fresh per match, in 2..=2147483647 (the engine reads it as a signed int).
    pub session_id: u32,
    pub slot: u8,
    pub slots: u8,
    /// "ip:port" this peer's engine binds.
    pub bind: String,
    /// "ip:port" of the other peer's engine.
    pub peer: String,
    pub rules: Rules,
    /// Exactly the environment the engine needs (`NES_NETPLAY=1`, `NES_NET_*`), in order.
    pub env: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum LobbyEvent {
    Room(RoomSnapshot),
    /// Only for a member that asked to be ready ([`Session::set_ready`]) since its last match and
    /// kept its seat, seated in the plan's slot during the countdown, once per match, and with
    /// concrete addresses (its own one of this PC's). The room's other plans are not run: the room
    /// is told `matchOver("could not use the match plan")` instead.
    Launch(LaunchPlan),
    /// The session is over: left, kicked, host gone, refused (protocol, build, room full).
    Closed { reason: String },
}

#[derive(Clone, Debug)]
pub struct ServerConfig {
    pub room_name: String,
    pub host_name: String,
    /// TCP port of the lobby; 0 picks a free one.
    pub lobby_port: u16,
    /// First UDP port of the engines (slot s uses game_port + s).
    pub game_port: u16,
    /// The engine build every member must share (the launcher's short id of the engine executable).
    pub build: String,
    pub rules: Rules,
    /// Announce the room on the LAN. Tests that must stay on loopback turn it off.
    pub advertise: bool,
}

/// The room, run by the host's launcher. It is the authority on everything in it.
///
/// Dropping it shuts it down.
pub struct Server {
    inner: server::Inner,
}

impl Server {
    /// Opens the lobby (TCP) and, with `advertise`, starts announcing it.
    ///
    /// The lobby listens on every IPv4 interface. If `lobby_port` is taken, any free port is used
    /// instead: [`Server::local_addr`] tells which.
    pub fn start(config: ServerConfig) -> io::Result<Server> {
        Server::start_on(config, Ipv4Addr::UNSPECIFIED)
    }

    /// Like [`Server::start`], but the lobby listens on `ip` only, and the room is announced only
    /// where `ip` is reachable: `127.0.0.1` keeps the room on this PC.
    pub fn start_on(config: ServerConfig, ip: Ipv4Addr) -> io::Result<Server> {
        server::Inner::start(config, server::Options::new(ip)).map(|inner| Server { inner })
    }

    /// Joins the host's own launcher to the room, as its host.
    ///
    /// The host's session proves itself with a secret only this `Server` knows, so no guest can
    /// claim to be the host. A room has one host: when the host's session leaves, the room closes.
    pub fn host_session(&self, name: &str, events: Sender<LobbyEvent>) -> io::Result<Session> {
        self.inner.host_session(name, events).map(|inner| Session { inner })
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.inner.local_addr()
    }

    /// The code players type to join: the room's LAN address, made short.
    pub fn room_code(&self) -> String {
        self.inner.room_code()
    }

    /// "ip:port" of the lobby on every LAN interface, for players to type.
    pub fn addresses(&self) -> Vec<String> {
        self.inner.addresses()
    }

    /// Tells every member the room closed, stops announcing and closes the lobby.
    ///
    /// Returns once the members were told (at most about a second and a half when one of them
    /// does not answer). Calling it again does nothing.
    pub fn shutdown(&self) {
        self.inner.shutdown()
    }
}

/// One member's place in a room. Methods return at once; results arrive as [`LobbyEvent`]s.
///
/// Dropping it leaves the room.
pub struct Session {
    inner: session::Inner,
}

impl Session {
    /// `target`: "ip:port", "ip" (DEFAULT_LOBBY_PORT), "name:port" or a room code. Returns once the
    /// room accepted us; a refusal is an error whose text says why.
    ///
    /// When it fails, nothing is sent on `events`. Once it succeeded, `events` gets the room's
    /// snapshots and launch plans, and exactly one [`LobbyEvent::Closed`] at the end.
    pub fn connect(target: &str, name: &str, build: &str, events: Sender<LobbyEvent>) -> io::Result<Session> {
        session::Inner::connect(target, name, build, events, session::Options::guest())
            .map(|inner| Session { inner })
    }

    pub fn set_seat(&self, seat: Seat) {
        self.inner.set_seat(seat);
    }

    /// Asking to be ready is also what lets the next match start this launcher's engine: a plan
    /// from the room runs only if the player asked since its last match (and kept its seat).
    pub fn set_ready(&self, ready: bool) {
        self.inner.set_ready(ready);
    }

    pub fn chat(&self, text: &str) {
        self.inner.send(wire::ClientMsg::Chat { text: text.to_string() });
    }

    /// Picks this player's team (0..TEAM_COUNT): seated Home it is the home team, seated Away the
    /// away team. Refused on the bench, outside the lobby phase and out of range. A new team clears
    /// both seated players' Ready.
    pub fn set_team(&self, team: u8) {
        self.inner.send(wire::ClientMsg::Team { team });
    }

    /// Submit a team and its game plan as one change, scoped to this player's seat.
    pub fn set_lineup(&self, team: u8, plan: u32) {
        self.inner.send(wire::ClientMsg::Lineup { team, plan });
    }

    /// Host only, in the lobby phase. Values out of range are clamped; a new team or pitch clears
    /// both seated players' Ready.
    pub fn set_rules(&self, rules: Rules) {
        self.inner.send(wire::ClientMsg::Rules { rules });
    }

    /// Host only.
    pub fn kick(&self, member: u32) {
        self.inner.send(wire::ClientMsg::Kick { member });
    }

    /// Host only: counts down, then sends every seated player its LaunchPlan.
    pub fn kickoff(&self) {
        self.inner.send(wire::ClientMsg::Kickoff);
    }

    /// This member's engine exited; `outcome` is shown to the room ("full time", "connection lost"...).
    pub fn match_over(&self, outcome: &str) {
        self.inner.match_over(outcome);
    }

    /// Leaves the room (`Closed { reason: "You left the room." }` follows). The host's leave closes
    /// the room.
    pub fn leave(&self) {
        self.inner.leave();
    }
}

/// Lists the rooms announced on the LAN.
///
/// Dropping it stops it.
pub struct Browser {
    inner: discovery::Browser,
}

impl Browser {
    /// `rooms` gets the whole list whenever it changes, and at least once a second.
    ///
    /// Changes are gathered: the list goes out every 0.9 seconds, however many beacons arrive.
    /// Several browsers, in one launcher or in several on the same PC, can run at once.
    pub fn start(build: &str, rooms: Sender<Vec<RoomInfo>>) -> io::Result<Browser> {
        discovery::Browser::start(build, rooms, discovery::BrowseOptions::default()).map(|inner| Browser { inner })
    }

    /// Stops listening; returns once the socket is closed. Calling it again does nothing.
    pub fn stop(&self) {
        self.inner.stop();
    }
}

/// A short, case-insensitive code for a lobby address, safe to read aloud.
///
/// Ten Crockford base-32 symbols, grouped like `7QK2-M9XD-A4`: the IPv4 address, the port and two
/// check bits that catch most typos.
pub fn encode_room_code(addr: SocketAddrV4) -> String {
    code::encode(addr)
}

/// Reads a room code back. Case, dashes and spaces do not matter, and `I`/`L` read as `1`, `O` as `0`.
pub fn decode_room_code(code: &str) -> Option<SocketAddrV4> {
    code::decode(code)
}
