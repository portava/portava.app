/**
 * What a person reads when a request of the profile service did not come back.
 *
 * The username check answered "Network error" and "Backend not configured". Those are no sentences, so the field said
 * "Username unavailable. Try another one or choose a suggestion." of a name nobody had looked at. A profile change whose
 * answer was lost came back without a word, so its page said "not saved" although the server may have it. And the
 * first read of the own passport could not be told from a refusal (ownPassportAsk.unanswered).
 *
 * Run with: npx jest src/services/__tests__/profile.whatIsSaid.component.test.ts
 */
// NOTE: intentionally exhaustive: the real module constructs a Supabase client at import time.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } } }));
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));
jest.mock('../ownedApiRequest.ts', () => ({ ...jest.requireActual('../ownedApiRequest.ts'), fetchOwnedApi: jest.fn() }));

import { freshToken } from '../apiToken.ts';
import { fetchOwnedApi } from '../ownedApiRequest.ts';
import { unanswered } from '../ownPassportAsk.ts';
import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';
import { interpretAvailability } from '../../platform/input-assistance/social/usernameValidation.ts';
import {
  cancelAccountDeletion, checkUsername, deactivateAccount, getMyProfile, reactivateAccount, removePostcard, requestAccountDeletion,
  updateMyProfile, updatePostcard,
} from '../profile.ts';

const LIMIT = 10_000;
const token = freshToken as jest.Mock;
const transport = jest.fn();
const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const never = () => new Promise<never>(() => {});
const reply = (status: number, json: () => Promise<unknown>) => async () => ({ ok: status < 400, status, json });
const lost = async () => { throw new TypeError('Network request failed'); };
const page = async () => { throw new SyntaxError('Unexpected token <'); };

beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  token.mockReset().mockResolvedValue('t');
  (fetchOwnedApi as jest.Mock).mockReset().mockImplementation(lost);
  globalThis.fetch = transport.mockReset().mockImplementation(never) as never;
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

/** Nothing just before the limit, an answer at it. */
async function endsAtTheLimit<T>(run: () => Promise<T>): Promise<T> {
  let ended: { r: T } | null = null;
  void run().then((r) => { ended = { r }; });
  await jest.advanceTimersByTimeAsync(LIMIT - 1);
  expect(ended).toBeNull();
  await jest.advanceTimersByTimeAsync(1);
  expect(ended).not.toBeNull();
  return (ended as unknown as { r: T }).r;
}

describe('the username check', () => {
  const OFFLINE = 'Could not check username. Check your connection.', LATER = 'Could not check username. Try again in a moment.';
  const said = async () => interpretAvailability(await checkUsername('Mara ')).message;

  it('without a connection it says that nobody looked, not that the name is taken', async () => {
    transport.mockImplementation(lost);
    expect(await checkUsername('mara')).toEqual({ available: false, reason: OFFLINE });
    expect(await said()).toBe(OFFLINE);
  });

  it.each([
    ['the server is in trouble', () => transport.mockImplementation(reply(503, page)), LATER],
    ['no token could be had', () => token.mockResolvedValue(null), LATER],
    ['the app has no server', () => { delete process.env.EXPO_PUBLIC_API_BASE_URL; }, 'Could not check username.'],
  ])('%s', async (_why, make, words) => {
    make();
    expect(await said()).toBe(words);
  });

  it.each([
    ['the server', () => {}],
    ['the login', () => { token.mockImplementation(never); }],
    ['the rest of the answer', () => { transport.mockImplementation(reply(200, never)); }],
  ])('ends when it never comes: %s', async (_what, make) => {
    make();
    expect(await endsAtTheLimit(() => checkUsername('mara'))).toEqual({ available: false, reason: OFFLINE });
  });

  it('and leaves what the server says as it is', async () => {
    transport.mockImplementation(reply(200, async () => ({ available: false, reason: 'That username is taken.', alternatives: ['mara_1'] })));
    expect(await checkUsername(' Mara')).toEqual({ available: false, reason: 'That username is taken.', alternatives: ['mara_1'] });
    expect(transport.mock.calls[0][0]).toBe('https://api.test/api/users/check-username?username=mara');
  });
});

describe('the own profile: did the server say no, or nothing', () => {
  it.each([
    ['no connection', lost, true],
    ['a server in trouble', reply(500, async () => ({ error: 'db_error', message: 'Database' })), true],
    ['too many requests', reply(429, async () => ({ error: 'rate_limited' })), true],
    ['the sign-in page of a public network', reply(200, page), true],
    ['signed out', reply(401, async () => ({ error: 'unauthenticated' })), false],
    ['the account is closed', reply(403, async () => ({ error: 'forbidden' })), false],
    ['no such account', reply(404, async () => ({ error: 'not_found' })), false],
  ])('%s', async (_what, how, nothing) => {
    transport.mockImplementation(how as never);
    const read = await getMyProfile();
    expect(read.ok).toBe(false);
    expect(unanswered(read)).toBe(nothing);
  });

  it('no token to ask with is not a no', async () => {
    token.mockResolvedValue(null);
    expect(unanswered(await getMyProfile())).toBe(true);
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('a change of the profile', () => {
  const save = () => updateMyProfile({ bio: 'Slow travel.' });
  const said = (r: { message?: string }) => errorCopy(r.message, 'Save failed');
  const NOT_SENT = 'Your changes were not sent. Check your connection and try again.';

  it.each([
    ['the server', () => {}],
    ['the rest of the answer', () => { transport.mockImplementation(reply(200, never)); }],
  ])('ends when it never comes: %s. Neither saved nor refused', async (_what, make) => {
    make();
    const r = await endsAtTheLimit(save);
    expect(r).toMatchObject({ ok: false, errorKind: 'network_unreachable' });
    expect(said(r)).toBe(UNCONFIRMED_CHANGE);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it.each([
    ['the connection was lost', lost],
    ['the answer cannot be read', reply(200, page)],
    ['a gateway stopped waiting', reply(504, page)],
  ])('%s: neither saved nor refused', async (_what, how) => {
    transport.mockImplementation(how as never);
    const r = await save();
    expect(r.ok).toBe(false);
    expect(said(r)).toBe(UNCONFIRMED_CHANGE);
  });

  it('that never left says so', async () => {
    token.mockResolvedValue(null);
    expect(said(await save())).toBe(NOT_SENT);
    token.mockImplementation(never);
    expect(said(await endsAtTheLimit(save))).toBe(NOT_SENT);
    expect(transport).not.toHaveBeenCalled();
  });

  it('that was refused keeps the words of the server', async () => {
    transport.mockImplementation(reply(400, async () => ({ error: 'invalid_payload', message: 'That bio is too long.' })));
    expect(await save()).toMatchObject({ ok: false, errorKind: 'invalid_payload', message: 'That bio is too long.' });
  });
});

describe('an answer that was lost on its way back is not called a failure', () => {
  it.each([
    ['deactivate', deactivateAccount, 'Could not deactivate. Try again.'],
    ['ask for deletion', requestAccountDeletion, 'Could not submit request. Try again.'],
    ['keep the account after all', cancelAccountDeletion, 'Could not cancel the deletion. Try again.'],
  ] as const)('%s', async (_what, change, fallback) => {
    const r = await (change as () => Promise<{ ok: boolean; message?: string }>)();
    expect(r.ok).toBe(false);
    expect(errorCopy(r.message, fallback, UNCONFIRMED_CHANGE)).toBe(UNCONFIRMED_CHANGE);
  });

  it('coming back to a deactivated account names the connection', async () => {
    expect(errorCopy((await reactivateAccount()).message, 'Could not reactivate. Try again.')).toBe('Could not reactivate. Check your connection and try again.');
  });

  it.each<[string, () => Promise<{ ok: boolean; message?: string }>]>([
    ['a postcard note', () => updatePostcard('p', { note: 'x' })],
    ['a postcard taken down', () => removePostcard('p')],
  ])('%s', async (_what, change) => {
    transport.mockImplementation(lost);
    expect(errorCopy((await change()).message, 'Action failed')).toBe(UNCONFIRMED_CHANGE);
  });

  // Without an end the postcard stays busy, and nothing more can be done with it.
  it.each<[string, () => Promise<{ ok: boolean; message?: string }>]>([
    ['a postcard note', () => updatePostcard('p', { note: 'x' })],
    ['a postcard taken down', () => removePostcard('p')],
  ])('%s: ends when no answer comes, and says when it was not even sent', async (_what, change) => {
    expect((await endsAtTheLimit(change)).message).toBe(UNCONFIRMED_CHANGE);
    expect(transport).toHaveBeenCalledTimes(1);
    token.mockImplementation(never);
    expect((await endsAtTheLimit(change)).message).toBe('Your change was not sent. Check your connection and try again.');
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
