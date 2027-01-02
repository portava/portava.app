/**
 * Chat requests: today's app and a server that has not been updated.
 *
 * Such a server refuses a request that was answered elsewhere with the status alone. It never sends
 * `reason: "already_accepted"`, `alreadyAccepted`, `acceptUnfinished` or `degraded`. `olderServer` below answers as
 * routes/messaging.ts did at 9cb623a50e, the last state of `main` before those were added. The app must then say only
 * what that answer proves. "Already accepted" needs the reason: a status of "accepted" could still be taken back.
 *
 * Evidence level: REAL SERVICE, REAL HOOKS, REAL BUTTON. Only the auth SDK, the session context, the live stream and
 * `fetch` are synthetic. The other direction, the released app and today's server, is in the API suite
 * messagingReleasedAppRequests.test.ts.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';

// NOTE: SDK transport only; the real observer, token checks and HTTP implementation run.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
// NOTE: intentionally exhaustive — SessionContext boots the Supabase client.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me-1', sessionRevision: 1 }) }));
// NOTE: intentionally exhaustive — the realtime service opens a stream on import.
jest.mock('../../../services/telegraphRealtimeService.ts', () => ({ telegraphRealtime: { subscribe: () => () => {} } }));

import { useIncomingMessageRequests, useOutgoingRequestStatus } from '../../../hooks/useMessaging.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../../services/apiToken.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { CancelRequestButton } from '../requests/CancelRequestButton.tsx';

type Status = 'pending' | 'accepted' | 'declined' | 'cancelled';
const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const BASE = 'https://api.test/api';
const reply = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });

/** The one request that this older server knows, and what it was asked. */
let stored: { status: Status; /** another phone answers between its read and its write */ race?: Status };
let asked: string[];
async function olderServer(url: string, init: { method?: string } = {}) {
  const path = url.slice(BASE.length);
  asked.push(`${init.method ?? 'GET'} ${path}`);
  if (path === '/me/message-requests') {
    const row = { requestId: 'r', previewText: 'hello', createdAt: '2026-12-01T09:00:00Z', sender: { id: 'ana', handle: 'ana', name: 'Ana', avatarUrl: null, city: null, language: 'en' } };
    return reply(200, { requests: stored.status === 'pending' ? [row] : [] });
  }
  if (path === '/users/ben/outgoing-request') return reply(200, stored.status === 'pending' ? { pending: true, requestId: 'r' } : { pending: false, requestId: null });
  const action = /^\/message-requests\/r\/(accept|decline|cancel)$/.exec(path)?.[1];
  if (!action || init.method !== 'POST') throw new Error(`the older server has no ${init.method} ${path}`);
  if (stored.status !== 'pending') return reply(400, { error: 'invalid_payload', message: `Request is already ${stored.status}` });
  if (stored.race) {
    stored = { status: stored.race };
    return reply(400, { error: 'invalid_payload', message: action === 'accept' ? `Request is already ${stored.status}` : 'Request is no longer pending' });
  }
  stored.status = ({ accept: 'accepted', decline: 'declined', cancel: 'cancelled' } as const)[action as 'accept' | 'decline' | 'cancel'];
  return reply(200, { status: stored.status, ...(action === 'accept' ? { threadId: 't-1' } : {}), requestId: 'r' });
}

let alerts: jest.SpyInstance;
beforeEach(() => {
  stored = { status: 'pending' }; asked = [];
  setDiscoveryViewerFromSession('me-1'); seedObservedOwnerSession('me-1', 'session-1');
  const token = observedOwnerAccessToken('me-1', 'session-1');
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
    refreshSession: async () => ({ data: { session: null } }),
  } });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  globalThis.fetch = olderServer as unknown as typeof fetch;
  alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => {});
  await cleanup();
  alerts.mockRestore(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); _resetTestSupabase();
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

describe('the request inbox', () => {
  async function inbox() {
    const hook = await renderHook(() => useIncomingMessageRequests());
    await waitFor(() => expect(hook.result.current.data.map(r => r.requestId)).toEqual(['r']));
    return hook;
  }

  it.each([['accept', 'accepted', 't-1'], ['decline', 'declined', undefined]] as const)('%s is confirmed by its receipt', async (what, status, threadId) => {
    const hook = await inbox();
    let answer!: { ok: boolean; reason?: string; data: { status: string; threadId?: string } | null };
    await act(async () => { answer = await hook.result.current[what]('r'); });
    expect([answer.ok, answer.data?.status, answer.data?.threadId]).toEqual([true, status, threadId]);
    expect(hook.result.current.data).toEqual([]);
  });

  it.each([
    ['accept', 'accepted'], ['accept', 'declined'], ['accept', 'cancelled'],
    ['decline', 'accepted'], ['decline', 'cancelled'],
  ] as const)('%s, when it was %s in the meantime: not confirmed, not named, and the list is read again', async (what, status) => {
    for (const race of [false, true]) {
      stored = { status: 'pending' }; asked = [];
      const hook = await inbox();
      stored = race ? { status: 'pending', race: status } : { status };
      let answer!: { ok: boolean; reason?: string };
      await act(async () => { answer = await hook.result.current[what]('r'); });
      expect([answer.ok, answer.reason]).toEqual([false, undefined]);
      expect(asked).toEqual(['GET /me/message-requests', `POST /message-requests/r/${what}`, 'GET /me/message-requests']);
      expect([hook.result.current.data, hook.result.current.error]).toEqual([[], null]);
      await hook.unmount();
    }
  });
});

describe('the sender withdraws', () => {
  /** Presses Cancel, confirms, and returns the title of what the app then said. */
  async function withdraw() {
    const onCancelled = jest.fn(), onRecheck = jest.fn();
    await render(<CancelRequestButton requestId="r" onCancelled={onCancelled} onRecheck={onRecheck} />);
    await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
    const buttons = alerts.mock.calls[0]![2] as Array<{ text: string; onPress: () => void }>;
    await act(async () => { buttons.find(b => b.text === 'Cancel request')!.onPress(); });
    await waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1)); // the page reads the status again
    expect(onRecheck).not.toHaveBeenCalled();
    return alerts.mock.calls.slice(1).map(call => call[0]);
  }

  it('is confirmed without a word', async () => {
    expect(await withdraw()).toEqual([]);
    expect(stored.status).toBe('cancelled');
  });

  it.each([
    ['accepted', 'Already answered'], ['declined', 'Already answered'], ['cancelled', 'Request closed'],
  ] as const)('after it was %s: "%s", never "Already accepted"', async (status, title) => {
    stored = { status };
    expect(await withdraw()).toEqual([title]);
  });

  it('while the answer lands: the server names nobody, and neither does the app', async () => {
    stored = { status: 'pending', race: 'accepted' };
    expect(await withdraw()).toEqual(['Request closed']);
  });

  it('the page then learns that nothing waits any more', async () => {
    const hook = await renderHook(() => useOutgoingRequestStatus('ben'));
    await waitFor(() => expect([hook.result.current.pending, hook.result.current.requestId]).toEqual([true, 'r']));
    stored = { status: 'accepted' };
    await act(async () => { await hook.result.current.reload(); });
    expect([hook.result.current.pending, hook.result.current.requestId]).toEqual([false, null]);
  });
});
