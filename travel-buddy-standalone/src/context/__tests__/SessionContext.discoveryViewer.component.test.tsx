/**
 * SessionProvider — every auth event moves the Discovery viewer scope, BEFORE
 * any screen re-renders. census-discovery §50.
 *
 * WHY THIS IS THE LOAD-BEARING HALF
 * =================================
 * `ForYouTab` and `DiscoveryCategoryTab` seed their first render SYNCHRONOUSLY
 * from `getCachedDiscoveryPlaces`, and `useCommunityDiscovery` does the same
 * from its module cache. A synchronous read at mount runs before any request
 * could say who is asking, so the only thing that can stop it painting the
 * previous account's page is the auth layer telling the viewer scope first.
 * These tests pin that it does — on the initial session, on every auth event
 * (sign-in, account switch, sign-out, expiry), and on an explicit sign-out —
 * and that the caches are cleared INSIDE the auth callback, not in an effect
 * that runs after the screens have already rendered.
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { render, waitFor, act } from '@testing-library/react-native';
import { Text } from 'react-native';

// NOTE: intentionally isolated boundary; the real auth, native storage, routing or API module would start side effects outside this controlled fixture.
jest.mock('../../features/telegraph/outbox/runtime.ts', () => ({ clearTelegraphOutboxForOwner: jest.fn().mockResolvedValue(undefined) }));
import { clearTelegraphOutboxForOwner } from '../../features/telegraph/outbox/runtime.ts';

const mockRole = jest.fn(async () => ({ data: { role: null as string | null } })); const mockRoleSignals: AbortSignal[] = [];
let mockFirstAnswer: string | null = 'user-x'; let mockAuthCallback: ((uid: string | null, sessionId?: string) => void) | null = null;

// NOTE: intentionally exhaustive — services/profile.ts pulls in the API client
// chain at module level, so spreading requireActual would execute it.
jest.mock('../../services/profile.ts', () => ({
  TOKEN_UNAVAILABLE: 'token_unavailable',
  getAccountStatus: jest.fn().mockResolvedValue({ ok: true, status: { status: 'active' } }),
  reactivateAccount: jest.fn().mockResolvedValue({ ok: true }),
}));

// NOTE: intentionally exhaustive — the real module reaches the Supabase auth
// client at import time.
jest.mock('../../services/auth.ts', () => ({
  getSessionUserId: () => Promise.resolve(mockFirstAnswer),
  onAuthChange: (cb: (uid: string | null, sessionId?: string) => void) => {
    mockAuthCallback = cb;
    return () => { mockAuthCallback = null; };
  },
  signOut: jest.fn().mockResolvedValue(undefined),
  ensureProfile: jest.fn().mockResolvedValue(undefined),
}));

// NOTE: intentionally exhaustive — the real module constructs a Supabase client
// at import time.
jest.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: jest.fn().mockResolvedValue({ data: { session: null } }),
      listeners: new Set<unknown>(),
      onAuthStateChange(listener: unknown) {
        this.listeners.add(listener);
        return { data: { subscription: { unsubscribe: () => this.listeners.delete(listener) } } };
      },
    },
    from: () => ({
      select: () => ({
        // Answered without a signal too, so that a request that nobody can end shows in the signals and not as a crash.
        eq: () => ({ maybeSingle: mockRole, abortSignal: (signal: AbortSignal) => { mockRoleSignals.push(signal); return { maybeSingle: mockRole }; } }),
      }),
    }),
  },
}));

// NOTE: intentionally exhaustive — SessionProvider imports these four purely for
// its sign-out / pre-warm side effects, and every one of them reaches the
// Supabase client or the API token chain at module scope.
jest.mock('../../services/circle.ts', () => ({ pauseOnSessionEnd: jest.fn().mockResolvedValue(undefined) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/savedPostsCache.ts', () => ({ clearForUser: jest.fn(), primeSaved: jest.fn() }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/postEngagement.ts', () => ({ fetchMySavedPostIds: jest.fn().mockResolvedValue([]) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/compass.ts', () => ({ clearCachedFeed: jest.fn().mockResolvedValue(undefined) }));

import { _setTestNotifier, createReminder, getReminder } from '../../services/reminders.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { signOut as signOutSdk } from '../../services/auth.ts';
import { postAuthDestination, setPostAuthRedirect, clearPostAuthRedirect } from '../../lib/postAuthRedirect.ts';
import { clearThreadCursors, cursorHeaderValue, noteThreadCursor } from '../../features/telegraph/connection/sequenceCursorStore.ts';
import { SessionProvider, useSession } from '../SessionContext.tsx';
import { useMediaScopeKey } from '../../hooks/useMediaScopeKey.ts';
import {
  currentDiscoveryScope,
  onDiscoveryScopeChange,
  _resetDiscoveryViewerScopeForTests,
} from '../../services/discoveryViewerScope.ts';

let signOutFromUi: (() => Promise<void>) | null = null;
let visibleRole: string | null = null; let visibleRoleLoaded = false;
function Probe() {
  const { userId, signOut, role, roleLoaded } = useSession();
  const mediaScope = useMediaScopeKey();
  visibleRole = role; visibleRoleLoaded = roleLoaded;
  signOutFromUi = signOut;
  return <><Text>{userId ?? 'signed-out'}</Text><Text testID="media-scope">{mediaScope}</Text></>;
}

beforeEach(() => {
  jest.mocked(clearTelegraphOutboxForOwner).mockReset().mockResolvedValue(true);
  mockAuthCallback = null; mockFirstAnswer = 'user-x';
  signOutFromUi = null;
  _resetDiscoveryViewerScopeForTests();
});

async function mountProvider() {
  const utils = await render(<SessionProvider><Probe /></SessionProvider>);
  await waitFor(() => expect(utils.getByText('user-x')).toBeTruthy());
  return utils;
}

describe('SessionProvider → Discovery viewer scope', () => {
  it.each(['user-y', null])('retires an unconsumed invite before publishing %s', async next => {
    await mountProvider();
    setPostAuthRedirect('/invite/unconsumed');
    await act(async () => { mockAuthCallback!('user-x'); });
    expect(postAuthDestination()).toBe('/invite/unconsumed');
    await act(async () => { mockAuthCallback!(next); });
    expect(postAuthDestination()).toBe('/(tabs)');
  });

  it('retains a signed-out invite on first sign-in, including double redirect', async () => {
    await mountProvider();
    await act(async () => { mockAuthCallback!(null); });
    setPostAuthRedirect('/invite/requested');
    await act(async () => { mockAuthCallback!('user-y'); });
    expect(postAuthDestination()).toBe('/invite/requested');
    expect(postAuthDestination()).toBe('/invite/requested');
    clearPostAuthRedirect();
  });

  it('the initial session names the viewer', async () => {
    await mountProvider();
    expect(currentDiscoveryScope().viewer).toBe('u:user-x');
  });

  it('an account switch moves the scope and clears the caches INSIDE the auth callback', async () => {
    await mountProvider();
    const cleared = jest.fn();
    const off = onDiscoveryScopeChange(cleared);

    // Read INSIDE the same synchronous turn as the callback, before React has
    // processed the state update it queued: if the scope moved only in an
    // effect, these would still read user-x and zero.
    let viewerInCallback: string | undefined;
    let clearsInCallback = -1;
    await act(async () => {
      mockAuthCallback!('user-y');
      viewerInCallback = currentDiscoveryScope().viewer;
      clearsInCallback = cleared.mock.calls.length;
    });
    expect(viewerInCallback).toBe('u:user-y');
    expect(clearsInCallback).toBe(1);
    off();
  });

  it('an auth event that says "signed out" (expiry, revocation) moves the scope to anonymous', async () => {
    await mountProvider();
    await act(async () => { mockAuthCallback!(null); });
    expect(currentDiscoveryScope().viewer).toBe('anon');
  });

  it('a same-user refresh updates media credentials while preserving Discovery caches', async () => {
    const ui = await mountProvider();
    const mediaScope = ui.getByTestId('media-scope').props.children;
    const discoveryScope = currentDiscoveryScope();
    const cleared = jest.fn();
    const off = onDiscoveryScopeChange(cleared);
    await act(async () => { mockAuthCallback!('user-x'); });
    expect(cleared).not.toHaveBeenCalled();
    expect(currentDiscoveryScope()).toEqual(discoveryScope);
    expect(ui.getByTestId('media-scope').props.children).not.toEqual(mediaScope);
    off();
  });

  it('the explicit sign-out clears the Discovery caches before the session is torn down', async () => {
    await mountProvider();
    const cleared = jest.fn();
    const off = onDiscoveryScopeChange(cleared);
    setPostAuthRedirect('/invite/unconsumed');
    await act(async () => { await signOutFromUi!(); });
    expect(postAuthDestination()).toBe('/(tabs)');
    expect(currentDiscoveryScope().viewer).toBe('anon');
    expect(cleared).toHaveBeenCalled();
    off();
  });
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { supabase } from '../../lib/supabase.ts';
it.each(['user-y', null])('clears old Telegraph text on auth transition to %s', async next => {
  const ui = await mountProvider();
  await AsyncStorage.setItem('telegraph_suggestions_unopened', 'old text');
  await act(async () => { mockAuthCallback!(next); });
  await waitFor(() => expect(ui.getByText(next ?? 'signed-out')).toBeTruthy());
  expect(await AsyncStorage.getItem('telegraph_suggestions_unopened')).toBeNull();
});

describe('Layover device cache boundary', () => {
  it('a direct account switch clears private Layover data before the new account is published', async () => {
    const ui = await mountProvider();
    await AsyncStorage.setItem('layover.experience.v1:old-session', 'private');
    await AsyncStorage.setItem('theme', 'dark');
    await act(async () => { mockAuthCallback!('user-y'); });
    await waitFor(() => expect(ui.getByText('user-y')).toBeTruthy());
    expect(await AsyncStorage.getItem('layover.experience.v1:old-session')).toBeNull();
    expect(await AsyncStorage.getItem('theme')).toBe('dark');
  });
  it('same-user refresh preserves the offline return plan; explicit sign-out clears it', async () => {
    await mountProvider();
    await AsyncStorage.setItem('layover.return-route.v1.old-session', 'private');
    await act(async () => { mockAuthCallback!('user-x'); });
    expect(await AsyncStorage.getItem('layover.return-route.v1.old-session')).toBe('private');
    await act(async () => { await signOutFromUi!(); });
    expect(await AsyncStorage.getItem('layover.return-route.v1.old-session')).toBeNull();
  });
});


it('the viewer change observes an empty Telegraph cursor header even before cleanup finishes', async () => {
  await mountProvider();
  clearThreadCursors();
  const seen: Array<string|null> = [];
  const off = onDiscoveryScopeChange(() => seen.push(cursorHeaderValue()));
  try {
    noteThreadCursor('old-thread', 71);
    await act(async () => { mockAuthCallback!('user-x'); });
    expect(cursorHeaderValue()).toBe('old-thread:71');
    await act(async () => { mockAuthCallback!('user-y'); });
    expect(seen).toEqual([null]);
    noteThreadCursor('other-thread', 8);
    await act(async () => { mockAuthCallback!(null); });
    expect(seen).toEqual([null,null]);
    expect(cursorHeaderValue()).toBeNull();
  } finally { off(); clearThreadCursors(); }
});

it('waits for the old account outbox erase before publishing the replacement account', async () => {
  const view = await mountProvider();
  let release!: () => void;
  jest.mocked(clearTelegraphOutboxForOwner).mockReturnValue(new Promise<boolean>((resolve) => { release = () => resolve(true); }));
  await act(async () => { mockAuthCallback!('replacement'); });
  expect(clearTelegraphOutboxForOwner).toHaveBeenCalledWith('user-x');
  // Repeated SDK events must not publish early while the erase is pending.
  await act(async () => { mockAuthCallback!('replacement'); });
  expect(view.queryByText('replacement')).toBeNull();
  // Request fences move immediately, even while encrypted storage is being erased.
  expect(currentDiscoveryScope().viewer).toBe('u:replacement');
  await act(async () => { release(); });
  await waitFor(() => expect(view.getByText('replacement')).toBeTruthy());
});

it('continues account replacement on a secure erase failure with old requests already fenced', async () => {
  const view = await mountProvider();
  jest.mocked(clearTelegraphOutboxForOwner).mockRejectedValue(new Error('Keychain locked'));
  await act(async () => { mockAuthCallback!('replacement'); });
  await waitFor(() => expect(view.getByText('replacement')).toBeTruthy());
  expect(currentDiscoveryScope().viewer).toBe('u:replacement');
  expect(clearTelegraphOutboxForOwner).toHaveBeenCalledWith('user-x');
});

it.each(['user-y', 'user-x'])('does not finish an outgoing logout against a new session for %s during cleanup', async next => {
  const ui = await mountProvider();
  await act(async () => { mockAuthCallback!('user-x', 'initial'); });
  jest.mocked(signOutSdk).mockClear();
  let resume!: () => void;
  let entered!: () => void;
  const suspended = new Promise<void>(resolve => { entered = resolve; });
  jest.mocked(clearTelegraphOutboxForOwner).mockImplementationOnce(async () => {
    entered();
    await new Promise<void>(resolve => { resume = resolve; });
    return true;
  });
  await act(async () => {
    const signOut = signOutFromUi!();
    await suspended;
    mockAuthCallback!(next, 'new');
    resume();
    await signOut;
  });
  expect(signOutSdk).not.toHaveBeenCalled();
  expect(ui.getByText(next)).toBeTruthy();
  expect(currentDiscoveryScope().viewer).toBe('u:' + next);
});

it('reads the role again after a start without a server, and only then lets the admin pages open', async () => {
  jest.useFakeTimers();
  try {
    const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    // What the library answers when a request failed: it does not throw.
    mockRole.mockResolvedValue({ data: null, error: { message: 'TypeError: Network request failed' } } as never);
    await render(<SessionProvider><Probe /></SessionProvider>);
    await wait(1_000);
    expect(visibleRole).toBeNull();
    mockRole.mockResolvedValue({ data: { role: 'admin' } });
    await wait(1_000);
    expect(visibleRole).toBe('admin');
    const asked = mockRole.mock.calls.length;
    await wait(300_000);
    expect(mockRole).toHaveBeenCalledTimes(asked);
  } finally {
    mockRole.mockReset().mockResolvedValue({ data: { role: null } });
    jest.useRealTimers();
  }
});

it('keeps the role that a later read gave when the first one fails at last', async () => {
  jest.useFakeTimers();
  try {
    const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    mockRoleSignals.length = 0;
    let fail!: () => void;
    mockRole.mockImplementationOnce(() => new Promise(resolve => {
      fail = () => resolve({ data: null, error: { message: 'TypeError: Network request failed' } } as never);
    }));
    mockRole.mockResolvedValue({ data: { role: 'admin' } });
    await render(<SessionProvider><Probe /></SessionProvider>);
    await wait(17_100); // 15 seconds without an answer, then 2 until it is asked again
    expect(visibleRole).toBe('admin');
    await act(async () => { fail(); });
    expect(visibleRole).toBe('admin');
    expect(mockRoleSignals.map(signal => signal.aborted)).toEqual([true, false]); // the request without an answer was ended
  } finally {
    mockRole.mockReset().mockResolvedValue({ data: { role: null } });
    jest.useRealTimers();
  }
});

it('does not take a request that it ended itself for the answer that there is no role', async () => {
  jest.useFakeTimers();
  try {
    const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    mockRoleSignals.length = 0;
    // As the real client: an ended request answers with an error.
    mockRole.mockImplementationOnce(() => new Promise(resolve => {
      const signal = mockRoleSignals[mockRoleSignals.length - 1]!;
      signal.addEventListener('abort', () => resolve({ data: null, error: { message: 'AbortError' } } as never));
    }));
    mockRole.mockResolvedValue({ data: { role: 'admin' } });
    await render(<SessionProvider><Probe /></SessionProvider>);
    await wait(15_500);
    expect([visibleRole, visibleRoleLoaded]).toEqual([null, false]); // an admin page still waits; it would send them home
    await wait(2_000);
    expect([visibleRole, visibleRoleLoaded]).toEqual(['admin', true]);
  } finally {
    mockRole.mockReset().mockResolvedValue({ data: { role: null } });
    jest.useRealTimers();
  }
});

it('discards the previous viewer’s late admin role after a switch', async () => {
  let finish!: () => void;
  mockRole.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ data: { role: 'admin' } });
  }));
  const ui = await mountProvider();
  await act(async () => { mockAuthCallback!('user-y'); });
  await waitFor(() => expect(ui.getByText('user-y')).toBeTruthy());
  await act(async () => { finish(); });
  expect(visibleRole).toBeNull();
});

it('reconciles personal alerts at startup, switch, return and logout through the session provider', async () => {
  const native = new Map([['legacy-notice', 'rem_old_entry']]);
  let next = 0;
  _setTestNotifier({
    async scheduleAt(_date, content) {
      const id = 'os-' + ++next;
      native.set(id, String(content.data?.reminderId));
      return id;
    },
    async pending() { return new Map(native); },
    async cancel(id) { if (id) native.delete(id); },
  });
  seedObservedOwnerSession('user-x', 'one');
  try {
    await mountProvider();
    await waitFor(() => expect(native.size).toBe(0));
    const r = await createReminder({ title: 'fixture', remindAt: new Date(Date.now() + 3600000).toISOString(), targetType: 'custom' });
    expect([...native.values()]).toEqual([r.id]);
    await act(async () => {
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('user-y', 'two'));
      mockAuthCallback!('user-y', 'two');
    });
    await waitFor(() => expect(native.size).toBe(0));
    expect(await getReminder(r.id)).toBeNull();
    await act(async () => {
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('user-x', 'three'));
      mockAuthCallback!('user-x', 'three');
    });
    await waitFor(() => expect([...native.values()]).toEqual([r.id]));
    expect((await getReminder(r.id))?.notificationId).not.toBe(r.notificationId);
    await act(async () => {
      emitObservedAuthEvent('SIGNED_OUT', null);
      mockAuthCallback!(null);
    });
    await waitFor(() => expect(native.size).toBe(0));
  } finally {
    _setTestNotifier(null);
    disposeObservedOwnerSession();
  }
});

it('keeps the record that a share may run when the first answer was "nobody" and the same person follows, until sign-out', async () => {
  mockFirstAnswer = null; // the refresh failed
  const key = 'layover.mayShare.v1:s', record = JSON.stringify({ account: 'u:user-x', until: new Date(Date.now() + 3600000).toISOString() });
  for (const [next, kept] of [['user-x', record], ['user-y', null]] as const) {
    await AsyncStorage.setItem(key, record);
    const ui = await render(<SessionProvider><Probe /></SessionProvider>);
    await act(async () => { mockAuthCallback!(null); }); // INITIAL_SESSION without a session
    await act(async () => { mockAuthCallback!(next); });
    await waitFor(() => expect(ui.getByText(next)).toBeTruthy());
    expect(await AsyncStorage.getItem(key)).toBe(kept);
    await act(async () => { await signOutFromUi!(); });
    expect(await AsyncStorage.getItem(key)).toBeNull();
    await act(async () => { ui.unmount(); });
  }
});

describe('pending Safe Return share starts and route check-ins when a login ends without signOut', () => {
  const arrivals = '@travel_buddy/pending_checkpoint_arrivals';
  const mine = 'safeReturn.start.user-x';
  const anothers = 'safeReturn.start.other-user';
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  beforeEach(async () => {
    for (const key of [mine, anothers]) await SecureStore.setItemAsync(key, 'pending');
    await AsyncStorage.removeItem('@travel_buddy/logins_to_clear_v1'); // the logins of the case before are not of this phone
    await AsyncStorage.setItem(arrivals, '["stop-1"]');
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    jest.mocked(supabase.auth.getSession).mockReset().mockResolvedValue({ data: { session: null }, error: null });
    for (const key of [mine, anothers]) await SecureStore.deleteItemAsync(key);
    await AsyncStorage.removeItem(arrivals);
  });

  it.each([null, 'user-y'])('forgets those of the outgoing account only, on a change to %s', async next => {
    await mountProvider();
    await act(async () => { mockAuthCallback!(next); });
    await waitFor(async () => expect(await SecureStore.getItemAsync(mine)).toBeNull());
    expect(await SecureStore.getItemAsync(anothers)).toBe('pending');
    await waitFor(async () => expect(await AsyncStorage.getItem(arrivals)).toBeNull());
  });

  it('the next account is not shown before the queued check-ins are gone', async () => {
    const ui = await mountProvider();
    const remove = jest.mocked(AsyncStorage.removeItem).getMockImplementation()!;
    let finish!: () => void;
    jest.mocked(AsyncStorage.removeItem).mockImplementation(async (key, ...rest) => {
      if (key === arrivals) await new Promise<void>(resolve => { finish = resolve; });
      return remove(key, ...rest);
    });
    try {
      await act(async () => { mockAuthCallback!('user-y'); });
      await settle();
      expect(ui.queryByText('user-y')).toBeNull();
      jest.mocked(AsyncStorage.removeItem).mockImplementation(remove);
      await act(async () => { finish(); });
    } finally { jest.mocked(AsyncStorage.removeItem).mockImplementation(remove); }
  });

  it('keeps them through a token refresh and a new login of the same person', async () => {
    await mountProvider();
    await act(async () => { mockAuthCallback!('user-x', 'one'); });
    await act(async () => { mockAuthCallback!('user-x', 'one'); });
    await act(async () => { mockAuthCallback!('user-x', 'two'); });
    await settle();
    expect(await SecureStore.getItemAsync(mine)).toBe('pending');
    expect(await AsyncStorage.getItem(arrivals)).toBe('["stop-1"]');
  });

  it('keeps them when a refresh fails and the saved login remains', async () => {
    const ui = await mountProvider();
    // The SDK answers this while the login is still saved. After a real end it answers without an error.
    jest.mocked(supabase.auth.getSession).mockClear().mockResolvedValue({ data: { session: null }, error: new AuthRetryableFetchError('offline', 0) });
    await act(async () => { mockAuthCallback!(null); });
    await settle();
    expect(supabase.auth.getSession).toHaveBeenCalled();
    await act(async () => { mockAuthCallback!('user-x'); });
    await waitFor(() => expect(ui.getByText('user-x')).toBeTruthy());
    await settle();
    expect(await SecureStore.getItemAsync(mine)).toBe('pending');
    expect(await AsyncStorage.getItem(arrivals)).toBe('["stop-1"]');
  });

  it('keeps them when the same person is signed in again before the check answers', async () => {
    await mountProvider();
    jest.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: observedOwnerSession('user-x', 'two') }, error: null });
    await act(async () => { mockAuthCallback!(null); mockAuthCallback!('user-x', 'two'); });
    await settle();
    expect(await SecureStore.getItemAsync(mine)).toBe('pending');
    expect(await AsyncStorage.getItem(arrivals)).toBe('["stop-1"]');
  });

  // Last in this file: a store that never answers also holds every later change of these records.
  it.each(['fails', 'never answers'])('the next account is shown when the store %s', async how => {
    const ui = await mountProvider();
    const remove = SecureStore.deleteItemAsync;
    let asked = false;
    jest.spyOn(SecureStore, 'deleteItemAsync').mockImplementation(async (key, ...rest) => {
      if (key !== mine) return remove(key, ...rest);
      asked = true;
      if (how === 'fails') throw new Error('locked');
      return new Promise<void>(() => {});
    });
    await act(async () => { mockAuthCallback!('user-y'); });
    await waitFor(() => expect(ui.getByText('user-y')).toBeTruthy());
    expect(asked).toBe(true);
  });
});
