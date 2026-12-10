//! The command line: the program folder, the window, and the modes without a window.
use crate::{app, native, rom, selftest, win};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub const USAGE: &str = "\
Nekketsu-Soccer-Recomp.exe [--root DIR] [FILE.nes]
    Opens the launcher. FILE: your copy of the game, taken if none was chosen yet.
Nekketsu-Soccer-Recomp.exe [--root DIR] --prepare FILE.nes
    Takes the file and compiles the game for this computer, without a window (exit code 0: done, 1: failed, 2: not the game).
Nekketsu-Soccer-Recomp.exe [--root DIR] --netplay-selftest [--ticks N]
    Two LAN matches on this computer through the lobby (--match 0,1,0, then a mirror match on another pitch): two engines, N ticks each (default 2700, 300 to 216000), their states compared.
--root DIR   the program folder (default: the folder of this program, or the environment variable NSR_ROOT)";

pub const WEBVIEW_MISSING: &str = "Nekketsu Soccer Recomp needs the Microsoft Edge WebView2 Runtime, which is part of Windows 10 and 11. \
Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703 and start the program again.";

#[derive(Debug, PartialEq)]
enum Mode {
    Window(Option<OsString>),
    Prepare(OsString),
    SelfTest(u32),
    Help(Option<String>),
}

#[derive(Debug, PartialEq)]
struct Cli {
    root: Option<OsString>,
    mode: Mode,
    /// The arguments without --root, for the Classic launcher.
    rest: Vec<OsString>,
}

fn parse(args: Vec<OsString>) -> Cli {
    let mut root = None;
    let mut rest = Vec::new();
    let mut it = args.into_iter();
    while let Some(arg) = it.next() {
        if arg == "--root" {
            match it.next() {
                Some(dir) => root = Some(dir),
                None => return Cli { root, mode: Mode::Help(Some("--root needs a folder".into())), rest },
            }
        } else if let Some(dir) = arg.to_str().and_then(|a| a.strip_prefix("--root=")) {
            root = Some(dir.into());
        } else {
            rest.push(arg);
        }
    }
    let flag = |i: usize| rest.get(i).and_then(|a| a.to_str());
    let mode = match flag(0) {
        Some("--prepare") => match rest.get(1) {
            Some(file) if rest.len() == 2 => Mode::Prepare(file.clone()),
            _ => Mode::Help(Some("--prepare needs one file".into())),
        },
        Some("--netplay-selftest") => match (flag(1), flag(2), rest.len()) {
            (None, None, 1) => Mode::SelfTest(selftest::DEFAULT_TICKS),
            (Some("--ticks"), Some(n), 3) => match n.parse::<u32>() {
                Ok(n) if (selftest::MIN_TICKS..=selftest::MAX_TICKS).contains(&n) => Mode::SelfTest(n),
                _ => Mode::Help(Some(format!("--ticks needs a number from {} to {}", selftest::MIN_TICKS, selftest::MAX_TICKS))),
            },
            _ => Mode::Help(Some("--netplay-selftest takes only --ticks N".into())),
        },
        Some("--help" | "-h" | "/?") => Mode::Help(None),
        Some(other) if other.starts_with("--") => Mode::Help(Some(format!("unknown option {other}"))),
        _ if rest.len() > 1 => Mode::Help(Some("one file at most".into())),
        _ => Mode::Window(rest.first().cloned()),
    };
    Cli { root, mode, rest }
}

/// The program folder: --root, else NSR_ROOT, else the folder of this executable.
fn root_of(given: Option<OsString>) -> Result<PathBuf, String> {
    let given = given.or_else(|| std::env::var_os("NSR_ROOT").filter(|v| !v.is_empty()));
    let dir = match given {
        Some(dir) => std::path::absolute(PathBuf::from(&dir)).map_err(|e| format!("{}: {e}", PathBuf::from(dir).display()))?,
        None => {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            exe.parent().map(Path::to_path_buf).ok_or("the program has no folder")?
        }
    };
    if !dir.is_dir() {
        return Err(format!("{} is not a folder.", dir.display()));
    }
    Ok(dir)
}

/// launcher.c `--prepare FILE`: take the file and compile it, without a window.
fn prepare(root: &Path, file: &Path) -> i32 {
    if let Err(e) = rom::take(root, file, crate::NSR_ROM_SHA1) {
        eprintln!("{}", e.message());
        return if e == rom::TakeError::NotTheGame { 2 } else { 1 };
    }
    let outcome = native::prepare(root, &mut |step| match step {
        native::Step::Translating => println!("Translating the game (NESRecomp)..."),
        native::Step::Compiling { done, total } => println!("Compiled {done} of {total} parts"),
    });
    match outcome {
        native::Outcome::Done => {
            println!("The game is prepared for this computer.");
            0
        }
        native::Outcome::NothingToDo => {
            println!("Nothing to compile: it is done already, or there is no compiler\\clang.exe.");
            0
        }
        native::Outcome::Busy => {
            println!("{}", native::BUSY);
            0
        }
        native::Outcome::Failed(why) => {
            eprintln!("{why}");
            1
        }
    }
}

/// Without WebView2: the Classic launcher, with the same arguments.
fn classic(root: &Path, rest: &[OsString]) -> i32 {
    let exe = root.join("Nekketsu-Soccer-Recomp-Classic.exe");
    match std::process::Command::new(&exe).args(rest).current_dir(root).spawn() {
        Ok(_) => 0,
        Err(_) => {
            win::message_box(WEBVIEW_MISSING, true);
            1
        }
    }
}

pub fn main() -> i32 {
    let cli = parse(std::env::args_os().skip(1).collect());
    let window = matches!(cli.mode, Mode::Window(_));
    if !window {
        win::attach_console();
    }
    if let Mode::Help(error) = &cli.mode {
        return match error {
            None => {
                println!("{USAGE}");
                0
            }
            Some(error) => {
                eprintln!("{error}\n\n{USAGE}");
                2
            }
        };
    }
    let root = match root_of(cli.root).and_then(|r| std::env::set_current_dir(&r).map(|_| r).map_err(|e| e.to_string())) {
        Ok(root) => root,
        Err(e) => {
            if window {
                win::message_box(&e, true);
            } else {
                eprintln!("{e}");
            }
            return 2;
        }
    };
    match cli.mode {
        Mode::Prepare(file) => prepare(&root, Path::new(&file)),
        Mode::SelfTest(ticks) => selftest::run(&root, ticks),
        Mode::Window(file) => {
            if tauri::webview_version().is_err() {
                return classic(&root, &cli.rest);
            }
            app::run(root, file)
        }
        Mode::Help(_) => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cli(args: &[&str]) -> Cli {
        parse(args.iter().map(OsString::from).collect())
    }

    #[test]
    fn modes() {
        assert_eq!(cli(&[]).mode, Mode::Window(None));
        let c = cli(&["--root", r"D:\game", r"C:\my copy.nes"]);
        assert_eq!((c.root, c.mode, c.rest.len()), (Some(r"D:\game".into()), Mode::Window(Some(r"C:\my copy.nes".into())), 1));
        assert_eq!(cli(&["--prepare", "a.nes", "--root=x"]).mode, Mode::Prepare("a.nes".into()));
        assert_eq!(cli(&["--netplay-selftest"]).mode, Mode::SelfTest(selftest::DEFAULT_TICKS));
        assert_eq!(cli(&["--netplay-selftest", "--ticks", "600"]).mode, Mode::SelfTest(600));
        for bad in [&["--netplay-selftest", "--ticks", "10"][..], &["--prepare"], &["--root"], &["--frobnicate"], &["a.nes", "b.nes"]] {
            assert!(matches!(cli(bad).mode, Mode::Help(Some(_))), "{bad:?}");
        }
    }
}
