//! The engine: which one (packaged or the build's), its build id, its command lines and what its log says at the end.
use crate::settings::Settings;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

pub const PLACE: &str = r"game\place.state";
/// The engine sets it when Escape is pressed in the game: back to the launcher (src/game.c).
pub const BACK_EVENT: &str = r"Local\Nekketsu Soccer Recomp settings";
pub const DID_NOT_START: &str = "The game did not start. Make sure you extracted the whole folder.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Packaged,
    Build,
    Missing,
}

#[derive(Clone, Debug)]
pub struct Engine {
    pub kind: Kind,
    pub exe: PathBuf,
    /// Where config.ini, SDL2.dll and intro.png sit.
    pub dir: PathBuf,
    /// The opening picture, relative to the root as the Classic launcher passes it.
    pub intro: &'static str,
}

impl Engine {
    /// engine\NekketsuSoccer.exe if it is there, else the build's nes_game.exe beside the launcher.
    pub fn detect(root: &Path) -> Engine {
        let packaged = root.join("engine").join("NekketsuSoccer.exe");
        let build = root.join("nes_game.exe");
        if packaged.is_file() {
            Engine { kind: Kind::Packaged, exe: packaged, dir: root.join("engine"), intro: r"engine\intro.png" }
        } else if build.is_file() {
            Engine { kind: Kind::Build, exe: build, dir: root.to_path_buf(), intro: "intro.png" }
        } else {
            Engine { kind: Kind::Missing, exe: packaged, dir: root.join("engine"), intro: r"engine\intro.png" }
        }
    }

    pub fn config(&self) -> PathBuf {
        self.dir.join("config.ini")
    }

    pub fn kind_name(&self) -> &'static str {
        match self.kind {
            Kind::Packaged => "packaged",
            Kind::Build => "build",
            Kind::Missing => "missing",
        }
    }
}

/// The first 12 hex digits of the SHA-256 of the executable: peers of a match must run the same bytes.
pub fn build_id(exe: &Path) -> io::Result<String> {
    let digest = Sha256::digest(std::fs::read(exe)?);
    Ok(digest.iter().take(6).map(|b| format!("{b:02x}")).collect())
}

fn view(s: &Settings) -> [&str; 2] {
    [s.screen.as_str(), if s.smooth_motion { "smooth" } else { "steps" }]
}

fn sprites(s: &Settings) -> &'static str {
    if s.remove_flicker { "all" } else { "console" }
}

fn pace(steady: bool) -> &'static str {
    if steady { "steady" } else { "console" }
}

/// Exactly the Classic launcher's line (settings.c `play()`), after the executable.
pub fn offline_args(s: &Settings, go_on: bool, intro: Option<&str>) -> Vec<String> {
    let [screen, motion] = view(s);
    let mut args: Vec<String> = ["game\\cartridge.nes", "--view", screen, "--motion", motion, "--pace", pace(s.remove_slowdown), "--sprites", sprites(s), "--place", PLACE]
        .map(str::to_string)
        .into();
    if go_on {
        args.push("--go-on".into());
    }
    if let Some(intro) = intro {
        args.extend(["--intro".to_string(), intro.to_string()]);
    }
    args
}

/// One seated player of a lobby match: the player's own picture; the room's pace and match (`--match home,away,ground`:
/// the engine goes straight to that kick-off and ends the session at full time); no place, no intro.
pub fn online_args(s: &Settings, cartridge: &str, rules: &nsr_lobby::Rules) -> Vec<String> {
    let [screen, motion] = view(s);
    let mut matchup = format!("{},{},{}", rules.home_team, rules.away_team, rules.ground);
    if rules.home_plan != nsr_lobby::DEFAULT_PLAN || rules.away_plan != nsr_lobby::DEFAULT_PLAN {
        matchup.push_str(&format!(":{}:{}", rules.home_plan, rules.away_plan));
    }
    [cartridge, "--view", screen, "--motion", motion, "--sprites", sprites(s), "--pace", pace(rules.remove_slowdown), "--match", &matchup]
        .map(str::to_string)
        .into()
}

/// Starts the engine without a console window; with `log`, its stdout and stderr go there. Netplay variables of
/// this process's own environment are not passed on: an engine gets exactly `env` (and no replay recording).
pub fn start(exe: &Path, args: &[String], cwd: &Path, env: &[(String, String)], log: Option<&Path>) -> io::Result<Child> {
    let mut cmd = Command::new(exe);
    cmd.args(args).current_dir(cwd).creation_flags(crate::win::CREATE_NO_WINDOW);
    for (key, _) in std::env::vars_os() {
        if key.to_str().is_some_and(|k| ["NES_NET", "NES_RB_", "RNET_"].iter().any(|p| k.to_ascii_uppercase().starts_with(p))) {
            cmd.env_remove(key);
        }
    }
    cmd.env("NESRECOMP_REPLAY_RECORD", "0");
    for (k, v) in env {
        cmd.env(k, v);
    }
    if let Some(log) = log {
        let file = File::create(log)?;
        cmd.stdin(Stdio::null()).stdout(file.try_clone()?).stderr(file);
    }
    let child = cmd.spawn()?;
    crate::win::allow_set_foreground(child.id());
    Ok(child)
}

/// Only accept a score from our own successfully completed engine, never from room chat.
pub fn final_score(code: i32, log: &str) -> Option<[u8; 2]> {
    if code != 0 || !log.contains("nsr: full time;") {
        return None;
    }
    let line = log.lines().rev().find_map(|s| s.strip_prefix("nsr: final score "))?;
    let (home, away) = line.split_once('-')?;
    let score = [home.parse().ok()?, away.parse().ok()?];
    score.iter().all(|&n| n <= 99).then_some(score)
}

/// A short word for the room on how a match ended, from the engine's exit code and log (src/online.c). At full time
/// both peers log "nsr: full time" and say the same, so the room shows it once; when a player leaves (Escape or the
/// window closed) both drain and exit 0, and only the leaver's log says "nsr: leaving the match".
pub fn outcome(code: i32, log: &str) -> String {
    let has = |s: &str| log.contains(s);
    let text = if code == 0 && has("nsr: full time") {
        "full time"
    } else if has("peer gone (BYE") {
        "the other player left the match"
    } else if has("peer gone") {
        "connection lost"
    } else if has("peers not connected after") {
        "the other player never connected"
    } else if has("BOOT DIGEST MISMATCH") || has("MOD SETS DIFFER") || has("MOD SET NOT AGREED") || has("match refused") {
        "the games did not match"
    } else if has("start refused") || has("did not reach the kick-off") {
        "the match could not start"
    } else if code != 0 && !has("nes_netplay") {
        "the game did not start"
    } else if code != 0 {
        "the game stopped"
    } else if has("nsr: leaving the match") {
        "you left the match"
    } else if has("match tick limit") {
        "the test's tick limit"
    } else if has("RB quiesced") {
        "the other player left the match"
    } else {
        // Out before the match began (Escape while connecting), or a second Escape that quits at once.
        "you left the match"
    };
    text.to_string()
}

/// The `master=` digest of the last `NET_TICK_DIGEST tick=N` line: the state this peer confirmed after tick N.
pub fn tick_digest(log: &str, tick: u32) -> Option<String> {
    let tag = format!("NET_TICK_DIGEST tick={tick} ");
    log.lines()
        .rfind(|l| l.contains(&tag))
        .and_then(|l| l.split_whitespace().find_map(|w| w.strip_prefix("master=")))
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ini::Ini;

    #[test]
    fn command_lines() {
        let mut s = crate::settings::read(&Ini::new(false), &Ini::new(true));
        assert_eq!(
            offline_args(&s, false, Some(r"engine\intro.png")).join(" "),
            r"game\cartridge.nes --view 4:3 --motion steps --pace steady --sprites all --place game\place.state --intro engine\intro.png"
        );
        s.screen = "21:9".into();
        s.smooth_motion = true;
        s.remove_flicker = false;
        s.remove_slowdown = false;
        assert_eq!(
            offline_args(&s, true, None).join(" "),
            r"game\cartridge.nes --view 21:9 --motion smooth --pace console --sprites console --place game\place.state --go-on"
        );
        let rules = nsr_lobby::Rules { home_team: 2, away_team: 2, ground: 5, ..nsr_lobby::Rules::default() };
        assert_eq!(
            online_args(&s, r"game\cartridge.nes", &rules).join(" "),
            r"game\cartridge.nes --view 21:9 --motion smooth --sprites console --pace steady --match 2,2,5"
        );
    }

    #[test]
    fn outcomes_and_digests() {
        let scored = "nsr: final score 12-3\r\nnsr: full time; the match ends for both players\n";
        assert_eq!(final_score(0, scored), Some([12, 3]));
        assert_eq!(final_score(0, &scored.replace("12-3", "0-0")), Some([0, 0]));
        assert_eq!(final_score(0, &scored.replace("12-3", "100-1")), None);
        assert_eq!(final_score(0, "nsr: final score 2-1"), None);
        assert_eq!(final_score(1, scored), None);
        let drained = "nes_netplay: RB quiesced at sim=4000 after 16 ms (requested at sim=3990: peer request)";
        assert_eq!(outcome(0, &format!("nsr: full time; the match ends for both players\n{drained}")), "full time");
        assert_eq!(outcome(0, &format!("nsr: leaving the match (Escape); it ends for the other player too\n{drained}")), "you left the match");
        assert_eq!(outcome(0, &format!("nsr: leaving the match (the window was closed); it ends for the other player too\n{drained}")), "you left the match");
        assert_eq!(outcome(0, drained), "the other player left the match");
        assert_eq!(outcome(0, &format!("nes_netplay: match tick limit — draining rollback\n{drained}")), "the test's tick limit");
        assert_eq!(outcome(2, "nes_netplay: peer gone (silent 1.5 s; packets_rx=9 state_busy=0) — returning to the lobby"), "connection lost");
        assert_eq!(outcome(2, "nes_netplay: peer gone (BYE; packets_rx=3 state_busy=0) — returning"), "the other player left the match");
        assert_eq!(outcome(2, "nes_netplay: peers not connected after 30000 ms — returning to the lobby"), "the other player never connected");
        assert_eq!(outcome(2, "nsr: match refused: the host's match is 0,1,0, this one's 0,1,2"), "the games did not match");
        assert_eq!(outcome(1, "nsr: --match 0,1,0: the game's menus did not reach the kick-off in 3000 frames"), "the match could not start");
        assert_eq!(outcome(1, ""), "the game did not start");
        assert_eq!(outcome(-1073741819, "nes_netplay: boot barrier passed"), "the game stopped");
        assert_eq!(outcome(0, "nes_netplay: started transport=lan slot=0"), "you left the match");
        let log = "x\nNET_TICK_DIGEST tick=1140 live master=0000abcd cpu_wram=1\nNET_TICK_DIGEST tick=11400 live master=ffffffff\nNET_TICK_DIGEST tick=1140 replay master=1234abcd cpu_wram=2\n";
        assert_eq!(tick_digest(log, 1140).as_deref(), Some("1234abcd"));
        assert_eq!(tick_digest(log, 60), None);
    }
}
