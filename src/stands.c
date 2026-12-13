/* Match sound and the shared clock for both terraces. No RNG or input from
 * either camera. All cues can be sought directly after a network rewind. */
#include "nsr.h"
#include "stadium.h"
#include <stdlib.h>
#include "stands_audio.inc"

typedef struct {
    Atmosphere view;
    unsigned next, phrase, start, swell, lull, quiet, push, plays, goal, kickoff;
    int cue, end, pressure, fade, material, attacking, call, scorer;
} Stand;
static Stand bowl;
const Atmosphere *stands_now(void) { return &bowl.view; }

#ifdef __wasm__
void stands_snapshot(unsigned slot, bool load)
{
    static Stand history[NSR_HISTORY];
    if (load) bowl=history[slot];
    else history[slot]=bowl;
}
#endif

static int clamp(int n, int hi) { return n<0 ? 0 : n>hi ? hi : n; }
static int triangle(unsigned t, int half)
{
    int k=(int)(t%(2*half));
    return k<half?k:2*half-k;
}

static void stop_attack(void)
{
    bowl.view.attack[0]=bowl.view.attack[1]=0;
    bowl.view.clap[0]=bowl.view.clap[1]=0;
    bowl.view.roar=0;
    bowl.cue=-1;
    bowl.swell=bowl.push=0;
    bowl.pressure=0;
}

/* The scorer comes from the same goal event as the scoreboard, including
 * own goals. Maintain this clock through the native score and map redraw. */
void stands_scored(int side, int age)
{
    bowl.scorer=side;
    bowl.goal=age;
    bowl.view.joy[side]=255;
    bowl.view.joy[1-side]=0;
    bowl.view.shout[side]=255;
    bowl.view.shout[1-side]=0;
    stop_attack();
    bowl.next=bowl.view.tick+390;
}

static void flags(Atmosphere *a)
{
    if (bowl.goal && ++bowl.goal>430) bowl.goal=0;
    for(int i=0;i<2;i++) {
        int won=bowl.goal && i==bowl.scorer;
        a->joy[i]=won ? clamp((430-(int)bowl.goal)*2,255) : 0;
        a->shout[i]=0;
        if (won) {
            unsigned age=bowl.goal-1;
            int id=age<124 ? SND_VOICES : a->school[i]>=0 ? SND_TEAM0+a->school[i] : SND_RUSH;
            if (age>=124) age-=124;
            if (age<sound[id].frames)
                a->shout[i]=envelope[sound[id].start+age];
        }
        /* Integrate speed so fabric never jumps when the cheering changes. */
        a->flag_time[i]+=16+a->attack[i]/15+a->joy[i]/8;
    }
}

static void attack(const uint8_t *r, int phase)
{
    Atmosphere *a=&bowl.view;
    const int x=r[0x4f]+256*r[0x5d], y=r[0x79]+256*r[0x87];
    int end=x>512?0:1, distance=end?x:1024-x;
    int action=r[0x408]&127;
    bool shot=action==8 || action==9;
    /* Last touch identifies the attackers even when the pass is in flight.
     * The nearest goalkeeper winding up for a pass is not an attack. */
    int target=0;
    if (phase==5 && r[0x32c]<12 && r[0x32c]/6==end && action>=3 &&
        distance>=85 && distance<355 && y>83 && y<389) {
        int angle=clamp(abs(y-232)-61,92);
        target=clamp((355-distance)*2-angle*2+(shot?68:0),255);
    }
    if (target && end!=bowl.attacking) {
        bowl.attacking=end;
        bowl.pressure=0;
        bowl.push=bowl.swell=bowl.lull=0;
    }
    if (target>=62 && (!bowl.push || (a->tick-bowl.push>=169 && bowl.pressure<40))) {
        bowl.push=a->tick;
        static const int voices[]={SND_DRIVE,SND_IKE,SND_GANBARE};
        bowl.call=voices[bowl.plays++%3];
    }
    bowl.pressure+=clamp(target-bowl.pressure,21)-clamp(bowl.pressure-target,6);
    if (shot && target>120 && a->tick>=bowl.lull) {
        bowl.swell=a->tick;
        bowl.lull=a->tick+245;
    }
    unsigned surge=a->tick-bowl.swell;
    int impact=bowl.swell && surge<sound[SND_SWELL].frames ?
               envelope[sound[SND_SWELL].start+surge] : 0;
    a->roar=clamp(bowl.pressure+impact/2,255);
    a->attack[bowl.attacking]=bowl.pressure;
    a->attack[1-bowl.attacking]=0;
    a->clap[0]=a->clap[1]=0;
    if (bowl.push && bowl.pressure>0) {
        unsigned age=a->tick-bowl.push;
        unsigned beat=envelope[sound[SND_RUSH].start+age%sound[SND_RUSH].frames];
        a->clap[bowl.attacking]=beat*clamp(bowl.pressure*2,255)/256;
    } else if (!bowl.pressure) bowl.push=0;
}

void stands_step(const uint8_t *ram)
{
    Atmosphere *a=&bowl.view;
    if (ram[0xde]&128) return;
    flags(a);
    int phase=ram[0x329]&127, g=ram[0x507];
    /* $80 is the live kickoff with the high bit set and phase zero. */
    if (!ram[0x329] || g>=GROUNDS || ram[0xee]) {
        /* Keep the weather front moving through the short kickoff rebuild.
         * A long trip through menus starts a new stadium. */
        bowl.fade=0;
        if (++bowl.quiet>240) bowl=(Stand){0};
        return;
    }
    if (nsr_counter_hold() || nsr_keeper_flying()) {
        bowl.fade=0;
        stop_attack();
        bowl.next=a->tick+144;
        return;
    }
    int home=nsr_school_index(ram[0x508]), away=nsr_school_index(ram[0x509]);
    if (!a->tick || bowl.material!=g || a->school[0]!=home || a->school[1]!=away) {
        bowl=(Stand){.material=g,.cue=-1,.next=39};
        a->school[0]=home;
        a->school[1]=away;
    }
    bowl.quiet=0;
    unsigned tick=++a->tick;
    if (!phase) {
        if (!bowl.kickoff) a->opening=256;
        if (++bowl.kickoff>40) a->opening=clamp((int)a->opening-6,256);
    } else {
        bowl.kickoff=0;
        a->opening=clamp((int)a->opening-7,256);
    }
    /* Wind pulses on two different time scales. A front crosses the grass
     * periodically, with much longer downpours over the concrete. */
    a->wind=36+triangle(tick+117,311)/2+triangle(tick,61);
    int front=triangle(tick+205,1000);
    a->rain=g==CONCRETE ? 135+triangle(tick+196,360)/3 :
            g==TURF ? clamp((front-580)*2,165) :
            g==ROCK ? clamp((front-230)*2,225) : 0;

    a->chant[0]=a->chant[1]=0;
    if (phase==4) {
        a->roar=0;
        bowl.fade=0;
        bowl.next=tick+300;
        return;
    }
    bowl.fade=clamp(bowl.fade+10,256);
    attack(ram,phase);
    if (tick>=bowl.next && bowl.pressure<40) {
        /* Alternate ends and leave air between chants. A new attack can
         * change the next call, never cut a syllable in the middle. */
        unsigned k=bowl.phrase++;
        bowl.end=((k+1)/2)&1;
        int id=a->school[bowl.end];
        if (!(k&1) && id>=0) bowl.cue=SND_TEAM0+id;
        else {
            switch ((k/2)&3) {
            case 0: bowl.cue=SND_GANBARE; break;
            case 1: bowl.cue=SND_CLAPS; break;
            case 2: bowl.cue=SND_DEFENCE; break;
            default: bowl.cue=SND_IKE; break;
            }
        }
        bowl.start=tick;
        bowl.next=tick+sound[bowl.cue].frames+166+grain(k,g)%149;
    }
    if (bowl.cue>=0 && tick-bowl.start<sound[bowl.cue].frames) {
        a->chant[bowl.end]=envelope[sound[bowl.cue].start+tick-bowl.start];
        a->chant[1-bowl.end]=a->chant[bowl.end]/6;
    }
}

/* Each 60 Hz block holds 200 log-PCM samples. Fetch the adjacent sample
 * across a block or loop boundary so the interpolation is continuous. */
static void layer(int *dst, int id, unsigned age, int gain, bool loop)
{
    unsigned length=sound[id].frames;
    if (!gain || (!loop && age>=length)) return;
    unsigned frame=age%length;
    const uint8_t *track=audio+200*sound[id].start;
    const uint8_t *p=track+200*frame;
    for (int j=0;j<200;++j) dst[j]+=samples[p[j]]*gain;
    if (frame+1<length) dst[200]+=samples[p[200]]*gain;
    else if (loop) dst[200]+=samples[track[0]]*gain;
}

static void render_mix(int16_t *pcm,size_t count,int *mix,int music,int gain)
{
    for (size_t i=0;i<count;++i) {
        unsigned q=(unsigned)(i*51200/count), j=q>>8;
        int value=mix[j]/16+((mix[j+1]-mix[j])/16)*(int)(q&255)/256;
        int out=pcm[i]*music/256+value*gain/4096;
        int level=abs(out);
        if (level>27000) level=27000+(level-27000)*5600/(level-27000+5600);
        pcm[i]=(int16_t)(out<0?-level:level);
    }
}

void stands_mix(int16_t *pcm, size_t count)
{
    const Atmosphere *a=&bowl.view;
    if (!bowl.fade || !count) return;
    unsigned t=a->tick;
    int mix[201]={0};
    layer(mix,SND_MURMUR,t,29+a->roar/12,true);
    layer(mix,SND_WIND,t,3+a->wind/(bowl.material==SAND?8:18),true);
    layer(mix,SND_RAIN,t,a->rain/7,true);
    bool chanting=bowl.cue>=0 && t-bowl.start<sound[bowl.cue].frames;
    if (chanting) layer(mix,bowl.cue,t-bowl.start,104-bowl.pressure*3/8,false);
    if (bowl.push) {
        int drive=clamp(bowl.pressure*2,255);
        unsigned age=t-bowl.push;
        layer(mix,SND_RUSH,age,drive*110/255,true);
        layer(mix,bowl.call,age,drive*141/255,false);
    }
    if (bowl.swell) layer(mix,SND_SWELL,t-bowl.swell,88,false);
    int music=256-(24+(a->chant[bowl.end]+a->roar)/8)*bowl.fade/256;
    render_mix(pcm,count,mix,music,bowl.fade);
}

/* Pitch-side roar on contact, then the close voices surge again when the
 * camera cuts to the winning section. The chant carries over to kickoff. */
void stands_goal_mix(int16_t *pcm,size_t count,bool announcer)
{
    if (!bowl.goal || !count) return;
    int mix[201]={0};
    int age=(int)bowl.goal-1, winner=bowl.view.school[bowl.scorer];
    int hit=clamp((21-age)*7,116);
    int stands=clamp((age-78)*5,88);
    layer(mix,SND_THUNDER,age,135+hit+stands/2,false);
    layer(mix,SND_VOICES,age,119+hit/2+stands,false);
    /* Let the far stand answer when the winning section fills the screen. */
    if (age>=79) layer(mix,SND_ERUPTION,age-79,stands+28,false);
    if (age>=83) layer(mix,SND_RUSH,age-83,48+clamp((age-106)*2,53),false);
    if (age>=124 && winner>=0)
        layer(mix,SND_TEAM0+winner,age-124,63+clamp((age-127)*2,94),false);
    render_mix(pcm,count,mix,announcer?247:256,clamp((430-age)*4,256));
}
