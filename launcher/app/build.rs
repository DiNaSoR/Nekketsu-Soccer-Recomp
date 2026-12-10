//! build.rs - what the launcher must know of the engine it starts, from the build.h that tools/facts.py writes
//! when CMake configures the engine (NSR_BUILD names the compiled parts, NSR_ROM_SHA1 tells the right cartridge,
//! NSR_FLAGS is how clang compiles it on the player's computer), then the usual Tauri build steps.
//!
//! NSR_BUILD_H overrides where build.h is (default: ../../build/release/build.h, the build of tools/build.ps1).
use std::path::PathBuf;

const NAMES: [&str; 3] = ["NSR_BUILD", "NSR_ROM_SHA1", "NSR_FLAGS"];

fn main() {
    let manifest = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    println!("cargo:rerun-if-env-changed=NSR_BUILD_H");
    let given = std::env::var_os("NSR_BUILD_H").filter(|v| !v.is_empty());
    let path = match given {
        Some(p) => manifest.join(PathBuf::from(p)),
        None => manifest.join("..").join("..").join("build").join("release").join("build.h"),
    };
    println!("cargo:rerun-if-changed={}", path.display());
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) => fail(&format!(
            "cannot read {} ({e}).\nConfigure the engine first (tools/build.ps1: CMake runs tools/facts.py, which writes build.h), \
             or set NSR_BUILD_H to the build.h of your build folder.",
            path.display()
        )),
    };
    for name in NAMES {
        match define(&text, name) {
            Some(value) => println!("cargo:rustc-env={name}={value}"),
            None => fail(&format!("{} has no `#define {name} \"...\"`: it was not written by tools/facts.py", path.display())),
        }
    }
    // generate_context! tracks the files of ui/ it embeds; a file added there must rebuild too.
    println!("cargo:rerun-if-changed=ui");
    tauri_build::build()
}

/// The string of `#define NAME "value"`.
fn define(text: &str, name: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("#define")?.trim_start();
        let rest = rest.strip_prefix(name)?;
        if !rest.starts_with(char::is_whitespace) {
            return None;
        }
        let value = rest.trim().strip_prefix('"')?.strip_suffix('"')?;
        (!value.is_empty() && !value.contains(['\r', '\n'])).then(|| value.to_string())
    })
}

fn fail(message: &str) -> ! {
    eprintln!("error: {message}");
    println!("cargo:warning={}", message.replace('\n', " "));
    std::process::exit(1)
}
