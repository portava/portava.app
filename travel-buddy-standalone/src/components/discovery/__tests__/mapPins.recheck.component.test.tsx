/**
 * The pins of the Discovery map that stay in view: a withdrawn place is gone within five seconds, as its card is.
 *
 * ForYouTab, DiscoveryCategoryTab, the map with its pins and the re-check are real, only the native map is not. The
 * transport stands for the server: it answers the small question (`ids`) and nothing else.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CATALOGUE = uuid(9);
const at = { lat: 16.05, lng: 108.2, category: 'food' };
let mockPlaces: { id: string; name: string; canonicalPlaceId?: string; recommendationId?: string }[] = [];
const FEW = [
  { ...at, id: `db/${uuid(1)}`, name: 'Rooftop', recommendationId: 'a'.repeat(22) },
  { ...at, id: `db/${CATALOGUE}`, canonicalPlaceId: CATALOGUE, name: 'Dragon Bridge' },
  { ...at, id: `db/${uuid(2)}`, name: 'Pier' },
  { ...at, id: 'node/7', name: 'Kiosk' },
];
const mockCommunity = [
  { ...at, id: uuid(3), name: 'Gem', placeType: 'hidden_gem', recommendationId: 'c'.repeat(22) },
  { ...at, id: uuid(4), name: 'Pick', placeType: 'traveler_pick' },
];
/** `gone`: withdrawn ids. `lists`: reads of a whole list. `asked`: the names in each small question. `unread`: what a Compass list says it lacks. */
const mockServer = { gone: new Set<string>(), down: false, closed: false, lists: 0, asked: [] as string[][], unread: undefined as string[] | undefined };

// NOTE: intentionally exhaustive, the server's lists; the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({
  getCachedDiscoveryPlaces: () => null, forgetWithdrawnPlaces: jest.fn(),
  getSavedPlaceIds: async () => ({ ok: true, ids: [] }),
  getDiscoveryPlaces: async () => { mockServer.lists++; return { ok: true, data: { places: mockPlaces, total: mockPlaces.length } }; },
  getDiscoveryFeed: async () => ({ ok: true, data: { posts: [], sessionId: 's' } }),
  getCommunityPlaces: async () => { mockServer.lists++; return { ok: true, data: { items: mockCommunity, city: 'Da Nang', total: 2 } }; },
}));
// NOTE: the transport. Only the two small questions and the view receipts get here.
jest.mock('../../../services/ownedApiRequest.ts', () => ({
  fetchOwnedApi: async (path: string) => {
    if (path.startsWith('/api/rank-events/')) return { ok: true, status: 200, json: async () => ({}) };
    const query = new URLSearchParams(path.split('?')[1]);
    const names = (query.get('ids') ?? query.get('check') ?? '').split(',');
    mockServer.asked.push(names);
    if (mockServer.down) return { ok: false, status: 503, json: async () => ({}) };
    if (mockServer.closed) return { ok: true, status: 200, json: async () => ({ section: null, compassEnabled: false }) };
    return { ok: true, status: 200, json: async () => ({ still: names.filter((name) => ![...mockServer.gone].some((id) => name.endsWith(id))) }) };
  },
}));
// NOTE: intentionally exhaustive, the real module imports Supabase; only the section read matters here.
jest.mock('../../../services/compass', () => ({
  postCompassFrontloadEvent: jest.fn().mockResolvedValue(undefined), postCompassContext: jest.fn().mockResolvedValue(undefined),
  postCompassAnalyticsEvent: jest.fn().mockResolvedValue(undefined), reportCompassViewed: jest.fn().mockResolvedValue(undefined),
  fetchCompassSettings: jest.fn().mockResolvedValue({ data: null, error: null }),
  fetchCompassPreferences: jest.fn().mockResolvedValue({ data: null, error: null }),
  getCachedFeed: async () => null, setCachedFeed: jest.fn().mockResolvedValue(undefined), clearCachedFeed: async () => {},
  fetchCompassSection: async (name: string) => {
    mockServer.lists++;
    if (mockServer.closed) return { ok: true, data: { sections: [], nextCursor: null, fallback: true, compassEnabled: false } };
    return { ok: true, data: { sections: [{ name, total: 0, items: [] }], nextCursor: null, fallback: false, compassEnabled: true, unreadSources: mockServer.unread } };
  },
}));
// NOTE: the login observer without the native client.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange(listener: unknown) {
    listeners.add(listener);
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
let mockSession: { isAuthed: boolean; userId: string | null };
// NOTE: the login of each case; the real provider opens one.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => mockSession }));
let mockOnePipeline = true;
// NOTE: the server's switch between the place page and Compass's own list.
jest.mock('../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'discovery_for_you_pde_enabled' && mockOnePipeline }),
}));
// NOTE: jest has no layout, so every card on the page is in view; the measuring has its own tests.
jest.mock('../../../features/eventMenu/viewport.ts', () => ({
  ...jest.requireActual('../../../features/eventMenu/viewport.ts'),
  measureNativeViewport: (_card: unknown, _hosts: unknown, _w: number, _h: number, told: (visible: boolean) => void) => told(true),
}));

const Null = () => null;
const mockLine = (text: string) => { const { Text } = jest.requireActual('react-native'); return <Text>{text}</Text>; };
// NOTE: a card that shows its one line.
jest.mock('../PlaceCard', () => ({ __esModule: true, default: ({ place }: { place: { name: string } }) => mockLine(place.name) }));
// NOTE: the gems of the city, with the real frame around one line for each.
jest.mock('../city/CityGems', () => {
  const { VisibleRecommendation } = jest.requireActual('../VisibleRecommendation.tsx');
  return { CityGems: ({ gems }: { gems: { id: string; name: string }[] }) => gems.map((gem) => <VisibleRecommendation key={gem.id} item={gem.id}>{mockLine(gem.name)}</VisibleRecommendation>) };
});
// NOTE: the community sections with the real frame around one line for each card.
jest.mock('../../DiscoveryWall', () => {
  const { VisibleRecommendation } = jest.requireActual('../VisibleRecommendation.tsx');
  const card = (id: string, name: string) => <VisibleRecommendation key={id} item={id}>{mockLine(name)}</VisibleRecommendation>;
  return {
    TravelerPicksSection: ({ picks }: { picks: { id: string; place: string }[] }) => picks.map((pick) => card(pick.id, pick.place)),
    prefillSavedPlaceIds: jest.fn(),
  };
});
// NOTE: intentional stub, not under test.
jest.mock('../PlaceDetailSheet', () => ({ PlaceDetailSheet: Null }));
// NOTE: intentional stub, not under test.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: the native map, which jest does not have. What stands on it is drawn.
jest.mock('@maplibre/maplibre-react-native', () => {
  const { View } = jest.requireActual('react-native');
  const Children = ({ children }: { children?: React.ReactNode }) => <View>{children}</View>;
  return { Map: Children, Marker: Children, Camera: () => null };
});
// NOTE: the travelers on the map have their own tests; the real hook reads the position.
jest.mock('../../../hooks/useMapTravelers', () => ({ useMapTravelers: () => ({ travelers: [], loading: false }) }));
// NOTE: intentional stub, not under test.
jest.mock('../TravelerMapLayer', () => ({ TravelerClusterMarkers: () => null }));
// NOTE: intentional stub, not under test.
jest.mock('../TravelerPreviewCard', () => ({ TravelerPreviewCard: () => null }));
// NOTE: intentional stub, not under test.
jest.mock('../DiscoveryEventPostsRail', () => ({ DiscoveryEventPostsRail: Null }));
// NOTE: intentional stub, not under test.
jest.mock('../../DiscoveryShareSheet', () => ({ DiscoveryShareSheet: Null }));
// NOTE: intentional stub, not under test.
jest.mock('../../compass/CompassFeedbackMenu', () => ({ CompassFeedbackMenu: Null }));
// NOTE: intentional stub, not under test.
jest.mock('../../compass/CompassWhySheet', () => ({ CompassWhySheet: Null }));
// NOTE: intentional stub, not under test.
jest.mock('../../compass/CompassTravelerRow', () => ({ CompassTravelerRow: Null }));
// NOTE: intentional stub, not under test.
jest.mock('../../compass/CompassOnboardingCard', () => ({ CompassOnboardingCard: Null }));
// NOTE: intentional stub, pulls the SVG native module.
jest.mock('../../icons/TelegraphSendIcon', () => ({ TelegraphSendIcon: Null }));
// NOTE: the section stands alone in its own case; inside the tab it would only repeat it.
jest.mock('../../compass/CompassPicksSection', () => ({ CompassPicksSection: Null }));

import { DiscoveryCategoryTab } from '../DiscoveryCategoryTab.tsx';
import { ForYouTab } from '../ForYouTab.tsx';

const originalState = AppState.currentState;
let appListeners: ((state: string) => void)[];
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const app = (state: string) => act(async () => {
  AppState.currentState = state as typeof AppState.currentState;
  for (const tell of [...appListeners]) tell(state);
});
/** The pins on the map, by name. */
const pins = () => screen.queryAllByTestId(/^place-pin-/).map((pin) => String(pin.props.accessibilityLabel));
const lastAsked = () => [...(mockServer.asked.at(-1) ?? [])].sort();

beforeEach(() => {
  jest.useFakeTimers();
  Object.assign(mockServer, { gone: new Set(), down: false, closed: false, lists: 0, asked: [], unread: undefined });
  mockOnePipeline = true; mockPlaces = FEW;
  mockSession = { isAuthed: true, userId: 'viewer' };
  appListeners = [];
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, listener: (state: string) => void) => {
    if (type === 'change') appListeners.push(listener);
    return { remove: () => { appListeners = appListeners.filter((other) => other !== listener); } };
  }) as never);
  seedObservedOwnerSession('viewer', 'one');
  setDiscoveryViewerFromSession('viewer');
});
afterEach(() => {
  AppState.currentState = originalState;
  jest.useRealTimers();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
});

const surfaces = {
  'the map of For You': {
    page: () => <ForYouTab viewMode="map" destination="Da Nang" onAddToPlan={jest.fn()} />,
    names: ['Rooftop', 'Dragon Bridge', 'Pier', 'Kiosk', 'Gem', 'Pick'], asks: [uuid(1), uuid(2), uuid(3), uuid(4)], ids: [uuid(1), uuid(3), uuid(4)],
  },
  'the map of a category': {
    page: () => <DiscoveryCategoryTab viewMode="map" category="food" destination="Da Nang" onSelectPlace={jest.fn()} onAddToPlan={jest.fn()} />,
    names: ['Rooftop', 'Dragon Bridge', 'Pier', 'Kiosk'], asks: [uuid(1), uuid(2)], ids: [uuid(1), uuid(2)],
  },
};
const NAMES: Record<string, string> = { [uuid(1)]: 'Rooftop', [uuid(2)]: 'Pier', [uuid(3)]: 'Gem', [uuid(4)]: 'Pick' };

describe.each(Object.entries(surfaces))('%s', (_name, { page, names, asks, ids }) => {
  it.each(ids)('loses the pin of withdrawn place %s within five seconds, and no other', async (id) => {
    await render(page()); await pass(0);
    expect(pins()).toEqual(names);
    const lists = mockServer.lists;
    await pass(3_100);
    expect(lastAsked()).toEqual(asks);
    mockServer.gone.add(id);
    await pass(5_000);
    expect(pins()).toEqual(names.filter((one) => one !== NAMES[id]));
    expect(mockServer.lists).toBe(lists);
  });

  it('keeps every pin while the server fails, and asks nothing in the background', async () => {
    await render(page()); await pass(0);
    mockServer.down = true;
    mockServer.gone.add(ids[0]!);
    await pass(8_000);
    expect(pins()).toEqual(names);
    await app('background');
    const asked = mockServer.asked.length;
    await pass(60_000);
    expect(mockServer.asked).toHaveLength(asked);
  });
});

it('asks about every pin when there are more than fit into one question', async () => {
  mockPlaces = Array.from({ length: 95 }, (_, n) => ({ ...at, id: `db/${uuid(100 + n)}`, name: `Place ${n}` }));
  await render(surfaces['the map of a category'].page()); await pass(0);
  mockServer.gone.add(uuid(100 + 94));
  await pass(5_000);
  expect(mockServer.asked.map((names) => names.length)).toEqual([40, 40, 15]);
  expect(pins()).toHaveLength(94);
  expect(pins()).not.toContain('Place 94');
});
