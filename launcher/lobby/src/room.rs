//! The room itself, without sockets: what each member's message does and what the room sends
//! back. The server's room thread owns one [`Room`] and carries out its [`Effect`]s.

use crate::bridge;
use crate::net::{self, ConnAddrs};
use crate::util;
use crate::wire::{ClientMsg, Hello, ServerMsg, WirePlan, WireRelay};
use crate::{
    ChatLine, Member, NetMode, Phase, RoomSnapshot, Rules, Seat, CHAT_HISTORY, GROUND_COUNT, MAX_CHAT_CHARS,
    MAX_INPUT_DELAY, MAX_MEMBERS, MAX_NAME_CHARS, PROTOCOL_VERSION, SLOTS, TEAM_COUNT,
};
use std::collections::{HashSet, VecDeque};
use std::time::{Duration, Instant};

/// A lobby connection, as the room thread numbers them.
pub(crate) type ConnId = u64;

pub(crate) const HOST_CLOSED: &str = "The host closed the room.";
pub(crate) const REMOVED: &str = "The host removed you from the room.";
pub(crate) const ROOM_CLOSED: &str = "The room is closed.";
const REMOVED_BEFORE: &str = "The host removed you from this room.";
const NOT_HEARD: &str = "The room stopped hearing from your launcher.";
pub(crate) const MAX_ROOM_NAME_CHARS: usize = 32;
const MAX_OUTCOME_CHARS: usize = 60;
const MAX_BUILD_CHARS: usize = 64;
const COUNTDOWN_FROM: u8 = 3;
/// Pings a member may leave unanswered before older ones are forgotten.
const PINGS_KEPT: usize = 8;

/// Every delay of the lobby, in one place so that tests can run it faster.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Timing {
    /// Between pings.
    pub heartbeat: Duration,
    /// A peer silent this long is gone.
    pub silence: Duration,
    /// Between the numbers of the countdown.
    pub countdown_step: Duration,
    /// For the hello and its answer.
    pub handshake: Duration,
    /// For a TCP connect.
    pub connect: Duration,
    /// Read timeout of the sockets: how quickly a reading thread notices it should stop.
    pub poll: Duration,
    /// How long a closing side waits for the other to read everything and close.
    pub linger: Duration,
}

impl Default for Timing {
    fn default() -> Timing {
        Timing {
            heartbeat: Duration::from_secs(1),
            silence: Duration::from_secs(6),
            countdown_step: Duration::from_secs(1),
            handshake: Duration::from_secs(5),
            connect: Duration::from_secs(4),
            poll: Duration::from_millis(100),
            linger: Duration::from_secs(1),
        }
    }
}

#[derive(Debug)]
pub(crate) enum Effect {
    Send(ConnId, ServerMsg),
    /// Close the connection once everything sent before went out.
    Close(ConnId),
    /// Start the host UDP match relay for a bridged match.
    StartRelay { session_id: u32, key: u64, port: u16, conns: [ConnId; 2] },
    /// Stop the active host UDP match relay, if any.
    StopRelay,
}

/// What the room announces on the LAN.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Summary {
    pub room_name: String,
    pub host_name: String,
    pub players: u8,
    pub members: u8,
    pub phase: Phase,
}

pub(crate) struct Setup {
    pub room_name: String,
    pub host_name: String,
    pub room_code: String,
    pub build: String,
    pub game_port: u16,
    pub rules: Rules,
    pub host_key: String,
    pub timing: Timing,
    /// Force the host UDP/TCP match bridge even for loopback connections (tests).
    pub force_relay: bool,
}

/// A member and its connection.
struct Occupant {
    member: Member,
    conn: ConnId,
    addrs: ConnAddrs,
    /// What the room remembers if the host removes this member.
    ban: String,
    last_heard: Instant,
    pings: VecDeque<(u32, Instant)>,
    rtt_ms: Option<f64>,
}

struct Match {
    session_id: u32,
    conns: [ConnId; 2],
    relayed: bool,
    players: Vec<(u32, String)>,
    outcomes: Vec<(u32, String)>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Departure {
    Left,
    Lost,
    Silent,
    Removed,
}

pub(crate) struct Room {
    room_name: String,
    host_name: String,
    room_code: String,
    build: String,
    game_port: u16,
    force_relay: bool,
    host_key: String,
    timing: Timing,
    opened: Instant,
    /// The time of the call being handled.
    now: Instant,
    rules: Rules,
    phase: Phase,
    countdown: Option<u8>,
    countdown_at: Option<Instant>,
    matches_played: u32,
    members: Vec<Occupant>,
    chat: VecDeque<ChatLine>,
    /// 0 until the host's session joined.
    host_id: u32,
    next_id: u32,
    banned: HashSet<String>,
    current: Option<Match>,
    closed: bool,
    dirty: bool,
    next_heartbeat: Instant,
    ping_seq: u32,
    effects: Vec<Effect>,
}

impl Room {
    pub fn new(setup: Setup, now: Instant) -> Room {
        let host_name = clean_name(&setup.host_name);
        let mut room_name = clean_line(&setup.room_name, MAX_ROOM_NAME_CHARS);
        if room_name.is_empty() {
            room_name = clean_line(&format!("{host_name}'s room"), MAX_ROOM_NAME_CHARS);
        }
        Room {
            room_name,
            host_name,
            room_code: setup.room_code,
            build: clean_build(&setup.build),
            game_port: setup.game_port,
            force_relay: setup.force_relay,
            host_key: setup.host_key,
            timing: setup.timing,
            opened: now,
            now,
            rules: clamp_rules(setup.rules),
            phase: Phase::Lobby,
            countdown: None,
            countdown_at: None,
            matches_played: 0,
            members: Vec::new(),
            chat: VecDeque::new(),
            host_id: 0,
            next_id: 1,
            banned: HashSet::new(),
            current: None,
            closed: false,
            dirty: false,
            next_heartbeat: now + setup.timing.heartbeat,
            ping_seq: 0,
            effects: Vec::new(),
        }
    }

    pub fn is_closed(&self) -> bool {
        self.closed
    }

    /// When [`Room::tick`] has something to do.
    pub fn next_deadline(&self) -> Instant {
        match self.countdown_at {
            Some(at) if at < self.next_heartbeat => at,
            _ => self.next_heartbeat,
        }
    }

    pub fn summary(&self) -> Summary {
        let host_name = self
            .members
            .iter()
            .find(|o| o.member.is_host)
            .map(|o| o.member.name.clone())
            .unwrap_or_else(|| self.host_name.clone());
        Summary {
            room_name: self.room_name.clone(),
            host_name,
            players: self.members.iter().filter(|o| o.member.seat != Seat::Bench).count() as u8,
            members: self.members.len() as u8,
            phase: self.phase,
        }
    }

    /// What to send and close, snapshots of the last changes included.
    pub fn take_effects(&mut self) -> Vec<Effect> {
        self.flush();
        std::mem::take(&mut self.effects)
    }

    /// A new connection said hello: welcome it as a member, or refuse it.
    pub fn hello(&mut self, conn: ConnId, addrs: ConnAddrs, hello: Hello, now: Instant) {
        self.now = now;
        let as_host = !hello.host_key.is_empty();
        let build = clean_build(&hello.build);
        let name = clean_name(&hello.name);
        let ban = match clean_line(&hello.client, 64) {
            client if client.is_empty() => format!("{}/{}", addrs.observed, name.to_lowercase()),
            client => format!("client/{client}"),
        };
        let refusal = if self.closed {
            Some(ROOM_CLOSED.to_string())
        } else if hello.protocol != PROTOCOL_VERSION {
            Some(format!(
                "This room speaks lobby protocol {PROTOCOL_VERSION} and your launcher speaks {}: you need the \
                 same version of Nekketsu Soccer Recomp as the host.",
                hello.protocol
            ))
        } else if as_host && hello.host_key != self.host_key {
            Some("Only the host's own launcher can join as the host.".to_string())
        } else if as_host && self.host_id != 0 {
            Some("The room already has its host.".to_string())
        } else if !as_host && self.banned.contains(&ban) {
            Some(REMOVED_BEFORE.to_string())
        } else if build != self.build {
            Some(format!(
                "This room plays game build {} and you have build {}: everybody needs the same version of \
                 Nekketsu Soccer Recomp.",
                show_build(&self.build),
                show_build(&build)
            ))
        } else if self.members.len() + usize::from(!as_host && self.host_id == 0) >= MAX_MEMBERS {
            // A place stays free for the host until the host's own launcher joined.
            Some(format!("The room is full ({MAX_MEMBERS} members)."))
        } else {
            None
        };
        if let Some(reason) = refusal {
            self.send(conn, ServerMsg::Refused { reason });
            self.effects.push(Effect::Close(conn));
            return;
        }

        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        let name = self.unique_name(&name);
        if as_host {
            self.host_id = id;
        }
        self.members.push(Occupant {
            member: Member {
                id,
                name: name.clone(),
                seat: Seat::Bench,
                ready: false,
                is_host: as_host,
                ping_ms: None,
                in_match: false,
            },
            conn,
            addrs,
            ban,
            last_heard: now,
            pings: VecDeque::new(),
            rtt_ms: None,
        });
        self.send(conn, ServerMsg::Welcome { protocol: PROTOCOL_VERSION, you: id });
        self.ping(self.members.len() - 1);
        self.system(if as_host { format!("{name} opened the room.") } else { format!("{name} joined.") });
    }

    pub fn heard(&mut self, conn: ConnId, now: Instant) {
        self.now = now;
        if let Some(idx) = self.index_of(conn) {
            self.members[idx].last_heard = now;
        }
    }

    pub fn message(&mut self, conn: ConnId, msg: ClientMsg, now: Instant) {
        self.now = now;
        let Some(idx) = self.index_of(conn) else {
            return;
        };
        self.members[idx].last_heard = now;
        let is_host = self.members[idx].member.is_host;
        match msg {
            ClientMsg::Pong { n } => self.pong(idx, n),
            ClientMsg::Seat { seat } => self.set_seat(idx, seat),
            ClientMsg::Ready { ready } => self.set_ready(idx, ready),
            ClientMsg::Team { team } => self.set_team(idx, team, None),
            ClientMsg::Lineup { team, plan } => self.set_team(idx, team, Some(plan)),
            ClientMsg::Chat { text } => self.chat(idx, &text),
            ClientMsg::MatchOver { outcome } => self.match_over(idx, &outcome),
            ClientMsg::Game { session_id, data } => self.relay_game(idx, session_id, data),
            ClientMsg::Leave => self.remove(idx, Departure::Left),
            ClientMsg::Rules { rules } if is_host => self.set_rules(idx, rules),
            ClientMsg::Kick { member } if is_host => self.kick(member),
            ClientMsg::Kickoff if is_host => self.kickoff(),
            // The host's commands, from somebody else.
            ClientMsg::Rules { .. } | ClientMsg::Kick { .. } | ClientMsg::Kickoff => {}
        }
    }

    fn relay_game(&mut self, idx: usize, session_id: u32, data: String) {
        if self.phase != Phase::Playing || !self.members[idx].member.in_match {
            return;
        }
        if data.is_empty() || data.len() > bridge::MAX_B64_LEN {
            return;
        }
        let Some(current) = &self.current else {
            return;
        };
        if !current.relayed || current.session_id != session_id {
            return;
        }
        let conn = self.members[idx].conn;
        let other = if current.conns[0] == conn {
            current.conns[1]
        } else if current.conns[1] == conn {
            current.conns[0]
        } else {
            return;
        };
        self.send(other, ServerMsg::Game { session_id, data });
    }

    /// The connection ended.
    pub fn gone(&mut self, conn: ConnId, now: Instant) {
        self.now = now;
        if let Some(idx) = self.index_of(conn) {
            self.remove(idx, Departure::Lost);
        }
    }

    /// Countdown, pings, and members that went silent.
    pub fn tick(&mut self, now: Instant) {
        self.now = now;
        if self.closed {
            return;
        }
        if let Some(at) = self.countdown_at {
            if now >= at {
                self.countdown_step(at);
            }
        }
        if now >= self.next_heartbeat {
            self.next_heartbeat = now + self.timing.heartbeat;
            self.heartbeat();
        }
    }

    /// Says `reason` to every member and closes the room.
    pub fn close(&mut self, reason: &str) {
        if self.closed {
            return;
        }
        self.closed = true;
        self.dirty = false;
        self.phase = Phase::Lobby;
        self.countdown = None;
        self.countdown_at = None;
        if self.current.take().is_some_and(|m| m.relayed) {
            self.effects.push(Effect::StopRelay);
        }
        let conns: Vec<ConnId> = self.members.drain(..).map(|o| o.conn).collect();
        for conn in conns {
            self.send(conn, ServerMsg::Bye { reason: reason.to_string() });
            self.effects.push(Effect::Close(conn));
        }
    }

    fn heartbeat(&mut self) {
        let now = self.now;
        let silence = self.timing.silence;
        let silent: Vec<ConnId> = self
            .members
            .iter()
            .filter(|o| now.saturating_duration_since(o.last_heard) > silence)
            .map(|o| o.conn)
            .collect();
        for conn in silent {
            if let Some(idx) = self.index_of(conn) {
                self.remove(idx, Departure::Silent);
            }
            if self.closed {
                return;
            }
        }
        for o in &mut self.members {
            if let Some(rtt) = o.rtt_ms {
                let shown = rtt.round() as u32;
                if ping_moved(o.member.ping_ms, shown) {
                    o.member.ping_ms = Some(shown);
                    self.dirty = true;
                }
            }
        }
        for idx in 0..self.members.len() {
            self.ping(idx);
        }
    }

    fn ping(&mut self, idx: usize) {
        self.ping_seq = self.ping_seq.wrapping_add(1);
        let n = self.ping_seq;
        let now = self.now;
        let o = &mut self.members[idx];
        o.pings.push_back((n, now));
        while o.pings.len() > PINGS_KEPT {
            o.pings.pop_front();
        }
        let conn = o.conn;
        self.send(conn, ServerMsg::Ping { n });
    }

    fn pong(&mut self, idx: usize, n: u32) {
        let now = self.now;
        let o = &mut self.members[idx];
        let Some(pos) = o.pings.iter().position(|&(seq, _)| seq == n) else {
            return;
        };
        let sent = o.pings[pos].1;
        o.pings.drain(..=pos);
        let rtt = now.saturating_duration_since(sent).as_secs_f64() * 1000.0;
        o.rtt_ms = Some(match o.rtt_ms {
            Some(before) => before * 0.7 + rtt * 0.3,
            None => rtt,
        });
        if o.member.ping_ms.is_none() {
            o.member.ping_ms = Some(rtt.round() as u32);
            self.dirty = true;
        }
    }

    fn set_seat(&mut self, idx: usize, seat: Seat) {
        let m = &self.members[idx].member;
        let (old, name) = (m.seat, m.name.clone());
        if old == seat || m.in_match {
            return;
        }
        if seat != Seat::Bench && self.holder(seat).is_some() {
            return;
        }
        let m = &mut self.members[idx].member;
        m.seat = seat;
        if old != Seat::Bench {
            m.ready = false;
        }
        self.system(match seat {
            Seat::Home | Seat::Away => format!("{name} takes {}.", seat_name(seat)),
            Seat::Bench => format!("{name} leaves {} for the bench.", seat_name(old)),
        });
        if self.phase == Phase::Countdown && old != Seat::Bench {
            self.cancel_countdown(&format!("{name} left {}.", seat_name(old)));
        }
    }

    fn set_ready(&mut self, idx: usize, ready: bool) {
        let m = &mut self.members[idx].member;
        if m.in_match || m.ready == ready || (ready && m.seat == Seat::Bench) {
            return;
        }
        m.ready = ready;
        let (name, seated) = (m.name.clone(), m.seat != Seat::Bench);
        self.dirty = true;
        if !ready && seated && self.phase == Phase::Countdown {
            self.cancel_countdown(&format!("{name} is not ready."));
        }
    }

    fn chat(&mut self, idx: usize, text: &str) {
        let text = clean_line(text, MAX_CHAT_CHARS);
        if text.is_empty() {
            return;
        }
        let m = &self.members[idx].member;
        let line = ChatLine { from: Some(m.id), name: m.name.clone(), text, system: false, at_ms: self.at_ms() };
        self.push_chat(line);
    }

    /// The host's rules, between matches only.
    fn set_rules(&mut self, idx: usize, mut rules: Rules) {
        if self.phase != Phase::Lobby {
            return;
        }
        let who = self.members[idx].member.name.clone();
        // A host's settings update can have an older snapshot than the other player's lineup.
        rules.home_plan = self.rules.home_plan;
        rules.away_plan = self.rules.away_plan;
        self.change_rules(clamp_rules(rules), &who);
    }

    /// A seated player's own team, between matches only.
    fn set_team(&mut self, idx: usize, team: u8, plan: Option<u32>) {
        if self.phase != Phase::Lobby || team >= TEAM_COUNT || plan.is_some_and(|p| !crate::valid_plan(p)) {
            return;
        }
        let m = &self.members[idx].member;
        let mut rules = self.rules.clone();
        let (school, sheet) = match m.seat {
            Seat::Home => (&mut rules.home_team, &mut rules.home_plan),
            Seat::Away => (&mut rules.away_team, &mut rules.away_plan),
            Seat::Bench => return,
        };
        *sheet = plan.unwrap_or(if team == *school { *sheet } else { crate::DEFAULT_PLAN });
        *school = team;
        let who = m.name.clone();
        self.change_rules(rules, &who);
    }

    /// Takes `rules` (within range) and says what changed. A new match (a team or the pitch)
    /// clears the seated players' Ready: nobody kicks off into a match they did not see.
    fn change_rules(&mut self, rules: Rules, who: &str) {
        if rules == self.rules {
            return;
        }
        let old = std::mem::replace(&mut self.rules, rules.clone());
        if (old.mode, old.input_delay, old.remove_slowdown) != (rules.mode, rules.input_delay, rules.remove_slowdown) {
            self.system(format!("The host changed the rules: {}.", describe_rules(&rules)));
        }
        if old.home_team != rules.home_team {
            self.system(format!("{who} picked {} for Home.", team_name(rules.home_team)));
        }
        if old.away_team != rules.away_team {
            self.system(format!("{who} picked {} for Away.", team_name(rules.away_team)));
        }
        if old.ground != rules.ground {
            self.system(format!("{who} picked pitch {}.", rules.ground + 1));
        }
        let plans_changed = (old.home_plan, old.away_plan) != (rules.home_plan, rules.away_plan);
        if plans_changed {
            self.system(format!("{who} changed the game plan."));
        }
        if plans_changed || (old.home_team, old.away_team, old.ground) != (rules.home_team, rules.away_team, rules.ground) {
            for o in &mut self.members {
                if o.member.seat != Seat::Bench {
                    o.member.ready = false;
                }
            }
        }
        self.dirty = true;
    }

    fn kick(&mut self, member: u32) {
        if let Some(idx) = self.members.iter().position(|o| o.member.id == member && !o.member.is_host) {
            self.remove(idx, Departure::Removed);
        }
    }

    fn kickoff(&mut self) {
        if self.phase != Phase::Lobby {
            return;
        }
        let (Some(home), Some(away)) = (self.holder(Seat::Home), self.holder(Seat::Away)) else {
            return;
        };
        let (h, a) = (&self.members[home].member, &self.members[away].member);
        if !h.ready || !a.ready {
            return;
        }
        let line = format!(
            "Kickoff! {} (Home, {}) vs {} (Away, {}), pitch {}.",
            h.name,
            team_name(self.rules.home_team),
            a.name,
            team_name(self.rules.away_team),
            self.rules.ground + 1
        );
        self.phase = Phase::Countdown;
        self.countdown = Some(COUNTDOWN_FROM);
        self.countdown_at = Some(self.now + self.timing.countdown_step);
        self.system(line);
    }

    fn countdown_step(&mut self, due: Instant) {
        match self.countdown {
            Some(n) if n > 1 => {
                self.countdown = Some(n - 1);
                let next = due + self.timing.countdown_step;
                self.countdown_at = Some(if next > self.now { next } else { self.now + self.timing.countdown_step });
                self.dirty = true;
            }
            Some(_) => self.launch(),
            None => self.countdown_at = None,
        }
    }

    /// Sends each seated player its part of the match.
    fn launch(&mut self) {
        self.countdown = None;
        self.countdown_at = None;
        let (Some(home), Some(away)) = (self.holder(Seat::Home), self.holder(Seat::Away)) else {
            self.cancel_countdown("a seat is empty.");
            return;
        };
        let session_id = util::session_id();
        let conns = [self.members[home].conn, self.members[away].conn];
        let relayed =
            self.force_relay || !self.members[home].addrs.observed.is_loopback() || !self.members[away].addrs.observed.is_loopback();
        let relay = if relayed {
            let mut key = util::random_u64();
            if key == 0 {
                key = 1;
            }
            self.effects.push(Effect::StartRelay { session_id, key, port: self.game_port, conns });
            Some(WireRelay { port: self.game_port, key })
        } else {
            None
        };
        let ends = net::match_endpoints([self.members[home].addrs, self.members[away].addrs], self.game_port);
        let mut players = Vec::new();
        for (slot, idx) in [(0u8, home), (1u8, away)] {
            let (bind, peer) = if relay.is_some() {
                (String::new(), String::new())
            } else {
                let (b, p) = ends[usize::from(slot)];
                (b.to_string(), p.to_string())
            };
            let plan = WirePlan {
                session_id,
                slot,
                slots: SLOTS,
                bind,
                peer,
                relay,
                rules: self.rules.clone(),
            };
            let o = &mut self.members[idx];
            o.member.in_match = true;
            players.push((o.member.id, o.member.name.clone()));
            let conn = o.conn;
            self.send(conn, ServerMsg::Launch { plan });
        }
        self.current = Some(Match { session_id, conns, relayed, players, outcomes: Vec::new() });
        self.phase = Phase::Playing;
        self.dirty = true;
    }

    fn cancel_countdown(&mut self, why: &str) {
        self.phase = Phase::Lobby;
        self.countdown = None;
        self.countdown_at = None;
        self.system(format!("Kickoff cancelled: {why}"));
    }

    fn match_over(&mut self, idx: usize, outcome: &str) {
        let m = &mut self.members[idx].member;
        if !m.in_match {
            return;
        }
        m.in_match = false;
        let id = m.id;
        let mut outcome = clean_line(outcome, MAX_OUTCOME_CHARS);
        if outcome.is_empty() {
            outcome = "ended".into();
        }
        self.dirty = true;
        self.player_done(id, outcome);
    }

    fn player_done(&mut self, id: u32, outcome: String) {
        if let Some(current) = &mut self.current {
            if !current.outcomes.iter().any(|(who, _)| *who == id) {
                current.outcomes.push((id, outcome));
            }
        }
        if self.phase == Phase::Playing && !self.members.iter().any(|o| o.member.in_match) {
            self.phase = Phase::Lobby;
            self.matches_played = self.matches_played.saturating_add(1);
            for o in &mut self.members {
                o.member.ready = false;
            }
            let finished = self.current.take();
            if finished.as_ref().is_some_and(|m| m.relayed) {
                self.effects.push(Effect::StopRelay);
            }
            let line = finished.map(|m| describe_outcome(&m)).unwrap_or_else(|| "Match over.".into());
            self.system(line);
        }
    }

    fn remove(&mut self, idx: usize, how: Departure) {
        let o = self.members.remove(idx);
        let name = &o.member.name;
        match how {
            Departure::Removed => {
                self.send(o.conn, ServerMsg::Bye { reason: REMOVED.into() });
                self.banned.insert(o.ban.clone());
                self.system(format!("{name} was removed by the host."));
            }
            Departure::Silent => {
                self.send(o.conn, ServerMsg::Bye { reason: NOT_HEARD.into() });
                self.system(format!("{name} stopped answering."));
            }
            Departure::Left => self.system(format!("{name} left.")),
            Departure::Lost => self.system(format!("{name} lost the connection.")),
        }
        self.effects.push(Effect::Close(o.conn));
        if o.member.is_host {
            self.close(HOST_CLOSED);
            return;
        }
        if self.phase == Phase::Countdown && o.member.seat != Seat::Bench {
            self.cancel_countdown(&format!("{name} left {}.", seat_name(o.member.seat)));
        }
        if o.member.in_match {
            let outcome = match how {
                Departure::Removed => "removed by the host",
                Departure::Left => "left the room",
                Departure::Lost | Departure::Silent => "lost the connection",
            };
            self.player_done(o.member.id, outcome.into());
        }
    }

    fn system(&mut self, text: String) {
        let line = ChatLine { from: None, name: String::new(), text, system: true, at_ms: self.at_ms() };
        self.push_chat(line);
    }

    fn push_chat(&mut self, line: ChatLine) {
        self.chat.push_back(line);
        while self.chat.len() > CHAT_HISTORY {
            self.chat.pop_front();
        }
        self.dirty = true;
    }

    /// A snapshot to every member, if anything changed.
    fn flush(&mut self) {
        if !std::mem::take(&mut self.dirty) || self.closed {
            return;
        }
        let mut snapshot = RoomSnapshot {
            room_name: self.room_name.clone(),
            room_code: self.room_code.clone(),
            you: 0,
            host_id: self.host_id,
            members: self.members.iter().map(|o| o.member.clone()).collect(),
            rules: self.rules.clone(),
            chat: self.chat.iter().cloned().collect(),
            phase: self.phase,
            countdown: self.countdown,
            build: self.build.clone(),
            matches_played: self.matches_played,
        };
        let to: Vec<(ConnId, u32)> = self.members.iter().map(|o| (o.conn, o.member.id)).collect();
        for (conn, id) in to {
            snapshot.you = id;
            self.effects.push(Effect::Send(conn, ServerMsg::Room { room: snapshot.clone() }));
        }
    }

    fn send(&mut self, conn: ConnId, msg: ServerMsg) {
        self.effects.push(Effect::Send(conn, msg));
    }

    fn index_of(&self, conn: ConnId) -> Option<usize> {
        self.members.iter().position(|o| o.conn == conn)
    }

    fn holder(&self, seat: Seat) -> Option<usize> {
        self.members.iter().position(|o| o.member.seat == seat)
    }

    fn at_ms(&self) -> u64 {
        u64::try_from(self.now.saturating_duration_since(self.opened).as_millis()).unwrap_or(u64::MAX)
    }

    /// `base`, or `base 2`, `base 3`... whichever no member has (names compare case-insensitively).
    fn unique_name(&self, base: &str) -> String {
        let taken = |name: &str| {
            let name = name.to_lowercase();
            self.members.iter().any(|o| o.member.name.to_lowercase() == name)
        };
        if !taken(base) {
            return base.to_string();
        }
        for k in 2..=MAX_MEMBERS + 1 {
            let suffix = format!(" {k}");
            let stem: String = base.chars().take(MAX_NAME_CHARS - suffix.len()).collect();
            let name = format!("{}{suffix}", stem.trim_end());
            if !taken(&name) {
                return name;
            }
        }
        base.to_string()
    }
}

/// A shown ping changes when it moved by 2 ms and by a fifth: loopback and LAN jitter do not
/// send everyone a snapshot every second.
fn ping_moved(shown: Option<u32>, measured: u32) -> bool {
    match shown {
        None => true,
        Some(old) => old.abs_diff(measured) >= 2.max(old / 5),
    }
}

fn describe_outcome(m: &Match) -> String {
    let names: Vec<&str> = m.players.iter().map(|(_, name)| name.as_str()).collect();
    let outcomes: Vec<&str> = m
        .players
        .iter()
        .map(|(id, _)| {
            m.outcomes.iter().find(|(who, _)| who == id).map(|(_, outcome)| outcome.as_str()).unwrap_or("left the room")
        })
        .collect();
    let agreed = outcomes.windows(2).all(|pair| pair[0].to_lowercase() == pair[1].to_lowercase());
    let body = if agreed {
        outcomes.first().copied().unwrap_or("ended").to_string()
    } else {
        names.iter().zip(&outcomes).map(|(name, outcome)| format!("{name}: {outcome}")).collect::<Vec<_>>().join("; ")
    };
    let mut line = format!("Match over ({}): {body}", names.join(" vs "));
    if !line.ends_with(['.', '!', '?']) {
        line.push('.');
    }
    line
}

pub(crate) fn describe_rules(rules: &Rules) -> String {
    let mode = match rules.mode {
        NetMode::Rollback => "rollback",
        NetMode::Delay => "delay",
    };
    let frames = if rules.input_delay == 1 { "frame" } else { "frames" };
    let pace = if rules.remove_slowdown { "slowdown removed" } else { "console slowdown" };
    format!("{mode}, input delay {} {frames}, {pace}", rules.input_delay)
}

fn seat_name(seat: Seat) -> &'static str {
    match seat {
        Seat::Home => "Home",
        Seat::Away => "Away",
        Seat::Bench => "the bench",
    }
}

fn show_build(build: &str) -> &str {
    if build.is_empty() {
        "(none)"
    } else {
        build
    }
}

pub(crate) fn clamp_rules(mut rules: Rules) -> Rules {
    rules.input_delay = rules.input_delay.min(MAX_INPUT_DELAY);
    rules.home_team = rules.home_team.min(TEAM_COUNT - 1);
    rules.away_team = rules.away_team.min(TEAM_COUNT - 1);
    rules.ground = rules.ground.min(GROUND_COUNT - 1);
    if !crate::valid_plan(rules.home_plan) { rules.home_plan = crate::DEFAULT_PLAN; }
    if !crate::valid_plan(rules.away_plan) { rules.away_plan = crate::DEFAULT_PLAN; }
    rules
}

/// Every value within its range.
pub(crate) fn rules_in_range(rules: &Rules) -> bool {
    clamp_rules(rules.clone()) == *rules
}

/// The game's names of its teams, in its menu order.
const TEAM_NAMES: [&str; TEAM_COUNT as usize] = ["熱血高校", "七福学園高校", "死愚魔高校", "一本釣水産高校", "服部学園"];

fn team_name(team: u8) -> &'static str {
    TEAM_NAMES.get(usize::from(team)).copied().unwrap_or("?")
}

/// One line of text: control characters and runs of spaces become one space, invisible
/// formatting characters go, the ends are trimmed and at most `max_chars` characters stay.
pub(crate) fn clean_line(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut count = 0;
    let mut space = false;
    for c in text.chars() {
        if is_invisible(c) {
            continue;
        }
        if c.is_whitespace() || c.is_control() {
            space = !out.is_empty();
            continue;
        }
        if space {
            if count + 1 >= max_chars {
                break;
            }
            out.push(' ');
            count += 1;
            space = false;
        }
        if count >= max_chars {
            break;
        }
        out.push(c);
        count += 1;
    }
    out
}

/// A member name: one clean line of at most [`MAX_NAME_CHARS`], "Player" if nothing is left.
pub(crate) fn clean_name(text: &str) -> String {
    let name = clean_line(text, MAX_NAME_CHARS);
    if name.is_empty() {
        "Player".to_string()
    } else {
        name
    }
}

pub(crate) fn clean_build(text: &str) -> String {
    clean_line(text, MAX_BUILD_CHARS)
}

fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}'
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    const BUILD: &str = "0123456789ab";
    const HOST: ConnId = 100;

    /// A room driven by hand, with a fake clock.
    struct Harness {
        room: Room,
        now: Instant,
        sent: Vec<(ConnId, ServerMsg)>,
        closed: Vec<ConnId>,
    }

    fn loopback() -> ConnAddrs {
        ConnAddrs { observed: Ipv4Addr::LOCALHOST, local: Ipv4Addr::LOCALHOST }
    }

    impl Harness {
        fn new() -> Harness {
            let now = Instant::now();
            let setup = Setup {
                room_name: "  Friday \t night  ".into(),
                host_name: "Ken".into(),
                room_code: "TEST-CODE-00".into(),
                build: BUILD.into(),
                game_port: 47_779,
                rules: Rules::default(),
                host_key: "secret".into(),
                timing: Timing::default(),
                force_relay: false,
            };
            Harness { room: Room::new(setup, now), now, sent: Vec::new(), closed: Vec::new() }
        }

        fn pump(&mut self) {
            for effect in self.room.take_effects() {
                match effect {
                    Effect::Send(conn, msg) => self.sent.push((conn, msg)),
                    Effect::Close(conn) => self.closed.push(conn),
                    Effect::StartRelay { .. } | Effect::StopRelay => {}
                }
            }
        }

        fn hello(&mut self, conn: ConnId, hello: Hello) -> Result<u32, String> {
            self.room.hello(conn, loopback(), hello, self.now);
            self.pump();
            self.sent
                .iter()
                .rev()
                .filter(|(c, _)| *c == conn)
                .find_map(|(_, msg)| match msg {
                    ServerMsg::Welcome { you, .. } => Some(Ok(*you)),
                    ServerMsg::Refused { reason } => Some(Err(reason.clone())),
                    _ => None,
                })
                .expect("an answer to the hello")
        }

        fn host(&mut self, name: &str) -> u32 {
            self.hello(HOST, Hello::new(name, BUILD, "host-launcher", "secret")).unwrap()
        }

        fn join(&mut self, conn: ConnId, name: &str) -> u32 {
            self.hello(conn, Hello::new(name, BUILD, &format!("launcher-{conn}"), "")).unwrap()
        }

        fn msg(&mut self, conn: ConnId, msg: ClientMsg) {
            self.room.message(conn, msg, self.now);
            self.pump();
        }

        fn advance(&mut self, by: Duration) {
            self.now += by;
            self.room.tick(self.now);
            self.pump();
        }

        fn snapshot(&self, conn: ConnId) -> RoomSnapshot {
            self.sent
                .iter()
                .rev()
                .find_map(|(c, msg)| match msg {
                    ServerMsg::Room { room } if *c == conn => Some(room.clone()),
                    _ => None,
                })
                .expect("a snapshot")
        }

        fn launches(&self) -> Vec<(ConnId, WirePlan)> {
            self.sent
                .iter()
                .filter_map(|(c, msg)| match msg {
                    ServerMsg::Launch { plan } => Some((*c, plan.clone())),
                    _ => None,
                })
                .collect()
        }

        fn byes(&self, conn: ConnId) -> Vec<String> {
            self.sent
                .iter()
                .filter_map(|(c, msg)| match msg {
                    ServerMsg::Bye { reason } if *c == conn => Some(reason.clone()),
                    _ => None,
                })
                .collect()
        }

        /// Host on the bench, conn 1 on Home and conn 2 on Away, both ready.
        fn two_ready_players(&mut self) {
            self.host("Ken");
            self.join(1, "Ryu");
            self.join(2, "Chun");
            self.msg(1, ClientMsg::Seat { seat: Seat::Home });
            self.msg(2, ClientMsg::Seat { seat: Seat::Away });
            self.msg(1, ClientMsg::Ready { ready: true });
            self.msg(2, ClientMsg::Ready { ready: true });
        }
    }

    fn member(room: &RoomSnapshot, name: &str) -> Member {
        room.members.iter().find(|m| m.name == name).cloned().unwrap_or_else(|| panic!("no {name} in {room:#?}"))
    }

    fn last_line(room: &RoomSnapshot) -> String {
        room.chat.last().map(|line| line.text.clone()).unwrap_or_default()
    }

    #[test]
    fn names_are_cleaned_cut_and_unique() {
        let mut h = Harness::new();
        h.host("  Ken  ");
        h.join(1, "ken");
        h.join(2, "KEN");
        h.join(3, "\tRyu\u{202E}  the\nHurricane Kicker!!");
        h.join(4, "   ");
        h.join(5, "Abcdefghijklmnopqrstu");
        h.join(6, "abcdefghijklmnop");
        let room = h.snapshot(HOST);
        let names: Vec<&str> = room.members.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(names, ["Ken", "ken 2", "KEN 3", "Ryu the Hurrican", "Player", "Abcdefghijklmnop", "abcdefghijklmn 2"]);
        assert_eq!(room.room_name, "Friday night");
        assert!(names.iter().all(|n| n.chars().count() <= MAX_NAME_CHARS));
    }

    #[test]
    fn chat_is_cut_and_keeps_sixty_lines() {
        let mut h = Harness::new();
        h.host("Ken");
        h.join(1, "Ryu");
        h.msg(1, ClientMsg::Chat { text: "   ".into() });
        h.msg(1, ClientMsg::Chat { text: format!("  {}  ", "x".repeat(300)) });
        let room = h.snapshot(1);
        let line = room.chat.last().unwrap();
        assert_eq!((line.text.chars().count(), line.from, line.name.as_str(), line.system), (200, Some(2), "Ryu", false));
        for i in 0..100 {
            h.msg(HOST, ClientMsg::Chat { text: format!("line {i}") });
        }
        let room = h.snapshot(1);
        assert_eq!(room.chat.len(), CHAT_HISTORY);
        assert_eq!(last_line(&room), "line 99");
        assert_eq!(room.chat[0].text, "line 40");
    }

    #[test]
    fn seats_and_ready() {
        let mut h = Harness::new();
        h.host("Ken");
        h.join(1, "Ryu");
        h.join(2, "Chun");
        h.msg(2, ClientMsg::Ready { ready: true });
        assert!(!member(&h.snapshot(2), "Chun").ready, "nobody is ready on the bench");
        h.msg(1, ClientMsg::Seat { seat: Seat::Home });
        h.msg(2, ClientMsg::Seat { seat: Seat::Home });
        let room = h.snapshot(2);
        assert_eq!((member(&room, "Ryu").seat, member(&room, "Chun").seat), (Seat::Home, Seat::Bench));
        assert_eq!(last_line(&room), "Ryu takes Home.");
        h.msg(2, ClientMsg::Seat { seat: Seat::Away });
        h.msg(1, ClientMsg::Ready { ready: true });
        h.msg(1, ClientMsg::Seat { seat: Seat::Away });
        assert_eq!(member(&h.snapshot(1), "Ryu").seat, Seat::Home, "Away is Chun's");
        assert!(member(&h.snapshot(1), "Ryu").ready);
        h.msg(1, ClientMsg::Seat { seat: Seat::Bench });
        let room = h.snapshot(1);
        let ryu = member(&room, "Ryu");
        assert_eq!((ryu.seat, ryu.ready), (Seat::Bench, false), "leaving a seat clears ready");
        assert_eq!(last_line(&room), "Ryu leaves Home for the bench.");
    }

    #[test]
    fn only_the_host_sets_rules_kicks_and_kicks_off() {
        let mut h = Harness::new();
        h.two_ready_players();
        let wild = Rules { mode: NetMode::Delay, input_delay: 42, remove_slowdown: false, ..Rules::default() };
        h.msg(1, ClientMsg::Rules { rules: wild.clone() });
        h.msg(1, ClientMsg::Kick { member: 3 });
        h.msg(1, ClientMsg::Kickoff);
        let room = h.snapshot(1);
        assert_eq!((room.rules.clone(), room.members.len(), room.phase), (Rules::default(), 3, Phase::Lobby));
        h.msg(HOST, ClientMsg::Kick { member: 1 });
        assert_eq!(h.snapshot(1).members.len(), 3, "the host does not kick itself");
        h.msg(HOST, ClientMsg::Rules { rules: wild });
        let room = h.snapshot(1);
        assert_eq!(
            room.rules,
            Rules { mode: NetMode::Delay, input_delay: MAX_INPUT_DELAY, remove_slowdown: false, ..Rules::default() }
        );
        assert_eq!(last_line(&room), "The host changed the rules: delay, input delay 10 frames, console slowdown.");
        assert!(member(&room, "Ryu").ready && member(&room, "Chun").ready, "the same match: still ready");
        h.msg(HOST, ClientMsg::Kickoff);
        assert_eq!(h.snapshot(1).phase, Phase::Countdown);
    }

    #[test]
    fn lineup_is_seat_owned_and_resets_ready() {
        let mut h = Harness::new();
        h.two_ready_players();
        h.msg(2, ClientMsg::Lineup { team: 1, plan: 12_345_600 });
        let r = h.snapshot(1);
        assert_eq!((r.rules.home_plan, r.rules.away_plan), (crate::DEFAULT_PLAN, 12_345_600));
        assert!(!member(&r, "Ryu").ready && !member(&r, "Chun").ready);
        h.msg(1, ClientMsg::Lineup { team: 0, plan: 12_345_603 });
        h.msg(2, ClientMsg::Lineup { team: 1, plan: 11_345_600 });
        h.msg(HOST, ClientMsg::Rules { rules: Rules::default() });
        assert_eq!(h.snapshot(2).rules, r.rules);
    }

    #[test]
    fn the_players_pick_their_teams_and_the_host_the_pitch() {
        let mut h = Harness::new();
        h.two_ready_players();
        let ready = |room: &RoomSnapshot| (member(room, "Ryu").ready, member(room, "Chun").ready);
        let picked = |room: &RoomSnapshot| (room.rules.home_team, room.rules.away_team, room.rules.ground);
        let ready_again = |h: &mut Harness| {
            h.msg(1, ClientMsg::Ready { ready: true });
            h.msg(2, ClientMsg::Ready { ready: true });
        };

        // Home picks the home team: both players have to say Ready again.
        h.msg(1, ClientMsg::Team { team: 3 });
        let room = h.snapshot(2);
        assert_eq!((picked(&room), ready(&room)), ((3, 1, 0), (false, false)));
        assert_eq!(last_line(&room), "Ryu picked 一本釣水産高校 for Home.");
        // Away picks the away team; the same as Home's is fine.
        ready_again(&mut h);
        h.msg(2, ClientMsg::Team { team: 3 });
        let room = h.snapshot(1);
        assert_eq!((picked(&room), ready(&room)), ((3, 3, 0), (false, false)));
        assert_eq!(last_line(&room), "Chun picked 一本釣水産高校 for Away.");

        // Nothing new, out of range, or from the bench: ignored, and everybody stays ready.
        ready_again(&mut h);
        let lines = h.snapshot(1).chat.len();
        h.msg(1, ClientMsg::Team { team: 3 });
        h.msg(1, ClientMsg::Team { team: TEAM_COUNT });
        h.msg(HOST, ClientMsg::Team { team: 2 });
        let room = h.snapshot(1);
        assert_eq!((picked(&room), ready(&room), room.chat.len()), ((3, 3, 0), (true, true), lines));

        // The host picks the pitch, and may pick the teams too; values out of range are clamped.
        h.msg(HOST, ClientMsg::Rules { rules: Rules { ground: 4, ..room.rules.clone() } });
        let room = h.snapshot(1);
        assert_eq!((picked(&room), ready(&room)), ((3, 3, 4), (false, false)));
        assert_eq!(last_line(&room), "Ken picked pitch 5.");
        h.msg(HOST, ClientMsg::Rules { rules: Rules { home_team: 0, away_team: 200, ground: 200, ..room.rules.clone() } });
        let room = h.snapshot(1);
        assert_eq!(picked(&room), (0, TEAM_COUNT - 1, GROUND_COUNT - 1));
        let lines: Vec<&str> = room.chat.iter().rev().take(3).map(|line| line.text.as_str()).collect();
        assert_eq!(lines, ["Ken picked pitch 6.", "Ken picked 服部学園 for Away.", "Ken picked 熱血高校 for Home."]);
        // Net rules alone leave Ready alone.
        ready_again(&mut h);
        h.msg(HOST, ClientMsg::Rules { rules: Rules { input_delay: 5, ..room.rules.clone() } });
        assert_eq!(ready(&h.snapshot(1)), (true, true));

        // Once the countdown runs, the match is the one the players saw.
        h.msg(HOST, ClientMsg::Kickoff);
        h.msg(1, ClientMsg::Team { team: 1 });
        h.msg(HOST, ClientMsg::Rules { rules: Rules { ground: 0, ..Rules::default() } });
        let room = h.snapshot(1);
        assert_eq!((room.phase, picked(&room), room.rules.input_delay), (Phase::Countdown, (0, TEAM_COUNT - 1, GROUND_COUNT - 1), 5));
        for _ in 0..3 {
            h.advance(Duration::from_secs(1));
        }
        let launches = h.launches();
        assert_eq!(launches.len(), 2);
        for (_, plan) in &launches {
            assert_eq!(plan.rules, room.rules);
        }
        h.msg(2, ClientMsg::Team { team: 0 });
        assert_eq!(picked(&h.snapshot(1)), (0, TEAM_COUNT - 1, GROUND_COUNT - 1), "nor during the match");
    }

    #[test]
    fn rules_in_json() {
        let json = serde_json::to_value(Rules::default()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"mode": "rollback", "inputDelay": 2, "removeSlowdown": true, "homeTeam": 0, "awayTeam": 1, "ground": 0,
                "homePlan": crate::DEFAULT_PLAN, "awayPlan": crate::DEFAULT_PLAN})
        );
        // Without the match, the default one.
        let older: Rules = serde_json::from_str(r#"{"mode": "delay", "inputDelay": 3, "removeSlowdown": false}"#).unwrap();
        assert_eq!(older, Rules { mode: NetMode::Delay, input_delay: 3, remove_slowdown: false, ..Rules::default() });
        assert_eq!(serde_json::to_value(ClientMsg::Team { team: 4 }).unwrap(), serde_json::json!({"t": "team", "team": 4}));
    }

    #[test]
    fn refusals() {
        let mut h = Harness::new();
        let mut old = Hello::new("Old", BUILD, "a", "");
        old.protocol = PROTOCOL_VERSION + 1;
        let reason = h.hello(1, old).unwrap_err();
        assert!(reason.contains("protocol") && reason.contains("same version"), "{reason}");
        assert_eq!(h.closed, [1]);
        let reason = h.hello(2, Hello::new("Other", "fedcba987654", "b", "")).unwrap_err();
        assert!(reason.contains(BUILD) && reason.contains("fedcba987654"), "{reason}");
        let reason = h.hello(3, Hello::new("Faker", BUILD, "c", "guess")).unwrap_err();
        assert!(reason.contains("host"), "{reason}");

        // Without its host the room keeps a place for it.
        for conn in 10..17 {
            h.join(conn, "Guest");
        }
        let reason = h.hello(17, Hello::new("Late", BUILD, "late", "")).unwrap_err();
        assert_eq!(reason, "The room is full (8 members).");
        h.host("Ken");
        let reason = h.hello(18, Hello::new("Ken", BUILD, "x", "secret")).unwrap_err();
        assert_eq!(reason, "The room already has its host.");
        assert_eq!(h.snapshot(HOST).members.len(), MAX_MEMBERS);
    }

    #[test]
    fn countdown_launch_and_full_time() {
        let mut h = Harness::new();
        h.two_ready_players();
        h.msg(HOST, ClientMsg::Kickoff);
        let room = h.snapshot(1);
        assert_eq!((room.phase, room.countdown), (Phase::Countdown, Some(3)));
        assert_eq!(last_line(&room), "Kickoff! Ryu (Home, 熱血高校) vs Chun (Away, 七福学園高校), pitch 1.");
        h.advance(Duration::from_millis(999));
        assert_eq!(h.snapshot(1).countdown, Some(3));
        h.advance(Duration::from_millis(1));
        assert_eq!(h.snapshot(1).countdown, Some(2));
        h.advance(Duration::from_secs(1));
        assert_eq!(h.snapshot(1).countdown, Some(1));
        assert!(h.launches().is_empty());
        h.advance(Duration::from_secs(1));

        let launches = h.launches();
        assert_eq!(launches.iter().map(|(conn, plan)| (*conn, plan.slot)).collect::<Vec<_>>(), [(1, 0), (2, 1)]);
        let (home, away) = (&launches[0].1, &launches[1].1);
        assert_eq!(home.session_id, away.session_id);
        assert!((2..=i32::MAX as u32).contains(&home.session_id));
        assert_eq!((home.bind.as_str(), home.peer.as_str()), ("127.0.0.1:47779", "127.0.0.1:47780"));
        assert_eq!((away.bind.as_str(), away.peer.as_str()), ("127.0.0.1:47780", "127.0.0.1:47779"));
        let room = h.snapshot(HOST);
        assert_eq!((room.phase, room.countdown), (Phase::Playing, None));
        assert!(member(&room, "Ryu").in_match && member(&room, "Chun").in_match && !member(&room, "Ken").in_match);

        h.msg(HOST, ClientMsg::MatchOver { outcome: "full time".into() });
        h.msg(1, ClientMsg::MatchOver { outcome: "Full time".into() });
        assert_eq!(h.snapshot(1).phase, Phase::Playing, "Chun is still playing");
        h.msg(2, ClientMsg::MatchOver { outcome: "full time".into() });
        let room = h.snapshot(1);
        assert_eq!((room.phase, room.matches_played), (Phase::Lobby, 1));
        assert!(room.members.iter().all(|m| !m.ready && !m.in_match));
        assert_eq!(member(&room, "Ryu").seat, Seat::Home, "players keep their seats");
        assert_eq!(last_line(&room), "Match over (Ryu vs Chun): Full time.");

        // Another match, which the players see end differently.
        h.msg(1, ClientMsg::Ready { ready: true });
        h.msg(2, ClientMsg::Ready { ready: true });
        h.msg(HOST, ClientMsg::Kickoff);
        for _ in 0..3 {
            h.advance(Duration::from_secs(1));
        }
        assert_eq!(h.launches().len(), 4);
        assert_ne!(h.launches()[2].1.session_id, home.session_id, "a fresh session id per match");
        h.msg(1, ClientMsg::MatchOver { outcome: "  full\ntime ".into() });
        h.msg(2, ClientMsg::Leave);
        let room = h.snapshot(1);
        assert_eq!((room.phase, room.matches_played), (Phase::Lobby, 2));
        assert_eq!(last_line(&room), "Match over (Ryu vs Chun): Ryu: full time; Chun: left the room.");
    }

    #[test]
    fn countdown_cancelled_by_unseat_unready_or_departure() {
        type Cancel = fn(&mut Harness);
        let cases: [(&str, Cancel); 3] = [
            ("Chun left Away.", |h| h.msg(2, ClientMsg::Seat { seat: Seat::Bench })),
            ("Chun is not ready.", |h| h.msg(2, ClientMsg::Ready { ready: false })),
            ("Chun left Away.", |h| {
                h.room.gone(2, h.now);
                h.pump();
            }),
        ];
        for (why, cancel) in cases {
            let mut h = Harness::new();
            h.two_ready_players();
            h.msg(HOST, ClientMsg::Kickoff);
            h.advance(Duration::from_secs(1));
            cancel(&mut h);
            let room = h.snapshot(1);
            assert_eq!((room.phase, room.countdown), (Phase::Lobby, None), "{why}");
            assert_eq!(last_line(&room), format!("Kickoff cancelled: {why}"));
            h.advance(Duration::from_secs(4));
            assert!(h.launches().is_empty(), "{why}");
        }
    }

    #[test]
    fn a_removed_launcher_cannot_come_back() {
        let mut h = Harness::new();
        h.host("Ken");
        let ryu = h.join(1, "Ryu");
        h.join(2, "Chun");
        h.msg(HOST, ClientMsg::Kick { member: ryu });
        assert_eq!(h.byes(1), [REMOVED]);
        assert!(h.closed.contains(&1));
        let room = h.snapshot(2);
        assert_eq!(room.members.len(), 2);
        assert_eq!(last_line(&room), "Ryu was removed by the host.");
        let reason = h.hello(3, Hello::new("Ryu again", BUILD, "launcher-1", "")).unwrap_err();
        assert_eq!(reason, REMOVED_BEFORE);
        h.join(4, "Ryu");
    }

    #[test]
    fn pings_and_silence() {
        let mut h = Harness::new();
        h.host("Ken");
        h.join(1, "Ryu");
        let n = h
            .sent
            .iter()
            .rev()
            .find_map(|(c, msg)| match msg {
                ServerMsg::Ping { n } if *c == 1 => Some(*n),
                _ => None,
            })
            .expect("a ping on joining");
        h.now += Duration::from_millis(12);
        h.msg(1, ClientMsg::Pong { n });
        assert_eq!(member(&h.snapshot(1), "Ryu").ping_ms, Some(12));

        // The host answers nothing for 6 seconds: it goes, and so does the room.
        for _ in 0..5 {
            h.advance(Duration::from_secs(1));
            h.msg(1, ClientMsg::Chat { text: "still here".into() });
        }
        assert!(!h.room.is_closed());
        h.advance(Duration::from_millis(1100));
        assert!(h.room.is_closed());
        assert_eq!(h.byes(1), [HOST_CLOSED]);
        assert!(h.closed.contains(&HOST) && h.closed.contains(&1));
    }

    #[test]
    fn host_leaving_closes_the_room() {
        let mut h = Harness::new();
        h.host("Ken");
        h.join(1, "Ryu");
        h.msg(HOST, ClientMsg::Leave);
        assert!(h.room.is_closed());
        assert_eq!(h.byes(1), [HOST_CLOSED]);
        assert!(h.byes(HOST).is_empty());
        let reason = h.hello(2, Hello::new("Late", BUILD, "late", "")).unwrap_err();
        assert_eq!(reason, ROOM_CLOSED);
    }

    #[test]
    fn line_cleaning() {
        assert_eq!(clean_line("  a \t\n b  ", 10), "a b");
        assert_eq!(clean_line("ab cd", 3), "ab");
        assert_eq!(clean_line("a\u{200B}b\u{FEFF}", 10), "ab");
        assert_eq!(clean_line("ünïcödé ⚽", 9), "ünïcödé ⚽");
        assert_eq!(clean_name("\u{0007}"), "Player");
    }
}
