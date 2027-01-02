import type { PassportStamp } from '../../types/models.ts';
import { LATIN_LETTER_FOLD, stripCombiningMarks } from '../latinLetterFold.ts';
import { COUNTRY_DICTIONARY } from '../../platform/input-assistance/data/countries.ts';
import { CITY_ALIASES } from '../cityCentroids.ts';
import { landmark } from './landmark.ts';
import { landmarks } from './atlas.ts';
import { hash, Print } from './print.ts';
import * as asia from './asia.ts';
import * as europe from './europe.ts';
import * as world from './world.ts';

interface Scene {
  subject?: string;
  draw: (p: Print) => string;
  city: string;
  country: string;
  colors: string;
  aliases: string[];
}

function scene(draw: Scene['draw'], city: string, country: string, colors: string, ...aliases: string[]): Scene {
  return { draw, city, country, colors, aliases };
}

export const scenes: Scene[] = [
  scene(asia.cebu, 'Cebu', 'PH', '064452 079EA0 90E3CF 29BCCD FFB836', 'Cebu City', 'Sugbo'),
  scene(asia.manila, 'Manila', 'PH', '153E37 348975 F9CE80 E9834B FCB337', 'Metro Manila', 'Maynila'),
  scene(asia.davao, 'Davao', 'PH', '173F35 54914B E0D961 79C4AE FFA22E', 'Davao City'),
  scene(asia.tokyo, 'Tokyo', 'JP', '24284A 66659B FFC8A5 FBE3C9 F54B42', 'Tōkyō', '東京', '東京都'),
  scene(asia.bangkok, 'Bangkok', 'TH', '48203C AC4543 FFBB45 E65A43 FFD35B', 'BKK', 'กรุงเทพมหานคร'),
  scene(asia.bali, 'Bali', 'ID', '143E37 2E987F 97CD8B F7BE6B FF7944'),
  scene(asia.singapore, 'Singapore', 'SG', '122449 416DB8 56CEC5 243765 FFAA53', '新加坡'),
  scene(asia.seoul, 'Seoul', 'KR', '112F47 668FA1 F1BD92 E68E88 E54030', '서울', '서울특별시'),
  scene(asia.saigon, 'Ho Chi Minh City', 'VN', '3C2440 B94643 F5A854 F98462 FFDC80', 'Saigon', 'HCMC', 'Ho Chi Minh', 'Sài Gòn'),
  scene(asia.taipei, 'Taipei', 'TW', '193D42 387878 9ED0A0 E6BA88 F46E48', 'Taipei City', '台北', '臺北市'),
  scene(asia.kualaLumpur, 'Kuala Lumpur', 'MY', '132745 215582 24A6AA 202B64 F4B958', 'KL'),
  scene(asia.kyoto, 'Kyoto', 'JP', '183832 497660 C4CA8E EDBE85 EF4728', '京都', '京都市'),
  scene(asia.daNang, 'Da Nang', 'VN', '22244F 594496 D5868C 6549A0 FFB625', 'Danang'),
  scene(asia.hongKong, 'Hong Kong', 'HK', '122747 405489 59C5C0 284169 F64531', '香港', 'Hong Kong SAR'),
  scene(asia.osaka, 'Osaka', 'JP', '0E4849 6AA096 F69191 F8E2BD EF8A2F', '大阪', '大阪市'),
  scene(asia.shanghai, 'Shanghai', 'CN', '292250 755497 F99894 CB7EAA FFAD34', '上海', '上海市'),
  scene(europe.paris, 'Paris', 'FR', '2C2346 925078 F9AD84 F2888D FFDA8C'),
  scene(europe.london, 'London', 'GB', '123349 387791 9BD2CE 48A1AB FFB741'),
  scene(europe.barcelona, 'Barcelona', 'ES', '5A2624 C05630 F4A235 F57647 FFE092'),
  scene(europe.lisbon, 'Lisbon', 'PT', '163957 267C9C 8DCDD8 43B9CD F6AE23', 'Lisboa'),
  scene(europe.istanbul, 'Istanbul', 'TR', '212953 554386 EA906D 51377B FFAE34', 'İstanbul'),
  scene(europe.rome, 'Rome', 'IT', '60282D BE4831 EFA362 F79162 FFCC6D', 'Roma'),
  scene(europe.amsterdam, 'Amsterdam', 'NL', '213449 C45135 82B5BF 4590A4 F8AC46'),
  scene(europe.reykjavik, 'Reykjavík', 'IS', '11213A 2C6991 5BC9C5 1B3459 94E88D'),
  scene(europe.venice, 'Venice', 'IT', '322348 735287 E99B85 DB7C71 FFDE83', 'Venezia'),
  scene(world.dubai, 'Dubai', 'AE', '2A2440 9B5364 FFBE64 DC7155 FFE19A', 'دبي'),
  scene(world.newYork, 'New York', 'US', '112946 42658A 94B9C4 6A9BB5 FFAD36', 'New York City', 'NYC'),
  scene(world.boston, 'Boston', 'US', '1C354C 975043 F7BD84 619AAB F5A14D'),
  scene(world.toronto, 'Toronto', 'CA', '252343 70548F F19E7D E06670 FFCE79'),
  scene(world.sanFrancisco, 'San Francisco', 'US', '133651 377E8B F4B48C 72C6C2 FF4B2B', 'SF'),
  scene(world.losAngeles, 'Los Angeles', 'US', '35204F 76509B FE846B BE5A95 FFC151'),
  scene(world.mexicoCity, 'Mexico City', 'MX', '382246 755394 F48A65 D24B6A FFC54D', 'CDMX', 'Ciudad de México'),
  scene(world.rio, 'Rio de Janeiro', 'BR', '094B48 239585 9ADABC 3DBFC2 FFD03E', 'Rio'),
  scene(world.sydney, 'Sydney', 'AU', '062F54 006F9B 66CAE0 19A8CC FFAD36'),
  scene(world.cairo, 'Cairo', 'EG', '3E2832 AF4F32 EDA449 DE7642 FFD36F', 'القاهرة'),
  scene(world.vancouver, 'Vancouver', 'CA', '103952 3C8394 93E4CC 6EB7BE FFAD4B'),
  scene(world.chicago, 'Chicago', 'US', '1A2642 435497 A490C4 37326B FFC053'),
  scene(world.berlin, 'Berlin', 'DE', '342942 865072 EAA188 EA7158 FFCB64'),
  scene(world.mumbai, 'Mumbai', 'IN', '4E2732 B84730 F5AB4D FF774A FFE379', 'Bombay'),
  scene(world.seattle, 'Seattle', 'US', '103C42 357E82 81C4B0 47999F FF8C4D'),
  ...landmarks.map(landmark),
];

export function normalizeName(name: string) {
  return stripCombiningMarks(name.normalize('NFD'))
    .replace(/[^\x00-\x7f]/gu, c => LATIN_LETTER_FOLD[c] ?? c)
    .trim().replace(/\s+/g, ' ').toUpperCase();
}

function buildCityIndex() {
  const countries = new Map<string,string>();
  const countryCodes = new Map<string,string>();
  for (const { code, label, aliases } of COUNTRY_DICTIONARY) {
    if (!code) continue;
    countries.set(code,label);
    for (const alias of [label, ...aliases ?? []]) countryCodes.set(normalizeName(alias), code);
  }

  const byName = new Map<string, Scene>();
  for (const entry of scenes) {
    for (const name of [entry.city, ...entry.aliases]) byName.set(normalizeName(name), entry);
  }
  for (const [alias, city] of Object.entries({
    ...CITY_ALIASES, Xian: "Xi'an", Bangalore: 'Bengaluru', Calcutta: 'Kolkata', 'Nur-Sultan': 'Astana',
    Nursultan: 'Astana', Odessa: 'Odesa', Goteborg: 'Gothenburg', 'Washington D.C.': 'Washington DC',
    Cologne: 'Köln', Munchen: 'Munich', 'Quezon': 'Quezon City', Madras: 'Chennai',
  })) {
    const entry = byName.get(normalizeName(city));
    if (entry) byName.set(normalizeName(alias), entry);
  }
  for (const [alias, code] of Object.entries({
    USA: 'US', 'UNITED STATES OF AMERICA': 'US', UK: 'GB', ENGLAND: 'GB', UAE: 'AE', TURKIYE: 'TR',
    'REPUBLIC OF KOREA': 'KR', 'KOREA, REPUBLIC OF': 'KR', 'VIET NAM': 'VN', 'HONG KONG SAR': 'HK',
  })) countryCodes.set(alias, code);
  return { countries, countryCodes, byName };
}

const { countries, countryCodes, byName } = buildCityIndex();

export interface CityDesign {
  city: string;
  country: string;
  scene?: Scene;
  seed: number;
}

/** Never deduce a withheld location from a display name. Only the old
 * city fixtures which predate the city field use their exact label. */
export function cityDesign(stamp: PassportStamp): CityDesign | null {
  if (stamp.locked || !(stamp.kind === 'city' || (stamp.kind === 'plan' && stamp.verification === 'verified'))) return null;
  const legacy = stamp.city === undefined && stamp.kind === 'city';
  const raw = (legacy ? stamp.label : stamp.city)?.trim();
  if (!raw) return null;
  const key = normalizeName(raw);
  const entry = byName.get(key);
  if (legacy && !entry) return null;
  const country = stamp.country?.trim() || (legacy ? stamp.sublabel?.match(/^([A-Z]{2})\b/)?.[1] : '') || '';
  const normalized = normalizeName(country);
  const code = countryCodes.get(normalized) ?? normalized;
  const match = entry && (!code || code === entry.country || (entry.country === 'HK' && code === 'CN') || (entry.country === 'PR' && code === 'US')) ? entry : undefined;
  const city = match?.city ?? raw;
  return {
    city, scene: match,
    country: code === 'XX' ? '' : countries.get(code) ?? country,
    seed: hash(normalizeName(city) + '|' + (match?.country ?? code)),
  };
}
