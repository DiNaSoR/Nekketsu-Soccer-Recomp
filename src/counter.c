/* Bank 09:BA94 runs after the game's animated contact box overlaps the ball.
 * Declining a contact leaves the original shot, keeper and knockout paths intact.
 * The cinematic clock is snapshotted alongside the machine during rollback. */
#include "nsr.h"
#include "cyc_core.h"
#include "mod_function_hooks.h"
#include "mod_savestate.h"
#include <stddef.h>
#include <string.h>

enum { BICYCLE = 0x17, HEADER = 0x19, BALL = 12, SHOT = 8, SUPER = 0x80 };

CounterCut nsr_cut;
KeeperState nsr_keeper;
/* A long tick can cross a video boundary between the contact and the clock
 * update. Open only at the wait after both. This flag lives for at most one
 * CPU frame and is consumed before the host takes its rollback snapshot. */
static bool reached_wait;
void nsr_counter_at_wait(void) { reached_wait = true; }

#ifndef __wasm__
static int save_cut(uint8_t *out, int capacity)
{
    if (capacity < (int)(sizeof nsr_cut+sizeof nsr_keeper)) return -1;
    memcpy(out, &nsr_cut, sizeof nsr_cut);
    memcpy(out+sizeof nsr_cut, &nsr_keeper, sizeof nsr_keeper);
    return sizeof nsr_cut+sizeof nsr_keeper;
}

static int load_cut(const uint8_t *data, int length)
{
    nsr_cut = (CounterCut){0};
    nsr_keeper = (KeeperState){0};
    reached_wait = false;
    if (!length) return 1;   /* saves from before the cut-ins */
    if ((length != sizeof nsr_cut && length != sizeof nsr_cut+offsetof(KeeperState,hit) &&
         length != sizeof nsr_cut+offsetof(KeeperState,spirit) && length != sizeof nsr_cut+sizeof nsr_keeper) ||
        data[1] > AWAKEN || data[2] > 1) return 0;
    memcpy(&nsr_cut, data, sizeof nsr_cut);
    if (length > sizeof nsr_cut) memcpy(&nsr_keeper,data+sizeof nsr_cut,length-sizeof nsr_cut);
    return 1;
}
#endif

void nsr_counter_step(void)
{
    bool ready = reached_wait;
    reached_wait = false;
    if (!nsr_cut.kind) return;
    const uint8_t *r = cyc_cpu_ram();
    if (nsr_cut.kind==AWAKEN) {
        if ((r[0x329]&127)!=5 || (r[0x408]&127)!=SHOT || nsr_cut.age>=250 ||
            r[0x32c]/6!=nsr_cut.left) nsr_cut=(CounterCut){0};
        else if (!(r[0xde]&128)) ++nsr_cut.age;
        return;
    }
    if (nsr_cut.kind>=KEEPER_SHOT) {
        /* Carry the breach into the net until the goal scene takes over. */
        if (nsr_keeper_flying() && (r[0x329]&127)==4 && nsr_keeper.impact<12) {
            ++nsr_keeper.impact;
            return;
        }
        if ((r[0x329]&127)!=5 || (nsr_cut.kind==KEEPER_SAVE && nsr_cut.age>=SAVE_FRAMES)) {
            nsr_cut=(CounterCut){0};
        } else if (!(r[0xde]&128)) {
            if (nsr_cut.age>=KEEPER_FRAMES && nsr_keeper.flight<255) ++nsr_keeper.flight;
            if (nsr_cut.age<254) ++nsr_cut.age;
        }
        return;
    }
    if (nsr_cut.age >= 250 || !(r[0x17f] & SUPER) ||
        (r[0x408] & 127) != SHOT || (r[0x329] & 127) == 4) {
        nsr_cut = (CounterCut){0};
    } else if ((nsr_cut.age || ready) && !(r[0xde] & 0x80)) {
        ++nsr_cut.age;
    }
}

static int velocity(const uint8_t *r, int lo)
{
    return r[lo] + (int8_t)r[lo + 13] * 256;
}

static void set_velocity(int lo, int v)
{
    cyc_mod_poke(lo, (uint8_t)v);
    cyc_mod_poke(lo + 13, (uint8_t)((uint16_t)v >> 8));
}

static int decimal(int b) { return 10*(b>>4)+(b&15); }

static void accelerate(const uint8_t *r, int percent)
{
    int base=r[0x36e], speed=base*percent/100;
    if (!base) return;
    if (speed>255) speed=255;
    set_velocity(0x3a0,velocity(r,0x3a0)*speed/base);
    set_velocity(0x3ba,velocity(r,0x3ba)*speed/base);
    cyc_mod_poke(0x36e,speed);
}

/* A completed pass to another teammate earns a charge. A perfect return
 * earns all three. Spend them on the next forward shot at the shared wait. */
static void spirit_tick(const uint8_t *r, int vx, int y)
{
    KeeperState *k=&nsr_keeper;
    int a=r[0x408]&127, player=r[0x32c], side=player/6;
    bool shot=a==SHOT || a==9, fresh=shot && k->last_action!=SHOT && k->last_action!=9;
    k->last_action=a;
    if (player>=BALL) { k->passer=0; return; }
    if (a==4 || a==6 || a==7) {
        if (!k->passer) k->passer=player+1;
    } else {
        int from=k->passer-1;
        if (a==3 && from>=0 && from!=player && from/6==side && k->spirit[side]<3)
            ++k->spirit[side];
        k->passer=0;
    }
    if (shot && vx) k->pending_shot=1+(vx>0);
    else if (a==2 || a==3) {
        if (player%6==5 && k->pending_shot==side+1 && k->saves[side]<255) ++k->saves[side];
        k->pending_shot=0;
    }
    int school=nsr_school_index(r[0x508+side]);
    if (school<0 || !shot) return;
    if (nsr_cut.kind==AWAKEN && side==nsr_cut.left) {
        int t=++k->rush;
        if (school==2 && t==8) accelerate(r,135);
        if (t<=24 && (school==3 || school==4)) {
            /* Shark bends towards the centre. Fox cancels the lateral
             * displacement of each feint over an eight-tick cycle. */
            int dy=school==3 ? (232-y)/6 : ((t-1)%8<4 ? 3 : -3)*(side?-1:1);
            if (dy>4) dy=4;
            if (dy< -4) dy=-4;
            cyc_mod_poke(0x79,(uint8_t)(y+dy));
            cyc_mod_poke(0x87,(uint8_t)((y+dy)>>8));
        }
        return;
    }
    if (!fresh || nsr_cut.kind || player%6==5 || k->spirit[side]<3 || !r[0x36e] ||
        (side ? vx>=0 : vx<=0)) return;
    k->spirit[side]=k->rush=0;
    if (k->activations[side]<255) ++k->activations[side];
    if (school==0) accelerate(r,125);
    if (school==1) {
        int value=k->charge[side]+6*32;
        if (value>KEEPER_FULL || k->charge[side]<0) accelerate(r,115);
        if (k->charge[side]>=0) k->charge[side]=value>KEEPER_FULL?KEEPER_FULL:value;
    }
    cyc_mod_poke(0x408,0x88);
    cyc_mod_poke(0x17f,SUPER);
    cyc_mod_poke(0x33a,24);
    nsr_cut=(CounterCut){0,AWAKEN,(uint8_t)side,r[0x36e]};
}

/* Check the sweep in pitch coordinates, even when the player is off camera.
 * The core's normal hit action (0A) owns the fall and recovery. It must not
 * also take possession, turn the shot around or award a touch to the victim. */
static void keeper_contacts(const uint8_t *r,int x,int y,int dir,int catcher)
{
    KeeperState *k=&nsr_keeper;
    int tail=k->travel<7 ? k->travel*13 : 91;
    for (int i=0;i<BALL;i++) {
        if (i==5+6*nsr_cut.left || i==catcher || k->hit[i]) continue;
        int dx=(r[0x43+i]+256*r[0x51+i]-x)*dir;
        int dy=r[0x6d+i]+256*r[0x7b+i]-y;
        int z=(int16_t)(r[0x97+i]+256*r[0xa5+i]);
        if (dx>14 || dx< -tail || dy>19 || dy< -19 || z>66) continue;
        k->hit[i]=k->travel;
        /* The hit action throws the player backwards from their facing. */
        cyc_mod_poke(0x348+i,dir>0?0:0x80);
        cyc_mod_poke(0x3fc+i,0x0a);
    }
}

/* This is called at the end of a football update. The CPU can spin through
 * this wait hundreds of times before the next update. Count the 32 subdivisions
 * of the BCD match clock only once, excluding menus, celebrations and holds. */
void nsr_keeper_tick(void)
{
    const uint8_t *r=cyc_cpu_ram();
    KeeperState *k=&nsr_keeper;
    if ((r[0xde]&128) || (k->initialized && k->tick==r[0x510])) return;
    int clock=(60*decimal(r[0x50f])+decimal(r[0x50e]))*32+r[0x50d];
    if (k->initialized && clock>k->clock+32) *k=(KeeperState){0};
    bool live=(r[0x329]&127)==5;
    if ((r[0x329]&127)!=4 && k->initialized && k->clock==clock+1) {
        for(int i=0;i<2;++i) if(k->charge[i]<KEEPER_FULL) ++k->charge[i];
    }
    k->initialized=1;
    k->clock=(uint16_t)clock;
    k->tick=r[0x510];
    if (!live || !clock) {
        k->passer=k->pending_shot=k->last_action=0;
        return;
    }

    int x=r[0x4f]+256*r[0x5d], y=r[0x79]+256*r[0x87];
    int vx=velocity(r,0x3a0);
    spirit_tick(r,vx,y);
    bool from_keeper=nsr_cut.kind==KEEPER_SHOT;
    int side=from_keeper ? 1-nsr_cut.left : vx>0;
    int goalie=5+side*6, dir=side ? -1 : 1;
    int gx=r[0x43+goalie]+256*r[0x51+goalie];
    int gy=r[0x6d+goalie]+256*r[0x7b+goalie];
    int gap=(x-gx)*dir;

    if (from_keeper) {
        if (++k->travel>66 || (r[0x408]&127)!=SHOT || vx*dir>=0) {
            nsr_cut=(CounterCut){0};
            return;
        }
        /* The straight-shot routine rewrites vertical velocity on every
         * tick. Steer from the actual point of contact to the middle of
         * the goal mouth in 8.8 coordinates, including wide-angle saves. */
        int distance=(x-(side?864:160))*dir;
        int steps=distance>0 ? (distance+13)/14 : 1;
        int pos=y*256+r[0x6b];
        pos+=(232*256-pos)/steps;
        cyc_mod_poke(0x6b,(uint8_t)pos);
        cyc_mod_poke(0x79,(uint8_t)(pos>>8));
        cyc_mod_poke(0x87,(uint8_t)(pos>>16));
        bool charged=k->charge[side]>=KEEPER_FULL;
        keeper_contacts(r,x,pos>>8,-dir,charged?goalie:-1);
        /* The other keeper gets exactly one opportunity. A charged save
         * hands possession to the native catch routine, never another shot. */
        if ((gap>24 && distance>0) || !charged) return;
        k->charge[side]=-KEEPER_COOLDOWN;
        if (k->saves[side]<255) ++k->saves[side];
        k->pending_shot=0;
        nsr_cut=(CounterCut){0,KEEPER_SAVE,(uint8_t)side,0};
        cyc_mod_poke(0x32c,goalie);
        cyc_mod_poke(0x3fc+goalie,0x11);
        cyc_mod_poke(0x408,2);
        cyc_mod_poke(0x17f,0);
        set_velocity(0x3a0,0);
        set_velocity(0x3ba,0);
        set_velocity(0x3d4,0);
        return;
    }

    int action=r[0x408]&127;
    if(k->charge[side]<KEEPER_FULL || (action!=8 && action!=9) ||
       !(r[0x17f]&SUPER) || !vx || r[0x32c]>=BALL || r[0x32c]/6==side ||
       gap>28 || gap< -6 || y<gy-40 || y>gy+40 || r[0xa3]>66 || r[0xb1]) return;
    k->charge[side]=0;
    if (k->saves[side]<255) ++k->saves[side];
    k->pending_shot=0;
    /* Seed once from shared match timing, then use all six before repeating. */
    k->voice=k->next[side] ? (k->next[side]-1)%6 : (clock+r[0x510]+x)%6;
    k->next[side]=1+(k->voice+1)%6;
    k->flight=k->impact=k->travel=0;
    memset(k->hit,0,sizeof k->hit);
    nsr_cut=(CounterCut){0,KEEPER_SHOT,(uint8_t)side,112};
    /* Straight high shot, aimed at the centre of the opposite goal. The
     * cartridge advances the ball, detects the net and awards the goal. */
    cyc_mod_poke(0x32c,goalie);
    cyc_mod_poke(0x166,goalie);
    cyc_mod_poke(0x165,r[0x42d+goalie]);
    cyc_mod_poke(0x361,side?192:64);
    cyc_mod_poke(0x36e,112);
    cyc_mod_poke(0x408,0x88);
    cyc_mod_poke(0x17f,SUPER);
    cyc_mod_poke(0x33a,24);
    cyc_mod_poke(0x110,0);
    cyc_mod_poke(0x347,0);
    cyc_mod_poke(0x190,0);
    cyc_mod_poke(0x191,0);
    cyc_mod_poke(0xa3,42);
    cyc_mod_poke(0xb1,0);
    set_velocity(0x3a0,dir*14*256);
    set_velocity(0x3ba,0);
    set_velocity(0x3d4,0);
}

static int counter(uint16_t addr)
{
    (void)addr;
    if (nsr_cut.kind==KEEPER_SHOT) return 1;
    const uint8_t *r = cyc_cpu_ram();
    int player = r[0x34], shot = r[0x408] & 0x7f;
    if (player >= BALL || (shot != SHOT && shot != 9) || !(r[0x17f] & SUPER)) return 0;

    int move = r[0x3fc + player] & 0x7f, pose = r[0xc0 + player] & 0x7f;
    bool kick = move == BICYCLE && (pose == 38 || pose == 39);
    bool dive = move == HEADER && pose == 23;
    if (!kick && !dive) return 0;

    /* A kick meets the ball overhead, a diving header reaches farther forward.
     * Reject shots moving away, trailing contacts and dives facing away. */
    int vx = velocity(r, 0x3a0), vy = velocity(r, 0x3ba);
    int side = r[0x439 + player] & 1;
    int toward = side ? 1 : -1;
    int x = r[0x43 + player] + 256 * r[0x51 + player];
    int gap = (x - (r[0x4f] + 256 * r[0x5d])) * toward;
    if (vx * toward <= 0 || gap < -4 || gap > (kick ? 12 : 24)) return 0;
    if (dive && (r[0x348 + player] >> 7) != side) return 0;

    /* B523 converts heading and speed into signed 8.8 motion every tick.
     * Reverse both axes and scale the speed in eighths of a pixel. Saturate
     * the one-byte speed on long rallies instead of wrapping it through zero. */
    int speed = (r[0x36e] * 3 + 1) / 2;
    if (!speed) return 0;
    if (speed > 255) speed = 255;
    set_velocity(0x3a0, -vx * speed / r[0x36e]);
    set_velocity(0x3ba, -vy * speed / r[0x36e]);
    set_velocity(0x3d4, 0);
    cyc_mod_poke(0x361, r[0x361] ^ 0x80);
    cyc_mod_poke(0x36e, speed);

    /* Use the straight super's flight handler at the point of contact. Mark
     * it initialized so the normal launch code won't replace our speed. */
    cyc_mod_poke(0x408, 0x80 | SHOT);
    cyc_mod_poke(0x17f, SUPER);
    cyc_mod_poke(0x33a, 24);
    cyc_mod_poke(0x110, 0);
    cyc_mod_poke(0x347, 0);
    cyc_mod_poke(0x190, 0);
    cyc_mod_poke(0x191, 0);
    cyc_mod_poke(0x178, 2);  /* play the game's super-shot cue */

    /* Normal touch bookkeeping prevents a second hit from this animation. */
    cyc_mod_poke(0x32c, player);
    cyc_mod_poke(0x166, player);
    cyc_mod_poke(0x165, r[0x42d + player]);
    cyc_mod_poke(0x421 + player, 1);
    nsr_cut = (CounterCut){0, dive ? COUNTER_HEADER : COUNTER_KICK, (uint8_t)side, (uint8_t)speed};
    nsr_keeper.spirit[side]=3;
    if (nsr_keeper.counters[side]<255) ++nsr_keeper.counters[side];
    return 1;
}

/* B93D is the standing/diving catch path, separate from the aerial moves
 * at BA94. The cartridge can randomly catch even a super here. A keeper
 * shot may only be caught by the charged, deterministic check above. */
static int keeper_contact(uint16_t addr)
{
    (void)addr;
    return nsr_cut.kind==KEEPER_SHOT;
}

bool nsr_register_counter(void)
{
#ifndef __wasm__
    if (!nes_mod_register_savestate_hook("nsr.counter", save_cut, load_cut)) return false;
#endif
    return nes_mod_register_function_entry_plugin("match.keeper_contact", 0xB93D, keeper_contact) &&
           nes_mod_set_function_hook_enabled("match.keeper_contact", 1) &&
           nes_mod_register_function_entry_plugin("match.counter", 0xBA94, counter) &&
           nes_mod_set_function_hook_enabled("match.counter", 1);
}
