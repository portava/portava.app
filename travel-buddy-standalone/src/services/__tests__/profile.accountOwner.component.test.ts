import { getAccountDeletionRequest, deactivateAccount, reactivateAccount, requestAccountDeletion, cancelAccountDeletion } from '../profile.ts';
import { captureMessagingOwnerRequest } from '../messagingOwnerRequest.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession } from './observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — synthetic SDK events feed the real session observer.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentionally exhaustive — only the transport that obtains a fresh token is synthetic.
jest.mock('../apiToken.ts', () => ({
  freshToken: async () => require('./observedOwnerSessionFixture.ts').observedOwnerAccessToken('owner-a', 'session-a'),
}));

const originalFetch = global.fetch;
const origin = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('owner-a');
  seedObservedOwnerSession('owner-a', 'session-a');
});
afterEach(() => {
  if (origin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = origin;
  global.fetch = originalFetch;
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

describe.each([
  { action: deactivateAccount, key: 'deactivated', path: 'deactivate', method: 'POST' },
  { action: reactivateAccount, key: 'reactivated', path: 'reactivate', method: 'POST' },
  { action: requestAccountDeletion, key: 'deletionScheduled', path: 'delete-request', method: 'POST' },
  { action: cancelAccountDeletion, key: 'cancelled', path: 'delete-request', method: 'DELETE' },
])('$key', ({ action, key, path, method }) => {
  it('requires the matching acknowledgement even on HTTP 200', async () => {
    const owner = captureMessagingOwnerRequest()!;
    expect(owner).toBeTruthy();
    let confirmed = false;
    global.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ ok: true, [key]: confirmed }),
    } as Response));
    expect((await action(owner)).ok).toBe(false);
    confirmed = true;
    expect((await action(owner)).ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith('https://api.test/api/me/' + path, expect.objectContaining({ method }));
  });

  it('does not send a retained confirmation for the next viewer', async () => {
    const owner = captureMessagingOwnerRequest()!;
    global.fetch = jest.fn();
    setDiscoveryViewerFromSession('owner-b');
    expect((await action(owner)).ok).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('rejects a late acknowledgement after the same person signs back in', async () => {
    const owner = captureMessagingOwnerRequest()!;
    const json = jest.fn(async () => {
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a', 'session-b'));
      return { [key]: true };
    });
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json } as unknown as Response));
    expect((await action(owner)).ok).toBe(false);
    expect(json).toHaveBeenCalledTimes(1);
  });
});

it('keeps an in-progress cycle separate from a cancellable request', async () => {
  global.fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({ inProgress: true, pending: false, scheduledAt: null }),
  } as Response));
  const result = await getAccountDeletionRequest(captureMessagingOwnerRequest()!);
  expect(result).toEqual({ ok: true, data: { inProgress: true, pending: false, scheduledAt: null } });
});
