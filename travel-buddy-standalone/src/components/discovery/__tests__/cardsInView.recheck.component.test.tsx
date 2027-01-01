/**
 * Recommendation cards that stay in view: whatever was withdrawn is gone within five seconds.
 *
 * ForYouTab, DiscoveryCategoryTab, Compass Picks, their lists, the cards' frames and the re-check are real. The
 * transport stands for the server: it answers the two small questions (`ids`, `check`) and nothing else.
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
const mockPlaces = [
  { id: `db/${uuid(1)}`, name: 'Rooftop' },
  { id: `db/${CATALOGUE}`, canonicalPlaceId: CATALOGUE, name: 'Dragon Bridge' },
  { id: `db/${uuid(2)}`, name: 'Pier' },
  { id: 'node/7', name: 'Kiosk' },
];
const mockCommunity = [{ id: uuid(3), name: 'Gem', placeType: 'hidden_gem' }, { id: uuid(4), name: 'Pick', placeType: 'traveler_pick' }];
const mockPicks = [
  { id: `place:${uuid(5)}`, type: 'place', category: 'food', title: 'Noodles', recommendationToken: 'a'.repeat(30) },
  { id: uuid(6), type: 'event', category: 'music', title: 'Concert', recommendationToken: 'b'.repeat(30) },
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
    return { ok: true, data: { sections: [{ name, total: 2, items: mockPicks }], nextCursor: null, fallback: false, compassEnabled: true, unreadSources: mockServer.unread } };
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
jest.mock('../PlaceCard', () => ({ ...jest.requireActual('../PlaceCard'), __esModule: true, default: ({ place }: { place: { name: string } }) => mockLine(place.name) }));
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
// NOTE: intentional stub, pulls the native map.
jest.mock('../DiscoveryMapView', () => ({ DiscoveryMapView: Null }));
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

const { CompassPicksSection } = jest.requireActual('../../compass/CompassPicksSection') as typeof import('../../compass/CompassPicksSection.tsx');
const originalState = AppState.currentState;
let appListeners: ((state: string) => void)[];
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const app = (state: string) => act(async () => {
  AppState.currentState = state as typeof AppState.currentState;
  for (const tell of [...appListeners]) tell(state);
});
const there = (...names: string[]) => names.filter((name) => screen.queryByText(name) !== null);
/** The order on the page, without what is not a card. */
const order = (...names: string[]) => screen.getAllByText(new RegExp(`^(${names.join('|')})$`)).map((one) => String(one.props.children));
const lastAsked = () => [...(mockServer.asked.at(-1) ?? [])].sort();

beforeEach(() => {
  jest.useFakeTimers();
  Object.assign(mockServer, { gone: new Set(), down: false, closed: false, lists: 0, asked: [], unread: undefined });
  mockOnePipeline = true;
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
  'For You, the place page': {
    page: () => <ForYouTab destination="Da Nang" onAddToPlan={jest.fn()} />,
    // The gems stand with the city, above the list.
    names: ['Gem', 'Rooftop', 'Dragon Bridge', 'Pier', 'Kiosk', 'Pick'], first: 'Rooftop', id: uuid(1),
    asks: [uuid(1), uuid(2), uuid(3), uuid(4)],
  },
  'a category': {
    page: () => <DiscoveryCategoryTab category="food" destination="Da Nang" onSelectPlace={jest.fn()} onAddToPlan={jest.fn()} />,
    names: ['Rooftop', 'Dragon Bridge', 'Pier', 'Kiosk'], first: 'Rooftop', id: uuid(1), asks: [uuid(1), uuid(2)],
  },
  'Compass Picks': {
    page: () => <CompassPicksSection city="Da Nang" />,
    names: ['Noodles', 'Concert'], first: 'Noodles', id: uuid(5), asks: [`event/${uuid(6)}`, `place/place:${uuid(5)}`],
  },
};

describe.each(Object.entries(surfaces))('%s', (name, { page, names, first, id, asks }) => {
  const open = async () => { await render(page()); await pass(0); expect(order(...names)).toEqual(names); };

  it('loses a withdrawn card within five seconds, and nothing else moves', async () => {
    await open();
    const lists = mockServer.lists;
    await pass(3_100); // the first question found everything in place
    mockServer.gone.add(id);
    await pass(5_000);
    expect(order(...names)).toEqual(names.filter((one) => one !== first));
    expect(mockServer.lists).toBe(lists);
  });

  it('asks only for what a person can withdraw, and only while the app is in front', async () => {
    await open();
    await pass(3_100);
    expect(mockServer.asked).toHaveLength(1);
    expect(lastAsked()).toEqual(asks);
    await app('background');
    await pass(30_000);
    expect(mockServer.asked).toHaveLength(1);
  });

  it('keeps every card while the server fails, and asks less and less often', async () => {
    await open();
    mockServer.down = true;
    mockServer.gone.add(id);
    await pass(30_000); // after 3, 9 and 21 seconds
    expect(mockServer.asked).toHaveLength(3);
    expect(order(...names)).toEqual(names);
    mockServer.down = false;
    await pass(24_000);
    expect(there(first)).toEqual([]);
  });

  it('asks nothing for somebody who is signed out', async () => {
    disposeObservedOwnerSession();
    setDiscoveryViewerFromSession(null);
    mockSession = { isAuthed: false, userId: null };
    await render(page());
    await pass(20_000);
    expect(mockServer.asked).toEqual([]);
  });
});

it('Compass’s own list in For You loses a withdrawn card and is not read again for it', async () => {
  mockOnePipeline = false;
  await render(<ForYouTab destination="Da Nang" onAddToPlan={jest.fn()} />);
  await pass(0);
  const lists = mockServer.lists;
  expect(there('Noodles', 'Concert')).toEqual(['Noodles', 'Concert']);
  mockServer.gone.add(uuid(6));
  await pass(5_000);
  expect(there('Noodles', 'Concert')).toEqual(['Noodles']);
  expect(mockServer.lists).toBe(lists);
});

describe.each([
  ['Compass Picks', () => <CompassPicksSection city="Da Nang" />],
  ['Compass’s own list in For You', () => <ForYouTab destination="Da Nang" onAddToPlan={jest.fn()} />],
])('%s', (_name, page) => {
  const notice = () => screen.queryAllByText('Some picks couldn’t be loaded just now, so this list may be incomplete.');
  beforeEach(() => { mockOnePipeline = false; });

  it('says that it lacks something when the server could not read all of it, also after a card was withdrawn', async () => {
    mockServer.unread = ['events'];
    await render(page());
    await pass(0);
    expect(there('Noodles', 'Concert')).toEqual(['Noodles', 'Concert']);
    expect(notice()).toHaveLength(1);
    mockServer.gone.add(uuid(6));
    await pass(5_000);
    expect(there('Noodles', 'Concert')).toEqual(['Noodles']);
    expect(notice()).toHaveLength(1);
  });

  it.each([[undefined], [[]]])('says nothing of the kind about a whole list (%p)', async (unread) => {
    mockServer.unread = unread;
    await render(page());
    await pass(0);
    expect(there('Noodles', 'Concert')).toEqual(['Noodles', 'Concert']);
    expect(notice()).toHaveLength(0);
  });
});

it('does not say it about the place page, which the Compass list is no part of', async () => {
  mockServer.unread = ['events'];
  await render(<ForYouTab destination="Da Nang" onAddToPlan={jest.fn()} />);
  await pass(0);
  expect(there('Rooftop')).toEqual(['Rooftop']);
  expect(screen.queryByTestId('for-you-compass-partial')).toBeNull();
});

it('reads the Compass list again, by its own rule, when the server gives no recommendations any more', async () => {
  await render(<CompassPicksSection city="Da Nang" />);
  await pass(0);
  mockServer.closed = true;
  await pass(3_500);
  expect(mockServer.lists).toBe(2);
  expect(there('Noodles', 'Concert')).toEqual([]);
});
