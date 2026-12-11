/* overlay.c - what the engine is doing, over the picture: F3 (or --overlay on).
 *
 *   FPS        pictures the window was given in the last second, and the time between them:
 *              average and worst
 *   UPS        steps of the game's logic in that second. The game's own pace is about 20 and
 *              has nothing to do with how often a picture is shown
 *   MACHINE    frames the machine ran (60 a second at full speed), and what one costs
 *   MISSED     machine frames no picture was shown for, in that second and since it was opened
 *   MOTION     STEPS: as the game moves; SMOOTH: between its steps too (--motion)
 *   RENDER     NATIVE: every sprite (--sprites all); NES: the console's limits
 *   PACE       STEADY or NES (--pace)
 *
 * The bars are the last pictures' times, one pixel a millisecond; the dots stand at 16.7.
 * It is drawn into a copy of the finished picture: the game never sees it.
 */
#include "nsr.h"
#include "cyc_render.h"

#include <SDL.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { COLS = 60, W = 132, LINES = 6, H = LINES * 7 + 34, X0 = 10, Y0 = 6 };

typedef struct { unsigned long pictures, steps, frames, missed; double work, sum, worst; } Second;

static bool     s_on;
static double   s_start, s_shown, s_begin;
static float    s_time[COLS];
static unsigned s_at;
static unsigned long s_since, s_missed;                 /* machine frames since the last picture; missed since it was opened */
static Second   s_now, s_last;
static uint8_t  s_tick;
static uint32_t *s_copy;
static size_t   s_len;

static double now_ms(void)
{
    struct timespec t;
#ifdef _WIN32
    timespec_get(&t, TIME_UTC);
#else
    clock_gettime(CLOCK_MONOTONIC, &t);
#endif
    return (double)t.tv_sec * 1000.0 + (double)t.tv_nsec / 1e6;
}

static void open_it(bool on)
{
    s_on = on;
    s_now = s_last = (Second){ 0 };
    s_start = s_shown = 0;
    s_since = s_missed = 0;
    memset(s_time, 0, sizeof s_time);
}

bool nsr_overlay(const char *how)
{
    open_it(!strcmp(how, "on"));
    return s_on || !strcmp(how, "off");
}

void nsr_overlay_event(const void *event)
{
    const SDL_Event *e = event;
    if (e->type == SDL_KEYDOWN && !e->key.repeat && e->key.keysym.scancode == SDL_SCANCODE_F3) open_it(!s_on);
}

void nsr_overlay_frame_begin(void) { if (s_on) s_begin = now_ms(); }

void nsr_overlay_frame_end(void)
{
    if (!s_on) return;
    s_now.work += now_ms() - s_begin;
    s_now.frames++;
    if (s_since++) { s_now.missed++; s_missed++; }
    uint8_t tick = nsr_peek(0x0510);
    if (tick != s_tick && nsr_peek(0x0329)) s_now.steps += (uint8_t)(tick - s_tick) < 8 ? (uint8_t)(tick - s_tick) : 1;
    s_tick = tick;
}

/* 3 x 5 letters, a row in three bits from the top. */
static unsigned letter(char c)
{
    static const char SET[] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ./";
    static const unsigned short BITS[] = {
        075557, 026227, 071747, 071717, 055711, 074717, 074757, 071111, 075757, 075717,
        025755, 065656, 034443, 065556, 074647, 074644, 034553, 055755, 072227, 011152,
        055655, 044447, 057755, 057775, 025552, 065644, 025573, 065655, 034216, 072222,
        055557, 055552, 055775, 055255, 055222, 071247, 000002, 011244 };
    const char *p = c ? strchr(SET, c) : NULL;
    return p ? BITS[p - SET] : 0;
}

static void text(uint32_t *out, int w, int k, int x, int y, uint32_t colour, const char *format, ...)
{
    char line[64];
    va_list args;
    va_start(args, format);
    vsnprintf(line, sizeof line, format, args);
    va_end(args);
    for (const char *c = line; *c; c++, x += 4)
        for (int i = 0; i < 15; i++)
            if (letter(*c) >> (14 - i) & 1)
                for (int j = 0; j < k * k; j++) out[((y + i / 3) * k + j / k) * w + (x + i % 3) * k + j % k] = colour;
}

static void block(uint32_t *out, int w, int k, int x, int y, uint32_t colour)
{
    for (int j = 0; j < k * k; j++) out[(y * k + j / k) * w + x * k + j % k] = colour;
}

/* The picture the window is about to get, with the overlay on it when it is open. */
const uint32_t *nsr_overlay_present(const uint32_t *picture, int *width, int *height)
{
    if (!s_on) return picture;
    if (!picture) picture = cyc_render_present(width, height);
    double t = now_ms(), took = s_shown > 0 ? t - s_shown : 0;
    s_shown = t;
    s_since = 0;
    s_time[s_at++ % COLS] = (float)took;
    s_now.pictures++;
    s_now.sum += took;
    if (took > s_now.worst) s_now.worst = took;
    if (s_start == 0) s_start = t;
    double second = (t - s_start) / 1000;
    if (second >= 1) { s_last = s_now; s_now = (Second){ 0 }; s_start = t; }

    int w = *width, h = *height, k = w >= 256 ? w / 256 : 1;
    size_t n = (size_t)w * (size_t)h;
    if (n > s_len) { free(s_copy); s_copy = malloc(n * sizeof *s_copy); s_len = s_copy ? n : 0; }
    if (!s_copy || w < (X0 + W) * k || h < (Y0 + H) * k) return picture;
    memcpy(s_copy, picture, n * sizeof *s_copy);
    for (int y = 0; y < H * k; y++)
        for (int x = 0; x < W * k; x++) {
            uint32_t *p = &s_copy[(size_t)((Y0 * k + y) * w + X0 * k + x)];
            *p = 0xFF000000u | ((*p & 0xFCFCFCu) >> 2);
        }
    const uint32_t white = 0xFFFFFFFFu, good = 0xFF80FF80u, bad = 0xFFFF7060u;
    const Second *s = &s_last;
    int x = X0 + 3, y = Y0 + 3;
    text(s_copy, w, k, x, y, white, "FPS      %lu  %.1f MS  MAX %.0f", s->pictures, s->pictures ? s->sum / s->pictures : 0.0, s->worst);
    if (nsr_peek(0x0329)) text(s_copy, w, k, x, y + 7, white, "UPS      %lu GAME STEPS", s->steps);
    else text(s_copy, w, k, x, y + 7, white, "UPS      NO MATCH");
    text(s_copy, w, k, x, y + 14, white, "MACHINE  %lu  %.1f MS", s->frames, s->frames ? s->work / s->frames : 0.0);
    text(s_copy, w, k, x, y + 21, s->missed ? bad : white, "MISSED   %lu  ALL %lu", s->missed, s_missed);
    text(s_copy, w, k, x, y + 28, white, "MOTION   %s  CAM %s", nsr_motion_smooth() ? "SMOOTH" : "STEPS", nsr_camera_own() ? "OWN" : "BALL");
    text(s_copy, w, k, x, y + 35, white, "RENDER   %s  PACE %s", nsr_sprites_all() ? "NATIVE" : "NES", nsr_pace_steady() ? "STEADY" : "NES");
    int foot = Y0 + H - 3;
    for (int i = 0; i < COLS; i++) {
        float ms = s_time[(s_at + i) % COLS];
        for (int up = 0; up < (int)(ms + 0.5f) && up < 28; up++)
            block(s_copy, w, k, x + i * 2, foot - up, ms > 20 ? bad : good);
        if (i % 4 == 0) block(s_copy, w, k, x + i * 2 + 1, foot - 17, white);
    }
    return s_copy;
}
