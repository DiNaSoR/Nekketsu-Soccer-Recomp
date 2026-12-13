/* After a web build, link with src/stands.c and include the web audio pack.
 * Test the direction, level, timing and ownership of crowd responses without
 * manufacturing a goal or editing any part of a running game. */
#include "nsr.h"
#include "stadium.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>

CounterCut nsr_cut;
int nsr_school_index(int id) { return id; }

static uint8_t r[2048] = {[0x329]=5,[0x509]=1,[0x79]=232};
static const Atmosphere *a;

static long long play(int frames, int touch, int x, int action)
{
    r[0x32c]=touch;
    r[0x4f]=x;
    r[0x5d]=x>>8;
    r[0x408]=action;
    long long power=0;
    for (int i=0;i<frames;i++) {
        stands_step(r);
        int16_t pcm[800]={0};
        stands_mix(pcm,800);
        for(int j=0;j<800;j++) {
            assert(abs(pcm[j])<32767);
            power+=(long long)pcm[j]*pcm[j];
        }
    }
    return power;
}

int main(void)
{
    a=stands_now();
    play(24,2,512,3);
    long long quiet=play(14,2,512,3);
    assert(!a->attack[0] && !a->attack[1]);
    play(48,2,165,3);       /* Retreating towards own net. */
    play(12,11,868,2);      /* Away keeper preparing a pass. */
    assert(!a->attack[0] && !a->attack[1] && !a->roar);
    play(18,2,747,3);
    int approach=a->attack[0];
    assert(approach>90 && approach<225 && !a->attack[1]);
    long long loud=play(14,2,836,3);
    assert(loud>quiet*3 && a->attack[0]==255 && a->clap[0] && !a->clap[1]);
    play(46,11,860,2);
    assert(!a->attack[0] && !a->clap[0]);
    play(24,7,183,8);
    assert(a->attack[1]==255 && !a->attack[0] && a->clap[1]);
    nsr_cut.kind=1;
    play(1,7,183,8);
    assert(!a->attack[1] && !a->clap[1]);
    nsr_cut.kind=0;
    for(int side=0;side<2;side++) {
        r[0x329]=4;
        stands_scored(side,1);
        assert(a->joy[side]==255 && !a->joy[1-side]);
        unsigned s=a->flag_time[side], other=a->flag_time[1-side];
        play(60,7,144,8);
        assert(a->flag_time[side]-s>2*(a->flag_time[1-side]-other));
        unsigned now=a->tick;
        r[0xde]=128;
        play(42,7,144,8);
        assert(now==a->tick);
        r[0xde]=0;
        r[0x329]=128;
        play(65,1,512,0);
        assert(a->joy[side] && !a->joy[1-side]);
        play(310,1,512,0);
        assert(!a->joy[0] && !a->joy[1]);
    }
    printf("Both ends passed. Pressure %d to 255, attack power %.1fx the neutral bed.\n",approach,(double)loud/quiet);
    return 0;
}
