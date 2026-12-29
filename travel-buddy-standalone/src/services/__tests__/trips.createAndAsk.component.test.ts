/**
 * createTrip and requestTripAccess: what the app sends, and what it hears back.
 *
 * Creating a trip carries the key of the tap, so that a second try after a lost
 * answer is the same tap to the server. Asking to join tells apart a request that
 * is waiting, somebody who is on the trip already, and a refusal in words.
 */
// NOTE: intentional stub: the requests are the thing under test.
jest.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: true,
  authedClient: () => null,
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));
// NOTE: intentional stub: only the token is needed, and the real module reaches the native key store.
jest.mock('../apiToken.ts', () => ({ freshToken: async () => 'token' }));

import { createTrip, requestTripAccess } from '../trips.ts';

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, statusText: '', json: async () => body });
const fetched = jest.fn();
const before = global.fetch;
beforeEach(() => { fetched.mockReset(); global.fetch = fetched as never; });
afterAll(() => { global.fetch = before; });

it('creating a trip sends the key of the tap, and none when there is none', async () => {
  fetched.mockResolvedValue(answer(201, { id: 't1', title: 'Lisbon' }));
  await createTrip({ title: 'Lisbon', destinationCity: 'Lisbon' }, 'trip-create:one');
  await createTrip({ title: 'Lisbon', destinationCity: 'Lisbon' });
  const sent = fetched.mock.calls.map(([, init]) => init.headers['Idempotency-Key']);
  expect(sent).toEqual(['trip-create:one', undefined]);
});

it.each([
  ['a new request', 201, { requestId: 'r1', status: 'pending' }, { ok: true }],
  ['a request that waits already', 200, { requestId: 'r1', status: 'pending' }, { ok: true }],
  ['somebody who is on the trip', 200, { status: 'already_member', idempotent: true }, { ok: false, alreadyMember: true }],
  ['a refusal', 409, { error: 'invitation_pending', message: 'You already have an invitation to this trip. Accept it to join.' }, { ok: false, said: 'You already have an invitation to this trip. Accept it to join.' }],
  ['a failure without words', 502, null, { ok: false }],
])('asking to join, %s', async (_name, status, body, expected) => {
  fetched.mockResolvedValue(answer(status, body));
  expect(await requestTripAccess('t1')).toEqual(expected);
});

it('asking to join without a connection is not sent', async () => {
  fetched.mockRejectedValue(new TypeError('Network request failed'));
  expect(await requestTripAccess('t1')).toEqual({ ok: false });
});
