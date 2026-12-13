/* pitch.c - the stadium is built once per surface in game-world coordinates.
 *
 * The pitch is on screen while the match phase $0329 is set and the IRQ mode $EE is 0 (halftime,
 * result and menu screens use others). A line belongs to it while its scroll continues line 0's:
 * the status bar's does not. The scroll gives y whole (0-479) and x modulo 256; $D9/$DA, the camera
 * the map was last drawn for, gives the rest. Nothing here writes to the machine.
 */
#include "nsr.h"
#include "cyc_core.h"
#include "cyc_render.h"
#include "stadium.h"

#include <stdlib.h>
#include <string.h>

#define W PITCH_W
#define H PITCH_H

static int s_pan;
void pitch_pan(int columns) { s_pan = columns; }

/* Pitch column of the picture's column 0: the scroll is known modulo 256 only. */
static int line_x(int y)
{
    int cam = nsr_peek(0xD9) | nsr_peek(0xDA) << 8;
    int d = (cyc_render_line_scroll_x(y) - cam) & 0xFF;
    return cam + (d >= 128 ? d - 256 : d) + s_pan;
}
bool pitch_line(int y)
{
    return (cyc_render_line_mask(y) & 0x08) && cyc_render_line_scroll_x(y) == cyc_render_line_scroll_x(0) &&
           cyc_render_line_scroll_y(y) == (cyc_render_line_scroll_y(0) + y) % H;
}

static int s_shift_x, s_shift_y;
void pitch_shift(int x, int y) { s_shift_x = x; s_shift_y = y; }

bool pitch_screen(int wx, int wy, int *x, int *y)
{
    if (!nsr_peek(0x0329) || nsr_peek(0xEE)) return false;
    if (x) *x = wx - line_x(0) + s_shift_x;
    if (y) *y = H - wy - cyc_render_line_scroll_y(0) + s_shift_y;
    return true;
}

/* The game's ground $0507 as the cartridge has it (0E:C876, C30F, C254): eight screens, each with
 * its rows of tiles, its attributes and its own tile banks. Palette entries, 1024 x 480. */
static void decode(uint8_t *map, const uint8_t *rom, int g)
{
    const uint8_t *e = rom + 0x1C000 - 0xC000, *list = e + (e[0xC8FC + 2 * g] | e[0xC8FD + 2 * g] << 8);
    for (int s = 0; s < 8; s++) {
        const uint8_t *r = e + 0xC986 + 8 * (list[s] & 0x7F), *b = rom + r[7] * 0x4000 - 0x8000;      /* tiles and attributes: at $8000 */
        const uint8_t *rows = b + (r[0] | r[1] << 8), *attrs = b + (r[2] | r[3] << 8);
        for (int y = 0; y < 240; y++) {
            const uint8_t *row = b + (rows[y / 8 * 2] | rows[y / 8 * 2 + 1] << 8);
            uint8_t *out = map + ((s < 4 ? 240 : 0) + y) * W + s % 4 * 256;
            for (int x = 0; x < 256; x++) {
                uint8_t t = row[x / 8];
                const uint8_t *chr = rom + 0x20000 + r[t < 128 ? 5 : 6] * 0x400 + (t & 127) * 16 + y % 8;
                int v = (chr[0] >> (7 - x % 8) & 1) | (chr[8] >> (7 - x % 8) & 1) << 1;
                int a = attrs[y / 32 * 8 + x / 32] >> ((y / 16 & 1) * 4 + (x / 16 & 1) * 2) & 3;
                out[x] = (uint8_t)(v ? 4 * a + v : 0);
            }
        }
    }
}

/* Packed indexed originals, independent of the player's cartridge. */
static const uint8_t plates[] = {
#include "stadium_assets.inc"
};
enum { PLATE = 768 + W*352 };
static uint32_t turf[W*H];
static int current = -1;

static uint32_t sample(const uint8_t *plate, int x, int y)
{
    const uint8_t *rgb = plate + 3*plate[768 + y*W + x];
    return 0xff000000u | rgb[0] << 16 | rgb[1] << 8 | rgb[2];
}

static int min_i(int a, int b) { return a < b ? a : b; }
static int max_i(int a, int b) { return a > b ? a : b; }

static uint32_t material(int g, int x, int y)
{
    uint32_t c = sample(plates + g*PLATE, x, y - 80);
    int u = min_i(x, W-1-x), v = min_i(y-105, 422-y);
    /* A cool fill under the sunny central strip keeps the touchlines readable. */
    int shade = max_i(0, 218-u)/4 + max_i(0, 54-v)/2;
    int beam = (x + y/2) % 385;
    if (g == TURF) {
        unsigned r = (c>>16)&255, b = c&255, green = (c>>8)&255;
        c = 0xff000000u | (r*3/5)<<16 | min_i(255,green+16)<<8 | min_i(255,b+48);
        if ((grain(x,y)&63)==0) c = wash(c,0xe5ff88,32);
    } else if (g == FROST) {
        c = wash(c, 0x419edf, 74);
        if (beam < 30 || (beam >= 39 && beam < 46)) c = wash(c, 0xffffff, 34);
    } else if (g == ROCK) c = wash(c,0xb57839,45);
    else if (g == SAND) c = wash(c,0xb27639,49);
    else if (g == CONCRETE) c = wash(c,0x6695b5,41);
    else c = wash(c,0xe97948,40);
    /* Stadium roof and the slant of its open truss, only around the fringe. */
    int roof = min_i(u + (y-130)/3, v*4+u/2);
    if (roof < 154) shade += 34;
    else if ((roof < 181 && (roof < 158 || roof > 175 ||
              ((x+y*2)%52)<7)) || (roof>=186 && roof<=189)) shade += 25;
    if (g != FROST && beam < 55) c = wash(c,0xfffbc9, (55-abs(beam*2-55))/5);
    return wash(c,0x051e43,shade);
}

/* Perimeter LED ribbon. The front edge of the panel and its shadow remain
 * visible even when the high camera only shows a few rows above the line. */
static uint32_t ribbon(int x, int v)
{
    int u = min_i(x, W-1-x);
    uint32_t side = x<512 ? 0xff4045 : 0x198cff;
    int m = (u+20)%128, k = abs(v-8);
    if (v==0 || v==2) return 0xffa5c6e7;
    if (v==1 || v==16 || m==0) return 0xff071331;
    if (v==15) return wash(side,0xffffff,110);
    if (v==3 || v==14) return 0xff1e3860;
    uint32_t panel = ((x^v)&1) ? 0x0e2140 : 0x132855;
    if (m>=89 && m<=121) {
        int a = (m+k)%10;
        if (a>=3 && a<8) return wash(side,0xffffff,m>111?158:35);
    } else if (m>2 && m<82) {
        int i = m+v/2;
        if (i<24 || (i>26 && i<32)) return wash(side,0xffffff,(v&1)?0:54);
        if (i>41 && i<78 && (i%6)<3 && k<=1+(i*7/6)%4)
            return wash(side,0xcef6ff,(i%9)*17);
    }
    return panel|0xff000000u;
}

static uint32_t stadium(int g, int x, int y)
{
    const uint8_t *crowd = plates + GROUNDS*PLATE;
    int u = min_i(x, W-1-x);
    if (y<95 || y>438) {
        int row = y<95 ? y+90 : y-439;
        return wash(sample(crowd,x,row),0x041332,y<95 ? 28 : 71);
    }
    if (y<=105 || y>=422) return ribbon(x, y<=105 ? 1+(y-95)*14/10 : 438-y);
    /* Short banked sections wrap around the ends, with a narrow running track. */
    int rail = 50-(y-100)/9+max_i(0, y-310)/6;
    int d = u-rail;
    if (d < 0) return wash(sample(crowd,(x<512?0:512)+y,185+d),0x050e28,55);
    if (d <= 16) return ribbon(x<512?y:W-1-y,16-d);
    if (d < 40) {
        if (d%10==8) return 0xffa4bace;
        if (d==39) return 0xff071e35;
        return wash(d<24?0x233d62:0x365a80,0x83afff,grain(x,y)&31);
    }
    uint32_t c = material(g,x,y);
    int shadow = min_i(y-105, d-40);
    if (shadow<8) c=wash(c,0x011437, (8-shadow)*14);
    return c;
}

uint32_t pitch_under_net(int x,int y)
{
    return stadium(current,x,y);
}

static void pixel(int x, int y, uint32_t c)
{
    turf[y*W+x] = 0xff000000u|c;
}
static void dye(int x, int y, uint32_t c, int a)
{
    uint32_t *px = turf+y*W+x;
    *px = wash(*px,c,a);
}

static void corner(int x, int y)
{
    for(int i=0;i<14;i++) dye(x+i,y+i/3,0x05172b,89);
    for(int j=1;j<=18;j++) {
        pixel(x-1,y-j,0x182b3d);
        pixel(x,y-j,0xfff9d7);
    }
}

/* One open goal mouth. The roof recedes away from the crossbar and the
 * near side panel turns towards the viewer. Both ends share this projection. */
enum { BAR_Y=168, FOOT_Y=292, NET_DEPTH=31 };
static int post_at(int y) { return 141-(y-BAR_Y)/8; }

static bool strand(int a,int v)
{
    return (a+v)%8==0 || (a-v)%8==0;
}

static uint32_t net_pixel(uint32_t bg,int a,int v,int right)
{
    int roof=3+a*11/NET_DEPTH, toe=120-a*11/NET_DEPTH;
    bool side=v<=roof || v>=toe;
    uint32_t c=wash(bg,side?0x0b2746:0x092640,side?169:113+a);
    /* Back wall is in shade. Leave air and grass between the knots. */
    if (strand(a,side?v*2:v)) c=wash(c,0xc9f5fb,side?145:89);
    if (v==roof || v==toe || a==NET_DEPTH) c=wash(c,0xb6e4f7,209);
    if (a==30 || v==1 || v==123) c=0xff254461;
    if (a<5 || v<4 || v>=120) {
        int j=v<4?v:v>=120?124-v:a;
        c=0xff000000u|(j==0 || j==4 ? 0x0a2342 : j==3 ? 0x84acc5 : 0xf6ffff);
        if ((j==1 || j==2) && ((v>=6 && v<12) || (v>=110 && v<116)))
            c=right?0xff008cff:0xffff3747;
    }
    return c;
}

static void goal_frame(int right)
{
    int start=right?W-1:0, dir=right?-1:1;
    for(int y=169;y<=306;y++) {
        int near=post_at(y);
        for(int a=-48;a<=-14;a++)
            dye(start+dir*(near+a),y,0x061531,(a%5==0 || y%5==0)?81:39);
    }
    for(int y=BAR_Y;y<=FOOT_Y;y++) for(int a=0;a<=NET_DEPTH;a++) {
        int x=start+dir*(post_at(y)-a);
        pixel(x,y,net_pixel(turf[y*W+x],a,y-BAR_Y,right));
    }
}

/* The initial 12 frames are still on the pitch. Push a pocket into the
 * cords, then let them pull the ball back as it falls. Only the cloth moves.
 * The frame stays fixed, and players can occlude the entire assembly. */
void pitch_net_contact(uint32_t *out,int w,int h,int cx,int cy,int right,int height,int age)
{
    static const int depth[]={-2,4,10,16,21,25,29,31,30,27,24,22};
    static const int bow[]=  { 0,0, 0, 0, 1, 5, 9,12,11, 8, 5, 3};
    int t=age-1;
    if ((unsigned)t>=sizeof depth/sizeof depth[0]) return;
    int dir=right?-1:1, base=right?W-1:0;
    int by=min_i(FOOT_Y-18,max_i(BAR_Y+23,height)+t*t/6);
    int bx=post_at(by)-depth[t];
    int squash=(t==6 || t==7);
    for (int j=-27;j<=27;j++) {
        int y=by+j, v=y-BAR_Y, py=y-cy;
        if (y<BAR_Y || y>FOOT_Y || (unsigned)py>=(unsigned)h) continue;
        int stretch=bow[t]*(729-j*j)/729;
        stretch=min_i(stretch,min_i(v,124-v)/2);
        int radius=NET_DEPTH+stretch;
        for(int a=-10;a<=radius;a++) {
            int u=post_at(y)-a, x=base+dir*u, px=x-cx;
            if ((unsigned)px>=(unsigned)w) continue;
            uint32_t *p=out+py*w+px;
            int d=u-bx, q=d*d*(squash?6:4)+j*j*4;
            int mesh=a<=4?a:4+((a-4)*(NET_DEPTH-4)+(radius-4)/2)/(radius-4);
            if (stretch && a>4) {
                *p=net_pixel(pitch_under_net(x,y),mesh,v,right);
                if (strand(mesh,v)) *p=wash(*p,0xecffff,stretch*8);
            }
            if (q>163) {
                if (q<270 && a>4 && j>0) *p=wash(*p,0x00132a,97);
                continue;
            }
            /* Visible under the rigid front lip, behind a few strands of
             * netting once it takes the load. No shot trail through the net. */
            if (a>=0 && a<=4 && depth[t]>=0) continue;
            int spin=d+(t/2)%3-1;
            bool patch=spin*spin+j*j<=5 || (q>61 && (abs(d)>=5 || (abs(d)<2 && abs(j)>=4)));
            uint32_t c=q>120 || patch?0xff09162b:j>=3?0xff8daecb:0xfffffff2;
            if (j==-3 && d==2) c=0xffffffff;
            if (a>=8 && strand(mesh,v))
                c=wash(c,0x90e1fb,((mesh+v)%8==0?119:72)+stretch*3);
            *p=c;
        }
    }
}

/* Only the rocky field adds hard obstacles. Diff its tile layer against
 * plain dirt at load time, keeping the exact stones the physics knows. */
static void stones(uint8_t *plain, const uint8_t *rom)
{
    uint8_t *rocks = malloc(W*H);
    if (!rocks) return;
    decode(plain,rom,CLAY);
    decode(rocks,rom,ROCK);
    for (int i=0;i<W*H;i++) if (rocks[i]==plain[i]) rocks[i]=0;
    for (int y=102;y<=418;y++) for (int x=91;x<W-91;x++) {
        int i=y*W+x;
        if (rocks[i]>=9) {
            dye(x+2,y+3,0x260f12,141);
            dye(x+3,y+4,0x260f12,60);
        }
    }
    for (int y=102;y<=418;y++) for (int x=91;x<W-91;x++) {
        int i=y*W+x, k=rocks[i];
        if (k>=9) pixel(x,y,k==9?0xffdf98:k==11?0xa9784d:0x341e24);
        else if (k==6 || k==7) dye(x,y,k==6?0x35331f:0x86933f,204);
        else if (rocks[i-W]>=9 && rocks[i+W]>=9) dye(x,y,0x845432,193);
    }
    free(rocks);
}

bool nsr_prepare_pitch(void)
{
    const uint8_t *rom = art_rom();
    int g = nsr_peek(0x0507);
    if (!rom || g>=GROUNDS) return false;
    if (current==g) return true;
    uint8_t *map = malloc(W*H);
    if (!map) return false;
    /* One accurate registration stencil for the centre, penalty areas, arcs
     * and touchlines, read at runtime even on ice with its inverted lines. */
    decode(map,rom,TURF);
    for(int y=0;y<H;y++) for(int x=0;x<W;x++)
        turf[y*W+x]=stadium(g,x,y);
    for(int y=109;y<=412;y++) for(int x=108;x<W-108;x++) {
        int u=min_i(x,W-1-x), i=y*W+x;
        if (map[i]!=5 || (y>=168 && y<=292 && u<=141-(y-168)/8)) continue;
        int contrast = g==FROST || g==SAND;
        uint32_t chalk = g==FROST ? 0x123767 : g==SAND ? 0xfffcde : 0xf7fff1;
        if (map[i+W]!=5) dye(x,y+1,g==FROST?0xe4ffff:0x071e32,contrast?105:70);
        if (map[i+1]!=5) dye(x+1,y,0x102239,53);
        dye(x,y,chalk,217+(grain(x,y)&31));
    }
    for(int side=0;side<=1;side++) {
        int dir=side?-1:1, base=side?W-1:0;
        corner(base+dir*154,112);
        corner(base+dir*117,410);
        goal_frame(side);
        for(int j=-2;j<=2;j++) for(int k=-2;k<=2;k++) if(j*j+k*k<=5)
            pixel(base+dir*200+j,249+k,g==FROST?0x133458:0xfcffef);
    }
    if (g==ROCK) stones(map,rom);
    free(map);
    current=g;
    return true;
}

/* Stable, low-cost spectator flashes and a travelling highlight in the LEDs.
 * All clients see the same detail at the same world coordinate and frame. */
static void lights(uint32_t *out,int width,int height,int cx,int cy)
{
    unsigned tick=surface_ticks();
    if (cy<=105 && cy+height>105) {
        for (int x=(tick/2)%128;x<W;x+=128) for (int j=0;j<12;j++) {
            int u=(x<512 ? x+j : W-1-x-j)-cx;
            if ((unsigned)u<(unsigned)width && (unsigned)(u+cx)<W) {
                uint32_t *p=out+(105-cy)*width+u;
                *p=wash(*p,0xffffff,220-j*17);
            }
        }
    }
    if (cy>90 && cy+height<436 && cx>62 && cx+width<W-62) return;
    for(int j=0;j<18;j++) {
        unsigned a=tick+13*j;
        if (a%31>5) continue;
        unsigned seed=grain(a/31,j);
        int x=(seed%1000)+12-cx,y=((j&1)?444+(int)(seed%29):20+(int)(seed%59))-cy;
        if (j>=12) {
            x=((j&1)?W-12:12)-cx;
            y=115+(int)(seed%291)-cy;
        }
        int size=6-(int)(a%31);
        for(int b=-size;b<=size;b++) for(int d=-size;d<=size;d++) {
            if ((unsigned)(x+d)>=(unsigned)width || (unsigned)(y+b)>=(unsigned)height) continue;
            int r=abs(d)+abs(b);
            if(r>size) continue;
            uint32_t *p=out+(y+b)*width+x+d;
            *p=wash(*p,0xedffff,((!b || !d)?245:125)*(size+1-r)/(size+1));
        }
    }
}

bool pitch_ground(uint32_t *out)
{
    if (!nsr_prepare_pitch()) return false;
    for (int y=0;y<240;y++) {
        if (!pitch_line(y)) continue;
        int wy=cyc_render_line_scroll_y(y)-s_shift_y, wx=line_x(y)-s_shift_x;
        if ((unsigned)wy>=H || wx>=W || wx<=-256) continue;
        int first=max_i(0,-wx), end=min_i(256,W-wx);
        memcpy(out+y*256+first,turf+wy*W+(wx+first),(end-first)*sizeof *out);
    }
    return true;
}

static bool render(uint32_t *out, int width, int height, int cam_x, int cam_y, bool mask)
{
    if (!nsr_prepare_pitch()) return false;
    const int first=min_i(width,max_i(0,-cam_x)), end=max_i(0,min_i(width,W-cam_x));
    for(int y=0;y<height;y++) {
        if (mask && !pitch_line(y)) continue;
        int wy=cam_y+y;
        uint32_t *dst=out+y*width;
        if ((unsigned)wy>=H) {
            for (int x=0;x<width;x++) dst[x]=0xff02030d;
            continue;
        }
        for (int x=0;x<first;x++) dst[x]=0xff02030d;
        if (first<end) memcpy(dst+first,turf+wy*W+(cam_x+first),(end-first)*sizeof *dst);
        for (int x=end;x<width;x++) dst[x]=0xff02030d;
    }
    terraces(out,width,mask?192:height,cam_x,cam_y);
    lights(out,width,mask?192:height,cam_x,cam_y);
    return true;
}

bool pitch_render(uint32_t *out, int width, int cam_x, int cam_y)
{
    return render(out, width, 240, cam_x, cam_y, true);
}

bool pitch_area(uint32_t *out, int width, int height, int cam_x, int cam_y)
{
    return render(out, width, height, cam_x, cam_y, false);
}
