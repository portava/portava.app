import { neighborhoods, woodcuts } from './neighborhoods.ts';
import { lettering } from './lettering.ts';
import { circle, group, line, paper, path, type Print } from './print.ts';

export const lights = {
  original: 'Original', dawn: 'Sunrise', day: 'Daylight', sunset: 'Sunset', night: 'City lights',
};
export const activities = {
  none: 'None', cafe: 'Café', market: 'Market', beach: 'Beach', trail: 'Hike',
  dining: 'Local food', music: 'Live music', museum: 'Museum', boat: 'Boat',
  transit: 'Train', bike: 'Bike ride', camera: 'Photo walk', garden: 'Garden',
};

export const details = {
  season: {"spring":"Spring","summer":"Summer","autumn":"Autumn","winter":"Winter"},
  weather: {"sun":"Sunshine","rain":"Rain","snow":"Snow","fog":"Fog"},
  trip: {"solo":"Solo","couple":"Couple","family":"Family","friends":"Friends","business":"Business"},
  occasion: {"honeymoon":"Honeymoon","birthday":"Birthday","anniversary":"Anniversary","first":"First trip abroad"},
  culture: {"food":"Local food","ride":"Transport","festival":"Festival","buildings":"Architecture"},
  edition: {"first":"First visit","second":"Second visit","third":"Third visit","return":"Back again"},
} as const;
export type Detail = keyof typeof details;
type Extras = { [K in Detail]?: keyof typeof details[K] } & { inscription?: string; date?: string };
export const detailKeys = Object.keys(details) as Detail[];

export function cleanInscription(text: string) {
  return [...text.normalize('NFC').replace(/[^\p{L}\p{M}\p{N} .’'-]/gu,'').trim().replace(/\s+/g,' ')].slice(0,26).join('');
}
export function isPrintDate(value: string) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === value;
}
export function detailLabels(style: StampStyle) {
  return [...detailKeys.map(k => style[k] && (details[k] as Record<string,string>)[style[k]!]), style.inscription, style.date].filter(Boolean);
}

export interface StampStyle extends Extras {
  light: keyof typeof lights;
  activity: keyof typeof activities;
  district: string;
}
export const original: StampStyle = { light: 'original', activity: 'none', district: '' };

export function cleanDistrict(raw: string) {
  return [...raw.normalize('NFC').replace(/[^\p{L}\p{M}\p{N} .’'-]/gu, '').trim().replace(/\s+/g, ' ')].slice(0, 22).join('');
}

// Validate device data just like a fresh input. Never use a user-entered
// string as a path, colour, identifier or storage key.
export function readStyle(raw: string | null): StampStyle | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.district !== 'string' || !Object.keys(lights).includes(value.light)
      || !Object.keys(activities).includes(value.activity)) return null;
    return { district: cleanDistrict(value.district), light: value.light, activity: value.activity };
  } catch { return null; }
}

/** Reject malformed server data before it can become drawing instructions. */
export function stampFront(value: unknown): StampStyle | null {
  if (!value || typeof value !== 'object') return null;
  const { light, activity, district } = value as StampStyle;
  if (typeof light !== 'string' || !Object.prototype.hasOwnProperty.call(lights, light) ||
      typeof activity !== 'string' || !Object.prototype.hasOwnProperty.call(activities, activity) ||
      typeof district !== 'string' || district.length > 44 || cleanDistrict(district) !== district) return null;
  const v = value as StampStyle;
  const extra: Record<string, string> = {};
  for (const k of detailKeys) {
    if (v[k] === undefined) continue;
    if (typeof v[k] !== 'string' || !Object.prototype.hasOwnProperty.call(details[k], v[k]!)) return null;
    extra[k] = v[k]!;
  }
  if (v.inscription !== undefined) {
    if (typeof v.inscription !== 'string' || !v.inscription || cleanInscription(v.inscription) !== v.inscription) return null;
    extra.inscription = v.inscription;
  }
  if (v.date !== undefined) {
    if (typeof v.date !== 'string' || !isPrintDate(v.date)) return null;
    extra.date = v.date;
  }
  return { light, activity, district, ...extra };
}

export interface SavedFront {
  personalStyle: StampStyle | null;
  styleVersion: number;
}

export function savedFront(value: unknown): SavedFront | null {
  if (!value || typeof value !== 'object') return null;
  const { personalStyle, styleVersion } = value as SavedFront;
  const decoded = stampFront(personalStyle);
  if (!Number.isSafeInteger(styleVersion) || styleVersion < 0 || (styleVersion === 0 && personalStyle !== null)
    || (personalStyle !== null && !decoded)) return null;
  return { personalStyle: decoded, styleVersion };
}

export const lighting = {
  dawn: '3C3057 986483 FFDB94 F59A90 FFF1AC',
  day: '083957 208996 BBE4B7 5ACCE4 FFB939',
  sunset: '431F42 A83E4A FFBC66 F27156 FFDD58',
  night: '091536 405995 55B7CD 334E95 FFB444',
};

// Small engravings inside an enamel postmark. Separate from rarity and
// verification. Display them only alongside visible city artwork.
const marks: Record<Exclude<StampStyle['activity'], 'none'>, string> = {
  cafe: 'M-10 -3H6V2Q6 9 -2 9Q-10 9 -10 2ZM6 -2H9Q14 1 9 4H6M-11 11H10M-6 -7Q-8 -10 -6 -12M1 -7Q-1 -10 1 -12',
  market: 'M-12 -3L-9 -10H9L12 -3Q9 3 6 -3Q3 3 0 -3Q-3 3 -6 -3Q-9 3 -12 -3M-9 1V10H9V1M-3 9V3H3V9',
  beach: 'M-12 0Q-10 -15 3 -10Q11 -8 12 4ZM-4 0Q-4 -6 2 -10Q6 -6 5 2M0 2L-2 10M-11 11Q-2 8 10 11',
  trail: 'M-13 8L-3 -10L7 8ZM3 -1L7 -6L13 8H6M-8 -1L-4 -3L0 -1L2 -2',
  dining: 'M-12 0H12Q9 9 0 9Q-9 9 -12 0ZM-5 11H5M-2 -3L8 -12M4 -3L13 -10M-8 -4Q-11 -7 -8 -10',
  music: 'M-5 5V-8L9 -11V4M-5 -3L9 -6M-5 6a4 3 0 1 0 0 1ZM9 4a4 3 0 1 0 0 1Z',
  museum: 'M-12 -5L0 -12L12 -5ZM-9 -1V7M-3 -1V7M3 -1V7M9 -1V7M-12 10H12',
  boat: 'M-11 3L-1 -11V3ZM3 -7L11 3H3ZM-12 7H12L8 11H-7Z',
  transit: 'M-9 7V-7Q-9 -11 0 -11Q9 -11 9 -7V7ZM-9 0H9M-5 4H-4M4 4H5M-5 7L-9 12M5 7L9 12M0 -10V0',
  bike: 'M-4 5a5 5 0 1 0 0 .1M14 5a5 5 0 1 0 0 .1M-9 5L-4 -4H6L0 5H-9M-5 -8L0 5M9 5L5 -9H10M-8 -8H-3',
  camera: 'M-12 -6H-6L-4 -10H4L6 -6H12V10H-12ZM5 2a5 5 0 1 0 0 .1',
  garden: 'M0 12V-4M0 7Q-12 6 -12 -4Q-2 -5 0 7ZM0 4Q1 -7 12 -8Q12 3 0 4ZM0 -2Q-8 -7 0 -13Q7 -7 0 -2Z',
};

interface District {
  name: string;
  icon: string;
  subject: string;
}
function buildDistricts(): ReadonlyMap<string, readonly District[]> {
  const districts = new Map<string, District[]>();
  function district(city: string, name: string, subject: string, icon: string) {
    if (!districts.has(city)) districts.set(city, []);
    districts.get(city)!.push({ name, icon, subject });
  }
  district('Tokyo', 'Shibuya', 'Scramble Crossing', 'M-10 -8L10 8M-10 8L10 -8M-12 -3L-8 0M8 0L12 3M-4 -10L0 -7M0 7L4 10');
  district('Tokyo', 'Asakusa', 'temple lantern', 'M-4 -9H4M-4 9H4M0 -8C-11 -8 -11 8 0 8C11 8 11 -8 0 -8M-7 -3H7M-7 3H7M0 9V13');
  district('Tokyo', 'Shinjuku', 'twin towers', 'M-11 10V-10H-3V10M3 10V-10H11V10M-10 -4H-4M4 -4H10M-13 10H13');
  district('Tokyo', 'Shimokitazawa', 'vinyl record', 'M11 0a11 11 0 1 0 0 .1M3 0a3 3 0 1 0 0 .1M-7 0Q-6 -5 0 -7M7 0Q6 5 0 7');
  district('Manila', 'Binondo', 'arched gateway', 'M-11 11V-5H11V11M-6 11V1H6V11M-12 -5L0 -11L12 -5M-12 -1H12');
  district('New York', 'Manhattan', 'skyscraper', 'M-11 10H11M-7 10V-1H-4V-7H4V-1H7V10M0 -7V-13M0 -1V6');
  district('Cebu', 'Lahug', 'hills', 'M-13 6L-3 -9L4 1L8 -5L13 5M-11 10H11M-7 -3L-3 0L1 -3');
  district('Paris', 'Montmartre', 'Sacré-Cœur domes', 'M-12 9V2L-6 -3V-5Q0 -17 6 -5V-3L12 2V9ZM-6 -2H6M-2 9V4H2V9');
  district('New York', 'Brooklyn', 'bridge cables', 'M-12 4H12M-7 10V-9M7 10V-9M-12 2L-7 -9Q0 11 7 -9L12 2');
  district('Manila', 'Intramuros', 'walled gate', 'M-11 10V-9H-6V-4H-2V-9H2V-4H6V-9H11V10ZM-4 9V4Q0 -3 4 4V9');
  district('Cebu', 'Parian', 'heritage house', 'M-12 -3L0 -11L12 -3ZM-9 -2V9H9V-2M-5 0V4M0 0V4M5 0V4');
  district('London', 'Westminster', 'clock tower', 'M-6 11V-4L0 -12L6 -4V11ZM3 1a3 3 0 1 0 0 .1');
  district('Lisbon', 'Alfama', 'Portuguese guitar', 'M-3 -1Q-14 0 -10 9Q-1 14 3 4L11 -9L8 -12ZM-4 5L7 -7');
  district('San Francisco', 'Chinatown', 'Dragon Gate', 'M-12 -7L0 -10L12 -7L8 -3H-8ZM-8 -2V10M8 -2V10M-10 2H10');
  district('Kyoto', 'Gion', 'folding fan', 'M-12 -4Q0 -16 12 -4L0 10ZM0 9L-5 -8M0 9L5 -8');
  district('Sydney', 'Bondi', 'surf break', 'M-12 6Q-5 -14 9 -5Q0 -4 5 2Q8 6 12 6ZM-9 10H9');

  for (const [city, pairs] of Object.entries(neighborhoods)) {
    for (const [name, subject] of pairs) district(city, name, ...woodcuts[subject] as readonly [string, string]);
  }
  return districts;
}

const districts = buildDistricts();

export function nearby(city: string): readonly District[] {
  return districts.get(city) ?? [];
}

export function postmarks(p: Print, style: StampStyle, city: string, mini: boolean, detail: boolean, bottom: number) {
  const local = nearby(city).find(item => item.name.toUpperCase() === style.district.toUpperCase());
  const mark = (x: number, icon?: string) => {
    const scale = mini ? 1.16 : detail ? .83 : 1.02;
    const initials = style.district.split(/ +/).slice(0,2).map(word => [...word][0]).join('').toUpperCase();
    return group(x,bottom-24*scale,scale,scale,
      circle(paper,0,0,21) + circle(p.ink,0,0,19) + circle(p.gold,0,0,16.5) + (icon ? line(p.ink,2.2,icon)
        : group(-100,0,1,1,lettering(initials,0,24,17,p.ink))));
  };
  return (style.activity === 'none' ? '' : mark(mini ? 152 : detail ? 164 : 158,marks[style.activity]))
    + (style.district && detail ? mark(36, local?.icon) : '');
}
