/* game.c - what Nekketsu Soccer Recomp adds to the NESRecomp runner: its options, the opening picture,
 * the original 4:3 picture, the way back to the settings window, and the place kept when the game is left.
 *
 * The picture (picture.c, pitch.c, overlay.c) and the pace (pace.c) are set by the options below; a match against
 * another player over the network (online.c) has no opening picture and keeps no place.
 */
#include "cyc_host_extras.h"
#include "nsr.h"
#include "cyc_render.h"
#include "cyc_state.h"
#include "cyc_video.h"

#include <SDL.h>
#include <stdio.h>
#include <string.h>
#include <windows.h>

static unsigned long s_frame;
unsigned long nsr_frame(void) { return s_frame; }

/* The picture the program opens with (tools/intro.py), over the whole window in its own colour. The machine stands still
 * behind it, at its third frame: the first one has the click of switching on. */
enum { INTRO = 2500, FADE = 260, TALL = 720 };               /* milliseconds; the picture's height */
static uint32_t *s_intro;
static int s_intro_w, s_intro_h, s_frames_in;
static Uint64 s_intro_end;
static uint8_t *s_start;
static size_t s_start_len;

static bool intro_open(const char *path)
{
    s_intro = art_load_png(path, &s_intro_w, &s_intro_h);
    return true;                                            /* without it the game just starts */
}

static bool intro_turn(void)                                /* after each frame; true while it is shown */
{
    char err[256];
    if (!s_intro) return false;
    if (!s_frames_in++) s_intro_end = SDL_GetTicks64() + INTRO;
    if (s_frames_in == 2 && !cyc_state_save(&s_start, &s_start_len, err, sizeof err)) s_intro_end = 0;
    if (s_frames_in > 2) cyc_state_load(s_start, s_start_len, err, sizeof err);
    if (SDL_GetTicks64() < s_intro_end) return true;
    s_intro = NULL;
    return false;
}

static const uint32_t *intro_present(int *width, int *height)
{
    static uint32_t out[TALL * 4 * TALL];
    static int drawn = -1;
    int w = 0, h = 0, left = (int)((Sint64)s_intro_end - (Sint64)SDL_GetTicks64()), light = (left < INTRO - left ? left : INTRO - left) * 4 / FADE;
    cyc_video_drawable_size(&w, &h);
    w = w > 0 && h > 0 ? w * TALL / h & ~1 : 960;
    w = w < s_intro_w ? s_intro_w : w > 4 * TALL ? 4 * TALL : w;
    light = light < 0 ? 0 : light > 4 ? 4 : light;          /* in four steps, as the console fades */
    if (drawn != w * 5 + light) for (int y = 0; y < TALL; y++)
        for (int x = 0; x < w; x++) {
            int px = x - (w - s_intro_w) / 2, py = y - (TALL - s_intro_h) / 2;
            uint32_t c = px >= 0 && py >= 0 && px < s_intro_w && py < s_intro_h ? s_intro[py * s_intro_w + px] : s_intro[0];
            out[y * w + x] = 0xFF000000u | (c >> 16 & 255) * light / 4 << 16 | (c >> 8 & 255) * light / 4 << 8 | (c & 255) * light / 4;
        }
    drawn = w * 5 + light;
    *width = w, *height = TALL;
    return out;
}

static const CycHostOption OPTIONS[] = {
    { "--sprites", true, "all: no sprite vanishes from a crowded line (default with a window); console: as on the NES" },
    { "--pace", true, "steady: matches keep their average speed and never slow down (default with a window); console: as on the NES" },
    { "--motion", true, "smooth: the picture moves between the game's steps, three frames each; steps: as the game does (default)" },
    { "--view", true, "wide: 16:9, more of the pitch on both sides; 21:9, 32:9; fit: as wide as the window; narrow: as the console (default)" },
    { "--camera", true, "auto: follow your own player online, ball offline (default); self: own player; ball: shared NES camera; p1, p2 (F4 toggles)" },
    { "--overlay", true, "on: frame rate, game steps and missed frames over the picture (F3 in the window)" },
    { "--place", true, "keep the place in FILE when the game is left" },
    { "--intro", true, "open with the picture FILE for two and a half seconds; any key or button skips it" },
    { "--go-on", false, "after --place: go on from there" },
    { "--match", true, "H,A,G: straight to a practice match's kick-off: player 1's team H, player 2's A (0-4, the team menu's order), ground G (0-5, the pitch menu's); ,M: M minutes (1-9)" },
};

static bool s_four, s_go_on;
static char s_place[512];

/* The console's picture as a television showed it: in 4:3, every pixel 5 wide and 4 high, and without the outermost pixels (8; 6 above and 10 below),
 * where the console leaves its raw edge and no screen of the game has anything. */
enum { EDGE = 8, TOP = 6, W = 256 - 2 * EDGE, H = 240 - 2 * EDGE, WIDE = W * 5, HIGH = H * 4 };
static const uint32_t *four_by_three(const uint32_t *picture, int *width, int *height)
{
    static uint32_t big[WIDE * HIGH];
    if (!picture) picture = cyc_render_present(width, height);
    if (!picture || *width != 256 || *height != 240) return picture;
    for (int y = 0; y < H; y++) {
        uint32_t *row = big + y * 4 * WIDE;
        for (int x = 0; x < WIDE; x++) row[x] = picture[(y + TOP) * 256 + EDGE + x / 5];
        for (int i = 1; i < 4; i++) memcpy(row + i * WIDE, row, WIDE * sizeof *row);
    }
    *width = WIDE, *height = HIGH;
    return big;
}

static bool option(void *ctx, const char *name, const char *value)
{
    (void)ctx;
    /* Online both machines start the game at its first frame, by no clock, and keep nothing (online.c). */
    if ((!strcmp(name, "--place") || !strcmp(name, "--intro") || !strcmp(name, "--go-on")) && nsr_online())
        return fprintf(stderr, "nsr: %s is not used online\n", name), true;
    if (!strcmp(name, "--place")) return snprintf(s_place, sizeof s_place, "%s", value) < (int)sizeof s_place;
    if (!strcmp(name, "--intro")) return intro_open(value);
    if (!strcmp(name, "--go-on")) return s_go_on = true;
    if (!strcmp(name, "--view") && !strcmp(value, "4:3")) return s_four = true;
    if (!strcmp(name, "--match")) return nsr_match(value);
    if (!strcmp(name, "--camera")) return nsr_camera(value);
    return !strcmp(name, "--sprites") ? nsr_sprites(value) : !strcmp(name, "--pace") ? nsr_pace(value) : !strcmp(name, "--motion") ? nsr_motion(value)
         : !strcmp(name, "--view") ? nsr_view(value) : !strcmp(name, "--overlay") && nsr_overlay(value);
}

/* --match goes straight to its kick-off: no opening picture, and no place to go on from. */
static void power_on(void *ctx) { (void)ctx; nsr_camera_ready(); if (nsr_match_prelude()) s_intro = NULL, s_go_on = false; }

static void frame_begin(void *ctx) { (void)ctx; nsr_online_frame(); nsr_overlay_frame_begin(); }
static void frame_end(void *ctx)
{
    char err[256];
    (void)ctx;
    if (intro_turn()) return;
    s_frame++;
    nsr_counter_step();
    nsr_surface_frame();
    nsr_goal_step();
    nsr_overlay_frame_end();
    if (s_go_on && !cyc_state_load_file(s_place, err, sizeof err)) fprintf(stderr, "%s\n", err);
    s_go_on = false;
}

/* Escape leaves the game for the window with the settings (settings.c); leaving keeps the place, whichever way.
 * During an online match the window gives the game no event: online.c takes Escape and the window's closing. */
void nsr_back(void)
{
    HANDLE back = OpenEventW(EVENT_MODIFY_STATE, FALSE, L"Local\\Nekketsu Soccer Recomp settings");
    if (back) SetEvent(back), CloseHandle(back);
}

static void event(void *ctx, const void *e, int player)
{
    const SDL_Event *ev = e;
    char err[256];
    (void)ctx; (void)player;
    if (s_intro) {                                          /* any key or button, and the game is there */
        if (ev->type == SDL_KEYDOWN || ev->type == SDL_CONTROLLERBUTTONDOWN || ev->type == SDL_MOUSEBUTTONDOWN) s_intro_end = 0;
        return;
    }
    nsr_overlay_event(e);
    if (ev->type == SDL_KEYDOWN && !ev->key.repeat && ev->key.keysym.scancode == SDL_SCANCODE_F4) nsr_camera_toggle();
    if (ev->type == SDL_KEYDOWN && ev->key.keysym.scancode == SDL_SCANCODE_ESCAPE) {
        nsr_back();
        SDL_PushEvent(&(SDL_Event){ .type = SDL_QUIT });
    }
    if (ev->type == SDL_QUIT && s_place[0] && !cyc_state_save_file(s_place, err, sizeof err)) fprintf(stderr, "%s\n", err);
}

static const uint32_t *present(void *ctx, int *width, int *height)
{
    (void)ctx;
    if (s_intro && s_frames_in) return intro_present(width, height);
    const uint32_t *cut = nsr_counter_picture(width, height);
    if (cut) return cut;
    const uint32_t *goal = nsr_goal_picture(width, height);
    if (goal) return goal;
    const uint32_t *p = nsr_overlay_present(NULL, width, height);
    bool ribbon = pitch_screen(0,0,NULL,NULL) && pitch_line(0);
    if (ribbon || nsr_goal_revealing() || nsr_counter_sliding()) {
        static uint32_t view[CYC_VIDEO_MAX_WIDTH * 240];
        if (!p) p = cyc_render_present(width, height);
        if (p && *width <= CYC_VIDEO_MAX_WIDTH && *height == 240) {
            memcpy(view, p, *width * *height * sizeof *view);
            if (ribbon) {
                int trim = s_four && *width == 256;
                nsr_hud(view + NSR_FIELD_ROWS * *width + 8*trim, *width - 16*trim,
                        *height - NSR_FIELD_ROWS - 10*trim, *width, p, *width);
            }
            if (nsr_counter_sliding()) nsr_counter_slide(view, *width, *height, false);
            else if (nsr_goal_revealing()) nsr_goal_reveal(view, *width, *height, false);
            p = view;
        }
    }
    return s_four ? four_by_three(p, width, height) : p;
}

static const CycHostExtras EXTRAS = {
    .audio_rate = 48000, .audio_mix = nsr_goal_mix,
    .present = present, .power_on = power_on, .frame_begin = frame_begin, .frame_end = frame_end, .event = event,
    .options = OPTIONS, .option_count = sizeof OPTIONS / sizeof OPTIONS[0], .option = option,
};

const CycHostExtras *cyc_host_extras(void)
{
    static bool once;
    if (!once) {
        once = true;
        nsr_sprites("all");
        nsr_pace("steady");
        if (!nsr_register_counter()) fprintf(stderr, "nsr: counter registration failed\n");
        nsr_online_keys();
    }
    return &EXTRAS;
}
