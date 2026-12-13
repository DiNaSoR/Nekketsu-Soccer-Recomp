/* An articulated front row in world space. The painted stands continue
 * behind it. Poles, fabric, nearby hands and railings have separate depth. */
#include "arcade.h"
#include "stadium.h"
#include "supporter_art.h"
#include <stdlib.h>
#include <string.h>

typedef struct { uint32_t shirt, light, dark, stripe; } Kit;
static const Kit sections[] = {
    {0x2767dc,0x83caff,0x0c285e,0xfff9e4}, /* white and blue */
    {0x029460,0x5cfa88,0x063734,0xffe660},
    {0xbb2790,0xff75d4,0x421138,0xffecac},
    {0xd83323,0xff7551,0x5b142a,0xffedd9},
    {0x7635c8,0xba82ff,0x301350,0xffcec2}
};
typedef struct {
    uint32_t *pixels;
    int w,h,cx,cy,t;
    const Atmosphere *a;
    const Kit *kit[2];
} Bank;
enum { EDGE=0x11132d, GILT=0xffdc68, CREAM=0xfff5cf };

static int pulse(int t) { int n=(t&63)-32; return abs(n)-16; }
static inline void put(const Bank *b,int x,int y,unsigned c)
{
    x-=b->cx; y-=b->cy;
    if ((unsigned)x<(unsigned)b->w && (unsigned)y<(unsigned)b->h)
        b->pixels[y*b->w+x]=0xff000000u|c;
}
static void fill(const Bank *b,int x,int y,int w,int h,unsigned c)
{
    int u=x-b->cx, v=y-b->cy;
    int right=u+w, end=v+h;
    if (u<0) u=0;
    if (v<0) v=0;
    if (right>b->w) right=b->w;
    if (end>b->h) end=b->h;
    for (int j=v;j<end;++j) for (int i=u;i<right;++i)
        b->pixels[j*b->w+i]=0xff000000u|c;
}

/* The head uses the same grid at the rail and in the reverse shot. Its
 * origin is the centre of the hairline. Positive facing looks right. */
enum { BLACK=0x080507 };
typedef struct {
    unsigned char hair;
    uint32_t ink[128];
} Fan;

static void dress(Fan *f,const Kit *k,unsigned seed,int hair)
{
    static const Ink skin[]={0xff842e,0xff932f,0xff842e,0xe77428,0xff9c47,0xff842e,0xf48838,0xff842e};
    static const Ink locks[]={BLACK,0x161117,0x4b2117,BLACK,0x241420,BLACK,0x101125,BLACK};
    f->hair=hair;
    f->ink['#']=BLACK;
    f->ink['f']=skin[seed>>10&7];
    f->ink['s']=0xcb5123;
    f->ink['H']=hair==3?f->ink['f']:locks[seed>>6&7];
    f->ink['h']=wash(f->ink['H'],k->light,56);
    f->ink['r']=0xff4b3a;
    f->ink['W']=0xfffef4;
    f->ink['C']=k->shirt;
    f->ink['D']=k->dark;
    f->ink['L']=k->light;
}

/* Draw one joint's cel, mirrored about its centre. Keep whole pixel steps
 * even at close range. No filtering or fractional seams between cels. */
static void cel(const Bank *b,const Fan *f,const char *map,int w,int h,int x,int y,int d,int s)
{
    int left=x-(d>0?w/2:1-w/2)*s;
    for (int j=0;j<h;j++,y+=s) {
        if (y+s<=b->cy) { map+=w; continue; }
        if (y>=b->cy+b->h) break;
        int px=left;
        for (int i=0;i<w;i++,px+=d*s) {
            unsigned char code=*map++;
            if(code=='.') continue;
            if(s==1) put(b,px,y,f->ink[code]);
            else fill(b,px,y,s,s,f->ink[code]);
        }
    }
}

static void face(const Bank *b,const Fan *f,int x,int y,int d,int s,
                 int eyes,int mouth,bool back)
{
    int cut=f->hair;
    if (cut==2 || cut==4) {
        /* Knots flutter from the nape, behind the ear. */
        int t=b->t*2+x;
        for(int i=0;i<5*s;i++) {
            int u=x-d*(5*s+i);
            int v=y+4*s+i/2+pulse(t-i*2)*s/15;
            fill(b,u,v-s,1,4*s,BLACK);
            fill(b,u,v,1,2*s,cut==2?f->ink['W']:f->ink['H']);
        }
    }
    cel(b,f,fan_hair[cut],16,6,x,y,d,s);
    if (back) {
        cel(b,f,fan_back[cut==3],16,9,x,y+6*s,d,s);
    } else {
        cel(b,f,fan_eyes[eyes],16,4,x,y+6*s,d,s);
        cel(b,f,fan_jaw[mouth],16,6,x,y+10*s,d,s);
        /* Small squares of supporter paint below the eye. */
        if (s>1 || cut==2 || cut==5) {
            int cheek=x+(d>0?-4:2)*s;
            fill(b,cheek,y+9*s,2*s,s,f->ink['W']);
            fill(b,cheek,y+10*s,2*s,s,f->ink['C']);
        }
    }
}

/* Outline a short, jointed arm. Round shoulders, square cuffs and a
 * clenched hand read at 1x, even with the rail in front of the waist. */
static void limb(const Bank *b,int x,int y,int u,int v,int s,Ink skin,Ink cuff)
{
    int n=abs(u-x)>abs(v-y)?abs(u-x):abs(v-y);
    if(!n) n=1;
    for(int layer=0;layer<2;layer++) {
        int r=(layer?2:3)*s;
        for(int j=0;j<=n;j+=s) {
            int ax=x+(u-x)*j/n, ay=y+(v-y)*j/n;
            bool band=cuff && j>=n-6*s && j<n-4*s;
            Ink color=layer?(band?cuff:skin):BLACK;
            fill(b,ax-r+s,ay-r,2*(r-s),2*r,color);
            fill(b,ax-r,ay-r+s,2*r,2*(r-s),color);
        }
    }
}

static void flag(const Bank *b,int x,int base,int side,int dir,int variant);

/* A flared cheer cone. It pivots at the mouthpiece with the arm, and the
 * little manga accent marks appear on the loud beats of the stand. */
static void cheer_cone(const Bank *b,const Fan *fan,const Kit *kit,int x,int y,int d,int s,int beat)
{
    int lift=2+(pulse(b->t*2+x)+16)/9;
    for (int i=0;i<14;i++) {
        int r=1+i/3, u=x+d*i*s, v=y-i*lift*s/13;
        fill(b,u,v-(r+1)*s,s,(2*r+3)*s,BLACK);
        if (i==0 || i==13) continue;
        fill(b,u,v-r*s,s,(2*r+1)*s,i<3 || i==10?CREAM:kit->shirt);
        if (i>=3 && i!=10) {
            fill(b,u,v-r*s,s,s,kit->light);
            fill(b,u,v+(r-1)*s,s,2*s,kit->dark);
        }
        if (i>=11) fill(b,u,v-(r-1)*s,s,(2*r-1)*s,i==11?EDGE:kit->dark);
    }
    cel(b,fan,fan_fist[1],6,6,x+4*d*s,y+s,d,s);
    if (beat>108 && (b->t+x)%13<7) {
        for(int ray=-1;ray<=1;ray++) for(int j=0;j<4;j++)
            fill(b,x+d*(16+j)*s,y+(ray*(3+j/2)-lift)*s,s,s,ray?GILT:CREAM);
    }
}

static int school_hair(int team,unsigned seed)
{
    /* Each end has local favourites as well as caps, glasses and head ties. */
    static const int local[][4]={{0,1,6,9},{3,5,3,1},{8,6,8,7},{2,7,2,5},{4,9,4,2}};
    return (unsigned)team<5 && seed%4 ? local[team][(seed>>13)&3] : (int)(seed%10);
}

static void supporter(const Bank *b,int x,int y,int row,int side,int facing,bool back,int s)
{
    if (x<b->cx-15*s || x>=b->cx+b->w+15*s || y<b->cy || y>b->cy+b->h+41*s) return;
    const Kit *k=b->kit[side];
    const Atmosphere *a=b->a;
    unsigned seed=grain(x+row*19,y);
    Fan fan;
    bool standard=s==2 && row==6;
    int team=a->school[side];
    int cut=s==1?school_hair(team,seed):standard?(facing>0?5:4):school_hair(team,seed|1u);
    dress(&fan,k,seed,cut);
    if (team==0 && cut!=5 && seed%3) {
        fan.ink['C']=0xfffbed;
        fan.ink['L']=0xd3efff;
        fan.ink['D']=k->shirt;
    } else if ((seed>>8)%6==0) fan.ink['C']=k->light;
    int d=facing?facing:((seed>>4)&1?1:-1);
    int joy=a->joy[side], clap=a->clap[side], chant=a->chant[side], yell=a->shout[side];
    int rush=limit(a->attack[side]+joy,0,255);
    int t=b->t+(int)(seed>>15&31);
    int passing=abs(((b->t-x/3-row*8)&255)-128);
    bool live=rush>74 || chant>45+(int)(seed%116) || passing<23;
    bool cone=!back && (s==2 ? !standard && d>0 : !facing && seed%13==3);
    bool scarf=!cone && s==1 && (seed%7==2 || seed%7==4);
    bool clap_now=s==2?!standard && d<0:
                  !cone && !scarf && (seed&2) && (a->attack[side]>58 || (joy>70 && seed%3==0));
    bool shout=live || (seed%4==2 && pulse(t)>4);
    bool blink=(t+(int)(seed%137))%143<4;
    int eyes=blink?1:cut==6?2:shout && seed%3==1?4:yell>154 && seed%3==0?5:(seed&1)?3:0;
    int mouth=shout?(yell>115 && pulse(t*2)>-9?4:pulse(t*2)>-4?1:2):seed%3==1?3:0;

    /* Stagger the rows. Jump from bent knees and settle before taking off. */
    int beat=(b->t+(int)(seed%11)+row*4+x/22)%(joy>140?25:34);
    int spring=beat<20?beat*(20-beat):0;
    int leap=live?spring*(155+rush+joy+yell/2)/10400:0;
    int sway=pulse(t/2)/13;
    int height=(y==94 && !facing)?17:21;
    int top=y-s*(height+(int)(seed>>20&1)+leap+(pulse(t)>11)+(clap>189));
    int mx=x+sway*s;
    int chest=top+12*s;
    int waist=chest+11*s;
    if(waist<y) {
        fill(b,x-6*s,waist,12*s,y-waist,BLACK);
        fill(b,x-5*s,waist+1,10*s,y-waist-1,k->dark);
    }
    cel(b,&fan,fan_jersey[back],16,12,x,chest,d,s);
    if (!back) {
        /* Alternate hoops, sashes and solid shirts in the same school kit. */
        if ((seed&3)==1) fill(b,x-5*s,chest+7*s,11*s,2*s,k->stripe);
        if ((seed&3)==2) for (int i=0;i<6;i++)
            fill(b,x+(5-i*2)*d*s,chest+(4+i)*s,2*s,2*s,k->light);
    }
    if (back) {
        int number=1+(int)(seed%9);
        for(int v=0;v<7;v++) for(int u=0;u<5;u++)
            if(digits[number][v]&(16>>u)) fill(b,x+(u-2)*s,chest+(v+3)*s,s,s,k->stripe);
    }
    int level=top-s*(2+(live?3:0)+pulse(t)/10);
    if (!clap_now) {
        for(int sign=-1;sign<=1;sign+=2) {
            if (cone && sign==d) {
                limb(b,x+6*d*s,chest+6*s,mx+10*d*s,top+16*s,s,fan.ink['f'],k->stripe);
                continue;
            }
            if (standard && sign==d) {
                int grip=x+10*d*s, hy=top+10*s;
                flag(b,grip,hy+4*s,side,-d,3);
                limb(b,x+6*d*s,chest+5*s,grip,hy+2*s,s,fan.ink['f'],k->stripe);
                cel(b,&fan,fan_fist[0],6,6,grip,hy-2*s,d,s);
                continue;
            }
            bool pump=live && ((seed&1) || d==sign || joy>80);
            int hx=x+sign*(scarf?9:pump?10:6)*s;
            int hy=scarf?level+s:pump?top+(5+pulse(t*2+sign*5)/5-yell/50)*s:
                   top+(15+(pulse(t+sign*12)>3))*s;
            limb(b,x+sign*6*s,chest+5*s,hx,hy+3*s,s,fan.ink['f'],live?k->stripe:0);
            cel(b,&fan,fan_fist[0],6,6,hx,hy-2*s,sign,s);
        }
    }
    face(b,&fan,mx,top,d,s,eyes,mouth,back);
    if (cone) {
        cheer_cone(b,&fan,k,mx+d*6*s,top+12*s,d,s,yell+chant+clap);
    } else if (scarf) {
        for (int i=-11;i<=11;i++) {
            int sag=(11-abs(i))/6;
            int v=level-s*(3+sag+pulse(t+i)/13);
            fill(b,x+i*s,v,s,5*s,BLACK);
            fill(b,x+i*s,v+s,s,3*s,(abs(i)==8 || abs(i)<3)?k->stripe:k->shirt);
            if(abs(i)>9) fill(b,x+i*s,v+4*s,s,3*s,k->light);
        }
    } else if (clap_now) {
        int beat_gap=abs(((b->t+(int)(seed&3))&15)-8);
        int gap=limit(beat_gap*3/5-clap/110,0,4);
        for(int sign=-1;sign<=1;sign+=2) {
            int hx=x+sign*(2+gap)*s, hy=chest+(3+gap/2)*s;
            limb(b,x+sign*6*s,chest+6*s,hx,hy+2*s,s,fan.ink['f'],0);
            cel(b,&fan,fan_fist[1],6,6,hx,hy-2*s,sign,s);
        }
    }
}

/* The team badge is sampled from the HUD original. A travelling fold bends
 * both its outline and the stripes. The hoist never detaches from the pole. */
static void flag(const Bank *b,int x,int base,int side,int dir,int variant)
{
    bool pennant=variant<0, front=variant==3;
    if (x<b->cx-45 || x>=b->cx+b->w+45 || base<b->cy || base>b->cy+b->h+47) return;
    const Kit *k=b->kit[side];
    const uint32_t *crest=nsr_badge(b->a->school[side]);
    int t=(pennant?b->t:(int)(b->a->flag_time[side]/16&0xfffff))+x*7+base;
    int joy=b->a->joy[side], support=b->a->attack[side];
    int lean=pennant?0:pulse(t/2)*(4+joy/33+support/63)/16;
    int tall=pennant?18:24+variant*5+support/48+b->a->chant[side]/88+joy/34;
    int height=pennant?9:front?27:18;
    if (front) tall=base-122-pulse(t/2)/5;
    int cap=base-tall;
    for (int j=0;j<=tall;++j) {
        int px=x+lean*(tall-j)/tall;
        put(b,px-1,cap+j,EDGE);
        put(b,px,cap+j,j==0?GILT:0xefdcab);
    }
    if (!pennant) fill(b,x+lean-1,cap-2,3,2,GILT);
    int length=(pennant?13:front?45:30)+b->a->wind/(pennant?100:47)+pulse(t/2)/7;
    for(int u=0;u<length;u++) {
        int wave=pulse(t*2-u*3), bend=(wave*u)/(length*5);
        int h=pennant?1+(height-1)*(length-u)/length:height;
        int dx=u-length/2, fold=wave*5+12;
        int top=cap+bend+u/16;
        int first=limit(b->cy-top,0,h),end=limit(b->cy+b->h-top,first,h);
        for(int j=first;j<end;++j) {
            int yy=top+j;
            unsigned c=k->shirt;
            if (!pennant) {
                bool stripe=abs(dx+(j-height/2)/2)>length/2-(front?10:7);
                if (stripe) c=(j+u)%6<3?k->light:k->shirt;
                if (j==1 || j==h-2 || u==1 || u==length-2) c=k->stripe;
                int half=front?12:8;
                if (crest && abs(dx)<half && abs(j-height/2)<half) {
                    int v=16+16*(j-height/2)/half;
                    unsigned badge=crest[v*32+16+16*dx*dir/half];
                    if (badge>>24>=128) c=badge;
                }
            }
            if (j==0 || j==h-1 || u==length-1) c=pennant?GILT:k->dark;
            c=fold<0?wash(c,0x071532,-fold*2):wash(c,0xfffadd,fold);
            put(b,x+dir*(u+1)+lean*(tall-j)/tall,yy,c);
        }
    }
}

/* The mast rotates around the supporter's lower hand. Each vertical strip
 * samples the original mark at its fabric coordinate. Map the fly back to
 * left-to-right logo space on the right stand, even at maximum deflection. */
static unsigned print_logo(const uint32_t *logo,int w,int h,int u16,int v16,int sw,int sh,unsigned base)
{
    int x=(u16+8)*w*8/sw-64, y=(v16+8)*h*8/sh-64;
    int a=limit(x/128,0,w-2), d=limit(y/128,0,h-2);
    unsigned fx=limit(2*(x-128*a),0,256), fy=limit(2*(y-128*d),0,256);
    const uint32_t *q=logo+d*w+a;
    unsigned lo=wash(q[0],q[1],fx), hi=wash(q[w],q[w+1],fx);
    unsigned alpha=(((q[0]>>24)*(256-fx)+(q[1]>>24)*fx)*(256-fy)+
                    ((q[w]>>24)*(256-fx)+(q[w+1]>>24)*fx)*fy)>>16;
    return wash(base,wash(lo,hi,fy),alpha);
}

/* Use the two inks of the studio's original 96 x 88 print as separate
 * coverage masks. Neither the black outer frame nor the white backing
 * belongs on the cloth. The wordmark sits on a full-width woven stripe. */
static unsigned athbi_cloth(const uint32_t *logo,int x16,int y16,int w,int h)
{
    int x=(x16+8)/16, y=(y16+8)/16;
    int split=h*69/100;
    int edge=abs(x*2-w)+abs(2*y-split)/2;
    int band=split-limit(edge-w*3/4,0,36)/3;
    Ink cloth=y>=band?0x0c203b:0xf5fcff;
    if(y<band) {
        if(edge>w*73/100) cloth=0x74ecf3;
        if(edge>w*80/100) cloth=0x178fbc;
        if(edge>w*91/100) cloth=0x0c203b;
        if(edge>w*98/100) cloth=0x164276;
    } else if(y==band) cloth=0x29dfe7;
    bool type=y>=split;
    int dh=type?(h>40?15:8):split-(h>40?5:3);
    int dw=type?(h>40?99:55):dh*88/60;
    int u=x16+8-(w-dw)*8, v=y16+8-16*(type?split+(h-split-dh)/2:h>40?3:2);
    if ((unsigned)u>=(unsigned)(dw*16) || (unsigned)v>=(unsigned)(dh*16)) return cloth;
    int sx=4*256+u*88*16/dw-128;
    int sy=(type?71:4)*256+v*(type?13:60)*16/dh-128;
    const uint32_t *p=logo+(sy>>8)*96+(sx>>8);
    int fx=sx&255, fy=sy&255;
    int value=(((p[0]&255)*(256-fx)+(p[1]&255)*fx)*(256-fy)+
               ((p[96]&255)*(256-fx)+(p[97]&255)*fx)*fy)>>16;
    int amount=limit(((type?value-52:254-value)*3)/2,0,256);
    return wash(cloth,type?0xffffff:0x121e2f,amount);
}

/* Measure the lean down from the finial, just like the cloth projection. */
static int pole(int x,int lean,int mast,int height)
{
    return x+lean-lean*(mast-height)/mast;
}

static void shaft(const Bank *b,int x,int foot,int s,int lean,int mast,int height)
{
    for(int i=-3;i<=height;i++) {
        int px=pole(x,lean,mast,i);
        fill(b,px-s,foot-i,2*s+1,1,EDGE);
        fill(b,px-s+1,foot-i,s,1,0xffb650);
        put(b,px+1,foot-i,0xfffce4);
    }
}

static void bearer(const Bank *b,int x,int y,int d,int s,int lean,int mast,const Kit *k)
{
    Fan f;
    static const int leaders[][2]={{0,9},{3,5},{8,6},{2,7},{4,9}};
    int team=(int)(k-sections);
    dress(&f,k,d>0?0:1024,leaders[team][d<0]);
    if (!team) f.ink['C']=CREAM;
    if (team==2) f.ink['h']=0x642e73;
    int beat=(b->t*2+(d<0?16:0))&63;
    int volume=b->a->shout[0]+b->a->shout[1];
    int bob=pulse(beat)/10+volume/102;
    int mx=x-d*11*s, head=mx+wave(b->t*.127f,s*.52f);
    int top=y-(23+bob)*s;
    int chest=top+12*s;
    /* Both bearers look towards the badge. Bright piped sleeves and an
     * elastic head tie distinguish the two front-row leaders at 1x. */
    fill(b,mx-7*s,chest+5*s,14*s,11*s,k->dark);
    cel(b,&f,fan_jersey[0],16,12,mx,chest,d,s);
    face(b,&f,head,top,d,s,beat<8?4:volume>170 && d<0 && beat<29?5:d>0?0:3,
         volume>137 && beat<48?4:beat<34?1:2,false);

    /* The far forearm reaches up the pole. The other hand braces the
     * bottom across the chest. Grip positions are on the rotating shaft. */
    int high=12*s, low=4*s;
    int ux=pole(x,lean,mast,high), lx=pole(x,lean,mast,low);
    int elbow=mx+13*d*s;
    limb(b,mx+5*d*s,chest+5*s,elbow,y-6*s,s,f.ink['f'],0);
    limb(b,elbow,y-6*s,ux,y-high,s,f.ink['f'],k->stripe);
    shaft(b,x,y,s,lean,mast,high+3*s);
    cel(b,&f,fan_fist[1],6,6,ux,y-high-3*s,d,s);
    int ey=chest+9*s;
    limb(b,mx-6*d*s,chest+5*s,mx-5*d*s,ey,s,f.ink['f'],0);
    limb(b,mx-5*d*s,ey,lx,y-low,s,f.ink['f'],k->stripe);
    cel(b,&f,fan_fist[0],6,6,lx,y-low-3*s,d,s);
}

static void banner(const Bank *b,int mark,int x,int y,bool close)
{
    const int dir=mark?-1:1, s=close?3:1;
    const Kit *k=b->kit[mark];
    if (y<b->cy || y>b->cy+b->h+190 || x<b->cx-200 || x>b->cx+b->w+200) return;
    const uint32_t *logo=nsr_flag_logo(mark);
    int t=close?b->t*2+mark*23:(int)(b->a->flag_time[mark]/16&0xfffff)+mark*23;
    int mast=close?164:49, high=close?76:32;
    int length=(close?123:88)+wave(t*.073f,close?4:3);
    int lean=dir*(wave(t*.067f,close?14:11)+wave(t*.117f,3)-(close?22:0));
    int foot=y+wave(t*.134f,close?4:1);
    int cap=foot-mast+abs(lean)/7;
    mast=foot-cap;
    shaft(b,x,foot,s,lean,mast,mast);
    int peak=x+lean;
    fill(b,peak-s,cap-2*s,2*s+1,2*s+1,GILT);
    fill(b,peak-s,cap-2*s,s+1,s,CREAM);
    int tw=length*92/100;
    int th=tw/3;
    int ox=(length-tw)/2, oy=(high-th)/2;
    int slack=abs(lean)*high/mast+2;
    for(int col=-slack;col<length+slack;col++) {
        int xx=peak+dir*col;
        if (xx<b->cx || xx>=b->cx+b->w) continue;
        float phase=t*.123f-(float)col*8.f/length;
        int depth=wave(phase,36)+wave(phase*2+.9f,11);
        /* The cloth silhouette snaps to the pixel grid. Carry the remaining
         * fractions into both prints so the letter strokes don't jump when
         * the pole changes angle or a fold passes under the lettering. */
        int ripple=(wave(phase-.86f,high*0.72f)+wave(phase*.56f,high*0.57f))*col/length;
        int dy16=ripple+(16*lean*dir*col)/(close?460:320);
        int shift=(dy16+(dy16<0?-8:8))/16;
        int top=cap+shift;
        /* Clip before sampling the print. At midfield much of both
         * banners can be just above the top edge of the camera. */
        int first=limit(b->cy-top,0,high),end=limit(b->cy+b->h-top,first,high);
        for(int j=first;j<end;j++) {
            int tilt=lean*j/mast;
            int u=col+dir*tilt;
            if(u<=s || u>length) continue;
            int v=dir>0?u-1:length-u;
            int x16=v*16+(lean*j*16/mast-tilt*16);
            int y16=j*16+shift*16-dy16;
            int edge=abs(2*v-length)+abs(2*j-high)/2;
            unsigned c=0x281743;
            if (edge>length*3/4) c=0xad254b;
            if (edge>length*7/8) c=0x571337;
            if (abs(edge-length*3/4)<3) c=GILT;
            if (mark)
                c=athbi_cloth(logo,x16,y16,length,high);
            else if ((unsigned)(v-ox)<(unsigned)tw && (unsigned)(j-oy)<(unsigned)th)
                c=print_logo(logo,180,60,x16-16*ox,y16-16*oy,tw,th,c);
            if (j==1 || j==high-2 || u==length-1 || u==s+1) c=mark?0x77eeff:GILT;
            if (!j || j==high-1 || u==length) c=EDGE;
            if(depth<0) c=wash(c,0x080b20,-depth*2);
            else c=wash(c,0xfff9df,depth);
            put(b,xx,top+j,c);
        }
    }
    bearer(b,x,foot,dir,s,lean,mast,k);
}

/* A travelling section wraps round each corner so a tight camera still
 * sees the attacking supporters when play reaches the opposite box. */
static int section_at(int x)
{
    return (x>=512) ^ (x<199 || x>=825);
}

static void row(const Bank *b,int y,int n,bool back)
{
    if (y<b->cy || y>b->cy+b->h+41) return;
    /* The near barriers occlude the bottom of each row. */
    Bank seats=*b;
    seats.h=limit(y+1-b->cy,0,b->h);
    b=&seats;
    for (int x=9+(n&1)*10;x<PITCH_W-5;x+=20) {
        if (x<b->cx-15 || x>=b->cx+b->w+15) continue;
        int aisle=(x+48)%176;
        if (aisle<13 || abs(x-512)<8) continue;
        int side=section_at(x);
        supporter(b,x,y,n,side,0,back,1);
        int excitement=b->a->attack[side]+b->a->joy[side];
        if (excitement>120 && !back) {
            unsigned phase=(b->a->tick+grain(x,n))%157;
            if (phase<4) {
                int size=4-phase;
                fill(b,x-size,y-12,2*size+1,1,CREAM);
                fill(b,x,y-12-size,1,2*size+1,0xffffff);
            }
        }
    }
}

static void rail(const Bank *b,int y)
{
    fill(b,0,y,PITCH_W,1,0xbed8eb);
    fill(b,0,y+1,PITCH_W,2,0x0b1834);
    for(int i=0;i<PITCH_W;i+=38) {
        fill(b,i,y-1,3,4,0x38577a);
        put(b,i+1,y-1,0xb4cbe5);
    }
}

static void led(const Bank *b,int x,int y,int side)
{
    if (y+9<=b->cy || y>=b->cy+b->h || x+60<b->cx || x-60>=b->cx+b->w) return;
    const Kit *k=b->kit[side];
    const char *s=nsr_team_name(nsr_peek(0x508+side),side);
    int half=(int)strlen(s)*3;
    fill(b,x-half-16,y,2*half+32,9,0x091831);
    for(int j=0;j<7;j++) for(int i=0;s[i];i++) {
        unsigned mask=letters[s[i]-'A'][j];
        for (int u=0;u<5;u++) if (mask&(16>>u))
            put(b,x-half+i*6+u,y+1+j,j<4?CREAM:k->light);
    }
    for (int i=0;i<4;i++) {
        int high=1+((b->a->chant[side]+b->a->clap[side]+b->a->joy[side])/77+abs(pulse(b->t*2+i*10))/4)%7;
        for (int d=-1;d<=1;d+=2) fill(b,x+d*(half+i*3+3)-1,y+8-high,2,high,k->light);
    }
}

/* Reverse shot of the scoring end. It occupies the second half of the
 * existing goal break. The live match and its restart clock never wait. */
static void victory_sign(const Bank *b,int team,int side,int t)
{
    const Kit *k=b->kit[side];
    const char *name=nsr_team_name(team,side);
    int n=(int)strlen(name), s=n>=9?3:4, w=n*6*s+28;
    int cy=179+wave(t*.13f,2);
    for(int y=-21;y<=22;y++) {
        int x=256-w/2-y/4;
        fill(b,x-5,cy+y,w+10,1,EDGE);
        if (abs(y)>18) fill(b,x,cy+y,w,1,GILT);
        else {
            fill(b,x,cy+y,w,1,y<0?k->shirt:k->dark);
            for(int d=-1;d<=1;d+=2) {
                fill(b,x+w/2+d*(w/2-6),cy+y,3,1,k->light);
                fill(b,x+w/2+d*(w/2+6),cy+y,3,1,GILT);
            }
        }
    }
    for(int layer=1;layer>=0;layer--) for(int i=0;i<n;i++)
        for(int y=0;y<s*7;y++) {
            int x=256-(n*6*s-s)/2+6*s*i+(7*s/2-y)/4;
            int bits=letters[name[i]-'A'][y/s];
            for(int j=0;j<5;j++) if (bits&(16>>j))
                fill(b,x+j*s,cy+y-7*s/2+layer*2,s,1,layer?EDGE:y<s*4?0xfffdf6:0xffedab);
        }
}

static void beams(const Bank *b,const Kit *k,int t)
{
    int y=84+wave(t*.118f,3);
    /* The team badge is backed by a rotating fan of floodlit beams. */
    for(int i=0;i<32;i++) {
        float angle=i*.19635f+t*.009f;
        int dx=wave(angle+1.5708f,1024), dy=wave(angle,1024);
        for(int r=45;r<310;r+=2) {
            int u=256+dx*r/1024, v=y+dy*r/1024;
            if (v<0 || v>175 || u<0 || u>=512) break;
            int half=(i%3?r/54:r/27)+1;
            fill(b,u-half,v-half,2*half+1,2*half+1,i%3?k->dark:k->shirt);
        }
    }
}

static void champions(const Bank *b,int index,const Kit *k,int t)
{
    int age=t-72, y=84+wave(t*.118f,3);
    const uint32_t *shield=nsr_large_crest(index);
    for(int j=-73;j<=73;j++) for(int i=-73;i<=73;i++) {
        int d=i*i+j*j;
        if(d>73*73) continue;
        if(d<62*62) put(b,256+i,y+j,wash(k->dark,EDGE,(j+70)*3/2));
        else if (d<66*66 || d>70*70) put(b,256+i,y+j,d<65*65?GILT:CREAM);
        else put(b,256+i,y+j,k->shirt);
    }
    int size=112+limit(19-age,0,8);
    if(shield) for(int v=0;v<size;v++) for(int u=0;u<size;u++) {
        unsigned c=shield[(v*112/size)*112+u*112/size];
        if (c>>24<128) continue;
        int gleam=abs(u+v/2-(age*5%290-50));
        if(gleam<10) c=wash(c,0xfffad3,(10-gleam)*15);
        put(b,256-size/2+u,y-size/2+v,c);
    }
}

/* The lower tier is already jumping behind the big GOAL lettering. Keep
 * this shot a stop darker than the reverse view so the type reads cleanly. */
void goal_terrace(uint32_t *out,int t,int side)
{
    const Atmosphere *a=stands_now();
    int team=a->school[side];
    const Kit *k=&sections[(unsigned)team<5?team:(side?3:0)];
    Bank bowl={out,W,215,0,0,t,a,{k,k}};
    for(int j=0;j<2;j++) {
        for(int x=6+j*10;x<W;x+=21) {
            int y=204+21*j-(x-256)*(x-256)/1330;
            supporter(&bowl,x,y,3+j,side,x<256?1:-1,false,1);
        }
    }
    for(int y=121;y<215;y++) for(int x=0;x<W;x++) {
        uint32_t *p=out+y*W+x;
        *p=wash(*p,0x0b2460,limit((y-121)*5,0,114));
    }
}

void scoring_end(uint32_t *out,int t,int side,int team,int top)
{
    const Atmosphere *a=stands_now();
    int index=nsr_school_index(team);
    const Kit *k=&sections[index>=0?index:(side?3:0)];
    Bank bank={out+top*W,W,H-top,0,top,t,a,{k,k}};
    Bank *b=&bank;
    for (int y=top;y<H;y++) {
        unsigned c=wash(0x08102e,k->dark,limit(y*2,0,190));
        fill(b,0,y,W,1,c);
        if(y%5==0) fill(b,0,y,W,1,wash(c,k->shirt,28));
    }
    beams(b,k,t);
    for (int end=0;end<2;end++) {
        int d=end?-1:1, ox=end?511:0;
        for(int i=0;i<15;i++) {
            int x=ox+d*(4+11*i), y=8+i;
            fill(b,x-5,y-2,11,12,0x3462a1);
            fill(b,x-3,y,7,7,(i+t/4)%7?0xd0eeff:0xffffff);
            fill(b,x-2,y+1,5,4,0xffffff);
        }
    }
    for(int r=0;r<9;r++) {
        int y=112+r*22;
        for(int x=8+r%2*10;x<W;x+=20) {
            if (r<3 && abs(x-256)<78) continue;
            supporter(b,x,y,r,side,x<256?1:-1,false,1);
        }
        if (r==4 || r==6) rail(b,y);
        if (r==0 || r==2 || r==4 || r==7) {
            for (int u=0;u<8;u++) {
                int x=19+u*66+r*3;
                if (r<3 && abs(x-256)<110) continue;
                flag(b,x,y,side,x<256?1:-1,r%2+1);
            }
        }
    }
    /* The front row is under the lights, with the seating in partial shade. */
    for (int y=top>82?top:82;y<H;y++) {
        unsigned shade=65+limit((y-120)/3,0,30)+limit((y-208)*2,0,119);
        for (int x=0;x<W;x++) {
            if (abs(x-256)<79 && y<163) continue;
            uint32_t *p=out+y*W+x;
            /* Follow spots sweep over the stands in opposite directions. */
            int beam=abs(abs(x-256)-((t*3)%300)+y/3);
            *p=wash(*p,0x050e28,shade-limit(45-beam,0,45));
        }
    }
    for (int i=0;i<12;i++) {
        int x=8+((i*109+23)%495), y=99+(i*17)%105;
        if (abs(x-256)<82 || ((t+i*9)%43)>4) continue;
        int s=5-((t+i*9)%43);
        fill(b,x-s,y,2*s+1,1,CREAM);
        fill(b,x,y-s,1,s*2+1,CREAM);
        fill(b,x-1,y-1,3,3,0xffffff);
    }
    /* Spinning foil catches the light behind the badge and the front row. */
    for (int i=0;i<112;i++) {
        int x=(i*137+t*(i%3+1))%546-16, y=(i*47+t*(1+i%3))%319-18;
        int w=1+abs(wave(t*.25f+i,3));
        fill(b,x,y,w,5,i%3==0?GILT:i%3==1?k->light:CREAM);
    }
    champions(b,index,k,t);
    /* Only the scoring school's supporters and flags occupy this end. */
    banner(b,0,64,207,true);
    banner(b,1,448,207,true);
    for(int end=0;end<2;end++) {
        int d=end?-1:1, edge=end?511:0;
        supporter(b,edge+d*123,184,7,side,d,false,2);
        /* The first tier stands behind a striped drape. The two fans in
         * front hold their poles beyond the end of the cloth. */
        for (int u=95;u<=160;u++) {
            int x=edge+d*u, y=174+pulse(t+u*2)/8;
            fill(b,x,y,1,28,EDGE);
            fill(b,x,y+2,1,23,k->dark);
            for (int j=0;j<18;j++) {
                int band=(u+j)%22;
                put(b,x,y+4+j,band<10?k->shirt:band<14?k->stripe:k->dark);
            }
        }
        supporter(b,edge+d*82,208,6,side,d,false,2);
        /* Streamer cannons flare at the sides of the front railing.
         * Stagger each ribbon and let gravity take it below the score. */
        for (int i=0;i<9;i++) {
            int flight=(t-72+96-i*3)%96;
            for(int j=0;j<10 && j<=flight;j++) {
                int age=flight-j;
                int x=edge+d*(5+age*(6+i)/9+wave(age*.29f+i,2));
                int y=222+age*age/13-age*(6+i%3*2)/2;
                if(y<195 && abs(x-edge)<55) continue;
                fill(b,x,y,2,3,i%3==0?GILT:i%3==1?k->light:CREAM);
            }
        }
    }
    victory_sign(b,team,side,t);
    if (top) {
        fill(b,0,top,W,3,0xffffff);
        fill(b,0,top+3,W,4,GILT);
        fill(b,0,top+7,W,3,k->light);
    }
}

void terraces(uint32_t *out,int w,int h,int cx,int cy)
{
    const Atmosphere *a=stands_now();
    Bank bank={out,w,h,cx,cy,(int)(a->tick&0x7fffff),a,{0}};
    Bank *b=&bank;
    for(int s=0;s<2;s++)
        b->kit[s]=&sections[(unsigned)a->school[s]<5?a->school[s]:(s?3:0)];
    if (cy<=96) {
        row(b,34,2,false);
        row(b,52,1,false);
        row(b,72,2,false);
        for(int s=0;s<2;s++) {
            for(int i=0;i<5;i++) {
                int u=38+101*i+((i*11+7)%21);
                int x=s?1023-u:u;
                flag(b,x,72,section_at(x),s?-1:1,1+i%2);
            }
        }
        rail(b,71);
        /* The shaded upper deck recedes behind the sunlit fans. */
        for (int y=0;y<h && y+cy<74;y++) {
            for (int x=0;x<w;x++) if ((unsigned)(x+cx)<PITCH_W) {
                uint32_t *p=out+y*w+x;
                *p=wash(*p,0x061330,76+(74-y-cy)/2);
            }
        }
        row(b,94,0,false);
        for(int s=0;s<2;s++) {
            for(int i=0;i<5;i++) {
                int u=35+103*i+(i*17%27);
                int x=s?1023-u:u;
                flag(b,x,93,section_at(x),s?1:-1,(i+1)%2);
            }
        }
        banner(b,0,372,94,false);
        banner(b,1,651,94,false);
        rail(b,93);
    }
    for(int side=0;side<2;side++) for(int j=0;j<2;j++) {
        int u=228+j*186, x=side?1023-u:u;
        led(b,x,96,side);
        led(b,x,425,side);
    }
    if (cy+h>438) {
        /* Heads and raised scarves at the near end stay behind the boards. */
        Bank near_end=*b;
        int skip=limit(439-cy,0,h);
        near_end.cy+=skip;
        near_end.pixels+=skip*w;
        near_end.h-=skip;
        for(int j=0;j<2;j++) {
            row(&near_end,458+j*21,1+j,true);
            for(int s=0;s<2;s++) for(int i=0;i<4;i++) {
                int u=52+126*i+j*39;
                int x=s?1023-u:u;
                flag(&near_end,x,461+j*17,section_at(x),s?-1:1,0);
            }
        }
        rail(b,477);
    }
    for(int side=0;side<2;side++) {
        int base=side?1023:0, dir=side?-1:1;
        if (base>=cx-57 && base<cx+w+57) {
            for(int j=0;j<15;j++) {
                int y=132+20*j;
                int rim=50-(y-100)/9+(y>310?(y-310)/6:0);
                for(int u=10;u<rim-7;u+=19)
                    supporter(b,base+dir*u,y-(u%3),j,j<4 || j>=11?1-side:side,dir,false,1);
            }
            for(int j=0;j<4;j++)
                flag(b,base+dir*5,163+j*82,j==0 || j==3?1-side:side,dir,j%2);
        }
        flag(b,base+dir*154,112,side,-dir,-1);
        flag(b,base+dir*117,410,side,-dir,-1);
    }
}
