/* match.js - what a room chooses for its match (contract section 6), in the game's own order: the five schools of its
 * team menu and the six grounds of its pitch-select screen. Every name the launcher shows comes from here.
 * The same school may play itself: the Away side then wears its second kit. */
window.NSR_MATCH = {
  TEAMS: [
    { jp: '熱血高校', name: 'Nekketsu', guardian: 'Sun Dragon' },
    { jp: '七福学園高校', name: 'Shichifuku', guardian: 'Jade Lion' },
    { jp: '死愚魔高校', name: 'Shiguma', guardian: 'Thunder Oni' },
    { jp: '一本釣水産高校', name: 'Ipponzuri', guardian: 'Tidal Shark' },
    { jp: '服部学園', name: 'Hattori', guardian: 'Shadow Fox' },
  ],
  /* In the pitch-select screen's cursor order; pixel.js draws a swatch for each, in the same order. */
  GROUNDS: [
    { jp: 'しば', name: 'Grass' },
    { jp: 'つち', name: 'Dirt' },
    { jp: 'すな', name: 'Sand' },
    { jp: 'つまずきいし', name: 'Rocky' },
    { jp: 'コンクリート', name: 'Concrete' },
    { jp: 'こおり', name: 'Ice' },
  ],
};
