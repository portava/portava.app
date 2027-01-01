/**
 * The privacy settings and the own postcards end their requests.
 *
 * Android has no network time limit of its own, so a connection that opens and never answers left the privacy page on
 * its spinner, and a save with a spinner beside it, for good. Both now end after the 10 seconds every account read has.
 *
 * A read without an answer is a failed read. A SAVE without an answer is neither made nor refused: the server may have
 * it. So it is sent once, and what is said about it claims neither.
 *
 * Run with: npx jest src/services/__tests__/profile.privacyLimit.component.test.ts
 */
// NOTE: intentionally exhaustive — the real module constructs a Supabase client at import time.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } } }));
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));

import { freshToken } from '../apiToken.ts';
import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';
import { getMyPassportPostcards, getPrivacySettings, updatePrivacySettings } from '../profile.ts';

const LIMIT = 10_000;
const token = freshToken as jest.Mock;
const transport = jest.fn();
const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const never = () => new Promise<never>(() => {});
const reply = (status: number, json: () => Promise<unknown>) => async () => ({ ok: status < 400, status, json });
const save = () => updatePrivacySettings({ show_stamps: false });
/** What the page says about a save that did not come back as made. */
const said = (r: { message?: string }) => errorCopy(r.message, 'Could not update setting. Try again.');

beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  token.mockReset().mockResolvedValue('t');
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

describe('a request without an answer ends', () => {
  it.each([
    ['the privacy settings', getPrivacySettings],
    ['the own postcards', getMyPassportPostcards],
  ] as const)('%s: a failed read, and the request is given up', async (_name, read) => {
    const r = await endsAtTheLimit<{ ok: boolean; errorKind?: string }>(read as never);
    expect(r).toMatchObject({ ok: false, errorKind: 'network_unreachable' });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it.each([
    ['the privacy settings', getPrivacySettings],
    ['the own postcards', getMyPassportPostcards],
  ] as const)('%s: an answer that stops halfway is one too', async (_name, read) => {
    transport.mockImplementation(reply(200, never));
    expect(await endsAtTheLimit<{ ok: boolean }>(read as never)).toMatchObject({ ok: false, errorKind: 'network_unreachable' });
  });

  it.each([
    ['the privacy settings', getPrivacySettings],
    ['the own postcards', getMyPassportPostcards],
    ['a privacy choice', save],
  ] as const)('%s: a login that never answers sends nothing', async (_name, run) => {
    token.mockImplementation(never);
    expect(await endsAtTheLimit<{ ok: boolean }>(run as never)).toMatchObject({ ok: false, errorKind: 'network_unreachable' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('a refusal whose words never come stays a refusal, and is not called a lost connection', async () => {
    transport.mockImplementation(reply(403, never));
    expect(await endsAtTheLimit(getPrivacySettings)).toMatchObject({ ok: false, errorKind: 'db_error' });
  });
});

describe('a privacy choice whose answer never came', () => {
  it.each([
    ['no answer in time', () => never()],
    ['the answer stopped halfway', reply(200, never)],
  ])('%s: it is sent once, given up, and neither made nor refused', async (_name, how) => {
    transport.mockImplementation(how as never);
    const r = await endsAtTheLimit(save);
    expect(r.ok).toBe(false);
    expect(said(r)).toBe(UNCONFIRMED_CHANGE);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ show_stamps: false }) });
    expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it.each([
    ['the connection was lost', async () => { throw new TypeError('Network request failed'); }],
    ['the connection was lost, as a browser says it', async () => { throw new TypeError('Failed to fetch'); }],
    ['it was made, but the answer cannot be read', reply(200, async () => { throw new SyntaxError('Unexpected end of JSON input'); })],
    ['a gateway stopped waiting for the server (504)', reply(504, async () => { throw new SyntaxError('<html>'); })],
    ['a gateway got no answer from the server (502)', reply(502, async () => ({}))],
  ])('%s', async (_name, how) => {
    transport.mockImplementation(how as never);
    const r = await save();
    expect(r.ok).toBe(false);
    expect(said(r)).toBe(UNCONFIRMED_CHANGE);
  });
});

describe('what is known is still said', () => {
  it('nothing was sent: that, and not that it is unclear', async () => {
    token.mockImplementation(never);
    const r = await endsAtTheLimit(save);
    expect(said(r)).toBe('Your choice was not sent. Check your connection and try again.');
  });

  it('a refusal by the server is a refusal, in its own words where it has some', async () => {
    transport.mockImplementation(reply(400, async () => ({ error: 'invalid_payload', message: 'That choice is not possible.' })) as never);
    expect(said(await save())).toBe('That choice is not possible.');
    transport.mockImplementation(reply(500, async () => ({ error: 'db_error' })) as never);
    expect(said(await save())).toBe('Could not update setting. Try again.');
    transport.mockImplementation(reply(502, async () => ({ error: 'db_error', message: 'It could not be applied everywhere.' })) as never);
    expect(said(await save())).toBe('It could not be applied everywhere.');
  });

  it('a save that was answered is made, and a slow answer within the limit counts', async () => {
    transport.mockImplementation((() => new Promise((yes) => setTimeout(() => yes({ ok: true, status: 200, json: async () => ({ show_stamps: false }) }), LIMIT - 500))) as never);
    const run = save();
    await jest.advanceTimersByTimeAsync(LIMIT);
    expect(await run).toEqual({ ok: true, data: { show_stamps: false } });
  });
});
