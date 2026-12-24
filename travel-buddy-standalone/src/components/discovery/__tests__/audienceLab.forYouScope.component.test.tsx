/**
 * Discovery audience lab — the mounted For You screen across a change of
 * Discovery scope (a block, mute or dismissal by the same traveler, or a
 * different traveler). The real VisibleRecommendation and owner observer are
 * mounted; the page service and the owned transport are controlled with
 * explicit barriers. Expectations: work/fixtures/expected.md M2, M6, M7.
 *
 * The service contract used here is the real one (asserted separately in
 * audienceLab.serviceLease.component.test.ts): a For You page requested before
 * a same-viewer scope move still resolves `ok: true`, uncached.
 */
import React from 'react';
import { AppState, Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import {
  _resetDiscoveryViewerScopeForTests, currentDiscoveryScope, invalidateDiscoveryCaches, setDiscoveryViewerFromSession,
} from '../../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Deliver local sign-ins to the actual owner observer without starting the native SDK.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function mockDeferred<T>(): Deferred<T> { let resolve!: (v: T) => void; return { promise: new Promise<T>(r => { resolve = r; }), resolve }; }
const mockPages: Deferred<unknown>[] = [];
const mockSavedReads: Deferred<unknown>[] = [];
let mockCachedPage: unknown = null;
// NOTE: intentionally exhaustive — the real module imports Supabase; each page is released by the test.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces: () => { const d = mockDeferred<unknown>(); mockPages.push(d); return d.promise; },
  getSavedPlaceIds: () => { const d = mockDeferred<unknown>(); mockSavedReads.push(d); return d.promise; },
  getCachedDiscoveryPlaces: () => mockCachedPage,
  getDiscoveryFeed: () => Promise.resolve({ ok: false, error: 'not under test' }),
}));
// NOTE: The owned transport is the boundary; the card-level suite exercises the real one.
const mockSent: Array<{ session: string; body: unknown }> = [];
jest.mock('../../../services/ownedApiRequest.ts', () => ({
  fetchOwnedApi: (_path: string, options: { owner: { sessionId: string }; body: unknown }) => {
    mockSent.push({ session: options.owner.sessionId, body: options.body });
    return Promise.resolve({ ok: true, status: 204, json: async () => ({}) });
  },
}));
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/compass', () => ({
  postCompassFrontloadEvent: jest.fn().mockResolvedValue(undefined), postCompassContext: jest.fn().mockResolvedValue(undefined),
  reportCompassViewed: jest.fn().mockResolvedValue(undefined),
  fetchCompassSettings: jest.fn().mockResolvedValue({ data: null, error: null }),
  fetchCompassPreferences: jest.fn().mockResolvedValue({ data: null, error: null }),
}));
// NOTE: The screen reads only isAuthed, which the app derives as Boolean(userId) (SessionContext.tsx:418).
const mockAuth: { userId: string | null } = { userId: 'traveler-a' };
jest.mock('../../../context/SessionContext', () => ({ useSession: () => ({ isAuthed: Boolean(mockAuth.userId), userId: mockAuth.userId }) }));
// NOTE: intentionally exhaustive — the real hook opens the Compass connection.
jest.mock('../../../hooks/compass/useCompassFeed', () => ({ useCompassFeed: () => ({ data: null, compassEnabled: false, refresh: jest.fn() }) }));
// NOTE: intentionally exhaustive — community rails are covered by their own suites.
jest.mock('../../../hooks/useCommunityDiscovery', () => ({ useCommunityDiscovery: () => ({ gems: [], picks: [], places: [], loading: false }) }));
const Null = () => null;
// NOTE: A visible stand-in that shows which source is painted; the card's own controls are not under test.
jest.mock('../PlaceCard', () => ({ __esModule: true, default: ({ place }: { place: { id: string; name: string } }) => {
  const { Text: T } = jest.requireActual('react-native');
  return <T testID={'painted-' + place.id}>{place.name}</T>;
} }));
// NOTE: intentional stubs — not under test; native sheets, maps and Supabase.
jest.mock('../PlaceDetailSheet', () => ({ PlaceDetailSheet: Null }));
// NOTE: intentional stub — not under test (native sheet / icon / skeleton).
jest.mock('../../DiscoveryShareSheet', () => ({ DiscoveryShareSheet: Null }));
// NOTE: intentional stub — not under test (native sheet / icon / skeleton).
jest.mock('../../compass/CompassFeedbackMenu', () => ({ CompassFeedbackMenu: Null }));
// NOTE: intentional stub — not under test (native sheet / icon / skeleton).
jest.mock('../../compass/CompassWhySheet', () => ({ CompassWhySheet: Null }));
// NOTE: intentional stub — not under test (native sheet / icon / skeleton).
jest.mock('../../compass/CompassTravelerRow', () => ({ CompassTravelerRow: Null }));
// NOTE: intentional stub — not under test (native sheet / icon / skeleton).
jest.mock('../../icons/TelegraphSendIcon', () => ({ TelegraphSendIcon: Null }));
// NOTE: intentional stub — not under test (native sheet / icon / skeleton).
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: Record whose Discovery scope a saved-ids prefill lands in.
const mockPrefills: Array<{ ids: string[]; viewer: string | undefined }> = [];
jest.mock('../../DiscoveryWall', () => ({
  HiddenGemsSection: () => null, TravelerPicksSection: () => null,
  prefillSavedPlaceIds: (ids: string[]) => {
    const { currentDiscoveryScope: scope } = jest.requireActual('../../../services/discoveryViewerScope.ts');
    mockPrefills.push({ ids, viewer: scope().viewer });
  },
}));

import { fetchCompassPreferences, fetchCompassSettings } from '../../../services/compass.ts';
import { ForYouTab } from '../ForYouTab.tsx';

const realObserver = globalThis.IntersectionObserver;
const realState = AppState.currentState;
let readings: Array<() => void>;
const stamp = (c: string) => c.repeat(22);
const place = (id: string, token: string) => ({ id, name: id, category: 'food', type: null, description: null, distanceKm: null,
  lat: null, lng: null, address: null, openingHours: null, rating: null, recommendationId: token });
const page = (...places: ReturnType<typeof place>[]) => ({ ok: true, data: { places } });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

beforeEach(() => {
  AppState.currentState = 'active';
  mockAuth.userId = 'traveler-a';
  mockCachedPage = null; mockPages.length = 0; mockSavedReads.length = 0; mockSent.length = 0; mockPrefills.length = 0; readings = [];
  globalThis.IntersectionObserver = class {
    constructor(private readonly notify: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) {
      readings.push(() => this.notify([{ target, isIntersecting: true, intersectionRatio: 0.5,
        intersectionRect: { width: 20, height: 10 } as DOMRectReadOnly }]));
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  seedObservedOwnerSession('traveler-a', 'a1');
  setDiscoveryViewerFromSession('traveler-a');
});
afterEach(async () => {
  for (const d of [...mockPages, ...mockSavedReads]) d.resolve({ ok: false, error: 'teardown', reason: 'unavailable' });
  await flush();
  globalThis.IntersectionObserver = realObserver;
  AppState.currentState = realState;
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
});

const sentTokens = () => mockSent.map(s => (s.body as { recommendation_id: string }).recommendation_id);

it('M7 a For You page requested before A blocks an author is not painted and earns no impression', async () => {
  const view = await render(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  expect(mockPages).toHaveLength(1);
  const before = currentDiscoveryScope();
  // A blocks traveler B elsewhere: the block service moves the Discovery scope.
  await act(async () => invalidateDiscoveryCaches());
  expect(currentDiscoveryScope().viewer).toBe(before.viewer);
  // The late reply is the pre-block page, still carrying B's place.
  await act(async () => mockPages[0]!.resolve(page(place('P_block', stamp('b')), place('Q_ctrl', stamp('q')))));
  await flush();
  const painted = !!screen.queryByTestId('painted-P_block');
  await act(async () => { for (const read of readings) read(); });
  await flush();
  // Expected: the pre-block page is retired and a fresh page is requested.
  expect({ painted, reported: sentTokens().includes(stamp('b')), refreshed: mockPages.length >= 2 })
    .toEqual({ painted: false, reported: false, refreshed: true });
  await view.unmount();
});

it('M6 after a scope move, retained cards are replaced and a fresh eligible view still reports', async () => {
  const view = await render(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  await act(async () => mockPages[0]!.resolve(page(place('P_block', stamp('b')), place('Q_ctrl', stamp('q')))));
  await flush();
  expect(screen.getByTestId('painted-P_block')).toBeTruthy();
  const firstReadings = readings.length;
  // A blocks B before either card was in view (another card's dismissal moves the scope the same way).
  await act(async () => invalidateDiscoveryCaches());
  await flush();
  const retained = !!screen.queryByTestId('painted-P_block');
  const refreshed = mockPages.length >= 2;
  if (refreshed) await act(async () => mockPages[1]!.resolve(page(place('Q_ctrl', stamp('r')))));
  await flush();
  await act(async () => { for (const read of readings) read(); });
  await flush();
  const outcome = { retainedBlockedCard: retained, refreshed, sent: sentTokens(), sessions: mockSent.map(s => s.session), firstReadings };
  expect(outcome).toEqual(expect.objectContaining({ retainedBlockedCard: false, refreshed: true, sent: [stamp('r')], sessions: ['a1'] }));
  await view.unmount();
});

it('M2 A\'s saved-ids reply that lands after the switch to B never marks B\'s cards', async () => {
  const view = await render(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  expect(mockSavedReads).toHaveLength(1);
  // The app's sign-out passes through isAuthed=false before B signs in.
  mockAuth.userId = null;
  await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); });
  await view.rerender(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  mockAuth.userId = 'traveler-b';
  await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('traveler-b', 'b1')); setDiscoveryViewerFromSession('traveler-b'); });
  await view.rerender(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  await act(async () => mockSavedReads[0]!.resolve({ ok: true, ids: ['saved-by-a'] }));
  await flush();
  expect(mockPrefills.filter(p => p.ids.includes('saved-by-a'))).toEqual([]);
  // B's own read still lands for B.
  expect(mockSavedReads).toHaveLength(2);
  await act(async () => mockSavedReads[1]!.resolve({ ok: true, ids: ['saved-by-b'] }));
  await flush();
  expect(mockPrefills).toEqual([{ ids: ['saved-by-b'], viewer: 'u:traveler-b' }]);
  await view.unmount();
});

it('control: an unchanged scope paints the page and reports the visible card once', async () => {
  const view = await render(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  await act(async () => mockPages[0]!.resolve(page(place('Q_ctrl', stamp('q')))));
  await flush();
  expect(screen.getByTestId('painted-Q_ctrl')).toBeTruthy();
  await act(async () => { for (const read of readings) read(); for (const read of readings) read(); });
  await flush();
  expect(sentTokens()).toEqual([stamp('q')]);
  expect(mockSent[0]!.session).toBe('a1');
  void Text;
  await view.unmount();
});

it('reloads the saved set on a direct change of signed-in traveler', async () => {
  const view = await render(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  mockAuth.userId = 'traveler-b';
  await act(async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('traveler-b', 'b1'));
    setDiscoveryViewerFromSession('traveler-b');
  });
  await view.rerender(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  await act(async () => mockSavedReads[0]!.resolve({ ok: true, ids: ['saved-by-a'] }));
  expect(mockPrefills).toEqual([]);
  expect(mockSavedReads).toHaveLength(2);
  await act(async () => mockSavedReads[1]!.resolve({ ok: true, ids: ['saved-by-b'] }));
  expect(mockPrefills).toEqual([{ ids: ['saved-by-b'], viewer: 'u:traveler-b' }]);
  await view.unmount();
});

it('starts the first questions of Compass afresh on a direct change of signed-in traveler', async () => {
  const chosen: Record<string, string[]> = { 'traveler-a': ['food'], 'traveler-b': ['beach'] };
  jest.mocked(fetchCompassSettings).mockResolvedValue({ ok: true, data: { onboarding_completed: false } } as never);
  jest.mocked(fetchCompassPreferences).mockImplementation(async (owner) => ({ ok: true, data: { interests: chosen[owner!.ownerId] } }) as never);
  const selected = () => ['beach', 'food'].filter((name) => screen.getByRole('button', { name }).props.accessibilityState.selected);
  const answerPage = () => act(async () => { mockPages.at(-1)!.resolve(page(place('Q_ctrl', stamp('q')))); });
  const view = await render(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  await answerPage(); await flush();
  expect(selected()).toEqual(['food']);
  mockCachedPage = page(place('Q_ctrl', stamp('q'))).data; // the places are there at once, so the page is never empty in between
  mockAuth.userId = 'traveler-b';
  await act(async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('traveler-b', 'b1'));
    setDiscoveryViewerFromSession('traveler-b');
  });
  await view.rerender(<ForYouTab destination="Lab City" onAddToPlan={jest.fn()} />);
  await flush();
  expect(selected()).toEqual(['beach']);
  await view.unmount();
});
