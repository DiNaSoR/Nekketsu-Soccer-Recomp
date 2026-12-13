/* Live match ribbon. Only presentation pixels are written, after camera and
 * zoom selection. All animation comes from the frame and the match itself. */
#include "arcade.h"
#include "cyc_core.h"
#include "cyc_video.h"
#include <stdlib.h>
#include <string.h>

static const Ink atlas[] = {
#include "hud_assets.inc"
};
enum { FACE_W = 112, FACE_H = 68, BADGE = 32, SCHOOL = FACE_W*FACE_H + BADGE*BADGE };
static const struct { int id; const char *name; } schools[] = {
    {0,"NEKKETSU"}, {2,"SHICHIFUKU"}, {3,"SHIGUMA"}, {6,"IPPONZURI"}, {11,"HATTORI"}
};
int nsr_school_index(int id)
{
    for (int i=0; i<5; ++i) if (schools[i].id == id) return i;
    return -1;
}

const char *nsr_team_name(int id, int side)
{
    int i=nsr_school_index(id);
    return i<0 ? (side ? "AWAY" : "HOME") : schools[i].name;
}

typedef struct { Ink *px; int w,h,stride; } Strip;
typedef struct { Ink edge,top,base,dark,shadow,dot; } Palette;
static const Palette colors[] = {
    {0xff9b53,0xff4936,0xd61036,0x720b29,0x320e25,0xff5141},
    {0x50f6ff,0x118aff,0x154fe5,0x102da0,0x0b1c44,0x32efff}
};

static inline Ink mix(Ink x, Ink y, unsigned t)
{
    Ink rb = (((x&0xff00ff)*(256-t)+(y&0xff00ff)*t)>>8)&0xff00ff;
    Ink g = (((x&0xff00)*(256-t)+(y&0xff00)*t)>>8)&0xff00;
    return rb|g;
}
static inline void dot(Strip s,int x,int y,Ink c)
{
    if ((unsigned)x < (unsigned)s.w && (unsigned)y < (unsigned)s.h) s.px[y*s.stride+x]=0xff000000u|c;
}
static void box(Strip s,int x,int y,int w,int h,Ink c)
{
    for (int j=0;j<h;++j) for (int i=0;i<w;++i) dot(s,x+i,y+j,c);
}
static void frame_box(Strip s,int x,int y,int w,int h,Ink c)
{
    box(s,x,y,w,1,c); box(s,x,y+h-1,w,1,c);
    box(s,x,y,1,h,c); box(s,x+w-1,y,1,h,c);
}

/* Block lettering with an optically heavier stem and forward lean. */
static void label(Strip s,int cx,int y,const char *name,int room,int height,Ink ink)
{
    int n=(int)strlen(name), pitch=limit(room/n,6,height*4/5+1);
    int gap=pitch>=9 ? 2 : 1, glyph=pitch-gap, x=cx-(n*pitch-gap)/2;
    for (int row=0;row<height;++row) {
        int left=x+(height/2-row)/5;
        for (int i=0;i<n;++i) {
            int mask=letters[name[i]-'A'][(2*row+1)*7/(2*height)];
            for (int u=0;u<glyph;++u) {
                int col=(2*u+1)*5/(2*glyph);
                int bit=16>>col;
                if ((mask & bit) || (glyph>=7 && u && (mask & (16>>((2*u-1)*5/(2*glyph))))))
                    dot(s,left+i*pitch+u,y+row,ink);
            }
        }
    }
}

/* Varsity numerals. The separate, chamfered strokes stay solid at the
 * small clock size as well as in double-digit scores. */
static void numeral(Strip s,int x,int y,int d,int w,int h,Ink ink,bool slant)
{
    static const unsigned char shapes[] = {119,36,93,109,46,107,123,37,127,111};
    unsigned bits=shapes[d%10];
    int t=(w+2)/4, bar=limit((h+3)/6,2,t+1), bevel=limit(t-1,1,4);
    for (int i=0;i<h;++i) {
        int rim=i<h/2?i:h-1-i,cut=limit(bevel-rim,0,bevel);
        int p=x+(slant?(h/2-i)/6:0);
        if (d==1) {
            int stem=(w-t)/2;
            int flag=i<bar*2 ? limit(i+1,1,stem) : 0;
            if (i>=h-bar) box(s,p+w/10,y+i,w-2*(w/10),1,ink);
            else box(s,p+stem-flag,y+i,t+flag,1,ink);
            continue;
        }
        bool mid=i>=(h-bar)/2 && i<(h+bar)/2;
        unsigned segment=i<h/2?2:16;
        int l=bits&segment?t:0, r=bits&(segment*2)?t:0;
        if ((i<bar && (bits&1)) || (i>=h-bar && (bits&64)) || (mid && (bits&8))) {
            int a=l?cut:0,b=r?cut:0;
            box(s,p+a,y+i,w-a-b,1,ink);
        } else {
            if (l) box(s,p+cut,y+i,l-cut,1,ink);
            if (r) box(s,p+w-r,y+i,r-cut,1,ink);
        }
    }
}

static int decimal(unsigned b) { return (b&15)<10 && b<0xa0 ? (int)((b>>4)*10+(b&15)) : 0; }

static void score(Strip s,int cx,int points,Ink shade)
{
    int h=s.h*55/100, n=points>9?2:1;
    int w=n==2 ? h*9/20 : h*7/10;
    int x=cx-((w+2)*n-2)/2, y=(s.h-h)/2;
    for (int i=0;i<n;++i,x+=w+2) {
        int d=(i+1<n?points/10:points%10);
        numeral(s,x+1,y+limit(h/10,2,4),d,w,h,shade,true);
        numeral(s,x,y,d,w,h,WHITE,true);
    }
}

static void clock_face(Strip s,const uint8_t *ram)
{
    int m=decimal(ram[0x50f]),sec=decimal(ram[0x50e]);
    int h=(s.h+2)/4,w=(h*2+1)/3,gap=limit(h/6,1,4);
    int y=limit(s.h/14,2,6), x=(s.w-3*w-gap*4)/2;
    Ink ink=!m && sec<=10 ? 0xff5749 : GOLD;
    numeral(s,x,y,m,w,h,ink,false);
    x+=w+gap;
    box(s,x,y+h/4,gap,gap,ink);
    box(s,x,y+h*2/3,gap,gap,ink);
    x+=2*gap;
    numeral(s,x,y,sec/10,w,h,ink,false);
    numeral(s,x+w+gap,y,sec%10,w,h,ink,false);
}

/* Miniature pitch, with near and far touchlines mapped to the same span.
 * Highlight both controlled players, then put the ball above every marker. */
static void radar(Strip s,int half,unsigned tick,const uint8_t *ram)
{
    int x=s.w/2-half+s.h/7, y=s.h*36/100;
    int w=s.w-2*x, h=s.h-y-limit(s.h/12,3,6), mid=y+h/2;
    Ink line=0x418794, dark=0x041325;
    for (int i=0;i<12;++i) {
        int a=w*i/12,b=w*(i+1)/12;
        box(s,x+a,y,b-a,h,i&1?0x0a3447:0x0c3e4d);
    }
    frame_box(s,x,y,w,h,line);
    box(s,s.w/2,y,1,h,line);
    int r=(h+3)/6;
    for (int i=-r;i<=r;++i) {
        int j=(int)roundf(sqrtf((float)(r*r-i*i)));
        for (int d=-1;d<=1;d+=2) {
            dot(s,s.w/2+i,mid+d*j,line);
            dot(s,s.w/2+d*j,mid+i,line);
        }
    }
    for (int k=0;k<2;++k) {
        frame_box(s,k?x+w-w/8:x,mid-h/4,w/8,h/2+1,line);
        box(s,k?x+w:x-2,mid-h/8,2,h/4+1,colors[k].edge);
    }
    int mx[13],my[13];
    bool selected[13],valid[13];
    for (int i=0;i<13;++i) {
        int u,v;
        valid[i]=nsr_hud_marker(i,&u,&v,&selected[i]);
        if (!valid[i]) continue;
        mx[i]=x+limit(((u-136)*(w-1)+376)/752,1,w-2);
        my[i]=y+limit(((v-117)*(h-1)+128)/256,1,h-2);
    }
    /* Trace back along the current shot vector. This needs no history
     * buffer to get out of date on a save restore or corrected input. */
    int shot=ram[0x408]&127;
    if (valid[12] && (shot==8 || shot==9)) {
        int dx=ram[0x3a0]+256*(int8_t)ram[0x3ad];
        int dy=ram[0x3ba]+256*(int8_t)ram[0x3c7];
        Ink flare=nsr_cut.kind?nsr_counter_energy()->rim:GOLD;
        int length=ram[0x17f]&128?16:9;
        for (int k=length;k>0;--k) {
            int u=mx[12]-dx*k*w/(256*752), v=my[12]+dy*k*h/(256*256);
            if (u<=x || u>=x+w-1 || v<=y || v>=y+h-1) continue;
            Ink tone=mix(flare,0x0b3047,220*k/length);
            box(s,u,v,k<length/2?2:1,1,tone);
        }
    }
    for (int pass=0;pass<2;++pass) for (int i=0;i<12;++i) {
        if (!valid[i] || selected[i]!=pass) continue;
        int a=mx[i],b=my[i], size=s.h>=50?3:2;
        Ink shade=colors[i/6].dot;
        if (pass) {
            int d=size/2+1;
            box(s,a-d-1,b-d,2*d+3,2*d+1,dark);
            box(s,a-d,b-d-1,2*d+1,2*d+3,dark);
            box(s,a-d,b-d,2*d+1,2*d+1,WHITE);
            box(s,a-d+1,b-d+1,2*d-1,2*d-1,shade);
            int dir=b<y+d+4?1:-1;
            for (int j=0;j<3;++j) box(s,a-2+j,b+dir*(d+5-j),5-2*j,1,shade);
            if (valid[12] && abs(mx[12]-a)<=d && abs(my[12]-b)<=d) {
                /* Keep the controller colour visible under a centred ball. */
                box(s,a-d-2,b-1,2,3,shade);
                box(s,a+d+1,b-1,2,3,shade);
            }
        } else {
            int left=a-size/2,top=b-size/2;
            box(s,left-1,top-1,size+2,size+2,dark);
            box(s,left,top,size,size,shade);
        }
    }
    if (valid[12]) {
        int a=mx[12],b=my[12],d=s.h>=50?2:1;
        if (tick%60<30) {
            int k=d+2+(int)(tick%60)/10;
            for (int j=-1;j<=1;j+=2) {
                dot(s,a+j*k,b,GOLD); dot(s,a,b+j*k,GOLD);
            }
        }
        for (int j=-d-1;j<=d+1;++j) {
            int span=d+1-abs(j);
            box(s,a-span,b+j,span*2+1,1,0x5a3214);
            box(s,a-span+1,b+j,span*2-1,1,GOLD);
        }
        dot(s,a,b,WHITE);
    }
}

static int meter_height(int h) { return h>=58?14:10; }

/* Leave the orders at native resolution. Scale just the faces when a
 * short scoreboard has to share its height with a keeper gauge. */
static bool calls(Strip s,int cx,int side,const uint32_t *src,int stride)
{
    const Ink *p=src+197*stride+(stride-256)/2+16+64*side;
    bool active=false;
    for (int i=0;i<2;++i,p+=32) {
        int left=cx-28+i*32, words=s.h-meter_height(s.h)-10;
        int size=limit(words-(s.h>=60?28:s.h>=45?18:11)-1,6,16);
        int top=words-size-1;
        Ink key=p[0];
        if (key&0xffffff) {
            int x0=left+12-size/2;
            frame_box(s,x0-1,top-1,size+2,size+2,colors[side].base);
            for (int y=0;y<size;++y) for (int x=0;x<size;++x) {
                Ink c=p[((2*y+1)*8/size)*stride+(2*x+1)*8/size];
                dot(s,x0+x,top+y,c==key?colors[side].shadow:c);
            }
            active=true;
        }
        for (int y=0;y<8;++y) for (int x=0;x<24;++x) {
            Ink c=p[(y+18)*stride+x];
            if (c & 0xffffff) {
                dot(s,left+x,words+y,c);
                active=true;
            }
        }
    }
    return active;
}

const uint32_t *nsr_badge(int school)
{
    return (unsigned)school<5 ? atlas+school*SCHOOL+FACE_W*FACE_H : NULL;
}

const uint32_t *nsr_flag_logo(int side)
{
    return atlas+5*SCHOOL+(side?180*60:0);
}

const uint32_t *nsr_large_crest(int school)
{
    return (unsigned)school<5?atlas+5*SCHOOL+180*60+96*88+school*112*112:NULL;
}

static void crest(Strip s,int cx,int cy,int n,int id)
{
    const Ink *badge=nsr_badge(id);
    if (!badge) return;
    for (int y=0;y<n;++y) for (int x=0;x<n;++x) {
        Ink c=badge[((2*y+1)*BADGE/(2*n))*BADGE+(2*x+1)*BADGE/(2*n)];
        if (c>>24>=128) dot(s,cx+x-n/2,cy+y-n/2,c);
    }
}

/* Render both flanks towards the centre. The portrait mirrors to face
 * the other team, while crests, names, calls and numerals read normally. */
typedef struct { int cx,room,id; } TeamPanel;
static TeamPanel wing(Strip s,int side,int half,const uint8_t *ram)
{
    Palette c=colors[side];
    int h=s.h, team=ram[0x508+side], id=nsr_school_index(team);
    int end=s.w/2-half, compact=s.w < 8*h;
    int plate=compact?h*2/3:h*4/5;
    int name=end-plate;
    int face=compact?0:name-limit(name-h*6/5,h*33/20,h*19/10);
    int width=h*FACE_W/FACE_H;
    int anchor=face-width;
    int points=decimal(ram[0x50b+side]);
    int direction=side?-1:1,origin=side?s.w-1:0;
    for (int y=0;y<h;++y) {
        int skew=(h/2-y)/4, stop=end+skew, joint=face+skew;
        int edge=name+skew, v=256*y/h;
        Ink hot=mix(c.top,c.base,v), cool=mix(c.dark,c.shadow,v);
        Ink night=mix(0x1c2946,0x06091d,v);
        int ray=(11*y+37*(y/3))%101;
        for (int x=0;x<=stop;++x) {
            Ink ink=night;
            if (x>=edge) {
                ink=hot;
                if (y>=h*3/4) ink=mix(ink,c.dark,(y-h*3/4)*390/h);
                if (x==edge || x==stop-2) ink=c.edge;
                if (x>stop-2) ink=NIGHT;
                if (x>edge && x<edge+4) ink=c.base;
            } else if (x<joint && !compact) {
                int u=x-anchor;
                ink=mix(cool,hot,limit(256-(joint-x)*110/h,0,256));
                if (((x+2*(y/3))%4==0) && y%3==0) ink=c.dark;
                if (ray<22 && u>ray*3-38) ink=ray<5?c.edge:hot;
                if (id>=0 && u>=0 && u<width) {
                    Ink a=atlas[id*SCHOOL+(y*FACE_H/h)*FACE_W+u*FACE_W/width];
                    if ((a>>24)>128) ink=a;
                }
                if (x==joint-1) ink=WHITE;
                else if (x>=joint-4) ink=c.edge;
            } else if (x>=edge-5) ink=x==edge-3?c.edge:c.shadow;
            else if (!compact && x<joint+4) ink=x<joint+2?c.base:c.shadow;
            if (y==0 || y==h-1) ink=0x030718;
            else if (y<=(h<40?1:2) || y==h-2) ink=x<edge?hot:c.edge;
            dot(s,origin+x*direction,y,ink);
        }
    }
    score(s,origin+direction*(end-plate/2),points,c.dark);
    int room=name-face, cx=origin+direction*(face+room/2);
    const char *title=nsr_team_name(team,side);
    int tall=h>=60?14:h>=45?10:7;
    int top=h>=60?12:h>=50?7:h>=45?6:3;
    int center=cx+(compact?0:direction*(h/2-top-tall/2)/4);
    label(s,center,top+1,title,room-16,tall,0x020414);
    label(s,center,top,title,room-16,tall,0xf6f9ff);
    return (TeamPanel){cx,room,id};
}

static void identity(Strip s,int side,TeamPanel panel,unsigned tick)
{
    int h=s.h, compact=s.w<8*h, cx=panel.cx;
    Palette c=colors[side];
    int y=h*54/100-3;
    int size=limit(h*36/100,11,BADGE);
    if (panel.id>=0) crest(s,cx-(compact?15:21),y+3,size,panel.id);
    int x=cx+(compact?10:11);
    int power=nsr_keeper.spirit[side];
    label(s,x,y,power>=3?"MAX":side?"AWAY":"HOME",24,7,power>=3?GOLD:c.edge);
    if (panel.room>88 && !compact) {
        for (int i=0;i<3;++i) for (int j=0;j<7;++j) {
            Ink col=i>=power?0x374966:power==3 && ((tick/6+i)%3)==0?WHITE:GOLD;
            box(s,x+16+5*i-j/3,y+j,3,1,col);
        }
    } else {
        for (int i=0;i<3;++i) box(s,x-8+i*6,y+8,5,2,i<power?GOLD:0x374966);
    }
}

static void keeper_meter(Strip s,int side,TeamPanel team)
{
    /* Follow the sloped name plate. The face and score own their full
     * columns, even at the widest aspect ratio and during a player call. */
    int h=meter_height(s.h), y=s.h-h-2;
    int skew=(s.h/2-y-h/2)/4;
    int w=team.room-14, left=team.cx+(side?-skew:skew)-w/2;
    if(w<36) return;
    int value=nsr_keeper.charge[side];
    const Energy *e=nsr_school_energy(team.id);
    bool ready=value>=KEEPER_FULL, cool=value<0;
    int remaining=cool?(-value+31)/32:(KEEPER_FULL-value+31)/32;
    Ink edge=ready?GOLD:cool?RED:e->rim;
    box(s,left,y,w,h,0x050b1e);
    int line=y+(h-7)/2, tag=left+(side?w-16:1);
    box(s,tag,y+1,15,h-2,ready?GOLD:cool?RED:e->mid);
    label(s,tag+7,line,cool?"CD":"GK",13,7,ready?NIGHT:WHITE);
    int cap=ready&&w>85?34:14;
    int n=side?left+2:left+w-cap;
    if(ready) label(s,n+cap/2-1,line,cap>14?"READY":"OK",cap-2,7,GOLD);
    else for(int j=0;j<2;++j) {
        int digit=(j?remaining:remaining/10)%10;
        for(int v=0;v<7;v++) for(int u=0;u<5;u++)
            if(digits[digit][v]&(16>>u)) dot(s,n+6*j+u,line+v,cool?RED:WHITE);
    }
    left+=side?cap+2:18;
    int width=w-cap-20;
    int amount=ready?width:cool?(-value*width)/KEEPER_COOLDOWN:value*width/KEEPER_FULL;
    for(int i=0;i<width;i++) {
        int px=left+(side?width-1-i:i);
        int segments=width<32?5:10;
        if(i+1<width && i*segments/width!=(i+1)*segments/width) continue;
        Ink ink=i<amount?edge:0x293552;
        if(ready && ((i+nsr_keeper.tick*3)%width)<6) ink=WHITE;
        box(s,px,y+1,1,h-2,ink);
        if(i<amount) {
            dot(s,px,y+2,WHITE);
            box(s,px,y+h-3,1,2,ready?0xff8e21:e->mid);
        }
    }
}

void nsr_hud(uint32_t *out,int w,int h,int stride,const Ink *src,int source_width)
{
    const uint8_t *ram=cyc_cpu_ram();
    Strip s={out,w,h,stride};
    unsigned tick=(unsigned)nsr_frame();
    int half=h*(w<8*h?78:90)/100;
    /* Reuse the backplate until a score, fixture or display mode changes.
     * It is fully keyed by presentation inputs, even across rollbacks. */
    static Ink base[((CYC_VIDEO_MAX_WIDTH*10+6)/7)*68];
    static TeamPanel panel[2];
    static uint8_t last[5];
    static int last_w,last_h;
    if (last_w!=w || last_h!=h || memcmp(last,ram+0x508,5)) {
        Strip sheet={base,w,h,w};
        box(sheet,w/2-half-h/6,0,2*(half+h/6)+2,h,0x070d21);
        for (int k=0;k<2;++k) panel[k]=wing(sheet,k,half,ram);
        memcpy(last,ram+0x508,5);
        last_w=w;
        last_h=h;
    }
    if (stride==w) memcpy(out,base,w*h*sizeof *base);
    else for (int y=0;y<h;++y) memcpy(out+y*stride,base+y*w,w*sizeof *base);
    for (int k=0;k<2;++k) {
        bool active=!pitch_line(205) && calls(s,panel[k].cx,k,src,source_width);
        if (!active) identity(s,k,panel[k],tick);
        keeper_meter(s,k,panel[k]);
        int x=s.w/2+(k?1:-1)*(half*3/5);
        int len=half/3;
        box(s,x-len/2,h/6,len,1,colors[k].base);
        box(s,x-len/2,h/6+2,len,1,colors[k].dark);
    }
    clock_face(s,ram);
    radar(s,half,tick,ram);
}
