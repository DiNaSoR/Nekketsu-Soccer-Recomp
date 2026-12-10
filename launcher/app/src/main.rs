//! Nekketsu-Soccer-Recomp.exe - the launcher: takes the player's own cartridge, keeps the settings, has the game
//! compiled for this computer in the background, starts the engine offline, and runs the LAN netplay lobby.
//! Everything the Classic launcher (src/launcher.c, src/settings.c) does, in a Tauri window; the page is ui/.
#![windows_subsystem = "windows"]
// The executable's name is the program's name.
#![allow(non_snake_case)]

mod app;
mod cli;
mod engine;
mod ini;
mod lobby;
mod native;
mod rom;
mod selftest;
mod settings;
mod win;

pub const TITLE: &str = "Nekketsu Soccer Recomp";
/// The way this engine compiles the game (tools/facts.py, through build.h): parts compiled another way are not used.
pub const NSR_BUILD: &str = env!("NSR_BUILD");
/// SHA-1 of the game's 262,144 bytes without the iNES header.
pub const NSR_ROM_SHA1: &str = env!("NSR_ROM_SHA1");
/// clang's options for the game's code.
pub const NSR_FLAGS: &str = env!("NSR_FLAGS");

fn main() {
    std::process::exit(cli::main());
}
