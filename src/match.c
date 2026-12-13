/* match.c - --match H,A,G: straight to the kick-off of a practice match, as a room of the launcher sets it up.
 *
 * At power-on, before the window opens and before an online session starts, the game's own menus are played at full
 * speed, unseen and unheard, with the buttons a player would press: the title, the practice match for two (the mode
 * menu's third line, $0505 = 2), player 1's team H and player 2's team A (each moves his own cursor, $0513 and $0514,
 * 0-4 in the menu's order), the hidden pitch menu of practice matches (its cursor $0513, 0-5: 0-2 down the left
 * column, 3-5 down the right), followed by both team sheets. It stops where the kick-off waits for
 * its first frame (0F:E8A1, called from the kick-off's setup at 0F:E81A): the next picture is the match, and nothing of
 * the match has run yet. The menus are played at the console's pace whatever --pace says, so where they stop is the
 * same for every player of a room.
 *
 * Where the game is comes from the CPU between two frames: which of its routines it is in (the return addresses on its
 * stack) and, for the kick-off, where it waits. Each cursor is moved one press at a time until it is where it should
 * be; then the screen is confirmed. The game's own code does every step, at whatever pace its screens take.
 *
 * A fourth number, M (1-9), is the length of the match in minutes: the game's own hidden setting (select and A held
 * during its demonstration), set here directly ($F8 bit 0, $F9); without it a practice match lasts 2:30.
 *
 * Full time: a practice match has one half; after its result the game goes back to its mode menu (0F:E536).
 */
#include "nsr.h"
#include "cyc_core.h"
#include "cyc_render.h"
#include "cyc_run.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { A = 0x80, B = 0x40, START = 0x10, UP = 0x08, DOWN = 0x04, LEFT = 0x02, RIGHT = 0x01 };
enum { TEAMS = 5, GROUNDS = 6, MOST = 4000 };               /* frames the menus may take at most */

static int  s_home = -1, s_away, s_ground, s_minutes;
/* Six roster rows in pitch order (keeper first), then the two decimal
 * digits of the original tactics byte. 4 is the human-controlled slot. */
enum { DEFAULT_PLAN = 62314514 };
static unsigned s_plan[2] = { DEFAULT_PLAN, DEFAULT_PLAN };
static char s_text[32] = "none";

static bool valid_plan(unsigned code)
{
    unsigned bits = code % 100, rows = 0;
    if (bits > 30 || (bits & 3) == 3) return false;
    for (code /= 100; code; code /= 10) {
        unsigned row = code % 10;
        if (row < 1 || row > 6 || (rows & (1u << row))) return false;
        rows |= 1u << row;
    }
    return rows == 0x7e;
}

/* Apply at the transition to the tactics screen, before the game creates
 * the teams. Preserve the game's school/side-specific roster IDs. */
static void set_plans(const uint8_t *ram)
{
    for (int side = 0; side < 2; ++side) {
        unsigned code = s_plan[side];
        if (code == DEFAULT_PLAN) continue;
        cyc_mod_poke(0x523 + side, (uint8_t)(code % 100));
        int base = 0x451 + side * 6;
        /* The game stores pitch positions 6..1 in ascending addresses. */
        uint8_t roster[6];
        unsigned original = DEFAULT_PLAN / 100;
        for (int i = 0; i < 6; ++i, original /= 10)
            roster[original % 10 - 1] = ram[base + i];
        code /= 100;
        for (int i = 0; i < 6; ++i, code /= 10)
            cyc_mod_poke(base + i, roster[code % 10 - 1]);
    }
}
static bool s_kicked_off;

bool nsr_match(const char *how)
{
    int h, a, g, m = 0, n = 0;
    char tail;
    unsigned home = DEFAULT_PLAN, away = DEFAULT_PLAN;
    if (sscanf(how, "%d,%d,%d%n", &h, &a, &g, &n) != 3 ||
        h < 0 || h >= TEAMS || a < 0 || a >= TEAMS || g < 0 || g >= GROUNDS) return false;
    if (how[n] == ',') {
        int used = 0;
        if (sscanf(how + n, ",%d%n", &m, &used) != 1 || m < 1 || m > 9) return false;
        n += used;
    }
    if (how[n] && (sscanf(how + n, ":%8u:%8u%c", &home, &away, &tail) != 2 ||
                   !valid_plan(home) || !valid_plan(away))) return false;
    s_plan[0] = home;
    s_plan[1] = away;
    s_home = h, s_away = a, s_ground = g, s_minutes = m;
    if (s_minutes) snprintf(s_text, sizeof s_text, "%d,%d,%d,%d", h, a, g, m);
    else snprintf(s_text, sizeof s_text, "%d,%d,%d", h, a, g);
    if (home != DEFAULT_PLAN || away != DEFAULT_PLAN) {
        size_t end = strlen(s_text);
        snprintf(s_text + end, sizeof s_text - end, ":%u:%u", home, away);
    }
    return true;
}

const char *nsr_match_text(void) { return s_text; }

/* ---- where the game is ---- */

static CycCpuState s_cpu;

static bool at(uint16_t lo, uint16_t hi) { return s_cpu.pc >= lo && s_cpu.pc < hi; }

static bool called_from(uint16_t jsr)                       /* a JSR at jsr has not returned yet */
{
    const uint8_t *ram = cyc_cpu_ram();
    uint16_t back = (uint16_t)(jsr + 2);
    for (unsigned i = s_cpu.s + 1u; i < 0xFF; i++)
        if (ram[0x100 + i] == (back & 0xFF) && ram[0x101 + i] == back >> 8) return true;
    return false;
}

/* Inside a routine of the flow, whatever it is doing this frame (a screen's loop, its drawing, its fade). */
static bool title(void)    { return called_from(0xE440); }      /* 0F:EAE6 */
static bool modes(void)    { return called_from(0xE448); }      /* 0F:EB57 */
static bool teams(void)    { return called_from(0xE45E); }      /* 0F:E5B2 */
static bool pitches(void)  { return called_from(0xE461); }      /* 0F:E623 */
static bool places(void)   { return called_from(0xE76A); }      /* "change the positions?" */
static bool plans(void)    { return called_from(0xE77C); }      /* each player's plan */
static bool kick_off(void) { return at(0xE8A1, 0xE8A7) && called_from(0xE81A); }

static uint8_t toward(int now, int want, uint8_t less, uint8_t more) { return now < want ? more : now > want ? less : 0; }

/* The pitch menu's cursor goes across between its two columns and up and down within one. */
static uint8_t pitch_press(int now, int want)
{
    if ((now >= 3) != (want >= 3)) return want >= 3 ? RIGHT : LEFT;
    return toward(now % 3, want % 3, UP, DOWN);
}

/* ---- the menus ---- */

typedef enum { TITLE, MODES, TEAMS_, PITCH, PLACES, PLANS, KICK_OFF, DONE } Step;

bool nsr_match_prelude(void)
{
    if (s_home < 0) return false;
    struct timespec t0, t1;
    timespec_get(&t0, TIME_UTC);
    /* The kick-off's setup draws the players and the pitch, which --pace steady does at once (pace.c): the menus are
     * played at the console's pace, so that where they stop is the same whatever the pace. */
    bool steady = nsr_pace_steady();
    nsr_pace("console");
    cyc_picture_unobserved(CYC_PICTURE_UNOBSERVED_HOST, true);
    cyc_audio_output_unobserved(CYC_AUDIO_UNOBSERVED_HOST, true);
    Step step = TITLE;
    bool seen = false;
    int frames = 0;
    for (; step != DONE && frames < MOST; frames++) {
        cyc_cpu_state(&s_cpu);
        const uint8_t *ram = cyc_cpu_ram();
        bool tap = frames & 1;                                  /* a new press every other frame */
        uint8_t pad[2] = { 0, 0 };
        bool here = false;
        switch (step) {
        case TITLE:
            if ((here = title())) pad[0] = START;
            break;
        case MODES:
            if ((here = modes())) pad[0] = ram[0x505] != 2 ? (tap ? DOWN : 0) : START;
            break;
        case TEAMS_:
            if ((here = teams())) {
                if (s_minutes) { cyc_mod_poke(0xF8, ram[0xF8] | 1); cyc_mod_poke(0xF9, (uint8_t)s_minutes); }
                if (ram[0x513] != s_home || ram[0x514] != s_away) {
                    pad[0] = tap ? toward(ram[0x513], s_home, UP, DOWN) : 0;
                    pad[1] = tap ? toward(ram[0x514], s_away, UP, DOWN) : 0;
                } else pad[0] = A;
            }
            break;
        case PITCH:
            if ((here = pitches())) pad[0] = ram[0x513] != s_ground ? (tap ? pitch_press(ram[0x513], s_ground) : 0) : A;
            break;
        case PLACES:
            if ((here = places())) pad[0] = tap ? B : 0;      /* B: no */
            break;
        case PLANS:
            if ((here = plans())) {
                if (!seen) set_plans(ram);
                pad[0] = pad[1] = tap ? A : 0;   /* both cursors start on EXIT */
            }
            break;
        case KICK_OFF:
            here = kick_off();
            break;
        case DONE:
            break;
        }
        if (step == KICK_OFF && here) { step = DONE; break; }
        if (seen && !here) step++, seen = false, pad[0] = pad[1] = 0;
        else seen |= here;
        cyc_set_controller(0, pad[0]);
        cyc_set_controller(1, pad[1]);
        cyc_run_frame();
        cyc_render_frame_done();
    }
    cyc_set_controller(0, 0);
    cyc_set_controller(1, 0);
    cyc_picture_unobserved(CYC_PICTURE_UNOBSERVED_HOST, false);
    cyc_audio_output_unobserved(CYC_AUDIO_UNOBSERVED_HOST, false);
    nsr_pace(steady ? "steady" : "console");
    timespec_get(&t1, TIME_UTC);
    double ms = (double)(t1.tv_sec - t0.tv_sec) * 1000.0 + (double)(t1.tv_nsec - t0.tv_nsec) / 1e6;
    if (step != DONE) {
        fprintf(stderr, "nsr: --match %s: the game's menus did not reach the kick-off in %d frames\n", s_text, MOST);
        exit(2);
    }
    s_kicked_off = true;
    const uint8_t *ram = cyc_cpu_ram();
    fprintf(stderr, "nsr: --match %s: kick-off after %d frames of menus (%.0f ms, cycle %llu); teams %02X %02X, ground %d\n",
            s_text, frames, ms, (unsigned long long)cyc_cycle_count(), ram[0x508], ram[0x509], ram[0x507]);
    return true;
}

/* Full time: after a practice match, once its result has been shown, the game goes back to its mode menu. */
bool nsr_match_over(void)
{
    if (!s_kicked_off) return false;
    cyc_cpu_state(&s_cpu);
    return modes();
}

/* The two score counters are packed decimal, 00..99, and survive the
 * result screen. Both players use the same order, regardless of camera. */
int nsr_final_score(void)
{
    const uint8_t *ram = cyc_cpu_ram();
    if (!s_kicked_off || ram[0x50E] || ram[0x50F]) return -1;
    int score = 0;
    for (int i = 0; i < 2; ++i) {
        unsigned goals = ram[0x50B + i];
        if ((goals & 15) > 9 || (goals >> 4) > 9) return -1;
        score = score * 100 + 10 * (goals >> 4) + (goals & 15);
    }
    return score;
}
