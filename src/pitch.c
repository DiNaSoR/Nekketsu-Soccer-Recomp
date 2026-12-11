/* pitch.c - the game's own ground, for the parts of a wide picture the console does not draw (picture.c).
 *
 * The pitch is on screen while the match phase $0329 is set and the IRQ mode $EE is 0 (halftime,
 * result and menu screens use others). A line belongs to it while its scroll continues line 0's:
 * the status bar's does not. The scroll gives y whole (0-479) and x modulo 256; $D9/$DA, the camera
 * the map was last drawn for, gives the rest. Nothing here writes to the machine.
 */
#include "nsr.h"
#include "cyc_core.h"
#include "cyc_render.h"

#include <stdlib.h>

#define W PITCH_W
#define H PITCH_H
enum { GROUNDS = 6 };                   /* the game's grounds, $0507 */

static int s_pan;
void pitch_pan(int columns) { s_pan = columns; }

/* Pitch column of the picture's column 0: the scroll is known modulo 256 only. */
static int line_x(int y)
{
    int cam = nsr_peek(0xD9) | nsr_peek(0xDA) << 8;
    int d = (cyc_render_line_scroll_x(y) - cam) & 0xFF;
    return cam + (d >= 128 ? d - 256 : d) + s_pan;
}
bool pitch_line(int y)
{
    return (cyc_render_line_mask(y) & 0x08) && cyc_render_line_scroll_x(y) == cyc_render_line_scroll_x(0) &&
           cyc_render_line_scroll_y(y) == (cyc_render_line_scroll_y(0) + y) % H;
}

static int s_shift_x, s_shift_y;
void pitch_shift(int x, int y) { s_shift_x = x; s_shift_y = y; }

bool pitch_screen(int wx, int wy, int *x, int *y)
{
    if (!nsr_peek(0x0329) || nsr_peek(0xEE)) return false;
    if (x) *x = wx - line_x(0) + s_shift_x;
    if (y) *y = H - wy - cyc_render_line_scroll_y(0) + s_shift_y;
    return true;
}

/* The game's ground $0507 as the cartridge has it (0E:C876, C30F, C254): eight screens, each with
 * its rows of tiles, its attributes and its own tile banks. Palette entries, 1024 x 480. */
static const uint8_t *ground(void)
{
    static uint8_t *map;
    static int of = -1;
    const uint8_t *rom = art_rom();
    int g = nsr_peek(0x0507);
    if (!rom || g >= GROUNDS || (!map && !(map = malloc(W * H)))) return NULL;
    if (g == of) return map;
    const uint8_t *e = rom + 0x1C000 - 0xC000, *list = e + (e[0xC8FC + 2 * g] | e[0xC8FD + 2 * g] << 8);
    for (int s = 0; s < 8; s++) {
        const uint8_t *r = e + 0xC986 + 8 * (list[s] & 0x7F), *b = rom + r[7] * 0x4000 - 0x8000;      /* tiles and attributes: at $8000 */
        const uint8_t *rows = b + (r[0] | r[1] << 8), *attrs = b + (r[2] | r[3] << 8);
        for (int y = 0; y < 240; y++) {
            const uint8_t *row = b + (rows[y / 8 * 2] | rows[y / 8 * 2 + 1] << 8);
            uint8_t *out = map + ((s < 4 ? 240 : 0) + y) * W + s % 4 * 256;
            for (int x = 0; x < 256; x++) {
                uint8_t t = row[x / 8];
                const uint8_t *chr = rom + 0x20000 + r[t < 128 ? 5 : 6] * 0x400 + (t & 127) * 16 + y % 8;
                int v = (chr[0] >> (7 - x % 8) & 1) | (chr[8] >> (7 - x % 8) & 1) << 1;
                int a = attrs[y / 32 * 8 + x / 32] >> ((y / 16 & 1) * 4 + (x / 16 & 1) * 2) & 3;
                out[x] = (uint8_t)(v ? 4 * a + v : 0);
            }
        }
    }
    of = g;
    return map;
}

bool pitch_ground(uint32_t *out)
{
    const uint8_t *map = ground();
    for (int y = 0; map && y < 240; y++) {
        int wy = cyc_render_line_scroll_y(y) - s_shift_y, wx = line_x(y) - s_shift_x;
        for (int x = 0; x < 256 && pitch_line(y); x++)
            if (wx + x >= 0 && wx + x < W && wy >= 0 && wy < H)
                out[y * 256 + x] = cyc_render_color(map[wy * W + wx + x]);
    }
    return map != NULL;
}

bool pitch_render(uint32_t *out, int width, int cam_x, int cam_y)
{
    const uint8_t *map = ground();
    if (!map) return false;
    for (int y = 0; y < 240; y++) {
        if (!pitch_line(y)) continue;
        int wy = cam_y + y;
        if (wy < 0 || wy >= H) continue;
        const uint8_t *src = map + wy * W;
        uint32_t *dst = out + y * width;
        for (int x = 0; x < width; x++) {
            int wx = cam_x + x;
            if (wx >= 0 && wx < W) dst[x] = cyc_render_color(src[wx]);
        }
    }
    return true;
}
