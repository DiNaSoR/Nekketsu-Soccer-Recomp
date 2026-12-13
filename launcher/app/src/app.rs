//! The window: the commands and events the page uses (the contract's §4), offline play (§2), dropped cartridges,
//! the background compile and the status the page shows.
use crate::engine::{self, Engine, Kind};
use crate::lobby::{self, HostInfo, Lobby};
use crate::native::{Native, NativeStatus};
use crate::settings::{self, Device, Settings};
use crate::{rom, win};
use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, RunEvent, State, WebviewWindowBuilder, WindowEvent};

pub const NO_ROM: &str = "Choose your own copy of the game first.";
pub const RUNNING: &str = "The game is already running.";

/// A lock that a panic elsewhere does not spoil.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub rom: &'static str,
    pub engine: &'static str,
    pub native: NativeStatus,
    pub has_place: bool,
    pub version: String,
    pub build: String,
    pub root: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct RomResult {
    pub ok: bool,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Exited {
    pub code: i32,
    pub back: bool,
    pub online: bool,
}

/// One per launcher: what the commands, the compile, the lobby and the engines share.
pub struct Shared {
    pub root: PathBuf,
    /// Held while settings.ini or config.ini is read, changed and written.
    pub ini: Mutex<()>,
    pub native: Native,
    pub lobby: Lobby,
    /// An engine of ours is running (offline or a match).
    pub playing: AtomicBool,
    intro_shown: AtomicBool,
    rom_seen: Mutex<Option<(u64, SystemTime, bool)>>,
    build_seen: Mutex<Option<(PathBuf, u64, SystemTime, String)>>,
    last_status: Mutex<Option<Status>>,
}

/// Holds `Shared::playing` while an engine runs.
pub struct Playing(Arc<Shared>);

impl Drop for Playing {
    fn drop(&mut self) {
        self.0.playing.store(false, Ordering::SeqCst);
    }
}

impl Shared {
    pub fn new(root: PathBuf) -> Shared {
        Shared {
            root,
            ini: Mutex::new(()),
            native: Native::new(),
            lobby: Lobby::default(),
            playing: AtomicBool::new(false),
            intro_shown: AtomicBool::new(false),
            rom_seen: Mutex::new(None),
            build_seen: Mutex::new(None),
            last_status: Mutex::new(None),
        }
    }

    pub fn engine(&self) -> Engine {
        Engine::detect(&self.root)
    }

    pub fn files(&self) -> settings::Files {
        settings::Files::new(&self.root, self.engine().config())
    }

    pub fn settings(&self) -> Settings {
        let _ini = lock(&self.ini);
        self.files().load()
    }

    pub fn start_playing(self: &Arc<Self>) -> Option<Playing> {
        (!self.playing.swap(true, Ordering::SeqCst)).then(|| Playing(self.clone()))
    }

    /// Whether game\cartridge.nes is the game (checked again only when the file changes).
    pub fn rom_ready(&self) -> bool {
        let path = self.root.join(rom::CARTRIDGE);
        let Ok(meta) = std::fs::metadata(&path) else { return false };
        let key = (meta.len(), meta.modified().unwrap_or(SystemTime::UNIX_EPOCH));
        let mut seen = lock(&self.rom_seen);
        if let Some((len, time, ok)) = *seen {
            if (len, time) == key {
                return ok;
            }
        }
        let ok = rom::is_game(&path, crate::NSR_ROM_SHA1);
        *seen = Some((key.0, key.1, ok));
        ok
    }

    pub fn forget_rom(&self) {
        *lock(&self.rom_seen) = None;
    }

    /// The engine's build id (`Status.build`), "" without an engine.
    pub fn build(&self) -> String {
        let engine = self.engine();
        if engine.kind == Kind::Missing {
            return String::new();
        }
        let Ok(meta) = std::fs::metadata(&engine.exe) else { return String::new() };
        let (len, time) = (meta.len(), meta.modified().unwrap_or(SystemTime::UNIX_EPOCH));
        let mut seen = lock(&self.build_seen);
        if let Some((path, l, t, id)) = seen.as_ref() {
            if *path == engine.exe && *l == len && *t == time {
                return id.clone();
            }
        }
        let id = engine::build_id(&engine.exe).unwrap_or_default();
        *seen = Some((engine.exe.clone(), len, time, id.clone()));
        id
    }

    pub fn status(&self) -> Status {
        let rom = self.rom_ready();
        Status {
            rom: if rom { "ready" } else { "missing" },
            engine: self.engine().kind_name(),
            native: self.native.status(&self.root, rom),
            has_place: self.root.join(engine::PLACE).is_file(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            build: self.build(),
            root: self.root.display().to_string(),
        }
    }
}

pub fn emit_status(app: &AppHandle, shared: &Shared) {
    let status = shared.status();
    *lock(&shared.last_status) = Some(status.clone());
    let _ = app.emit("status", status);
}

/// Whatever changes behind our back (a compile of another launcher, the place the engine keeps...) is sent too.
fn watch(app: AppHandle, shared: Arc<Shared>) {
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let status = shared.status();
        let mut last = lock(&shared.last_status);
        if last.as_ref() != Some(&status) {
            *last = Some(status.clone());
            drop(last);
            let _ = app.emit("status", status);
        }
    }
}

fn start_native(app: &AppHandle, shared: &Arc<Shared>) {
    if !shared.rom_ready() {
        return;
    }
    let (a, s, quit) = (app.clone(), shared.clone(), app.clone());
    shared.native.start(shared.root.clone(), move || emit_status(&a, &s), move |code| quit.exit(code));
}

pub fn main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}

pub fn hide(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.hide();
    }
}

pub fn show(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn import(app: &AppHandle, shared: &Arc<Shared>, paths: &[PathBuf]) -> RomResult {
    let mut result = Err(rom::TakeError::NotTheGame);
    for path in paths {
        result = rom::take(&shared.root, path, crate::NSR_ROM_SHA1);
        if !matches!(result, Err(rom::TakeError::NotTheGame)) {
            break;
        }
    }
    shared.forget_rom();
    let answer = match result {
        Ok(()) => {
            start_native(app, shared);
            RomResult { ok: true, message: rom::TAKEN.to_string() }
        }
        Err(e) => RomResult { ok: false, message: e.message().to_string() },
    };
    emit_status(app, shared);
    answer
}

fn on_window_event(app: &AppHandle, shared: &Arc<Shared>, event: &WindowEvent) {
    let WindowEvent::DragDrop(drop) = event else { return };
    let hover = |active: bool| {
        let _ = app.emit("drop-hover", serde_json::json!({ "active": active }));
    };
    match drop {
        DragDropEvent::Enter { .. } => hover(true),
        DragDropEvent::Leave => hover(false),
        DragDropEvent::Drop { paths, .. } => {
            hover(false);
            let (app, shared, paths) = (app.clone(), shared.clone(), paths.clone());
            std::thread::spawn(move || {
                let result = import(&app, &shared, &paths);
                let _ = app.emit("rom-result", result);
            });
        }
        _ => {}
    }
}

/// Offline play, as settings.c `play()`: the window hides while the game runs; Escape in the game sets the named
/// event and brings it back; closing the game's window closes the launcher too. Returns once the game started;
/// how it ended is told by `engine-exited` (a code other than 0: the page says the game did not start).
fn play_offline(app: &AppHandle, shared: &Arc<Shared>, resume: bool) -> Result<(), String> {
    let engine = shared.engine();
    if engine.kind == Kind::Missing {
        return Err(engine::DID_NOT_START.into());
    }
    if !shared.rom_ready() {
        return Err(NO_ROM.into());
    }
    let Some(running) = shared.start_playing() else { return Err(RUNNING.into()) };
    let back = win::NamedEvent::create(engine::BACK_EVENT).map_err(|e| format!("{} ({e})", engine::DID_NOT_START))?;
    back.reset();
    let settings = {
        let _ini = lock(&shared.ini);
        let files = shared.files();
        let settings = files.load();
        let _ = files.scaling(&settings.screen);
        settings
    };
    // The intro is for the first time after the launcher opened, whether that play starts or not.
    let intro = (!shared.intro_shown.swap(true, Ordering::SeqCst)).then_some(engine.intro);
    let go_on = resume && shared.root.join(engine::PLACE).is_file();
    let args = engine::offline_args(&settings, go_on, intro);
    let mut child = engine::start(&engine.exe, &args, &shared.root, &[], None).map_err(|e| format!("{} ({e})", engine::DID_NOT_START))?;
    hide(app);
    let (app, shared) = (app.clone(), shared.clone());
    std::thread::spawn(move || {
        let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(1);
        drop(running);
        let here = back.is_set();
        drop(back);
        let _ = app.emit("engine-exited", Exited { code, back: here, online: false });
        if code == 0 && !here {
            // Its window was closed, not left for the launcher.
            app.exit(0);
            return;
        }
        show(&app);
        emit_status(&app, &shared);
    });
    Ok(())
}

type Shd<'a> = State<'a, Arc<Shared>>;

fn blocking_error(e: impl std::fmt::Display) -> String {
    format!("Internal error: {e}")
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(blocking_error)?
}

#[tauri::command]
async fn status(shared: Shd<'_>) -> Result<Status, String> {
    Ok(shared.status())
}

#[tauri::command]
async fn league_cartridge(shared: Shd<'_>) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(shared.root.join(rom::CARTRIDGE)).map_err(|e| e.to_string())?;
    rom::game_data(&bytes, crate::NSR_ROM_SHA1)
        .map(|data| data.to_vec())
        .ok_or_else(|| rom::NOT_THE_GAME.to_string())
}

#[tauri::command]
async fn choose_rom(app: AppHandle, shared: Shd<'_>) -> Result<RomResult, String> {
    let owner = main_window(&app).and_then(|w| w.hwnd().ok()).map_or(0, |h| h.0 as isize);
    let chosen = blocking(move || Ok(win::choose_file(owner as _, "Choose your own copy of the original game"))).await?;
    let shared = shared.inner().clone();
    match chosen {
        // Cancelled: nothing to say.
        None => Ok(RomResult { ok: false, message: String::new() }),
        Some(path) => blocking(move || Ok(import(&app, &shared, &[path]))).await,
    }
}

#[tauri::command]
async fn import_rom(app: AppHandle, shared: Shd<'_>, path: String) -> Result<RomResult, String> {
    let shared = shared.inner().clone();
    blocking(move || Ok(import(&app, &shared, &[PathBuf::from(path)]))).await
}

#[tauri::command]
async fn get_settings(shared: Shd<'_>) -> Result<Settings, String> {
    Ok(shared.settings())
}

#[tauri::command]
async fn save_settings(shared: Shd<'_>, settings: Settings) -> Result<Settings, String> {
    let _ini = lock(&shared.ini);
    shared.files().save(&settings)
}

#[tauri::command]
async fn reset_settings(shared: Shd<'_>) -> Result<Settings, String> {
    let _ini = lock(&shared.ini);
    shared.files().reset()
}

#[tauri::command]
async fn bind_control(shared: Shd<'_>, player: u8, device: String, action: String, value: String) -> Result<Settings, String> {
    let device = Device::parse(&device).ok_or_else(|| format!("Unknown device \"{device}\"."))?;
    let action = settings::ACTIONS.iter().position(|a| *a == action).ok_or_else(|| format!("Unknown action \"{action}\"."))?;
    if player > 1 {
        return Err(format!("There is no player {}.", player as u32 + 1));
    }
    let _ini = lock(&shared.ini);
    shared.files().bind(player as usize, device, action, &value)
}

#[tauri::command]
async fn play(app: AppHandle, shared: Shd<'_>, resume: bool) -> Result<(), String> {
    let shared = shared.inner().clone();
    blocking(move || play_offline(&app, &shared, resume)).await
}

#[tauri::command]
async fn open_folder(shared: Shd<'_>, what: String) -> Result<(), String> {
    let path = match what.as_str() {
        "root" => shared.root.clone(),
        "licenses" => {
            let packaged = shared.root.join("licenses");
            let development = shared.root.join("../licenses");
            if packaged.is_dir() { packaged }
            else if development.is_dir() { development }
            else { return Err("The licenses folder is missing.".into()); }
        }
        "diagnostics" => {
            let path = shared.root.join("diagnostics");
            std::fs::create_dir_all(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            path
        }
        _ => return Err(format!("Unknown folder \"{what}\".")),
    };
    std::process::Command::new("explorer.exe").arg(&path).spawn().map(drop).map_err(|e| format!("The folder cannot be opened: {e}"))
}

#[tauri::command]
async fn open_url(url: String) -> Result<(), String> {
    let target = match url.trim() {
        "https://ters.co" | "https://ters.co/" => "https://ters.co",
        _ => return Err(format!("Unsupported link \"{url}\".")),
    };
    std::process::Command::new("explorer.exe").arg(target).spawn().map(drop).map_err(|e| format!("The link cannot be opened: {e}"))
}

#[tauri::command]
async fn quit(app: AppHandle) -> Result<(), String> {
    app.exit(0);
    Ok(())
}

#[tauri::command]
async fn lobby_browse(app: AppHandle, shared: Shd<'_>, on: bool) -> Result<(), String> {
    let shared = shared.inner().clone();
    blocking(move || lobby::browse(&app, &shared, on)).await
}

#[tauri::command]
async fn lobby_host(app: AppHandle, shared: Shd<'_>, room_name: String) -> Result<HostInfo, String> {
    let shared = shared.inner().clone();
    blocking(move || lobby::host(&app, &shared, &room_name)).await
}

#[tauri::command]
async fn lobby_join(app: AppHandle, shared: Shd<'_>, target: String) -> Result<(), String> {
    let shared = shared.inner().clone();
    blocking(move || lobby::join(&app, &shared, &target)).await
}

#[tauri::command]
async fn lobby_leave(app: AppHandle, shared: Shd<'_>) -> Result<(), String> {
    let shared = shared.inner().clone();
    blocking(move || {
        lobby::leave(&app, &shared, true);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn lobby_seat(shared: Shd<'_>, seat: nsr_lobby::Seat) -> Result<(), String> {
    lobby::seat(&shared, seat)
}

#[tauri::command]
async fn lobby_ready(shared: Shd<'_>, ready: bool) -> Result<(), String> {
    lobby::ready(&shared, ready)
}

#[tauri::command]
async fn lobby_chat(shared: Shd<'_>, text: String) -> Result<(), String> {
    lobby::chat(&shared, &text)
}

#[tauri::command]
async fn lobby_rules(shared: Shd<'_>, rules: nsr_lobby::Rules) -> Result<(), String> {
    lobby::rules(&shared, rules)
}

#[tauri::command]
async fn lobby_team(shared: Shd<'_>, team: u8, plan: Option<u32>) -> Result<(), String> {
    lobby::team(&shared, team, plan)
}

#[tauri::command]
async fn lobby_kick(shared: Shd<'_>, member: u32) -> Result<(), String> {
    lobby::kick(&shared, member)
}

#[tauri::command]
async fn lobby_kickoff(shared: Shd<'_>) -> Result<(), String> {
    lobby::kickoff(&shared)
}

fn setup(app: &mut tauri::App, shared: Arc<Shared>, data: PathBuf) -> Result<(), Box<dyn std::error::Error>> {
    let config = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or("tauri.conf.json has no main window")?;
    let window = WebviewWindowBuilder::from_config(app.handle(), &config)?.data_directory(data).build()?;
    let (handle, sh) = (app.handle().clone(), shared.clone());
    window.on_window_event(move |event| on_window_event(&handle, &sh, event));
    start_native(app.handle(), &shared);
    let (handle, sh) = (app.handle().clone(), shared);
    std::thread::spawn(move || watch(handle, sh));
    Ok(())
}

fn on_run_event(app: &AppHandle, shared: &Arc<Shared>, event: RunEvent) {
    match event {
        RunEvent::ExitRequested { api, code, .. } => {
            lobby::close_all(app, shared);
            if shared.native.defer_exit(code.unwrap_or(0)) {
                api.prevent_exit();
                hide(app);
            }
        }
        RunEvent::Exit => lobby::close_all(app, shared),
        _ => {}
    }
}

/// Opens the window. `file`: a cartridge given on the command line (or dropped on the program), taken when there
/// is none yet, as launcher.c does.
pub fn run(root: PathBuf, file: Option<OsString>) -> i32 {
    // The web view keeps its data in the program's folder: nothing of the launcher is kept anywhere else.
    let data = root.join("launcher-data");
    if std::fs::create_dir_all(&data).is_err() {
        win::message_box(rom::CANNOT_WRITE, true);
        return 1;
    }
    let shared = Arc::new(Shared::new(root.clone()));
    if let Some(file) = file {
        if !shared.rom_ready() {
            let _ = rom::take(&root, Path::new(&file), crate::NSR_ROM_SHA1);
            shared.forget_rom();
        }
    }
    let setup_shared = shared.clone();
    let app = tauri::Builder::default()
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![
            status,
            league_cartridge,
            choose_rom,
            import_rom,
            get_settings,
            save_settings,
            reset_settings,
            bind_control,
            play,
            lobby_browse,
            lobby_host,
            lobby_join,
            lobby_leave,
            lobby_seat,
            lobby_ready,
            lobby_chat,
            lobby_rules,
            lobby_team,
            lobby_kick,
            lobby_kickoff,
            open_folder,
            open_url,
            quit,
        ])
        .setup(move |app| setup(app, setup_shared, data))
        .build(tauri::generate_context!());
    match app {
        Ok(app) => {
            app.run(move |handle, event| on_run_event(handle, &shared, event));
            0
        }
        Err(e) => {
            win::message_box(&format!("The launcher could not start: {e}"), true);
            1
        }
    }
}
