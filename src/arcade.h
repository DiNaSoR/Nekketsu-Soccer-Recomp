#pragma once
#include "nsr.h"
#include <math.h>

enum { W = GOAL_W, H = GOAL_H };
/* The artwork uses integer pixel edges at 512 x 288 on both hosts. */
typedef uint32_t Ink;
extern Ink nsr_canvas[W * H];
#define screen nsr_canvas
#define NIGHT 0x080d29
#define WHITE 0xfffbea
#define GOLD  0xffdb37
#define ICE   0x52f3ff
#define RED   0xff324a
#define BLUE  0x008cff

static inline int limit(int x, int lo, int hi) { return x < lo ? lo : x > hi ? hi : x; }
static inline int wave(float angle, float n) { return (int)roundf(sinf(angle)*n); }
static inline void span(int x, int y, int end, Ink c)
{
    if ((unsigned)y >= H) return;
    if (x < 0) x = 0;
    if (end > W) end = W;
    for (int k = x; k < end; ++k) screen[y*W+k] = c | 0xff000000;
}
static inline void rect(int x, int y, int w, int h, Ink c)
{
    for (int i=0; i<h; ++i) span(x,y+i,x+w,c);
}
static inline void slash(int x, int y, int w, int h, Ink c)
{
    for (int i=0; i<h; ++i) span(x-i/4,y+i,x+w-i/4,c);
}
static inline void ring(int x, int y, int r, int weight, Ink c)
{
    for (int i=-r; i<=r; ++i) {
        int a = (int)sqrtf((float)(r*r-i*i));
        int b = (r-weight)*(r-weight)-i*i;
        b = b > 0 ? (int)sqrtf((float)b) : 0;
        span(x-a,y+i,x-b+1,c);
        span(x+b,y+i,x+a+1,c);
    }
}
static inline void glint(int x,int y,int r)
{
    if (r<=1) return;
    for (int i=-r;i<=r;++i) {
        int d=r-(i<0?-i:i);
        int a=i ? d*d*d/(r*r*6) : r;
        span(x-a,y+i,x+a+1,WHITE);
    }
}

static const uint8_t letters[26][7]={
    {14,17,17,31,17,17,17},{30,17,17,30,17,17,30},{15,16,16,16,16,16,15},
    {30,17,17,17,17,17,30},{31,16,16,30,16,16,31},{31,16,16,30,16,16,16},
    {15,16,16,23,17,17,15},{17,17,17,31,17,17,17},{31,4,4,4,4,4,31},
    {7,2,2,2,2,18,12},{17,18,20,24,20,18,17},{16,16,16,16,16,16,31},
    {17,27,21,21,17,17,17},{17,25,25,21,19,19,17},{14,17,17,17,17,17,14},
    {30,17,17,30,16,16,16},{14,17,17,17,21,18,13},{30,17,17,30,20,18,17},
    {15,16,16,14,1,1,30},{31,4,4,4,4,4,4},{17,17,17,17,17,17,14},
    {17,17,17,17,17,10,4},{17,17,17,21,21,21,10},{17,17,10,4,10,17,17},
    {17,17,10,4,4,4,4},{31,1,2,4,8,16,31}
};
static const uint8_t digits[10][7]={
    {14,17,17,17,17,17,14},{4,12,4,4,4,4,14},{30,1,1,14,16,16,31},
    {30,1,1,14,1,1,30},{2,6,10,18,31,2,2},{31,16,16,30,1,1,30},
    {14,16,16,30,17,17,14},{31,1,2,4,8,8,8},{14,17,17,14,17,17,14},
    {14,17,17,15,1,1,14}
};

typedef struct { Ink dark, mid, rim, core; } Energy;
const Energy *nsr_counter_energy(void);
const Energy *nsr_school_energy(int school);
void nsr_football(int cx, int cy, int radius, int t, const Energy *power);
