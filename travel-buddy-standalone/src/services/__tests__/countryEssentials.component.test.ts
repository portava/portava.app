/**
 * What the server answers about a country: something, that there is nothing, or no answer. Only the last is worth asking
 * again, and the emergency buttons of a Buddy session do (emergencyCall.ts). `fetch` is replaced, the service is the real one.
 */
// NOTE: intentional stub — the token is not under test.
jest.mock('../apiToken.ts', () => ({ freshToken: async () => 'synthetic' }));
jest.mock('../../lib/supabase.ts', () => ({ ...jest.requireActual('../../lib/supabase.ts'), isSupabaseConfigured: true }));

import { getCountryEssentials, readCountryEssentials } from '../countryEssentials.ts';

const VIETNAM = { code: 'VN', emergency: { police: '113' } };
const originalFetch = global.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
let asked: string[];
const answers = (status: number, body: unknown) => { global.fetch = (async (url: string) => { asked.push(url); return { ok: status < 400, status, json: async () => body }; }) as never; };
beforeEach(() => { asked = []; process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.example.test'; });
afterEach(() => { global.fetch = originalFetch; process.env.EXPO_PUBLIC_API_BASE_URL = base; });

it.each([
  ['the numbers', 200, { enabled: true, essentials: VIETNAM }, { essentials: VIETNAM }],
  ['nothing for this country', 200, { enabled: true, essentials: null }, { essentials: null }],
  ['no country it knows', 400, { error: 'invalid_payload' }, { essentials: null }],
  ['switched off, or it could not read whether it is', 200, { enabled: false, essentials: null }, null],
  ['an error', 500, {}, null],
  ['nobody is signed in', 401, {}, null],
])('%s', async (_what, status, body, read) => {
  answers(status, body);
  expect(await readCountryEssentials('Viet Nam')).toEqual(read);
  expect(await getCountryEssentials('Viet Nam')).toEqual(read?.essentials ?? null);
  expect(asked).toEqual(Array(2).fill('https://api.example.test/api/countries/Viet%20Nam/essentials'));
});

it('no network is no answer', async () => {
  global.fetch = (async () => { throw new TypeError('Network request failed'); }) as never;
  expect(await readCountryEssentials('Vietnam')).toBeNull();
  expect(await getCountryEssentials('Vietnam')).toBeNull();
});
