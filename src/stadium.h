#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

/* Raw $0507 order. The lobby uses a different order for the last four. */
enum { TURF, CLAY, CONCRETE, SAND, FROST, ROCK, GROUNDS };

/* Map-space contacts, identical for both cameras. A zero x is an absent body. */
typedef struct { int16_t x,y,z; uint8_t pose; bool right; } SurfaceBody;
void surface_advance(const SurfaceBody bodies[13], int material, bool playing);
unsigned surface_ticks(void);
void surface_paint(uint32_t *out, int w, int h, int cx, int cy, int material);
void surface_boot(uint32_t *out, int w, int h, int x, int y, int player);
void surface_splashes(uint32_t *out, int w, int h, int cx, int cy, int rain);

/* The atmosphere advances once per simulation step. Projection is read-only. */
typedef struct {
    unsigned tick;
    int school[2], chant[2], roar, wind, rain;
    int attack[2], clap[2], joy[2], shout[2];
    unsigned flag_time[2], opening;
} Atmosphere;
const Atmosphere *stands_now(void);
void stands_step(const uint8_t *ram);
void stands_scored(int side, int age);
void stands_mix(int16_t *pcm, size_t count);
void stands_goal_mix(int16_t *pcm, size_t count, bool announcer);
void terraces(uint32_t *out, int w, int h, int cx, int cy);
void goal_terrace(uint32_t *out, int t, int side);
void scoring_end(uint32_t *out, int t, int side, int team, int top);
void weather(uint32_t *out, int w, int h, int cx, int cy, int material);
#ifdef __wasm__
void surface_snapshot(unsigned slot, bool load);
void stands_snapshot(unsigned slot, bool load);
#endif

/* Opaque ARGB on both hosts, strength in [0,256]. */
static inline uint32_t wash(uint32_t dst, uint32_t color, unsigned strength)
{
    const unsigned rb = 0xff00ff, g = 0x00ff00;
    unsigned s = 256 - strength;
    return 0xff000000u |
        ((((color & rb)*strength + (dst & rb)*s) >> 8) & rb) |
        ((((color & g )*strength + (dst & g )*s) >> 8) & g);
}

/* Spatial noise, independent of the view, simulation RNG, and render count. */
static inline unsigned grain(int x, int y)
{
    unsigned v = (unsigned)x*0x85ebca6bu ^ (unsigned)y*0x9e3779b9u;
    v ^= v >> 13;
    v *= 0xc2b2ae35u;
    return v ^ (v >> 16);
}
