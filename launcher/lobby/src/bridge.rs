//! Match transport bridge: lets two engines play across NAT and port-forwarded Internet rooms.
//!
//! Each seated member's engine talks only to loopback (`127.0.0.1:<engine_port>` <-> `127.0.0.1:<bridge_port>`).
//! Its [`SessionBridge`] sends every engine datagram to the host's [`MatchRelay`] on UDP `game_port`, tagged with a
//! per-match random 64-bit key. The host's relay dynamically learns each player's NAT-mapped UDP address and
//! forwards directly between the two slots, so guests need zero port forwarding.
//!
//! If UDP `game_port` is not forwarded on the host's router (only the TCP lobby port is open), packets automatically
//! tunnel over the already-open `TCP_NODELAY` lobby connection (`ClientMsg::Game` / `ServerMsg::Game`). The moment
//! a real UDP packet arrives from the host, direct UDP takes over seamlessly.

use crate::util;
use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const MAGIC: [u8; 4] = *b"NSR2";
const HEADER: usize = 13; // 4 magic + 8 key + 1 slot
/// Largest raw engine UDP datagram carried across the bridge (standard Ethernet MTU headroom).
pub(crate) const MAX_DATAGRAM: usize = 1600;
/// Largest base64 string accepted for one datagram over the TCP fallback.
pub(crate) const MAX_B64_LEN: usize = MAX_DATAGRAM.div_ceil(3) * 4;
const POLL: Duration = Duration::from_millis(25);
/// Wait this long for the initial UDP probe reply before also sending over TCP fallback.
const UDP_GRACE: Duration = Duration::from_millis(250);
const PROBE_EVERY: Duration = Duration::from_millis(120);
const MAX_PROBES: u8 = 8;

/// Packet queued from the host's UDP [`MatchRelay`] to the room thread when the destination peer
/// has not reached the relay over UDP (TCP fallback).
pub(crate) struct RelayTcpOut {
    pub session_id: u32,
    pub to_slot: u8,
    pub data: String,
}

fn pack(key: u64, slot: u8, payload: &[u8], out: &mut [u8]) -> usize {
    out[0..4].copy_from_slice(&MAGIC);
    out[4..12].copy_from_slice(&key.to_le_bytes());
    out[12] = slot;
    let n = payload.len().min(MAX_DATAGRAM);
    out[HEADER..HEADER + n].copy_from_slice(&payload[..n]);
    HEADER + n
}

fn unpack(buf: &[u8], expected_key: u64) -> Option<(u8, &[u8])> {
    if buf.len() < HEADER || buf.len() > HEADER + MAX_DATAGRAM {
        return None;
    }
    if buf[0..4] != MAGIC {
        return None;
    }
    let key = u64::from_le_bytes(buf[4..12].try_into().ok()?);
    if key != expected_key {
        return None;
    }
    let slot = buf[12];
    if slot >= 2 {
        return None;
    }
    Some((slot, &buf[HEADER..]))
}

fn ignore_udp_err(e: &io::Error) -> bool {
    // On Windows, sending to an unbound UDP port causes the NEXT recv_from to return WSAECONNRESET (10054).
    matches!(
        e.kind(),
        io::ErrorKind::WouldBlock
            | io::ErrorKind::TimedOut
            | io::ErrorKind::Interrupted
            | io::ErrorKind::ConnectionReset
    )
}

/// Host-side UDP relay for one active match. Always starts cleanly: if `game_port` cannot be bound
/// (or `udp_enabled` is false), the relay stays idle and TCP fallback carries the match.
pub(crate) struct MatchRelay {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    socket: Option<Arc<UdpSocket>>,
    peers: Arc<Mutex<[Option<SocketAddrV4>; 2]>>,
    key: u64,
}

impl MatchRelay {
    pub fn start(
        bind_ip: Ipv4Addr,
        port: u16,
        session_id: u32,
        key: u64,
        tcp_out: impl Fn(RelayTcpOut) + Send + 'static,
        udp_enabled: bool,
    ) -> MatchRelay {
        let stop = Arc::new(AtomicBool::new(false));
        let peers = Arc::new(Mutex::new([None, None]));
        let sock = if udp_enabled && port != 0 { UdpSocket::bind((bind_ip, port)).ok() } else { None };
        let Some(sock) = sock else {
            return MatchRelay { stop, thread: None, socket: None, peers, key };
        };
        let _ = sock.set_read_timeout(Some(POLL));
        let sock = Arc::new(sock);
        let (r_sock, r_stop, r_peers) = (Arc::clone(&sock), Arc::clone(&stop), Arc::clone(&peers));
        let thread = util::spawn("nsr-lobby-relay", move || {
            let mut buf = [0u8; HEADER + MAX_DATAGRAM + 64];
            let mut reply = [0u8; HEADER];
            while !r_stop.load(Ordering::SeqCst) {
                let (n, src) = match r_sock.recv_from(&mut buf) {
                    Ok((n, SocketAddr::V4(v4))) => (n, v4),
                    Ok(_) => continue,
                    Err(e) if ignore_udp_err(&e) => continue,
                    Err(_) => break,
                };
                let Some((slot, payload)) = unpack(&buf[..n], key) else {
                    continue;
                };
                let other = 1 - slot;
                let other_addr = {
                    let mut p = util::lock(&r_peers);
                    p[usize::from(slot)] = Some(src);
                    p[usize::from(other)]
                };
                if payload.is_empty() {
                    // UDP connectivity probe: echo empty header so the sender confirms direct UDP works.
                    let len = pack(key, slot, &[], &mut reply);
                    let _ = r_sock.send_to(&reply[..len], src);
                    continue;
                }
                if let Some(dst) = other_addr {
                    let _ = r_sock.send_to(&buf[..n], dst);
                } else {
                    tcp_out(RelayTcpOut { session_id, to_slot: other, data: encode_b64(payload) });
                }
            }
        })
        .ok();
        MatchRelay { stop, thread, socket: Some(sock), peers, key }
    }

    /// Tries to deliver a TCP-received game packet directly over UDP if `to_slot` already has a
    /// learned UDP endpoint; returns true if delivered over UDP.
    pub fn try_deliver_udp(&self, from_slot: u8, to_slot: u8, payload: &[u8]) -> bool {
        if payload.is_empty() || payload.len() > MAX_DATAGRAM || to_slot >= 2 {
            return false;
        }
        let Some(sock) = &self.socket else {
            return false;
        };
        let dst = util::lock(&self.peers)[usize::from(to_slot)];
        let Some(dst) = dst else {
            return false;
        };
        let mut frame = [0u8; HEADER + MAX_DATAGRAM];
        let len = pack(self.key, from_slot, payload, &mut frame);
        sock.send_to(&frame[..len], dst).is_ok()
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for MatchRelay {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Member-side local bridge: connects the local engine on `127.0.0.1` to the host's [`MatchRelay`]
/// over direct UDP, falling back transparently to the open TCP lobby connection if UDP is blocked.
pub(crate) struct SessionBridge {
    session_id: u32,
    engine_addr: SocketAddrV4,
    bridge_addr: SocketAddrV4,
    local_sock: Arc<UdpSocket>,
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
}

impl SessionBridge {
    pub fn start(
        session_id: u32,
        slot: u8,
        key: u64,
        relay_addr: SocketAddrV4,
        tcp_send: Arc<dyn Fn(String) + Send + Sync>,
    ) -> io::Result<SessionBridge> {
        let local_sock = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))?;
        let SocketAddr::V4(bridge_addr) = local_sock.local_addr()? else {
            return Err(io::Error::new(io::ErrorKind::AddrNotAvailable, "no IPv4 loopback address"));
        };
        // Reserve a free ephemeral port for the engine, then release it immediately before Launch.
        let engine_addr = {
            let probe = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))?;
            match probe.local_addr()? {
                SocketAddr::V4(v4) => v4,
                _ => return Err(io::Error::new(io::ErrorKind::AddrNotAvailable, "no IPv4 loopback address")),
            }
        };
        let wan_bind = if relay_addr.ip().is_loopback() { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
        let wan_sock = UdpSocket::bind((wan_bind, 0))?;
        local_sock.set_read_timeout(Some(POLL))?;
        wan_sock.set_read_timeout(Some(POLL))?;

        let local_sock = Arc::new(local_sock);
        let wan_sock = Arc::new(wan_sock);
        let udp_confirmed = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let mut threads = Vec::with_capacity(2);

        // Send initial UDP probe right away so direct UDP confirms before the engine finishes its menu prelude.
        let mut probe_buf = [0u8; HEADER];
        let probe_len = pack(key, slot, &[], &mut probe_buf);
        let _ = wan_sock.send_to(&probe_buf[..probe_len], relay_addr);

        // Thread 1: remote UDP (from host MatchRelay) -> local engine.
        {
            let (l, w, ok, st) =
                (Arc::clone(&local_sock), Arc::clone(&wan_sock), Arc::clone(&udp_confirmed), Arc::clone(&stop));
            threads.push(util::spawn("nsr-bridge-in", move || {
                let mut buf = [0u8; HEADER + MAX_DATAGRAM + 64];
                while !st.load(Ordering::SeqCst) {
                    let (n, src) = match w.recv_from(&mut buf) {
                        Ok((n, SocketAddr::V4(v4))) => (n, v4),
                        Ok(_) => continue,
                        Err(e) if ignore_udp_err(&e) => continue,
                        Err(_) => break,
                    };
                    if src != relay_addr {
                        continue;
                    }
                    let Some((_, payload)) = unpack(&buf[..n], key) else {
                        continue;
                    };
                    ok.store(true, Ordering::SeqCst);
                    if !payload.is_empty() {
                        let _ = l.send_to(payload, engine_addr);
                    }
                }
            })?);
        }

        // Thread 2: local engine -> remote UDP (+ TCP fallback while UDP is unconfirmed past UDP_GRACE).
        {
            let (l, w, ok, st) =
                (Arc::clone(&local_sock), Arc::clone(&wan_sock), Arc::clone(&udp_confirmed), Arc::clone(&stop));
            let res = util::spawn("nsr-bridge-out", move || {
                let started = Instant::now();
                let mut last_probe = started;
                let mut probes_sent: u8 = 1;
                let mut buf = [0u8; MAX_DATAGRAM + 64];
                let mut frame = [0u8; HEADER + MAX_DATAGRAM];
                let mut pbuf = [0u8; HEADER];
                while !st.load(Ordering::SeqCst) {
                    if !ok.load(Ordering::SeqCst) && probes_sent < MAX_PROBES && last_probe.elapsed() >= PROBE_EVERY {
                        let plen = pack(key, slot, &[], &mut pbuf);
                        let _ = w.send_to(&pbuf[..plen], relay_addr);
                        last_probe = Instant::now();
                        probes_sent += 1;
                    }
                    let (n, src) = match l.recv_from(&mut buf) {
                        Ok((n, SocketAddr::V4(v4))) => (n, v4),
                        Ok(_) => continue,
                        Err(e) if ignore_udp_err(&e) => continue,
                        Err(_) => break,
                    };
                    if src != engine_addr || n == 0 || n > MAX_DATAGRAM {
                        continue;
                    }
                    let flen = pack(key, slot, &buf[..n], &mut frame);
                    let udp_ok = w.send_to(&frame[..flen], relay_addr).is_ok();
                    if !ok.load(Ordering::SeqCst) && (!udp_ok || started.elapsed() >= UDP_GRACE) {
                        tcp_send(encode_b64(&buf[..n]));
                    }
                }
            });
            match res {
                Ok(t) => threads.push(t),
                Err(e) => {
                    stop.store(true, Ordering::SeqCst);
                    for t in threads {
                        let _ = t.join();
                    }
                    return Err(e);
                }
            }
        }

        Ok(SessionBridge { session_id, engine_addr, bridge_addr, local_sock, stop, threads })
    }

    pub fn session_id(&self) -> u32 {
        self.session_id
    }

    /// `(bind, peer)` for the local engine: both on `127.0.0.1`.
    pub fn endpoints(&self) -> (SocketAddrV4, SocketAddrV4) {
        (self.engine_addr, self.bridge_addr)
    }

    /// Delivers a game datagram that arrived over the TCP fallback directly to the local engine.
    pub fn deliver_tcp(&self, data: &str) {
        if let Some(bytes) = decode_b64(data) {
            if !bytes.is_empty() && bytes.len() <= MAX_DATAGRAM {
                let _ = self.local_sock.send_to(&bytes, self.engine_addr);
            }
        }
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

impl Drop for SessionBridge {
    fn drop(&mut self) {
        self.stop();
    }
}

// ---- compact RFC 4648 base64 (zero extra crate dependencies) ----

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub(crate) fn encode_b64(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let a = u32::from(chunk[0]);
        let b = chunk.get(1).copied().map_or(0, u32::from);
        let c = chunk.get(2).copied().map_or(0, u32::from);
        let n = (a << 16) | (b << 8) | c;
        out.push(B64[((n >> 18) & 63) as usize] as char);
        out.push(B64[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { B64[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[(n & 63) as usize] as char } else { '=' });
    }
    out
}

fn b64_val(b: u8) -> Option<u32> {
    match b {
        b'A'..=b'Z' => Some(u32::from(b - b'A')),
        b'a'..=b'z' => Some(u32::from(b - b'a' + 26)),
        b'0'..=b'9' => Some(u32::from(b - b'0' + 52)),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

#[allow(clippy::manual_is_multiple_of)]
pub(crate) fn decode_b64(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_B64_LEN || bytes.len() % 4 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for (idx, chunk) in bytes.chunks_exact(4).enumerate() {
        let last = idx + 1 == bytes.len() / 4;
        let a = b64_val(chunk[0])?;
        let b = b64_val(chunk[1])?;
        match (chunk[2], chunk[3]) {
            (b'=', b'=') if last => {
                out.push(((a << 2) | (b >> 4)) as u8);
            }
            (c, b'=') if last => {
                let c = b64_val(c)?;
                out.push(((a << 2) | (b >> 4)) as u8);
                out.push((((b & 15) << 4) | (c >> 2)) as u8);
            }
            (c, d) => {
                let (c, d) = (b64_val(c)?, b64_val(d)?);
                out.push(((a << 2) | (b >> 4)) as u8);
                out.push((((b & 15) << 4) | (c >> 2)) as u8);
                out.push((((c & 3) << 6) | d) as u8);
            }
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_roundtrip_and_limits() {
        for len in [1, 2, 3, 4, 5, 63, 64, 255, MAX_DATAGRAM] {
            let src: Vec<u8> = (0..len).map(|i| (i.wrapping_mul(73) ^ 0x5A) as u8).collect();
            let enc = encode_b64(&src);
            assert_eq!(decode_b64(&enc).as_deref(), Some(src.as_slice()), "len {len}");
        }
        assert!(decode_b64("").is_none());
        assert!(decode_b64("abc").is_none());
        assert!(decode_b64("!!!!").is_none());
        assert!(decode_b64(&"A".repeat(MAX_B64_LEN + 4)).is_none());
    }

    #[test]
    fn relay_frame_rejects_wrong_key_or_slot() {
        let mut buf = [0u8; HEADER + 16];
        let len = pack(0xDEAD_BEEF_CAFE_BABEu64, 1, b"hello", &mut buf);
        assert_eq!(unpack(&buf[..len], 0xDEAD_BEEF_CAFE_BABEu64), Some((1, &b"hello"[..])));
        assert_eq!(unpack(&buf[..len], 0x1111_2222_3333_4444u64), None);
        buf[12] = 2;
        assert_eq!(unpack(&buf[..len], 0xDEAD_BEEF_CAFE_BABEu64), None);
        buf[0] = b'X';
        assert_eq!(unpack(&buf[..len], 0xDEAD_BEEF_CAFE_BABEu64), None);
    }
}
