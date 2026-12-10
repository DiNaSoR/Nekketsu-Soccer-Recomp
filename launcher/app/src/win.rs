//! The few Win32 calls the launcher needs, as launcher.c and settings.c make them.
use std::ffi::OsStr;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, GENERIC_READ, GENERIC_WRITE, HANDLE, HWND, INVALID_HANDLE_VALUE, SYSTEMTIME,
    WAIT_OBJECT_0,
};
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
use windows_sys::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows_sys::Win32::System::Console::{AttachConsole, GetStdHandle, SetStdHandle, ATTACH_PARENT_PROCESS, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE};
use windows_sys::Win32::System::SystemInformation::GetLocalTime;
use windows_sys::Win32::System::Threading::{CreateEventW, CreateMutexW, ResetEvent, WaitForSingleObject};
use windows_sys::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameW, OFN_EXPLORER, OFN_FILEMUSTEXIST, OFN_HIDEREADONLY, OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, MessageBoxW, MB_ICONERROR, MB_ICONINFORMATION, MB_SETFOREGROUND};

/// No console window for console-subsystem children (the engine, NESRecomp, clang).
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// The priority nobody notices (launcher.c `run()` with `wait`).
pub const IDLE_PRIORITY_CLASS: u32 = 0x0000_0040;

pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(Some(0)).collect()
}

pub fn message_box(text: &str, error: bool) {
    let (text, title) = (wide(text), wide(crate::TITLE));
    let icon = if error { MB_ICONERROR } else { MB_ICONINFORMATION };
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), icon | MB_SETFOREGROUND) };
}

/// Output for the command-line modes of this windowed program: the console it was started from, if any.
pub fn attach_console() {
    unsafe {
        if AttachConsole(ATTACH_PARENT_PROCESS) == 0 {
            return;
        }
        for id in [STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            let h = GetStdHandle(id);
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                let name = wide("CONOUT$");
                let out = CreateFileW(
                    name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    std::ptr::null_mut(),
                );
                if out != INVALID_HANDLE_VALUE {
                    SetStdHandle(id, out);
                }
            }
        }
    }
}

pub fn allow_set_foreground(pid: u32) {
    unsafe { AllowSetForegroundWindow(pid) };
}

/// A manual-reset named event, e.g. the one the engine sets when Escape takes the player back.
pub struct NamedEvent(HANDLE);

unsafe impl Send for NamedEvent {}

impl NamedEvent {
    pub fn create(name: &str) -> std::io::Result<NamedEvent> {
        let name = wide(name);
        let h = unsafe { CreateEventW(std::ptr::null(), 1, 0, name.as_ptr()) };
        if h.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        Ok(NamedEvent(h))
    }
    pub fn reset(&self) {
        unsafe { ResetEvent(self.0) };
    }
    pub fn is_set(&self) -> bool {
        unsafe { WaitForSingleObject(self.0, 0) == WAIT_OBJECT_0 }
    }
}

impl Drop for NamedEvent {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

/// A named mutex owned by this process, or None when another process created it first.
pub struct NamedMutex(HANDLE);

unsafe impl Send for NamedMutex {}

impl NamedMutex {
    pub fn acquire(name: &str) -> Option<NamedMutex> {
        let name = wide(name);
        let h = unsafe { CreateMutexW(std::ptr::null(), 1, name.as_ptr()) };
        let existed = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        if h.is_null() {
            return None;
        }
        if existed {
            unsafe { CloseHandle(h) };
            return None;
        }
        Some(NamedMutex(h))
    }
}

impl Drop for NamedMutex {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

/// "yyyyMMdd-HHmmss", local time.
pub fn local_stamp() -> String {
    let mut t: SYSTEMTIME = unsafe { std::mem::zeroed() };
    unsafe { GetLocalTime(&mut t) };
    format!("{:04}{:02}{:02}-{:02}{:02}{:02}", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond)
}

/// The system's Open dialog for a .nes file, owned by `owner`; None when cancelled.
pub fn choose_file(owner: HWND, title: &str) -> Option<PathBuf> {
    let filter: Vec<u16> = "NES (*.nes)\0*.nes\0All files (*.*)\0*.*\0\0".encode_utf16().collect();
    let title = wide(title);
    let mut path = vec![0u16; 32768];
    let mut o: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    o.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    o.hwndOwner = owner;
    o.lpstrFilter = filter.as_ptr();
    o.lpstrFile = path.as_mut_ptr();
    o.nMaxFile = path.len() as u32;
    o.lpstrTitle = title.as_ptr();
    o.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_HIDEREADONLY;
    let com = unsafe { CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) } >= 0;
    let chosen = unsafe { GetOpenFileNameW(&mut o) } != 0;
    if com {
        unsafe { CoUninitialize() };
    }
    if !chosen {
        return None;
    }
    let len = path.iter().position(|&c| c == 0).unwrap_or(path.len());
    Some(PathBuf::from(std::ffi::OsString::from_wide(&path[..len])))
}
