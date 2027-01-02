/**
 * A person picked from search does not come back as a "recent" after a block.
 *
 * Global search keeps the viewer's own picks on the device for 30 days and
 * offers them when the field is empty, offline included. The server drops a
 * blocked person from its own recents; the device copy had no such step.
 * Real: the recents store, its codec and the block service. Synthetic: storage,
 * fetch and accounts.
 */
jest.mock('../../../../lib/supabase.ts', () => require('../../../../services/__tests__/observedAuthStub.ts'));

import { blockUser } from '../../../../services/blocks.ts';
import { unfollowUser } from '../../../../services/follows.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../../../services/apiToken.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
import { observedOwnerAccessToken } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';
import {
  _resetLocalRecentsAccountForTests, attachLocalRecents, bindLocalRecentsAccount, clearLocalZeroState,
  detachLocalRecents, flushLocalRecents, localZeroState, recordLocalSelection, type LocalZeroStatePolicy,
} from '../localZeroState.ts';

const SEARCH: LocalZeroStatePolicy = { context: 'global_search', privacyClass: 'public', maxSuggestions: 8 };
const pick = (entityType: 'user' | 'city', id: string, label: string): any => ({
  id: `s:${id}`, type: 'entity', context: 'global_search', label, entityType, entityId: id,
  action: { type: 'open_entity', entityType, entityId: id }, source: 'canonical', policyVersion: 'input-2026-08',
});
const disk = new Map<string, string>();
const storage = {
  getItem: async (k: string) => disk.get(k) ?? null,
  setItem: async (k: string, v: string) => { disk.set(k, v); },
  removeItem: async (k: string) => { disk.delete(k); },
};
const labels = () => localZeroState(SEARCH).map((s) => s.label);
/** The process is gone; the device copy is all there is. */
async function relaunch() {
  await flushLocalRecents();
  detachLocalRecents(); clearLocalZeroState(); _resetLocalRecentsAccountForTests();
  await attachLocalRecents(storage); bindLocalRecentsAccount('viewer-a');
}

const realFetch = globalThis.fetch;
beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  disk.clear(); clearLocalZeroState(); _resetLocalRecentsAccountForTests();
  _resetDiscoveryViewerScopeForTests(); setDiscoveryViewerFromSession('viewer-a');
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: { access_token: observedOwnerAccessToken('viewer-a', 's'), expires_at: 4102444800 } } }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
  } } as any);
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ blocked: true, userId: 'user-c', following: false }) })) as any;
  await attachLocalRecents(storage); bindLocalRecentsAccount('viewer-a');
  recordLocalSelection(SEARCH, pick('user', 'user-c', 'Casey'));
  recordLocalSelection(SEARCH, pick('user', 'user-d', 'Dana'));
  recordLocalSelection(SEARCH, pick('city', 'bkk', 'Bangkok'));
});
afterEach(() => { globalThis.fetch = realFetch; _resetTestSupabase(); detachLocalRecents(); });

it('keeps every pick across a relaunch when nothing changed (positive control)', async () => {
  await relaunch();
  expect(labels()).toEqual(['Bangkok', 'Dana', 'Casey']);
});

it('forgets a blocked person now and after a relaunch, and only them', async () => {
  expect((await blockUser('user-c')).ok).toBe(true);
  expect(labels()).toEqual(['Bangkok', 'Dana']);
  await relaunch();
  expect(labels()).toEqual(['Bangkok', 'Dana']);
  expect([...disk.values()].join()).not.toContain('Casey');
});

it('an unfollow does not hide someone from search, so the pick stays', async () => {
  expect((await unfollowUser('user-c')).ok).toBe(true);
  expect(labels()).toContain('Casey');
});
