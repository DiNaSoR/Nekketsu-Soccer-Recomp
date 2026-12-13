/* online.c - a match against another player over the network: NESRecomp's rollback netplay
 * (third_party/nesrecomp/docs/NETPLAY.md), set up by the launcher through the environment (NES_NETPLAY=1, NES_NET_*).
 *
 * Both machines run the same game from the same first frame and must stay equal, frame for frame. Of what this
 * program adds to the runner:
 *   --pace     changes the game (pace.c). The session key "pace" carries the first seat's value (the host's) to the
 *              other machine before the first frame: a machine started at the other pace plays the host's, and has its
 *              own back when the match is over.
 *   --view     the picture's width is each player's own. The engine's own key "vw" would give both the host's width;
 *              "vw" here leaves it out of the match: the machine draws 256 pixels whatever the window shows, and
 *              picture.c only reads the game (its hooks return 0). --motion, --sprites and --overlay are the picture
 *              too, and need no key.
 *   the opening picture, --place and --go-on hold the machine back by the clock and load or keep states: not used
 *              online (game.c).
 *   --match    the room's teams and ground (match.c): its menus are played before the session starts, so the key
 *              "match" can only refuse a machine whose match is not the host's, before the first frame.
 *
 * Escape (back to the launcher) and closing the window end the match for both players: the other machine is told, both
 * drain the match together and quit (exit 0). Escape or closing the window once more quits at once. Full time ends a
 * --match the same way: when, after its result, the game goes back to its menu, which both machines see at the same frame.
 */
#include "nsr.h"

#include <SDL.h>
#include <stdio.h>
#include <string.h>

#ifdef NESRECOMP_NET
#include "nes_netplay.h"

bool nsr_online(void)
{
    NesNetplayConfig c;
    if (nes_netplay_active()) return true;
    nes_netplay_config_defaults(&c);
    nes_netplay_config_apply_env(&c);
    return c.enabled != 0;
}

int nsr_online_slot(void)
{
    if (!nes_netplay_active() || nes_netplay_is_spectator()) return -1;
    int slot = nes_netplay_local_slot();
    return slot >= 0 && slot < 2 ? slot : -1;
}

/* ---- what the machines share (nes_session_config.h) ---- */

static int s_own_pace = -1;                                 /* the player's own while a match plays the host's */

static int pace_get(char *out, int cap) { return snprintf(out, (size_t)cap, "%s", nsr_pace_steady() ? "steady" : "console"); }

static int pace_apply(const char *value)
{
    if (strcmp(value, "steady") && strcmp(value, "console")) return 0;
    if (s_own_pace < 0) s_own_pace = nsr_pace_steady();
    if (strcmp(value, nsr_pace_steady() ? "steady" : "console")) fprintf(stderr, "nsr: this match plays at the host's pace: %s\n", value);
    return nsr_pace(value);
}

static void pace_restore(void)
{
    if (s_own_pace >= 0) nsr_pace(s_own_pace ? "steady" : "console");
    s_own_pace = -1;
}

static int width_get(char *out, int cap) { return snprintf(out, (size_t)cap, "own"); }
static int width_apply(const char *value) { return !strcmp(value, "own"); }

/* --match ran the menus before the session started: a machine cannot take another match from the host, only refuse. */
static int match_get(char *out, int cap) { return snprintf(out, (size_t)cap, "%s", nsr_match_text()); }
static int match_apply(const char *value)
{
    if (!strcmp(value, nsr_match_text())) return 1;
    fprintf(stderr, "nsr: match refused: the host's match is %s, this one's %s\n", value, nsr_match_text());
    return 0;
}

void nsr_online_keys(void)
{
    if (!nes_netplay_session_register("pace", pace_get, pace_apply, pace_restore) ||
        !nes_netplay_session_register("vw", width_get, width_apply, NULL) ||
        !nes_netplay_session_register("match", match_get, match_apply, NULL))
        fprintf(stderr, "nsr: the online session keys were not registered\n");
}

/* ---- leaving ---- */

static bool s_leaving;

static void leave(const char *why)
{
    if (s_leaving || !nes_netplay_is_running()) {           /* again, or nobody left to tell: at once */
        nes_netplay_request_return_to_lobby("left");
        return;
    }
    s_leaving = true;
    fprintf(stderr, "nsr: leaving the match (%s); it ends for the other player too\n", why);
    nes_netplay_request_quiesce();
}

/* The window gives the game no event during a match: what this program needs of them is taken here, as SDL queues them. */
static int SDLCALL filter(void *ctx, SDL_Event *e)
{
    (void)ctx;
    if (!nes_netplay_active()) return 1;
    if (e->type == SDL_KEYDOWN && !e->key.repeat) {
        nsr_overlay_event(e);                               /* F3, as offline */
        if (e->key.keysym.scancode == SDL_SCANCODE_F4) nsr_camera_toggle();
        if (e->key.keysym.scancode == SDL_SCANCODE_ESCAPE) nsr_back(), leave("Escape");
    } else if (e->type == SDL_QUIT && !s_leaving) {
        leave("the window was closed");
        return 0;                                           /* the window closes when the match has ended on both */
    }
    return 1;
}

void nsr_online_frame(void)
{
    static bool on, over;
    if (!nes_netplay_active()) return;
    if (!on && SDL_WasInit(SDL_INIT_VIDEO)) SDL_SetEventFilter(filter, NULL), on = true;
    /* Both machines reach full time at the same frame, and both end the match there. */
    if (!over && nsr_match_over()) {
        over = true;
        int score = nsr_final_score();
        if (score >= 0) fprintf(stderr, "nsr: final score %d-%d\n", score / 100, score % 100);
        fprintf(stderr, "nsr: full time; the match ends for both players\n");
        nes_netplay_request_quiesce();
    }
}
#else
bool nsr_online(void) { return false; }
int nsr_online_slot(void) { return -1; }
void nsr_online_keys(void) {}
void nsr_online_frame(void) {}
#endif
