/**
 * A connection that opens and never answers (Android has no network timeout)
 * must not leave a signed-in person on the spinner. The real profile service
 * and session run; only the transport, the auth SDK and unrelated sign-in side
 * effects are replaced.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

// NOTE: intentionally exhaustive — the real module reaches the Supabase auth client at import time.
jest.mock('../../services/auth.ts', () => ({
  getSessionUserId: () => Promise.resolve('user-1'),
  onAuthChange: () => () => {},
  signOut: jest.fn().mockResolvedValue(undefined),
  ensureProfile: jest.fn().mockResolvedValue(undefined),
}));
// NOTE: intentionally exhaustive — the real module constructs a Supabase client at import time.
jest.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: jest.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: () => ({ select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: () => Promise.resolve({ data: { role: null } }) }) }) }) }),
  },
}));
// NOTE: intentionally exhaustive — SessionProvider's unrelated side effects.
jest.mock('../../services/circle.ts', () => ({ pauseOnSessionEnd: jest.fn().mockResolvedValue(undefined) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/savedPostsCache.ts', () => ({ clearForUser: jest.fn(), primeSaved: jest.fn() }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/postEngagement.ts', () => ({ fetchMySavedPostIds: jest.fn().mockResolvedValue([]) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/compass.ts', () => ({ clearCachedFeed: jest.fn().mockResolvedValue(undefined) }));

import { SessionProvider } from '../../context/SessionContext.tsx';
import { AccountStatusGate } from '../AccountStatusGate.tsx';
import { _setTestAuthToken, getAccountStatus, getMyProfile } from '../../services/profile.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';

const APP = 'the-app-rendered';
const LIMIT = 10_000;
const never = () => new Promise<never>(() => {});
const transport = jest.fn();
const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;

beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  globalThis.fetch = transport.mockReset().mockImplementation(never) as never;
  _setTestAuthToken('token');
});
afterEach(() => {
  _setTestAuthToken(null);
  _resetTestSupabase();
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  jest.useRealTimers();
});

const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
/** The result, or 'pending' when the read is still open just after the limit. */
async function afterLimit(read: ReturnType<typeof getAccountStatus | typeof getMyProfile>) {
  let settled: Awaited<typeof read> | 'pending' = 'pending';
  void read.then(value => { settled = value; });
  await jest.advanceTimersByTimeAsync(LIMIT - 1);
  expect(settled).toBe('pending');
  await jest.advanceTimersByTimeAsync(1);
  return settled;
}

it('leaves the spinner for the offline path when the status request never answers', async () => {
  await render(<SessionProvider><AccountStatusGate><Text>{APP}</Text></AccountStatusGate></SessionProvider>);
  await advance(0);
  expect(transport.mock.calls.some(([url]) => url === 'https://api.test/api/me/account-status')).toBe(true);
  expect(screen.queryByText(APP)).toBeNull();
  await advance(LIMIT);
  expect(screen.getByText(APP)).toBeTruthy();
  // The existing background retry then adopts the server's verdict.
  transport.mockResolvedValue({ ok: true, status: 200, json: async () => ({ accountStatus: 'deactivated', deletionScheduledAt: null }) });
  await advance(60_000);
  expect(screen.getByRole('header', { name: 'Your account is deactivated' })).toBeTruthy();
});

describe.each([['getAccountStatus', getAccountStatus], ['getMyProfile', getMyProfile]] as const)('%s', (_name, read) => {
  const unreachable = { ok: false, data: null, errorKind: 'network_unreachable', message: 'Network unavailable' };

  it('ends stalled headers at the limit and aborts the request', async () => {
    expect(await afterLimit(read())).toEqual(unreachable);
    expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('ends a stalled token at the limit without sending anything', async () => {
    _setTestAuthToken(null);
    _setTestSupabase({ auth: { getSession: never, refreshSession: never } });
    expect(await afterLimit(read())).toEqual(unreachable);
    expect(transport).not.toHaveBeenCalled();
  });

  it('ends a stalled body at the limit', async () => {
    transport.mockResolvedValue({ ok: true, status: 200, json: never });
    expect(await afterLimit(read())).toEqual(unreachable);
  });

  it('uses one limit for all steps, not one for each', async () => {
    transport.mockImplementation(() => new Promise(done => { setTimeout(() => done({ ok: true, status: 200, json: never }), LIMIT - 2_000); }));
    expect(await afterLimit(read())).toEqual(unreachable);
  });

  it('keeps a refusal a refusal when only its body stalls', async () => {
    transport.mockResolvedValue({ ok: false, status: 401, json: never });
    expect(await afterLimit(read())).toEqual({ ok: false, data: null, errorKind: 'db_error', message: 'API 401' });
  });

  it('leaves no timer behind after success or a transport failure', async () => {
    transport.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ accountStatus: 'active' }) })
      .mockRejectedValueOnce(new TypeError('Network request failed'));
    expect((await read()).ok).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    expect(await read()).toEqual(unreachable);
    expect(jest.getTimerCount()).toBe(0);
  });
});
