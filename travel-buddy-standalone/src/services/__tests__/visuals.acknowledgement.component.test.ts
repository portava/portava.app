/**
 * Visuals service — an HTTP success is not an application success.
 *
 * Only `fetch` and the stored session are faked. RED before the fix: a malformed
 * body, `{ ok: false }` and a 200 with no job id were all returned as ok.
 */
let mockSession: any;
// NOTE: intentionally exhaustive — the real module builds a Supabase client at import time.
jest.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: mockSession }, error: null }),
      refreshSession: async () => ({ data: { session: mockSession } }),
    },
  },
}));

import { acceptVisual, generateVisual, getVisual, regenerateVisual } from '../visuals.ts';

const session = (id: string) => ({ access_token: `tok-${id}`, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id } });
const me = { viewerId: 'host-1' };
const input = { entityType: 'event', entityId: 'ev-1', purpose: 'event_header' } as const;
const fetchMock = jest.fn();
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const malformed = { ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } };
const realFetch = globalThis.fetch;

beforeEach(() => { mockSession = session('host-1'); fetchMock.mockReset(); (globalThis as any).fetch = fetchMock; });
afterEach(() => { globalThis.fetch = realFetch; jest.useRealTimers(); });

test('accept is ok only on a positive acknowledgement', async () => {
  fetchMock.mockResolvedValueOnce(reply(200, { ok: true }));
  expect(await acceptVisual('v1', me)).toEqual({ ok: true, data: { ok: true } });
  expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/visuals\/v1\/accept$/);
  expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok-host-1');
});

test.each([
  ['negative', reply(200, { ok: false })], ['empty', reply(200, {})], ['null', reply(200, null)], ['malformed', malformed],
])('a %s accept body is unconfirmed', async (_name, res) => {
  fetchMock.mockResolvedValueOnce(res);
  expect(await acceptVisual('v1', me)).toMatchObject({ ok: false, failure: 'unconfirmed', message: expect.any(String) });
});

test.each([[403, 'refused'], [409, 'refused'], [404, 'missing'], [429, 'rate_limited'], [500, 'unconfirmed']])(
  'HTTP %s is classified as %s and keeps the server message', async (status, failure) => {
    fetchMock.mockResolvedValueOnce(reply(status, { error: 'code', message: 'why' }));
    expect(await acceptVisual('v1', me)).toEqual({ ok: false, failure, message: 'why' });
  });

test('generate and poll replies must be about what was asked for', async () => {
  fetchMock.mockResolvedValueOnce(reply(202, { id: 'v1', status: 'queued', entityType: 'event', entityId: 'ev-1' }));
  expect((await generateVisual(input, me)).ok).toBe(true);
  fetchMock.mockResolvedValueOnce(reply(202, { id: 'v1', status: 'queued', entityType: 'event', entityId: 'ev-2' }));
  expect((await generateVisual(input, me)).ok).toBe(false);
  fetchMock.mockResolvedValueOnce(reply(200, { visual: { id: 'v2' } }));
  expect((await getVisual('v1', me)).ok).toBe(false);
  fetchMock.mockResolvedValueOnce(reply(202, {}));
  expect((await regenerateVisual('v1', me)).ok).toBe(false);
});

test('a skipped generation is a refusal with its reason, not a job to wait for', async () => {
  fetchMock.mockResolvedValue(reply(200, { status: 'no_reference_fallback', message: 'Needs references' }));
  const expected = { ok: false, failure: 'refused', message: 'Needs references' };
  expect(await generateVisual(input, me)).toEqual(expected);
  expect(await regenerateVisual('v1', me)).toEqual(expected);
});

test('a request is never sent under another session, nor its reply credited to one', async () => {
  mockSession = session('host-2');
  expect(await acceptVisual('v1', me)).toMatchObject({ ok: false, failure: 'refused' });
  expect(await acceptVisual('v1', { viewerId: null })).toMatchObject({ ok: false });
  expect(fetchMock).not.toHaveBeenCalled();

  mockSession = session('host-1');
  fetchMock.mockImplementationOnce(async () => { mockSession = session('host-2'); return reply(200, { ok: true }); });
  expect(await acceptVisual('v1', me)).toMatchObject({ ok: false, failure: 'refused' });
});

const hang = (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
  init.signal!.addEventListener('abort', () => reject(new Error('Aborted')));
});

test('a request that never answers is given up as unconfirmed', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  mockSession = session('host-1');
  fetchMock.mockImplementationOnce(hang);
  const pending = acceptVisual('v1', me);
  await jest.advanceTimersByTimeAsync(20_000);
  expect(await pending).toMatchObject({ ok: false, failure: 'unconfirmed' });
  expect(jest.getTimerCount()).toBe(0);
});

test('a retired poll is abandoned through its signal', async () => {
  const retired = new AbortController();
  fetchMock.mockImplementationOnce(hang);
  const pending = getVisual('v1', { ...me, signal: retired.signal });
  await new Promise((r) => setTimeout(r, 0));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  retired.abort();
  expect((await pending).ok).toBe(false);
});
