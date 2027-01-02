import { currentDiscoveryScope, invalidateDiscoveryCaches, noteDiscoveryViewer, viewerKeyForToken } from '../discoveryViewerScope.ts';
import { _setTestAuthToken, fetchCompassTravelerMatches, patchCompassSettings } from '../compass.ts';

jest.mock('../../lib/supabase.ts', () => ({
  ...jest.requireActual('../../lib/supabase.ts'), isSupabaseConfigured: true,
}));

const realFetch = globalThis.fetch;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  _setTestAuthToken('viewer');
  noteDiscoveryViewer(viewerKeyForToken('viewer'));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  _setTestAuthToken(null);
});

it('invalidates suggestions after a confirmed settings change, keeping a failed update separate', async () => {
  const before = currentDiscoveryScope();
  const patch = { show_people_recommendations: false };
  globalThis.fetch = jest.fn(async () => new Response('{}', { status: 503 }));
  expect((await patchCompassSettings(patch)).ok).toBe(false);
  expect(currentDiscoveryScope()).toEqual(before);
  globalThis.fetch = jest.fn(async () => new Response(JSON.stringify({ settings: patch })));
  expect((await patchCompassSettings(patch)).ok).toBe(true);
  expect(currentDiscoveryScope().epoch).toBeGreaterThan(before.epoch);
});

it('rejects an old traveler page and does not write settings with another token', async () => {
  globalThis.fetch = jest.fn(async () => {
    invalidateDiscoveryCaches();
    return new Response(JSON.stringify({ recommendations: [{ id: 'previous' }] }));
  });
  expect((await fetchCompassTravelerMatches()).ok).toBe(false);
  _setTestAuthToken('someone-else');
  expect((await patchCompassSettings({ show_people_recommendations: true })).ok).toBe(false);
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});
