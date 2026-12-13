//! What a seated player runs: the engine's netplay environment, and whether a plan from the room
//! is one to run at all.

use crate::room::{clamp_rules, rules_in_range};
use crate::util::MAX_SESSION_ID;
use crate::wire::{WirePlan, WireRelay};
use crate::{net, LaunchPlan, NetMode, Phase, RoomSnapshot, Rules, Seat, SLOTS};
use std::net::{Ipv4Addr, SocketAddrV4};

/// Where this member stood in the room's last snapshot.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Standing {
    pub phase: Option<Phase>,
    pub seat: Option<Seat>,
    pub ready: bool,
}

impl Standing {
    pub fn of(room: &RoomSnapshot) -> Standing {
        let me = room.members.iter().find(|m| m.id == room.you);
        Standing { phase: Some(room.phase), seat: me.map(|m| m.seat), ready: me.is_some_and(|m| m.ready) }
    }
}

/// [`check`]'s verdict on a plan this session already ran.
pub(crate) const ALREADY_LAUNCHED: &str = "that match was already launched";

/// How this member connects its engine for a validated [`WirePlan`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PlanEndpoints {
    /// Both players are on the same machine (or direct LAN): bind and peer given directly.
    Direct(SocketAddrV4, SocketAddrV4),
    /// Bridged through the host's UDP relay (with automatic TCP fallback over the lobby socket).
    Relayed(WireRelay),
}

/// How this member connects its engine if it should run `plan`; else why not.
///
/// The room alone cannot start a member's engine: the player must have asked to be ready since
/// its last match (`asked_ready`), the room's last snapshot must show it seated in the plan's slot
/// and ready during the countdown, a match runs once, and either the plan carries valid relay
/// details or its addresses are concrete IPv4 ones with its own on this PC (`is_local`).
pub(crate) fn check(
    plan: &WirePlan,
    standing: Standing,
    asked_ready: bool,
    launched: &[u32],
    is_local: impl Fn(Ipv4Addr) -> bool,
) -> Result<PlanEndpoints, &'static str> {
    if plan.slots != SLOTS || plan.slot >= SLOTS {
        return Err("not a match of two players");
    }
    if !(2..=MAX_SESSION_ID).contains(&plan.session_id) {
        return Err("a session id the engine cannot use");
    }
    if !rules_in_range(&plan.rules) {
        return Err("rules the engine cannot use");
    }
    if launched.contains(&plan.session_id) {
        return Err(ALREADY_LAUNCHED);
    }
    let endpoints = if let Some(relay) = plan.relay {
        if relay.port == 0 || relay.key == 0 {
            return Err("invalid match relay details");
        }
        PlanEndpoints::Relayed(relay)
    } else {
        let (Some(bind), Some(peer)) = (endpoint(&plan.bind), endpoint(&plan.peer)) else {
            return Err("not a concrete IPv4 address and port");
        };
        if bind == peer {
            return Err("the same address for both engines");
        }
        if !is_local(*bind.ip()) {
            return Err("an address to listen on that is not this PC's");
        }
        PlanEndpoints::Direct(bind, peer)
    };
    if standing.phase != Some(Phase::Countdown) {
        return Err("the room is not counting down");
    }
    let seat_slot = standing.seat.and_then(Seat::slot);
    if seat_slot != Some(plan.slot) || !standing.ready {
        return Err("this member is not seated and ready in that slot");
    }
    if !asked_ready {
        return Err("the player did not ask to play");
    }
    Ok(endpoints)
}

/// Loopback, or one of this PC's addresses.
pub(crate) fn is_local(ip: Ipv4Addr) -> bool {
    ip.is_loopback() || net::local_ipv4s().iter().any(|local| local.ip == ip)
}

/// A concrete unicast "ip:port".
fn endpoint(text: &str) -> Option<SocketAddrV4> {
    let addr: SocketAddrV4 = text.trim().parse().ok()?;
    let ip = *addr.ip();
    let concrete = addr.port() != 0 && ip.octets()[0] != 0 && !ip.is_multicast() && !ip.is_broadcast();
    concrete.then_some(addr)
}

/// The member's own plan from the room's part of it, once [`check`]ed. The environment is built
/// here, by the member, so that it always matches the member's own engine.
pub(crate) fn launch_plan(plan: WirePlan, bind: SocketAddrV4, peer: SocketAddrV4) -> LaunchPlan {
    let rules = clamp_rules(plan.rules);
    let (bind, peer) = (bind.to_string(), peer.to_string());
    let env = launch_env(&rules, plan.slot, plan.slots, plan.session_id, &bind, &peer);
    LaunchPlan { session_id: plan.session_id, slot: plan.slot, slots: plan.slots, bind, peer, rules, env }
}

/// The environment of one NESRecomp netplay peer, in order (contract §2). The one place to change
/// when the engine's contract changes.
pub(crate) fn launch_env(rules: &Rules, slot: u8, slots: u8, session_id: u32, bind: &str, peer: &str) -> Vec<(String, String)> {
    let mode = match rules.mode {
        NetMode::Rollback => "rollback",
        NetMode::Delay => "delay",
    };
    [
        ("NES_NETPLAY", "1".to_string()),
        ("NES_NET_MODE", mode.to_string()),
        ("NES_NET_DELAY", rules.input_delay.to_string()),
        ("NES_NET_SLOTS", slots.to_string()),
        ("NES_NET_SLOT", slot.to_string()),
        ("NES_NET_SESSION_ID", session_id.to_string()),
        ("NES_NET_BIND", bind.to_string()),
        ("NES_NET_PEER", peer.to_string()),
        ("NES_NET_EXIT_ON_RETURN", "1".to_string()),
    ]
    .into_iter()
    .map(|(key, value)| (key.to_string(), value))
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{GROUND_COUNT, MAX_INPUT_DELAY, TEAM_COUNT};

    const MATCH_RULES: Rules =
        Rules { mode: NetMode::Delay, input_delay: 4, remove_slowdown: false, home_team: 3, away_team: 4, ground: 5, home_plan: crate::DEFAULT_PLAN, away_plan: crate::DEFAULT_PLAN };

    fn wire_plan(slot: u8, bind: &str, peer: &str) -> WirePlan {
        WirePlan { session_id: 123_456, slot, slots: 2, bind: bind.into(), peer: peer.into(), relay: None, rules: MATCH_RULES }
    }

    #[test]
    fn environment_in_order() {
        let wire = wire_plan(1, "192.168.1.20:47780", "192.168.1.88:47779");
        let plan = launch_plan(wire.clone(), "192.168.1.20:47780".parse().unwrap(), "192.168.1.88:47779".parse().unwrap());
        assert_eq!(plan.rules, MATCH_RULES, "the match travels with the plan");
        // Out of range, as only a broken room would send: clamped.
        let wild = WirePlan {
            rules: Rules { input_delay: 99, home_team: 9, away_team: 7, ground: 200, ..MATCH_RULES },
            ..wire
        };
        let plan = launch_plan(wild, "192.168.1.20:47780".parse().unwrap(), "192.168.1.88:47779".parse().unwrap());
        assert_eq!(
            (plan.rules.input_delay, plan.rules.home_team, plan.rules.away_team, plan.rules.ground),
            (MAX_INPUT_DELAY, TEAM_COUNT - 1, TEAM_COUNT - 1, GROUND_COUNT - 1)
        );
        let env: Vec<(&str, &str)> = plan.env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(
            env,
            [
                ("NES_NETPLAY", "1"),
                ("NES_NET_MODE", "delay"),
                ("NES_NET_DELAY", "10"),
                ("NES_NET_SLOTS", "2"),
                ("NES_NET_SLOT", "1"),
                ("NES_NET_SESSION_ID", "123456"),
                ("NES_NET_BIND", "192.168.1.20:47780"),
                ("NES_NET_PEER", "192.168.1.88:47779"),
                ("NES_NET_EXIT_ON_RETURN", "1"),
            ]
        );
    }

    const AWAY_READY: Standing = Standing { phase: Some(Phase::Countdown), seat: Some(Seat::Away), ready: true };

    fn this_pc(ip: Ipv4Addr) -> bool {
        ip.is_loopback() || ip == Ipv4Addr::new(192, 168, 1, 20)
    }

    fn verdict(plan: &WirePlan, standing: Standing, asked_ready: bool, launched: &[u32]) -> Result<(), &'static str> {
        check(plan, standing, asked_ready, launched, this_pc).map(|_| ())
    }

    #[test]
    fn a_plan_runs_only_when_it_should() {
        let good = wire_plan(1, " 192.168.1.20:47780 ", "192.168.1.88:47779");
        assert_eq!(
            check(&good, AWAY_READY, true, &[], this_pc),
            Ok(PlanEndpoints::Direct("192.168.1.20:47780".parse().unwrap(), "192.168.1.88:47779".parse().unwrap()))
        );
        let relayed = WirePlan { bind: String::new(), peer: String::new(), relay: Some(WireRelay { port: 47779, key: 42 }), ..good.clone() };
        assert_eq!(check(&relayed, AWAY_READY, true, &[], this_pc), Ok(PlanEndpoints::Relayed(WireRelay { port: 47779, key: 42 })));
        assert_eq!(
            verdict(&WirePlan { relay: Some(WireRelay { port: 0, key: 42 }), ..relayed.clone() }, AWAY_READY, true, &[]),
            Err("invalid match relay details")
        );
        assert_eq!(
            verdict(&WirePlan { relay: Some(WireRelay { port: 47779, key: 0 }), ..relayed.clone() }, AWAY_READY, true, &[]),
            Err("invalid match relay details")
        );
        assert_eq!(verdict(&relayed, AWAY_READY, false, &[]), Err("the player did not ask to play"));
        assert_eq!(verdict(&wire_plan(0, "127.0.0.1:47779", "127.0.0.1:47780"), Standing { seat: Some(Seat::Home), ..AWAY_READY }, true, &[]), Ok(()));

        // What the player did and what the room showed.
        assert_eq!(verdict(&good, AWAY_READY, false, &[]), Err("the player did not ask to play"));
        assert_eq!(verdict(&good, AWAY_READY, true, &[123_456]), Err(ALREADY_LAUNCHED));
        let not_playing = "this member is not seated and ready in that slot";
        assert_eq!(verdict(&good, Standing { seat: Some(Seat::Bench), ..AWAY_READY }, true, &[]), Err(not_playing));
        assert_eq!(verdict(&good, Standing { seat: Some(Seat::Home), ..AWAY_READY }, true, &[]), Err(not_playing));
        assert_eq!(verdict(&good, Standing { ready: false, ..AWAY_READY }, true, &[]), Err(not_playing));
        assert_eq!(verdict(&good, Standing { seat: None, ..AWAY_READY }, true, &[]), Err(not_playing));
        let not_counting = Err("the room is not counting down");
        assert_eq!(verdict(&good, Standing { phase: Some(Phase::Lobby), ..AWAY_READY }, true, &[]), not_counting);
        assert_eq!(verdict(&good, Standing { phase: Some(Phase::Playing), ..AWAY_READY }, true, &[]), not_counting);
        assert_eq!(verdict(&good, Standing::default(), true, &[]), not_counting);

        // The plan itself.
        assert_eq!(verdict(&WirePlan { slots: 3, ..good.clone() }, AWAY_READY, true, &[]), Err("not a match of two players"));
        assert_eq!(verdict(&WirePlan { slot: 2, ..good.clone() }, AWAY_READY, true, &[]), Err("not a match of two players"));
        for rules in [
            Rules { input_delay: MAX_INPUT_DELAY + 1, ..MATCH_RULES },
            Rules { home_team: TEAM_COUNT, ..MATCH_RULES },
            Rules { away_team: u8::MAX, ..MATCH_RULES },
            Rules { ground: GROUND_COUNT, ..MATCH_RULES },
        ] {
            let plan = WirePlan { rules: rules.clone(), ..good.clone() };
            assert_eq!(verdict(&plan, AWAY_READY, true, &[]), Err("rules the engine cannot use"), "{rules:?}");
        }
        let edge = Rules { input_delay: MAX_INPUT_DELAY, home_team: TEAM_COUNT - 1, away_team: 0, ground: GROUND_COUNT - 1, ..MATCH_RULES };
        assert_eq!(verdict(&WirePlan { rules: edge, ..good.clone() }, AWAY_READY, true, &[]), Ok(()));
        for session_id in [0, 1, MAX_SESSION_ID + 1, u32::MAX] {
            let plan = WirePlan { session_id, ..good.clone() };
            assert_eq!(verdict(&plan, AWAY_READY, true, &[]), Err("a session id the engine cannot use"), "{session_id}");
        }
        assert_eq!(verdict(&WirePlan { session_id: MAX_SESSION_ID, ..good.clone() }, AWAY_READY, true, &[]), Ok(()));
        let not_concrete = Err("not a concrete IPv4 address and port");
        for (bind, peer) in [
            ("0.0.0.0:47780", "192.168.1.88:47779"),
            ("192.168.1.20:47780", "0.0.0.0:47779"),
            ("192.168.1.20:0", "192.168.1.88:47779"),
            ("192.168.1.20:47780", "255.255.255.255:47779"),
            ("192.168.1.20:47780", "239.255.77.77:47779"),
            ("192.168.1.20:47780", "0.1.2.3:47779"),
            ("192.168.1.20", "192.168.1.88:47779"),
            ("[::1]:47780", "192.168.1.88:47779"),
            ("pc:47780", "192.168.1.88:47779"),
        ] {
            assert_eq!(verdict(&wire_plan(1, bind, peer), AWAY_READY, true, &[]), not_concrete, "{bind} {peer}");
        }
        assert_eq!(
            verdict(&wire_plan(1, "192.168.1.88:47780", "192.168.1.20:47779"), AWAY_READY, true, &[]),
            Err("an address to listen on that is not this PC's")
        );
        assert_eq!(
            verdict(&wire_plan(1, "127.0.0.1:47780", "127.0.0.1:47780"), AWAY_READY, true, &[]),
            Err("the same address for both engines")
        );
    }
}
