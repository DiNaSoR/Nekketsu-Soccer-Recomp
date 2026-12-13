/* Each captain has separate kick and header poses. Movement is
 * authored facing right, then mirrored to match the actual ball velocity.
 * The lettering always reads left to right. Draw never advances the clock. */
#include "arcade.h"
#include "stadium.h"
#include <stdlib.h>
#include "cyc_core.h"
#include "counter_assets.inc"
#include <string.h>

/* Same order as the scoreboard. Look up the returning team from restored RAM,
 * so a replay or side change needs no extra state in the network protocol. */
enum { DRAGON, LION, ONI, SHARK, FOX, GUARDIANS };
static const struct { const char *name; Energy ink; } guardians[GUARDIANS] = {
    {"SUN DRAGON",  {0x55102b,0xce2513,0xff7612,0xffeb59}},
    {"JADE LION",   {0x072e36,0x007052,0x00e69b,0xffdf66}},
    {"THUNDER ONI", {0x250b4f,0x6912b7,0xbd46ff,0xf5bfff}},
    {"TIDAL SHARK", {0x091d53,0x004aba,0x00aeff,0x73ffff}},
    {"SHADOW FOX",  {0x17112e,0x7a093f,0xff2159,0xffcad7}}
};

static int returning_school(void)
{
    return nsr_school_index(cyc_cpu_ram()[0x508+nsr_cut.left]);
}

const Energy *nsr_school_energy(int school)
{
    static const Energy neutral={0x18213c,0x334582,0x91afff,0xffffa3};
    return (unsigned)school>=GUARDIANS ? &neutral : &guardians[school].ink;
}

const Energy *nsr_counter_energy(void) { return nsr_school_energy(returning_school()); }

void nsr_counter_mix(int16_t *pcm, size_t count)
{
    if (!nsr_cut.age || !count) return;
    if (nsr_cut.kind>=KEEPER_SHOT) {
        enum { RUN=30*KEEPER_FRAMES, FLIGHT=144, STOP=RUN+5*FLIGHT };
        int school=limit(returning_school(),0,4), frame=nsr_cut.age-1;
        if (nsr_cut.kind==KEEPER_SAVE) frame+=STOP;
        else if (nsr_keeper_flying()) {
            int travel=nsr_keeper.flight+nsr_keeper.impact;
            if (!travel || travel>FLIGHT) return;
            frame=RUN+school*FLIGHT+travel-1;
        } else frame+=(school*6+(nsr_cut.kind==AWAKEN ? 2 : nsr_keeper.voice%6))*KEEPER_FRAMES;
        const uint8_t *track=keeper_audio+frame*400;
        for(size_t i=0;i<count;++i) {
            unsigned j=(unsigned)(i*800/count);
            int v=expand_pcm[track[j/2]];
            if((j&1) && j<799) v=(v+expand_pcm[track[j/2+1]])/2;
            pcm[i]=(int16_t)limit(v+pcm[i]/6,-32768,32767);
        }
        return;
    }
    /* The PCM is divided into exactly 84 intervals. A replay can reconstruct
     * any interval without advancing a second audio cursor. */
    const int16_t *track = effects[nsr_cut.kind-1] + (nsr_cut.age-1)*400;
    int volume = nsr_cut.age>76 ? 20+(nsr_cut.age-76)*10 : 20;
    for (size_t i=0; i<count; ++i) {
        unsigned pos = (unsigned)(i*800/count), j = pos/2;
        int v=track[j];
        if ((pos&1) && (j!=399 || nsr_cut.age<COUNTER_FRAMES)) v=(v+track[j+1])/2;
        pcm[i]=(int16_t)limit(v+pcm[i]*volume/100,-32768,32767);
    }
}

enum { SCHOOL_POSES=6, MOVE_POSES=3, SPIRITS=GUARDIANS*SCHOOL_POSES, KEEPERS=SPIRITS+2*GUARDIANS };

static void cel(int id,int cx,int cy,int size,Ink silhouette)
{
    int x0=cx-size/2, y0=cy-size/2;
    int col[W], lo=limit(x0,0,W), hi=limit(x0+size,0,W);
    for(int x=lo;x<hi;x++) col[x]=(x-x0)*224/size;
    for(int y=limit(y0,0,H);y<limit(y0+size,0,H);y++) {
        const uint8_t *row=cels[id].pixels+((y-y0)*224/size)*224;
        for(int x=lo;x<hi;x++) {
            int k=row[col[x]];
            if(k) screen[y*W+x]=0xff000000u | (silhouette ? silhouette : cels[id].palette[k]);
        }
    }
}

/* Square-ended strokes keep the small sparks legible at native resolution. */
static void line(int x,int y,int dx,int dy,int weight,Ink color)
{
    int ax=dx<0?-dx:dx, ay=dy<0?-dy:dy, n=ax>ay?ax:ay;
    if(!n) return;
    for(int j=0;j<=n;j++)
        rect(x+j*dx/n-weight/2,y+j*dy/n-weight/2,weight,weight,color);
}

static void tunnel(int t,int x,int y,const Energy *e)
{
    for(int row=0;row<H;row++) {
        int d=row>y?row-y:y-row;
        span(0,row,W,d>118?NIGHT:d>88?e->dark:t>=48?(d>44?e->dark:e->mid):d>44?e->mid:e->rim);
        if((row&3)==0) span(0,row,W,d>60?NIGHT:e->mid);
    }
    for(int k=0;k<116;k++) {
        int v=(k*79+21)%H;
        int a=(k*313+t*(8+k%23))%827-300;
        int len=18+k*71%285;
        rect(a,v,len,k%7==0?4:1+k%2,k%6==0?e->core:k%3?e->dark:e->rim);
    }
    if(t>=20 && t<=49) {
        for(int i=0;i<64;i++) {
            float a=i*2.39996f;
            int d=46+(i*61+t*13)%232;
            int dx=wave(a,160),dy=wave(a+1.571f,105);
            line(x+dx*d/100,y+dy*d/100,dx,dy,1+i%4,i%4?NIGHT:e->core);
        }
    }
}

static void shock(int x,int y,int t,const Energy *e)
{
    int r=20+t*11;
    ring(x,y,r+6,3,e->rim);
    ring(x,y,r,limit(13-t,2,12),e->core);
    ring(x,y,r-3,3,WHITE);
    for(int k=0;k<34;k++) {
        float a=k*2.39996f;
        int d=6+t*(4+(k*17)%13), len=8+(k*19)%34;
        int px=x+wave(a,d), py=y+wave(a+1.571f,d);
        line(px,py,wave(a,len),wave(a+1.571f,len),k%3+2,k%2?e->core:WHITE);
        if(k%6==0) glint(px,py,10);
    }
}

static void aura(int x,int y,int r,int t,const Energy *e)
{
    for(int k=0;k<3;k++) {
        int gap=(t*3+k*12)%36;
        ring(x,y,r+gap+4,2+k,e->core);
    }
    for(int k=0;k<12;k++) {
        float a=k*.5236f+t*.11f;
        int px=x+wave(a,r+3), py=y+wave(a+1.571f,r+3);
        for(int j=1;j<=5;j++) {
            float spin=a+j*.145f;
            int d=r+j*6+(k*31+j*17+t*3)%11;
            int nx=x+wave(spin,d), ny=y+wave(spin+1.571f,d);
            if(nsr_cut.kind==COUNTER_KICK) nx-=j*j*2;
            line(px,py,nx-px,ny-py,8-j,e->rim);
            line(px,py,nx-px,ny-py,limit(5-j,1,4),k%2?WHITE:e->core);
            px=nx;py=ny;
        }
    }
}

static void caption(const char *str,int x,int y,int scale)
{
    const Energy *e=nsr_counter_energy();
    static const uint8_t dot[7]={0,0,0,0,0,6,6};
    for(int layer=2;layer>=0;--layer) {
        int pos=x;
        for(const char *p=str;*p;p++) {
            if(*p==' ') { pos+=scale*3;continue; }
            const uint8_t *mask=*p=='.'?dot:*p<='9'?digits[*p-'0']:letters[*p-'A'];
            int thick=layer?scale/2+1:0;
            for(int v=0;v<scale*7;v++) {
                int dx=pos+(7*scale-v)/4;
                Ink ink=layer==2?e->mid:layer==1?NIGHT:v<scale*3?WHITE:e->core;
                for(int u=0;u<5;u++) if(mask[v/scale]&(16>>u))
                    rect(dx+u*scale-thick,y+v-thick+(layer==2?scale:0),scale+thick*2,1+thick*2,ink);
            }
            pos+=scale*6;
        }
    }
}

static void portrait(int t,int base,const Energy *e)
{
    /* Near-eye positions in the two 224px portraits of each captain.
     * Anchor the punch-in to the glare, even for a shaved head or mask. */
    static const uint8_t eye[5][2][2]={
        {{124,127},{120,120}}, {{134,95},{136,83}}, {{109,110},{132,108}},
        {{130,124},{128,113}}, {{137,140},{133,147}}
    };
    int into=limit(6-t,0,6), ex=129+t*2-into*into*6;
    if(base>=0) {
        const uint8_t *p=eye[base/SCHOOL_POSES][nsr_cut.kind-1];
        int size=354+t*3, x=ex+(112-p[0])*size/224;
        int y=limit(118+(112-p[1])*size/224,298-size/2,192);
        cel(base,x+7,y,size,e->rim);
        cel(base,x,y,size,0);
        glint(ex,y+(p[1]-112)*size/224,limit(16-(t-12)*(t-12),0,16));
    } else {
        nsr_football(ex,145,98+t,t,e);
    }
    for(int y=0;y<H;y++) {
        int edge=335-y/4+into*into*5;
        span(edge-10,y,edge-5,e->core);
        span(edge,y,edge+4,WHITE);
        span(edge+4,y,W,NIGHT);
        span(edge+10,y,W,(y/4)%2?e->mid:e->dark);
        if((y%11)==3) span(edge+20+(t*27+y*31)%172,y,W,e->rim);
    }
}

static void contact(int t,int base,const Energy *e)
{
    bool kick=nsr_cut.kind==COUNTER_KICK;
    int bx=kick?294:322, by=kick?60:124;
    int d=t-34, r=26+d;
    /* The expanding ring would cover a diving player's eyes. Light the
     * silhouette from behind and keep only the ball and glint in front. */
    if(d>=0 && !kick) {
        shock(bx+d*d/3,by,d,e);
        aura(bx+d*d/3,by,r,t,e);
    }
    if(base<0) {
        shock(bx,by,t-20,e);
    } else if(t<29) {
        int dt=t-20, x=40+dt*13, y=211-dt*8;
        int id=base+1;
        cel(id,x-54,y+18,222,e->mid);
        cel(id,x-23,y+7,222,e->core);
        cel(id,x,y,222,0);
    } else {
        int dt=limit(t-34,0,16), pull=limit(34-t,0,5);
        /* Position the forehead (not the tips of the hair) against the ball. */
        static const uint8_t forehead[5][2]={{209,107},{220,93},{205,103},{211,109},{209,110}};
        int scale=(kick?246:300)+dt;
        int x=166, y=154;
        if(!kick) {
            const uint8_t *p=forehead[base/SCHOOL_POSES];
            x=bx-25-(p[0]-112)*scale/224;
            y=by-(p[1]-112)*scale/224;
        }
        x+=dt*2-pull*12;
        y+=dt+pull*6;
        int id=base+2;
        cel(id,x-29,y+5,scale,e->mid);
        cel(id,x-8,y+2,scale,e->core);
        cel(id,x,y,scale,0);
    }
    if(t<34) {
        bx-=d*16; by-=d*(kick?6:-3);
        for(int j=0;j<5;j++) rect(bx+15,by+j*7-15,40+j*19,3,j%2?WHITE:e->core);
        nsr_football(bx,by,24,t,0);
    } else {
        bx+=d*d/3; by+=kick?d*4:0;
        if(kick) {
            shock(bx,by,d,e);
            aura(bx,by,r,t,e);
        }
        nsr_football(bx,by,r,t,e);
        glint(bx-23,by,limit((kick?38:21)-d*5,0,38));
    }
}

/* The signature pattern is behind the captain and the guardian. Its phase
 * is a function of the cut clock alone, including on a corrected frame. */
static void signature(int school,int t,int x,int y,const Energy *e)
{
    switch(school) {
    case DRAGON:
        /* Solar disc with twisting jets of fire. */
        ring(x,y,92,92,e->mid);
        ring(x,y,87,16,e->rim);
        ring(x,y,88,4,e->core);
        for(int k=0;k<18;k++) {
            float a=k*.349066f+t*.025f;
            int px=x+wave(a,86), py=y+wave(a+1.571f,86);
            for(int j=1;j<=5;j++) {
                float u=a+j*.047f;
                int r=86+j*(13+wave(k+t*.37f,6));
                int nx=x+wave(u,r)-j*j*2, ny=y+wave(u+1.571f,r);
                line(px,py,nx-px,ny-py,17-3*j,e->rim);
                line(px,py,nx-px,ny-py,11-2*j,e->core);
                px=nx;py=ny;
            }
        }
        break;
    case LION:
        /* Coils of jade wind and the square-holed coins of good fortune. */
        for(int k=0;k<7;k++) {
            float a=k*.897598f+t*.05f;
            int cx=x+wave(a,159), cy=y+wave(a+1.571f,95);
            int px=cx+wave(a,60), py=cy+wave(a+1.571f,60);
            for(int j=1;j<=24;j++) {
                float u=a+j*.27f;
                int nx=cx+wave(u,60-j*2), ny=cy+wave(u+1.571f,60-j*2);
                line(px,py,nx-px,ny-py,11-j/3,e->rim);
                line(px,py,nx-px,ny-py,2,0xa6ffe6);
                px=nx;py=ny;
            }
            ring(cx,cy,13,13,NIGHT);
            ring(cx,cy,11,11,0xd68a21);
            ring(cx,cy-1,10,10,e->core);
            rect(cx-4,cy-5,8,8,e->dark);
            glint(cx-6,cy-8,5);
        }
        break;
    case ONI:
        /* Forking bolts step on threes, like inked animation exposures. */
        for(int k=0;k<9;k++) {
            int px=x,py=y;
            for(int j=1;j<=8;j++) {
                int nx=x+(k%2?1:-1)*j*45;
                int ny=y+(k-4)*j*7+((k*71+j*33+(t/3)*11)%53)-26;
                line(px,py,nx-px,ny-py,10,e->rim);
                line(px,py,nx-px,ny-py,3,WHITE);
                if(j%3==2) line(nx,ny,nx-px,py-ny,3,e->core);
                px=nx;py=ny;
            }
        }
        break;
    case SHARK:
        /* Two overlapping wave fronts break into white spray. */
        for(int k=0;k<2;k++) for(int i=0;i<W;i+=2) {
            float a=i*.028f-t*.22f+k*2.2f;
            int top=164+k*31+wave(a,25)+wave(2*a,9);
            rect(i,top,2,245-top,k?e->mid:e->rim);
            rect(i,top,2,8,e->core);
            rect(i,top,2,3,WHITE);
            if(i%20==0) ring(i,top-22+wave(a*5,18),3,2,WHITE);
        }
        break;
    case FOX: {
        /* Crimson eclipse. Three luminous crescent afterimages cut the sky. */
        int r=97+wave(.19f*t,8);
        ring(x,y,r,r,e->rim);
        ring(x+23,y-18,r-7,r-7,e->dark);
        for(int k=0;k<3;k++) {
            int px=0,py=0;
            for(int j=0;j<=26;j++) {
                float a=t*.095f+k*2.0944f+j*.061f;
                int nx=x+wave(a,184),ny=y+wave(a+1.571f,107);
                if(j) line(px,py,nx-px,ny-py,1+j*(26-j)/17,k?e->rim:e->core);
                px=nx;py=ny;
            }
            glint(px,py,9);
        }
        break;
    }
    }
}

static void release(int t,int school,const Energy *e)
{
    int entry=limit(54-t,0,8), exit=limit(t-72,0,12);
    int roar=t-57, punch=limit(6-roar,0,6);
    bool kick=nsr_cut.kind==COUNTER_KICK;
    int bx=384+wave(t*.23f,7)+exit*exit*4, by=116+wave(t*.24f,6);
    int r=roar<0?45-roar:55+roar/3;
    int cx=bx-203-entry*entry*(kick?3:6), cy=116+entry*entry*(kick?3:0);
    if(school==SHARK) cy+=wave(t*.29f,6);
    if(school==FOX) cx+=wave(t*.35f,9);
    if(school==ONI && roar>=0 && roar<8) cy+=roar%2?4:-4;
    signature(school,t,cx+8,cy+6,e);
    if(roar>=0 && roar<12) shock(bx-62,by,roar,e);
    aura(bx,by,r,t,e);
    if(school>=0) {
        int id=SPIRITS+school*2+(roar>=0);
        int size=roar<0 ? 181+roar*2 : 196+punch*3+wave(roar*.23f,3);
        cx+=roar<0 ? -16-roar : punch*3;
        cel(id,cx-31,cy+4,size,e->mid);
        cel(id,cx-10,cy+1,size,e->core);
        cel(id,cx,cy,size+8,NIGHT);
        cel(id,cx,cy,size,0);
    }
    nsr_football(bx,by,r,t,e);
    for(int i=0;i<29;i++) {
        int px=(i*83+W*8-t*34)%W;
        int py=(i*67+45)%H;
        if(py<65||py>184) glint(px,py,4+i%7);
    }
}

/* Three goalkeeper drawings. The ball hits the palms before the decision
 * between a locked catch and a full-body punch. */
/* Coordinates at the 322px working scale. The thumb and fingers of the
 * near glove sit in front of the ball. The far palm supports it from behind.
 * Capture the actual pixels from this pose so all five kits can be mirrored. */
typedef struct { int palm_x,palm_y,hand_edge,hand_top,hand_bottom,fist_y; } Grip;
static const Grip grips[]={
    {225,159,213,126,221,169}, {225,166,211,140,238,179},
    {230,181,218,136,222,180}, {249,151,243,103,211,166},
    {215,182,178,151,233,177}
};

static void near_glove(int pose,int ox,int oy,const Grip *g)
{
    for(int y=g->hand_top;y<g->hand_bottom;y++) {
        const uint8_t *row=cels[pose].pixels+(y*224/322)*224;
        for(int x=g->palm_x-59;x<g->hand_edge;x++) {
            int k=row[(x+2)*224/322];
            if(k && (unsigned)(oy+y)<H && (unsigned)(ox+x)<W)
                screen[(oy+y)*W+ox+x]=0xff000000u|cels[pose].palette[k];
        }
    }
}

static void keeper_scene(int t,int school,const Energy *e)
{
    bool save=nsr_cut.kind==KEEPER_SAVE;
    int id=KEEPERS+7*school;
    if(t<26) {
        int enter=limit(7-t,0,7);
        int x=128+t*2-enter*enter*6;
        cel(id,x+8,162,352+t*3,e->rim);
        cel(id,x,162,352+t*3,0);
        for(int y=0;y<H;y++) {
            int edge=328-y/4+enter*enter*4;
            span(edge-5,y,edge,e->core);
            span(edge,y,W,NIGHT);
            if(y%4==0) span(edge+5,y,W,e->dark);
            if(y%19==0) span(edge+8+(t*19+y*73)%213,y,W,e->mid);
        }
        return;
    }
    const Grip *g=grips+school;
    int punch=save?0:limit(t-55,0,18);
    int approach=limit(40-t,0,14);
    int recoil=t<40?0:limit(48-t,0,8);
    int ox=-recoil*2+recoil*wave(t*2,1);
    int oy=limit(155-g->palm_y,-28,0);
    int bx=g->palm_x+ox+approach*approach*2, by=g->palm_y+oy-approach*3;
    int radius=46;
    signature(school,t,210,128,e);
    if(t>=40 && t<55) shock(bx,by,t-40,e);
    if(t<76 || save) {
        int pose=id+1+(punch>0);
        if(punch) {
            ox=-48+limit(punch,0,9)*5;
            oy=152-g->fist_y;
            bx=ox+351+punch*punch/3;
            by=152-punch*2;
            radius-=punch/2;
            if(punch<15) shock(bx,by,punch,e);
        } else if(!save && t>51) {
            bx+=(t-51)*(t-51)*3;
            by-=t-51;
        }
        if(t>=40) {
            if(save) {
                for(int j=0;j<3;j++) {
                    int r=58+((t*3+j*14)%42);
                    ring(bx,by,r,2,e->core);
                }
            } else aura(bx,by,radius,t,e);
        }
        cel(pose,159+ox-9,162+oy,322,e->rim);
        cel(pose,159+ox+3,160+oy,326,NIGHT);
        cel(pose,159+ox,161+oy,322,0);
        nsr_football(bx,by,radius,save&&t>44?44:t,t>=40?e:NULL);
        if(t>=40 && t<48) glint(bx-22,by-13,34-4*(t-40));
        if(!punch) near_glove(pose,ox,oy,g);
    } else {
        /* Full-body guardian springs off the keeper's fist and leads the
         * wipe down onto the same pitch the hosts are about to draw. */
        int d=t-76, x=197-limit(5-d,0,5)*32+limit(d-22,0,12)*12;
        int y=106+wave(d*.22f,9);
        int animal=id+3+(d/5)%4;
        cel(animal,x-56,y+10,323,e->mid);
        cel(animal,x-20,y+4,323,e->core);
        cel(animal,x,y,329,NIGHT);
        cel(animal,x,y,323,0);
        aura(x+189,y+10,39,t,e);
        nsr_football(x+189,y+10,36+t%3,t,e);
    }
}

/* Open and close directly on the player's field, including the chosen zoom.
 * Outside the two moving edges there is never a blank, single-colour frame. */
bool nsr_counter_sliding(void)
{
    return nsr_cut.kind && nsr_cut.age && nsr_cut.age<=nsr_cut_length() &&
           (nsr_cut.age<=6 || nsr_cut.age>nsr_cut_length()-7);
}

void nsr_counter_slide(uint32_t *pixels,int w,int h,bool rgba)
{
    bool opening=nsr_cut.age<=6;
    int step=opening?nsr_cut.age:nsr_cut_length()+1-nsr_cut.age;
    int extent=step*H*(opening?28:24)/288;
    const Energy *e=nsr_counter_energy();
    for(int y=0;y<h;y++) {
        int v=y*H/h;
        for(int x=0;x<w;x++) {
            int u=x*W/w;
            int dy=v-H/2+(u-W/2)/10;
            int d=extent-(dy<0?-dy:dy);
            if(d<0) continue;
            Ink c=d<3?e->core:d<5?WHITE:d<10?NIGHT:screen[v*W+u];
            if(rgba) c=((c&255)<<16)|(c&0xff00)|((c>>16)&255);
            pixels[y*w+x]=0xff000000u|c;
        }
    }
}

const uint32_t *nsr_counter_picture(int *width, int *height)
{
    if(!nsr_cut.kind || !nsr_cut.age || nsr_cut.age>nsr_cut_length()) return NULL;
    int t=nsr_cut.age-1;
    /* The returner's side is already in the saved cut. Use the same restored
     * match RAM as the HUD, independent of camera, local slot or spectator. */
    int team=cyc_cpu_ram()[0x508+nsr_cut.left], school=nsr_school_index(team);
    int base=school*SCHOOL_POSES+(nsr_cut.kind-1)*MOVE_POSES;
    const Energy *e=nsr_counter_energy();
    bool kick=nsr_cut.kind==COUNTER_KICK;
    bool keeper=nsr_cut.kind>=KEEPER_SHOT, save=nsr_cut.kind==KEEPER_SAVE;
    tunnel(t,kick?294:322,kick?60:124,e);
    bool awaken=nsr_cut.kind==AWAKEN;
    if(awaken) {
        school=limit(school,0,4);
        int flash=limit(9-abs(t-43),0,9);
        int x=120+limit(t,0,44)*2;
        signature(school,t,270,137,e);
        if (t<47) {
            int size=219+2*t;
            cel(SPIRITS+school*2+(t>29),379,124,size,e->mid);
            cel(SPIRITS+school*2+(t>29),370,122,size,0);
            cel(school*SCHOOL_POSES,x-7,154,size+24,e->core);
            cel(school*SCHOOL_POSES,x,152,size+24,0);
        } else {
            release(48+(t-47)*35/60,school,e);
        }
        if (flash) ring(234,122,30+(9-flash)*21,flash*2,WHITE);
        for (int j=0;j<32;++j) {
            int u=(j*67+t*17)%562-32, v=(j*91+2*t)%272;
            if (v<44 || v>200) glint(u,v,3+j%9);
        }
    } else if(keeper) keeper_scene(t,limit(school,0,4),e);
    else if(t<20) portrait(t,base,e);
    else if(t<48) {
        signature(school,t,210,125,e);
        contact(t,base,e);
    } else release(t,school,e);

    if(nsr_cut.left)
        for(int y=0;y<H;y++) for(int x=0;x<W/2;x++) {
            Ink *a=&screen[y*W+x], *b=&screen[y*W+W-1-x], c=*a;
            *a=*b;*b=c;
        }
    if(awaken) {
        const char *name=t<47 ? "AWAKENING" : guardians[school].name;
        int x=256-(int)strlen(name)*18+limit(8-t,0,8)*22;
        slash(18,215,504,62,NIGHT);
        slash(19,215,503,3,e->core);
        caption(name,x,223,6);
        caption(nsr_team_name(team,nsr_cut.left),18,19,3);
    } else if(keeper && t<26) {
        int x=nsr_cut.left?14:301;
        caption(nsr_team_name(team,nsr_cut.left),x+93-(int)strlen(nsr_team_name(team,nsr_cut.left))*9,69,3);
        caption("KEEPER",x+6,103,5);
        caption(save?"BARRIER":"COUNTER",x+8,153,4);
    } else if(!keeper && t<20) {
        int slide=limit(7-t,0,7), x=nsr_cut.left?12-slide*slide*6:291+slide*slide*6;
        if(school>=0) {
            const char *name=nsr_team_name(team,nsr_cut.left);
            caption(name,x+105-(int)strlen(name)*9,71,3);
        }
        caption("COUNTER",x,106,5);
        caption(nsr_cut.speed==255?"MAX":"X1.5",x+49,158,4);
    } else if(t>=(save?40:keeper?76:48)) {
        int enter=limit((save?46:keeper?82:54)-t,0,6), leave=limit(t-(nsr_cut_length()-11),0,11);
        int x=65+(enter*enter-leave*leave)*9*(nsr_cut.left?1:-1);
        for(int y=219;y<282;y++) {
            int a=x-18-(y-219)/4;
            span(a-28,y,a+425,y<223||y>=278?e->rim:NIGHT);
            span(a-38,y,a-32,e->core);
            span(a+430,y,a+441,e->core);
        }
        const char *name=save?"SUPER SAVE":school>=0?guardians[school].name:(kick?"SUPER KICK":"POWER DIVE");
        caption(name,x+189-(int)strlen(name)*18,225,6);
    }
    if(nsr_counter_sliding()) return NULL;
    for(int x=0;x<W;x++) {
        int bar=8+(W-x)/65;
        rect(x,0,1,bar,NIGHT); rect(x,bar,1,2,e->core);
        rect(x,H-bar,1,bar,NIGHT); rect(x,H-bar-2,1,2,e->core);
    }
    *width=W;*height=H;
    return screen;
}

/* World-space breach. The far lip is under the swim cycle, the near lip
 * clips it against the turf. Both cameras project the same ball position. */
static void field_pixel(Ink *out,int w,int h,int x,int y,Ink color)
{
    if((unsigned)x<(unsigned)w && (unsigned)y<(unsigned)h)
        out[y*w+x]=0xff000000u|color;
}

/* Pull the mesh out from the shaded stadium, pin its edges and open a
 * tear only after a confirmed goal.
 * The shot heads into the upper half of the net at field y=245-42-6. */
void nsr_keeper_net(Ink *out,int w,int h,int cam_x,int cam_y)
{
    const int t=nsr_keeper.impact, dir=nsr_cut.left?-1:1;
    const int base=(dir>0 ? PITCH_W-1 : 0)-cam_x;
    if(!t || base-dir*144>=w+120 || base-dir*144< -120) return;
    const Energy *e=nsr_counter_energy();
    int bend=t<=5?t*6:30-(t-5)*3;
    for(int v=-27;v<=26;v++) {
        int y=197+v-cam_y;
        if((unsigned)y>=(unsigned)h) continue;
        int weight=729-v*v;
        int stretch=bend*weight/729;
        int radius=limit((t-3)*3,0,18);
        int hole=radius*radius-v*v;
        int tear=hole>0 ? (int)sqrtf((float)hole)+((v*19)&3) : 0;
        if (tear>5 && (v&3)==0) tear-=3+((v*7+t/2)&3);
        Ink *row=out+y*w;
        /* Walk from the deep edge towards the post, always sampling the
         * untouched texels on the field side of this row. */
        int post=141-(197+v-168)/8;
        for(int u=post-31-stretch;u<=post;u++) {
            int px=base-dir*u;
            if((unsigned)px>=(unsigned)w) continue;
            int sample=post-(post-u)*31/(31+stretch);
            int sx=base-dir*sample;
            int dx=u-(post-23-stretch/2);
            if(tear && dx>-tear && dx<tear) {
                row[px]=pitch_under_net(px+cam_x,y+cam_y);
                if(dx==1-tear || dx==tear-1) row[px]=0xff000000u|WHITE;
            } else if((unsigned)sx<(unsigned)w) row[px]=row[sx];
            int flare=limit(980-v*v-dx*dx,0,980)*(12-t)/52;
            if (flare) row[px]=wash(row[px],e->core,flare);
        }
    }
    int x=base-dir*(124-t*5), y=197-cam_y;
    /* A ball visible through the hole, short torn threads and a spray
     * moving outwards. Nothing is drawn over the goal on a charged save. */
    for(int j=0;j<42;j++) {
        int life=limit(t-(j%4),0,12);
        if(!life) continue;
        int dx=life*(2+j%6), dy=life*((j*7)%11-5)+life*life/9;
        int px=base-dir*(113-dx), py=y+dy;
        int len=1+j%7;
        for(int a=0;a<len;a++) {
            Ink c=j%3==0?e->core:j%3==1?WHITE:e->rim;
            field_pixel(out,w,h,px-dir*a,py-a*((j%5)-2)/3,c);
        }
    }
    int radius=limit(12-t/2,6,12);
    for(int a=-radius;a<=radius;a++) for(int b=-radius;b<=radius;b++) {
        int d=a*a+b*b;
        if(d>radius*radius) continue;
        if(t<4 && ((x+a)%4==0||(y+b)%4==0)) continue;
        Ink c=d>=(radius-2)*(radius-2)?e->rim:d<9?NIGHT:WHITE;
        field_pixel(out,w,h,x+a,y+b,c);
    }
}

void nsr_keeper_hit(Ink *out,int w,int h,int x,int y,int player)
{
    int t=nsr_keeper.travel-nsr_keeper.hit[player]+nsr_keeper.impact/2;
    if(t<0 || t>=7 || x< -36 || x>=w+36) return;
    const Energy *e=nsr_counter_energy();
    for(int j=0;j<11;j++) {
        float a=j*2.39996f;
        int radius=7+t*3,extent=limit(11+(j%5)-2*t,1,15);
        for(int d=0;d<extent;d++) {
            int px=x+wave(a,radius+d), py=y+wave(a+1.571f,radius+d);
            field_pixel(out,w,h,px,py,d<extent/2?WHITE:e->core);
            if(d<extent/2)field_pixel(out,w,h,px+1,py,e->rim);
        }
    }
}

static void ball_trail(Ink *out,int w,int h,int x,int y,int first);

/* Floor pass behind the players. Derive the wake from the interpolated ball
 * and its known convergence on the other box. Nothing is written into the
 * cached pitch or saved into a replay. A rewind reconstructs the same scar. */
static const Ink debris[GROUNDS][3]={
    {0x054e39,0x62c64e,0xc0f474}, {0x622422,0xd36136,0xffbc7e},
    {0x223047,0x859bb9,0xd8f1fa}, {0x9f6226,0xf6b963,0xfff2c9},
    {0x1668b3,0x75dfff,0xebffff}, {0x372134,0x996039,0xfadc91}
};

static void glaze(Ink *out,int w,int h,int x,int y,Ink color,int amount)
{
    if ((unsigned)x<(unsigned)w && (unsigned)y<(unsigned)h && amount>0) {
        Ink *p=out+y*w+x;
        *p=wash(*p,color,limit(amount,0,256));
    }
}

static int wake_y(int ground,int distance,int back)
{
    int slope=limit((ground-245)*256/limit(distance,72,800),-34,34);
    return ground+slope*back/256;
}

/* Coloured spill, retaining the surface's value detail underneath. */
static Ink radiance(Ink c, Ink tint, int amount)
{
    int r=(c>>16)&255, g=(c>>8)&255, b=c&255;
    r+=((255-r)*((tint>>16)&255)*amount)>>16;
    g+=((255-g)*((tint>>8)&255)*amount)>>16;
    b+=((255-b)*(tint&255)*amount)>>16;
    return 0xff000000u | r<<16 | g<<8 | b;
}

void nsr_keeper_pitch(Ink *out,int w,int h,int x,int ground,int camera_x,int camera_y)
{
    const int team=limit(returning_school(),0,4), dir=nsr_cut.left?-1:1;
    const int g=limit(nsr_peek(0x507),0,GROUNDS-1);
    const Energy *e=nsr_school_energy(team);
    const int impact=nsr_keeper.impact, tick=nsr_keeper.flight+impact;
    if (impact) { x=dir>0?903:120; ground=245; }
    int distance=(dir>0?864-x:x-160);
    int ramp=limit((tick-1)*23,0,256)*(12-impact)/12;
    if (!ramp) return;
    int hard = g==CONCRETE || g==ROCK || g==FROST;
    for(int back=-22;back<=410;back++) {
        int wx=x-dir*back, px=wx-camera_x;
        if ((unsigned)px>=(unsigned)w || wx<145 || wx>878) continue;
        int edge=limit((wx<512?wx-144:879-wx)*9,0,256);
        int energy=limit((410-back)*256/300,0,256)*limit((back+22)*6,0,256)/256;
        energy=energy*ramp/256*edge/256;
        if (!energy) continue;
        const int cy=wake_y(ground,distance,back)-camera_y;
        const int chop=wave(wx*.094f,2)+wave(wx*.37f,1);
        int span=limit(10+back/15,4,31)+chop;
        if (team==SHARK) span+=wave(back*.115f+tick*.23f,2);
        int deflect=wave(.13f*back+tick*.37f,2);
        int crack=chop+wave(wx*.25f,3)+((int)(grain(wx/2,18)%5)-2);
        int crest=wave(.08f*back-.23f*tick,3);
        int hot=limit(242-abs(back-57)*2,0,230)*energy/256;
        /* The flying ball lights the surface ahead of the creature. */
        if (back<134) {
            int halo=limit(256-abs(back-41)*3,0,256)*ramp/256*edge/256;
            for(int a=-86;a< -8;a++) {
                int py=cy+a;
                if ((unsigned)py>=(unsigned)h) continue;
                int light=limit(1600-(a+47)*(a+47),0,1600)*halo/3200;
                Ink *p=out+py*w+px;
                *p=radiance(*p,e->rim,light);
            }
        }
        /* Refract the actual chalk, rocks and mowing seams under the crest.
         * Take the column first to avoid directional smear or camera seams. */
        Ink base[101];
        for(int a=-50;a<=50;a++) if((unsigned)(cy+a)<(unsigned)h)
            base[a+50]=out[(cy+a)*w+px];
        for(int a=-46;a<=46;a++) {
            int py=cy+a;
            if ((unsigned)py>=(unsigned)h) continue;
            int q=abs(a), side=a<0?-1:1;
            int jitter=grain(wx,cy+a+camera_y)&7;
            int lip=q-span, rag=lip+jitter/3;
            int wavefront=limit(6-abs(lip),0,6);
            int push=side*wavefront*energy/(hard?630:405);
            if (team==SHARK && lip<0) push+=deflect;
            push=limit(push,-4,4);
            Ink c=base[a+50];
            if (push && (unsigned)(py+push)<(unsigned)h)
                c=wash(c,base[a+50+push],energy);
            /* Local bounce light, then contact shade under the guardian. */
            int light=limit(45-q,0,45)*hot/90;
            if (light) c=radiance(c,e->rim,light);
            if (q<18) c=wash(c,e->dark,(18-q)*hot/31);
            if (rag>0 && rag<=6)
                c=wash(c,debris[g][rag<=2?0:2],energy*(8-rag)/19);
            int d;
            switch(team) {
            case DRAGON: /* Charred trench, hot braided fissures and cinders. */
                d=abs(a-chop);
                if (d<15+jitter) c=wash(c,0x371427,(18-d+jitter)*energy/28);
                if (d<10 && d>=6+jitter/2) c=wash(c,0xef5012,energy*5/8);
                if (abs(a-crack)<2 || abs(d-9-crest)==0)
                    c=wash(c,jitter>4?0xffec76:0xff7215,energy*7/8);
                if (d<19 && ((grain(wx,py+camera_y+tick/4)&63)==0))
                    c=wash(c,e->core,energy);
                break;
            case LION: /* Three claw marks with emerald and gold pressure rings. */
                d=abs(a-chop-crest);
                if (d<=13 && (d<3 || abs(d-10)<3)) c=wash(c,0x073427,energy*3/4);
                if (d==3 || d==11 || (lip==0 && (back+tick)%18<13))
                    c=wash(c,d==11?e->core:e->rim,energy);
                if ((q+back/3+tick)%26<2 && q<span+7)
                    c=wash(c,0xb3ff80,energy/2);
                break;
            case ONI: /* Fused stone and electric fault lines. */
                d=abs(a-crack);
                if (rag<0) c=wash(c,0x270544,energy/2);
                if (d<=8) c=wash(c,e->rim,energy*(9-d)/14);
                if (d<=2) c=wash(c,d?e->mid:0xfff6ff,energy);
                if (abs(q+crack*side/2-13)<2) c=wash(c,e->core,energy/2);
                break;
            case SHARK: /* A displaced V bow wave breaking into distinct foam. */
                if (lip<1) {
                    c=wash(c,q<9?0x002563:0x0065a8,energy*4/5);
                    int ripple=(back+q*3+tick*2+chop)%29;
                    if (ripple<=2 && jitter<5) c=wash(c,0x40dffa,energy/2);
                }
                if (abs(lip)<=4) c=wash(c,0x1fe9fa,energy*(5-abs(lip))/6);
                if (rag==0 || (lip<=-2 && lip>=-6 && jitter==0))
                    c=wash(c,0xf5ffff,energy);
                if (abs(lip-8)==0) c=wash(c,e->core,energy/2);
                break;
            default: /* Fox: two intersecting, curling ink strokes. */
                d=abs(q-abs(crest*4+chop));
                if (d<9) c=wash(c,0x190e35,energy*(10-d)/11);
                if (d<2) c=wash(c,d?e->rim:e->core,energy);
                if (abs(lip-crest)<2 && (back+tick)%42<30)
                    c=wash(c,e->mid,energy*3/4);
                break;
            }
            out[py*w+px]=c;
        }
    }

    /* Short secondary bursts linger behind the nose, anchored to the
     * surface. Keep the foreground free for the player and the hit poses. */
    for(int j=0;j<37;j++) {
        int wx=158+j*19, back=(x-wx)*dir;
        if (back<53 || back>346) continue;
        unsigned n=grain(j,team);
        int side=(n&1)?1:-1;
        int where=wake_y(ground,distance,back)-camera_y+side*(8+(n>>2)%9);
        int a=limit(343-back,0,250)*ramp/256;
        int age=(tick+(n>>9)%24)%24;
        int len=5+(n>>4)%13;
        if(team==DRAGON) {
            int fl=limit(len+wave(.25f*tick+j,5),2,22);
            for(int d=0;d<fl;d++) {
                int dx=wx-camera_x-dir*d/2+wave(.33f*d+tick*.25f+j,2);
                int r=1+(fl-d)/5;
                for(int u=-r;u<=r;u++)
                    glaze(out,w,h,dx+u,where-d,abs(u)==r?e->mid:d<fl/3?e->core:e->rim,
                          a*(fl-d)/fl);
            }
        } else if (team==SHARK) {
            int px=wx-camera_x-dir*age/2, py=where+side*back/17-age*(24-age)/10;
            for(int d=0;d<6;d++) {
                glaze(out,w,h,px+dir*d,py+d,WHITE,a*(6-d)/6);
                glaze(out,w,h,px+dir*d,py+d+1,e->rim,a*(6-d)/7);
            }
        } else if(team==LION || team==FOX) {
            int px=wx-camera_x-dir*age/2, py=where-age+wave(.4f*age+j,5);
            for(int d=0;d<5;d++) {
                glaze(out,w,h,px+d,py+d*side/2,e->rim,a);
                if(d>0 && d<4) glaze(out,w,h,px+d,py+1+d*side/2,e->core,a);
            }
        }
    }
    /* Static world anchors for radial cracks in ice and stone, fresh clods
     * in soft ground, and branching arcs that run along the lifted seams. */
    for (int i=0;i<72;i++) {
        unsigned seed=grain(i,team);
        int wx=150+i*10+(seed&7), back=(x-wx)*dir;
        if (back<32 || back>382) continue;
        int strength=limit(382-back,0,256)*ramp/256;
        int side=(seed&8)?-1:1;
        int y0=wake_y(ground,distance,back)-camera_y+side*(5+(seed>>5)%12);
        int len=6+(seed>>11)%24;
        int electric=team==ONI && i%3==0;
        if (hard || electric) {
            int dx=0;
            for(int j=0;j<len;j++) {
                int px=wx+dx-j*dir, py=y0+j*side;
                if (px<145 || px>878) break;
                int a=strength*(len-j)/len;
                glaze(out,w,h,px-camera_x,py,electric?e->core:g==FROST?0xcfffff:0x231938,a);
                glaze(out,w,h,px-camera_x+1,py,electric?e->rim:debris[g][0],a*3/5);
                if ((j&3)==0) dx+=((int)(grain(i,j)%5)-2);
            }
        } else {
            int f=(tick+i*3)%24;
            int py=y0+side*(back/16)-f*(24-f)/21;
            int px=wx-camera_x-f*dir/3;
            for(int j=0;j<3;j++) {
                glaze(out,w,h,px+j,py-j/2,debris[g][j==2?2:0],strength*(24-f)/24);
                glaze(out,w,h,px+j,py+1,debris[g][1],strength/2);
            }
        }
    }
}

void nsr_keeper_run(Ink *out,int w,int h,int x,int ground,int z,int camera_x)
{
    if(x< -170 || x>=w+170) return;
    int school=limit(returning_school(),0,4), dir=nsr_cut.left?-1:1;
    const Energy *e=nsr_school_energy(school);
    int t=nsr_keeper.flight, world=x+camera_x;
    int to_goal=(dir>0?PITCH_W-1-world:world)-143;
    int from_goal=(dir>0?world:PITCH_W-1-world)-143;
    int rise=limit(t-2,0,18);
    int scale=limit(from_goal*100/126,0,100);
    int ebb=limit((to_goal-28)*100/78,0,100);
    int size=ebb?114*scale/100:0;
    int cx=x-dir*(size/2-3), cy=ground-1;
    int reach=(size*6/10)*limit(t+3,0,15)/15;
    int id=KEEPERS+7*school+3+(t/5)%4;
    int lift=school==SHARK?wave((t-14)*.108f,9):wave(t*.15f,5);
    /* Anchor the feet or belly to the moving lip. Dive through it at the
     * end of the run, leaving only the ball to meet the goalkeeper. */
    int bottom=223;
    if(reach>0) {
        for(;bottom>0;bottom--) {
            int j=0;
            while(j<224 && !cels[id].pixels[bottom*224+j]) j++;
            if(j<224) break;
        }
    }
    int depth_offset=(18-rise)*size/25 + (100-ebb)*size/100;
    int top=cy-(bottom*size/224)+depth_offset+(11-lift)*scale/100;
    int wake=reach*scale/100*limit(ebb*2,0,100)/100;
    int g=limit(nsr_peek(0x507),0,GROUNDS-1);
    /* Sink into the disturbed surface, with a reflected silhouette below
     * the waterline. The earth and the light inherit the local material. */
    for(int a=-reach;a<=reach && reach>0;a++) {
        int px=cx+dir*a;
        if((unsigned)px>=(unsigned)w || px+camera_x<143 || px+camera_x>PITCH_W-144) continue;
        int ripple=wave(.16f*a+.32f*t,school==SHARK?3:2);
        int depth=abs(a)<wake ? (int)sqrtf((float)(wake*wake-a*a))/5 : 0;
        int lip=cy+ripple+depth/3;
        if (depth>0) {
            for (int b=-depth;b<depth;b++) {
                int f=depth-abs(b);
                glaze(out,w,h,px,cy+b+ripple,e->dark,limit(f*17,0,185));
            }
        }
        if (a>=-size/2 && a<size-size/2) {
            int u=(a+size/2)*224/size;
            int y0=limit(-top,0,size);
            int y1=limit(lip-top,0,size);
            for (int b=y0;b<y1;b++) {
                int y=top+b, v=b*224/size;
                int k=cels[id].pixels[v*224+u];
                if (!k) continue;
                Ink c=cels[id].palette[k];
                /* Reflected floor light climbs the leading edge. Clip the
                 * body with a broken, backlit lip instead of a flat oval. */
                int f=lip-y;
                if (f<17) c=wash(c,e->rim,(17-f)*7);
                if (f<4) glaze(out,w,h,px,y,c,65+f*46);
                else field_pixel(out,w,h,px,y,c);
                if (f<43 && !(f&1) && (g==FROST || school==SHARK)) {
                    int row=lip+f/2+1;
                    int off=wave(f*.41f+t*.31f,2);
                    if (px+off+camera_x>=144 && px+off+camera_x<=879)
                        glaze(out,w,h,px+off,row,c,(43-f)*(g==FROST?3:2));
                }
            }
        }
        if (depth>0) {
            unsigned noise=grain(px+camera_x,t/3);
            int crest=1+wave(a*.19f+t*.23f,2)+(noise&3);
            int alpha=limit(depth*31,0,248);
            if (school==SHARK) crest+=3;
            if (school==DRAGON && ((noise>>5)&3)==0) crest+=4;
            for (int b=-crest;b<=3;b++) {
                Ink c=b==0?e->core:b>1?debris[g][(noise>>7)%3]:b< -2?e->rim:e->mid;
                if (school==SHARK && b<=0) c=b== -crest?WHITE:e->core;
                if (school==DRAGON && b<0) c=b< -4?e->rim:e->core;
                int f=(b< -2 || b>=2)?alpha/2:alpha;
                glaze(out,w,h,px,lip+b,c,f);
            }
            if ((noise&7)==1) glaze(out,w,h,px,lip-crest-2,WHITE,alpha);
        }
    }
    /* Ballistic spray with a material-specific profile. Gravel falls, sand
     * billows, ice splinters, embers lift and the fox scatters pink petals. */
    for(int j=0;j<93;j++) {
        unsigned seed=grain(j,school);
        int life=(t+13*j)%27, start=(int)(seed%119)-59;
        if(t<4 || abs(start)>wake || wake<8) continue;
        int dx=start-life*(2+j%4)+wave(j+life*.35f,4);
        int dy=life*(27-life)*(2+j%6)/24;
        int py=cy-dy+(int)((seed>>12)%17)-5, px=cx+dir*dx;
        if(px+camera_x<146 || px+camera_x>=PITCH_W-147) continue;
        int natural=j%3==0;
        int alpha=limit(310-life*9,0,252)*limit(wake,0,26)/26;
        Ink color=natural?debris[g][(seed>>3)%3]:j%5==1?WHITE:j%2?e->core:e->rim;
        int len=1+(seed>>9)%4;
        if(!natural && school==DRAGON) py-=life;
        if(!natural && school==LION) len+=3;
        if(!natural && school==FOX) py+=wave(life*.33f+j,7);
        if (natural && (g==SAND || g==CLAY)) {
            for (int b=-3;b<=3;b++) for (int a=-5;a<=5;a++) {
                int r=a*a+2*b*b;
                if (r<25) glaze(out,w,h,px+a,py+b,color,alpha*(25-r)/85);
            }
            continue;
        }
        for(int b=0;b<len;b++) {
            int u=px-dir*b, v=py+((g==FROST && natural)?b:b/2);
            glaze(out,w,h,u,v,color,alpha);
            if(len>=3) glaze(out,w,h,u,v+1,natural?debris[g][0]:e->mid,alpha*3/4);
            if (school==SHARK && !natural && b==0) glaze(out,w,h,u,v-1,WHITE,alpha);
        }
    }
    if(ebb>0 && ebb<100) {
        /* Draw energy off the closing wake into the leading ball. */
        for(int strand=0;strand<3;strand++) for(int j=0;j<55;j++) {
            int px=cx+dir*(j+2);
            int py=cy-(z+6)*j/55+wave(.13f*j+t*.24f+strand*2.09f,(55-j)/5);
            if((t+j+strand*13)%21<5) continue;
            field_pixel(out,w,h,px,py,strand==1?WHITE:e->core);
            field_pixel(out,w,h,px,py+1,e->mid);
        }
    }
    if(to_goal>=-15) {
        int tip=x+dir*(to_goal<10?to_goal-10:0);
        ball_trail(out,w,h,tip,ground-z,-limit(from_goal,0,64));
    }
}

void nsr_counter_ball(Ink *out,int w,int h,int x,int y)
{
    ball_trail(out,w,h,x,y,-64);
}

static void ball_trail(Ink *out,int w,int h,int x,int y,int first)
{
    if(x<-65 || x>w+65 || y<-15 || y>=h+16) return;
    const Energy *e=nsr_counter_energy();
    int dir=nsr_cut.left?-1:1, t=nsr_cut.age, school=returning_school();
    int u=wave(t*.66f,3);
    y-=6;
    for(int i=first;i<=11;i++) {
        int px=x+dir*i;
        if((unsigned)px>=(unsigned)w) continue;
        int spread=(64+i)*10/64,offset=0,arc=0;
        switch(school) {
        case DRAGON: offset=wave(i*.22f+t*.42f,2); arc=wave(i*.15f+t*.39f,3); break;
        case LION: arc=wave(i*.17f+t*.41f,3); spread+=arc; break;
        case ONI: offset=(((i/4+t)*13)&7)-4; arc=(i/3+t)&3; break;
        case SHARK: offset=wave(i*.16f+t*.32f,4); arc=wave(i*.32f+t*.64f,2); break;
        case FOX: arc=wave(i*.08f+t*.21f,4); spread=spread*2/3; break;
        }
        for(int j=-15;j<=15;j++) {
            if((unsigned)(y+j)>=(unsigned)h) continue;
            int q=i*i+j*j;
            Ink c=0;
            if(q<47) {
                c=(i-u)*(i-u)+j*j<7 || (q>=28 && ((j+2*i+t)&7)<4)?NIGHT:WHITE;
            } else if(q<73) c=e->core;
            else if(q<92) c=e->mid;
            else if(q<112) c=NIGHT;
            else if(i<0) {
                int d=j-offset;
                if(d<0) d=-d;
                if(d<=spread) c=d==spread?e->mid:d<spread/3?WHITE:d<spread*2/3?e->core:e->rim;
                else if(i>-47 && d==spread+4+arc) c=e->mid;
                else if(i>-41 && d==spread+3+arc) c=school==LION||school==DRAGON?GOLD:WHITE;
                else if(((i*37+j*11+t*13)&63)==0) c=e->core;
            }
            if(c) out[(y+j)*w+px]=0xff000000u|c;
        }
    }
}
