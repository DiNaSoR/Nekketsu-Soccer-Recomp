# Nekketsu Soccer Recomp: the program that is given away without any part of the game (NESRecomp cycle backend).
#
#   engine   nes_game.exe (packaged as engine/NekketsuSoccer.exe): the runner interprets the player's own cartridge and,
#            once it is compiled on his computer, runs that code (src/native.c); it plays online matches too (src/online.c)
#   launcher Nekketsu-Soccer-Recomp-Classic.exe: takes the player's cartridge, opens the settings window, compiles the game
#            (Nekketsu-Soccer-Recomp.exe is the launcher of launcher/app, built by tools/build.ps1)
#
# Your own copy of the game is needed to build: NESRecomp reads it to find where the hooks of game.toml are. Nothing of
# it goes into the programs. See BUILDING.md.
cmake_minimum_required(VERSION 3.20)
project(NekketsuSoccerRecomp C CXX)

set(NESRECOMP_ROM "" CACHE FILEPATH "Your own copy of the game (.nes)")
if(NOT EXISTS "${NESRECOMP_ROM}")
    message(FATAL_ERROR "Set NESRECOMP_ROM to your own copy of the game (BUILDING.md)")
endif()
set(NESRECOMP_HOST_COMPILER "" CACHE FILEPATH "Prebuilt host NESRecomp (optional)")
set(NESRECOMP_GAME_ID "nekketsu-soccer" CACHE STRING "Id mod manifests target" FORCE)
find_package(Python3 3.11 REQUIRED COMPONENTS Interpreter)

set(nesrecomp "${CMAKE_CURRENT_LIST_DIR}/third_party/nesrecomp")
set(src "${CMAKE_CURRENT_LIST_DIR}/src")
include("${nesrecomp}/runner/cyc/project.cmake")
# The version in the diagnostics logs and in the identity online peers compare, to which NESRecomp adds the engine's own
# SHA-256: this release's, not one taken from git.
set(NESRECOMP_GAME_VERSION "1.0")

nesrecomp_add_cycle_game(nes_game ROM "${NESRECOMP_ROM}"
    GAME_CONFIG "${CMAKE_CURRENT_LIST_DIR}/game.toml" SEED_FILE "${CMAKE_CURRENT_LIST_DIR}/cycle_seeds.txt"
    RECOMPILER "${NESRECOMP_HOST_COMPILER}"
    HOST_EXTRAS "${src}/game.c" "${src}/picture.c" "${src}/pitch.c" "${src}/pace.c" "${src}/overlay.c" "${src}/online.c"
        "${src}/match.c")

# The program holds no code of the game: the generated sources are left out, and only what is needed to find and
# check the player's own cartridge and its compiled code is kept (tools/facts.py).
set(facts "${CMAKE_CURRENT_BINARY_DIR}/release")
get_target_property(all nes_game SOURCES)
set(game ${all})
list(FILTER game INCLUDE REGEX "/generated/")
list(FILTER all EXCLUDE REGEX "/generated/")
list(GET game 0 first)
get_filename_component(generated "${first}" DIRECTORY)
execute_process(COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_LIST_DIR}/tools/facts.py" "${generated}" "${facts}"
    COMMAND_ERROR_IS_FATAL ANY)
set_property(TARGET nes_game PROPERTY SOURCES ${all} "${src}/native.c")
target_include_directories(nes_game PRIVATE "${facts}" "${src}" "${nesrecomp}/runner/include" "${nesrecomp}/runner/src")
target_link_options(nes_game PRIVATE /SUBSYSTEM:CONSOLE)
target_sources(nes_game PRIVATE "${src}/utf8.manifest")
# Online matches: NESRecomp's rollback netplay (recomp-net, retcomm-rbengine), set up by the launcher (src/online.c).
# Its cyc_host.c then includes SDL.h, whose SDL_main would take main: SDL is set up by the window itself (cyc_sdl.c).
nesrecomp_enable_recomp_net(nes_game)
target_compile_definitions(nes_game PRIVATE SDL_MAIN_HANDLED)

add_executable(launcher WIN32 "${src}/launcher.c" "${src}/settings.c" "${src}/settings.rc" "${src}/settings.manifest")
target_include_directories(launcher PRIVATE "${facts}" "${src}")
target_compile_options(launcher PRIVATE /utf-8 /D_CRT_SECURE_NO_WARNINGS)
set_property(TARGET launcher PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded")
target_link_libraries(launcher PRIVATE comdlg32 bcrypt user32 comctl32)
set_target_properties(launcher PROPERTIES OUTPUT_NAME Nekketsu-Soccer-Recomp-Classic)

# MSVC 19.43 (Visual Studio 17.13) stops with internal compiler error C1001 in hw_apu.c at /O1 and /O2; /Od compiles.
if(MSVC AND CMAKE_C_COMPILER_VERSION VERSION_LESS 19.44)
    set_source_files_properties("${nesrecomp}/runner/cyc/hw_apu.c" TARGET_DIRECTORY nes_game PROPERTIES COMPILE_OPTIONS "/Od")
endif()
