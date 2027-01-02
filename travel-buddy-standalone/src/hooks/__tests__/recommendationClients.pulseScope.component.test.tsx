/**
 * Pulse — a block, an unfollow or a withdrawn people-recommendation consent
 * retires what is on screen and the answer that was already in flight. The
 * account actions are the real services over a controlled network.
 *
 * Run with: pnpm test:component
 */
import { act, renderHook } from '@testing-library/react-native';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession,
} from '../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: deliver local sign-ins to the real owner observer without the native SDK.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange(listener: unknown) {
    listeners.add(listener);
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
let mockToken = '';
// NOTE: exhaustive on purpose — the signed-in traveler's token.
jest.mock('../../services/apiToken.ts', () => ({ freshToken: async () => mockToken }));
const mockLive = jest.fn();
jest.mock('../../services/livePulse.ts', () => ({
  ...jest.requireActual('../../services/livePulse.ts'), getLivePulseItems: () => mockLive(),
}));
const mockCity = jest.fn();
jest.mock('../cityPulseUtils.ts', () => ({
  ...jest.requireActual('../cityPulseUtils.ts'), fetchCityEvents: () => mockCity(), resolveEventsOnSuccess: (events: unknown[]) => events,
}));
// NOTE: intentional stub — availability is native-backed and not under test.
jest.mock('../../context/AvailabilityStore.tsx', () => ({ useAvailabilityStore: () => ({ availability: null }) }));
// NOTE: intentional stub — bucketing is not under test; the session id names the answer on screen.
jest.mock('../../lib/recommend.ts', () => ({ filterPulse: () => ({}) }));

import { useLivePulse } from '../useLivePulse.ts';
import { useCityPulse } from '../useCityPulse.ts';
import { blockUser } from '../../services/blocks.ts';
import { unfollowUser } from '../../services/follows.ts';
import { patchCompassSettings } from '../../services/compass.ts';

const actions = {
  block: { run: () => blockUser('author'), body: { blocked: true, userId: 'author' } },
  unfollow: { run: () => unfollowUser('author'), body: { following: false, userId: 'author' } },
  'consent withdrawal': { run: () => patchCompassSettings({ show_people_recommendations: false }),
    body: { settings: { show_people_recommendations: false } } },
};
const card = { id: 'trip', item_type: 'trip', item_id: 'trip', title: 'trip', city: null, expires_at: null, starts_at: null, ends_at: null,
  status_label: '', user_relationship: 'joined', is_joinable: false, people_count: null, subtitle: null, reason_labels: [],
  primary_action: null, secondary_action: null };
const lanes = {
  'Live Pulse': { read: mockLive, useSessionId: () => useLivePulse({ citySlug: 'cebu' }).sessionId ?? null,
    answer: (id: string) => ({ ok: true, sessionId: id, items: [card] }) },
  'City Pulse': { read: mockCity, useSessionId: () => useCityPulse({ currentCitySlug: 'cebu', ttlMs: 3_600_000 }).sessionId ?? null,
    answer: (id: string) => ({ events: [], sessionId: id }) },
};
const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); }); // past City Pulse's debounce

beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.lab.test';
  _resetDiscoveryViewerScopeForTests();
  mockToken = observedOwnerAccessToken('traveler-a', 'a1');
  seedObservedOwnerSession('traveler-a', 'a1');
  setDiscoveryViewerFromSession('traveler-a');
});
afterEach(() => {
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  disposeObservedOwnerSession();
});

const cases = Object.keys(lanes).flatMap(lane => Object.keys(actions).map(action => [lane, action] as const));
describe.each(cases)('%s and a %s', (laneName, actionName) => {
  const lane = lanes[laneName as keyof typeof lanes], action = actions[actionName as keyof typeof actions];

  it('drops the shown answer and the one in flight, then shows the next', async () => {
    const pending: Array<(value: unknown) => void> = [];
    lane.read.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    const view = await renderHook(lane.useSessionId);
    await settle();
    await act(async () => pending[0]!(lane.answer('before')));
    expect(view.result.current).toBe('before');
    global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, redirected: false, url: String(url), headers: new Headers(),
      json: async () => action.body } as unknown as Response)) as unknown as typeof fetch;
    let result: unknown;
    await act(async () => { result = await action.run(); });
    expect(result).toMatchObject({ ok: true });
    expect(view.result.current).toBeNull();
    await settle();
    expect(pending).toHaveLength(2);
    // A second change while that read is out: its answer predates the change.
    await act(async () => { await action.run(); });
    await act(async () => pending[1]!(lane.answer('in flight')));
    expect(view.result.current).toBeNull();
    await settle();
    await act(async () => pending[2]!(lane.answer('after')));
    expect(view.result.current).toBe('after');
    await view.unmount();
  });
});
