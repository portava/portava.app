// Coordinates are in the 168 x 116 picture window of the postage stamp.
// The drawing functions only accept our own paths and ink values. No place
// names, API strings, image links or IDs are interpolated into drawing paths.
import type { StampStyle } from './personal.ts';

export const paper = '#FFF4D7';
export function path(fill: string, d: string, opacity = 1) {
  return `<path fill="${fill}" d="${d}"${opacity < 1 ? ` opacity="${opacity}"` : ''}/>`;
}
export function line(color: string, width: number, d: string, opacity = 1) {
  return `<path fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round" d="${d}" opacity="${opacity}"/>`;
}
export function circle(fill: string, x: number, y: number, r: number, opacity = 1) {
  return `<circle fill="${fill}" cx="${x}" cy="${y}" r="${r}" opacity="${opacity}"/>`;
}
export function repeat(n: number, fn: (i: number) => string) {
  return Array.from({ length: n }, (_, i) => fn(i)).join('');
}
export function group(x: number, y: number, scaleX: number, scaleY: number, body: string) {
  return `<g transform="translate(${x} ${y}) scale(${scaleX} ${scaleY})">${body}</g>`;
}

export function hash(s: string) {
  let n = 2166136261;
  for (let i = 0; i < s.length; i++) n = Math.imul(n ^ s.charCodeAt(i), 16777619);
  return n >>> 0;
}

export function randomSeries(seed: number) {
  let n = seed;
  return (range: number) => {
    n = (Math.imul(1664525, n) + 1013904223) >>> 0;
    return Math.floor((n / 4294967296) * range);
  };
}

// An ink set runs from the darkest letterpress ink, through the middle
// distance and horizon, to the sky and the warmest spot color.
export class Print {
  readonly ink: string;
  readonly mid: string;
  readonly light: string;
  readonly sky: string;
  readonly gold: string;
  constructor(colors: string, readonly seed: number, private readonly lightSetting: StampStyle['light'] = 'original') {
    [this.ink, this.mid, this.light, this.sky, this.gold] = colors.split(' ').map(c => '#' + c);
  }

  skyline(y: number, color = this.mid, h = 25, seed = this.seed) {
    const rnd = randomSeries(seed);
    let x = 0, d = `M0 ${y}`;
    while (x < 168) {
      const w = 4 + rnd(12);
      const top = y - 4 - rnd(h);
      d += `V${top}h${w * .25}v-${rnd(6)}h${w * .5}V${top}h${w * .25}`;
      x += w;
    }
    return path(color, d + `V${y}Z`);
  }

  skyAt(x: number, y: number, radius: number, mode: 'sun' | 'moon' | 'rays' | 'haze' = 'sun') {
    const rnd = randomSeries(this.seed);
    // Keep the landmark fixed as the sun, moon and sky change.
    if (this.lightSetting === 'night') {
      mode = 'moon';
      y = Math.min(y, 30);
      radius = Math.min(radius, 19);
    } else if (this.lightSetting === 'dawn') {
      mode = 'haze';
      y = 56;
    } else if (this.lightSetting === 'sunset') {
      mode = 'rays';
      y = 47;
      radius = Math.max(radius, 31);
    } else if (this.lightSetting === 'day') {
      mode = 'sun';
      y = 24;
    }
    const night = mode === 'moon';
    const rays = mode === 'rays' ? path(paper, repeat(15, i => {
      const a = i * Math.PI / 7.5;
      const end = (n: number) => `${Math.round(x + 230 * Math.cos(n))} ${Math.round(y + 230 * Math.sin(n))}`;
      return `M${x} ${y}L${end(a)}L${end(a + .18)}Z`;
    }), .21) : '';
    const dots = night ? path(paper, repeat(21, () => `M${rnd(166)} ${rnd(56)}l1 1-1 1-1-1Z`), .86) : '';
    const atmosphere = path(this.sky, 'M0 0H168V116H0Z')
      + path(this.light, 'M0 32H168V116H0ZM0 25H168V28H0Z', .24)
      + path(this.light, 'M0 51H168V116H0ZM0 44H168V47H0Z', .52)
      + path(this.light, 'M0 67H168V116H0Z');
    return atmosphere + rays + dots + circle(paper, x, y, radius + 4, .25)
      + circle(night ? paper : this.gold, x, y, radius)
      + (night ? '' : path(paper, 'M0 35H18Q20 30 24 31Q32 20 40 32Q47 32 49 35H68V37H0ZM168 48H152Q148 43 142 44Q133 30 123 45Q117 44 115 48H102V50H168Z', .76))
      + (mode === 'haze' ? path(this.sky, 'M0 29H168V31H0ZM0 40H168V43H0ZM0 52H168V56H0Z', .65) : '');
  }

  sea(y: number, x: number, color = this.mid) {
    const rnd = randomSeries(this.seed);
    return path(color, `M0 ${y}H168V116H0Z`)
      + line(paper, 1.1, repeat(19, () => `M${rnd(166)} ${y + rnd(116 - y)}h${rnd(14) + 3}`), .52)
      + line(this.gold, 1.9, repeat(7, i => `M${x - rnd(20)} ${y + 2 + i * 3}h${rnd(18) + 6}`))
      + path(this.ink, 'M0 111Q29 107 57 114L168 108V116H0Z', .7);
  }

  birds(x: number, y: number) {
    return group(x, y, 1, 1, line(this.ink, 1.6, 'M0 0Q4 0 6 4Q8 0 14 -1M16 -6Q19 -6 20 -4Q22 -7 25 -7'));
  }

  palm(x: number, y: number, scale: number) {
    return group(x, y, scale, Math.abs(scale), path(this.ink,
      'M0 0Q9 -34 26 -63Q12 -55 0 -39Q0 -56 17 -63Q7 -63 -5 -57Q3 -72 22 -68Q13 -80 4 -83Q24 -85 28 -68Q42 -85 57 -77Q41 -75 35 -67Q55 -71 63 -58Q47 -62 36 -61Q55 -53 50 -37Q43 -51 33 -56Q43 -45 33 -34Q35 -51 28 -58Q13 -22 11 0Z'));
  }

  windows(x: number, y: number, cols: number, rows: number, color = this.light, dx = 5, dy = 6) {
    return path(color, repeat(rows, j => repeat(cols, i => `M${x + i * dx} ${y + j * dy}h2v3h-2Z`)));
  }

  sail(x: number, y: number, scale: number) {
    return group(x, y, scale, scale, path(paper, 'M0 0H13V-24ZM16 -18V0H27Z')
      + path(this.ink, 'M-4 2H31L25 7H1ZM13 2V-26H15V2Z'));
  }
}
