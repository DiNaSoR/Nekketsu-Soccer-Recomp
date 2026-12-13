/* Browser host for the same NESRecomp interpreter and game hooks as the desktop build.
 * Each game gets a fresh Wasm instance. No cartridge data is compiled into it. */
#include "cyc_core.h"
#include "cyc_render.h"
#include "cyc_recomp.h"
#include "cyc_run.h"
#include "cyc_state.h"
#include "cyc_video.h"
#include "mod_function_hooks.h"
#include "nsr.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "web_hooks.inc"
const char *cyc_native_program_name = "game";
const uint32_t cyc_native_fds_bios_crc32 = 0;
const uint16_t cyc_native_observed_reads[1] = {0};
const unsigned cyc_native_observed_read_count = 0;
const CycRamView *const cyc_native_ram_views[1] = {NULL};
const uint32_t cyc_native_ram_view_count = 0;
bool cyc_native_has(uint16_t addr) { return false; }
bool cyc_native_prg_code_byte(uint32_t offset) { return false; }
bool cyc_native_prg_guard_available(void) { return false; }
void cyc_native_run(void) { abort(); }

static int seat = -1;
static unsigned long frame;
bool nsr_online(void) { return seat >= 0; }
int nsr_online_slot(void) { return seat; }
unsigned long nsr_frame(void) { return frame; }

#define API(name) __attribute__((export_name(#name)))
static uint8_t cart[16 + 262144] = { 'N','E','S',26,8,16,0x40 };
/* A 70% scale shows 10/7 as much ground in each direction. */
#define EXPAND(n) (((n) * 10 + 3) / 7)
static uint32_t pixels[EXPAND(CYC_VIDEO_MAX_WIDTH) * EXPAND(240)];
static int render_w, render_h;
static bool zoom_out = true;
static bool fast_match;
static uint8_t pads[2];
static int16_t pcm[4096];
static uint8_t *saved;
static size_t length;
static char error[256];

/* Extra scanlines stop the APU clock, which also shifts the controller
 * ports. A poll inside the extra time can therefore read $FF on both
 * ports and toggle the cartridge's own silent pause. Keep the poll's CPU
 * time and let the game detect edges from this simulation frame's buttons.
 * A replay supplies its corrected buttons in step() just like a live frame. */
static int match_pads(uint16_t addr)
{
    (void)addr;
    if (!pitch_screen(0, 0, NULL, NULL)) return 0;
    enum { START = 0x10 };
    const uint8_t *ram = cyc_cpu_ram();
    /* Start belongs to the web pause menu. If an older solo save was
     * internally paused, give the game one fresh edge to resume its audio too. */
    bool paused = (ram[0xDE] & 0x80) != 0;
    if (cyc_extra_scanlines() || paused || (ram[0xD1] & START)) {
        uint8_t resume = paused && !(ram[0xD3] & START) ? START : 0;
        cyc_mod_poke(0xD1, (pads[0] & ~START) | resume);
        cyc_mod_poke(0xD2, pads[1] & ~START);
    }
    return 0;
}

API(cartridge) uint8_t *cartridge(void) { return cart + 16; }
API(boot) int boot(int view, int motion, int sprites, int steady, int side, int home, int away, int ground, unsigned home_plan, unsigned away_plan)
{
    const char *views[] = {"narrow", "wide", "21:9", "32:9"};
    seat = side;
    cyc_run_native = false;
    if (!cyc_load_ines(cart, sizeof cart) || cyc_prg_hash() != cyc_native_prg_hash || !cyc_set_region(CYC_REGION_NTSC)) return 1;
    if (view < 0 || view > 3 || !nsr_view(views[view]) || !nsr_motion(motion ? "smooth" : "steps")
        || !nsr_sprites(sprites ? "all" : "console") || !nsr_pace(steady ? "steady" : "console")) return 2;
    cyc_power_on(0);
    cyc_run_power_on();
    nsr_camera_ready();
    if (!nsr_register_counter() || !nes_mod_register_function_entry_plugin("web.pads", 0xFE1B, match_pads) ||
        !nes_mod_set_function_hook_enabled("web.pads", 1) || !cyc_hooks_validate()) return 3;
    if (nsr_online()) {
        char fixture[48];
        if (home_plan || away_plan)
            snprintf(fixture, sizeof fixture, "%d,%d,%d:%u:%u", home, away, ground, home_plan, away_plan);
        else snprintf(fixture, sizeof fixture, "%d,%d,%d", home, away, ground);
        if (!nsr_match(fixture) || !nsr_match_prelude()) return 4;
        /* Build the turf during the VS screen, before the first timed frame. */
        nsr_prepare_pitch();
    }
    cyc_render_frame_done();
    return cyc_audio_enable(48000) ? 0 : 5;
}

API(step) int step(unsigned p1, unsigned p2, unsigned skip_picture)
{
    /* A busy pitch can take more than two frames on the original CPU.
     * The core suspends the audio clock during these extra blank lines.
     * Keep title screens and menus at their original timing. */
    unsigned lines = fast_match && pitch_screen(0, 0, NULL, NULL) ? 64 : 0;
    if (lines != cyc_extra_scanlines()) cyc_set_extra_scanlines(lines);
    pads[0] = (uint8_t)p1;
    pads[1] = (uint8_t)p2;
    cyc_set_controller(0, pads[0]);
    cyc_set_controller(1, pads[1]);
    /* Keep CPU-visible graphics events and sound timing during catch-up.
     * Only the final frame in the batch needs an actual picture. */
    if (skip_picture) cyc_picture_unobserved(CYC_PICTURE_UNOBSERVED_REPLAY, true);
    cyc_run_frame();
    if (skip_picture) cyc_picture_unobserved(CYC_PICTURE_UNOBSERVED_REPLAY, false);
    cyc_render_frame_done();
    ++frame;
    nsr_counter_step();
    nsr_surface_frame();
    nsr_goal_step();
    size_t count = cyc_audio_read(pcm, 4096);
    nsr_goal_mix(NULL, pcm, count);
    return (int)count;
}

API(sound) int16_t *sound(void) { return pcm; }
API(counter) unsigned counter_state(void) {
    return nsr_cut.age | (nsr_cut.kind << 8) | (nsr_cut.left << 16) | ((unsigned)nsr_cut.speed << 24);
}
API(restoreCounter) void restore_counter(unsigned v) {
    CounterCut cut = {(uint8_t)v, (uint8_t)(v>>8), (uint8_t)(v>>16), (uint8_t)(v>>24)};
    if (cut.kind <= AWAKEN && cut.left <= 1) nsr_cut = cut;
}
API(duelStats) unsigned duel_stats(int index) {
    int i=index&1;
    return nsr_keeper.saves[i] | nsr_keeper.counters[i]<<8 | nsr_keeper.activations[i]<<16 | nsr_keeper.spirit[i]<<24;
}
API(goalAge) unsigned goal_age(void) { return nsr_goal_age(); }
API(keeperSize) unsigned keeper_size(void) { return sizeof nsr_keeper; }
API(keeperData) KeeperState *keeper_data(void) { return &nsr_keeper; }
API(cinematic) int cinematic(void) { return nsr_counter_hold(); }
API(speed) void speed(unsigned percent)
{
    fast_match = nsr_match_speed(percent);
    if (fast_match && !nsr_pace_steady()) nsr_pace("steady");
}
API(phase) unsigned phase(void) { return nsr_pace_phase(); }
API(restorePhase) void restore_phase(unsigned value) { nsr_restore_phase(value); }
/* Short-lived rollback points use the core's in-memory snapshots. No file
 * serialization, and no allocation at all during solo or delay-based play. */
static CycSnapshot *history[NSR_HISTORY];
static unsigned long captured[NSR_HISTORY];
static unsigned phases[NSR_HISTORY];
static CounterCut counters[NSR_HISTORY];
static KeeperState keepers[NSR_HISTORY];
API(historySize) unsigned history_size(void) { return NSR_HISTORY; }
API(checkpoint) int checkpoint(void)
{
    unsigned i = frame % NSR_HISTORY;
    if (!history[i]) history[i] = cyc_snapshot_new();
    if (!history[i]) return 0;
    captured[i] = frame;
    phases[i] = nsr_pace_phase();
    counters[i] = nsr_cut;
    keepers[i] = nsr_keeper;
    cyc_snapshot_take(history[i]);
    nsr_picture_snapshot(i, false);
    nsr_goal_snapshot(i, false);
    return 1;
}
API(rewindFrame) int rewind_frame(unsigned long target)
{
    unsigned i = target % NSR_HISTORY;
    if (!history[i] || captured[i] != target || target >= frame || frame - target > NSR_HISTORY) return 0;
    cyc_snapshot_restore(history[i]);
    nsr_restore_phase(phases[i]);
    nsr_cut = counters[i];
    nsr_keeper = keepers[i];
    nsr_picture_snapshot(i, true);
    nsr_goal_snapshot(i, true);
    cyc_render_frame_done();
    frame = target;
    return 1;
}
API(width) int width(void) { return cyc_video_width() == 256 ? 240 : cyc_video_width(); }
API(inMatch) int in_match(void) { return pitch_screen(0, 0, NULL, NULL); }
API(zoom) void zoom(int enabled) { zoom_out = enabled != 0; }
API(renderWidth) int render_width(void) { return render_w; }
API(renderHeight) int render_height(void) { return render_h; }

static inline uint32_t rgba(uint32_t c)
{
    return 0xff000000u | (c & 0xff00) | ((c >> 16) & 255) | (c << 16);
}

API(draw) uint32_t *draw(void)
{
    int w,h;
    const uint32_t *goal = nsr_counter_picture(&w, &h);
    if (!goal) goal = nsr_goal_picture(&w, &h);
    if (goal) {
        render_w = w;
        render_h = h;
        for (int i=0; i<w*h; ++i) pixels[i] = rgba(goal[i]);
        return pixels;
    }
    w = cyc_video_width();
    int crop = w == 256;
    h = crop ? 224 : 240;
    int stride = crop ? 240 : w;
    int field = NSR_FIELD_ROWS - (crop ? 6 : 0);
    render_w = EXPAND(stride);
    render_h = EXPAND(h);
    const uint32_t *native = zoom_out ? nsr_pitch_view(pixels, render_w, EXPAND(field), w) : NULL;
    bool ribbon = native || (in_match() && pitch_line(0));
    if (native) {
        w = 256;
        field = EXPAND(field);
        for (int i = 0; i < field * render_w; ++i) pixels[i] = rgba(pixels[i]);
    } else {
        native = cyc_render_present(&w,&h);
        /* Match the desktop 4:3 overscan crop. */
        const uint32_t *src = native;
        if (crop) src += 6 * w + 8, h = 224;
        render_w = stride;
        render_h = h;
        for (int y = 0; y < (ribbon ? field : h); ++y)
            for (int x = 0; x < stride; ++x) pixels[y*stride+x] = rgba(src[y*w+x]);
    }
    if (ribbon) {
        nsr_hud(pixels+field*render_w, render_w, render_h-field, render_w, native, w);
        for (int i = field * render_w; i < render_w * render_h; ++i) pixels[i] = rgba(pixels[i]);
    }
    if (nsr_goal_revealing()) nsr_goal_reveal(pixels, render_w, render_h, true);
    if (nsr_counter_sliding()) nsr_counter_slide(pixels, render_w, render_h, true);
    return pixels;
}

API(camera) void camera(void) { nsr_camera_toggle(); }
API(over) int over(void) { return nsr_match_over(); }
API(finalScore) int final_score(void) { return nsr_final_score(); }
API(checksum) uint32_t checksum(void) {
    /* Presentation and personal cameras never enter the network digest. */
    uint32_t v = (uint32_t)cyc_cycle_count() ^ (nsr_pace_phase() << 24) ^ counter_state();
    const uint8_t *ram = cyc_cpu_ram();
    for (int i=0; i<2048; i++) v = (v ^ ram[i]) * 16777619u;
    for (unsigned i=0; i<sizeof nsr_keeper; ++i)
        v = (v ^ ((const uint8_t *)&nsr_keeper)[i]) * 16777619u;
    return v;
}

API(save) int save(void) {
    free(saved);
    saved = NULL;
    return cyc_state_save(&saved, &length, error, sizeof error) ? (int)length : 0;
}
API(state) uint8_t *state(void) { return saved; }
API(restore) int restore(void) {
    if (!cyc_state_load(saved, length, error, sizeof error)) return 0;
    nsr_cut = (CounterCut){0};
    nsr_keeper = (KeeperState){0};
    nsr_surface_reset();
    cyc_render_frame_done();
    return 1;
}
