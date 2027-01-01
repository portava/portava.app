/**
 * ForYouTab — pull-to-refresh re-fetches data
 *
 * Confirms that triggering the FlatList's RefreshControl.onRefresh:
 *   1. calls getDiscoveryPlaces again (OSM baseline re-fetch)
 *   2. invokes the onRefresh prop passed by the parent discovery screen
 *   3. clears the refreshing spinner once the re-fetch resolves
 *   4. re-fetches the "Live from events" rail, whose refused copy asks for a pull
 *      (census-discovery §98, DV-83)
 *
 * testID "main-scroll" on the FlatList lets us reach refreshControl via
 * scroll.props.refreshControl.props.onRefresh / .refreshing.
 * Run with: pnpm test:component
 */

import React from 'react';
import { Text } from 'react-native';
import { fireEvent, render, screen, waitFor, act, within } from '@testing-library/react-native';

// ── Services ──────────────────────────────────────────────────────────────────

const mockGetDiscoveryPlaces       = jest.fn();
const mockGetCachedDiscoveryPlaces = jest.fn();
const mockGetDiscoveryFeed         = jest.fn();

// NOTE: intentionally exhaustive — the real module imports Supabase; spreading
// requireActual would load the client and OOM the Jest runner.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces:       (...args: unknown[]) => mockGetDiscoveryPlaces(...args),
  getSavedPlaceIds:         jest.fn().mockResolvedValue([]),
  getCachedDiscoveryPlaces: (...args: unknown[]) => mockGetCachedDiscoveryPlaces(...args),
  // DiscoveryEventPostsRail (serve point 7) calls this. Its default is a non-ok
  // result, on which the rail renders nothing; the §98 case below sets its own.
  getDiscoveryFeed:         (...args: unknown[]) => mockGetDiscoveryFeed(...args),
}));

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/compass', () => ({
  postCompassFrontloadEvent:  jest.fn().mockResolvedValue(undefined),
  reportCompassViewed:        jest.fn().mockResolvedValue(undefined),
  fetchCompassSettings:       jest.fn().mockResolvedValue({ data: null, error: null }),
  fetchCompassPreferences:    jest.fn().mockResolvedValue({ data: null, error: null }),
}));

// ── Hooks ─────────────────────────────────────────────────────────────────────

// NOTE: intentionally exhaustive — the real hook imports Supabase + realtime.
jest.mock('../../../context/SessionContext', () => ({
  useSession: () => ({ isAuthed: true, userId: 'u-test-1' }),
}));

// NOTE: intentionally exhaustive — the real hook opens Compass WebSocket.
jest.mock('../../../hooks/compass/useCompassFeed', () => ({
  useCompassFeed: () => ({ data: null, compassEnabled: false, refresh: jest.fn() }),
}));

// NOTE: intentionally exhaustive — the real hook fetches community posts.
jest.mock('../../../hooks/useCommunityDiscovery', () => ({
  useCommunityDiscovery: () => ({ gems: [], picks: [], places: [], loading: false }),
}));

// ── Heavy child component stubs ───────────────────────────────────────────────

const Null = () => null;

// NOTE: intentional stub — not under test; real implementation pulls react-native-maps.
jest.mock('../PlaceCard', () => ({ __esModule: true, default: Null }));
// NOTE: intentional stub — not under test; pulls native Sheet modules.
jest.mock('../PlaceDetailSheet', () => ({ PlaceDetailSheet: Null }));
// NOTE: intentional stub — not under test; pulls native Share + Sheet modules.
jest.mock('../../DiscoveryShareSheet', () => ({ DiscoveryShareSheet: Null }));
// NOTE: intentional stub — not under test; pulls Supabase.
jest.mock('../../compass/CompassFeedbackMenu', () => ({ CompassFeedbackMenu: Null }));
// NOTE: intentional stub — not under test; pulls Supabase.
jest.mock('../../compass/CompassWhySheet', () => ({ CompassWhySheet: Null }));
// NOTE: intentional stub — not under test; pulls Supabase + native modules.
jest.mock('../../compass/CompassTravelerRow', () => ({ CompassTravelerRow: Null }));
// NOTE: intentional stub — not under test; pulls SVG native module.
jest.mock('../../icons/TelegraphSendIcon', () => ({ TelegraphSendIcon: Null }));
// NOTE: intentional stub — not under test; pulls Supabase + community data.
jest.mock('../../DiscoveryWall', () => ({
  HiddenGemsSection:    Null,
  TravelerPicksSection: Null,
  prefillSavedPlaceIds: jest.fn(),
}));
// NOTE: intentional stub — not under test; pulls reanimated animations.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));

// ── Imports after mocks ───────────────────────────────────────────────────────

import { ForYouTab } from '../ForYouTab.tsx';

// ── Helpers ───────────────────────────────────────────────────────────────────

const MOCK_PLACE = {
  id: 'p1', name: 'Cafe A', category: 'food', type: null, description: null,
  distanceKm: null, lat: null, lng: null, address: null, openingHours: null,
  rating: null, photoUrl: null, visitCount: null, savedCount: null,
};

/** Wait for the FlatList to mount, then return it with refreshControl accessible. */
async function getScroll() {
  return screen.findByTestId('main-scroll');
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('ForYouTab — pull-to-refresh', () => {
  const onRefreshSpy = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetCachedDiscoveryPlaces.mockReturnValue(null);
    mockGetDiscoveryPlaces.mockResolvedValue({ ok: true, data: { places: [MOCK_PLACE] } });
    mockGetDiscoveryFeed.mockResolvedValue({ ok: false, error: 'test' });
  });

  afterEach(async () => {
    await act(async () => {});
  });

  it('calls getDiscoveryPlaces again and invokes onRefresh prop when RefreshControl fires', async () => {
    await render(
      <ForYouTab
        destination="Lisbon"
        onAddToPlan={jest.fn()}
        onRefresh={onRefreshSpy}
      />,
    );

    await waitFor(() => expect(mockGetDiscoveryPlaces).toHaveBeenCalledTimes(1));

    const scroll = await getScroll();
    await act(async () => { scroll.props.refreshControl.props.onRefresh(); });

    await waitFor(() => expect(mockGetDiscoveryPlaces).toHaveBeenCalledTimes(2));
    expect(onRefreshSpy).toHaveBeenCalledTimes(1);
  });

  it('clears the refreshing indicator once the re-fetch resolves', async () => {
    await render(
      <ForYouTab
        destination="Lisbon"
        onAddToPlan={jest.fn()}
        onRefresh={onRefreshSpy}
      />,
    );
    await waitFor(() => expect(mockGetDiscoveryPlaces).toHaveBeenCalledTimes(1));

    const scroll = await getScroll();
    expect(scroll.props.refreshControl.props.refreshing).toBe(false);

    let resolveFetch!: () => void;
    mockGetDiscoveryPlaces.mockReturnValueOnce(
      new Promise<{ ok: boolean; data: { places: typeof MOCK_PLACE[] } }>((res) => {
        resolveFetch = () => res({ ok: true, data: { places: [] } });
      }),
    );

    await act(async () => { scroll.props.refreshControl.props.onRefresh(); });
    expect(screen.getByTestId('main-scroll').props.refreshControl.props.refreshing).toBe(true);

    await act(async () => { resolveFetch(); });
    await waitFor(() => {
      expect(screen.getByTestId('main-scroll').props.refreshControl.props.refreshing).toBe(false);
    });
  });

  it('refetches the "Live from events" rail too, so its refused copy ("Pull to refresh") can be acted on (census-discovery §98, DV-83)', async () => {
    const refused = { ok: true, data: { places: [], posts: [], nextCursor: null, total: 0, destination: 'Lisbon', sourceSummary: { seededDbCount: 0, osmCount: 0, userCreatedCount: 0 }, sessionId: null, refusal: { class: 'upstream_unavailable', code: 'feed_viewer_unresolved', route: 'GET /discovery/feed', coverage: 'nothing', failedSources: ['event_posts'] } } };
    const healthy = { ok: true, data: { places: [], posts: [], nextCursor: null, total: 0, destination: 'Lisbon', sourceSummary: { seededDbCount: 0, osmCount: 0, userCreatedCount: 0 }, sessionId: 'sess-2' } };
    mockGetDiscoveryFeed.mockResolvedValue(refused);
    await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} onRefresh={onRefreshSpy} />);
    expect(await screen.findByTestId('discovery-event-posts-rail-refused')).toBeTruthy();
    const before = mockGetDiscoveryFeed.mock.calls.length;

    mockGetDiscoveryFeed.mockResolvedValue(healthy);
    const scroll = await getScroll();
    await act(async () => { scroll.props.refreshControl.props.onRefresh(); });

    await waitFor(() => expect(mockGetDiscoveryFeed.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByTestId('discovery-event-posts-rail-refused')).toBeNull());

    // Every pull, not only the first: a refusal can come back, and the next pull must reach the rail again.
    mockGetDiscoveryFeed.mockResolvedValue(refused);
    const afterFirst = mockGetDiscoveryFeed.mock.calls.length;
    await act(async () => { screen.getByTestId('main-scroll').props.refreshControl.props.onRefresh(); });
    await waitFor(() => expect(mockGetDiscoveryFeed.mock.calls.length).toBeGreaterThan(afterFirst));
    expect(await screen.findByTestId('discovery-event-posts-rail-refused')).toBeTruthy();
  });

  it('asks as the list on screen, and a refresh or leaving it stops the read before', async () => {
    mockGetDiscoveryPlaces.mockResolvedValueOnce({ ok: true, data: { places: [MOCK_PLACE], total: 1 } });
    const view = await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} />);
    const scroll = await screen.findByTestId('main-scroll');
    mockGetDiscoveryPlaces.mockReturnValue(new Promise(() => {}));
    const request = (n: number) => mockGetDiscoveryPlaces.mock.calls[n][14];
    await act(async () => { scroll.props.refreshControl.props.onRefresh(); });
    await act(async () => { scroll.props.refreshControl.props.onRefresh(); });
    expect(mockGetDiscoveryPlaces).toHaveBeenCalledTimes(3);
    for (const n of [0, 1, 2]) expect(request(n)).toEqual({ onScreen: true, signal: expect.any(AbortSignal) });
    expect([request(1).signal.aborted, request(2).signal.aborted]).toEqual([true, false]);
    await view.unmount();
    expect(request(2).signal.aborted).toBe(true);
  });

  it('draws the rows it is handed inside its list, and tells Discover how far that has gone', async () => {
    const tell = jest.fn();
    const rows = <Text>rows above the list</Text>;
    await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} onListScroll={tell} strips={rows} />);
    expect(within(await getScroll()).getByText('rows above the list')).toBeTruthy();
    await fireEvent.scroll(await getScroll(), { nativeEvent: { contentOffset: { x: 0, y: 200 }, contentSize: { width: 300, height: 5000 }, layoutMeasurement: { width: 300, height: 600 } } });
    expect(tell).toHaveBeenLastCalledWith(200);
  });
});
