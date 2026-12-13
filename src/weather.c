/* All weather lives in pitch coordinates. Project before contact effects,
 * actors, ball and UI. None of these layers can obscure a sprite. */
#include "nsr.h"
#include "stadium.h"
#include <stdlib.h>

typedef struct {
    uint32_t *p;
    int w,h,x,y,t,wind,g,rain;
} Sky;

static int min2(int x,int y) { return x<y?x:y; }
static int max2(int x,int y) { return x>y?x:y; }
static int gust(int t)
{
    int v=(t&127)-64;
    return (4096-v*v)/32*((t&128)?-1:1);
}
static int inner(int x,int y)
{
    int edge=158-(y-110)/8;
    return y>113 && y<410 && x>edge && x<1023-edge;
}
static inline void fleck(const Sky *v,int x,int y,uint32_t c,int alpha)
{
    if ((unsigned)x>=1024 || (unsigned)y>=480 || alpha<=0) return;
    x-=v->x; y-=v->y;
    if ((unsigned)x>=(unsigned)v->w || (unsigned)y>=(unsigned)v->h) return;
    uint32_t *p=v->p+y*v->w+x;
    *p=wash(*p,c,min2(alpha,256));
}

static void band(const Sky *v,int x,int y,int length,uint32_t color,int a)
{
    if (a<=0 || y<v->y || y>=v->y+v->h) return;
    int left=max2(x,v->x), right=min2(x+length,v->x+v->w);
    uint32_t *row=v->p+(y-v->y)*v->w;
    for(int i=left;i<right;i++) row[i-v->x]=wash(row[i-v->x],color,a);
}

/* The three nested cloud bands use the same strength. Map each colour
 * component through all three rounded washes once per strength change,
 * then touch each covered pixel only once. Keep the two soft edge bands. */
static void shadow(const Sky *v,int x,int y,int len,int a)
{
    static uint32_t lut[256];
    static int last=-1;
    if(a<=0 || x+len+42<=v->x || x-42>=v->x+v->w) return;
    if(last!=a) {
        last=a;
        for(unsigned i=0;i<256;i++) {
            unsigned c=i*0x010101;
            for(int j=0;j<3;j++) c=wash(c,0x102044,a);
            lut[i]=c;
        }
    }
    const int lo=max2(76,v->x), hi=min2(948,v->x+v->w);
    int left=max2(x-42,lo), right=min2(x+len+42,hi);
    uint32_t *row=v->p+(y-v->y)*v->w;
    for(int i=left;i<right;i++) {
        unsigned c=row[i-v->x];
        if (i>=x-14 && i<x+len+14) {
            c=(lut[(c>>16)&255]&0xffff0000u)|(lut[(c>>8)&255]&0xff00)|(lut[c&255]&255);
        } else {
            c=wash(c,0x102044,a);
            if(i>=x-28 && i<x+len+28)c=wash(c,0x102044,a);
        }
        row[i-v->x]=c;
    }
}

/* Broad moving shade with a penumbra instead of a per-pixel full-screen fog. */
static void clouds(const Sky *v)
{
    int front=(v->t/3+378)%1512-308;
    int opacity=12+v->rain/9;
    for(int y=max2(107,v->y);y<min2(422,v->y+v->h);y++) {
        int x=front+(260-y)/2+gust(y+v->t/4)/11;
        int len=111+gust(y*2-v->t/3)/7;
        const int a=opacity+gust(v->t/4)/22;
        shadow(v,x,y,len,a/3);
        if(v->g==TURF && !v->rain && x>160 && x<800)
            band(v,x+len+51,y,21,0xfff9bc,13);
    }
}

/* Bits of sky reflected in shallow, irregular patches. Streaks of rain
 * meet their own ellipses at a shared material point. */
static void shower(const Sky *v)
{
    int wet=v->rain;
    if (!wet) return;
    for (int i=0;i<64;i++) {
        unsigned r=grain(i,v->g+174);
        int x=171+r%680, y=131+(r>>11)%262;
        if (x<v->x-35 || x>v->x+v->w+35 || y<v->y-10 || y>v->y+v->h+10) continue;
        int radius=9+(int)(r%21);
        for(int dy=-4;dy<=4;dy++) {
            int span=radius-(dy*dy*radius)/19-(int)(grain(i,dy)%6);
            int u=x-span-dy*2;
            if (span<=0) continue;
            int shimmer=gust(v->t*4+dy*7+x)/5;
            band(v,u,y+dy,2*span,dy==4?0x0a294e:0x7ec9ed,wet*(v->g==CONCRETE?41:20)/256);
            if ((dy+i)%3==0)
                band(v,u+(shimmer+26)*span/46,y+dy,min2(span,7),0xd6f9ff,wet*(55+shimmer)/256);
        }
    }
    for(int i=0;i<665;i++) {
        unsigned t=v->t+i*29, r=grain(i,t/51);
        int age=t%51;
        int x=(int)(r%1100)-16, y=109+(int)((r>>12)%311);
        int amount=min2(256,wet*4-(int)((r>>18)&767));
        if (amount<=0) continue;
        int k=age-36, drift=(2+((r>>9)&3));
        if (k<0) {
            int z=-k*(6+(int)(r&3));
            x+=z*drift/19;
            y-=z;
            if(x<v->x || y<v->y || x>=v->x+v->w+4 || y>=v->y+v->h) continue;
            int length=4+((r>>8)&7);
            for(int j=0;j<length;j++)
                fleck(v,x-j*drift/19,y+j,0xd0f6ff,amount*(j+1)/(length*2));
        } else if (inner(x,y)) {
            int size=1+k/3, a=amount*(15-k)/20;
            for(int d=-1;d<=1;d+=2) {
                fleck(v,x+d*size,y,0xc9f4ff,a);
                for(int n=0;n<=size/2;n++)
                    fleck(v,x+d*n,y+(k>5?1:0),0x97dbfa,a/2);
                if (k<6) fleck(v,x+d*(k/2),y-1-k*(6-k)/3,0xeaffff,a);
            }
        }
    }
}

static void snow(const Sky *v)
{
    for(int i=0;i<570;i++) {
        unsigned r=grain(i,919);
        int layer=i%3, t=v->t;
        int y=(int)(((r>>12)%518+t*(layer+2)/3)%518)-18;
        int x=(int)((r%1184+t*(layer+1)/3)%1184)-80+gust(t*(layer+1)+i)/12+gust(t/4)/6;
        if (x<v->x-2 || x>v->x+v->w+2 || y<v->y-2 || y>v->y+v->h+2) continue;
        int a=134+layer*42+gust(t*2+i)/4;
        fleck(v,x,y+1,0x4173bc,a/2);
        fleck(v,x,y,0xffffff,a);
        if (layer) fleck(v,x+1,y,0xfeffff,a*3/4);
        if (layer==2) {
            fleck(v,x,y-1,0xf7ffff,a*3/4);
            fleck(v,x+1,y+1,0xdaf8ff,a);
            if ((r&7)==1) {
                fleck(v,x-1,y,0xffffff,a);
                fleck(v,x,y+1,0xffffff,a);
            }
        }
    }
}

/* Spring petals, dry leaves and wind-scoured dust all obey the same wind
 * as the cloth. Offset the ground shadow while a leaf is aloft. */
static void drift(const Sky *v)
{
    bool sand=v->g==SAND, spring=v->g==TURF;
    int count=sand?126:spring?50:74;
    for (int i=0;i<count;i++) {
        int t=v->t+31*i, age=t%204;
        unsigned r=grain(i,t/204);
        int y=115+(int)((r>>10)%269)+age/12+gust(t*2+i*4)/20;
        int x=(int)(r%995)-110+age*(sand?3:1)+gust(t+i)/12;
        if (x<v->x-68 || x>v->x+v->w+5 || y<v->y-5 || y>v->y+v->h+30 || !inner(x,y)) continue;
        int fade=min2(235,min2(age,203-age)*9);
        int a=fade*(143+v->wind/2)/256;
        if (sand || (v->g!=TURF && (i%3))) {
            for(int j=0;j<4;j++) {
                int len=20+gust(t+j*9)/10;
                int py=y+j*2;
                int px=x+gust(t*2+j*11)/10;
                band(v,px,py,len,0xffefbd,a/13);
                fleck(v,px+len,py,0xfff2b8,a*3/4);
                fleck(v,px+len-5,py-1,0xb86823,a/2);
            }
            continue;
        }
        int spin=gust(t*5), lift=17+gust(t*2)/10;
        int u=spin>0?1:-1;
        if (v->g==ROCK) a/=2;
        if (spring) a=a*(256-v->rain)/256;
        fleck(v,x+3,y,0x061532,a/2);
        fleck(v,x+4,y,0x061532,a/3);
        y-=lift;
        fleck(v,x,y,spring?0xffa7c7:0xe36317,a);
        fleck(v,x+u,y-1,spring?0xffedf4:0xffdb56,a);
        if (abs(spin)>45) {
            fleck(v,x+u,y,spring?0xffd2eb:0xffab34,a);
            fleck(v,x-u,y+1,spring?0xf387a4:0x8b3d19,a);
        }
    }
}

void weather(uint32_t *out,int w,int h,int cx,int cy,int material)
{
    const Atmosphere *a=stands_now();
    Sky v={out,w,h,cx,cy,(int)(a->tick&0x7fffff),a->wind,material,a->rain};
    clouds(&v);
    if (material==FROST) snow(&v);
    else {
        if (material!=CONCRETE) drift(&v);
        if (a->rain) shower(&v);
    }
}
