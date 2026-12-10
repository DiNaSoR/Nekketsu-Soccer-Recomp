//! Room codes: an IPv4 lobby address as ten Crockford base-32 symbols, `XXXX-XXXX-XX`.
//!
//! 32 bits of address, 16 of port and 2 check bits make 50 bits, 5 per symbol. Reading is
//! forgiving: any case, dashes and spaces ignored, `I`/`L` read as `1` and `O` as `0`.

use std::net::{Ipv4Addr, SocketAddrV4};

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SYMBOLS: usize = 10;

/// Two bits that depend on every bit of the address (a SplitMix64 finalizer): three typos in four
/// are caught.
fn check(data: u64) -> u64 {
    let mut x = data ^ 0x4E53_525F_524F_4F4D;
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    (x ^ (x >> 31)) & 3
}

pub(crate) fn encode(addr: SocketAddrV4) -> String {
    let data = (u64::from(u32::from(*addr.ip())) << 16) | u64::from(addr.port());
    let value = (data << 2) | check(data);
    let mut code = String::with_capacity(SYMBOLS + 2);
    for i in 0..SYMBOLS {
        if i == 4 || i == 8 {
            code.push('-');
        }
        let digit = (value >> (5 * (SYMBOLS - 1 - i))) & 31;
        code.push(char::from(ALPHABET[digit as usize]));
    }
    code
}

pub(crate) fn decode(code: &str) -> Option<SocketAddrV4> {
    let mut value = 0u64;
    let mut count = 0;
    for c in code.chars().filter(|&c| !is_separator(c)) {
        count += 1;
        if count > SYMBOLS {
            return None;
        }
        value = (value << 5) | digit(c)?;
    }
    if count != SYMBOLS {
        return None;
    }
    let data = value >> 2;
    if value & 3 != check(data) {
        return None;
    }
    Some(SocketAddrV4::new(Ipv4Addr::from((data >> 16) as u32), (data & 0xFFFF) as u16))
}

/// Ten letters and digits: meant as a room code, even if it does not read as one.
pub(crate) fn looks_like_code(text: &str) -> bool {
    let mut count = 0;
    for c in text.trim().chars().filter(|&c| !is_separator(c)) {
        if !c.is_ascii_alphanumeric() {
            return false;
        }
        count += 1;
    }
    count == SYMBOLS
}

fn is_separator(c: char) -> bool {
    c.is_whitespace() || matches!(c, '-' | '\u{2010}'..='\u{2015}' | '\u{2212}')
}

fn digit(c: char) -> Option<u64> {
    let c = match c.to_ascii_uppercase() {
        'I' | 'L' => '1',
        'O' => '0',
        c => c,
    };
    ALPHABET.iter().position(|&a| char::from(a) == c).map(|p| p as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(a: u8, b: u8, c: u8, d: u8, port: u16) -> SocketAddrV4 {
        SocketAddrV4::new(Ipv4Addr::new(a, b, c, d), port)
    }

    #[test]
    fn roundtrip() {
        let samples = [
            addr(192, 168, 1, 88, 47_778),
            addr(10, 0, 0, 2, 47_778),
            addr(172, 31, 176, 1, 1),
            addr(127, 0, 0, 1, 65_535),
            addr(0, 0, 0, 0, 0),
            addr(255, 255, 255, 255, 65_535),
            addr(100, 82, 29, 91, 50_123),
        ];
        for a in samples {
            let code = encode(a);
            assert_eq!(code.len(), 12, "{code}");
            let groups: Vec<&str> = code.split('-').collect();
            assert_eq!(groups.iter().map(|g| g.len()).collect::<Vec<_>>(), [4, 4, 2], "{code}");
            assert!(code.chars().all(|c| c == '-' || ALPHABET.contains(&(c as u8))), "{code}");
            assert_eq!(decode(&code), Some(a), "{code}");
        }
        // Every port of an address, and a spread of addresses.
        for port in (0..=u16::MAX).step_by(97) {
            let a = addr(192, 168, 0, 10, port);
            assert_eq!(decode(&encode(a)), Some(a));
        }
        let mut x = 0x1234_5678u32;
        for _ in 0..2000 {
            x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let a = SocketAddrV4::new(Ipv4Addr::from(x), (x >> 7) as u16);
            assert_eq!(decode(&encode(a)), Some(a));
        }
    }

    #[test]
    fn forgiving_reading() {
        let a = addr(192, 168, 1, 88, 47_778);
        let code = encode(a);
        let bare: String = code.chars().filter(|&c| c != '-').collect();
        assert_eq!(decode(&code.to_lowercase()), Some(a));
        assert_eq!(decode(&bare), Some(a));
        assert_eq!(decode(&format!("  {} {} {} ", &bare[..4], &bare[4..8], &bare[8..])), Some(a));
        assert_eq!(decode(&code.replace('-', "\u{2013}")), Some(a));

        // A code with 1s and 0s in it, typed with I, L and O.
        let b = (0u32..)
            .map(|i| addr(10, 1, (i >> 8) as u8, i as u8, 47_778))
            .find(|&b| {
                let c = encode(b);
                c.contains('1') && c.contains('0')
            })
            .unwrap();
        let code = encode(b);
        assert_eq!(decode(&code.replace('1', "I").replace('0', "O")), Some(b));
        assert_eq!(decode(&code.replace('1', "l").replace('0', "o")), Some(b));
        assert_eq!(decode(&code.replace('1', "L")), Some(b));
    }

    #[test]
    fn rejects_what_is_not_a_code() {
        let code = encode(addr(192, 168, 1, 88, 47_778));
        assert_eq!(decode(""), None);
        assert_eq!(decode(&code[..code.len() - 1]), None, "a symbol short");
        assert_eq!(decode(&format!("{code}7")), None, "a symbol too many");
        assert_eq!(decode(&code.replacen(|c: char| c.is_ascii_alphanumeric(), "U", 1)), None, "U is not a symbol");
        assert_eq!(decode("7QK2-M9XD-A#"), None);
        assert_eq!(decode("192.168.1.88"), None);
    }

    #[test]
    fn check_bits_catch_most_typos() {
        let mut caught = 0;
        let mut typos = 0;
        for a in [addr(192, 168, 1, 88, 47_778), addr(10, 0, 0, 7, 47_778), addr(172, 16, 4, 20, 50_000)] {
            let code: Vec<char> = encode(a).chars().filter(|&c| c != '-').collect();
            for i in 0..code.len() {
                for &s in ALPHABET.iter() {
                    let s = char::from(s);
                    if s == code[i] {
                        continue;
                    }
                    let mut typo = code.clone();
                    typo[i] = s;
                    let typo: String = typo.into_iter().collect();
                    typos += 1;
                    if decode(&typo).is_none() {
                        caught += 1;
                    }
                }
            }
        }
        assert!(caught * 100 >= typos * 70, "caught {caught} of {typos}");
    }

    #[test]
    fn code_like_text() {
        assert!(looks_like_code("7QK2-M9XD-A4"));
        assert!(looks_like_code("7qk2m9xda4"));
        assert!(!looks_like_code("localhost"));
        assert!(!looks_like_code("192.168.1.88"));
        assert!(!looks_like_code("DESKTOP-ABC1234"));
    }
}
