//! The game compiled for this computer in the background, as launcher.c `prepare()` does it: NESRecomp translates the
//! player's cartridge into C in game\native-BUILD\generated, clang compiles one part after another into
//! game\native-BUILD\*.o (each kept: it goes on where it was left), then `done` tells the engine to use them (src/native.c).
//! Idle priority, no windows, one launcher at a time (a named mutex shared with the Classic launcher).
use crate::win::{NamedMutex, CREATE_NO_WINDOW, IDLE_PRIORITY_CLASS};
use serde::Serialize;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub const COMPILING: &str = "The game is being prepared for this computer in the background. You can play now.";
pub const BUSY: &str = "Another window of Nekketsu Soccer Recomp is preparing the game for this computer.";
pub const NO_ROM: &str = "The game is prepared for this computer once you have chosen your copy.";

pub fn native_dir() -> String {
    format!(r"game\native-{}", crate::NSR_BUILD)
}

fn clang(root: &Path) -> PathBuf {
    root.join("compiler").join("clang.exe")
}

#[derive(Clone, Copy, Debug)]
pub enum Step {
    Translating,
    Compiling { done: u32, total: u32 },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    Done,
    /// Already compiled, or no compiler in this folder.
    NothingToDo,
    /// Another launcher compiles it.
    Busy,
    Failed(String),
}

/// Runs a tool like launcher.c `run(line, dir, TRUE)`; its output is kept for the diagnostics when it fails.
fn run(exe: &Path, args: &str, cwd: &Path, log: &mut String) -> bool {
    let out = Command::new(exe)
        .raw_arg(args)
        .current_dir(cwd)
        .creation_flags(CREATE_NO_WINDOW | IDLE_PRIORITY_CLASS)
        .stdin(Stdio::null())
        .output();
    match out {
        Ok(out) => {
            log.push_str(&format!("> {} {args}\n", exe.display()));
            log.push_str(&String::from_utf8_lossy(&out.stdout));
            log.push_str(&String::from_utf8_lossy(&out.stderr));
            log.push_str(&format!("exit status: {}\n", out.status));
            out.status.success()
        }
        Err(e) => {
            log.push_str(&format!("> {} {args}\ncannot start it: {e}\n", exe.display()));
            false
        }
    }
}

fn sources(generated: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(generated)
        .map(|dir| {
            dir.filter_map(Result::ok)
                .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| n.to_ascii_lowercase().ends_with(".c"))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn failed(root: &Path, what: &str, log: &str) -> Outcome {
    let diagnostics = root.join("diagnostics");
    let file = diagnostics.join(format!("native-{}.log", crate::NSR_BUILD));
    let kept = fs::create_dir_all(&diagnostics).and_then(|_| fs::write(&file, log)).is_ok();
    Outcome::Failed(format!(
        "The game could not be prepared for this computer ({what}); it still plays.{}",
        if kept { format!(" Details: diagnostics\\native-{}.log", crate::NSR_BUILD) } else { String::new() }
    ))
}

/// Compiles the game from root\game\cartridge.nes. `report` hears of each step.
pub fn prepare(root: &Path, report: &mut dyn FnMut(Step)) -> Outcome {
    let native = root.join(native_dir());
    if native.join("done").exists() || !clang(root).exists() {
        return Outcome::NothingToDo;
    }
    let Some(_lock) = NamedMutex::acquire(&format!("{} compiles {}", crate::TITLE, crate::NSR_BUILD)) else {
        return Outcome::Busy;
    };
    if native.join("done").exists() {
        return Outcome::NothingToDo;
    }
    let mut log = String::new();
    let _ = fs::create_dir_all(&native);
    let generated = native.join("generated");
    if !generated.join("all").exists() {
        report(Step::Translating);
        let _ = fs::create_dir(&generated);
        let args = format!(
            r"..\..\{} --game ..\..\compiler\game.toml --cycle-accurate --output-prefix game --cycle-seed-file ..\..\compiler\cycle_seeds.txt",
            crate::rom::CARTRIDGE
        );
        if !run(&root.join("compiler").join("NESRecomp.exe"), &args, &native, &mut log) || fs::write(generated.join("all"), b"").is_err() {
            return failed(root, "NESRecomp", &log);
        }
    }
    let names = sources(&generated);
    if names.is_empty() {
        return failed(root, "nothing was translated", &log);
    }
    let total = names.len() as u32;
    let rel = native_dir();
    let mut done = names.iter().filter(|n| native.join(format!("{n}.o")).exists()).count() as u32;
    report(Step::Compiling { done, total });
    for name in &names {
        let part = native.join(format!("{name}.o"));
        if part.exists() {
            continue;
        }
        let args = format!(r"{} -Icompiler -c {rel}\generated\{name} -o {rel}\{name}.o.part", crate::NSR_FLAGS);
        let mut partial = part.clone().into_os_string();
        partial.push(".part");
        if !run(&clang(root), &args, root, &mut log) || fs::rename(&partial, &part).is_err() {
            return failed(root, "clang", &log);
        }
        done += 1;
        report(Step::Compiling { done, total });
    }
    if fs::write(native.join("done"), b"").is_err() {
        return failed(root, "the folder cannot be written to", &log);
    }
    let _ = fs::remove_dir_all(&generated);
    Outcome::Done
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct NativeStatus {
    pub state: &'static str,
    pub done: u32,
    pub total: u32,
    pub message: Option<String>,
}

#[derive(Clone, Debug)]
enum State {
    Idle,
    Running(Step),
    Busy,
    Failed(String),
}

/// The background compile of the window. While it runs, quitting only hides the window: the process ends with
/// the compile (launcher.c waits for its thread the same way).
pub struct Native {
    state: Arc<Mutex<State>>,
    busy: Arc<AtomicBool>,
    exit: Arc<Mutex<Option<i32>>>,
}

impl Native {
    pub fn new() -> Native {
        Native { state: Arc::new(Mutex::new(State::Idle)), busy: Arc::new(AtomicBool::new(false)), exit: Arc::new(Mutex::new(None)) }
    }

    /// While compiling: keeps the exit code for the end of the compile and says true.
    pub fn defer_exit(&self, code: i32) -> bool {
        let mut exit = self.exit.lock().unwrap();
        if self.busy.load(Ordering::SeqCst) {
            *exit = Some(code);
            true
        } else {
            false
        }
    }

    /// Starts compiling unless it is under way or there is nothing to do. `changed` is called after every step;
    /// `exit` at the end if an exit was deferred meanwhile. Both on the compiling thread.
    pub fn start(&self, root: PathBuf, changed: impl Fn() + Send + 'static, exit: impl FnOnce(i32) + Send + 'static) {
        if root.join(native_dir()).join("done").exists() || !clang(&root).exists() {
            return;
        }
        if self.busy.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return;
        }
        *self.state.lock().unwrap() = State::Idle;
        let (state, busy, deferred) = (self.state.clone(), self.busy.clone(), self.exit.clone());
        std::thread::spawn(move || {
            let outcome = prepare(&root, &mut |step| {
                *state.lock().unwrap() = State::Running(step);
                changed();
            });
            *state.lock().unwrap() = match outcome {
                Outcome::Busy => State::Busy,
                Outcome::Failed(why) => State::Failed(why),
                Outcome::Done | Outcome::NothingToDo => State::Idle,
            };
            let code = {
                let mut deferred = deferred.lock().unwrap();
                busy.store(false, Ordering::SeqCst);
                deferred.take()
            };
            changed();
            if let Some(code) = code {
                exit(code);
            }
        });
    }

    pub fn status(&self, root: &Path, rom_ready: bool) -> NativeStatus {
        let native = root.join(native_dir());
        let objects = || {
            fs::read_dir(&native)
                .map(|d| d.filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().to_ascii_lowercase().ends_with(".o")).count() as u32)
                .unwrap_or(0)
        };
        let status = |state, done, total, message: Option<&str>| NativeStatus { state, done, total, message: message.map(str::to_string) };
        if !clang(root).exists() {
            return status("unavailable", 0, 0, None);
        }
        if native.join("done").exists() {
            let n = objects();
            return status("done", n, n, None);
        }
        match self.state.lock().unwrap().clone() {
            State::Running(Step::Translating) => status("compiling", 0, 0, Some(COMPILING)),
            State::Running(Step::Compiling { done, total }) => status("compiling", done, total, Some(COMPILING)),
            State::Failed(why) => NativeStatus { state: "failed", done: objects(), total: sources(&native.join("generated")).len() as u32, message: Some(why) },
            State::Busy => status("waiting", objects(), sources(&native.join("generated")).len() as u32, Some(BUSY)),
            State::Idle if !rom_ready => status("waiting", 0, 0, Some(NO_ROM)),
            State::Idle => status("waiting", objects(), sources(&native.join("generated")).len() as u32, Some(COMPILING)),
        }
    }
}
