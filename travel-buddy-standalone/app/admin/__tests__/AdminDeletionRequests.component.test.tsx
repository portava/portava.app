/**
 * Admin — Account deletions: the screen that runs one real deletion through the
 * admin route before the scheduled worker is switched on (migration 2073).
 *
 * Run with: pnpm test:component
 *
 * Pinned: a failed read is an error, not "nobody is waiting"; nothing is
 * deleted without the confirm; a run shows every step the cascade reported and
 * the row leaves only on success; a refusal stays on the row; the worker's
 * flag state is said in words.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentional stub — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));

// NOTE: the real admin gate and request services run against an observed synthetic session.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: () => mockToken(),
}));
jest.mock('../../../src/context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/SessionContext.tsx'), useSession: () => mockContext,
}));

let mockWorkerOn = false;
// NOTE: intentional stub — the real provider fetches flags from the server.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (k: string) => k === 'account_deletion_worker_enabled' && mockWorkerOn }),
}));

import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken,
  emitObservedAuthEvent, observedOwnerSession,
} from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import AdminDeletionRequestsScreen from '../deletion-requests';

const operator = { isAuthed: true, roleLoaded: true, loading: false, role: 'admin', userId: 'admin-a' };
let mockContext = operator;
let mockToken: () => Promise<string>;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
const calls: { url: string; init: RequestInit }[] = [];
const posts = () => calls.filter(c => c.init.method === 'POST');
const wire = (body: unknown, status = 200) => ({ status, ok: status === 200, headers: { get: () => null }, json: async () => body });
type Reply = ReturnType<typeof wire>;
let reply: (init: RequestInit) => Reply | Promise<Reply>;
const REQ = {
  id: 'aaaaaaaa-0000-0000-0000-000000000001', user_id: 'aaaaaaaa-0000-0000-0000-000000000001', deletion_request_id: 'dddddddd-0000-0000-0000-000000000004', status: 'pending',
  requested_at: '2026-10-01T00:00:00.123456+00:00', scheduled_at: '2026-10-31T00:00:00Z',
};
const REVIEW = { deletionRequestId: REQ.deletion_request_id, requestedAt: REQ.requested_at, scheduledAt: REQ.scheduled_at };
const RECEIPT = {
  ok: true, userId: REQ.user_id, ...REVIEW, executedAt: '2026-11-01T00:00:00Z',
  stepCount: 7,
  steps: [
    { step: 'erase_canonical_account_media', ok: true },
    { step: 'erase_derived_memory', ok: true },
    { step: 'posts', ok: true, count: 3 },
    { step: 'anonymise_profile', ok: true },
    { step: 'confirm_account_media_before_auth', ok: true },
    { step: 'auth_delete_user', ok: true },
    { step: 'mark_request_completed', ok: true },
  ], warnings: [],
};
const queue = wire({ requests: [REQ] });
const press = async () => fireEvent.press(await screen.findByTestId(`deletion-run-${REQ.user_id}`));
const refresh = async () => act(async () => { screen.getByTestId('deletions-list').props.refreshControl.props.onRefresh(); });
function hold() {
  let release!: (value: Reply) => void;
  const promise = new Promise<Reply>(resolve => { release = resolve; });
  return { promise, release };
}

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockWorkerOn = false;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://admin.test';
  calls.length = 0;
  mockContext = operator;
  mockToken = async () => observedOwnerAccessToken(operator.userId, 'initial');
  setDiscoveryViewerFromSession(operator.userId);
  seedObservedOwnerSession(operator.userId, 'initial');
  reply = init => init.method === 'POST' ? wire(RECEIPT) : queue;
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return reply(init);
  }) as unknown as typeof fetch;
  // Press the destructive button of whatever confirm is shown.
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.find((b) => b.style === 'destructive')?.onPress?.();
  });
});
afterEach(async () => {
  await cleanup();
  alertSpy.mockRestore();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

describe('Account deletions', () => {
  it('a failed read is an error, not "no accounts waiting"', async () => {
    reply = () => wire({}, 503);
    await render(<AdminDeletionRequestsScreen />);
    await screen.findByTestId('deletions-error');
    expect(screen.queryByTestId('deletions-empty')).toBeNull();
  });

  it('says the worker is off and how to turn it on safely', async () => {
    reply = () => wire({ requests: [] });
    await render(<AdminDeletionRequestsScreen />);
    await screen.findByTestId('deletions-empty');
    expect(screen.getByText(/Automatic deletion is OFF/)).toBeTruthy();
    expect(screen.getByText(/Run one request here first/)).toBeTruthy();
  });

  it('says when the worker is on', async () => {
    mockWorkerOn = true;
    reply = () => wire({ requests: [] });
    await render(<AdminDeletionRequestsScreen />);
    await screen.findByTestId('deletions-empty');
    expect(screen.getByText(/Automatic deletion is ON/)).toBeTruthy();
  });

  it('runs a due request only through the confirm, shows every step, and drops the row', async () => {
    await render(<AdminDeletionRequestsScreen />);
    expect(await screen.findByText(/Due now/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`deletion-run-${REQ.user_id}`));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    await screen.findByTestId('deletion-result');
    expect(posts()).toHaveLength(1);
    expect(posts()[0].url).toBe(`https://admin.test/api/admin/deletion-requests/${REQ.user_id}/execute`);
    expect(JSON.parse(String(posts()[0].init.body))).toEqual(REVIEW);
    expect(screen.getByText('Deleted. Every step finished.')).toBeTruthy();
    expect(screen.getByTestId('deletion-step-posts')).toBeTruthy();
    expect(screen.getByTestId('deletion-step-auth_delete_user')).toBeTruthy();
    expect(screen.queryByTestId(`deletion-${REQ.user_id}`)).toBeNull();
  });

  it('cancelling the confirm deletes nothing', async () => {
    alertSpy.mockImplementation(() => {});
    await render(<AdminDeletionRequestsScreen />);
    await fireEvent.press(await screen.findByTestId(`deletion-run-${REQ.user_id}`));
    expect(posts()).toHaveLength(0);
    expect(screen.getByTestId(`deletion-${REQ.user_id}`)).toBeTruthy();
  });

  it('a failed run keeps the row and says why', async () => {
    reply = init => init.method === 'POST' ? wire({ message: 'Account deletion did not complete' }, 500) : queue;
    await render(<AdminDeletionRequestsScreen />);
    await fireEvent.press(await screen.findByTestId(`deletion-run-${REQ.user_id}`));
    await screen.findByText(/Deletion unconfirmed.*Account deletion did not complete/);
    await screen.findByTestId(`deletion-${REQ.user_id}`);
    expect(screen.getByTestId(`deletion-${REQ.user_id}`)).toBeTruthy();
  });

  it.each([{ roleLoaded: false }, { role: 'user' }, { isAuthed: false }, { userId: 'different' }])(
    'withholds the queue without current authority %j', async change => {
      mockContext = { ...operator, ...change };
      await render(<AdminDeletionRequestsScreen />);
      expect(calls).toHaveLength(0);
      expect(screen.queryByTestId(`deletion-${REQ.user_id}`)).toBeNull();
    },
  );

  it.each(['refresh', 'logout', 'demote', 'same user signs in again', 'different account'])(
    'retires the old confirmation on %s', async event => {
      let confirm!: () => void;
      alertSpy.mockImplementation((_t, _m, buttons) => { confirm = buttons[1].onPress; });
      await render(<AdminDeletionRequestsScreen />);
      await press();
      if (event === 'refresh') {
        reply = () => wire({ requests: [{ ...REQ, requested_at: REQ.scheduled_at }] });
        await refresh();
        await screen.findByTestId(`deletion-${REQ.user_id}`);
      } else if (event === 'same user signs in again') {
        await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(operator.userId, 'new')); });
      } else {
        mockContext = { ...operator, ...(
          event === 'logout' ? { isAuthed: false } : event === 'demote' ? { role: 'user' } : { userId: 'another' }
        ) };
        await screen.rerender(<AdminDeletionRequestsScreen />);
        expect(screen.queryByTestId(`deletion-${REQ.user_id}`)).toBeNull();
      }
      await act(async () => { confirm(); });
      expect(posts()).toHaveLength(0);
    },
  );

  it.each([
    [{ ...REQ, deletion_request_id: undefined }],
    [{ ...REQ, status: 'cancelled' }],
    [{ ...REQ, user_id: 'mismatch' }],
    [{ ...REQ, scheduled_at: 'invalid' }],
  ])('does not offer an unverifiable request %j', async bad => {
    reply = () => wire({ requests: [bad] });
    await render(<AdminDeletionRequestsScreen />);
    await screen.findByTestId('deletions-error');
    expect(screen.queryByTestId(`deletion-run-${REQ.user_id}`)).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it('refuses duplicate subjects even with distinct request IDs', async () => {
    reply = () => wire({ requests: [REQ, { ...REQ, deletion_request_id: 'dddddddd-0000-0000-0000-000000000005' }] });
    await render(<AdminDeletionRequestsScreen />);
    await screen.findByTestId('deletions-error');
    expect(screen.queryByTestId(`deletion-run-${REQ.user_id}`)).toBeNull();
  });

  it('blocks dispatch when access is withdrawn during token refresh', async () => {
    await render(<AdminDeletionRequestsScreen />);
    await screen.findByTestId(`deletion-${REQ.user_id}`);
    let finish!: (value: string) => void;
    mockToken = () => new Promise(resolve => { finish = resolve; });
    await press();
    expect(finish).toBeDefined();
    mockContext = { ...operator, role: 'user' };
    await screen.rerender(<AdminDeletionRequestsScreen />);
    await act(async () => { finish(observedOwnerAccessToken(operator.userId, 'initial')); });
    expect(posts()).toHaveLength(0);
    expect(screen.queryByTestId('deletion-result')).toBeNull();
  });

  it('does not restore an older list over a newer review', async () => {
    const old = hold();
    reply = () => old.promise;
    await render(<AdminDeletionRequestsScreen />);
    await waitFor(() => expect(calls).toHaveLength(1));
    reply = () => wire({ requests: [] });
    await refresh();
    await screen.findByTestId('deletions-empty');
    await act(async () => { old.release(queue); });
    expect(screen.queryByTestId(`deletion-${REQ.user_id}`)).toBeNull();
    expect(screen.getByTestId('deletions-empty')).toBeTruthy();
  });

  it('submits a prompt once, reports pending and retires a late receipt on role withdrawal', async () => {
    const held = hold();
    alertSpy.mockImplementation((_t, _m, buttons) => { buttons[1].onPress(); buttons[1].onPress(); });
    reply = init => init.method === 'POST' ? held.promise : queue;
    await render(<AdminDeletionRequestsScreen />);
    await press();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(screen.getByText(/Waiting for deletion confirmation/)).toBeTruthy();
    mockContext = { ...operator, role: 'user' };
    await screen.rerender(<AdminDeletionRequestsScreen />);
    await act(async () => { held.release(wire(RECEIPT)); });
    expect(screen.queryByTestId('deletion-result')).toBeNull();
    expect(screen.queryByTestId(`deletion-${REQ.user_id}`)).toBeNull();
  });

  it.each([
    { userId: undefined }, { userId: 'wrong' }, { deletionRequestId: 'wrong' }, { requestedAt: REQ.scheduled_at },
    { scheduledAt: REQ.requested_at }, { executedAt: 'invalid' }, { ok: false }, { steps: [] },
    { stepCount: 6, steps: RECEIPT.steps.slice(0, -1) }, { stepCount: 8, steps: [...RECEIPT.steps, { step: 'auth_delete_user', ok: false }] },
    { warnings: undefined }, { stepCount: 10 },
    { steps: RECEIPT.steps.map(s => s.step === 'auth_delete_user' ? { ...s, ok: false } : s) },
  ])('never shows success for a mismatched or incomplete receipt %j', async patch => {
    reply = init => init.method === 'POST' ? wire({ ...RECEIPT, ...patch }) : queue;
    await render(<AdminDeletionRequestsScreen />);
    await press();
    await screen.findByText(/Deletion unconfirmed/);
    await screen.findByTestId(`deletion-${REQ.user_id}`);
    expect(screen.queryByTestId('deletion-result')).toBeNull();
    expect(calls.map(c => c.init.method)).toEqual(['GET', 'POST', 'GET']);
  });

  it('reads the authoritative queue after a lost reply without submitting again', async () => {
    reply = init => init.method === 'POST' ? Promise.reject(new Error('lost')) :
      calls.length === 1 ? queue : wire({ requests: [{ ...REQ, deletion_request_id: 'dddddddd-0000-0000-0000-000000000005' }] });
    await render(<AdminDeletionRequestsScreen />);
    await press();
    await screen.findByText(/Deletion unconfirmed/);
    await screen.findByTestId(`deletion-${REQ.user_id}`);
    expect(calls.map(c => c.init.method)).toEqual(['GET', 'POST', 'GET']);
    expect(screen.queryByTestId('deletion-result')).toBeNull();
  });

  it('clears private rows on an admin refusal', async () => {
    reply = init => init.method === 'POST' ? wire({ error: 'forbidden' }, 403) : queue;
    await render(<AdminDeletionRequestsScreen />);
    await press();
    await screen.findByTestId('deletions-error');
    expect(screen.queryByTestId(`deletion-${REQ.user_id}`)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('shows best-effort failures even if the server returned no warnings', async () => {
    const steps = RECEIPT.steps.map(s => s.step === 'posts' ? { ...s, ok: false, error: 'review required' } : s);
    reply = init => init.method === 'POST' ? wire({ ...RECEIPT, steps }) : queue;
    await render(<AdminDeletionRequestsScreen />);
    await press();
    await screen.findByText(/Finished with problems/);
    expect(screen.getByText(/review required/)).toBeTruthy();
    expect(screen.queryByText('Deleted. Every step finished.')).toBeNull();
  });

  it('separates a confirmed completion with cleanup warnings from a clean deletion', async () => {
    reply = init => init.method === 'POST' ? wire({ ...RECEIPT, warnings: ['cleanup requires review'] }) : queue;
    await render(<AdminDeletionRequestsScreen />);
    await press();
    await screen.findByText(/Finished with problems/);
    expect(screen.queryByText('Deleted. Every step finished.')).toBeNull();
    expect(screen.getByText(/cleanup requires review/)).toBeTruthy();
  });
});
