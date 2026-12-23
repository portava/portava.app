/**
 * createMeetup: what is known after an answer, and one id for one attempt.
 *
 * A gateway's 504 was told as "was not created" although the meetup may exist,
 * and the next try made a second one.
 */
// NOTE: the real module builds the Supabase client; whether it is configured is all this service asks.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: true }));
// NOTE: the real module reads the login; the service needs only a token.
jest.mock('../apiToken.ts', () => ({ freshToken: jest.fn(async () => 'token') }));

import { NO_ANSWER, createMeetup, getMeetup } from '../meetups.ts';

const savedFetch = globalThis.fetch;
const savedBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const request = jest.fn();
let title = 0;
/** Each test asks for a meetup of its own: the attempts outlive a test, as they outlive a sheet. */
const dinner = () => ({ title: `Dinner ${++title}`, visibility: 'friends' as const });
const answer = (status: number, body: unknown) => request.mockResolvedValueOnce({ ok: status < 300, status, json: async () => body });
const ids = () => request.mock.calls.map(([, init]) => JSON.parse(init.body).clientId);

beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; globalThis.fetch = request as never; });
afterEach(() => { request.mockReset(); jest.restoreAllMocks(); });
afterAll(() => {
  globalThis.fetch = savedFetch;
  if (savedBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = savedBase;
});

it.each([
  [408, {}], [500, { error: 'db_error', message: 'A database error occurred. Please try again.' }], [502, {}], [504, { message: 'Gateway timeout' }],
])('%s: nothing says whether it was created', async (status, body) => {
  answer(status, body);
  expect(await createMeetup(dinner())).toMatchObject({ ok: false, reason: NO_ANSWER });
});

it.each([
  [503, { error: 'degraded_unavailable', message: 'We could not check this circle right now' }],
  [403, { error: 'not_member', message: 'Must be accepted trip member', reason: 'left' }],
  [400, { error: 'invalid_payload', message: 'Invalid body' }],
])('%s with a decision: a refusal, in the words of the server', async (status, body) => {
  answer(status, body);
  const res = await createMeetup(dinner());
  expect(res).toMatchObject({ ok: false, message: body.message });
  expect(res.reason).toBe((body as { reason?: string }).reason);
});

it('the same meetup asked for again goes under the same id until it was made; then, and for another one, under a new id', async () => {
  const meetup = dinner();
  answer(504, {}); await createMeetup(meetup);
  request.mockRejectedValueOnce(new Error('offline')); await createMeetup({ ...meetup });
  answer(503, { error: 'degraded_unavailable' }); await createMeetup(meetup); // says nothing about the first two
  answer(200, { id: 'm1', status: 'active', replayed: true });
  expect((await createMeetup(meetup)).data?.id).toBe('m1');
  answer(201, { id: 'm2' }); await createMeetup(meetup);
  answer(201, { id: 'm3' }); await createMeetup({ ...meetup, title: 'Lunch' });
  const [a, b, c, d, e, f] = ids();
  expect(a).toMatch(/^[0-9a-f-]{36}$/);
  expect([b, c, d]).toEqual([a, a, a]);
  expect(new Set([a, e, f]).size).toBe(3);
});

it.each([
  [503, { error: 'degraded_unavailable', message: 'We could not check this circle right now, so the meetup was not created.' }],
  [429, { error: 'rate_limited', message: 'Too many requests' }],
])('a refusal (%s) after a try without an answer: it may still exist', async (status, body) => {
  const meetup = dinner();
  answer(504, {}); await createMeetup(meetup);
  answer(status, body);
  expect(await createMeetup(meetup)).toMatchObject({ ok: false, reason: NO_ANSWER });
  const later = Date.now() + 10 * 60_000; // that attempt is over: a refusal speaks for itself again
  jest.spyOn(Date, 'now').mockReturnValue(later);
  answer(status, body);
  expect((await createMeetup(meetup)).reason).toBeUndefined();
});

it('two spots of the same name are two meetups, and the spot is not sent', async () => {
  const pin = dinner();
  answer(504, {}); await createMeetup(pin, 'here');
  answer(504, {}); await createMeetup(pin, 'there');
  answer(201, { id: 'm1' }); await createMeetup(pin, 'here');
  const [a, b, c] = ids();
  expect(b).not.toBe(a);
  expect(c).toBe(a);
  expect(Object.keys(JSON.parse(request.mock.calls[0][1].body)).sort()).toEqual(['clientId', 'title', 'visibility']);
});

it('an attempt is over after ten minutes', async () => {
  const meetup = dinner();
  answer(504, {}); await createMeetup(meetup);
  const later = Date.now() + 10 * 60_000;
  jest.spyOn(Date, 'now').mockReturnValue(later);
  answer(201, { id: 'm1' }); await createMeetup(meetup);
  const [a, b] = ids();
  expect(b).not.toBe(a);
});

it('the first one was made and cancelled since: a new one is made', async () => {
  const meetup = dinner();
  answer(504, {}); await createMeetup(meetup);
  answer(200, { id: 'm1', status: 'cancelled', replayed: true });
  answer(201, { id: 'm2', status: 'active' });
  expect((await createMeetup(meetup)).data?.id).toBe('m2');
  const [a, b, c] = ids();
  expect(b).toBe(a);
  expect(c).not.toBe(a);
});

it.each([[404, 'not_found', true], [403, 'not_member', undefined], [503, 'degraded_unavailable', undefined]])(
  'a meetup that is read: only %s %s says that it is not there', async (status, error, missing) => {
    answer(status, { error, message: 'Words of the server' });
    expect((await getMeetup('m1')).missing).toBe(missing);
  });
