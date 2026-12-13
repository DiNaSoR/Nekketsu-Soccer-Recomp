//! The lobby's wire protocol: one JSON object per line ('\n') over TCP, tagged by `"t"`.

use crate::{RoomSnapshot, Rules, Seat};
use serde::{Deserialize, Serialize};
use std::io::{self, Read};
use std::net::TcpStream;

/// Longest line a room accepts from a member.
pub(crate) const MAX_MEMBER_LINE: usize = 64 * 1024;
/// Longest line a member accepts from the room (a snapshot with a full chat is ~60 KB at worst).
pub(crate) const MAX_ROOM_LINE: usize = 4 * 1024 * 1024;
/// Longest first line either side accepts: a hello, a welcome or a refusal is a few hundred bytes.
pub(crate) const MAX_HANDSHAKE_LINE: usize = 4 * 1024;

/// The first line of a member. Parsed leniently (missing fields default) so that a member of
/// another protocol version still gets a readable refusal.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Hello {
    pub t: String,
    pub protocol: u32,
    pub name: String,
    pub build: String,
    /// Random per launcher: the room remembers it when the host removes the member.
    pub client: String,
    /// The secret of the room's own host session; empty for guests.
    pub host_key: String,
}

impl Hello {
    pub fn new(name: &str, build: &str, client: &str, host_key: &str) -> Hello {
        Hello {
            t: "hello".into(),
            protocol: crate::PROTOCOL_VERSION,
            name: name.into(),
            build: build.trim().into(),
            client: client.into(),
            host_key: host_key.into(),
        }
    }

    pub fn parse(line: &str) -> Option<Hello> {
        serde_json::from_str::<Hello>(line).ok().filter(|hello| hello.t == "hello")
    }
}

/// Member -> room, after the hello.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(crate) enum ClientMsg {
    Seat { seat: Seat },
    Ready { ready: bool },
    Team { team: u8 },
    Lineup { team: u8, plan: u32 },
    Chat { text: String },
    Rules { rules: Rules },
    Kick { member: u32 },
    Kickoff,
    MatchOver { outcome: String },
    /// Raw engine UDP datagram (base64) tunneled over TCP when direct UDP to the host is blocked.
    Game { session_id: u32, data: String },
    Pong { n: u32 },
    Leave,
}

/// Room -> member.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(crate) enum ServerMsg {
    Welcome { protocol: u32, you: u32 },
    Refused { reason: String },
    Room { room: RoomSnapshot },
    Launch { plan: WirePlan },
    /// Raw engine UDP datagram (base64) relayed from the other seated player over TCP.
    Game { session_id: u32, data: String },
    Ping { n: u32 },
    Bye { reason: String },
}

/// Host bridge details for matches across NAT or LAN: each player's launcher bridges its local
/// engine on `127.0.0.1` to the host's UDP `port` (authenticated by `key`), with TCP fallback.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WireRelay {
    pub port: u16,
    pub key: u64,
}

/// A seated player's part of a match; the member turns it into a [`crate::LaunchPlan`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WirePlan {
    pub session_id: u32,
    pub slot: u8,
    pub slots: u8,
    pub bind: String,
    pub peer: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay: Option<WireRelay>,
    pub rules: Rules,
}

/// `msg` as one line of the protocol.
pub(crate) fn line<T: Serialize>(msg: &T) -> Option<String> {
    let mut text = serde_json::to_string(msg).ok()?;
    text.push('\n');
    Some(text)
}

pub(crate) enum Read1 {
    Line(String),
    /// No whole line yet: the socket's read timeout elapsed, or only part of a line came.
    Pending,
    Eof,
}

const CHUNK: usize = 16 * 1024;

/// Splits a TCP stream into lines.
///
/// It waits with `peek`, which leaves the data in the socket, and reads only once data is there:
/// on Windows a `recv` that times out (`SO_RCVTIMEO`) may lose bytes, a `peek` cannot. Each call
/// of [`LineReader::next`] blocks for one read at most, so with a read timeout set it returns at
/// least that often, line or not: a peer that trickles bytes cannot keep the reading thread from
/// checking its deadline and whether it should stop.
pub(crate) struct LineReader {
    stream: TcpStream,
    buf: Vec<u8>,
    /// Bytes of `buf` already searched for '\n'.
    scanned: usize,
    max: usize,
}

impl LineReader {
    pub fn new(stream: TcpStream, max: usize) -> LineReader {
        LineReader { stream, buf: Vec::new(), scanned: 0, max }
    }

    /// The longest line accepted from now on.
    pub fn set_max(&mut self, max: usize) {
        self.max = max;
    }

    pub fn next(&mut self) -> io::Result<Read1> {
        if let Some(line) = self.take_line()? {
            return Ok(Read1::Line(line));
        }
        loop {
            let mut probe = [0u8; 1];
            match self.stream.peek(&mut probe) {
                Ok(0) => return Ok(Read1::Eof),
                Ok(_) => break,
                Err(e) if is_timeout(&e) => return Ok(Read1::Pending),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
        // Never much more than the longest line allowed.
        let mut chunk = [0u8; CHUNK];
        let want = self.max.saturating_sub(self.buf.len()).saturating_add(1).clamp(1, CHUNK);
        match self.stream.read(&mut chunk[..want]) {
            Ok(0) => return Ok(Read1::Eof),
            Ok(n) => self.buf.extend_from_slice(&chunk[..n]),
            Err(e) if is_timeout(&e) || e.kind() == io::ErrorKind::Interrupted => return Ok(Read1::Pending),
            Err(e) => return Err(e),
        }
        Ok(self.take_line()?.map_or(Read1::Pending, Read1::Line))
    }

    fn take_line(&mut self) -> io::Result<Option<String>> {
        let too_long = || io::Error::new(io::ErrorKind::InvalidData, "the lobby line is too long");
        let Some(pos) = self.buf[self.scanned..].iter().position(|&b| b == b'\n') else {
            self.scanned = self.buf.len();
            return if self.buf.len() > self.max { Err(too_long()) } else { Ok(None) };
        };
        let end = self.scanned + pos;
        if end > self.max {
            return Err(too_long());
        }
        let mut bytes: Vec<u8> = self.buf.drain(..=end).collect();
        self.scanned = 0;
        bytes.pop();
        if bytes.last() == Some(&b'\r') {
            bytes.pop();
        }
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "the lobby line is not UTF-8"))
    }
}

pub(crate) fn is_timeout(e: &io::Error) -> bool {
    matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    /// A reader on one end of a loopback connection, and the other end.
    fn pair(max: usize) -> (LineReader, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let far = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (near, _) = listener.accept().unwrap();
        near.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        (LineReader::new(near, max), far)
    }

    #[test]
    fn a_trickling_peer_does_not_hold_the_reader() {
        let (mut reader, far) = pair(64);
        let trickle = std::thread::spawn(move || {
            for _ in 0..100 {
                if (&far).write_all(b"x").is_err() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            far
        });
        // The reader comes back at least every read timeout although bytes keep coming, and gives
        // up once the line is longer than allowed.
        let started = Instant::now();
        let mut calls = 0;
        loop {
            let call = Instant::now();
            match reader.next() {
                Ok(Read1::Pending) => calls += 1,
                Ok(Read1::Line(line)) => panic!("a line: {line}"),
                Ok(Read1::Eof) => panic!("EOF"),
                Err(e) => {
                    assert_eq!(e.to_string(), "the lobby line is too long");
                    break;
                }
            }
            assert!(call.elapsed() < Duration::from_millis(300), "next() blocked {:?}", call.elapsed());
            assert!(started.elapsed() < Duration::from_secs(5));
        }
        assert!(calls > 5, "{calls}");
        drop(trickle.join());
    }

    /// The next line, or the end.
    fn settled(reader: &mut LineReader) -> io::Result<Read1> {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match reader.next() {
                Ok(Read1::Pending) if Instant::now() < deadline => {}
                other => return other,
            }
        }
    }

    #[test]
    fn lines_and_their_limit() {
        let (mut reader, far) = pair(8);
        (&far).write_all(b"12345678\nab").unwrap();
        assert!(matches!(settled(&mut reader), Ok(Read1::Line(line)) if line == "12345678"));
        (&far).write_all(b"cdefghi\n").unwrap();
        assert!(settled(&mut reader).is_err(), "nine bytes before the newline");

        let (mut reader, far) = pair(8);
        reader.set_max(100);
        (&far).write_all(b"a longer line, now allowed\r\n").unwrap();
        assert!(matches!(settled(&mut reader), Ok(Read1::Line(line)) if line == "a longer line, now allowed"));
        drop(far);
        assert!(matches!(settled(&mut reader), Ok(Read1::Eof)));
    }
}
