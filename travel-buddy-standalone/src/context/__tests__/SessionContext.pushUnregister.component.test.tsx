/**
 * SessionProvider.signOut unregisters this device's push token BEFORE the
 * session is torn down — TM-social, PLAT-F20.
 *
 * DELETE /me/devices/:id is authorised by the OUTGOING user's bearer token, so
 * it must run before services/auth.signOut clears the session; after it, the
 * request could not be authorised and the row (and the previous account's
 * pushes to this device) would survive. It is also best-effort: a failed
 * unregister must never stop the sign-out.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { scopedTelegraphCacheKey, telegraphCacheKey } from '../../services/telegraphSuggestionCache.ts';
import * as SecureStore from 'expo-secure-store';
import { render, waitFor, act } from '@testing-library/react-native';
import { Text } from 'react-native';

const mockOrder: string[] = [];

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
  getSessionUserId: () => Promise.resolve('user-x'),
  onAuthChange: () => () => {},
  signOut: jest.fn(async () => { mockOrder.push('auth.signOut'); }),
  ensureProfile: jest.fn().mockResolvedValue(undefined),
}));
// NOTE: intentionally exhaustive — the real module constructs a Supabase client
// at import time.
jest.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { getSession: jest.fn().mockResolvedValue({ data: { session: null } }) },
    from: () => ({ select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: () => Promise.resolve({ data: { role: null } }) }) }) }) }),
  },
}));
// NOTE: intentionally exhaustive — sign-out side-effect modules that reach the
// Supabase client or the API token chain at module scope.
jest.mock('../../services/circle.ts', () => ({ pauseOnSessionEnd: jest.fn().mockResolvedValue(undefined) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/savedPostsCache.ts', () => ({ clearForUser: jest.fn(), primeSaved: jest.fn() }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/postEngagement.ts', () => ({ fetchMySavedPostIds: jest.fn().mockResolvedValue([]) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/compass.ts', () => ({ clearCachedFeed: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../services/pushTokenService.ts', () => ({
  ...jest.requireActual('../../services/pushTokenService.ts'),
  unregisterPushDeviceOnSignOut: jest.fn(async () => { mockOrder.push('unregister'); return 'removed'; }),
}));

import { SessionProvider, useSession } from '../SessionContext.tsx';
import { unregisterPushDeviceOnSignOut } from '../../services/pushTokenService.ts';

let signOutFromUi: (() => Promise<void>) | null = null;
function Probe() {
  const { userId, signOut } = useSession();
  signOutFromUi = signOut;
  return <Text>{userId ?? 'signed-out'}</Text>;
}

async function mountProvider() {
  const utils = await render(<SessionProvider><Probe /></SessionProvider>);
  await waitFor(() => expect(utils.getByText('user-x')).toBeTruthy());
  return utils;
}

jest.setTimeout(20000);

describe('SessionProvider.signOut → push device unregistration', () => {
  beforeEach(() => { mockOrder.length = 0; jest.clearAllMocks(); });

  it('unregisters the device before the auth session is torn down', async () => {
    const utils = await mountProvider();
    await act(async () => { await signOutFromUi!(); });
    expect(unregisterPushDeviceOnSignOut).toHaveBeenCalledTimes(1);
    expect(mockOrder).toEqual(['unregister', 'auth.signOut']);
    await waitFor(() => expect(utils.getByText('signed-out')).toBeTruthy());
  });

  it('a failed unregister never blocks sign-out', async () => {
    (unregisterPushDeviceOnSignOut as jest.Mock).mockImplementationOnce(async () => { mockOrder.push('unregister'); throw new Error('offline'); });
    const utils = await mountProvider();
    await act(async () => { await signOutFromUi!(); });
    expect(mockOrder).toEqual(['unregister', 'auth.signOut']);
    await waitFor(() => expect(utils.getByText('signed-out')).toBeTruthy());
  });
});

describe('Telegraph cleanup without a mounted suggestion tray', () => {
  const old = telegraphCacheKey('never-opened');
  const another = scopedTelegraphCacheKey('never-opened', 'other-viewer');
  beforeEach(async () => {
    mockOrder.length = 0;
    await AsyncStorage.clear();
    await AsyncStorage.multiSet([[old, 'private title'], [another, 'scoped'], ['unrelated', 'kept']]);
  });
  afterEach(async () => { jest.restoreAllMocks(); await AsyncStorage.clear(); });

  it('erases legacy text at startup and again at logout without touching other accounts', async () => {
    await mountProvider();
    await waitFor(async () => expect(await AsyncStorage.getItem(old)).toBeNull());
    await AsyncStorage.setItem(old, 'late legacy text');
    await act(async () => { await signOutFromUi!(); });
    expect(await AsyncStorage.getItem(old)).toBeNull();
    expect(await AsyncStorage.getItem(another)).toBe('scoped');
    expect(await AsyncStorage.getItem('unrelated')).toBe('kept');
  });

  it('keeps sign-in and sign-out usable when listing storage keys fails', async () => {
    const keys = jest.spyOn(AsyncStorage, 'getAllKeys').mockRejectedValue(new Error('storage unavailable'));
    await mountProvider();
    expect(keys).toHaveBeenCalled();
    keys.mockClear();
    await act(async () => { await signOutFromUi!(); });
    expect(keys).toHaveBeenCalled();
    expect(mockOrder).toEqual(['unregister', 'auth.signOut']);
  });
});

describe('pending Safe Return share starts', () => {
  const mine = 'safeReturn.start.user-x';
  const anothers = 'safeReturn.start.other-user';
  beforeEach(async () => {
    mockOrder.length = 0;
    await SecureStore.setItemAsync(mine, '{"sessionId":"s","starts":{}}');
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    for (const key of [mine, anothers]) await SecureStore.deleteItemAsync(key);
  });

  it('none of this account outlives its sign-out', async () => {
    await SecureStore.setItemAsync(anothers, 'kept');
    await mountProvider();
    expect(await SecureStore.getItemAsync(mine)).not.toBeNull();
    await act(async () => { await signOutFromUi!(); });
    await waitFor(async () => expect(await SecureStore.getItemAsync(mine)).toBeNull());
    expect(await SecureStore.getItemAsync(anothers)).toBe('kept');
  });

  it.each(['fails', 'never answers'])('sign-out goes on when the store %s', async how => {
    const utils = await mountProvider();
    const remove = SecureStore.deleteItemAsync;
    let asked = false;
    jest.spyOn(SecureStore, 'deleteItemAsync').mockImplementation(async (key, ...rest) => {
      if (key !== mine) return remove(key, ...rest);
      asked = true;
      if (how === 'fails') throw new Error('locked');
      return new Promise<void>(() => {});
    });
    await act(async () => { await signOutFromUi!(); });
    await waitFor(() => expect(utils.getByText('signed-out')).toBeTruthy());
    expect(mockOrder).toEqual(['unregister', 'auth.signOut']);
    expect(asked).toBe(true);
  });
});
