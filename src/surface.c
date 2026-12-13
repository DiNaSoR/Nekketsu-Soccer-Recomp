/* Short-lived pitch interaction. Record contacts at simulation cadence even
 * on a skipped picture. Drawing is a read-only projection over clean turf. */
#include "nsr.h"
#include "stadium.h"

#include <stdlib.h>
#include <string.h>

enum { BALL_ID=12, CAPACITY=384 };
enum { STEP, LAND, SLIDE, ROLL, BOUNCE, BRAKE };
typedef struct {
    unsigned born;
    int16_t x,y;
    int8_t dx,dy;             /* direction, length 8 */
    uint8_t type, power;
} Trace;
typedef struct {
    SurfaceBody last;
    int8_t dx,dy;
    uint8_t distance,alt,rest,air,age,speed;
} Runner;
typedef struct {
    unsigned tick, count, next;
    int material;
    bool playing;
    Runner bodies[13];
    Trace marks[CAPACITY];
} Surface;
static Surface field;

unsigned surface_ticks(void) { return field.tick; }

void nsr_surface_reset(void)
{
    memset(&field,0,sizeof field);
}

#ifdef __wasm__
void surface_snapshot(unsigned slot,bool load)
{
    static Surface history[NSR_HISTORY];
    if(load) field=history[slot];
    else history[slot]=field;
}
#endif

static int min2(int x,int y) { return x<y?x:y; }
static int max2(int x,int y) { return x>y?x:y; }
static int bound(int x,int lo,int hi) { return min2(hi,max2(lo,x)); }
static int rounded(int n,int d) { return (n+(n<0?-d/2:d/2))/d; }
/* An inexpensive smooth, periodic wind curve. One cycle is 256 units. */
static int breeze(int t)
{
    int x=(t&127)-64;
    return ((t&128)?-1:1)*(4096-x*x)/32;
}

static void mark(int type,int x,int y,int dx,int dy,int power)
{
    if(x<106 || x>917 || y<103 || y>418) return;
    field.marks[field.next]=(Trace){field.tick,(int16_t)x,(int16_t)y,
        (int8_t)dx,(int8_t)dy,(uint8_t)type,(uint8_t)bound(power,1,12)};
    field.next=(field.next+1)%CAPACITY;
    if (field.count<CAPACITY) field.count++;
}

static void plant(Runner *r,int x,int y,int power,int type)
{
    /* Offset along the boot's normal. Vertical travel has wider lateral
     * separation than a horizontal stride in this oblique view. */
    int foot=r->alt?-1:1;
    mark(type,x-rounded(foot*r->dy*4,8),y+rounded(foot*r->dx*2,8),
         r->dx,r->dy,power);
    r->age=0;
    r->alt^=1;
}

static void follow(Runner *r,SurfaceBody now,bool ball)
{
    const SurfaceBody old=r->last;
    int vx=now.x-old.x, vy=now.y-old.y;
    int lo=min2(abs(vx),abs(vy)), hi=max2(abs(vx),abs(vy));
    int travel=hi+lo*3/8;
    if (!now.x || !old.x || travel>24) {
        /* A new possession, substitution or camera rebuild isn't a skid. */
        *r=(Runner){.last=now,.dx=now.right?8:-8,.age=255,.rest=12};
        return;
    }
    r->last=now;
    if (r->age<255) ++r->age;
    if(now.z>1) {
        r->air=(uint8_t)max2(r->air,min2(now.z,100));
        r->distance=0;
        r->rest=0;
        return;
    }
    int dx=travel?rounded(8*vx,travel):r->dx;
    int dy=travel?rounded(8*vy,travel):r->dy;
    int turn=dx*r->dx+dy*r->dy;
    if (r->air || old.z>1) {
        int power=bound(3+r->air/5,4,12);
        r->air=r->distance=r->rest=0;
        r->dx=(int8_t)dx; r->dy=(int8_t)dy;
        if (ball) mark(BOUNCE,now.x,now.y,dx,dy,power);
        else {
            plant(r,now.x,now.y,power,LAND);
            plant(r,now.x,now.y,power,STEP);
        }
        return;
    }
    if (!travel) {
        if (r->rest<255) ++r->rest;
        /* Repeated poses between cartridge updates aren't sudden stops. */
        if (r->rest==7 && r->speed>=4 && !ball)
            mark(BRAKE,now.x,now.y,r->dx,r->dy,r->speed);
        if (r->rest>=7) r->distance=r->speed=0;
        return;
    }
    if (!ball && r->speed>=3 && turn<19 && r->rest<7) {
        mark(BRAKE,old.x,old.y,r->dx,r->dy,r->speed+3);
        r->distance=0;
    }
    r->rest=0;
    r->dx=(int8_t)dx; r->dy=(int8_t)dy;
    r->speed=(uint8_t)travel;
    bool sliding=!ball && (now.pose==23 || now.pose==24 || now.pose==31);
    if (ball || sliding) {
        /* Roll a fine, continuous groove. A ball in flight never gets here. */
        int n=1+(travel-1)/6;
        for(int i=0;i<n;i++)
            mark(ball?ROLL:SLIDE,old.x+vx*(2*i+1)/(2*n),old.y+vy*(2*i+1)/(2*n),
                 dx,dy,travel);
        r->distance=0;
        return;
    }
    /* Phase-lock to a change of running pose where possible. Enforce spacing
     * in world pixels so a slow pivot doesn't stamp a dozen prints. */
    bool stride=now.pose!=old.pose && now.pose<=4 && old.pose<=4;
    int interval=travel>=5?18:15;
    if (!r->distance && r->age>18) r->distance=(uint8_t)(interval-2);
    int total=r->distance+travel;
    if(total>=interval || (stride && total>=12)) {
        int d=bound(interval-r->distance,1,travel);
        plant(r,old.x+rounded(vx*d,travel),old.y+rounded(vy*d,travel),travel,STEP);
        total=max2(0,total-interval);
    }
    r->distance=(uint8_t)min2(total,interval);
}

void surface_advance(const SurfaceBody bodies[13],int material,bool playing)
{
    if (field.material!=material || (!playing && field.playing)) {
        unsigned t=field.tick;
        nsr_surface_reset();
        field.tick=t;
        field.material=material;
    }
    ++field.tick;
    field.playing=playing;
    if (!playing) return;
    for(int i=0;i<13;i++) follow(&field.bodies[i],bodies[i],i==BALL_ID);
}

typedef struct {
    uint32_t *out;
    int w,h,cx,cy,g,t;
} View;
typedef struct { unsigned shade,edge,chip; int life; } Material;
static const Material soils[GROUNDS]={
    {0x043632,0x9ee54d,0xcfff76,78},     /* grass folds back quickly */
    {0x5b231e,0xffad67,0xffcb88,196},
    {0x1f293c,0x9fb0be,0xd2dae1,112},
    {0x8a491e,0xffedb8,0xfff6c1,302},
    {0x126790,0x97faff,0xfaffff,209},
    {0x3a2630,0xbd905d,0xf9cb86,146}
};

static bool on_pitch(int x,int y)
{
    int touch=155-(y-112)/8;
    return y>=109 && y<=414 && x>=touch-3 && x<=1026-touch;
}

static void ink(const View *v,int x,int y,unsigned rgb,int alpha)
{
    int col=x-v->cx, row=y-v->cy;
    if ((unsigned)col>=(unsigned)v->w || (unsigned)row>=(unsigned)v->h || alpha<=0) return;
    uint32_t *pixel=v->out+row*v->w+col;
    if (v->g==TURF && (*pixel&0xffffff)>0xbfffff && ((*pixel>>8)&255)>190) return;
    *pixel=wash(*pixel,rgb,min2(256,alpha));
}

/* Jittered roots in world coordinates, shared by the wind and the deforming
 * sole. Accumulate the strongest impulse, so feet don't add infinite force. */
enum { CELL=9, COLS=104, ROWS=39 };
typedef struct { int8_t tip,press; } Flex;
static Flex blades[ROWS][COLS];
static int root_x(int j,unsigned s) { return 48+j*CELL+(int)(s&7); }
static int root_y(int i,unsigned s) { return 94+i*CELL+(int)((s>>3)&7); }

static void bend(int x,int y,int dx,int dy,int age,int power)
{
    if (age>=56) return;
    int j0=(x-48)/CELL, i0=(y-94)/CELL;
    for(int i=max2(0,i0-2);i<=min2(ROWS-1,i0+2);i++)
        for(int j=max2(0,j0-2);j<=min2(COLS-1,j0+2);j++) {
            unsigned seed=grain(j,i);
            int u=root_x(j,seed)-x, w=root_y(i,seed)-y;
            int pressure=185-u*u-2*w*w;
            if(pressure<=0) continue;
            int impulse=pressure*(56-age)*min2(14,power+8)/4500;
            /* Bend outward and sweep back slightly past vertical on release. */
            int sign=2*u-dx+dy/3>=0?1:-1;
            int lean=sign*impulse*(age<13?128:breeze(64+4*(age-13)))/1200;
            int flat=impulse*max2(0,40-age)/32;
            Flex *b=&blades[i][j];
            if (flat>b->press || (!b->press && abs(lean)>abs(b->tip))) {
                b->press=(int8_t)flat;
                b->tip=(int8_t)lean;
            }
        }
}

/* A bent blade is at most four pixels high and nine pixels across.
 * Cache the 95 integer paths once. Wind, footprints and the tips' light
 * still change at the same cadence, even when replaying a frame. */
typedef struct { int8_t dx[9],dy[9],length; } BladePath;
static void grass(const View *v)
{
    static BladePath paths[5][19];
    static bool ready;
    if (!ready) {
        for(int h=0;h<=4;h++) for(int r=-9;r<=9;r++) {
            BladePath *p=&paths[h][r+9];
            int n=max2(h,abs(r));
            p->length=(int8_t)n;
            for(int a=0;a<n;a++) {
                p->dx[a]=(int8_t)rounded(r*(a+1),n);
                p->dy[a]=(int8_t)rounded(h*(a+1),n);
            }
        }
        ready=true;
    }
    int start=max2(0,(v->cx-12-48)/CELL);
    int end=min2(COLS,(v->cx+v->w+12-48+CELL-1)/CELL);
    for(int i=0;i<ROWS;i++) {
        int line=94+i*CELL;
        if (line<v->cy-10 || line>=v->cy+v->h+6) continue;
        for(int j=start;j<end;j++) {
            unsigned seed=grain(j,i);
            int x=root_x(j,seed), y=root_y(i,seed);
            if(x<v->cx-12 || x>=v->cx+v->w+12 || !on_pitch(x,y)) continue;
            Flex f=blades[i][j];
            if (!f.press && !f.tip && (seed&3)==1) continue;
            /* Groups of three to five blades, not a screen-space shimmer. */
            int gust=breeze(v->t*2-x-y/2+breeze(y*2+v->t)/5);
            int drift=breeze(v->t*3-x/3+y/2);
            int wind=rounded(2*gust+drift,155);
            int count=3+((seed>>7)%3);
            int glow=bound(40+gust/5+(int)((seed>>14)&15),20,91);
            int lean=bound(wind+f.tip,-7,7);
            for(int b=0;b<count;b++) {
                unsigned bit=seed>>(b*4);
                int u=x+b*2-count+(bit&1), w=y+((bit>>3)&1);
                int len=2+((bit>>7)%3);
                int height=max2(0,len-f.press/11);
                int reach=lean+(b-count/2)*(int)(bit%2);
                ink(v,u,w,0x063e37,42+f.press*2);
                const BladePath *path=&paths[height][reach+9];
                for(int a=0;a<path->length;a++) {
                    int xx=u+path->dx[a], yy=w-path->dy[a];
                    bool shine=a>=path->length-2;
                    unsigned tint=shine?(bit&4?0xbaf658:0x6fd65a):0x075139;
                    ink(v,xx,yy,tint,shine?glow+f.press*2:54);
                }
            }
        }
    }
}

/* Project an oriented split sole, toe studs and raised lip into the field.
 * Keep heel and toe separate even at the smallest game resolution. */
static void footprint(const View *v,const Trace *s,int strength)
{
    const Material *m=&soils[v->g];
    /* 1 is the raised edge and 2..5 are successively deeper tread. */
    static const char sole[7][11]={
        "     111  ", " 12115443 ", "1543234351", "1443223431",
        "1543134351", " 11113443 ", "     111  "
    };
    for (int b=-4;b<=4;b++) for(int a=-6;a<=6;a++) {
        int y=b;
        int f=rounded(a*s->dx+y*s->dy,8), side=rounded(y*s->dx-a*s->dy,8);
        if (f< -4 || f>5 || abs(side)>3) continue;
        int relief=sole[side+3][f+4]-'0';
        if(relief<1) continue;
        int x=s->x+a, row=s->y+b;
        if(relief==1) ink(v,x,row,m->edge,strength/2);
        else ink(v,x,row,m->shade,strength*relief/6);
    }
}

/* The short blades either side of a cleat fan out, then curl upright again.
 * This is local to the exact shoe position, between the larger grass clumps. */
static void divot(const View *v,const Trace *s,int age)
{
    if (age>49 || s->type==ROLL) return;
    const int strength=min2(230,(50-age)*6);
    int spring=age<9?8:age<22?8-(age-9)*10/13: -2+(age-22)/11;
    unsigned seed=grain(s->x,s->y);
    for(int j=0;j<12;j++) {
        int side=(j&1)?1:-1;
        int x=s->x+side*(2+(int)((seed>>j)&3));
        int y=s->y+(int)((seed>>(j+7))%7)-3;
        int offset=side*2+rounded((side*4-s->dx/2)*spring,10);
        int rise=bound(3+(int)((seed>>(j+5))&1)-spring/3,1,5);
        int len=max2(abs(offset),rise);
        for(int a=0;a<=len;a++) {
            int u=x+rounded(a*offset,len), row=y-rounded(a*rise,len);
            ink(v,u,row+1,0x004332,strength/2);
            ink(v,u,row,a==len?0xd4ff69:a>len/2?0x8bc916:0x23751d,
                strength*(3+a)/max2(6,len+3));
        }
    }
}

static void tracks(const View *v,const Trace *s,int age)
{
    const Material *m=&soils[v->g];
    int ice=v->g==FROST, turf=v->g==TURF, sand=v->g==SAND;
    int roll=s->type==ROLL, hard=s->type==LAND || s->type==BOUNCE;
    int skid=s->type==SLIDE || s->type==BRAKE;
    int span=roll?m->life*2/3:m->life;
    if(age>=span) return;
    int strength=bound(320-age*320/span,0,256);
    if(turf) {
        bend(s->x,s->y,s->dx,s->dy,age,roll?1:s->power);
        int r=roll?4:hard?11:8;
        /* Flattened damp patch, with a lifted green edge on the downwind side. */
        for(int b=-r/2;b<=r/2;b++) for(int a=-r;a<=r;a++) {
            int d=a*a+3*b*b;
            if (d>=r*r) continue;
            int x=s->x+a,y=s->y+b;
            unsigned k=grain(x,y);
            int weight=(r*r-d)*strength/(r*r);
            ink(v,x,y,m->shade,weight*(4+(k&3))/10);
            if (!roll && (k&7)==1) {
                ink(v,x+1,y+1,m->edge,weight/2);
                ink(v,x+2,y+1,m->chip,weight/3);
            }
        }
        divot(v,s,age);
        return;
    }
    if (hard) {
        for(int b=-4;b<=4;b++) for (int a=-7;a<=7;a++) {
            int d=a*a+b*b*3;
            if(d<38) ink(v,s->x+a,s->y+b,d>=26?m->edge:m->shade,strength*(39-d/2)/99);
        }
    }
    if (!ice && !skid && (s->type==STEP || s->type==LAND)) {
        if (v->g==CONCRETE && s->power<4) return;
        footprint(v,s,strength*(sand?77:v->g==CLAY?55:34)/100);
        return;
    }
    if (v->g==CONCRETE && roll) return;
    int reach=roll?3:skid?8:5;
    int separation=roll || !skid?0:3;
    for(int path=-separation;path<=separation;path+=max2(1,separation*2)) {
        for(int j=-reach;j<=reach;j++) {
            int x=s->x+rounded(j*s->dx-path*s->dy,8);
            int y=s->y+rounded(j*s->dy+path*s->dx,8);
            int a=strength*(reach+2-abs(j))/(reach+2);
            if (roll || (ice && !skid)) a/=2;
            int nx=abs(s->dy)>abs(s->dx), ny=1-nx;
            ink(v,x,y,m->shade,a*3/5);
            ink(v,x+nx,y+ny,ice?m->chip:m->edge,ice?a*4/5:a/2);
        }
    }
}

/* A short, depth-compressed ballistic arc. Clippings tumble, grains settle
 * downwind, pebbles bounce and frozen chips reflect the stadium light. */
static void spray(const View *v,const Trace *s,int age)
{
    if (age>29 || s->type==ROLL) return;
    bool impact=s->type!=STEP;
    int g=v->g, power=s->power;
    if(g==CONCRETE && !impact && power<5) return;
    const Material *m=&soils[g];
    unsigned seed=grain(s->x,s->y);
    int n=impact?9+power:2+min2(4,power/2);
    if (g==CONCRETE) n=n/3+1;
    for(int j=0;j<n;j++) {
        unsigned k=grain((int)(seed&65535),j);
        int life=10+(k&7)+(impact?4:0);
        int flight=age;
        if(g==ROCK && age>life) { flight=age-life; life=life/2; }
        if(flight>life) continue;
        int cross=(int)((k>>4)%17)-8, back=2+(k>>8)%8;
        if(impact && j%3==0) back=-back;
        int spread=(age+2)*(14+power);
        int dx=(-s->dx*back-s->dy*cross)*spread/1600;
        int dy=(-s->dy*back+s->dx*cross)*spread/2400;
        int lift=flight*(life-flight)*(power+5+(int)((k>>11)&7))/104;
        if(g==TURF) lift=lift*3/2;
        if(g==ROCK || g==CLAY) lift=lift*2/3;
        int x=s->x+dx+(int)((k>>16)%5)-2, y=s->y+dy;
        if(g==TURF) x+=breeze(age*10+13*j)/68;
        if(g==SAND) x+=age/4;
        if(!on_pitch(x,y)) continue;
        int a=bound((life-flight)*36,0,235);
        if(lift>2) ink(v,x,y,m->shade,a/4);
        y-=lift;
        ink(v,x,y,j%3?m->edge:m->chip,a);
        if(g==TURF) {
            int turn=(age/4+j)&1?1:-1;
            ink(v,x+turn,y+1,0x18491e,a);
            ink(v,x-turn,y-1,m->chip,a*4/5);
            if (j%3==0) ink(v,x,y-1,0x9adb19,a);
        } else if (g==ROCK || g==FROST) {
            ink(v,x-1,y+1,m->shade,a);
            ink(v,x,y+1,m->shade,a*3/4);
            if (g==FROST) ink(v,x+1,y-1,0xffffff,a/2);
        } else ink(v,x+1,y+1,m->shade,a/2);
    }
    if (g!=SAND && g!=CLAY && g!=ROCK) return;
    int fade=bound(26-age,0,24);
    for (int p=0;p<(impact?4:2);p++) {
        int x=s->x-(age+2)*s->dx/14+age/4+((int)(seed>>(p*4)&7)-4);
        int y=s->y-(age+2)*s->dy/26-age/4-p;
        int r=2+p+age/4;
        for(int b=-r/2;b<=r/2;b++) for(int u=-r;u<=r;u++) {
            int d=r*r-u*u-3*b*b;
            if(d>0) ink(v,x+u,y+b,m->chip,d*fade*(impact?4:3)/(r*r));
        }
    }
}

/* Streamers of sand, lofted leaves and restrained ice glints. Their paths
 * live on the same map as the footprints, independent of camera motion. */
static void air(const View *v)
{
    for(int j=0;j<48;j++) {
        int cycle=v->t+j*47, age=cycle%170;
        unsigned k=grain(j,cycle/170);
        int alpha=min2(min2(age,169-age)*6,150);
        int x=83+(int)(k%796)+age*2/3, y=116+(int)((k>>13)%286);
        if (x<v->cx-63 || x>v->cx+v->w || y<v->cy-25 || y>v->cy+v->h+25) continue;
        if (v->g==FROST) {
            if(age>44) continue;
            x-=age*2/3;
            int r=min2(age,44-age)/6;
            for(int a=-r;a<=r;a++) {
                int s=(r+1-abs(a))*48;
                ink(v,x+a,y,0xf6ffff,s);
                ink(v,x,y+a,0xffffff,s);
            }
        } else if(v->g==SAND || (v->g==CLAY && j%3==0)) {
            for(int b=0;b<3;b++) {
                int row=y+b*2+breeze(v->t*2+j*19)/43;
                for(int a=0;a<42;a++) {
                    int u=x+a+4*b;
                    if(!on_pitch(u,row)) continue;
                    int s=alpha*min2(a,42-a)/70;
                    if((grain(a,b+j)&3)!=0) ink(v,u,row+a/24,soils[v->g].chip,s);
                }
                ink(v,x+b*7,row-2,soils[v->g].chip,alpha);
            }
        } else if(j%5==0) {
            y+=breeze(age*3+j)/15;
            int lift=2+abs(breeze(age*4+j))/14;
            int side=(breeze(age*8)>0?1:-1);
            ink(v,x,y,0x12232c,alpha/2);
            ink(v,x+side,y-lift,0xdada53,alpha);
            ink(v,x,y-lift+1,0x704727,alpha);
            ink(v,x-1,y-lift+1,0xa1b632,alpha);
        }
    }
}

void surface_paint(uint32_t *out,int w,int h,int cx,int cy,int material)
{
    if((unsigned)material>=GROUNDS) return;
    View v={out,w,h,cx,cy,material,(int)(field.tick&0x7fffff)};
    const int life=soils[material].life;
    if(material==TURF) memset(blades,0,sizeof blades);
    for(unsigned n=field.count;n>0;n--) {
        const Trace *s=&field.marks[(field.next+CAPACITY-n)%CAPACITY];
        unsigned age=field.tick-s->born;
        if(age>=(unsigned)life || s->x<cx-36 || s->x>=cx+w+36 ||
           s->y<cy-30 || s->y>=cy+h+42 || !on_pitch(s->x,s->y)) continue;
        tracks(&v,s,(int)age);
        spray(&v,s,(int)age);
    }
    if(material==TURF) {
        for(int i=0;i<13;i++) {
            const Runner *r=&field.bodies[i];
            if(r->last.x && r->last.z<=1) bend(r->last.x,r->last.y,r->dx,r->dy,0,i==12?1:6);
        }
        grass(&v);
    }
    air(&v);
}

/* Read the same contact stamps as the grass and sand. Water hits are
 * short-lived and the two sides of the spray follow the planted foot. */
void surface_splashes(uint32_t *out,int w,int h,int cx,int cy,int rain)
{
    if (rain<40) return;
    View v={out,w,h,cx,cy,field.material,(int)(field.tick&0x7fffff)};
    for (unsigned i=1;i<=field.count;i++) {
        const Trace *s=&field.marks[(field.next+CAPACITY-i)%CAPACITY];
        int t=(int)(field.tick-s->born);
        if (t>=13) break;
        if (s->type==ROLL || !on_pitch(s->x,s->y)) continue;
        int a=rain*(13-t)/13;
        for(int d=-1;d<=1;d+=2) {
            int x=s->x+d*(3+t/2)-s->dx*t/11;
            int y=s->y-s->dy*t/12;
            int lift=t*(12-t)/(s->type==STEP?7:4);
            ink(&v,x,y-lift,0xeaffff,a);
            ink(&v,x+d,y-lift+1,0x96efff,a);
            ink(&v,x+d*2,y-lift/2,0xc4fbff,a);
            ink(&v,s->x+d*(t+1),s->y,0xe1faff,a/2);
        }
    }
}

/* A few blade tips cross the sole as the boot plants. Keep the rest of
 * each player, all airborne bodies, the ball and the indicators unobscured. */
void surface_boot(uint32_t *out,int w,int h,int x,int y,int player)
{
    const Runner *r=&field.bodies[player];
    if(field.material!=TURF || r->age>9 || r->last.z>1) return;
    View v={out,w,h,0,0,TURF,0};
    int side=r->alt?1:-1;
    for(int j=-2;j<=2;j++) {
        int u=x+side*4+j;
        ink(&v,u,y,0x236531,180);
        if((j&1)==0) ink(&v,u-r->dx/6,y-1,0x98dd56,168-r->age*10);
    }
}
