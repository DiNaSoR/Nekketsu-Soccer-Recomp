//! The player's own cartridge, as launcher.c takes it (`cartridge()`, `take()`): a file is the game when its 262,144 bytes
//! of program and pictures - after a 16-byte iNES header, or without one - have the SHA-1 of the original
//! (tools/facts.py); its header does not matter. It is kept as game\cartridge.nes with the standard header.
use sha1::{Digest, Sha1};
use std::fs;
use std::io::{self, Read};
use std::path::Path;

/// 128 KB of program and 128 KB of pictures.
pub const DATA: usize = 0x40000;
pub const HEADER: [u8; 16] = [b'N', b'E', b'S', 0x1A, 8, 16, 0x40, 0, 0, 0, 0, 0, 0, 0, 0, 0];
pub const CARTRIDGE: &str = r"game\cartridge.nes";

pub const NOT_THE_GAME: &str = "This file is not the game, or not its unmodified Japanese original. Choose another one.";
pub const CANNOT_WRITE: &str = "The Nekketsu Soccer Recomp folder cannot be written to. Move it, for example to the desktop.";
pub const TAKEN: &str = "Your copy of the game is ready. It never leaves this computer.";

#[derive(Debug, PartialEq, Eq)]
pub enum TakeError {
    NotTheGame,
    CannotWrite,
}

impl TakeError {
    pub fn message(&self) -> &'static str {
        match self {
            TakeError::NotTheGame => NOT_THE_GAME,
            TakeError::CannotWrite => CANNOT_WRITE,
        }
    }
}

/// The game's data in the first bytes of a file (as many as `fread` of 16 + DATA gives), or None.
pub fn game_data<'a>(head: &'a [u8], sha1_hex: &str) -> Option<&'a [u8]> {
    let data = if head.len() == 16 + DATA && head[..4] == HEADER[..4] {
        &head[16..]
    } else if head.len() == DATA {
        head
    } else {
        return None;
    };
    let hex: String = Sha1::digest(data).iter().map(|b| format!("{b:02x}")).collect();
    hex.eq_ignore_ascii_case(sha1_hex).then_some(data)
}

fn head(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(16 + DATA);
    fs::File::open(path)?.take((16 + DATA) as u64).read_to_end(&mut bytes)?;
    Ok(bytes)
}

pub fn is_game(path: &Path, sha1_hex: &str) -> bool {
    head(path).is_ok_and(|h| game_data(&h, sha1_hex).is_some())
}

/// Copies the game from `path` into root\game\cartridge.nes.
pub fn take(root: &Path, path: &Path, sha1_hex: &str) -> Result<(), TakeError> {
    let bytes = head(path).map_err(|_| TakeError::NotTheGame)?;
    let data = game_data(&bytes, sha1_hex).ok_or(TakeError::NotTheGame)?;
    let target = root.join(CARTRIDGE);
    let written = fs::create_dir_all(root.join("game")).and_then(|_| fs::write(&target, [&HEADER[..], data].concat()));
    if written.is_err() {
        let _ = fs::remove_file(&target);
        return Err(TakeError::CannotWrite);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> (Vec<u8>, String) {
        let data: Vec<u8> = (0..DATA as u32).map(|i| (i.wrapping_mul(2654435761) >> 13) as u8).collect();
        let sha: String = Sha1::digest(&data).iter().map(|b| format!("{b:02x}")).collect();
        (data, sha)
    }

    #[test]
    fn with_or_without_a_header() {
        let (data, sha) = sample();
        assert_eq!(game_data(&data, &sha), Some(&data[..]));
        let other_header = [&[b'N', b'E', b'S', 0x1A, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12][..], &data].concat();
        assert_eq!(game_data(&other_header, &sha.to_uppercase()), Some(&data[..]));
        let not_ines = [&[0u8; 16][..], &data].concat();
        assert_eq!(game_data(&not_ines, &sha), None);
        assert_eq!(game_data(&data[1..], &sha), None);
        let mut changed = data.clone();
        changed[1000] ^= 1;
        assert_eq!(game_data(&changed, &sha), None);
    }

    #[test]
    fn take_writes_the_standard_header() {
        let (data, sha) = sample();
        let root = std::env::current_dir().unwrap().join("target").join("rom-test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        // A bigger file with a header (e.g. a trainer or padding at its end) is read as fread reads it.
        let source = root.join("my copy.nes");
        fs::write(&source, [&[b'N', b'E', b'S', 0x1A, 8, 16, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0][..], &data, b"tail"].concat()).unwrap();
        assert_eq!(take(&root, &source, &sha), Ok(()));
        let written = fs::read(root.join(CARTRIDGE)).unwrap();
        assert_eq!(&written[..16], &HEADER);
        assert_eq!(&written[16..], &data[..]);
        assert!(is_game(&root.join(CARTRIDGE), &sha));
        assert_eq!(take(&root, &root.join("missing.nes"), &sha), Err(TakeError::NotTheGame));
        fs::write(&source, b"NES\x1a").unwrap();
        assert_eq!(take(&root, &source, &sha), Err(TakeError::NotTheGame));
        let _ = fs::remove_dir_all(&root);
    }
}
