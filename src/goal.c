/* goal.c - full-frame broadcast cutaway. Nothing here writes to the machine.
 * Bank 0C:80C4 counts down in phase 4, uses the end of the pitch ($5D)
 * to choose the scoring side, awards the point and opens the score screen.
 * That same phase spans both parts and ends before the next kickoff. */
#include "nsr.h"
#include "cyc_core.h"
#ifdef NESRECOMP_NET
#include "cyc_net.h"
#endif
#include <math.h>
#include <string.h>
#include "goal_audio.inc"
#include "arcade.h"
#include "stadium.h"

enum { LEAD_IN = 12,
       MAX_REBUILD = 60, SETTLE = 5, OPEN = 9,
       CALL_COUNT = sizeof calls / sizeof calls[0] };

typedef struct {
    unsigned used, current;
    uint32_t seed;
} Rotation;

typedef struct {
    unsigned age, sample, rebuild, pitch;
    int side, score[2], team[2], contact_y;
    Rotation rotation;
} Goal;
static Goal scene;
unsigned nsr_goal_age(void) { return scene.age; }

#ifdef __wasm__
void nsr_goal_snapshot(unsigned i, bool load)
{
    stands_snapshot(i,load);
    static Goal snapshots[NSR_HISTORY];
    if (load) scene = snapshots[i];
    else snapshots[i] = scene;
}
#endif

static bool replaying(void)
{
#ifdef NESRECOMP_NET
    return cyc_net_replaying();
#else
    return false;
#endif
}

/* Draw without replacement. Use only shared simulation timing and keep the
 * draw in the rollback snapshot. Neither player consumes the game's RNG. */
static void next_call(void)
{
    Rotation *r = &scene.rotation;
    unsigned exclude = r->used;
    if (exclude == (1u << CALL_COUNT) - 1) {
        exclude = 1u << r->current;  /* no repeat across two sets */
        r->used = 0;
    }
    unsigned choices[CALL_COUNT], n = 0;
    for (unsigned i = 0; i < CALL_COUNT; ++i)
        if (!(exclude & (1u << i))) choices[n++] = i;
    uint32_t x = r->seed + (uint32_t)cyc_cycle_count() + 0x9e3779b9u;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    r->seed = x;
    r->current = choices[x % n];
    r->used |= 1u << r->current;
}

void nsr_goal_step(void)
{
    if (replaying()) return;
    const uint8_t *r = cyc_cpu_ram();
    stands_step(r);
    if ((r[0x329] & 127) != 4) {
        if (!scene.age) return;
        /* Phase 4 ends before the console clears and redraws the field.
         * Keep animating through that gap, then let the sprite lists and
         * camera settle before showing the centre spot. Count simulation
         * frames, including skipped pictures, so replay has the same timing. */
        if (scene.age > LEAD_IN && !r[0xee]) {
            if (!r[0x329] && !scene.pitch && scene.rebuild < MAX_REBUILD) {
                ++scene.rebuild;
                ++scene.age;
                return;
            }
            if (r[0x329] && ++scene.pitch < SETTLE + OPEN) {
                ++scene.age;
                return;
            }
        }
        scene = (Goal){ .rotation = scene.rotation };
        return;
    }
    if (r[0xde] & 0x80) return; /* console pause */
    if (!scene.age) {
        /* The ball reaches the net before the packed decimal score changes.
         * Entering a saved score screen must not award a second point. */
        bool awarded = (r[0xde] & 2) != 0;
        scene.side = awarded ? ((r[0xdd] >> 5) & 1) : !r[0x5d];
        /* The cartridge can pin or flash the ball on the rear post during
         * phase 4. Save its incoming centre before that animation begins. */
        scene.contact_y=477-(r[0x79]+256*r[0x87])-(int16_t)(r[0xa3]+256*r[0xb1])-6;
        for (int i = 0; i < 2; ++i) {
            int b = r[0x50b + i];
            if ((b & 15) > 9 || (b >> 4) > 9) return;
            int n = 10 * (b >> 4) + (b & 15);
            scene.score[i] = n + (i == scene.side && !awarded && n < 99);
            scene.team[i] = r[0x508 + i];
        }
        stands_scored(scene.side,awarded?LEAD_IN+81:1);
        if (awarded) {
            scene.age = LEAD_IN + 80;
            scene.sample = 48000 * 80 / 60;
            next_call();
        }
    }
    if (scene.age == LEAD_IN) next_call();
    ++scene.age;
}

/* Mix before the host's mute/volume stage. The 12 frame run-in keeps the
 * net impact visible and exceeds the browser's entire prediction window. */
void nsr_goal_mix(void *ctx, int16_t *pcm, size_t count)
{
    (void)ctx;
    if (nsr_cut.kind && (nsr_cut.age <= nsr_cut_length() || nsr_keeper_flying())) {
        nsr_counter_mix(pcm, count);
        if (nsr_keeper.impact && scene.age && !replaying() && !(cyc_cpu_ram()[0xde]&0x80))
            stands_goal_mix(pcm,count,false);
        return;
    }
    if (replaying() || (cyc_cpu_ram()[0xde] & 0x80)) return;
    if (scene.age <= LEAD_IN || scene.rebuild || scene.pitch) {
        stands_mix(pcm, count);
        stands_goal_mix(pcm, count, false);
        return;
    }
    const int16_t *call = calls[scene.rotation.current];
    const unsigned length = sizeof calls[0] / sizeof calls[0][0];
    for (size_t i = 0; i < count && scene.sample < 2 * length; ++i) {
        unsigned j = scene.sample / 2;
        int v = call[j];
        if ((scene.sample & 1) && j + 1 < length) v = (v + call[j + 1]) / 2;
        int gain = j < length - 4800 ? 18 : 18 + (int)(j - (length - 4800)) * 82 / 4800;
        int out = v + pcm[i] * gain / 100;
        pcm[i] = (int16_t)(out < -32768 ? -32768 : out > 32767 ? 32767 : out);
        ++scene.sample;
    }
    stands_goal_mix(pcm, count, true);
}

Ink nsr_canvas[W * H];

/* Stadium bowl, animated stands and floodlights. */
static void stadium(int t)
{
    static const Ink sky[]={0x070c2b,0x091340,0x101d55,0x132b76,0x16429b,0x2061c5};
    for (int y=0;y<H;++y) {
        span(0,y,W,sky[y<120 ? y/20 : 5]);
        if (y<115 && (y&3)==0)
            for (int x=(y&4);x<W;x+=8) rect(x,y,2,1,0x183467);
    }
    for (int x=0;x<W;++x) {
        int edge=(x-256)*(x-256)/1250;
        int y=164-edge;
        rect(x,y,1,H-y,0x071537);
        rect(x,y,1,3,0x76e6ff);
        rect(x,y+4,1,6,0x315ab7);
        rect(x,y+55,1,8,0x203675);
        rect(x,y+57,1,2,0x488ac8);
    }
    static const Ink crowd[]={0x2e58a6,0x23438c,0x435fae,0x2667b4,0x5caddd,0xfac650,0xf08188,0xb2cdec};
    for (int j=0;j<21;++j) for(int x=j%2*3;x<W;x+=6) {
        unsigned n=(unsigned)(x*83+j*131);
        int y=177-(x-256)*(x-256)/1250+j*6+(j>6?10:0);
        if (j>6) y+=wave((float)t*.25f+x*.09f+j*2.f,2);
        Ink c=crowd[(n^(n>>4))&7];
        rect(x,y,3,3,c);
        if ((n%11)<3) rect(x+3,y-2,1,4,c);
        if ((n+t)%173==0) glint(x,y,6);
    }
    for (int k=0;k<2;++k) {
        int x0=k?442:10;
        for(int i=0;i<3;++i) for(int j=0;j<7;++j) {
            int x=x0+j*9, y=15+i*7+(k?6-j:j)*2;
            rect(x-2,y-2,10,8,0x4481cf);
            rect(x,y,7,5,((t/5+j)%9==0)?ICE:WHITE);
        }
        glint(x0+36,26,8+wave(t*.1f,5));
    }
}

/* Perspective grid. The mesh bows under the shot and oscillates back. */
static void net(int t, int bx, int by)
{
    int a=limit(t-10,0,100);
    int tension=t<10?0:28+wave(a*.38f,25.f/(1+a*.12f));
    for (int y=0; y<H; ++y) {
        int d=y-by;
        int bend=tension*6800/(6800+d*d);
        int x0=324-y/4+bend;
        for (int x=x0;x<W;x+=22) {
            int strength=x>bx?2:1;
            span(x,y,x+strength,0x62a5dc);
        }
    }
    for (int x=280; x<W; ++x) {
        int d=x-bx;
        for (int i=-8;i<10;++i) {
            int y=by+i*(22-tension*1200/(7500+d*d))+(x-400)/6;
            rect(x,y,1,2,0x77b5e5);
        }
    }
}

static void burst(int x,int y,int t)
{
    for (int i=0;i<36;++i) {
        float a=i*.174533f;
        float dx=cosf(a),dy=sinf(a);
        int outer=78+(i*43+3*t)%86;
        int width=3+i%5;
        Ink c=i%3==0 ? 0xff7923 : i%3==1 ? GOLD : WHITE;
        for(int r=46;r<outer;++r) {
            int w=(outer-r)*width/(outer-46);
            rect(x+(int)(dx*r)-w,y+(int)(dy*r)-w,2*w+1,2*w+1,c);
        }
    }
    for (int i=0;i<9;++i) {
        int yy=y-47+i*12, dist=100+(t*9+i*61)%170;
        for (int u=0;u<dist;u++) {
            int size=1+(dist-u)*10/dist;
            rect(x-u,yy+u/6-size,1,2*size,i%2?0xff7424:GOLD);
        }
    }
    if (t<39) ring(x,y,60+5*t,limit(10-t/4,1,9),WHITE);
}

/* Intersect each viewing ray with a rotating truncated icosahedron.
 * Twelve pentagon normals come from an icosahedron, the twenty hexagons
 * from its dual. The nearest two planes give a seam of constant depth. */
typedef struct { float x,y,z; } Axis;
void nsr_football(int cx,int cy,int radius,int t,const Energy *power)
{
    const float phi=1.618034f;
    Axis faces[32];
    int n=0;
    for (int set=0;set<2;++set) {
        float b=set?phi*.381966f:.338827f, c=set?.236068f:phi*.338827f;
        for (int i=-1;i<=1;i+=2) for (int j=-1;j<=1;j+=2) {
            faces[n++]=(Axis){0,i*b,j*c};
            faces[n++]=(Axis){j*c,0,i*b};
            faces[n++]=(Axis){i*b,j*c,0};
        }
    }
    for (int i=0;i<8;++i) faces[n++]=(Axis){(i&1)?.381966f:-.381966f,(i&2)?.381966f:-.381966f,(i&4)?.381966f:-.381966f};
    float angle=power?t*.32f:t<12?t*.19f:2.28f+(t-12)*.014f;
    float ca=cosf(angle),sa=sinf(angle);
    int ry=radius+(!power && t>=11 && t<18?(18-t):0);
    int rx=radius-(ry-radius);
    ring(cx+2,cy+5,radius+5,12,NIGHT);
    ring(cx,cy,radius+3,10,WHITE);
    for (int y=-ry;y<=ry;++y) for(int x=-rx;x<=rx;++x) {
        int px=cx+x,py=cy+y;
        if ((unsigned)px>=W || (unsigned)py>=H) continue;
        float u=(float)x/rx, v=(float)y/ry, q=1-u*u-v*v;
        if (q<0) continue;
        float z=sqrtf(q), sx=.94f*u-.341f*v, sy=.341f*u+.94f*v;
        float xx=ca*sx+sa*z, zz=ca*z-sa*sx;
        float first=-1,second=-1;
        int face=0;
        for(int k=0;k<32;++k) {
            float dot=faces[k].x*xx+faces[k].y*sy+faces[k].z*zz;
            if (dot>first) { second=first;first=dot;face=k; }
            else if(dot>second) second=dot;
        }
        float light=z*.69f-u*.42f-v*.59f;
        Ink color=face<12 ? (light>.79f?0x294482:light>.12f?0x111e4a:0x060c24) :
                  (light>.62f?0xfffefa:light>.22f?0xd6f0ff:light>-.14f?0x8cc8f9:0x5485d8);
        if (first-second<.007f) color=face<12?NIGHT:0x37538a;
        if (power) {
            if (face<12) color=light>.35f?power->mid:NIGHT;
            else if (light<.48f) color=light>0?power->core:power->rim;
            if (first-second<.025f) color=power->core;
            if (first-second<.009f) color=WHITE;
        }
        if (z<.25f) color=power?power->rim:(light<.08f?0xffab28:0x7bafff);
        if (z<.17f) color=NIGHT;
        screen[py*W+px]=0xff000000|color;
    }
    glint(cx-radius/2,cy-radius*3/4,11+wave(t*.14f,4));
}

static void confetti(int t)
{
    static const Ink colors[]={RED,GOLD,WHITE,ICE,0xff9423};
    for(int i=0;i<112;++i) {
        int speed=2+i%3;
        int x=(i*137+t*speed)%570-26;
        int y=(i*43+t*speed/2)%322-18;
        int w=wave(i*2.f+t*.18f,4);
        Ink c=colors[i%5];
        for (int j=0;j<6;++j) rect(x+w*j/5,y+j,3,1,c);
    }
}

/* Custom slanted nine-row arcade title, with ink, extrusion and a sweep
 * across the gold face. The rows are G, O, A, L and the exclamation mark. */
static const uint8_t title[5][9]={
    {62,127,99,96,111,103,99,127,62},
    {62,127,99,99,99,99,99,127,62},
    {28,62,119,99,99,127,127,99,99},
    {96,96,96,96,96,96,99,127,127},
    {112,112,112,112,112,96,0,112,112}
};
static void lettering(int t)
{
    const int pos[]={0,8,16,24,32};
    const int unit=7;
    for(int layer=0;layer<5;++layer) {
        const int borders[]={6,4,4,2,0},offset[]={7,7,0,0,0};
        Ink palette[]={NIGHT,0xc23620,NIGHT,0xfff9bd,0};
        int b=borders[layer];
        for (int l=0;l<5;++l) {
            int age=t-2*l;
            int shift=age<10?(10-age)*(10-age)*3:0;
            int top=94+offset[layer]-(age>=10 && age<17 ? wave((age-10)*.45f,5):0);
            for (int row=0;row<9;++row) for(int col=0;col<7;++col) {
                if (!(title[l][row] & (64>>col))) continue;
                for(int i=-b;i<9+b;++i) {
                    int y=row*9+i;
                    int x=27+(pos[l]+col)*unit+(81-y)/5-shift;
                    Ink c=palette[layer];
                    if(layer==4) {
                        int shine=(t*9)%480-75;
                        c=y<6?WHITE:y<36?0xfff37d:y<41?0xffe337:y<64?0xffbf16:0xff9117;
                        if (x+y/2>=shine && x+y/2<shine+22) c=WHITE;
                    }
                    span(x-b,top+y,x+unit+b,c);
                }
            }
        }
    }
}

/* ゴーーール！ in block katakana. */
static void shout(int t)
{
    int x=59-limit(14-t,0,14)*22,y=40;
    slash(x+3,y+5,192,42,NIGHT);
    slash(x,y,192,42,RED);
    slash(x,y,192,3,0xff9d65);
    slash(x-8,y,5,42,GOLD);
    slash(x-16,y,4,42,WHITE);
    x+=10; y+=12;
    rect(x,y,25,5,WHITE);rect(x+20,y,5,20,WHITE);rect(x,y+15,25,5,WHITE);
    rect(x+20,y-7,4,5,WHITE);rect(x+27,y-7,4,5,WHITE);
    for(int i=0;i<3;++i) rect(x+34+i*26,y+6,22,6,WHITE);
    x+=111;
    rect(x+4,y-3,5,18,WHITE);
    for(int i=0;i<9;++i) span(x+4-i/2,y+12+i,x+10-i/2,WHITE);
    rect(x+13,y-5,5,26,WHITE);
    for(int i=0;i<14;++i) rect(x+17+i,y+16-i*2/3,2,6,WHITE);
    slash(x+44,y-4,7,16,WHITE);rect(x+39,y+15,6,6,WHITE);
}

static void glyph(int x,int y,const uint8_t *mask,int scale,Ink ink)
{
    for(int i=0;i<7;++i) for(int j=0;j<5;++j)
        if (mask[i]&(16>>j)) rect(x+j*scale,y+i*scale,scale,scale,ink);
}

static void scoreboard(int t)
{
    int y=213+limit(27-t,0,10)*9;
    slash(38,y+4,445,52,NIGHT);
    slash(38,y,445,50,WHITE);
    slash(41,y+3,438,44,NIGHT);
    slash(44,y+6,152,38,scene.side?0x702348:0xd71939);
    slash(327,y+6,149,38,scene.side?0x046ade:0x163971);
    rect(250,y+23,12,5,0x98b3db);
    for(int k=0;k<2;++k) {
        int x=k?396:114;
        const char *name=nsr_team_name(scene.team[k],k);
        int start=x-(int)strlen(name)*6+1;
        for(int l=0;name[l];++l)
            glyph(start+l*12,y+18,letters[name[l]-'A'],2,WHITE);
        int points=scene.score[k];
        bool scored=k==scene.side;
        int dy=scored && t<41 ? wave((t-24)*.4f,4):0;
        Ink ink=scored?GOLD:WHITE;
        int s=points>9?4:5;
        int left=(k?289:223)-(points>9?22:12);
        int top=y+25-7*s/2-dy;
        if(points>9) glyph(left,top,digits[points/10],s,ink);
        glyph(left+(points>9?24:0),top,digits[points%10],s,ink);
        if(scored) {
            slash(x-70,y+46,140,4,GOLD);
            int bump=wave(t*.18f,2);
            for(int i=0;i<6;++i) span(x-8+i,y-12+i+bump,x+8-i,GOLD);
        }
    }
}

/* Two slanted panels meet over the last goal picture and part over the
 * live field. Scale the same edges to the player's actual view and zoom. */
static void shutters(Ink *pixels, int w, int h, int step, int duration, bool rgba)
{
    struct { int edge; Ink color; } bands[] = {
        {2, WHITE}, {9, GOLD}, {12, NIGHT}, {15, ICE}, {30, BLUE},
        {44, 0x103b92}, {50, 0x152960}, {90, 0x0b1940}, {W, NIGHT}
    };
    enum { COUNT = sizeof bands / sizeof bands[0] };
    int gap = (w/2 + w/14 + 1) * (duration*duration - step*step) / (duration*duration);
    for (int i = 0; i < COUNT; ++i) {
        Ink c = bands[i].color;
        if (rgba) c = ((c & 255) << 16) | (c & 0xff00) | (c >> 16);
        bands[i].color = 0xff000000u | c;
        bands[i].edge = gap + (bands[i].edge * w + W/2) / W;
    }
    for (int y = 0; y < h; ++y) {
        Ink *row = pixels + y*w;
        int mid = w/2 + (h - 2*y)*w / (14*h);
        int left = mid - gap, right = mid + gap;
        for (int i = 0; i < COUNT; ++i) {
            int a = limit(mid - bands[i].edge, 0, w);
            int b = limit(mid + bands[i].edge, 0, w);
            for (int x = a; x < left; ++x) row[x] = bands[i].color;
            for (int x = right; x < b; ++x) row[x] = bands[i].color;
            left = a;
            right = b;
        }
    }
}

int nsr_goal_contact(int *right,int *height)
{
    if (!scene.age || scene.age>LEAD_IN || nsr_keeper_flying() || nsr_cut.kind==KEEPER_SAVE) return 0;
    *right=!scene.side;
    *height=scene.contact_y;
    return (int)scene.age;
}

bool nsr_goal_revealing(void) { return scene.pitch > SETTLE; }

void nsr_goal_reveal(uint32_t *pixels, int w, int h, bool rgba)
{
    int remaining = SETTLE + OPEN - (int)scene.pitch;
    shutters(pixels, w, h, remaining, OPEN, rgba);
}

const uint32_t *nsr_goal_picture(int *width,int *height)
{
    if(scene.age<=LEAD_IN || nsr_goal_revealing()) return NULL;
    int t=(int)(scene.age-LEAD_IN-1);
    int flight=limit(11-t,0,11);
    int x=387-flight*flight*4+wave(t*.09f,4);
    int y=120+flight*4+wave(t*.14f,4);
    int r=65-flight*4+(t>=11 && t<22?wave((22-t)*.29f,9):0);
    if (t<86) {
        stadium(t);
        goal_terrace(screen,t,scene.side);
        net(t,x,y);
        burst(x,y,t);
        confetti(t);
        nsr_football(x,y,r,t,0);
        lettering(t);
        shout(t);
        glint(58,98,7+wave(t*.12f,6));
        glint(251,167,7+wave(t*.16f,6));
    }
    if (t>=72) {
        int remain=limit(86-t,0,14);
        scoring_end(screen,t,scene.side,scene.team[scene.side],H*remain*remain/196);
    }
    scoreboard(t);
    if (scene.rebuild || scene.pitch) {
        /* The original scroll routine takes longer to draw the centre.
         * Pace the edges accordingly. Only the live pitch triggers opening. */
        int redraw = nsr_pace_steady() ? 11 : 25;
        int step = scene.pitch ? redraw + (int)scene.pitch : limit((int)scene.rebuild, 0, redraw);
        shutters(screen, W, H, step, redraw + SETTLE, false);
    }
    *width=W;
    *height=H;
    return screen;
}
