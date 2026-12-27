/**
 * Join requests and invitations: today's app and a server that has not been updated.
 *
 * Such a server refuses with `error` and `message` alone. It never sends `reason`, an `invitationRevision`, or, for an
 * event request, who was answered. `olderServer` below answers as routes/requests.ts, routes/trips-expansion.ts and
 * routes/events.ts did at 9cb623a50e, the last state of `main` before those were added. The app must then say what
 * that answer proves, and nothing more: no reason that it made up, and no answer that was not confirmed.
 *
 * Evidence level: REAL SERVICES, REAL LIST. Only the auth SDK and `fetch` are synthetic. The other direction, the
 * released app and today's server, is in the API suite releasedAppJoinRequests.http.db.test.ts. Chat requests are in
 * features/telegraph/__tests__/messagingOlderServer.component.test.tsx.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// NOTE: SDK transport only; the real observer, token checks and HTTP implementation run.
jest.mock('../../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});

import { _resetTestSupabase, _setTestSupabase } from '../../../../services/apiToken.ts';
import { setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
import { acceptRequest, cancelRequest, declineRequest, getMyRequests, getRequestCount, type RequestType } from '../../../../services/requests.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';
import { _setTestToken } from '../../shared/auth.ts';
import { JoinRequestsList } from '../JoinRequestsList.tsx';
import { cancelJoinRequest, sendJoinRequest } from '../tripJoinRequests.ts';

const ENV = ['EXPO_PUBLIC_API_BASE_URL', 'EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY'] as const;
const realEnv = ENV.map(name => process.env[name]);
const realFetch = globalThis.fetch;
const BASE = 'https://api.test/api';
type Reply = { status: number; body: Record<string, unknown> };
const ok = (body: Reply['body'], status = 200): Reply => ({ status, body });
const no = (status: number, error: string, message: string): Reply => ({ status, body: { error, message } });

const DONE = { accept: 'accepted', approve: 'approved', decline: 'declined', cancel: 'cancelled' } as const;
/** The one request that this older server knows, whatever kind is asked for. */
let stored: string;
let asked: Array<{ what: string; body: unknown; headers: Record<string, string> }>;
/** An answer to give in place of its own, once. */
let instead: Reply | null;

function answer(method: string, path: string, body: any): Reply {
  const row = { id: 'r', type: 'friend_request', direction: 'incoming', status: 'pending', actor: null, targetName: null, createdAt: '2026-12-01T09:00:00Z' };
  if (path === '/me/requests') return ok({ items: stored === 'pending' ? [row, { ...row, id: 't', type: 'trip_invite', status: 'invited', targetName: 'Lisbon' }] : [] });
  if (path === '/me/requests/count') return ok({ count: stored === 'pending' ? 2 : 0 });
  if (path === '/trips/join-requests') return ok({ requests: stored === 'pending' ? [{ id: 'r', tripId: 't', status: 'pending', message: null, createdAt: row.createdAt, user: { id: 'ana', handle: 'ana', name: 'Ana', avatarUrl: null } }] : [] });
  if (path === '/trips/t/join-request') return stored === 'pending' ? ok({ status: 'already_requested', requestId: 'r', idempotent: true }) : stored === 'approved' ? ok({ status: 'already_member', idempotent: true }) : ok({ status: 'pending', requestId: 'r' }, 201);
  if (path === '/events/e/requests') return method === 'POST' ? ok({ ok: true, status: 'pending' }) : ok({ requests: [{ id: 'r', userId: 'ana', status: 'pending', message: null }] });
  if (path === '/events/e/requests/ana' && method === 'PATCH') return stored === 'pending' ? ok({ ok: true, action: body.action }) : no(404, 'not_found', 'No pending join request from this user');

  const [, inbox, tripRequest, action] = (/^\/(?:me\/requests\/(friend_request|circle_invite|trip_invite)\/[rt]|trips\/t\/(join-requests)\/r)\/(accept|approve|decline|cancel)$/.exec(path) ?? []) as Array<string | undefined>;
  if (!action || method !== 'POST') throw new Error(`the older server has no ${method} ${path}`);
  if (stored !== 'pending') {
    if (tripRequest) return no(409, 'invalid_state_transition', `Request is already ${stored}`);
    if (inbox === 'trip_invite') return stored === 'accepted' ? no(400, 'invalid_payload', "Trip membership is already 'member'") : no(404, 'not_found', 'Trip invite not found');
    return no(400, 'invalid_payload', `${inbox === 'circle_invite' ? 'Invite' : 'Request'} is already ${stored}`);
  }
  stored = DONE[action as keyof typeof DONE];
  if (tripRequest) return ok({ status: stored, requestId: 'r', ...(action === 'approve' ? { userId: 'ana' } : {}) });
  if (inbox === 'trip_invite') return ok({ status: action === 'accept' ? 'member' : stored, tripId: 't', ...(action === 'cancel' ? { inviteeId: body.inviteeId } : {}) });
  if (inbox === 'circle_invite') return ok({ status: stored, ...(action === 'accept' ? { ownerId: 'ana' } : {}) });
  return ok({ status: action === 'accept' ? 'friends' : stored, requestId: 'r' });
}
async function olderServer(url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  const method = init.method ?? 'GET', path = url.slice(BASE.length), body = init.body ? JSON.parse(init.body) : undefined;
  asked.push({ what: `${method} ${path}`, body, headers: init.headers ?? {} });
  const { status, body: said } = instead ?? answer(method, path, body);
  instead = null;
  return { ok: status < 300, status, headers: { get: () => null }, json: async () => said };
}

beforeEach(() => {
  stored = 'pending'; asked = []; instead = null;
  setDiscoveryViewerFromSession('me-1'); seedObservedOwnerSession('me-1', 'session-1');
  const token = observedOwnerAccessToken('me-1', 'session-1');
  _setTestToken(async () => token); // jest cannot run the lazy import behind the trip clients' token
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
    refreshSession: async () => ({ data: { session: null } }),
  } });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://auth.test';
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key';
  globalThis.fetch = olderServer as unknown as typeof fetch;
});
afterEach(async () => {
  await act(async () => {});
  await cleanup();
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); _resetTestSupabase(); _setTestToken(null);
  globalThis.fetch = realFetch;
  ENV.forEach((name, i) => { const was = realEnv[i]; if (was === undefined) delete process.env[name]; else process.env[name] = was; });
});

describe('friend requests, circle and trip invitations', () => {
  const act_ = { accept: acceptRequest, decline: declineRequest, cancel: cancelRequest };
  const KINDS: Array<[RequestType, string, string]> = [['friend_request', 'r', 'friends'], ['circle_invite', 'r', 'accepted'], ['trip_invite', 't', 'member']];

  it('reads the inbox and its count', async () => {
    const list = await getMyRequests();
    expect([list.ok, list.data?.items.map(i => [i.id, i.type, i.invitationRevision])]).toEqual([true, [['r', 'friend_request', undefined], ['t', 'trip_invite', undefined]]]);
    expect(await getRequestCount()).toEqual({ ok: true, data: { count: 2 } });
  });

  it.each(KINDS)('%s: accept, decline and cancel are confirmed by the receipt of that server', async (type, id, accepted) => {
    for (const action of ['accept', 'decline', 'cancel'] as const) {
      stored = 'pending'; asked = [];
      const result = await act_[action](type, id, { inviteeId: 'ana' });
      expect([result.ok, (result.data as { status?: string } | null)?.status]).toEqual([true, action === 'accept' ? accepted : DONE[action]]);
      expect(asked.map(a => a.what)).toEqual([`POST /me/requests/${type}/${id}/${action}`]);
      expect(asked[0]!.body).toEqual(type === 'trip_invite' && action === 'cancel' ? { inviteeId: 'ana' } : undefined);
      expect(asked[0]!.headers['X-Trip-Invitation-Revision']).toBeUndefined();
    }
  });

  it.each(KINDS)('%s, when it was answered in the meantime: refused in that server’s words, without a reason', async (type, id) => {
    for (const status of ['accepted', 'declined', 'cancelled']) for (const action of ['accept', 'decline', 'cancel'] as const) {
      stored = status; asked = [];
      const result = await act_[action](type, id, { inviteeId: 'ana' });
      const gone = type === 'trip_invite' && status !== 'accepted';
      expect([result.ok, result.data, result.errorKind]).toEqual([false, null, gone ? 'not_found' : 'invalid_payload']);
      expect(result.message).toMatch(gone ? /not found/ : type === 'trip_invite' ? /already 'member'/ : new RegExp(`already ${status}`));
      expect('reason' in result).toBe(false);
      expect(asked).toHaveLength(1);
    }
  });

  it('an age refusal without a reason is a refusal, and no reason is made up for it', async () => {
    instead = no(403, 'forbidden', 'Not available.');
    const result = await acceptRequest('circle_invite', 'r');
    expect(result).toEqual({ ok: false, data: null, errorKind: 'forbidden', message: 'Not available.' });
  });
});

describe('requests to join a trip', () => {
  async function list() {
    const onApproved = jest.fn();
    await render(<JoinRequestsList tripId="t" onApproved={onApproved} />);
    await waitFor(() => screen.getByTestId('join-request-r'));
    return onApproved;
  }

  it('approve and decline are shown once that server confirmed them', async () => {
    const onApproved = await list();
    await fireEvent.press(screen.getByTestId('join-request-approve-r'));
    await waitFor(() => screen.getByTestId('join-request-approved-r'));
    expect(onApproved).toHaveBeenCalledTimes(1);
    expect(asked[1]!.headers['Idempotency-Key']).toMatch(/^join-approve:r:/);

    await cleanup(); stored = 'pending';
    const again = await list();
    await fireEvent.press(screen.getByTestId('join-request-decline-r'));
    await waitFor(() => screen.getByTestId('join-request-declined-r'));
    expect(again).not.toHaveBeenCalled();
  });

  it.each([['approve', 'approved'], ['approve', 'declined'], ['approve', 'cancelled'], ['decline', 'approved'], ['decline', 'cancelled']] as const)(
    '%s, when it was %s in the meantime: that server’s words, and no confirmation', async (action, status) => {
      const onApproved = await list();
      stored = status;
      await fireEvent.press(screen.getByTestId(`join-request-${action}-r`));
      await waitFor(() => screen.getByText(`Request is already ${status}`));
      expect([screen.queryByTestId('join-request-approved-r'), screen.queryByTestId('join-request-declined-r')]).toEqual([null, null]);
      expect(onApproved).not.toHaveBeenCalled();
    });

  it('a database error of that server is not called a refusal: the change may be stored', async () => {
    const onApproved = await list();
    instead = no(500, 'db_error', 'Database error');
    await fireEvent.press(screen.getByTestId('join-request-approve-r'));
    await waitFor(() => screen.getByText(/We could not confirm this change\. Check it before you try again\./));
    await fireEvent.press(screen.getByText('Try approving again'));
    await waitFor(() => screen.getByTestId('join-request-approved-r'));
    expect(asked[2]!.headers['Idempotency-Key']).toBe(asked[1]!.headers['Idempotency-Key']);
    expect(onApproved).toHaveBeenCalledTimes(1);
  });

  it('the person who asks: sent, found again, withdrawn, already a member, and refused by the code alone', async () => {
    stored = 'cancelled';
    expect(await sendJoinRequest('t')).toEqual({ state: 'pending', requestId: 'r' });
    stored = 'pending';
    expect(await sendJoinRequest('t')).toEqual({ state: 'pending', requestId: 'r' });
    expect(await cancelJoinRequest('t', 'r')).toMatchObject({ state: 'done', data: { status: 'cancelled' } });
    expect(await cancelJoinRequest('t', 'r')).toEqual({ state: 'refused', status: 409, reason: 'invalid_state_transition', detail: 'Request is already cancelled' });
    stored = 'approved';
    expect(await sendJoinRequest('t')).toEqual({ state: 'member' });
    instead = no(403, 'forbidden', 'This trip does not accept join requests');
    expect(await sendJoinRequest('t')).toEqual({ state: 'refused', status: 403, reason: 'forbidden', detail: 'This trip does not accept join requests' });
  });
});

describe('requests to come to an event', () => {
  // That service takes its base address when it loads.
  const service = () => require('../../../../services/events.ts') as typeof import('../../../../services/events.ts');

  it('are sent, listed, approved and denied, also when the answer does not say whose request it was', async () => {
    const { getJoinRequests, requestToJoinEvent, reviewJoinRequest } = service();
    expect(await requestToJoinEvent('e')).toEqual({ ok: true, data: { ok: true, status: 'pending' } });
    const queue = await getJoinRequests('e');
    expect(queue.ok && queue.data?.requests.map(r => r.userId)).toEqual(['ana']);
    for (const action of ['approve', 'deny'] as const) expect(await reviewJoinRequest('e', 'ana', action)).toEqual({ ok: true, data: { ok: true, action } });
    stored = 'cancelled';
    expect(await reviewJoinRequest('e', 'ana', 'approve')).toEqual({ ok: false, message: 'No pending join request from this user' });
  });
});
