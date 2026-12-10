//! This PC's IPv4 addresses, and which addresses the engines of a match use.

use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};

/// Where a member's lobby connection comes from (`observed`, its peer address on the room's
/// socket) and which address of the room's PC it reached (`local`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ConnAddrs {
    pub observed: Ipv4Addr,
    pub local: Ipv4Addr,
}

/// A non-loopback IPv4 address of this PC.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct LocalV4 {
    pub ip: Ipv4Addr,
    pub prefix: u8,
    /// The interface it belongs to, when known.
    pub index: Option<u32>,
}

/// Every usable non-loopback IPv4 address of this PC, in the system's order.
pub(crate) fn local_ipv4s() -> Vec<LocalV4> {
    use if_addrs::{IfAddr, IfOperStatus};
    let mut out: Vec<LocalV4> = Vec::new();
    let Ok(interfaces) = if_addrs::get_if_addrs() else {
        return out;
    };
    for interface in interfaces {
        if matches!(
            interface.oper_status,
            IfOperStatus::Down | IfOperStatus::NotPresent | IfOperStatus::LowerLayerDown
        ) {
            continue;
        }
        let IfAddr::V4(v4) = &interface.addr else {
            continue;
        };
        let ip = v4.ip;
        if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || ip.is_broadcast() {
            continue;
        }
        if out.iter().any(|known| known.ip == ip) {
            continue;
        }
        out.push(LocalV4 { ip, prefix: v4.prefixlen, index: interface.index });
    }
    out
}

/// The address this PC would use to reach the Internet, if it has a route. Nothing is sent.
pub(crate) fn route_probe() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    match socket.local_addr().ok()? {
        SocketAddr::V4(local) if !local.ip().is_unspecified() => Some(*local.ip()),
        _ => None,
    }
}

/// How likely friends on the LAN reach an address: lower is better.
pub(crate) fn rank(ip: Ipv4Addr) -> u8 {
    let [a, b, ..] = ip.octets();
    if ip.is_loopback() {
        0
    } else if ip.is_private() {
        1
    } else if ip.is_link_local() {
        2
    } else if a == 100 && (b & 0xC0) == 64 {
        // 100.64.0.0/10: carrier-grade NAT, also overlay networks such as Tailscale.
        3
    } else {
        4
    }
}

/// The address that goes into the room code: the one the PC routes through, when it is a LAN
/// address; else its first private address; else whatever it has; else loopback.
pub(crate) fn primary_ipv4(locals: &[LocalV4], probe: Option<Ipv4Addr>) -> Ipv4Addr {
    if let Some(p) = probe {
        if (p.is_private() || p.is_link_local()) && locals.iter().any(|l| l.ip == p) {
            return p;
        }
    }
    if let Some(private) = locals.iter().find(|l| l.ip.is_private()) {
        return private.ip;
    }
    if let Some(p) = probe.filter(|p| !p.is_loopback() && !p.is_unspecified()) {
        return p;
    }
    locals.first().map(|l| l.ip).unwrap_or(Ipv4Addr::LOCALHOST)
}

/// "ip:port" of every non-loopback address, the primary one first, then LAN addresses before the
/// others; just the primary one when there is none.
pub(crate) fn lobby_addresses(locals: &[LocalV4], primary: Ipv4Addr, port: u16) -> Vec<String> {
    let mut ips: Vec<Ipv4Addr> = Vec::new();
    if !primary.is_loopback() && !primary.is_unspecified() {
        ips.push(primary);
    }
    let mut others: Vec<Ipv4Addr> =
        locals.iter().map(|l| l.ip).filter(|ip| !ip.is_loopback() && !ips.contains(ip)).collect();
    others.sort_by_key(|&ip| rank(ip));
    for ip in others {
        if !ips.contains(&ip) {
            ips.push(ip);
        }
    }
    if ips.is_empty() {
        ips.push(primary);
    }
    ips.into_iter().map(|ip| SocketAddrV4::new(ip, port).to_string()).collect()
}

/// The subnet's broadcast address; none for /31 and /32 networks (point-to-point, tunnels).
pub(crate) fn subnet_broadcast(ip: Ipv4Addr, prefix: u8) -> Option<Ipv4Addr> {
    if prefix == 0 || prefix >= 31 {
        return None;
    }
    let mask = u32::MAX << (32 - u32::from(prefix));
    Some(Ipv4Addr::from(u32::from(ip) | !mask))
}

/// Member M's address as member N reaches it (contract §5): M's observed address, unless that is
/// loopback (M plays on the room's PC) and N's is not; then the room PC's address on N's connection.
pub(crate) fn reach(m: ConnAddrs, n: ConnAddrs) -> Ipv4Addr {
    if !m.observed.is_loopback() {
        m.observed
    } else if n.observed.is_loopback() {
        Ipv4Addr::LOCALHOST
    } else {
        n.local
    }
}

/// `(bind, peer)` of the engines of slot 0 and slot 1: slot s binds `game_port + s` on its own
/// address as the other reaches it, and talks to the other's.
pub(crate) fn match_endpoints(players: [ConnAddrs; 2], game_port: u16) -> [(SocketAddrV4, SocketAddrV4); 2] {
    let [home, away] = players;
    let home_end = SocketAddrV4::new(reach(home, away), game_port);
    let away_end = SocketAddrV4::new(reach(away, home), game_port.wrapping_add(1));
    [(home_end, away_end), (away_end, home_end)]
}

#[cfg(test)]
mod tests {
    use super::*;

    const LO: Ipv4Addr = Ipv4Addr::LOCALHOST;

    fn ip(text: &str) -> Ipv4Addr {
        text.parse().unwrap()
    }

    fn conn(observed: &str, local: &str) -> ConnAddrs {
        ConnAddrs { observed: ip(observed), local: ip(local) }
    }

    fn ends(players: [ConnAddrs; 2]) -> [(String, String); 2] {
        match_endpoints(players, 47_779).map(|(bind, peer)| (bind.to_string(), peer.to_string()))
    }

    #[test]
    fn reach_rules() {
        let host_pc = conn("127.0.0.1", "127.0.0.1");
        let guest = conn("192.168.1.20", "192.168.1.88");
        assert_eq!(reach(host_pc, host_pc), LO, "both on the room's PC");
        assert_eq!(reach(host_pc, guest), ip("192.168.1.88"), "the room's PC as the guest reaches it");
        assert_eq!(reach(guest, host_pc), ip("192.168.1.20"));
        assert_eq!(reach(guest, conn("192.168.1.30", "192.168.1.88")), ip("192.168.1.20"));
        // Loopback is all of 127/8.
        assert_eq!(reach(conn("127.0.0.2", "127.0.0.1"), conn("127.0.0.1", "127.0.0.1")), LO);
    }

    #[test]
    fn both_players_on_the_room_pc() {
        let host_pc = conn("127.0.0.1", "127.0.0.1");
        assert_eq!(
            ends([host_pc, host_pc]),
            [
                ("127.0.0.1:47779".into(), "127.0.0.1:47780".into()),
                ("127.0.0.1:47780".into(), "127.0.0.1:47779".into())
            ]
        );
    }

    #[test]
    fn room_pc_against_a_lan_guest() {
        let host_pc = conn("127.0.0.1", "127.0.0.1");
        let guest = conn("192.168.1.20", "192.168.1.88");
        assert_eq!(
            ends([host_pc, guest]),
            [
                ("192.168.1.88:47779".into(), "192.168.1.20:47780".into()),
                ("192.168.1.20:47780".into(), "192.168.1.88:47779".into())
            ]
        );
        // Seats the other way round.
        assert_eq!(
            ends([guest, host_pc]),
            [
                ("192.168.1.20:47779".into(), "192.168.1.88:47780".into()),
                ("192.168.1.88:47780".into(), "192.168.1.20:47779".into())
            ]
        );
    }

    #[test]
    fn two_lan_guests() {
        let a = conn("192.168.1.20", "192.168.1.88");
        let b = conn("10.0.0.7", "10.0.0.1");
        assert_eq!(
            ends([a, b]),
            [
                ("192.168.1.20:47779".into(), "10.0.0.7:47780".into()),
                ("10.0.0.7:47780".into(), "192.168.1.20:47779".into())
            ]
        );
    }

    #[test]
    fn multi_homed_room_pc() {
        // The guest reached the room on the PC's second address: the room's PC is that one to it.
        let host_pc = conn("127.0.0.1", "127.0.0.1");
        let guest = conn("192.168.0.42", "192.168.0.10");
        assert_eq!(ends([host_pc, guest])[0], ("192.168.0.10:47779".into(), "192.168.0.42:47780".into()));
        // A second launcher on the room's PC that joined through the LAN address.
        let lan_self = conn("192.168.1.88", "192.168.1.88");
        assert_eq!(
            ends([host_pc, lan_self]),
            [
                ("192.168.1.88:47779".into(), "192.168.1.88:47780".into()),
                ("192.168.1.88:47780".into(), "192.168.1.88:47779".into())
            ]
        );
    }

    fn local(text: &str, prefix: u8) -> LocalV4 {
        LocalV4 { ip: ip(text), prefix, index: None }
    }

    #[test]
    fn primary_address() {
        let locals =
            [local("100.82.29.91", 32), local("192.168.0.10", 24), local("192.168.1.88", 24), local("172.31.176.1", 20)];
        assert_eq!(primary_ipv4(&locals, Some(ip("192.168.1.88"))), ip("192.168.1.88"));
        // A VPN owns the default route: the first private address wins.
        assert_eq!(primary_ipv4(&locals, Some(ip("100.82.29.91"))), ip("192.168.0.10"));
        assert_eq!(primary_ipv4(&locals, None), ip("192.168.0.10"));
        assert_eq!(primary_ipv4(&[local("100.82.29.91", 32)], None), ip("100.82.29.91"));
        assert_eq!(primary_ipv4(&[], Some(ip("192.168.1.5"))), ip("192.168.1.5"));
        assert_eq!(primary_ipv4(&[], None), LO);
    }

    #[test]
    fn listed_addresses() {
        let locals =
            [local("100.82.29.91", 32), local("169.254.3.4", 16), local("192.168.0.10", 24), local("192.168.1.88", 24)];
        assert_eq!(
            lobby_addresses(&locals, ip("192.168.1.88"), 47_778),
            ["192.168.1.88:47778", "192.168.0.10:47778", "169.254.3.4:47778", "100.82.29.91:47778"]
        );
        assert_eq!(lobby_addresses(&[], ip("192.168.1.5"), 1234), ["192.168.1.5:1234"]);
        assert_eq!(lobby_addresses(&[], LO, 1234), ["127.0.0.1:1234"]);
    }

    #[test]
    fn broadcast_addresses() {
        assert_eq!(subnet_broadcast(ip("192.168.1.88"), 24), Some(ip("192.168.1.255")));
        assert_eq!(subnet_broadcast(ip("172.31.176.1"), 20), Some(ip("172.31.191.255")));
        assert_eq!(subnet_broadcast(ip("10.1.2.3"), 8), Some(ip("10.255.255.255")));
        assert_eq!(subnet_broadcast(ip("100.82.29.91"), 32), None);
        assert_eq!(subnet_broadcast(ip("10.0.0.1"), 31), None);
        assert_eq!(subnet_broadcast(ip("10.0.0.1"), 0), None);
    }

    #[test]
    fn ranks() {
        assert!(rank(LO) < rank(ip("192.168.1.2")));
        assert!(rank(ip("10.0.0.1")) < rank(ip("169.254.1.1")));
        assert!(rank(ip("169.254.1.1")) < rank(ip("100.82.29.91")));
        assert!(rank(ip("100.82.29.91")) < rank(ip("8.8.8.8")));
    }
}
