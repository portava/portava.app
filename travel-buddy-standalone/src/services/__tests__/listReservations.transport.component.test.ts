// NOTE: native SDK/session boundary only; request and decoder run for real.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true }));
jest.mock('../messagingOwnerRequest.ts', () => ({
  captureMessagingOwnerRequest: () => ({ ownerId: 'owner', sessionId: 'session', isCurrent: () => true }),
  messagingOwnerToken: async () => 'token',
}));
import { dismissReservation, listReservations } from '../tripIntel.ts';

const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; });
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

it.each([['more'], ['unchecked'], [undefined]])('keeps what the server says of the reservations it left out (%s)', async (notShown) => {
  const row = { id: 'r1', type: 'stay', title: 'Hotel', confirmation_ref: 'CODE77', status: 'confirmed' };
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ reservations: [row], notShown }) } as Response));
  const found = await listReservations('trip-1');
  expect(found?.map((r) => [r.title, r.confirmationRef])).toEqual([['Hotel', 'CODE77']]);
  expect(found?.notShown).toBe(notShown ?? null);
});

it.each([
  [200, {}, true],
  [409, { error: 'conflict', message: 'This booking was changed meanwhile, so it was not dismissed. Look at it again before you decide.' }, 'This booking was changed meanwhile, so it was not dismissed. Look at it again before you decide.'],
  [500, { error: 'db_error', message: 'A database error occurred. Please try again.' }, false],
])('a dismissal answered with %s', async (status, body, said) => {
  globalThis.fetch = jest.fn(async () => ({ ok: status === 200, status, json: async () => body } as Response));
  expect(await dismissReservation('trip-1', 'r1')).toBe(said);
});
