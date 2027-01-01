/**
 * Photographs and airport codes for the cities the app offers by itself, and a few travel scenes for places that
 * belong to no city. Each photograph was looked at before it was listed: it shows the city it is filed under.
 * Free Unsplash photographs, like the sign-in backgrounds in constants/loginBackgrounds.ts.
 */
interface CityLook { iata: string; photo: string | null; /** What may follow the name after a comma: there is a Paris in Texas too. */ within: readonly string[] }

const CITIES: Record<string, CityLook> = {
  tokyo: { iata: 'TYO', photo: '1540959733332-eab4deabeeaf', within: ['japan', 'jp'] },
  paris: { iata: 'PAR', photo: '1502602898657-3e91760cbb34', within: ['france', 'fr', 'ile-de-france'] },
  'new york': { iata: 'NYC', photo: '1496442226666-8d4d0e62e6e9', within: ['ny', 'new york', 'usa', 'us', 'united states', 'united states of america'] },
  bangkok: { iata: 'BKK', photo: '1508009603885-50cf7c579365', within: ['thailand', 'th'] },
  london: { iata: 'LON', photo: '1513635269975-59663e0ac1ad', within: ['england', 'uk', 'gb', 'united kingdom', 'great britain'] },
  bali: { iata: 'DPS', photo: '1537996194471-e657df975ab4', within: ['indonesia', 'id'] },
  barcelona: { iata: 'BCN', photo: '1583422409516-2895a77efded', within: ['spain', 'es', 'catalonia'] },
  singapore: { iata: 'SIN', photo: '1525625293386-3f8f99389edd', within: ['singapore', 'sg'] },
  istanbul: { iata: 'IST', photo: '1524231757912-21f4fe3a7200', within: ['turkey', 'turkiye', 'tr'] },
  dubai: { iata: 'DXB', photo: '1512453979798-5ea266f8880c', within: ['united arab emirates', 'uae', 'ae'] },
  lisbon: { iata: 'LIS', photo: '1585208798174-6cedd86e019a', within: ['portugal', 'pt'] },
  'cape town': { iata: 'CPT', photo: '1580060839134-75a5edca2e99', within: ['south africa', 'za', 'western cape'] },
  'mexico city': { iata: 'MEX', photo: '1585464231875-d9ef1f5ad396', within: ['mexico', 'mx', 'cdmx'] },
  'ho chi minh city': { iata: 'SGN', photo: '1583417319070-4a69db38a482', within: ['vietnam', 'viet nam', 'vn'] },
  'cebu city': { iata: 'CEB', photo: null, within: ['philippines', 'ph', 'cebu', 'central visayas'] },
};

const SAME_CITY: Record<string, string> = {
  'new york city': 'new york', 'ciudad de mexico': 'mexico city',
  saigon: 'ho chi minh city', cebu: 'cebu city', denpasar: 'bali',
};

const SCENES = {
  wing: '1436491865332-7a61a109cc05',
  sunset: '1488085061387-422e29b40080',
  friends: '1529156069898-49953e39b3ac',
  crowd: '1533174072545-7a4b6ad7a6c3',
  nightlife: '1516450360452-9312f5e86fc7',
  dinner: '1414235077428-338989a2e8c0',
  coffee: '1495474472287-4d71bcdd2085',
  boat: '1476514525535-07fb3b4ae5f1',
  trail: '1501555088652-021faa106b9b',
  road: '1469854523086-cc02fe5d8800',
  coast: '1516483638261-f4dbaf036963',
  beach: '1507525428034-b723cf961d3e',
} as const;

export type SceneName = keyof typeof SCENES;

/** Lower case, and without accents: "México" and "Mexico" are one place. */
const plain = (words: string) => words.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

function look(city: string | null | undefined): CityLook | null {
  const [name, ...region] = (city ?? '').split(',').map(plain).filter(Boolean);
  const key = name && Object.hasOwn(SAME_CITY, name) ? SAME_CITY[name] : name;
  if (!key || !Object.hasOwn(CITIES, key)) return null;
  const known = CITIES[key];
  return region.every(part => known.within.includes(part)) ? known : null;
}

const address = (id: string, width: number, height: number) =>
  `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${Math.round(width)}&h=${Math.round(height)}&q=72`;

/** Null for a city without a photograph of its own: never a picture of somewhere else under its name. */
export function cityPhotoUri(city: string | null | undefined, width = 900, height = 1200): string | null {
  const photo = look(city)?.photo;
  return photo ? address(photo, width, height) : null;
}

export function scenePhotoUri(scene: SceneName, width = 900, height = 1200): string {
  return address(SCENES[scene], width, height);
}

/** The code printed large on a ticket: the city's own, or the first three letters of its name. */
export function cityCode(city: string | null | undefined): string {
  const known = look(city);
  if (known) return known.iata;
  const name = (city ?? '').split(',')[0].trim();
  // A name in another script has no Latin letters to take, and a ticket with an empty code looks broken.
  return name.normalize('NFD').replace(/[^a-z]/gi, '').slice(0, 3).toUpperCase() || [...name].slice(0, 3).join('');
}
