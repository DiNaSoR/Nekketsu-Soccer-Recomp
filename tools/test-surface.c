/* Standalone regression test. Link with src/surface.c, with src and
 * third_party/nesrecomp/runner/cyc on the include path. No cartridge needed. */
#include "nsr.h"
#include "stadium.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum { W=170,H=86, LEFT=350, TOP=200 };
static uint32_t active[W*H+2], clean[W*H+2], crop[89*57+2];

static void paint(uint32_t *buffer,int w,int h,int x,int y,int material)
{
    int end=w*h+1;
    buffer[0]=buffer[end]=0x19283351;
    for(int i=1;i<end;i++) buffer[i]=0xff488740;
    surface_paint(buffer+1,w,h,x,y,material);
    assert(buffer[0]==0x19283351 && buffer[end]==0x19283351);
}

enum { EMPTY, WALK, AIR, LANDING, BALL, LOB, WARP, IDLE };
static void run(int g,int action,int wait,uint32_t *pixels)
{
    nsr_surface_reset();
    SurfaceBody people[13]={0};
    for(int i=0;i<25+wait;i++) {
        if(action!=EMPTY) {
            int x=372+(i<24?i:24)*5;
            int z=action==AIR || action==LOB || (action==LANDING && i<21)?28:0;
            if(action==WARP) x=i<12?372:493;
            if(action==IDLE) x=493;
            int who=action==BALL || action==LOB?12:2;
            people[who]=(SurfaceBody){(int16_t)x,240,(int16_t)z,(uint8_t)(i%4),true};
        }
        surface_advance(people,g,true);
    }
    paint(pixels,W,H,LEFT,TOP,g);
    paint(crop,89,57,LEFT+42,TOP+9,g);
    for(int r=0;r<57;r++)
        assert(!memcmp(crop+1+89*r,pixels+1+W*(r+9)+42,89*sizeof(uint32_t)));
}

static int delta(int lo,int hi)
{
    int n=0;
    for(int y=0;y<H;y++) for (int x=lo;x<hi;x++) {
        int p=1+y*W+x-LEFT;
        n+=active[p]!=clean[p];
    }
    return n;
}

int main(void)
{
    for(int g=0;g<GROUNDS;g++) {
        run(g,EMPTY,0,clean);
        run(g,AIR,0,active); assert(delta(350,520)==0);
        run(g,LOB,0,active); assert(delta(350,520)==0);
        run(g,WARP,0,active); assert(delta(389,467)==0);
        run(g,IDLE,0,active); assert(delta(350,465)==0);
        run(g,LANDING,0,active);
        assert(delta(368,447)==0 && delta(465,515)>0);
        run(g,WALK,0,active); int steps=delta(368,464); assert(steps>30);
        run(g,BALL,0,active); int roll=delta(368,464);
        if(g!=CONCRETE) assert(roll>0);
        run(g,EMPTY,100,clean);
        run(g,WALK,100,active);
        if(g==TURF) assert(delta(368,464)==0);
        if(g==SAND) assert(delta(368,464)>60);
        run(g,EMPTY,350,clean);
        run(g,WALK,350,active); assert(delta(368,464)==0);
        printf("Material %d, step pixels %d, rolling ball %d\n",g,steps,roll);
    }
    puts("Contact, recovery, landing, camera crop, pause redraw, warp and ball checks passed.");
    return 0;
}
