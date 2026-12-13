# build.ps1 - configure and build the programs (Windows, Visual Studio 2022 with C++, CMake, Ninja, Python 3.11+, Rust).
#   .\tools\build.ps1 -Rom C:\path\to\your-copy.nes                 # -> build\
#   .\tools\build.ps1 -Rom C:\path\to\your-copy.nes -Dir D:\b -Jobs 2
#   .\tools\build.ps1 -Rom C:\path\to\your-copy.nes -NoLauncher      # the engine and the Classic launcher only
#   .\tools\build.ps1 -Rom C:\path\to\your-copy.nes -BuildProfile quick    # faster development builds
# Then tools\package.py makes the folder and the zip that are given away.
param([Parameter(Mandatory = $true)][string]$Rom, [string]$Dir = '', [int]$Jobs = 4, [switch]$NoLauncher,
      [ValidateSet('release','quick')][string]$BuildProfile = 'release')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..").Path
if (-not $Dir) { $Dir = Join-Path $root 'build' }
$Rom = (Resolve-Path $Rom).Path

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Visual Studio 2022 with the C++ tools was not found' }
$vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'

cmd /c "`"$vcvars`" >nul && cmake -S `"$root`" -B `"$Dir`" -G Ninja -DCMAKE_BUILD_TYPE=Release -DNESRECOMP_BUILD_PROFILE=$BuildProfile `"-DNESRECOMP_ROM=$Rom`""
if ($LASTEXITCODE -ne 0) { throw 'configure failed' }
cmd /c "`"$vcvars`" >nul && cmake --build `"$Dir`" -j $Jobs"
if ($LASTEXITCODE -ne 0) { throw 'build failed' }

# The launcher (launcher\app, Tauri): it reads the facts of this build (release\build.h). Nothing of the
# builder's own folders goes into it: their paths are remapped, and the PDB is named without its folder.
if (-not $NoLauncher) {
    if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) { throw 'Rust was not found (https://rustup.rs), or build with -NoLauncher' }
    $env:NSR_BUILD_H = Join-Path $Dir 'release\build.h'
    $env:CARGO_TARGET_DIR = Join-Path $Dir 'launcher'
    $flags = @("--remap-path-prefix=$env:USERPROFILE=~", "--remap-path-prefix=$root=nekketsu-soccer-recomp", '-Clink-arg=/PDBALTPATH:%_PDB%')
    if ($env:CARGO_HOME) { $flags = @("--remap-path-prefix=$env:CARGO_HOME=cargo") + $flags }
    $env:CARGO_ENCODED_RUSTFLAGS = $flags -join [char]0x1f
    cmd /c "`"$vcvars`" >nul && cargo build --release --locked --manifest-path `"$root\launcher\app\Cargo.toml`""
    if ($LASTEXITCODE -ne 0) { throw 'launcher build failed' }
    Copy-Item (Join-Path $Dir 'launcher\release\Nekketsu-Soccer-Recomp.exe') (Join-Path $Dir 'Nekketsu-Soccer-Recomp.exe') -Force
}
Write-Host "Built in $Dir. Package: python tools\package.py --rom `"$Rom`" --build `"$Dir`""
