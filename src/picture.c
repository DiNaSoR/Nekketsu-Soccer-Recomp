/* picture.c - the picture of a match as the player sees it: every sprite, smooth motion, a wide view.
 *
 * The machine draws its picture exactly as the console does; this file never writes RAM, OAM, CIRAM,
 * CHR or registers. It installs a stock-width compositor (cyc_render.h) that rebuilds the presented
 * picture from the PPU's own background capture plus the frame's OAM drawn by the NES rules, and on
 * the way:
 *
 *   --sprites all   draws every sprite of a line, not only the first eight, and the men the console
 *                   had no slots left for
 *   --motion smooth moves the picture between the game's steps
 *   --view wide ... draws the pitch on both sides of the console's picture: its ground and everybody
 *                   on it, from the places the game has them at
 *
 * Whose piece is each OAM slot: observation-only entry hooks at 0E:DA05 (object draw), 0E:D191 (end
 * of the draw) and 0F:FECE (OAM DMA) record which object each slot of the shown frame came from.
 * They return 0: the game runs unchanged.
 */
#include "nsr.h"
#include "stadium.h"
#include "cyc_core.h"
#include "cyc_render.h"
#include "cyc_video.h"
#include "mod_function_hooks.h"
#ifdef NESRECOMP_NET
#include "cyc_net.h"
#endif

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define STB_IMAGE_STATIC
#define STB_IMAGE_IMPLEMENTATION
#define STBI_ONLY_PNG
#define STBI_NO_HDR
#define STBI_NO_LINEAR
#if defined(_MSC_VER)
#pragma warning(push, 0)
#endif
#include "stb_image.h"
#if defined(_MSC_VER)
#pragma warning(pop)
#endif

#define SHARED_TILES 0xC0
enum { FRAMES = 42, ORIGINAL_TEAMS = 13 };              /* the game's animation frames of a player; its teams */

/* A PNG as w x h ARGB (free() it), or NULL. */
uint32_t *art_load_png(const char *path, int *w, int *h)
{
    int ch;
    unsigned char *px = stbi_load(path, w, h, &ch, 4);
    if (!px) return NULL;
    size_t n = (size_t)*w * (size_t)*h;
    uint32_t *out = malloc(n * 4);
    for (size_t i = 0; out && i < n; i++)
        out[i] = (uint32_t)px[4 * i + 3] << 24 | (uint32_t)px[4 * i] << 16 | (uint32_t)px[4 * i + 1] << 8 | px[4 * i + 2];
    stbi_image_free(px);
    return out;
}

/* ---- draw-time attribution ----------------------------------------------------------
 *
 * Which object every OAM slot of the displayed frame belongs to, observed as the game draws:
 *   0E:DA05  draws object $34 from the OAM cursor down: $0512, with $0300 borrowing when the 64
 *            slots are full. Shadows and markers come through here too, with $B3 = 3.
 *   0E:D191  hides every slot below the cursor: the draw is over.
 *   0F:FECE  OAM DMA in the NMI: the slots as they are now (a draw still in progress tears, as on
 *            the console) are what the next picture shows.
 * The minimap markers are written before the first object, so the slots above it belong to no object. */

typedef struct {
    uint8_t obj, kind, frame;                           /* obj 0xFF: none */
    bool    mirror;
    int16_t x, line;                                    /* the middle and the anchor row on the screen */
} Owner;
static Owner   s_build[64], s_shown[64];
static uint8_t s_bytes[64][4];                          /* a slot's OAM bytes when s_build was set */
static bool    s_open, s_first_seen, s_shown_valid;
static int     s_open_at, s_first_at;
static Owner   s_open_owner;

/* Men the console had no slots left for, the last one it began included (it stops in the
 * middle of him); the nearest are drawn last. `--sprites all` draws them under the others. */
typedef struct { uint8_t obj, row, frame; bool right; int16_t x, y; } Lost;
static struct { Lost man[12]; int n; } s_lost_build, s_lost_done, s_lost;

/* Everybody's place, the ball's too, when the game drew him or would have, had he been near: for
 * the parts of a wide picture the console does not draw. */
typedef struct { Owner o; uint8_t row, marks; bool up; int16_t z; int x, far; } Man;      /* x, far: on the pitch */
static struct { Man man[13]; unsigned seen; } s_all_build, s_all;
typedef struct { int x, y, z, dx, dy, dz; unsigned long since; } Went;      /* his last place, and how far the one before was */
static Went s_went[13];
static int s_stride = 3;

#ifdef __wasm__
/* The drawing hooks run during CPU emulation. Restore their in-progress sprite
 * lists with the machine, but keep the local camera following displayed frames. */
void nsr_picture_snapshot(unsigned index, bool load)
{
#define SYNC(v) do { \
    static unsigned char history[NSR_HISTORY][sizeof(v)]; \
    if (load) memcpy(&(v), history[index], sizeof(v)); \
    else      memcpy(history[index], &(v), sizeof(v)); \
} while (0)
    SYNC(s_build); SYNC(s_shown); SYNC(s_bytes);
    SYNC(s_open); SYNC(s_first_seen); SYNC(s_shown_valid);
    SYNC(s_open_at); SYNC(s_first_at); SYNC(s_open_owner);
    SYNC(s_lost_build); SYNC(s_lost_done); SYNC(s_lost);
    SYNC(s_all_build); SYNC(s_all); SYNC(s_went); SYNC(s_stride);
    surface_snapshot(index,load);
#undef SYNC
}
#endif

static int cursor16(void) { return (int)(int8_t)nsr_peek(0x0300) * 256 + nsr_peek(0x0512); }

/* Slots at byte offsets from, from-4, ... down to (not including) down_to. */
static void fill(Owner *map, int from, int down_to, Owner o)
{
    for (int c = from; c > down_to; c -= 4)
        if (c >= 0 && c < 256) {
            map[c / 4] = o;
            if (map == s_build)
                for (int b = 0; b < 4; b++) s_bytes[c / 4][b] = nsr_peek((uint16_t)(0x0200 + c + b));
        }
}

static void close_open(int now)
{
    if (s_open) fill(s_build, s_open_at, now, s_open_owner);
    const Owner *o = &s_open_owner;
    if (s_open && now < 0 && o->obj < 12 && o->kind < 2 && o->frame < FRAMES && s_lost_build.n < 12)
        s_lost_build.man[s_lost_build.n++] = (Lost){ o->obj, nsr_peek((uint16_t)(0x0451 + o->obj)), o->frame, o->mirror, o->x, o->line };
    s_open = false;
}

static int pos(uint16_t lo, uint16_t hi, uint8_t x) { return nsr_peek((uint16_t)(lo + x)) | nsr_peek((uint16_t)(hi + x)) << 8; }

static Owner owner(uint8_t x)
{
    uint8_t c0 = nsr_peek((uint16_t)(0xC0 + x)), frame = c0 & 0x7F;
    Owner o = { x, nsr_peek((uint16_t)(0xB3 + x)), frame, (c0 & 0x80) != 0,
                (int16_t)(pos(0x43, 0x51, x) - pos(0xD5, 0xD6, 0)),
                (int16_t)(237 - (pos(0x6D, 0x7B, x) + pos(0x97, 0xA5, x) - pos(0xD7, 0xD8, 0))) };
    return o;
}

static void place(Owner o)
{
    uint8_t i = o.obj, marks = nsr_peek((uint16_t)(0x0439 + i));
    int16_t z = (int16_t)pos(0x97, 0xA5, i);
    s_all_build.man[i] = (Man){ o, nsr_peek((uint16_t)(0x0451 + i)), marks, i < 12 ? (marks & 0x80) != 0 : z != 0 && (nsr_peek(0x0408) & 0x7F) >= 5,
                                z, pos(0x43, 0x51, i), pos(0x6D, 0x7B, i) };
}

static int on_draw(uint16_t addr)
{
    (void)addr;
    int now = cursor16();
    close_open(now);
    uint8_t x = nsr_peek(0x34);
    if (x < 14) {
        s_open_owner = owner(x);
        if (x < 13 && s_open_owner.kind < 3) { place(s_open_owner); s_all_build.seen |= 1u << x; }
        s_open_at = now;
        s_open = true;
    }
    if (!s_first_seen) { s_first_seen = true; s_first_at = now; }
    return 0;
}

static int on_hide(uint16_t addr)
{
    (void)addr;
    int now = cursor16();
    close_open(now);
    const Owner none = { 0xFF, 0xFF, 0xFF, false, 0, 0 };
    fill(s_build, now, -4, none);                               /* hidden by D191 */
    if (s_first_seen) fill(s_build, 252, s_first_at, none);     /* above the first object: markers */
    s_first_seen = false;
    s_lost_done = s_lost_build;
    s_lost_build.n = 0;
    for (uint8_t i = 0; i < 13; i++) {
        if (s_all_build.seen >> i & 1) continue;
        const Owner o = owner(i);
        const int up = (int16_t)(pos(0x6D, 0x7B, i) + pos(0x97, 0xA5, i) - pos(0xD7, 0xD8, 0));
        const bool near = abs(pos(0x43, 0x51, i) - pos(0xD5, 0xD6, 0) - 0x80) < 0xA0 && up >= 0 && up < 0x120;      /* the game draws those; not this one */
        if (!s_all_build.seen || near) s_all_build.man[i].o.kind = 0xFF; else place(o);
    }
    s_all_build.seen = 0;
    return 0;
}

static int on_dma(uint16_t addr)
{
    (void)addr;
    memcpy(s_shown, s_build, sizeof s_shown);
    s_lost = s_lost_done;
    s_all = s_all_build;
    for (int i = 0; i < 13; i++) {
        const Man *m = &s_all.man[i];
        Went *w = &s_went[i];
        if (m->x == w->x && m->far == w->y && m->z == w->z) continue;
#ifdef __wasm__
        /* Use the duration of this pose for its entire glide, even while
         * the CPU has already started preparing the next one. */
        s_stride = nsr_step_length();
#endif
        *w = (Went){ m->x, m->far, m->z, w->x - m->x, w->y - m->far, w->z - m->z, nsr_frame() + 1 };     /* on the next picture */
        if (abs(w->dx) > 24 || abs(w->dy) > 24 || abs(w->dz) > 24) w->dx = w->dy = w->dz = 0;
    }
    if (s_open) {
        int now = cursor16();
        fill(s_shown, s_open_at, now, s_open_owner);
        /* 0E:DB47-DB89 writes a piece's bytes, then lowers $0512: the slot at
         * the cursor still holds its last owner's piece if its bytes are the
         * ones recorded then, and otherwise (part of) the open object's. */
        if (now >= 0 && now < 256) {
            bool same = true;
            for (int b = 0; b < 4; b++) same &= nsr_peek((uint16_t)(0x0200 + now + b)) == s_bytes[now / 4][b];
            if (!same) s_shown[now / 4] = s_open_owner;
        }
    }
    s_shown_valid = true;
    return 0;
}

/* ---- smooth movement ---------------------------------------------------------------
 *
 * The game moves everything once per step, every two or three frames (pace.c). With
 * `--motion smooth` the picture goes from one step's places to the next one's over those
 * frames, the pitch under it as well, arriving on the last frame of the step. Only the
 * picture: the game does not know. People's and the ball's drawings keep their own timing. */
enum { JUMP = 24, PITCH_LINES = 192, SPRITE_LINES = 193, PARTS = 6 };
typedef struct { int16_t x, y, on; } Place;
typedef struct { uint32_t pic[256 * PITCH_LINES]; int x, y; Place at[14][PARTS]; } Step;     /* x, y: the pitch's corner on the screen */
static bool s_smooth;
static Step s_step[2];
static int  s_now, s_age = 3;                                /* the last step and its age */
static int  s_dx, s_dy, s_mx, s_my;                         /* how far the pitch and the men are from the game's places */
static unsigned long s_step_frame;

static int part(const Owner *o) { return o->kind < 3 ? o->kind : 3 + o->frame % 3; }        /* himself; his shadow, his number */

static bool far_off(int d) { return d > JUMP || d < -JUMP; }

/* How far from its place in the game an object's drawing is this frame. */
static void glide(const Owner *o, int *dx, int *dy)
{
    *dx = *dy = 0;
    if (s_age >= s_stride || o->obj >= 14) return;
    const Step *a = &s_step[s_now ^ 1], *b = &s_step[s_now];
    const Place *p = &a->at[o->obj][part(o)], *q = &b->at[o->obj][part(o)];
    int x = p->on ? p->x - a->x - (q->x - b->x) : 0, y = p->on ? p->y - a->y - (q->y - b->y) : 0;
    if (far_off(x) || far_off(y)) x = y = 0;
    *dx = s_mx + x * (s_stride - 1 - s_age) / s_stride;
    *dy = s_my + y * (s_stride - 1 - s_age) / s_stride;
}

/* `out` is the pitch at the game's places; moves it to where the view is now. The game
 * scrolls a frame or two before it redraws everybody: the men's places say when a step begins. */
static void glide_view(uint32_t *out, bool strip)
{
    static Place at[14][PARTS];
    static Step now;
    s_dx = s_dy = s_mx = s_my = 0;
    if (!s_smooth || !s_shown_valid || !pitch_screen(0, 0, &now.x, &now.y)) { s_age = s_stride; return; }
    memset(at, 0, sizeof at);
    for (int i = 0; i < 64; i++) {
        const Owner *o = &s_shown[i];
        if (o->obj < 14) at[o->obj][part(o)] = (Place){ o->x, o->line, 1 };
    }
    bool step = memcmp(at, s_step[s_now].at, sizeof at) != 0;
    if (step) {
        s_now ^= 1;
        s_age = 0;
        memcpy(s_step[s_now].at, at, sizeof at);
    } else if (nsr_frame() != s_step_frame && s_age < s_stride) s_age++;
    s_step_frame = nsr_frame();
    Step *a = &s_step[s_now ^ 1], *b = &s_step[s_now];
    if (step || (b->x == now.x && b->y == now.y)) {
        b->x = now.x;
        b->y = now.y;
        memcpy(b->pic, out, sizeof b->pic);
    }
    if (far_off(b->x - a->x) || far_off(b->y - a->y) || far_off(now.x - b->x) || far_off(now.y - b->y)) s_age = s_stride;
    if (s_age >= s_stride) return;
    s_mx = (a->x - b->x) * (s_stride - 1 - s_age) / s_stride;
    s_my = (a->y - b->y) * (s_stride - 1 - s_age) / s_stride;
    s_dx = s_mx + b->x - now.x;
    s_dy = s_my + b->y - now.y;
    if (strip || (!s_dx && !s_dy)) return;
    memcpy(now.pic, out, sizeof now.pic);
    const Step *from[3] = { &now, b, a };
    for (int r = 0; r < PITCH_LINES; r++)
        for (int c = 8; c < 256; c++)                       /* the console keeps the first eight columns */
            for (int i = 0; i < 3; i++) {
                int u = c - s_dx + from[i]->x - now.x, v = r - s_dy + from[i]->y - now.y;
                if (u < 8 || u > 255 || v < 0 || v >= PITCH_LINES) continue;        /* it did not see this place */
                out[r * 256 + c] = from[i]->pic[v * 256 + u];
                break;
            }
}

/* ---- the NES sprite pass ---------------------------------------------------------- */

static bool hooks_on(void)
{
    return nes_mod_set_function_hook_enabled("art.draw", 1) && nes_mod_set_function_hook_enabled("art.hide", 1) &&
           nes_mod_set_function_hook_enabled("art.dma", 1);
}

static int compose(uint32_t *out, int width, int height, int native_x0, const uint32_t *native, void *user);

static void art_compositor_on(void)
{
    cyc_render_capture_background(true);
    cyc_render_set_stock_compositing(true);
    cyc_render_set_compositor(compose, NULL);
}

bool nsr_motion(const char *how)
{
    s_smooth = !strcmp(how, "smooth");
    if (!s_smooth) return !strcmp(how, "steps");
    art_compositor_on();
    return hooks_on();
}

static bool s_all_sprites = true;

bool nsr_sprites_all(void) { return s_all_sprites; }
bool nsr_motion_smooth(void) { return s_smooth; }

bool nsr_sprites(const char *how)
{
    s_all_sprites = !strcmp(how, "all");
    if (!s_all_sprites) return !strcmp(how, "console");
    art_compositor_on();
    return hooks_on();
}

static const uint8_t *s_rom;                            /* PRG, then CHR */
static uint8_t  prg(unsigned bank, unsigned a) { return s_rom[bank * 0x2000 + (a & 0x1FFF)]; }

static bool figure_ready(void)
{
    if (!s_rom) {
        size_t n = cyc_mod_copy_cart_payload(NULL, 0);
        uint8_t *rom = n >= 0x40000 ? malloc(n) : NULL;
        if (!rom || cyc_mod_copy_cart_payload(rom, n) != n) { free(rom); return false; }
        s_rom = rom;
    }
    return true;
}

const uint8_t *art_rom(void) { return figure_ready() ? s_rom : NULL; }

static bool match_sprites(void) { return nsr_peek(0x052E) == 0x60 && nsr_peek(0x052F) == 0x61 && nsr_peek(0x0530) == 0x62; }

/* Observe the complete DMA list, once per machine frame. It includes the
 * other half of the field. A second draw, zoom or F4 never stamps a foot. */
void nsr_surface_frame(void)
{
#ifdef NESRECOMP_NET
    if (cyc_net_replaying()) return;
#endif
    const uint8_t *r=cyc_cpu_ram();
    if ((r[0xde]&128) || nsr_counter_hold()) return;
    if (!r[0x329] || r[0x507]>=GROUNDS) {
        if (surface_ticks()) nsr_surface_reset();
        return;
    }
    if (r[0xee] || !s_shown_valid || !match_sprites()) return;
    SurfaceBody body[13]={0};
    for(int i=0;i<13;i++) {
        const Man *m=&s_all.man[i];
        if (m->o.kind>2 || m->o.frame==0x7f || m->x<88 || m->x>936 ||
            m->far<40 || m->far>389) continue;
        if (i==12 && (nsr_keeper_flying() || nsr_cut.kind==KEEPER_SAVE ||
                      (r[0x408]&127)<3)) continue;
        body[i]=(SurfaceBody){(int16_t)m->x,(int16_t)(477-m->far),m->z,
                              m->o.frame,m->o.mirror};
    }
    surface_advance(body,r[0x507],(r[0x329]&127)==5);
}

/* The console holds the heads of two teams at once for the pairings the game has (0E:D273); for
 * any other it has tile bank 0, and nobody has a face. Those pieces, the tiles from $C0 on, come
 * from the player's own team's bank, where he is one of $0A-$0F. */
static bool unpaired(void) { return match_sprites() && !nsr_peek(0x0531) && figure_ready(); }

/* The ball is in every team's bank, but the looks of some special shots ($8E, $91, $8F and $95's
 * banana) only in the bank of the one team that has the shot; the console had them against no other. */
static uint8_t ball_bank(int frame, uint8_t bank)
{
    static const uint8_t TEAM[14] = { 0x08, 0x08, 0x0A, 0x0A, 0x0A, 0, 0, 0, 0, 0, 0x07, 0x07, 0x0C, 0x0C };
    uint8_t team = frame >= 0x16 && frame < 0x24 ? TEAM[frame - 0x16] : 0;
    return team || !bank ? prg(14, 0xD273 + (unsigned)team) : bank;
}
static bool ball_away(void)
{
    if (!s_shown_valid || !match_sprites() || !figure_ready()) return false;
    for (int i = 0; i < 64; i++)
        if (s_shown[i].obj == 12 && s_shown[i].kind == 2) return ball_bank(s_shown[i].frame, nsr_peek(0x0531)) != nsr_peek(0x0531);
    return false;
}

static const uint8_t *own_tile(const Owner *o, uint8_t tile)
{
    if (!s_shown_valid || tile < SHARED_TILES) return NULL;
    if (o->obj == 12) return s_rom + 0x20000 + ball_bank(o->kind == 2 ? o->frame : 0, nsr_peek(0x0531)) * 0x400 + (tile & 0x3F) * 16;
    if (o->obj > 12 || o->kind > 1) return NULL;
    uint8_t m = nsr_peek((uint16_t)(0x0451 + o->obj)), team = nsr_peek((uint16_t)(0x0508 + o->kind));
    if (team >= ORIGINAL_TEAMS) return NULL;
    if (m < 0x0A && tile < 0xED) tile = (uint8_t)(tile + (tile < 0xDE ? 18 : 9));        /* a head: two tiles and one */
    return s_rom + 0x20000 + prg(14, 0xD273 + (unsigned)team) * 0x400 + (tile & 0x3F) * 16;
}

/* Draw the frame's OAM over `out` (the background picture) by the console's rules: per line the
 * first 8 slots in index order whose rows cover it (all of them with --sprites all); the lowest slot
 * with an opaque pixel owns it; it shows unless its behind bit is set over an opaque background
 * pixel; columns 0-7 only when $2001 bit 2 was set on that line. */
static void draw_sprites(uint32_t *out, int first)
{
    const uint8_t *oam = cyc_render_oam(), *bgop = cyc_frame_bg_opaque();
    const int most = s_all_sprites ? 64 : 8;
    const bool lone = unpaired(), away = ball_away();
    int top[64], left[64];
    for (int s = 0; s < 64; s++) {
        int dx = 0, dy = 0;
        if (s_shown_valid && oam[4 * s] < 0xEF) glide(&s_shown[s], &dx, &dy);
        top[s] = oam[4 * s] + 1 + dy;
        left[s] = oam[4 * s + 3] + dx;
    }
    const int vx = s_dx, vy = s_dy;
    for (int y = first; y < 240; y++) {
        uint8_t mask = cyc_render_line_mask(y);
        /* Sprites show only where enabled, and were chosen during the line
         * before: with rendering off there, line y has none. */
        if (!(mask & 0x10) || y == 0 || !(cyc_render_line_mask(y - 1) & 0x18)) continue;
        int tall = cyc_render_line_sprite16(y) ? 16 : 8;
        uint16_t table = cyc_render_line_sprite_table(y);
        int sel[64], n = 0;
        for (int s = 0; s < 64 && n < most; s++) {
            int r = y - top[s];
            if (r >= 0 && r < tall && (y < SPRITE_LINES || top[s] == oam[4 * s] + 1)) sel[n++] = s;
        }
        uint8_t taken[256] = { 0 };
        for (int k = 0; k < n; k++) {
            const uint8_t *e = oam + 4 * sel[k];
            uint8_t tile = e[1], attr = e[2];
            int x0 = left[sel[k]], y0 = top[sel[k]], row = y - y0;
            if (attr & 0x80) row = tall - 1 - row;
            uint16_t pat;
            if (tall == 16) { pat = (uint16_t)(((tile & 1) ? 0x1000 : 0) + (tile & 0xFE) * 16 + (row >= 8 ? 16 : 0)); row &= 7; }
            else pat = (uint16_t)(table + tile * 16);
            const uint8_t *t = lone || (away && s_shown[sel[k]].obj == 12) ? own_tile(&s_shown[sel[k]], tile) : NULL;
            uint8_t lo = t ? t[row] : cyc_render_chr((uint16_t)(pat + row)), hi = t ? t[row + 8] : cyc_render_chr((uint16_t)(pat + row + 8));
            for (int c = 0; c < 8; c++) {
                int x = x0 + c;
                if (x > 255) break;
                if (x < 0) continue;
                if (x < 8 && !(mask & 0x04)) continue;
                if (taken[x]) continue;
                int col = (attr & 0x40) ? 7 - c : c;    /* column within the piece */
                int bit = 7 - col;
                int v = ((lo >> bit) & 1) | (((hi >> bit) & 1) << 1);
                if (!v) continue;
                uint32_t colour = cyc_render_color(16 + (attr & 3) * 4 + v);
                taken[x] = 1;
                if ((attr & 0x20) && y >= vy && y - vy < 240 && x >= vx && x - vx < 256 && bgop[(y - vy) * 256 + x - vx]) continue;
                out[y * 256 + x] = colour;
            }
        }
    }
}

/* ---- a player drawn from the game's own animation data ----------------------------- */

typedef struct { uint32_t *out; int w, h, x, y, size; bool right; } Canvas;
static void dot(const Canvas *c, int dx, int dy, uint32_t colour)       /* from the soles' middle; art looks left */
{
    int x0 = c->x + (c->right ? -1 - dx : dx) * c->size, y0 = c->y + dy * c->size;
    for (int y = y0 < 0 ? 0 : y0; y < y0 + c->size && y < c->h; y++)
        for (int x = x0 < 0 ? 0 : x0; x < x0 + c->size && x < c->w; x++) c->out[y * c->w + x] = colour;
}

static uint8_t  meta(unsigned a) { return s_rom[0x10000 + (a - 0x8000)]; }      /* 8K banks 08 and 09 */
static unsigned meta16(unsigned a) { return meta(a) | (unsigned)meta(a + 1) << 8; }

typedef struct {
    int member, team;                                   /* his row; the team he is drawn as */
    uint8_t head, kit[6], bank;                         /* the tiles from C0 up: 0, his own team's */
} Figure;

static void piece(const Canvas *c, const Figure *f, uint8_t tile, uint8_t attr, int dx, int dy)
{
    static const uint16_t FLAG3 = 1 << 4 | 1 << 7 | 1 << 9 | 1 << 2 | 1 << 6 | 1 << 11, FLAG7 = 1 << 2 | 1 << 6 | 1 << 11;   /* 0E:DD93 */
    if (tile < 2 && f->head) tile = (uint8_t)(0xBE + 2 * f->head + tile);
    else if (tile == 2 && f->head) tile = (uint8_t)(0xDD + f->head);
    else if ((tile == 3 && FLAG3 >> f->team & 1) || (tile > 3 && tile < 8 && FLAG7 >> f->team & 1)) tile = (uint8_t)(tile + 0xEA);
    const uint8_t banks[4] = { 0x60, 0x61, 0x62, f->bank ? f->bank : prg(14, 0xD273 + (unsigned)f->team) };
    const uint8_t *t = s_rom + 0x20000 + banks[tile >> 6] * 0x400 + (tile & 0x3F) * 16;
    for (int i = 0; i < 64; i++) {
        int row = attr & 0x80 ? 7 - i / 8 : i / 8, col = attr & 0x40 ? 7 - i % 8 : i % 8;
        int v = (t[row] >> (7 - col) & 1) | (t[row + 8] >> (7 - col) & 1) << 1;
        if (!v) continue;
        uint8_t nes = f->kit[3 * (attr & 1) + v - 1];
        dot(c, dx - 4 + i % 8, i / 8 - dy, cyc_render_color_value(nes));
    }
}

static void record(const Canvas *c, const Figure *f, unsigned p)
{
    uint8_t n;
    while ((n = meta(p)) != 0) {
        if (n == 0xFF) { record(c, f, meta16(p + 1)); p += 3; continue; }
        bool each = n == 0xFE;
        unsigned at = p + 1;                            /* one attribute, or a list of them */
        if (each) { n = meta(p + 1); at = meta16(p + 2); p += 2; }
        unsigned tiles = meta16(p + 2), place = meta16(p + 4);
        for (unsigned i = 0; i < n; i++)
            piece(c, f, meta(tiles + i), meta(at + (each ? i : 0)), (int8_t)meta(place + 2 * i), (int8_t)meta(place + 2 * i + 1));
        p += 6;
    }
}

static void draw_figure(const Canvas *c, const Figure *f, int frame) { record(c, f, meta16(0x8032 + 2 * (unsigned)frame)); }

/* One of a side's players in the match now, `row` as $0451 has it, in the picture's own colours. */
static void art_fielder_w(uint32_t *out, int w, int h, int side, int row, int frame, bool right, int x, int y)
{
    if (!figure_ready()) return;
    Figure f = { row, cyc_cpu_ram()[0x0508 + side], 0, { 0 }, 0 };
    if (row & 0x80) f.member = row & 0x7F;
    else if (f.team) f.member = row >= 0x0A ? row - 0x0A : row - 1;
    if (f.member < 0 || f.member >= 24 || f.team >= ORIGINAL_TEAMS) return;
    f.head = (uint8_t)(f.team ? 0x0A + f.member % 6 : f.member % 10);
    for (int i = 0; i < 6; i++) f.kit[i] = cyc_render_palette(0x11 + 8 * side + i + i / 3);
    const Canvas c = { out, w, h, x, y, 1, right };          /* the status bar begins there */
    draw_figure(&c, &f, frame);
}

static void art_fielder(uint32_t *out, int side, int row, int frame, bool right, int x, int y)
{
    art_fielder_w(out, 256, SPRITE_LINES, side, row, frame, right, x, y);
}

/* A ball (kind 2), a shadow or a number (3), as the game draws it. */
static void thing(const Canvas *c, int kind, int frame)
{
    Figure f = { .bank = ball_bank(kind == 2 ? frame : 0, nsr_peek(0x0531)) };      /* the pairings' balls differ in a few pixels */
    for (int i = 0; i < 6; i++) f.kit[i] = cyc_render_palette(0x11 + i + i / 3);
    record(c, &f, meta16(meta16(0x8020 + 2 * (unsigned)kind) + 2 * (unsigned)frame));
}

static int nearer(const void *a, const void *b) { return ((const Man *)b)->far - ((const Man *)a)->far; }

/* Everybody on a picture of the pitch `pan` columns further right. */
static void draw_all(uint32_t *out, int pan)
{
    Man men[13];
    if (!figure_ready()) return;
    memcpy(men, s_all.man, sizeof men);
    qsort(men, 13, sizeof men[0], nearer);
    for (const Man *m = men; m < men + 13; m++) {
        const Owner *o = &m->o;
        const Went *w = &s_went[o->obj % 13];
        const int age = (int)(nsr_frame() - w->since), left = s_smooth && age >= 0 && age < s_stride ? s_stride - 1 - age : 0;
        if (o->kind > 2 || o->frame == 0x7F) continue;
        Canvas c = { out, 256, SPRITE_LINES, o->x - pan + s_mx + w->dx * left / s_stride, o->line + m->z + s_my - w->dy * left / s_stride, 1, false };
        if (c.x < -40 || c.x > 296) continue;
        if (m->up) thing(&c, 3, 0);
        c.y -= m->z + w->dz * left / s_stride;
        if (o->kind < 2 && m->marks & 0x40) { Canvas n = c; n.y -= 0x22; thing(&n, 3, 1 + (m->marks & 1)); }
        if (o->kind == 2) { c.right = o->mirror; thing(&c, 2, o->frame); }
        else if (o->frame < FRAMES) art_fielder(out, o->kind, m->row, o->frame, o->mirror, c.x, c.y);
    }
}

static void object_world(int i, int *wx, int *wy, int *wz);
static void power_ball(uint32_t *out, int width, int height, int cam_x, int cam_y)
{
    if (!nsr_cut.kind || nsr_cut.age <= nsr_cut_length() || s_all.man[12].o.kind != 2) return;
    int x, y, z;
    object_world(12, &x, &y, &z);
    nsr_counter_ball(out, width, height, x - cam_x, y - z - cam_y);
}

/* Project each changing pose separately onto the ice, behind all players.
 * A high ball's reflection separates from its shadow and loses contrast. */
static void reflection(uint32_t *out,int width,int height,int x,int y,int z,const Man *m)
{
    enum { SIDE=48, BASE=38 };
    uint32_t img[SIDE*SIDE]={0};
    const Owner *o=&m->o;
    if (z>32 || y>=height || y< -34 || o->frame>=FRAMES) return;
    if (o->kind==2) {
        Canvas c={img,SIDE,SIDE,SIDE/2,BASE,1,o->mirror};
        thing(&c,2,o->frame);
    } else art_fielder_w(img,SIDE,SIDE,o->kind,m->row,o->frame,o->mirror,SIDE/2,BASE);
    if (z<0) z=0;
    int start=y+z/2;
    for(int j=0;j<18;j++) {
        int py=start+j;
        if((unsigned)py>=(unsigned)height) continue;
        int a=(18-j)*(42-z)/9;
        for(int i=0;i<SIDE;i++) {
            uint32_t c=img[(BASE-1-j*2)*SIDE+i];
            int px=x+i-SIDE/2;
            if(!c || (unsigned)px>=(unsigned)width) continue;
            uint32_t *p=out+py*width+px;
            *p=wash(*p,wash(c,0x4199e3,67),a);
        }
    }
}

/* Paint shadows onto the material before any boots or flying effects. */
static void ground_shadows(uint32_t *out,int width,int height,int cam_x,int cam_y,bool net)
{
    bool ice=nsr_peek(0x507)==FROST;
    for(int i=0;i<13;i++) {
        const Owner *o=&s_all.man[i].o;
        if(o->kind>2 || o->frame==0x7f ||
           (i==12 && (net || nsr_keeper_flying() || nsr_cut.kind==KEEPER_SAVE))) continue;
        int x,y,z;
        object_world(i,&x,&y,&z);
        x-=cam_x; y-=cam_y;
        if (ice && x>=-24 && x<width+24)
            reflection(out,width,height,x,y,z,&s_all.man[i]);
        x+=2;
        int r=i==12?6:11;
        if(x< -r || x>=width+r) continue;
        int strength=ice?100:137;
        if(z>5) strength-=z>60?55:z*9/10;
        for(int v=-3;v<=3;v++) {
            if((unsigned)(y+v)>=(unsigned)height) continue;
            for(int u=-r;u<=r;u++) {
                if((unsigned)(x+u)>=(unsigned)width) continue;
                int d=u*u*128/(r*r)+v*v*12;
                if(d>=128) continue;
                uint32_t *p=out+(y+v)*width+x+u;
                *p=wash(*p,ice?0x113b6a:0x071a2f,strength*(128-d)/128);
            }
        }
    }
}

/* Everybody on a pitch viewed from absolute ground-map coordinates (cam_x, cam_y). */
static void draw_all_at(uint32_t *out, int width, int height, int cam_x, int cam_y)
{
    Man men[13];
    if (!figure_ready()) return;
    memcpy(men, s_all.man, sizeof men);
    qsort(men, 13, sizeof men[0], nearer);
    bool flight=nsr_keeper_flying();
    weather(out,width,height,cam_x,cam_y,nsr_peek(0x507));
    surface_paint(out,width,height,cam_x,cam_y,nsr_peek(0x507));
    surface_splashes(out,width,height,cam_x,cam_y,stands_now()->rain);
    int right, contact_y;
    int contact=nsr_goal_contact(&right,&contact_y);
    ground_shadows(out,width,height,cam_x,cam_y,contact!=0);
    if (contact) pitch_net_contact(out,width,height,cam_x,cam_y,right,contact_y,contact);
    if (flight) {
        int x,y;
        object_world(12,&x,&y,NULL);
        nsr_keeper_pitch(out,width,height,x,y,cam_x,cam_y);
        if (nsr_keeper.impact) nsr_keeper_net(out,width,height,cam_x,cam_y);
    }
    for (const Man *m = men; m < men + 13; m++) {
        const Owner *o = &m->o;
        if (contact && o->obj==12) continue;
        /* Use the ball's place in the same depth sort as all 12 players.
         * The goal reaction belongs to the ground pass, behind the keeper. */
        if (o->obj==12 && o->kind==2 && nsr_cut.kind==KEEPER_SAVE) {
            /* The camera can be up to one update behind the catch. Bring
             * the last projected ball into the gloves during the wipe. */
            int x,y,z,gx,gy,gz;
            object_world(12,&x,&y,&z);
            object_world(5+6*nsr_cut.left,&gx,&gy,&gz);
            int blend=nsr_cut.age<5?nsr_cut.age:5;
            int tx=gx+(nsr_cut.left?-9:9), ty=gy-gz-12;
            Canvas c={out,width,height,x+(tx-x)*blend/5-cam_x,
                      y-z+(ty-y+z)*blend/5-cam_y,1,false};
            if (o->frame!=0x7F) thing(&c,2,o->frame);
            continue;
        }
        if (flight && o->obj==12 && o->kind==2) {
            int x,y,z;
            object_world(12,&x,&y,&z);
            if (!nsr_keeper.impact)
                nsr_keeper_run(out,width,height,x-cam_x,y-cam_y,z,cam_x);
            continue;
        }
        if (o->kind > 2 || o->frame == 0x7F) continue;
        const Went *w = &s_went[o->obj % 13];
        const int age = (int)(nsr_frame() - w->since), left = s_smooth && age >= 0 && age < s_stride ? s_stride - 1 - age : 0;
        const int wx = m->x + w->dx * left / s_stride;
        const int wy = 477 - (m->far + w->dy * left / s_stride);
        Canvas c = { out, width, height, wx - cam_x, wy - cam_y, 1, false };
        if (c.x < -40 || c.x > width + 40) continue;
        c.y -= m->z + w->dz * left / s_stride;
        if (o->kind < 2 && m->marks & 0x40) { Canvas n = c; n.y -= 0x22; thing(&n, 3, 1 + (m->marks & 1)); }
        if (o->kind == 2) { c.right = o->mirror; thing(&c, 2, o->frame); }
        else if (o->frame < FRAMES) {
            art_fielder_w(out, width, height, o->kind, m->row, o->frame, o->mirror, c.x, c.y);
            if (o->obj<12 && c.y==wy-cam_y)
                surface_boot(out,width,height,c.x,c.y,o->obj);
        }
    }
    if (contact) return;
    if (!flight) power_ball(out, width, height, cam_x, cam_y);
    else for (int i=0;i<12;++i) if(nsr_keeper.hit[i]) {
        int x,y,z;
        object_world(i,&x,&y,&z);
        nsr_keeper_hit(out,width,height,x-cam_x,y-z-cam_y-14,i);
    }
}

/* ---- independent per-player camera (presentation-only, never writes machine state) ---- */

typedef enum { CAM_AUTO, CAM_SELF, CAM_BALL, CAM_P1, CAM_P2 } CameraMode;
static CameraMode    s_cam_mode = CAM_AUTO;
static bool          s_cam_flipped, s_cam_init;
static float         s_cam_x, s_cam_y;
static unsigned long s_cam_frame;
static int           s_cam_width, s_cam_phase = -1;

static int camera_slot(void)
{
    int online = nsr_online_slot(), want = -1;
    switch (s_cam_mode) {
    case CAM_AUTO: want = online; break;
    case CAM_SELF: want = online >= 0 ? online : 0; break;
    case CAM_BALL: want = -1; break;
    case CAM_P1:   want = 0; break;
    case CAM_P2:   want = 1; break;
    }
    if (s_cam_flipped) return want >= 0 ? -1 : (online >= 0 ? online : 0);
    return want;
}

bool nsr_camera_own(void) { return camera_slot() >= 0; }

bool nsr_camera(const char *how)
{
    if (!strcmp(how, "auto")) s_cam_mode = CAM_AUTO;
    else if (!strcmp(how, "self") || !strcmp(how, "own")) s_cam_mode = CAM_SELF;
    else if (!strcmp(how, "ball") || !strcmp(how, "shared") || !strcmp(how, "console")) s_cam_mode = CAM_BALL;
    else if (!strcmp(how, "p1")) s_cam_mode = CAM_P1;
    else if (!strcmp(how, "p2")) s_cam_mode = CAM_P2;
    else return false;
    s_cam_flipped = false;
    s_cam_init = false;
    if (s_cam_mode != CAM_BALL) { art_compositor_on(); return hooks_on(); }
    return true;
}

void nsr_camera_ready(void)
{
    if (nsr_online() || s_cam_mode != CAM_BALL || s_cam_flipped) {
        art_compositor_on();
        hooks_on();
    }
}

void nsr_camera_toggle(void)
{
    s_cam_flipped = !s_cam_flipped;
    if (camera_slot() >= 0) { art_compositor_on(); hooks_on(); }
}

static int find_player(int slot)
{
    for (int i = 0; i < 12; i++)
        if ((nsr_peek((uint16_t)(0x0439 + i)) & 0x41) == (0x40 | (slot & 1))) return i;
    return -1;
}

static void object_world(int i, int *wx, int *wy, int *wz)
{
    const Man *m = &s_all.man[i];
    const Went *w = &s_went[i];
    const int age = (int)(nsr_frame() - w->since);
    const int left = s_smooth && age >= 0 && age < s_stride ? s_stride - 1 - age : 0;
    const bool valid = m->o.kind <= 2;
    int x = valid ? m->x : pos(0x43, 0x51, (uint8_t)i);
    int far = valid ? m->far : pos(0x6D, 0x7B, (uint8_t)i);
    int z = valid ? m->z : (int16_t)pos(0x97, 0xA5, (uint8_t)i);
    *wx = x + w->dx * left / s_stride;
    *wy = 477 - (far + w->dy * left / s_stride);
    if (wz) *wz = z + w->dz * left / s_stride;
}

/* A top-down marker uses the same interpolated ground contact as the sprite.
 * In console-only modes there may be no captured list. */
bool nsr_hud_marker(int i, int *x, int *y, bool *selected)
{
    const Man *m = &s_all.man[i];
    if (s_shown_valid && m->o.kind <= 2 && m->o.frame != 0x7f && m->x) {
        object_world(i,x,y,NULL);
        *selected = (m->marks & 0x40) != 0;
    } else {
        if ((nsr_peek(0xc0+i) & 0x7f) == 0x7f) return false;
        *x = pos(0x43,0x51,(uint8_t)i);
        *y = 477 - pos(0x6d,0x7b,(uint8_t)i);
        *selected = (nsr_peek(0x439+i) & 0x40) != 0;
    }
    return *x > 0 && *x < PITCH_W && *y > 0 && *y < PITCH_H;
}

#ifdef __wasm__
/* Dedicated ball camera. Recompose the world even if the scorer and net
 * are outside the player's viewport. No HUD and no change to live camera. */
__attribute__((export_name("replayCam"))) const uint32_t *replay_cam(void)
{
    enum { WIDTH=320, HEIGHT=180 };
    static uint32_t reel[WIDTH*HEIGHT];
    if (!s_shown_valid || !match_sprites() || !figure_ready()) return NULL;
    int x,y,z;
    object_world(12,&x,&y,&z);
    if (x<=0 || x>=PITCH_W || y<=0 || y>=PITCH_H) return NULL;
    int cx=x-WIDTH/2, cy=y-z/2-HEIGHT/2-8;
    if (cx<0) cx=0;
    if (cx>PITCH_W-WIDTH) cx=PITCH_W-WIDTH;
    if (cy<0) cy=0;
    if (cy>PITCH_H-HEIGHT) cy=PITCH_H-HEIGHT;
    if (!pitch_area(reel,WIDTH,HEIGHT,cx,cy)) return NULL;
    draw_all_at(reel,WIDTH,HEIGHT,cx,cy);
    for(int i=0;i<WIDTH*HEIGHT;i++) {
        uint32_t c=reel[i];
        reel[i]=0xff000000u | (c&0xff00) | ((c&255)<<16) | ((c>>16)&255);
    }
    return reel;
}

/* A rival gets a personal widescreen view, with the same player markers,
 * sprite positions and edge arrow as the human camera. Sample the last
 * presented poses, never the game's next update or its possession flags. */
__attribute__((export_name("rivalView"))) const int16_t *rival_view(int side)
{
    enum { WIDTH = 609, HEIGHT = 276 };
    static int16_t view[13][4];
    if (!s_shown_valid || !pitch_screen(0,0,NULL,NULL)) return NULL;
    int self = -1;
    for (int i = 0; i < 12; ++i)
        if (s_all.man[i].o.kind < 2 && (s_all.man[i].marks & 0x41) == (0x40 | side)) self = i;
    if (self < 0) return NULL;
    int px,py;
    object_world(self,&px,&py,NULL);
    int cx = px - WIDTH/2, cy = py - HEIGHT/2 - 12;
    if (cx < 0) cx = 0;
    if (cx > PITCH_W-WIDTH) cx = PITCH_W-WIDTH;
    if (cy < 0) cy = 0;
    if (cy > PITCH_H-HEIGHT) cy = PITCH_H-HEIGHT;
    for (int i = 0; i < 13; ++i) {
        const Man *m = &s_all.man[i];
        int16_t *v = view[i];
        v[0] = -1;
        if (m->o.kind > 2 || m->o.frame == 0x7F) continue;
        int x,y,z;
        object_world(i,&x,&y,&z);
        bool outside = x < cx || x >= cx+WIDTH || y-z < cy || y-z >= cy+HEIGHT;
        if (outside && i != 12) continue;
        if (outside) {
            /* Only the on-screen edge, never an off-screen distance. */
            y -= z;
            x = x < cx ? cx : x >= cx+WIDTH ? cx+WIDTH-1 : x;
            y = y < cy ? cy : y >= cy+HEIGHT ? cy+HEIGHT-1 : y;
            z = 0;
        }
        v[0] = outside ? 4 : i == self ? 3 : m->o.kind;
        v[1] = x & ~3;
        v[2] = y & ~3;
        v[3] = m->up && !outside ? z & ~3 : 0;
    }
    return &view[0][0];
}
#endif

static void put_px(uint32_t *out, int w, int height, int x, int y, uint32_t c)
{
    if (x >= 0 && x < w && y >= 0 && y < height) out[y * w + x] = c;
}

/* Crisp retro arrow on the viewport edge when the ball is outside our personal camera. */
static void draw_ball_arrow(uint32_t *out, int width, int height, int bx, int by)
{
    const int pad_x = width <= 256 ? 12 : 6, pad_y = width <= 256 ? 10 : 6;
    if (bx >= pad_x && bx < width - pad_x && by >= pad_y && by < height - pad_y) return;
    static const char *const L[7] = { "   ## ", "  #OO#", " #OWO#", "#OWWO#", " #OWO#", "  #OO#", "   ## " };
    static const char *const U[6] = { "   #   ", "  #O#  ", " #OWO# ", "#OWWWO#", "#OOOOO#", " ##### " };
    int ax, ay, dir = 0;                                /* 0 left, 1 right, 2 up, 3 down */
    if (bx < pad_x) dir = 0, ax = pad_x + 2, ay = by;
    else if (bx >= width - pad_x) dir = 1, ax = width - pad_x - 8, ay = by;
    else if (by < pad_y) dir = 2, ax = bx - 3, ay = pad_y + 2;
    else dir = 3, ax = bx - 3, ay = height - pad_y - 8;
    if (dir < 2) {
        if (ay < pad_y + 4) ay = pad_y + 4;
        if (ay > height - pad_y - 4) ay = height - pad_y - 4;
        for (int r = 0; r < 7; r++)
            for (int c = 0; c < 6; c++) {
                char ch = L[r][dir ? 5 - c : c];
                if (ch != ' ') put_px(out, width, height, ax + c, ay - 3 + r, ch == '#' ? 0xFF000000u : ch == 'O' ? 0xFFFFD830u : 0xFFFFFFFFu);
            }
    } else {
        if (ax < pad_x + 4) ax = pad_x + 4;
        if (ax > width - pad_x - 10) ax = width - pad_x - 10;
        for (int r = 0; r < 6; r++)
            for (int c = 0; c < 7; c++) {
                char ch = U[dir == 3 ? 5 - r : r][c];
                if (ch != ' ') put_px(out, width, height, ax + c, ay + r, ch == '#' ? 0xFF000000u : ch == 'O' ? 0xFFFFD830u : 0xFFFFFFFFu);
            }
    }
}

static bool steady_frame(void);
static int  picture(uint32_t *out, bool strip);

/* A fast shot can outrun the cartridge scroll, especially at 1x. Ease the
 * projected view just far enough to see the back of the net. Keep the normal
 * camera state intact so zoom, skipped frames and rollback cannot compound it. */
static bool frame_goal(int *cx,int *cy,int w,int h)
{
    int right,y;
    int age=nsr_goal_contact(&right,&y);
    if (!age) return false;
    int t=age<6?age:6, weight=t*(12-t);
    int margin=right?PITCH_W-w-*cx:*cx;
    if (margin>72) *cx+=(right?1:-1)*((margin-72)*weight/36);
    int bottom=304-h;
    int target=*cy<bottom?bottom:*cy>156?156:*cy;
    *cy+=(target-*cy)*weight/36;
    return true;
}

static bool track_personal_camera(int width)
{
    int slot = camera_slot();
    if (slot < 0 || !steady_frame() || !match_sprites() || !pitch_screen(0, 0, NULL, NULL) || !s_shown_valid || !figure_ready())
        return 0;
    int p_idx = find_player(slot);
    if (p_idx < 0 && !s_cam_init) return 0;

    int min_x = width <= 256 ? 72 : 0;
    int max_x = width <= 256 ? 696 : PITCH_W - width;
    if (max_x < min_x) min_x = max_x = 0;
    const int min_y = 64, max_y = 224;                  /* matches the game's $D7 clamp [16, 176] */

    int phase = nsr_peek(0x0329) & 0x7F;
    bool has_ball = s_all.man[12].o.kind == 2 && s_all.man[12].o.frame != 0x7F;
    int ball_x = 0, ball_y = 0, ball_z = 0;
    if (has_ball) object_world(12, &ball_x, &ball_y, &ball_z);

    float tx = s_cam_x, ty = s_cam_y;
    if ((phase == 4 || p_idx < 0 || nsr_cut.kind>=KEEPER_SHOT) && has_ball) {
        tx = (float)(ball_x - width / 2);
        ty = (float)(ball_y - PITCH_LINES / 2 - 12);
    } else if (p_idx >= 0) {
        int px, py;
        object_world(p_idx, &px, &py, NULL);
        int lead = 0;
        if (has_ball) {
            int lim = width / 6;
            lead = (ball_x - px) / 5;
            if (lead < -lim) lead = -lim;
            if (lead > lim) lead = lim;
        }
        tx = (float)(px + lead - width / 2);
        ty = (float)(py - PITCH_LINES / 2 - 12);
    }
    if (tx < (float)min_x) tx = (float)min_x;
    if (tx > (float)max_x) tx = (float)max_x;
    if (ty < (float)min_y) ty = (float)min_y;
    if (ty > (float)max_y) ty = (float)max_y;

    unsigned long f = nsr_frame();
    bool reset = !s_cam_init || f < s_cam_frame || f - s_cam_frame > 10 || s_cam_width != width ||
                 (phase == 0 && s_cam_phase != 0);
    if (reset) {
        s_cam_x = tx;
        s_cam_y = ty;
        s_cam_init = true;
    } else if (f != s_cam_frame) {
        s_cam_x += (tx - s_cam_x) * 0.22f;
        s_cam_y += (ty - s_cam_y) * 0.22f;
    }
    if (s_cam_x < (float)min_x) s_cam_x = (float)min_x;
    if (s_cam_x > (float)max_x) s_cam_x = (float)max_x;
    if (s_cam_y < (float)min_y) s_cam_y = (float)min_y;
    if (s_cam_y > (float)max_y) s_cam_y = (float)max_y;
    s_cam_frame = f;
    s_cam_width = width;
    s_cam_phase = phase;
    return true;
}

/* When the entire sprite band will be replaced by world art, only the
 * lower (orders and clock) lines of the native composition survive. */
static bool strip_only(void)
{
    for (int y=0; y<SPRITE_LINES; ++y) if (!pitch_line(y)) return false;
    return true;
}

static int personal_camera(uint32_t *out, int width, int x0, const uint32_t *native)
{
    static uint32_t mid[256 * 240];
    if (!track_personal_camera(width)) return 0;
    bool has_ball = s_all.man[12].o.kind == 2 && s_all.man[12].o.frame != 0x7F;
    int cx = (int)(s_cam_x + 0.5f), cy = (int)(s_cam_y + 0.5f);
    bool scored=frame_goal(&cx,&cy,width,PITCH_LINES);
    if (!pitch_render(out, width, cx, cy)) return 0;

    if (!picture(mid,strip_only())) memcpy(mid, native, sizeof mid);
    for (int y = 0; y < 240; y++) {
        if (pitch_line(y)) continue;
        if (width == 256) memcpy(out + y * 256, mid + y * 256, 256 * 4);
        else if (y < 230) memcpy(out + y * width + x0 + 8, mid + y * 256 + 8, 248 * 4);
    }
    draw_all_at(out, width, SPRITE_LINES, cx, cy);
    if (!scored && has_ball) {
        int x,y,z;
        object_world(12,&x,&y,&z);
        draw_ball_arrow(out, width, PITCH_LINES, x - cx, y - z - cy);
    }
    return 1;
}

/* The zoomed camera replaces the whole field. Advance the same camera
 * and motion history, but generate the stadium only once. The HUD reads
 * the original 256-wide orders strip. Menus still use cyc_render_present. */
const uint32_t *nsr_pitch_view(uint32_t *out, int width, int height, int view_width)
{
    int sx, sy;
    if (!s_shown_valid || !match_sprites() || !steady_frame() || !pitch_line(0) ||
        !pitch_screen(0, PITCH_H, &sx, &sy) || !figure_ready() || height > PITCH_H) return NULL;
    static uint32_t orders[256*240];
    bool own = track_personal_camera(view_width);
    const uint32_t *strip = picture(orders,true) ? orders : cyc_frame_argb();
    int cx = (own ? (int)(s_cam_x + 0.5f) + s_cam_width / 2 : 128 - sx - s_dx) - width / 2;
    int cy = (own ? (int)(s_cam_y + 0.5f) : -sy - s_dy) + PITCH_LINES / 2 - height / 2;
    /* Spend a little of the expanded camera's spare margin on the far
     * stand. Release it smoothly when play moves down the near flank. */
    if (height>=260 && cy<152) {
        int spare=(height-234)/2, rise=(152-cy)/2;
        if (rise>(cy+16)/4) rise=(cy+16)/4;
        cy-=rise<spare?rise:spare;
        /* An establishing view for the stationary kickoff. Ease back as
         * play resumes. Do not change magnification or controller input. */
        int open=(int)stands_now()->opening;
        cy-=32*open*open*(768-2*open)/(256*256*256);
    }
    if (width >= PITCH_W) cx = (PITCH_W - width) / 2;
    else if (cx < 0) cx = 0;
    else if (cx > PITCH_W - width) cx = PITCH_W - width;
    if (cy < 0) cy = 0;
    if (cy > PITCH_H - height) cy = PITCH_H - height;
    bool scored=frame_goal(&cx,&cy,width,height);
    if (!pitch_area(out, width, height, cx, cy)) return NULL;
    draw_all_at(out, width, height, cx, cy);
    if (!scored && own && s_all.man[12].o.kind == 2 && s_all.man[12].o.frame != 0x7F) {
        int x, y, z;
        object_world(12, &x, &y, &z);
        draw_ball_arrow(out, width, height, x - cx, y - z - cy);
    }
    return strip;
}

/* ---- compositor ------------------------------------------------------------------- */

/* Whether rendering stays on (or off) on every line of the frame. A line's
 * mask is the one it started with; when the game switches rendering during a
 * frame (between screens), the dot it did so is not known here, so such a frame
 * is left to the native picture rather than rebuilt. */
static bool steady_frame(void)
{
    bool on = (cyc_render_line_mask(0) & 0x18) != 0;
    for (int y = 1; y < 240; y++)
        if (((cyc_render_line_mask(y) & 0x18) != 0) != on) return false;
    return true;
}

/* With a wide view the console's first lines, which may still be those of the other edge, are
 * drawn from the ground as the parts beside them are. */
static bool s_wide;
static void top(uint32_t *out)
{
    static uint32_t ground[256 * 240];
    for (int y = 0; y < 8 && pitch_line(y); y++)
        if (y || pitch_ground(ground)) memcpy(out + y * 256, ground + y * 256, 256 * 4);
}

/* The console has no sprite that begins above the picture: men lose what hangs over its edge. */
static void edges(uint32_t *out)
{
    static uint32_t all[256 * 240];
    memcpy(all, out, sizeof all);
    draw_all(all, 0);
    for (int y = 0; y < SPRITE_LINES; y++)
        if (y < 8 || y >= SPRITE_LINES - 8) memcpy(out + y * 256 + 8, all + y * 256 + 8, 248 * 4);
}

static int picture(uint32_t *out, bool strip)
{
    if (!steady_frame()) return 0;
    if (!unpaired() && !s_all_sprites && !s_smooth && !ball_away()) return 0;
    if (!cyc_render_background(out)) return 0;
    if (s_wide) top(out);
    glide_view(out,strip);
    if (strip) {
        draw_sprites(out,SPRITE_LINES);
        return 1;
    }
    pitch_shift(s_dx, s_dy);
    if (s_all_sprites && match_sprites())
        for (int i = 0; i < s_lost.n; i++) {
            const Lost *m = &s_lost.man[i];
            art_fielder(out, m->obj >= 6, m->row, m->frame, m->right, m->x + s_mx, m->y + s_my);
        }
    if (s_all_sprites && match_sprites() && pitch_screen(0, 0, NULL, NULL)) edges(out);
    draw_sprites(out,0);
    pitch_shift(0, 0);
    return 1;
}

/* The pitch on both sides of the console's picture: its ground and everybody on it, from the
 * places the game has them at. The view stops at the pitch's ends; the status bar stays in the
 * middle. The console's outer columns may hold tiles of the other edge: they are drawn anew. */
enum { EDGE = 16, STRIP = 256 - 2 * EDGE };
static int wide(uint32_t *out, int width, int x0, const uint32_t *native)
{
    static uint32_t mid[256 * 240], strip[256 * 240];
    int cam;
    if (!match_sprites() || !pitch_screen(0, 0, &cam, NULL)) return 0;
    const int pitch = PITCH_W;
    s_wide = true;
    int ok = picture(mid,false);
    s_wide = false;
    if (!ok) memcpy(mid, native, sizeof mid);
    int left = -cam - x0;
    left = left < 0 ? 0 : left > pitch - width ? pitch - width : left;
    int at = -cam - left;                                               /* where the console's picture stands in this one */
    for (int y = 0; y < 240; y++)
        if (pitch_line(y)) memcpy(out + y * width + at + EDGE, mid + y * 256 + EDGE, STRIP * 4);
        else if (y < 230) memcpy(out + y * width + x0 + 8, mid + y * 256 + 8, 248 * 4);       /* the rest of it is backdrop */
    for (int x = at + EDGE - (at + EDGE + STRIP - 1) / STRIP * STRIP; x < width; x += STRIP) {
        if (x == at + EDGE) continue;                               /* columns x to x + STRIP - 1 */
        int pan = x - at - EDGE;
        pitch_shift(s_dx, s_dy);
        pitch_pan(pan);
        if (!pitch_ground(strip)) { pitch_pan(0); pitch_shift(0, 0); return 0; }
        draw_all(strip, pan);
        pitch_pan(0);
        pitch_shift(0, 0);
        int first = x < 0 ? -x : 0, end = x + STRIP > width ? width - x : STRIP;
        if (first >= end) continue;
        for (int y = 0; y < 240; y++)
            if (pitch_line(y)) memcpy(&out[y * width + x + first], &strip[y * 256 + EDGE + first],
                                      (size_t)(end - first) * sizeof *out);
    }
    return 1;
}

bool nsr_view(const char *how)
{
    static const struct { const char *name; int mode; } VIEWS[] = {
        { "narrow", NES_VIDEO_STOCK }, { "wide", NES_VIDEO_16_9 }, { "21:9", NES_VIDEO_21_9 }, { "32:9", NES_VIDEO_32_9 },
        { "fit", NES_VIDEO_FIT } };
    for (unsigned i = 0; i < sizeof VIEWS / sizeof VIEWS[0]; i++) {
        if (strcmp(how, VIEWS[i].name)) continue;
        cyc_video_set_mode(VIEWS[i].mode);
        if (!VIEWS[i].mode) return true;
        art_compositor_on();
        return hooks_on();
    }
    return false;
}

static int compose(uint32_t *out, int width, int height, int native_x0, const uint32_t *native, void *user)
{
    (void)height; (void)user;
    if (personal_camera(out, width, native_x0, native)) return 1;
    /* A single world projection across the entire game view, including the
     * central 256 columns and the unexpanded 4:3 / ball cameras. */
    int sx, sy;
    if (s_shown_valid && match_sprites() && pitch_line(0) && steady_frame() &&
        pitch_screen(0,PITCH_H,&sx,&sy) && figure_ready()) {
        static uint32_t mid[256*240];
        if (!picture(mid,strip_only())) memcpy(mid,native,sizeof mid);
        int left=-sx-native_x0;
        if (width>256) left=left<0?0:left>PITCH_W-width?PITCH_W-width:left;
        int cx=left-s_dx, cy=-sy-s_dy;
        frame_goal(&cx,&cy,width,PITCH_LINES);
        if (pitch_render(out,width,cx,cy)) {
            for(int y=0;y<240;y++) if(!pitch_line(y)) {
                if(width==256) memcpy(out+y*width,mid+y*256,256*4);
                else if(y<230) memcpy(out+y*width+native_x0+8,mid+y*256+8,248*4);
            }
            draw_all_at(out,width,SPRITE_LINES,cx,cy);
            return 1;
        }
    }
    int drawn = width > 256 ? wide(out, width, native_x0, native) : picture(out,false);
    if (nsr_cut.kind && pitch_screen(0, PITCH_H, &sx, &sy)) {
        if (!drawn && width == 256) { memcpy(out, native, 256*240*sizeof *out); drawn = 1; }
        int left = -sx - native_x0;
        if (width > 256) left = left < 0 ? 0 : left > PITCH_W-width ? PITCH_W-width : left;
        if (drawn && (nsr_keeper_flying() || nsr_cut.kind==KEEPER_SAVE)) {
            if (s_shown_valid && figure_ready() && pitch_area(out,width,SPRITE_LINES,left-s_dx,-sy-s_dy))
                draw_all_at(out,width,SPRITE_LINES,left-s_dx,-sy-s_dy);
        } else if (drawn) power_ball(out, width, SPRITE_LINES, left-s_dx, -sy-s_dy);
    }
    return drawn;
}

#if defined(_MSC_VER)
#pragma section(".CRT$XCU", read)
static void __cdecl register_picture(void);
__declspec(allocate(".CRT$XCU")) void (__cdecl *register_picture_constructor)(void) = register_picture;
#pragma comment(linker, "/include:register_picture_constructor")
static void __cdecl register_picture(void)
#else
static void register_picture(void) __attribute__((constructor));
static void register_picture(void)
#endif
{
    if (!nes_mod_register_function_entry_plugin("art.draw", 0xDA05, on_draw) ||
        !nes_mod_register_function_entry_plugin("art.hide", 0xD191, on_hide) ||
        !nes_mod_register_function_entry_plugin("art.dma", 0xFECE, on_dma))
        fprintf(stderr, "picture: hook registration failed\n");
}
