//! A line-preserving INI editor for `settings.ini` (written by the Classic launcher through the Windows profile API)
//! and the engine's `config.ini` (written by the engine as `Key = value`).
//!
//! Reading follows both writers: `[Section]` and keys match case-insensitively, `;` and `#` start a comment line,
//! a value is what follows the first `=`, trimmed. Editing changes only the line of the key (its spacing kept), adds a
//! missing key at the end of its section and a missing section at the end of the file; every other line, comment,
//! the line endings and the file's encoding stay as they were.
use std::fs;
use std::io;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    /// Not UTF-8: an ANSI file of the profile API. Bytes are kept one char each, so they come back unchanged.
    Latin1,
}

#[derive(Clone, Debug)]
pub struct Ini {
    lines: Vec<String>,
    crlf: bool,
    final_newline: bool,
    encoding: Encoding,
    /// For a file without any key yet: write `key = value` (the engine's way) or `key=value` (the profile API's).
    spaced: bool,
}

fn section_of(line: &str) -> Option<&str> {
    let t = line.trim();
    let inner = t.strip_prefix('[')?;
    Some(match inner.find(']') {
        Some(end) => inner[..end].trim(),
        None => inner.trim(),
    })
}

/// The key of a `key = value` line and the byte offset of its `=`.
fn key_of(line: &str) -> Option<(&str, usize)> {
    let t = line.trim_start();
    if t.is_empty() || t.starts_with(['#', ';', '[']) {
        return None;
    }
    let eq = line.find('=')?;
    let key = line[..eq].trim();
    (!key.is_empty()).then_some((key, eq))
}

impl Ini {
    pub fn new(spaced: bool) -> Ini {
        Ini { lines: Vec::new(), crlf: true, final_newline: true, encoding: Encoding::Utf8, spaced }
    }

    #[cfg(test)]
    pub fn parse(text: &str, spaced: bool) -> Ini {
        let mut ini = Ini::new(spaced);
        ini.set_text(text);
        ini
    }

    fn set_text(&mut self, text: &str) {
        self.crlf = text.contains("\r\n") || !text.contains('\n');
        self.final_newline = text.is_empty() || text.ends_with('\n');
        let mut lines: Vec<String> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l).to_string()).collect();
        if text.is_empty() || text.ends_with('\n') {
            lines.pop();
        }
        self.lines = lines;
    }

    pub fn from_bytes(bytes: &[u8], spaced: bool) -> Ini {
        let (encoding, text) = if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
            let units: Vec<u16> = rest.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            (Encoding::Utf16Le, String::from_utf16_lossy(&units))
        } else if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
            (Encoding::Utf8Bom, String::from_utf8_lossy(rest).into_owned())
        } else {
            match std::str::from_utf8(bytes) {
                Ok(s) => (Encoding::Utf8, s.to_string()),
                Err(_) => (Encoding::Latin1, bytes.iter().map(|&b| b as char).collect()),
            }
        };
        let mut ini = Ini::new(spaced);
        ini.encoding = encoding;
        ini.set_text(&text);
        ini
    }

    /// The file, or an empty one if there is none yet.
    pub fn load(path: &Path, spaced: bool) -> io::Result<Ini> {
        match fs::read(path) {
            Ok(bytes) => Ok(Ini::from_bytes(&bytes, spaced)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Ini::new(spaced)),
            Err(e) => Err(e),
        }
    }

    /// Written beside and moved over the file, so a crash never leaves half of it.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        let mut tmp = path.as_os_str().to_owned();
        tmp.push(".new");
        fs::write(&tmp, self.to_bytes())?;
        fs::rename(&tmp, path).inspect_err(|_| {
            let _ = fs::remove_file(&tmp);
        })
    }

    pub fn text(&self) -> String {
        let newline = if self.crlf { "\r\n" } else { "\n" };
        let mut text = self.lines.join(newline);
        if self.final_newline && !self.lines.is_empty() {
            text.push_str(newline);
        }
        text
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let text = self.text();
        match self.encoding {
            Encoding::Utf8 => text.into_bytes(),
            Encoding::Utf8Bom => [&[0xEF, 0xBB, 0xBF][..], text.as_bytes()].concat(),
            Encoding::Utf16Le => [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(|u| u.to_le_bytes())).collect(),
            Encoding::Latin1 if text.chars().all(|c| (c as u32) < 0x100) => text.chars().map(|c| c as u8).collect(),
            Encoding::Latin1 => text.into_bytes(),
        }
    }

    /// Whether anything but blank lines is left.
    pub fn has_content(&self) -> bool {
        self.lines.iter().any(|l| !l.trim().is_empty())
    }

    /// (line index of the key, offset of its `=`) in the first section of that name that has it.
    fn find(&self, section: &str, key: &str) -> Option<(usize, usize)> {
        let mut inside = false;
        for (i, line) in self.lines.iter().enumerate() {
            if let Some(name) = section_of(line) {
                inside = name.eq_ignore_ascii_case(section);
            } else if inside {
                if let Some((k, eq)) = key_of(line) {
                    if k.eq_ignore_ascii_case(key) {
                        return Some((i, eq));
                    }
                }
            }
        }
        None
    }

    pub fn get(&self, section: &str, key: &str) -> Option<&str> {
        self.find(section, key).map(|(i, eq)| self.lines[i][eq + 1..].trim())
    }

    fn uses_spaces(&self) -> bool {
        match self.lines.iter().find_map(|l| key_of(l).map(|(_, eq)| (l, eq))) {
            Some((line, eq)) => line[..eq].ends_with(char::is_whitespace),
            None => self.spaced,
        }
    }

    pub fn set(&mut self, section: &str, key: &str, value: &str) {
        if let Some((i, eq)) = self.find(section, key) {
            let line = &self.lines[i];
            let after = &line[eq + 1..];
            let gap = after.len() - after.trim_start().len();
            let gap = if gap == 0 && line[..eq].ends_with(char::is_whitespace) && !value.is_empty() { " " } else { &after[..gap] };
            self.lines[i] = format!("{}{gap}{value}", &line[..=eq]);
            return;
        }
        let new_line = if self.uses_spaces() { format!("{key} = {value}") } else { format!("{key}={value}") };
        let start = self.lines.iter().position(|l| section_of(l).is_some_and(|n| n.eq_ignore_ascii_case(section)));
        match start {
            Some(start) => {
                let end = self.lines[start + 1..].iter().position(|l| section_of(l).is_some()).map_or(self.lines.len(), |n| start + 1 + n);
                let mut at = end;
                while at > start + 1 && self.lines[at - 1].trim().is_empty() {
                    at -= 1;
                }
                self.lines.insert(at, new_line);
            }
            None => {
                self.lines.push(format!("[{section}]"));
                self.lines.push(new_line);
            }
        }
    }

    /// Takes out every section of that name with all its lines. Whether there was one.
    pub fn remove_section(&mut self, section: &str) -> bool {
        let mut removing = false;
        let before = self.lines.len();
        self.lines.retain(|line| {
            if let Some(name) = section_of(line) {
                removing = name.eq_ignore_ascii_case(section);
            }
            !removing
        });
        self.lines.len() != before
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENGINE: &str = "# NESRecomp cycle-backend settings\r\n[Display]\r\nWindowScale = 3\r\nFullscreen = 0\r\nHdPackDir = \r\n[Audio]\r\nEnabled = 1\r\nVolume = 100\r\n\r\n[Keyboard.Player1]\r\na = Z\r\nselect = \\\r\n";

    #[test]
    fn unchanged_file_comes_back_byte_for_byte() {
        for text in [ENGINE, "a=1\nb=2", "[S]\nk=v\n\n\n", "", "\r\n", "; only a comment"] {
            assert_eq!(Ini::parse(text, true).text(), text);
        }
        let utf16: Vec<u8> = [0xFF, 0xFE].into_iter().chain("[Settings]\r\nScreen=wide\r\n".encode_utf16().flat_map(|u| u.to_le_bytes())).collect();
        assert_eq!(Ini::from_bytes(&utf16, false).to_bytes(), utf16);
        let ansi = b"[Netplay]\r\nName=Jos\xe9\r\n".to_vec();
        let ini = Ini::from_bytes(&ansi, false);
        assert_eq!(ini.get("netplay", "name"), Some("José"));
        assert_eq!(ini.to_bytes(), ansi);
    }

    #[test]
    fn reads_like_the_engine_and_the_profile_api() {
        let ini = Ini::parse(ENGINE, true);
        assert_eq!(ini.get("display", "FULLSCREEN"), Some("0"));
        assert_eq!(ini.get("Display", "HdPackDir"), Some(""));
        assert_eq!(ini.get("Keyboard.Player1", "select"), Some("\\"));
        assert_eq!(ini.get("Audio", "WindowScale"), None);
        assert_eq!(ini.get("Nowhere", "a"), None);
        let ini = Ini::parse("; k=1\n# k=2\n[ S ]\n  k  =  spaced value  \n[T]\nk==\n", true);
        assert_eq!(ini.get("s", "K"), Some("spaced value"));
        assert_eq!(ini.get("T", "k"), Some("="));
    }

    #[test]
    fn set_changes_only_that_line_and_keeps_its_spacing() {
        let mut ini = Ini::parse(ENGINE, true);
        ini.set("display", "fullscreen", "1");
        ini.set("Display", "HdPackDir", "packs");
        ini.set("Keyboard.Player1", "A", "Left Shift");
        let expected = ENGINE.replace("Fullscreen = 0", "Fullscreen = 1").replace("HdPackDir = ", "HdPackDir = packs").replace("a = Z", "a = Left Shift");
        assert_eq!(ini.text(), expected);
        let mut ini = Ini::parse("[Settings]\r\nScreen=wide\r\n", false);
        ini.set("Settings", "Screen", "4:3");
        assert_eq!(ini.text(), "[Settings]\r\nScreen=4:3\r\n");
    }

    #[test]
    fn a_missing_key_goes_at_the_end_of_its_section() {
        let mut ini = Ini::parse(ENGINE, true);
        ini.set("Display", "IntegerScale", "0");
        ini.set("Audio", "Synthesis", "legacy");
        let expected = ENGINE
            .replace("HdPackDir = \r\n", "HdPackDir = \r\nIntegerScale = 0\r\n")
            .replace("Volume = 100\r\n\r\n", "Volume = 100\r\nSynthesis = legacy\r\n\r\n");
        assert_eq!(ini.text(), expected);
        let mut ini = Ini::parse("[S]\nk=v\n", false);
        ini.set("S", "x", "1");
        assert_eq!(ini.text(), "[S]\nk=v\nx=1\n");
    }

    #[test]
    fn a_missing_section_goes_at_the_end() {
        let mut ini = Ini::parse(ENGINE, true);
        ini.set("Gamepad.Player2", "start", "start");
        assert_eq!(ini.text(), format!("{ENGINE}[Gamepad.Player2]\r\nstart = start\r\n"));
        let mut ini = Ini::new(false);
        ini.set("Netplay", "Name", "Player");
        ini.set("Netplay", "Delay", "2");
        assert_eq!(ini.text(), "[Netplay]\r\nName=Player\r\nDelay=2\r\n");
        let mut ini = Ini::parse("[A]\nk=1", false);
        ini.set("B", "k", "2");
        assert_eq!(ini.text(), "[A]\nk=1\n[B]\nk=2");
    }

    #[test]
    fn remove_section_keeps_the_others() {
        let mut ini = Ini::parse("[Settings]\r\nScreen=wide\r\nSmoothMotion=1\r\n[Netplay]\r\nName=Ann\r\n[settings]\r\nRemoveFlicker=0\r\n", false);
        assert!(ini.remove_section("SETTINGS"));
        assert_eq!(ini.text(), "[Netplay]\r\nName=Ann\r\n");
        assert!(!ini.remove_section("Settings"));
        assert!(ini.remove_section("Netplay"));
        assert!(!ini.has_content());
    }

    #[test]
    fn save_writes_the_same_encoding() {
        let dir = std::env::current_dir().unwrap().join("target").join("ini-test");
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("settings.ini");
        let utf16: Vec<u8> = [0xFF, 0xFE].into_iter().chain("[Settings]\r\nScreen=wide\r\n".encode_utf16().flat_map(|u| u.to_le_bytes())).collect();
        fs::write(&path, &utf16).unwrap();
        let mut ini = Ini::load(&path, false).unwrap();
        ini.set("Netplay", "Name", "Ünal");
        ini.save(&path).unwrap();
        let back = Ini::load(&path, false).unwrap();
        assert_eq!(back.get("Netplay", "Name"), Some("Ünal"));
        assert_eq!(&fs::read(&path).unwrap()[..2], &[0xFF, 0xFE]);
        assert!(Ini::load(&dir.join("missing.ini"), true).unwrap().text().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
