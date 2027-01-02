/**
 * useProjectionKeptFresh: a visitor keeps the buttons of a Passport for as long as the server still offers them.
 *
 * They ended 30 seconds after the page was opened, because what the server allows is believed for that long and nobody
 * asked again. The last test here shows the end that still holds without the hook: nothing is believed for longer.
 */
import { renderHook, act } from '@testing-library/react-native';
import { AppState } from 'react-native';

// NOTE: intentionally exhaustive — simulated SDK events drive the real session observer.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
beforeEach(() => {
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'initial');
});
afterEach(async () => {
  await require('@testing-library/react-native').cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

const mockGet = jest.fn();
const DENIED = {
  can_follow: false, can_message: false, can_make_plan: false,
  can_invite_trip: false, can_view_availability: false, can_view_trust: false,
};
// NOTE: intentionally exhaustive — the real service reaches Supabase/the API; the hook only needs getPassportProjection + DENIED_VIEWER_ACTIONS.
jest.mock('../../services/passportProjection.ts', () => ({
  getPassportProjection: (id: string) => mockGet(id),
  DENIED_VIEWER_ACTIONS: DENIED,
}));

import { usePassportProjection } from '../usePassportProjection.ts';
import { useProjectionKeptFresh } from '../useProjectionKeptFresh.ts';
import { __clearMemoryCache } from '../passportProjectionCache.ts';
import type { PassportProjectionView } from '../../services/passportProjection.ts';

function view(over: Partial<PassportProjectionView> = {}): PassportProjectionView {
  return {
    userId: 'u1',
    identity: { userId: 'u1', name: 'A', handle: 'a', avatarUrl: null, verified: true, verificationLevel: 'id', homeCountry: 'VN' },
    viewerContext: 'follower',
    travelerState: { state: 'open_to_plans', label: 'Open to Plans', city: 'Da Nang', validFrom: null, expiresAt: null },
    availability: { openToPlans: true, socialAvailability: 'open', currentWindow: null, expiresAt: null },
    trust: { label: 'Strong', publicLevel: 'strong', score: 87, confidence: 'high' },
    hasTravelIdentity: true,
    stats: { countries: 1, cities: 2, stamps: 3, trips: 4 },
    recentStamps: [], featuredJourney: null, upcomingPlans: [], memories: [],
    sharedContext: null,
    actions: { can_follow: true, can_message: true, can_make_plan: true, can_invite_trip: true, can_view_availability: true, can_view_trust: true },
    interests: [], restricted: false,
    ...over,
  };
}

const seconds = (n: number) => act(async () => { await jest.advanceTimersByTimeAsync(n * 1000); });

beforeEach(() => {
  __clearMemoryCache();
  mockGet.mockReset();
  mockGet.mockImplementation(async () => ({ ok: true, data: view() }));
  jest.useFakeTimers();
});
afterEach(() => { jest.useRealTimers(); });

async function open({ enabled = true, kept = true } = {}) {
  const hook = await renderHook(({ on }: { on: boolean }) => {
    const projection = usePassportProjection('u1');
    if (kept) useProjectionKeptFresh(projection, on); // eslint-disable-line react-hooks/rules-of-hooks
    return projection;
  }, { initialProps: { on: enabled } });
  await seconds(0);
  return hook;
}
const allowed = (hook: Awaited<ReturnType<typeof open>>) => hook.result.current.data?.actions.can_follow ?? null;

it('the buttons are still there after five minutes', async () => {
  const hook = await open();
  const seen: Array<boolean | null> = [];
  for (let i = 0; i < 60; i += 1) { await seconds(5); seen.push(allowed(hook)); }
  expect(new Set(seen)).toEqual(new Set([true]));
  // Every 25 seconds, not more often.
  expect(mockGet.mock.calls.length).toBeLessThanOrEqual(13);
});

it('somebody who was shut out meanwhile loses everything with the next answer', async () => {
  const hook = await open();
  mockGet.mockImplementation(async () => ({ ok: true, data: view({ restricted: true, actions: DENIED as never }) }));
  await seconds(24);
  expect(allowed(hook)).toBe(true);
  await seconds(2);
  expect(hook.result.current.data).toBeNull();
  expect(hook.result.current.error).toBeTruthy();
});

it('what the server no longer allows goes, and the rest stays', async () => {
  const hook = await open();
  mockGet.mockImplementation(async () => ({ ok: true, data: view({ actions: { ...view().actions, can_message: false } }) }));
  await seconds(26);
  expect(hook.result.current.data?.actions).toMatchObject({ can_follow: true, can_message: false });
});

it('after a failure it asks again by itself, without a rush', async () => {
  const hook = await open();
  mockGet.mockImplementation(async () => ({ ok: false }));
  await seconds(26);
  expect(hook.result.current.data).toBeNull();
  const asked = mockGet.mock.calls.length;
  await seconds(20);
  expect(mockGet).toHaveBeenCalledTimes(asked);
  mockGet.mockImplementation(async () => ({ ok: true, data: view() }));
  await seconds(6);
  expect(allowed(hook)).toBe(true);
});

it('asks nothing while the app is in the background, and at once when it is back', async () => {
  let tell: (state: string) => void = () => {};
  const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (state: string) => void) => { tell = fn; return { remove() {} }; }) as never);
  const hook = await open();
  await act(async () => { tell('background'); });
  await seconds(120);
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(allowed(hook)).toBe(false);
  await act(async () => { tell('active'); });
  await seconds(0);
  expect(mockGet).toHaveBeenCalledTimes(2);
  expect(allowed(hook)).toBe(true);
  listen.mockRestore();
});

it('a page that need not be kept asks once', async () => {
  await open({ enabled: false });
  await seconds(120);
  expect(mockGet).toHaveBeenCalledTimes(1);
});

it('asks right after the end of something in the answer that ends sooner', async () => {
  const until = new Date(Date.now() + 12_000).toISOString();
  mockGet.mockImplementationOnce(async () => ({ ok: true, data: view({ availability: { openToPlans: true, socialAvailability: 'open', currentWindow: null, expiresAt: until } }) }));
  const hook = await open();
  await seconds(13);
  expect(mockGet).toHaveBeenCalledTimes(2);
  expect(allowed(hook)).toBe(true);
});

it('without it nothing is believed for longer than half a minute', async () => {
  const hook = await open({ kept: false });
  await seconds(29);
  expect(allowed(hook)).toBe(true);
  await seconds(2);
  expect(allowed(hook)).toBe(false);
});
