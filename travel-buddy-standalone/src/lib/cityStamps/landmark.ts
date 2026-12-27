import { group, line, paper, path, Print, randomSeries, repeat } from './print.ts';

// Sixteen ink sets. The silhouette, negative space and spot colour are
// separate plates so the same landmark can also be printed at another hour.
const inks = {
  reef: '073B49 118F90 97E5C5 57C5CD FFB742', copper: '522535 A74C43 F9AB69 F77A54 FFDD6C',
  jade: '103934 338074 CED785 78CDB9 FFA03D', ember: '472039 B74340 FFBE5F F68952 FFE177',
  ice: '0A314F 347F9A A3E3DE 69B4D2 FFB63E', dusk: '272553 655187 F39086 C46E9C FFC34E',
  rose: '482443 9C4064 FEA181 F67F87 FFCE59', gold: '4E2D2C B25131 FDD176 F49A40 FFED97',
  coral: '183850 387887 FFC393 F58E61 FF5341', azure: '102F58 176FA6 83D7DE 249BD5 FFBE3C',
  berry: '381F42 954673 FDAC9E E28587 F85146', violet: '262149 63549C F99A89 7962B0 FFAC26',
  plum: '2F2549 74456D FFBC81 E88169 FFE292', lake: '082F4B 26668B 71DFB2 348DAD FFBE61',
  lime: '173B34 4D884E E6DF71 B4CD71 FD8A3B', night: '101E41 3D5093 64B6CB 293B7A FFB742',
};
type Setting = 'reef' | 'port' | 'river' | 'city' | 'avenue' | 'gardens' | 'valley'
  | 'alpine' | 'desert' | 'piazza' | 'field' | 'lake' | 'cliff' | 'island';

export type Landmark = readonly [city: string, country: string, ...Drawing];
export type Drawing = [
  subject: string, setting: Setting, palette: keyof typeof inks,
  silhouette: string, paperCut?: string, accent?: string, highlights?: string, keyline?: string,
];

// Each local drawing has a 100 × 80 artboard, with its feet on the lower
// edge. The setting extends past both sides, including in square thumbnails.
export function landmark([city, country, subject, setting, palette, ink, cut, color, trim, keyline]: Landmark) {
  return {
    city, country, subject, colors: inks[palette], aliases: [] as string[],
    draw(p: Print) {
      const rnd = randomSeries(p.seed);
      const east = rnd(2) === 1;
      const x = east ? 107 + rnd(35) : 29 + rnd(30);
      const sky = p.skyAt(x, 25 + rnd(20), 23 + rnd(16),
        palette === 'night' ? 'moon' : (['sun', 'rays', 'haze', 'sun'] as const)[rnd(4)]);
      const water = ['port', 'river', 'lake', 'reef', 'island'].includes(setting);
      const floor = water ? 83 + rnd(7) : 90 + rnd(11);
      const horizon = floor - 2;
      const hill = path(p.mid, `M0 ${45+rnd(24)}Q32 45 80 75Q128 43 168 ${40+rnd(32)}V116H0Z`);
      const buildings = () => p.skyline(floor, p.mid, 25 + rnd(23));
      const birds = p.birds(east ? 11 : 128, 17 + rnd(15));
      const ridge = 33 + rnd(99);
      let back = '', front = '';
      const swash = path(p.ink, `M0 ${floor-2}Q85 ${floor+4} 168 ${floor-3}V116H0Z`);
      const avenue = (start: number) => path(p.light, `M${start} ${floor}L${start+6} ${floor}L126 116H36Z`)
        + path(p.mid, `M${start+4} ${floor}L101 116H76Z`);
      const palm = () => east ? p.palm(-8,114,.72) : p.palm(176,114,-.72);
      const trees = (y: number) => repeat(12,i => {
        const n = i < 6 ? i * 7 : 168 - (i - 6) * 7;
        const h = 8 + rnd(18);
        return path(p.ink,`M${n-7} ${y}l7 -${h} 7 ${h}Z`);
      });
      switch (setting) {
        case 'reef':
        case 'island':
          back = hill + p.sea(horizon, x) + birds;
          front = path(p.ink,`M17 ${floor+1}L40 ${floor-3}H128L151 ${floor+1}Z`)
            + palm() + p.sail(east ? 125 : 20,103,.58)
            + (setting === 'reef' ? path(p.ink,'M0 98Q61 123 168 103V116H0Z') : '');
          break;
        case 'river':
        case 'port':
        case 'lake':
          back = (setting === 'lake' ? hill : buildings()) + birds + p.sea(horizon, x);
          front = path(p.ink,`M0 ${floor-2}H168V${floor+2}H0Z`)
            + (setting === 'port' ? p.sail(east ? 33 : 100,104,.85)
              : setting === 'river' ? path(p.ink,'M49 101L96 101L89 106H57ZM62 100L67 96H81L84 100Z') + line(paper,1,'M49 101H96') : trees(116));
          break;
        case 'alpine':
        case 'valley':
          back = path(p.mid,`M0 59L23 41L38 60L${ridge} 13L${ridge+44} 60L146 38L168 59V116H0Z`)
            + (setting === 'alpine' ? group(ridge,13,1,1,path(paper, 'M-22 23L0 0L23 25L10 18L12 24L-3 12L-8 18L-10 14Z')) : '')
            + p.skyline(floor, p.mid, 13) + birds;
          front = swash + trees(floor) + line(p.light,1.4,`M31 ${floor}H137`) + path(p.mid,'M0 105Q54 98 94 106T168 105V116H0Z')
            + path(p.ink,'M0 104Q60 123 168 104V116H0Z');
          break;
        case 'gardens':
        case 'field':
          back = hill + birds + (setting === 'gardens' ? p.skyline(floor, p.mid, 20) : '');
          front = swash + (setting === 'gardens' ? avenue(81) + palm() :
            repeat(4,i => path([p.mid,p.light,p.mid,p.ink][i],`M0 ${96+i*6}Q46 ${84+i*8} 93 ${99+i*5}T168 ${92+i*6}V116H0Z`)));
          break;
        case 'cliff':
          back = p.sea(70,x) + birds;
          front = path(p.ink, `M0 ${floor+14}L30 ${floor-2}H141L168 ${floor+10}V116H0Z`)
            + path(p.mid,'M15 116L38 99L35 108L73 98L45 116ZM108 116L112 101L127 116Z');
          break;
        case 'desert':
          back = hill + birds;
          front = swash + path(p.mid, 'M0 93Q63 126 168 95V116H0Z')
            + path(p.gold,'M41 116Q103 111 168 97V102Z');
          break;
        case 'piazza':
          back = buildings() + birds;
          front = swash + line(p.light,1.5,repeat(7,i=>`M${28+18*i} ${floor+3}L${-43+42*i} 116`))
            + line(p.light,1,'M0 110H168');
          break;
        case 'city':
        case 'avenue':
          back = buildings() + birds;
          front = swash + (setting === 'avenue' ? avenue(64+rnd(30)) : line(p.mid, 3, 'M0 105H168M0 113H168')
            + line(p.gold, 1.7, 'M0 102H54M99 110H168M28 110H65'));
      }
      const height = Math.min(floor - 7, 71 + rnd(21));
      const width = 100 + rnd(31);
      const center = 84 + (east ? -1 : 1) * rnd(12);
      const art = path(p.ink, ink) + (cut ? path(paper,cut) : '') + (color ? path(p.gold,color) : '')
        + (trim ? line(p.light,1.65,trim) : '') + (keyline ? path(p.ink,keyline) : '');
      return sky + back + group(center-width/2,floor-height,width/100,height/80,art) + front;
    },
  };
}
