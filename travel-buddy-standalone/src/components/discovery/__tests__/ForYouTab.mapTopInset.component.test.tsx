/**
 * ForYouTab — the map view starts its controls below Discover's floating tab row.
 *
 * DiscoveryCategoryTab already handed DiscoveryMapView the measured `listTopInset` as `topInset`; the For You map did
 * not, so its filter row, legend and travelers buttons (top 14 / 58 / 102) rendered UNDER the tab row floating over
 * the map (owner's iPhone, 2026-10-22). The list branch has always used the inset; the map branch now does too.
 *
 * Mocks and data are those of ForYouTab.onePipeline.component.test.tsx; DiscoveryMapView is a stub that records props.
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { fireEvent, render, screen, waitFor, act } from '@testing-library/react-native';

// ── Services ──────────────────────────────────────────────────────────────────

const mockGetDiscoveryPlaces       = jest.fn();
const mockGetCachedDiscoveryPlaces = jest.fn();

// NOTE: intentionally exhaustive — the real module imports Supabase; spreading
// requireActual would load the client and OOM the Jest runner.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces:       (...args: unknown[]) => mockGetDiscoveryPlaces(...args),
  getSavedPlaceIds:         jest.fn().mockResolvedValue({ ok: true, ids: [] }),
  getCachedDiscoveryPlaces: (...args: unknown[]) => mockGetCachedDiscoveryPlaces(...args),
  getDiscoveryFeed:         jest.fn().mockResolvedValue({ ok: false, error: 'test' }),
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

// The server capability. Set per test.
const mockFlags: { on: Set<string> } = { on: new Set() };
// NOTE: intentionally exhaustive — the provider fetches GET /api/feature-flags;
// the tab reads only `isEnabled`, and the stand-in answers from the set above.
jest.mock('../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (k: string) => mockFlags.on.has(k), isLivePlacesEnabled: () => false, loading: false }),
}));

// A Compass feed that HAS answered, with one item, so the upgrade effect has
// something to supersede the page with.
const COMPASS_ITEM = { id: 'compass-1', type: 'place', category: 'cafe', title: 'Compass Cafe', data: {} };
const mockUseCompassFeed = jest.fn();
// NOTE: intentionally exhaustive — the real hook opens Compass WebSocket.
jest.mock('../../../hooks/compass/useCompassFeed', () => ({
  useCompassFeed: (...args: unknown[]) => mockUseCompassFeed(...args),
}));

// NOTE: intentionally exhaustive — the real hook fetches community posts.
jest.mock('../../../hooks/useCommunityDiscovery', () => ({
  useCommunityDiscovery: () => ({ gems: [], picks: [], places: [], loading: false, refused: false }),
}));

// ── Heavy child component stubs ───────────────────────────────────────────────

const Null = () => null;

// NOTE: intentional stub — renders the place name so the test can read which
// list is on screen; the real card pulls react-native-maps.
jest.mock('../PlaceCard', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return { __esModule: true, default: ({ place }: { place: { name: string } }) => React.createElement(Text, null, `card:${place.name}`) };
});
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
  HiddenGemsSection: Null, TravelerPicksSection: Null, prefillSavedPlaceIds: jest.fn(),
}));
// NOTE: intentional stub — not under test; pulls reanimated animations.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: intentional stub — Compass's own rail below the list, not under test;
// it reads the same mocked feed hook and posts analytics.
jest.mock('../../compass/CompassPicksSection', () => ({ CompassPicksSection: Null }));

const mockMapProps: Array<Record<string, unknown>> = [];
const mockMapMount = jest.fn();
const mockMapUnmount = jest.fn();
// NOTE: intentionally exhaustive — the real map mounts MapLibre (native); the stub records the props it is handed.
jest.mock('../DiscoveryMapView', () => ({
  DiscoveryMapView: (props: Record<string, unknown>) => {
    const React_ = jest.requireActual('react');
    React_.useEffect(() => { mockMapMount(); return () => mockMapUnmount(); }, []);
    mockMapProps.push(props); return null;
  },
}));

// ── Imports after mocks ───────────────────────────────────────────────────────

import { ForYouTab } from '../ForYouTab.tsx';

const PDE_PAGE = {
  ok: true,
  data: {
    places: [{ id: 'node/1', name: 'Ranked First', category: 'for_you', type: null, description: null, distanceKm: 1, lat: 1, lng: 1, tags: [], address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null }],
    total: 1, destination: 'Lisbon', cached: false,
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockMapProps.length = 0;
  mockFlags.on = new Set();
  mockGetCachedDiscoveryPlaces.mockReturnValue(null);
  mockGetDiscoveryPlaces.mockResolvedValue(PDE_PAGE);
  mockUseCompassFeed.mockReturnValue({
    data: { sections: [{ name: 'for_you', items: [COMPASS_ITEM] }], safeItems: [] },
    compassEnabled: true, refresh: jest.fn(),
  });
});

afterEach(async () => { await act(async () => {}); });

describe('ForYouTab — map view top inset', () => {
  it('mounts the map before places arrive and keeps it mounted when they finish', async () => {
    let finish!: (result: typeof PDE_PAGE) => void;
    mockGetDiscoveryPlaces.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    mockUseCompassFeed.mockReturnValue({ data: null, compassEnabled: false });
    await render(<ForYouTab destination="Lisbon" lat={38.72} lng={-9.14} onAddToPlan={jest.fn()} viewMode="map" />);
    expect(mockMapMount).toHaveBeenCalledTimes(1);
    expect(mockMapProps.at(-1)?.placesLoading).toBe(true);
    await act(async () => { finish(PDE_PAGE); });
    expect(mockMapProps.at(-1)?.placesLoading).toBe(false);
    expect(mockMapProps.at(-1)?.places).toHaveLength(1);
    expect(mockMapMount).toHaveBeenCalledTimes(1);
    expect(mockMapUnmount).not.toHaveBeenCalled();
  });

  it('does not reload recommendations for unrelated GPS updates', async () => {
    mockUseCompassFeed.mockReturnValue({ data: null, compassEnabled: false });
    const props = { destination: 'Lisbon', lat: 38.72, lng: -9.14, onAddToPlan: jest.fn(), viewMode: 'map' as const };
    const view = await render(<ForYouTab {...props} userLat={38.7} userLng={-9.1} />);
    await view.rerender(<ForYouTab {...props} userLat={38.701} userLng={-9.101} />);
    expect(mockGetDiscoveryPlaces).toHaveBeenCalledTimes(1);
    await view.rerender(<ForYouTab {...props} sortBy="nearest" userLat={38.701} userLng={-9.101} />);
    expect(mockGetDiscoveryPlaces).toHaveBeenCalledTimes(2);
    expect(mockGetDiscoveryPlaces.mock.calls.at(-1)?.slice(10, 12)).toEqual([38.701, -9.101]);
  });

  it('hands DiscoveryMapView the same top inset the list is padded by', async () => {
    mockMapProps.length = 0;
    await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} viewMode="map" listTopInset={120} />);
    await waitFor(() => expect(mockMapProps.length).toBeGreaterThan(0));
    expect(mockMapProps.at(-1)?.topInset).toBe(120);
  });

  it('forwards measured bottom chrome clearance to the map and updates it without remounting', async () => {
    const ui = await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} viewMode="map" bottomInset={130} mapBottomInset={174} />);
    expect(mockMapProps.at(-1)?.bottomInset).toBe(174);
    await ui.rerender(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} viewMode="map" bottomInset={130} mapBottomInset={194} />);
    expect(mockMapProps.at(-1)?.bottomInset).toBe(194);
    expect(mockMapMount).toHaveBeenCalledTimes(1);
    expect(mockMapUnmount).not.toHaveBeenCalled();
  });

  it('with no inset given, the map keeps its own default (0)', async () => {
    mockMapProps.length = 0;
    await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} viewMode="map" />);
    await waitFor(() => expect(mockMapProps.length).toBeGreaterThan(0));
    expect(mockMapProps.at(-1)?.topInset).toBe(0);
  });
});

// "0 places" is a claim about places that were read. Compass picks on the page do not answer for the list of places.
describe('ForYouTab — the map says that places were refused, with Compass picks on the page too (DV-83)', () => {
  const answered = (coverage: 'nothing' | 'partial' | null) => ({ ok: true, data: { ...PDE_PAGE.data, places: [], total: 0,
    ...(coverage ? { refusal: { class: 'upstream_unavailable', code: 'overpass_unavailable', route: 'GET /discovery', coverage, failedSources: ['overpass'] } } : {}) } });
  it.each([
    ['a refused answer', 'nothing', 'Places did not load', false],
    ['CONTROL: a partial answer', 'partial', null, true],
    ['CONTROL: a whole answer', null, null, false],
  ] as const)('%s', async (_what, coverage, error, partial) => {
    mockGetDiscoveryPlaces.mockResolvedValue(answered(coverage));
    await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} viewMode="map" />);
    await act(async () => {});
    expect((mockMapProps.at(-1)?.places as { name: string }[]).map(place => place.name)).toEqual(['Compass Cafe']);
    expect(mockMapProps.at(-1)).toMatchObject({ placesError: error, placesPartial: partial });
  });
});

// A pick carries no position. Alone on the map it left every signed-in reader with "0 places".
describe('ForYouTab — the full map draws the places of the list beside the Compass picks', () => {
  const drawn = () => (mockMapProps.at(-1)?.places as { name: string; lat: number | null }[]).filter(place => place.lat != null).map(place => place.name);

  it('hands over the picks and the places, and is loading until the places came', async () => {
    let finish!: (result: typeof PDE_PAGE) => void;
    mockGetDiscoveryPlaces.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} viewMode="map" />);
    expect(mockMapProps.at(-1)).toMatchObject({ placesLoading: true }); // not "0 places": nobody has looked yet
    expect(drawn()).toEqual([]);
    await act(async () => { finish(PDE_PAGE); });
    expect(mockMapProps.at(-1)).toMatchObject({ placesLoading: false, placesError: null });
    expect(drawn()).toEqual(['Ranked First']);
  });

  it('CONTROL: the list still shows the picks alone', async () => {
    await render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} />);
    await act(async () => {});
    expect(screen.getByText('card:Compass Cafe')).toBeTruthy();
    expect(screen.queryByText('card:Ranked First')).toBeNull();
  });
});

describe('ForYouTab — nothing chosen yet', () => {
  // The first tab of Discover, for somebody who keeps the location to themselves: both views were an empty page.
  it.each(['list', 'map'] as const)('offers cities to choose from instead of an empty %s', async (viewMode) => {
    const onPick = jest.fn();
    await render(<ForYouTab destination="" onAddToPlan={jest.fn()} onPickDestination={onPick} viewMode={viewMode} listTopInset={120} mapBottomInset={174} />);
    expect(screen.getByText('Pick a destination')).toBeTruthy();
    expect(mockMapMount).not.toHaveBeenCalled();
    const [city] = screen.getAllByRole('button');
    await act(async () => { fireEvent.press(city!); });
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: expect.any(String), name: expect.any(String) }));
  });
});
