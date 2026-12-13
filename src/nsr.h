/* nsr.h - what the parts of Nekketsu Soccer Recomp share. */
#pragma once
#include "cyc_mod.h"

#include <stdbool.h>
#include <stdint.h>

static inline uint8_t nsr_peek(uint16_t a) { return cyc_mod_peek(a); }
unsigned long nsr_frame(void);                       /* game.c: machine frames since the start */
void nsr_back(void);                                 /* game.c: tell the launcher the player went back to it (Escape) */

/* online.c: a match against another player over the network */
bool nsr_online(void);                               /* a match is set up (NES_NETPLAY) or playing */
int  nsr_online_slot(void);                          /* 0 or 1 while playing online (not a spectator); -1 otherwise */
void nsr_online_keys(void);                          /* what both machines must share; before the match starts */
void nsr_online_frame(void);                         /* each frame: Escape and closing the window end the match for both */

/* match.c: --match, straight to the kick-off of a practice match */
bool nsr_match(const char *how);                     /* "H,A,G" or "H,A,G,M" */
const char *nsr_match_text(void);                    /* that, or "none" */
bool nsr_match_prelude(void);                        /* at power-on: the game's menus, up to the kick-off; false: no --match */
bool nsr_match_over(void);                           /* after full time, the game is back at its menu */
int nsr_final_score(void);                           /* home * 100 + away, or -1 before the final whistle */
int nsr_school_index(int id);                        /* game school ID to launcher artwork, or -1 */
const char *nsr_team_name(int id, int side);
const uint32_t *nsr_badge(int school);                /* 32 x 32, transparent ARGB */
const uint32_t *nsr_flag_logo(int side);              /* Ters 180 x 60, AthbiStudio 96 x 88 */
const uint32_t *nsr_large_crest(int school);          /* 112 x 112, transparent ARGB */
/* The match ribbon replaces only the native status rows. */
enum { NSR_FIELD_ROWS = 193 };
void nsr_hud(uint32_t *out, int width, int height, int stride, const uint32_t *source, int source_width);
bool nsr_hud_marker(int index, int *x, int *y, bool *selected);
bool nsr_register_counter(void);                     /* counter.c: aerial super-shot contacts */
enum { COUNTER_FRAMES = 84, COUNTER_KICK = 1, COUNTER_HEADER = 2,
       KEEPER_SHOT = 3, KEEPER_SAVE = 4, KEEPER_FRAMES = 108, SAVE_FRAMES = 72,
       KEEPER_FULL = 30*32, KEEPER_COOLDOWN = 5*32, AWAKEN = 5 };
typedef struct { uint8_t age, kind, left, speed; } CounterCut;
extern CounterCut nsr_cut;
typedef struct {
    int16_t charge[2]; /* negative during the cooldown */
    uint16_t clock;
    uint8_t tick, initialized, next[2], voice, flight, impact, travel;
    uint8_t hit[12]; /* travel tick of first contact, zero means untouched */
    /* Appended to keep legacy saves readable. */
    uint8_t spirit[2], saves[2], counters[2], activations[2];
    uint8_t passer, last_action, pending_shot, rush;
} KeeperState;
extern KeeperState nsr_keeper;
void nsr_keeper_tick(void);
static inline int nsr_cut_length(void) {
    return (nsr_cut.kind==KEEPER_SHOT || nsr_cut.kind==AWAKEN) ? KEEPER_FRAMES : nsr_cut.kind==KEEPER_SAVE ? SAVE_FRAMES : COUNTER_FRAMES;
}
static inline bool nsr_counter_hold(void) { return nsr_cut.kind && nsr_cut.age < nsr_cut_length(); }
static inline bool nsr_keeper_flying(void) { return nsr_cut.kind==KEEPER_SHOT && nsr_cut.age>KEEPER_FRAMES; }
void nsr_counter_at_wait(void);
void nsr_counter_step(void);
const uint32_t *nsr_counter_picture(int *width, int *height);
bool nsr_counter_sliding(void);
void nsr_counter_slide(uint32_t *pixels, int w, int h, bool rgba);
void nsr_counter_mix(int16_t *pcm, size_t count);
void nsr_counter_ball(uint32_t *out, int w, int h, int x, int y);
void nsr_keeper_run(uint32_t *out, int w, int h, int x, int ground, int z, int camera_x);
void nsr_keeper_pitch(uint32_t *out, int w, int h, int x, int ground, int camera_x, int camera_y);
void nsr_keeper_net(uint32_t *out, int w, int h, int cam_x, int cam_y);
void nsr_keeper_hit(uint32_t *out, int w, int h, int x, int y, int player);

/* goal.c: a presentation-only cutaway during the native goal break. */
enum { GOAL_W = 512, GOAL_H = 288 };
void nsr_goal_step(void);
unsigned nsr_goal_age(void);
void nsr_goal_mix(void *ctx, int16_t *pcm, size_t count);
const uint32_t *nsr_goal_picture(int *width, int *height);
bool nsr_goal_revealing(void);
int nsr_goal_contact(int *right, int *height);
void nsr_goal_reveal(uint32_t *pixels, int width, int height, bool rgba);

/* picture.c */
bool nsr_sprites(const char *how);                   /* "all" or "console" */
bool nsr_view(const char *how);                      /* "narrow", "wide", "21:9", "32:9" or "fit" */
bool nsr_motion(const char *how);                    /* "smooth" or "steps" */
bool nsr_camera(const char *how);                    /* "auto", "self", "ball", "p1" or "p2" */
void nsr_camera_ready(void);                         /* ensure hooks/compositor are armed when personal camera can run */
void nsr_camera_toggle(void);                        /* F4: switch between personal and shared ball camera */
bool nsr_camera_own(void);
void nsr_surface_frame(void);
void nsr_surface_reset(void);
bool nsr_prepare_pitch(void);
const uint32_t *nsr_pitch_view(uint32_t *out, int width, int height, int view_width); /* expanded field, returns the 256-wide orders strip */
#ifdef __wasm__
enum { NSR_HISTORY = 12 };
void nsr_picture_snapshot(unsigned index, bool load);
void nsr_goal_snapshot(unsigned index, bool load);
#endif
bool nsr_sprites_all(void);
bool nsr_motion_smooth(void);
uint32_t *art_load_png(const char *path, int *w, int *h);    /* w x h ARGB (free() it), or NULL */
const uint8_t *art_rom(void);                        /* the cartridge: PRG, then CHR; NULL without one */

/* pace.c */
bool nsr_pace(const char *how);                      /* "steady" or "console" */
bool nsr_pace_steady(void);
#ifdef __wasm__
bool nsr_match_speed(unsigned percent);
int nsr_step_length(void);
unsigned nsr_pace_phase(void);
void nsr_restore_phase(unsigned phase);
#endif

/* overlay.c */
bool nsr_overlay(const char *how);                   /* "on" or "off" */
void nsr_overlay_event(const void *event);
void nsr_overlay_frame_begin(void);
void nsr_overlay_frame_end(void);
const uint32_t *nsr_overlay_present(const uint32_t *picture, int *width, int *height);

/* pitch.c: world-space stadium and clean background for net impacts */
enum { PITCH_W = 1024, PITCH_H = 480 };
uint32_t pitch_under_net(int x, int y);
void pitch_net_contact(uint32_t *out, int w, int h, int cx, int cy, int right, int height, int age);
bool pitch_line(int y);                              /* the screen's row shows the pitch, not the status bar */
bool pitch_screen(int wx, int wy, int *x, int *y);   /* where a place of the pitch is on the picture; false without a pitch */
void pitch_shift(int x, int y);                      /* the view between two steps (picture.c) */
void pitch_pan(int columns);                         /* the picture is of a place this far to the right */
bool pitch_ground(uint32_t *out);                    /* the game's own ground, 256 x 240 */
bool pitch_area(uint32_t *out, int width, int height, int cam_x, int cam_y);
bool pitch_render(uint32_t *out, int width, int cam_x, int cam_y);  /* ground at any camera (cam_x, cam_y) into width x 240 */
