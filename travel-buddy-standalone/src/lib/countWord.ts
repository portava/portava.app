import { tr, type MessageKey } from '../i18n/index.ts';

const KEYS = {
  Trips: 'profile.statTripsWord', Followers: 'profile.statFollowers', Countries: 'profile.statCountries', Cities: 'profile.statCities', Stamps: 'profile.statStampsWord', Postcards: 'profile.statPostcards',
} as const satisfies Record<string, MessageKey>; const WORDS: Partial<Record<string, (typeof KEYS)[keyof typeof KEYS]>> = KEYS;

/** The word under a number: "1 Country", "2 Countries". `id` says what is counted; `label` stands under everything else, such as "Following" or a number like "1.2K". */
export const countWord = (n: number | string, id: string, label: string): string => { const key = WORDS[id]; return key && Number.isFinite(Number(n)) ? tr(key, { count: Number(n) }) : label; };
