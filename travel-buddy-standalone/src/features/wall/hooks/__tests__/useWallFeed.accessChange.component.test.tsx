/**
 * The Wall's saved first page belongs to one account and to the access it had.
 *
 * Where a Wall is not focus-governed (`roam_v2_for_you_enabled` off) its first
 * page is kept on the device for up to 24 h and painted when the first request
 * fails. It was stored by mode alone: no account, and no removal on a block.
 * Real: the hook, the store, blocks, mutes, follows. Synthetic: wallApi, fetch,
 * storage and accounts. A remount stands for a relaunch, since the hook keeps
 * nothing across one. Run with: pnpm test:component
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';

jest.mock('../../../../lib/supabase.ts', () => require('../../../../services/__tests__/observedAuthStub.ts'));
// NOTE: exhaustive by design; the two network calls the hook and its store make.
jest.mock('../../services/wallApi', () => ({
  fetchWall: jest.fn(),
  revalidateCachedObjects: jest.fn(async () => ({ ok: false, error: 'offline' })),
}));

import { useWallFeed } from '../useWallFeed.ts';
import { fetchWall, revalidateCachedObjects } from '../../services/wallApi.ts';
import { revalidateFirstPageCache } from '../../services/wallPrefetch.ts';
import { forgetWallPerson } from '../../services/wallFirstPageAccess.ts';
import { blockUser } from '../../../../services/blocks.ts';
import { muteUser } from '../../../../services/mutes.ts';
import { unfollowUser } from '../../../../services/follows.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../../../services/apiToken.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
import { observedOwnerAccessToken } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';

const wall = fetchWall as jest.Mock;
const revalidate = revalidateCachedObjects as jest.Mock;
const post = (id: string, authorId?: string) => ({
  projectionId: id, objectType: 'social_post', canonicalObjectId: `post-${id}`,
  publishedAt: '2026-12-18T00:00:00.000Z', visibility: 'public', actions: [],
  ...(authorId ? { actor: { id: authorId, displayName: id } } : {}),
});
const online = (items: object[]) => wall.mockResolvedValue({ ok: true, degraded: false, data: { mode: 'following', liveForYou: [], items, generatedAt: 'now' } });
const offline = () => wall.mockResolvedValue({ ok: false, error: 'offline' });
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
const signIn = (id: string) => act(async () => { setDiscoveryViewerFromSession(id); });
/** Open the Wall, let it answer, read what is on screen, close it. */
async function open() {
  const view = await renderHook(() => useWallFeed('following'));
  await waitFor(() => expect(view.result.current.loading).toBe(false)); await settle();
  const seen = { ids: view.result.current.items.map((i) => i.projectionId), stale: view.result.current.stale };
  await view.unmount();
  return seen;
}
const realFetch = globalThis.fetch;
beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  await AsyncStorage.clear();
  revalidate.mockReset().mockResolvedValue({ ok: false, error: 'offline' });
  await act(async () => { _resetDiscoveryViewerScopeForTests(); });
  await signIn('viewer-a');
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: { access_token: observedOwnerAccessToken('viewer-a', 's'), expires_at: 4102444800 } } }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
  } } as any);
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ blocked: true, muted: true, following: false, userId: 'user-c' }) })) as any;
  online([post('casey', 'user-c'), post('dana', 'user-d')]);
  expect((await open()).ids).toEqual(['casey', 'dana']);
  offline();
});
afterEach(() => { globalThis.fetch = realFetch; _resetTestSupabase(); });

it('opens the saved page offline, labelled, when nothing changed (positive control)', async () => {
  expect(await open()).toEqual({ ids: ['casey', 'dana'], stale: true });
});

it.each([['block', blockUser], ['mute', muteUser], ['unfollow', unfollowUser]] as const)(
  'after a %s, only that person is gone from the saved page', async (_name, change) => {
    await act(async () => { expect((await change('user-c')).ok).toBe(true); }); await settle();
    expect(await open()).toEqual({ ids: ['dana'], stale: true });
  });

it('never shows one account the page another account saved, and keeps it out on the way back', async () => {
  await signIn('viewer-b');
  expect((await open()).ids).toEqual([]);
  online([post('eli', 'user-e')]); await open(); offline();
  expect((await open()).ids).toEqual(['eli']);
  await signIn('viewer-a');
  expect((await open()).ids).toEqual([]);
  online([post('dana', 'user-d')]); await open(); offline();
  expect((await open()).ids).toEqual(['dana']); // restored access
});

it('a launch that has not learned who is signed in neither shows nor destroys the page', async () => {
  await act(async () => { _resetDiscoveryViewerScopeForTests(); });
  expect((await open()).ids).toEqual([]);
  await signIn('viewer-a');
  expect((await open()).ids).toEqual(['casey', 'dana']);
});

it('a check answered after an account change cannot save the old page for the new account', async () => {
  let answer!: (value: unknown) => void;
  revalidate.mockImplementation(() => new Promise((r) => { answer = r; }));
  const pending = revalidateFirstPageCache('following'); await settle();
  await signIn('viewer-b');
  answer({ ok: true, eligibleObjectIds: ['post-dana'] });
  expect(await pending).toBeNull();
  revalidate.mockResolvedValue({ ok: false, error: 'offline' });
  expect((await open()).ids).toEqual([]);
});

it('two concurrent removals cannot put the first person back into the offline page', async () => {
  await Promise.all([forgetWallPerson('user-c'), forgetWallPerson('user-d')]);
  expect((await open()).ids).toEqual([]);
});
