//! The settings the Classic launcher (src/settings.c) keeps, read and written the same way, plus [Netplay].
//!
//!   settings.ini   [Settings] Screen SmoothMotion RemoveSlowdown RemoveFlicker,
//!                  [Netplay] Name LobbyPort GamePort Mode Delay Team
//!   config.ini     the engine's: [Display] Fullscreen (+ the scaling keys before every launch), [Audio] Volume,
//!                  [Input] Player1Source Player2Source, [Keyboard.PlayerN] / [Gamepad.PlayerN] bindings
use crate::ini::Ini;
use serde::{Deserialize, Deserializer, Serialize};
use std::path::{Path, PathBuf};

pub const ACTIONS: [&str; 8] = ["up", "down", "left", "right", "a", "b", "start", "select"];
pub const KEYBOARD: [&str; 8] = ["Up", "Down", "Left", "Right", "Z", "X", "Return", "\\"];
pub const GAMEPAD: [&str; 8] = ["dpup", "dpdown", "dpleft", "dpright", "a", "x", "start", "back"];
/// The engine's own shortcuts (Escape back to the launcher, Tab, F3 overlay, F7, F8, F11 full screen, F12).
pub const RESERVED: [&str; 7] = ["Escape", "Tab", "F3", "F7", "F8", "F11", "F12"];
pub const PAD_NAMES: [&str; 25] = [
    "a", "b", "x", "y", "back", "guide", "start", "leftstick", "rightstick", "leftshoulder", "rightshoulder", "dpup", "dpdown",
    "dpleft", "dpright", "lefttrigger+", "righttrigger+", "leftx-", "leftx+", "lefty-", "lefty+", "rightx-", "rightx+",
    "righty-", "righty+",
];
pub const SCREENS: [&str; 4] = ["4:3", "wide", "21:9", "32:9"];
pub const DEFAULT_NAME: &str = "Player";
pub const NAME_MAX: usize = 16;
/// The game's teams, in its team-menu order (contract §6): 0 Nekketsu, 1 Shichifuku, 2 Shiguma, 3 Ipponzuri, 4 Hattori.
pub const TEAMS: u8 = nsr_lobby::TEAM_COUNT;
/// The pitches, in the pitch-select screen's cursor order.
pub const GROUNDS: u8 = nsr_lobby::GROUND_COUNT;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bindings {
    pub up: String,
    pub down: String,
    pub left: String,
    pub right: String,
    pub a: String,
    pub b: String,
    pub start: String,
    pub select: String,
}

impl Bindings {
    #[cfg(test)]
    fn from(values: [&str; 8]) -> Bindings {
        Bindings::owned(values.map(str::to_string))
    }
    fn owned(values: [String; 8]) -> Bindings {
        let [up, down, left, right, a, b, start, select] = values;
        Bindings { up, down, left, right, a, b, start, select }
    }
    fn read(host: &Ini, player: usize, device: Device) -> Bindings {
        Bindings::owned(std::array::from_fn(|i| bound(host, player, device, i)))
    }
    fn slots(&mut self) -> [&mut String; 8] {
        [&mut self.up, &mut self.down, &mut self.left, &mut self.right, &mut self.a, &mut self.b, &mut self.start, &mut self.select]
    }
    pub fn get(&self, i: usize) -> &str {
        [&self.up, &self.down, &self.left, &self.right, &self.a, &self.b, &self.start, &self.select][i]
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerControls {
    pub source: String,
    pub keyboard: Bindings,
    pub gamepad: Bindings,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetSettings {
    pub name: String,
    #[serde(deserialize_with = "number")]
    pub lobby_port: u16,
    #[serde(deserialize_with = "number")]
    pub game_port: u16,
    pub mode: String,
    #[serde(deserialize_with = "number")]
    pub delay: u8,
    /// The player's favourite team (0..TEAMS). A page that does not send it keeps the one saved.
    #[serde(default = "no_team", deserialize_with = "number")]
    pub team: u8,
}

fn no_team() -> u8 {
    u8::MAX
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub screen: String,
    pub fullscreen: bool,
    pub smooth_motion: bool,
    pub remove_slowdown: bool,
    pub remove_flicker: bool,
    #[serde(deserialize_with = "number")]
    pub volume: u8,
    pub controls: [PlayerControls; 2],
    pub netplay: NetSettings,
}

/// A number from the page: whole or not, even as text; out of range saturates (normalize() clamps it then).
fn number<'de, D: Deserializer<'de>, T: TryFrom<i64> + Bounded>(d: D) -> Result<T, D::Error> {
    let v = serde_json::Value::deserialize(d)?;
    let n = match &v {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
    .filter(|f| f.is_finite())
    .ok_or_else(|| serde::de::Error::custom(format!("not a number: {v}")))?;
    let n = n.round().clamp(-1e12, 1e12) as i64;
    Ok(T::try_from(n).unwrap_or(if n < 0 { T::MIN } else { T::MAX }))
}

trait Bounded {
    const MIN: Self;
    const MAX: Self;
}
impl Bounded for u8 {
    const MIN: u8 = 0;
    const MAX: u8 = u8::MAX;
}
impl Bounded for u16 {
    const MIN: u16 = 0;
    const MAX: u16 = u16::MAX;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Device {
    Keyboard,
    Gamepad,
}

impl Device {
    pub fn parse(s: &str) -> Option<Device> {
        match s {
            "keyboard" => Some(Device::Keyboard),
            "gamepad" => Some(Device::Gamepad),
            _ => None,
        }
    }
}

fn part(player: usize, device: Device) -> &'static str {
    match (device, player) {
        (Device::Keyboard, 0) => "Keyboard.Player1",
        (Device::Keyboard, _) => "Keyboard.Player2",
        (Device::Gamepad, 0) => "Gamepad.Player1",
        (Device::Gamepad, _) => "Gamepad.Player2",
    }
}

fn source_key(player: usize) -> &'static str {
    if player == 0 { "Player1Source" } else { "Player2Source" }
}

fn usual_binding(player: usize, device: Device, i: usize) -> &'static str {
    match device {
        Device::Gamepad => GAMEPAD[i],
        Device::Keyboard if player == 0 => KEYBOARD[i],
        Device::Keyboard => "None",
    }
}

fn usual_source(player: usize) -> &'static str {
    if player == 0 { "1" } else { "2" }
}

/// What the Classic launcher shows for (player, device, action): the file's value, else the usual one.
pub fn bound(host: &Ini, player: usize, device: Device, i: usize) -> String {
    host.get(part(player, device), ACTIONS[i]).unwrap_or(usual_binding(player, device, i)).to_string()
}

pub fn is_none(v: &str) -> bool {
    v.eq_ignore_ascii_case("none")
}

pub fn is_reserved(v: &str) -> bool {
    RESERVED.iter().any(|r| r.eq_ignore_ascii_case(v.trim()))
}

fn valid_source(player: usize, v: &str) -> bool {
    if player == 0 { matches!(v, "1" | "2") } else { matches!(v, "0" | "1" | "2") }
}

/// The leading integer, as C's atoi reads it.
fn atoi(v: &str) -> Option<i64> {
    let t = v.trim();
    let digits = t.strip_prefix(['+', '-']).unwrap_or(t);
    let n = digits.bytes().take_while(u8::is_ascii_digit).count();
    if n == 0 {
        return None;
    }
    let value: i64 = digits[..n.min(12)].parse().ok()?;
    Some(if t.starts_with('-') { -value } else { value })
}

/// A name for the lobby: one line, no control characters, at most 16 characters.
pub fn clean_name(v: &str) -> String {
    let one: String = v.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    one.trim().chars().take(NAME_MAX).collect::<String>().trim().to_string()
}

/// A binding value fit for an INI line.
fn clean_value(v: &str) -> String {
    v.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(40).collect()
}

pub fn read(own: &Ini, host: &Ini) -> Settings {
    let flag = |key: &str, usual: &str| own.get("Settings", key).unwrap_or(usual).starts_with('1');
    let screen = own.get("Settings", "Screen").unwrap_or("4:3");
    let net_port = |key: &str, usual: u16, max: i64| {
        own.get("Netplay", key).and_then(atoi).filter(|p| (1..=max).contains(p)).map_or(usual, |p| p as u16)
    };
    let controls = [0, 1].map(|p| PlayerControls {
        source: host.get("Input", source_key(p)).filter(|v| valid_source(p, v)).unwrap_or(usual_source(p)).to_string(),
        keyboard: Bindings::read(host, p, Device::Keyboard),
        gamepad: Bindings::read(host, p, Device::Gamepad),
    });
    let name = clean_name(own.get("Netplay", "Name").unwrap_or(DEFAULT_NAME));
    let mode = own.get("Netplay", "Mode").unwrap_or("rollback").to_ascii_lowercase();
    Settings {
        screen: if SCREENS.contains(&screen) { screen.to_string() } else { "4:3".to_string() },
        fullscreen: host.get("Display", "Fullscreen").and_then(atoi).is_some_and(|v| v != 0),
        smooth_motion: flag("SmoothMotion", "0"),
        remove_slowdown: flag("RemoveSlowdown", "1"),
        remove_flicker: flag("RemoveFlicker", "1"),
        volume: host.get("Audio", "Volume").map_or(100, |v| atoi(v).unwrap_or(0)).clamp(0, 100) as u8,
        controls,
        netplay: NetSettings {
            name: if name.is_empty() { DEFAULT_NAME.to_string() } else { name },
            lobby_port: net_port("LobbyPort", nsr_lobby::DEFAULT_LOBBY_PORT, 65535),
            game_port: net_port("GamePort", nsr_lobby::DEFAULT_GAME_PORT, 65534),
            mode: if mode == "delay" { mode } else { "rollback".to_string() },
            delay: own.get("Netplay", "Delay").and_then(atoi).map_or(2, |d| d.clamp(0, 10) as u8),
            team: own.get("Netplay", "Team").and_then(atoi).filter(|t| (0..i64::from(TEAMS)).contains(t)).map_or(0, |t| t as u8),
        },
    }
}

/// `new` as it can be written: anything that is not a valid value keeps the old one.
pub fn normalize(new: &Settings, old: &Settings) -> Settings {
    let mut s = new.clone();
    if !SCREENS.contains(&s.screen.as_str()) {
        s.screen = old.screen.clone();
    }
    s.volume = s.volume.min(100);
    for p in 0..2 {
        let c = &mut s.controls[p];
        c.source = c.source.trim().to_string();
        if !valid_source(p, &c.source) {
            c.source = old.controls[p].source.clone();
        }
        for (i, v) in c.keyboard.slots().into_iter().enumerate() {
            let clean = clean_value(v);
            *v = if clean.is_empty() || is_none(&clean) {
                "None".to_string()
            } else if is_reserved(&clean) {
                old.controls[p].keyboard.get(i).to_string()
            } else {
                clean
            };
        }
        for (i, v) in c.gamepad.slots().into_iter().enumerate() {
            let clean = clean_value(v).to_ascii_lowercase();
            *v = if clean.is_empty() || is_none(&clean) {
                "none".to_string()
            } else if PAD_NAMES.contains(&clean.as_str()) {
                clean
            } else {
                old.controls[p].gamepad.get(i).to_string()
            };
        }
    }
    let n = &mut s.netplay;
    n.name = clean_name(&n.name);
    if n.name.is_empty() {
        n.name = old.netplay.name.clone();
    }
    if n.lobby_port == 0 {
        n.lobby_port = old.netplay.lobby_port;
    }
    if n.game_port == 0 || n.game_port == u16::MAX {
        n.game_port = old.netplay.game_port;
    }
    n.mode = n.mode.trim().to_ascii_lowercase();
    if n.mode != "rollback" && n.mode != "delay" {
        n.mode = old.netplay.mode.clone();
    }
    n.delay = n.delay.min(10);
    if n.team >= TEAMS {
        n.team = old.netplay.team;
    }
    s
}

fn bit(b: bool) -> &'static str {
    if b { "1" } else { "0" }
}

/// Writes what differs between `old` (as read) and `new` (normalized), key by key.
pub fn write(own: &mut Ini, host: &mut Ini, old: &Settings, new: &Settings) {
    let mut own_set = |key: &str, a: &str, b: &str| {
        if a != b {
            own.set("Settings", key, b)
        }
    };
    own_set("Screen", &old.screen, &new.screen);
    own_set("SmoothMotion", bit(old.smooth_motion), bit(new.smooth_motion));
    own_set("RemoveSlowdown", bit(old.remove_slowdown), bit(new.remove_slowdown));
    own_set("RemoveFlicker", bit(old.remove_flicker), bit(new.remove_flicker));
    let (a, b) = (&old.netplay, &new.netplay);
    let mut net_set = |key: &str, x: String, y: String| {
        if x != y {
            own.set("Netplay", key, &y)
        }
    };
    net_set("Name", a.name.clone(), b.name.clone());
    net_set("LobbyPort", a.lobby_port.to_string(), b.lobby_port.to_string());
    net_set("GamePort", a.game_port.to_string(), b.game_port.to_string());
    net_set("Mode", a.mode.clone(), b.mode.clone());
    net_set("Delay", a.delay.to_string(), b.delay.to_string());
    net_set("Team", a.team.to_string(), b.team.to_string());
    if old.fullscreen != new.fullscreen {
        host.set("Display", "Fullscreen", bit(new.fullscreen));
    }
    if old.volume != new.volume {
        host.set("Audio", "Volume", &new.volume.to_string());
    }
    for p in 0..2 {
        let (a, b) = (&old.controls[p], &new.controls[p]);
        if a.source != b.source {
            host.set("Input", source_key(p), &b.source);
        }
        for (i, action) in ACTIONS.iter().enumerate() {
            if a.keyboard.get(i) != b.keyboard.get(i) {
                host.set(part(p, Device::Keyboard), action, b.keyboard.get(i));
            }
            if a.gamepad.get(i) != b.gamepad.get(i) {
                host.set(part(p, Device::Gamepad), action, b.gamepad.get(i));
            }
        }
    }
}

/// Classic `give()`: whatever action had `value` gets the old value of (player, device, action) - on the keyboard
/// any action of either player, on gamepads only this player's. Reserved keys are refused.
pub fn give(host: &mut Ini, player: usize, device: Device, action: usize, value: &str) -> Result<(), String> {
    let value = clean_value(value);
    if value.is_empty() || is_none(&value) {
        host.set(part(player, device), ACTIONS[action], if device == Device::Keyboard { "None" } else { "none" });
        return Ok(());
    }
    let value = match device {
        Device::Keyboard if is_reserved(&value) => {
            return Err(format!("{value} is one of the game's own keys (Escape, Tab, F3, F7, F8, F11 and F12). Choose another key."))
        }
        Device::Keyboard => value,
        Device::Gamepad => {
            let v = value.to_ascii_lowercase();
            if !PAD_NAMES.contains(&v.as_str()) {
                return Err(format!("\"{value}\" is not a gamepad button the game knows."));
            }
            v
        }
    };
    let was = bound(host, player, device, action);
    for w in 0..2 {
        for (k, key) in ACTIONS.iter().enumerate() {
            if (device == Device::Keyboard || w == player) && bound(host, w, device, k).eq_ignore_ascii_case(&value) {
                host.set(part(w, device), key, &was);
            }
        }
    }
    host.set(part(player, device), ACTIONS[action], &value);
    Ok(())
}

/// Classic `usual()`: everything as on the first day; [Netplay] stays.
pub fn reset(own: &mut Ini, host: &mut Ini) {
    own.remove_section("Settings");
    host.set("Display", "Fullscreen", "0");
    host.set("Audio", "Volume", "100");
    host.set("Input", "Player1Source", "1");
    host.set("Input", "Player2Source", "2");
    for k in 0..4 {
        let (player, device) = (k & 1, if k > 1 { Device::Gamepad } else { Device::Keyboard });
        for (i, action) in ACTIONS.iter().enumerate() {
            host.set(part(player, device), action, usual_binding(player, device, i));
        }
    }
}

/// Classic `scaling()`, before every launch: whole pixels are kept sharp at any size.
pub fn scaling(host: &mut Ini, screen: &str) {
    let four = screen == "4:3";
    host.set("Display", "IntegerScale", "0");
    host.set("Display", "SharpFilter", if four { "0" } else { "1" });
    host.set("Display", "LinearFilter", if four { "1" } else { "0" });
}

/// The two files on disk. Every change is read, edited and written under one lock (the caller's).
pub struct Files {
    pub own: PathBuf,
    pub host: PathBuf,
}

impl Files {
    pub fn new(root: &Path, host: PathBuf) -> Files {
        Files { own: root.join("settings.ini"), host }
    }

    fn open(&self) -> Result<(Ini, Ini), String> {
        let own = Ini::load(&self.own, false).map_err(|e| format!("{}: {e}", self.own.display()))?;
        let host = Ini::load(&self.host, true).map_err(|e| format!("{}: {e}", self.host.display()))?;
        Ok((own, host))
    }

    fn store(&self, own: Option<&Ini>, host: Option<&Ini>) -> Result<(), String> {
        let fail = |path: &Path, e: std::io::Error| {
            format!("{} cannot be written ({e}). Move the Nekketsu Soccer Recomp folder, for example to the desktop.", path.display())
        };
        if let Some(own) = own {
            if own.has_content() {
                own.save(&self.own).map_err(|e| fail(&self.own, e))?;
            } else if self.own.exists() {
                std::fs::remove_file(&self.own).map_err(|e| fail(&self.own, e))?;
            }
        }
        // Without the engine's folder there is no config.ini to keep (the engine is missing).
        if let Some(host) = host.filter(|_| self.host.parent().is_some_and(Path::is_dir)) {
            host.save(&self.host).map_err(|e| fail(&self.host, e))?;
        }
        Ok(())
    }

    pub fn load(&self) -> Settings {
        match self.open() {
            Ok((own, host)) => read(&own, &host),
            Err(_) => read(&Ini::new(false), &Ini::new(true)),
        }
    }

    pub fn save(&self, new: &Settings) -> Result<Settings, String> {
        let (mut own, mut host) = self.open()?;
        let old = read(&own, &host);
        let new = normalize(new, &old);
        let (own_before, host_before) = (own.text(), host.text());
        write(&mut own, &mut host, &old, &new);
        self.store((own.text() != own_before).then_some(&own), (host.text() != host_before).then_some(&host))?;
        Ok(read(&own, &host))
    }

    pub fn reset(&self) -> Result<Settings, String> {
        let (mut own, mut host) = self.open()?;
        reset(&mut own, &mut host);
        self.store(Some(&own), Some(&host))?;
        Ok(read(&own, &host))
    }

    pub fn bind(&self, player: usize, device: Device, action: usize, value: &str) -> Result<Settings, String> {
        let (own, mut host) = self.open()?;
        give(&mut host, player, device, action, value)?;
        self.store(None, Some(&host))?;
        Ok(read(&own, &host))
    }

    pub fn scaling(&self, screen: &str) -> Result<(), String> {
        let (_, mut host) = self.open()?;
        let before = host.text();
        scaling(&mut host, screen);
        if host.text() != before {
            self.store(None, Some(&host))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files() -> (Ini, Ini) {
        (Ini::new(false), Ini::new(true))
    }

    #[test]
    fn defaults_when_nothing_is_written() {
        let (own, host) = files();
        let s = read(&own, &host);
        assert_eq!(s.screen, "4:3");
        assert!(!s.fullscreen && !s.smooth_motion && s.remove_slowdown && s.remove_flicker);
        assert_eq!(s.volume, 100);
        assert_eq!((s.controls[0].source.as_str(), s.controls[1].source.as_str()), ("1", "2"));
        assert_eq!(s.controls[0].keyboard, Bindings::from(KEYBOARD));
        assert_eq!(s.controls[1].keyboard, Bindings::from(["None"; 8]));
        assert_eq!(s.controls[1].gamepad, Bindings::from(GAMEPAD));
        assert_eq!(s.netplay, NetSettings { name: "Player".into(), lobby_port: 47778, game_port: 47779, mode: "rollback".into(), delay: 2, team: 0 });
    }

    #[test]
    fn reads_what_the_classic_launcher_and_the_engine_wrote() {
        let own = Ini::parse("[Settings]\r\nScreen=wide\r\nSmoothMotion=1\r\nRemoveSlowdown=0\r\n[Netplay]\r\nName=  Ann \r\nDelay=99\r\nMode=DELAY\r\nGamePort=65535\r\n", false);
        let host = Ini::parse("[Display]\nFullscreen = 2\n[Audio]\nVolume = 55\n[Input]\nPlayer2Source = 0\n[Keyboard.Player2]\nup = I\n", true);
        let s = read(&own, &host);
        assert_eq!((s.screen.as_str(), s.fullscreen, s.smooth_motion, s.remove_slowdown, s.volume), ("wide", true, true, false, 55));
        assert_eq!(s.controls[1].source, "0");
        assert_eq!(s.controls[1].keyboard.up, "I");
        assert_eq!((s.netplay.name.as_str(), s.netplay.delay, s.netplay.mode.as_str(), s.netplay.game_port), ("Ann", 10, "delay", 47779));
    }

    #[test]
    fn keyboard_swap_reaches_the_other_player() {
        let (_, mut host) = files();
        // Player 2 takes Z (player 1's Pass): player 1's Pass gets player 2's old Up, None.
        give(&mut host, 1, Device::Keyboard, 0, "z").unwrap();
        let s = read(&Ini::new(false), &host);
        assert_eq!(s.controls[1].keyboard.up, "z");
        assert_eq!(s.controls[0].keyboard.a, "None");
        // Player 1 gives Down to Up: Up and Down are exchanged.
        give(&mut host, 0, Device::Keyboard, 0, "Down").unwrap();
        let s = read(&Ini::new(false), &host);
        assert_eq!((s.controls[0].keyboard.up.as_str(), s.controls[0].keyboard.down.as_str()), ("Down", "Up"));
    }

    #[test]
    fn gamepad_swap_stays_with_the_player() {
        let (_, mut host) = files();
        give(&mut host, 0, Device::Gamepad, 4, "X").unwrap(); // Pass takes Shoot's x
        let s = read(&Ini::new(false), &host);
        assert_eq!((s.controls[0].gamepad.a.as_str(), s.controls[0].gamepad.b.as_str()), ("x", "a"));
        assert_eq!(s.controls[1].gamepad, Bindings::from(GAMEPAD));
        assert!(give(&mut host, 0, Device::Gamepad, 4, "trigger").is_err());
    }

    #[test]
    fn reserved_keys_are_refused_and_none_unbinds() {
        let (_, mut host) = files();
        for key in ["Escape", "tab", "F11", " f3 "] {
            assert!(give(&mut host, 0, Device::Keyboard, 0, key).is_err(), "{key}");
        }
        assert_eq!(host.text(), "");
        give(&mut host, 0, Device::Keyboard, 6, "None").unwrap();
        let s = read(&Ini::new(false), &host);
        assert_eq!(s.controls[0].keyboard.start, "None");
        assert_eq!(s.controls[1].keyboard, Bindings::from(["None"; 8]));
    }

    #[test]
    fn save_normalizes_and_writes_only_what_changed() {
        let (mut own, mut host) = (Ini::new(false), Ini::parse("[Display]\r\nFullscreen = 2\r\nVSync = 1\r\n", true));
        let old = read(&own, &host);
        let mut new = old.clone();
        new.screen = "16:10".into();
        new.volume = 140;
        new.smooth_motion = true;
        new.controls[0].keyboard.a = "F12".into();
        new.controls[0].keyboard.b = "Left Shift".into();
        new.controls[1].gamepad.start = "Banana".into();
        new.controls[1].source = "3".into();
        new.netplay.name = " A very long name that goes on\n".into();
        new.netplay.mode = "Delay".into();
        let new = normalize(&new, &old);
        assert_eq!((new.screen.as_str(), new.volume, new.controls[1].source.as_str()), ("4:3", 100, "2"));
        assert_eq!((new.controls[0].keyboard.a.as_str(), new.controls[1].gamepad.start.as_str()), ("Z", "start"));
        assert_eq!((new.netplay.name.as_str(), new.netplay.mode.as_str()), ("A very long name", "delay"));
        write(&mut own, &mut host, &old, &new);
        assert_eq!(own.text(), "[Settings]\r\nSmoothMotion=1\r\n[Netplay]\r\nName=A very long name\r\nMode=delay\r\n");
        assert_eq!(host.text(), "[Display]\r\nFullscreen = 2\r\nVSync = 1\r\n[Keyboard.Player1]\r\nb = Left Shift\r\n");
        assert_eq!(read(&own, &host), new);
    }

    #[test]
    fn reset_is_the_first_day_but_keeps_netplay() {
        let mut own = Ini::parse("[Settings]\r\nScreen=wide\r\n[Netplay]\r\nName=Ann\r\n", false);
        let mut host = Ini::parse("[Display]\r\nFullscreen = 1\r\nVSync = 0\r\n[Keyboard.Player2]\r\nup = I\r\n", true);
        reset(&mut own, &mut host);
        let s = read(&own, &host);
        assert_eq!(own.text(), "[Netplay]\r\nName=Ann\r\n");
        assert_eq!(host.get("Display", "VSync"), Some("0"));
        let mut usual = read(&Ini::new(false), &Ini::new(true));
        usual.netplay.name = "Ann".into();
        assert_eq!(s, usual);
    }

    #[test]
    fn scaling_follows_the_screen() {
        let mut host = Ini::new(true);
        scaling(&mut host, "4:3");
        assert_eq!(host.text(), "[Display]\r\nIntegerScale = 0\r\nSharpFilter = 0\r\nLinearFilter = 1\r\n");
        scaling(&mut host, "wide");
        assert_eq!((host.get("Display", "SharpFilter"), host.get("Display", "LinearFilter")), (Some("1"), Some("0")));
    }

    #[test]
    fn numbers_from_the_page_are_lenient() {
        let mut v = serde_json::to_value(read(&Ini::new(false), &Ini::new(true))).unwrap();
        v["volume"] = serde_json::json!(55.4);
        v["netplay"]["delay"] = serde_json::json!("3");
        v["netplay"]["gamePort"] = serde_json::json!(70000);
        let s: Settings = serde_json::from_value(v).unwrap();
        assert_eq!((s.volume, s.netplay.delay, s.netplay.game_port), (55, 3, 65535));
    }

    #[test]
    fn the_favourite_team_is_kept_in_netplay() {
        let (mut own, mut host) = (Ini::parse("[Netplay]\r\nTeam=3\r\n", false), Ini::new(true));
        let old = read(&own, &host);
        assert_eq!(old.netplay.team, 3);
        assert_eq!(read(&Ini::parse("[Netplay]\r\nTeam=5\r\n", false), &host).netplay.team, 0, "out of range: the usual one");
        // A page that sends no team, or one the game does not have, keeps the saved one.
        let mut v = serde_json::to_value(&old).unwrap();
        v["netplay"].as_object_mut().unwrap().remove("team");
        let missing: Settings = serde_json::from_value(v).unwrap();
        let mut bad = old.clone();
        bad.netplay.team = 7;
        assert_eq!(normalize(&missing, &old).netplay.team, 3);
        assert_eq!(normalize(&bad, &old).netplay.team, 3);
        let mut new = old.clone();
        new.netplay.team = 4;
        write(&mut own, &mut host, &old, &normalize(&new, &old));
        assert_eq!(own.text(), "[Netplay]\r\nTeam=4\r\n");
    }
}
