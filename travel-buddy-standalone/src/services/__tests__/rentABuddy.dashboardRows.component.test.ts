/**
 * The Buddy dashboard answers its packages and add-ons as rows of the table (price_usd). Read as they came, a card said
 * "$NaN" and the price field "undefined". Only `fetch` is a stand-in.
 */
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: async () => 'token' }));
import { createAddon, createPackage, getDashboardAddons, getDashboardPackages } from '../rentABuddy.ts';

const real = { fetch: global.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };
let answer: object;
beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  global.fetch = (async () => new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
});
afterAll(() => { global.fetch = real.fetch; if (real.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = real.base; });

const addon = { id: 'a1', buddy_id: 'b', title: 'Pickup', description: null, price_usd: 12.5, is_active: true, created_at: 'then' };
const pkg = { id: 'p1', buddy_id: 'b', title: 'Night market', category: 'food', duration_h: 2.5, price_usd: '60.00', max_group: 4, is_active: false, stops: ['Han market'], meetup_rules: 'Gate 3' };
const asAddon = { id: 'a1', buddyId: 'b', title: 'Pickup', description: null, priceUsd: 12.5, isActive: true, createdAt: 'then' };
const asPackage = { id: 'p1', buddyId: 'b', title: 'Night market', category: 'food', durationH: 2.5, priceUsd: 60, maxGroup: 4, isActive: false, stops: ['Han market'], meetupRules: 'Gate 3' };

it('gives the screens the names they know, for a list and for what was just created', async () => {
  answer = { addons: [addon] };
  expect(await getDashboardAddons()).toEqual({ ok: true, data: { addons: [asAddon] } });
  answer = { packages: [pkg] };
  expect(await getDashboardPackages()).toEqual({ ok: true, data: { packages: [asPackage] } });
  answer = { addon };
  expect(await createAddon({ title: 'Pickup', description: null, priceUsd: 12.5 })).toEqual({ ok: true, data: { addon: asAddon } });
  answer = { pkg };
  expect(await createPackage({} as never)).toEqual({ ok: true, data: { pkg: asPackage } });
});

it('leaves an answer alone that has the right names, or nothing in it', async () => {
  answer = { addons: [asAddon] };
  expect(await getDashboardAddons()).toEqual({ ok: true, data: { addons: [asAddon] } });
  answer = { pkg: null };
  expect(await createPackage({} as never)).toEqual({ ok: true, data: { pkg: null } });
});
