// NOTE: native SDK/session boundary only; request and decoder run for real.
jest.mock('../../../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: {} }));
jest.mock('../../../../services/apiToken.ts', () => ({ freshToken: async () => 'token' }));
import { fetchTripPlan } from '../tripPlan.ts';

const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; });
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

const answer = (body: Record<string, unknown>) => {
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [], canEdit: true, ...body }) } as Response));
  return fetchTripPlan('trip-1');
};

it('gives the form the zones of the trip, by which it says in which one an hour is read', async () => {
  const tripZones = { base: 'Asia/Bangkok', stages: [{ zone: 'Asia/Tokyo', from: 1, to: 2 }] };
  expect(await answer({ tripZones })).toEqual({ items: [], canEdit: true, tripZones });
});

it('tells zones that the server could not read from those that an older server does not send', async () => {
  expect((await answer({ tripZones: null })).tripZones).toBeNull();
  expect((await answer({})).tripZones).toBeUndefined();
});
