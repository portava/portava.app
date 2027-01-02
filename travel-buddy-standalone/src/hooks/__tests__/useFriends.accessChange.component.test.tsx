/**
 * Removing a friend is a loss of access, like an unfollow: friends-only events
 * and media leave the next answer, so nothing cached before it may be painted.
 * The removal must also still report success. The hook treats a moved access
 * epoch as "the account changed", so the two can undo each other.
 *
 * Synthetic accounts and fetch. Run with: pnpm test:component
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, render } from '@testing-library/react-native';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));

import { useFriendStatus, useMyFriends } from '../useFriends.ts';
import { mapCache } from '../../features/map/cache/mapCache.ts';
import { placeObject } from '../../__fixtures__/mapEntities.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';
import { _resetDiscoveryViewerScopeForTests, currentDiscoveryScope, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
const SCOPE = 'account:viewer-a|16.000,108.000|z12.0|r50.0|events|';
let friends: boolean;
let deleteStatus: number;
let beforeDelete: () => Promise<void>;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  friends = true; deleteStatus = 200; beforeDelete = async () => {};
  await AsyncStorage.clear();
  await act(async () => { _resetDiscoveryViewerScopeForTests(); setDiscoveryViewerFromSession('viewer-a'); });
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: { access_token: observedOwnerAccessToken('viewer-a', 's'), expires_at: 4102444800 } } }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
  } } as any);
  globalThis.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === 'DELETE') {
      await beforeDelete();
      if (deleteStatus === 200) friends = false;
      return { ok: deleteStatus === 200, status: deleteStatus, json: async () => ({ status: 'removed', friendId: 'user-c' }) };
    }
    const body = path.endsWith('/friend-status') ? { status: friends ? 'friends' : 'none' }
      : { friends: friends ? [{ id: 'user-c', name: 'Casey' }] : [] };
    return { ok: true, status: 200, json: async () => body };
  }) as any;
  await mapCache.write('place_intel', SCOPE, [placeObject({ id: 'event:friends-only', kind: 'event' })]);
});
afterEach(() => { globalThis.fetch = realFetch; _resetTestSupabase(); });

let profile: ReturnType<typeof useFriendStatus>;
let list: ReturnType<typeof useMyFriends>;
function Profile() { profile = useFriendStatus('user-c'); return null; }
function List() { list = useMyFriends(); return null; }

it.each([
  ['profile', Profile, () => profile.remove()],
  ['friends list', List, () => list.remove('user-c')],
] as const)('from the %s: reports success, moves the access epoch and drops the stored map copy', async (_name, Surface, remove) => {
  await render(<Surface />); await settle();
  const before = currentDiscoveryScope();
  let result: any;
  await act(async () => { result = await remove(); }); await settle();
  expect(result.ok).toBe(true);
  expect(currentDiscoveryScope()).toEqual({ viewer: before.viewer, epoch: before.epoch + 1 });
  expect(await mapCache.read('place_intel', SCOPE)).toBeNull();
  if (Surface === Profile) expect(profile.status).toBe('none'); else expect(list.data).toEqual([]);
});

it('still counts when the profile was left before the reply', async () => {
  const view = await render(<Profile />); await settle();
  let release!: () => void;
  beforeDelete = () => new Promise<void>((r) => { release = r; });
  let pending: Promise<unknown>;
  await act(async () => { pending = profile.remove(); }); await settle();
  await view.unmount();
  await act(async () => { release(); await pending; }); await settle();
  expect(await mapCache.read('place_intel', SCOPE)).toBeNull();
});

it('a refused removal keeps the friend, the epoch and the copy (positive control)', async () => {
  await render(<Profile />); await settle();
  deleteStatus = 503;
  const before = currentDiscoveryScope().epoch;
  await act(async () => { expect((await profile.remove()).ok).toBe(false); }); await settle();
  expect(profile.status).toBe('friends');
  expect(currentDiscoveryScope().epoch).toBe(before);
  expect(await mapCache.read('place_intel', SCOPE)).not.toBeNull();
});
