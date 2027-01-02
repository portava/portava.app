/**
 * ForYouTab — somebody who was blocked, or withdrew, while the app was away is gone after the return.
 *
 * The tab, its rails, the community list, Compass's list and the return are real. The services stand for the
 * server: it leaves out whoever is `gone`, and answers nobody while it is `down`.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { AppState } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { act, render, screen } from '@testing-library/react-native';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

const mockServer = { gone: new Set<string>(), down: false, reads: [] as string[], answer: null as Promise<void> | null, places: [] as typeof mockPlaces };
const mockSentAt: unknown[][] = [];
/** One read of one list: noted, then answered (or not) with what is there when the answer leaves. */
async function mockRead<T extends object>(list: string, rows: (T & { by?: string })[]): Promise<T[] | null> {
  mockServer.reads.push(list);
  await mockServer.answer;
  return mockServer.down ? null : rows.filter((row) => !row.by || !mockServer.gone.has(row.by));
}

const CATALOGUE_ID = '2b9d6c33-7f51-4c0b-8a6e-1d2c3b4a5f60';
const mockPlaces: { id: string; canonicalPlaceId?: string; name: string; by?: string }[] = [
  { id: 'db/gem-1', name: 'Mai’s rooftop', by: 'mai' },
  { id: 'db/gem-2', name: 'Tom’s pier', by: 'tom' },
  { id: `db/${CATALOGUE_ID}`, canonicalPlaceId: CATALOGUE_ID, name: 'Dragon Bridge' },
  { id: 'node/7', name: 'Corner kiosk' },
];
const mockShared = (by: string, label: string) => ({ id: `${label}-${by}`, name: `${label} of ${by}`, title: `${label} of ${by}`, by });
const mockBoth = (label: string) => [mockShared('mai', label), mockShared('tom', label)];

// NOTE: intentionally exhaustive — the server's side of the tab; the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({
  getCachedDiscoveryPlaces: () => null,
  getSavedPlaceIds: async () => ({ ok: true, ids: [] }),
  getDiscoveryPlaces: async (...args: unknown[]) => {
    mockSentAt.push(args.slice(8, 12)); // the centre, and the traveler's own position for Nearest
    const places = await mockRead('places', mockServer.places);
    return places ? { ok: true, data: { places } } : { ok: false, error: 'offline' };
  },
  getDiscoveryFeed: async () => {
    const posts = await mockRead('event posts', mockBoth('Post'));
    return posts ? { ok: true, data: { posts, sessionId: 's' } } : { ok: false, error: 'offline' };
  },
  getCommunityPlaces: async () => {
    const items = await mockRead('community', [
      ...mockBoth('Gem').map((row) => ({ ...row, placeType: 'hidden_gem' })), ...mockBoth('Pick').map((row) => ({ ...row, placeType: 'traveler_pick' })),
    ]);
    return items ? { ok: true, data: { items, city: 'Da Nang', total: items.length } } : { ok: false, error: 'offline' };
  },
}));
jest.mock('../../../services/discoveryRecommendations', () => ({
  ...jest.requireActual('../../../services/discoveryRecommendations'),
  getOutputKindRecommendations: async (kind: string) => {
    const items = await mockRead(kind, mockBoth(kind));
    if (!items) return { ok: false, reason: 'network' };
    return { ok: true, kind, rankedBy: 'pde', items: kind === 'emerging_discoveries' ? items.map((place) => ({ place, trendState: 'emerging' })) : items };
  },
}));
// NOTE: intentionally exhaustive — the real module imports Supabase; only the section read matters here.
jest.mock('../../../services/compass', () => ({
  postCompassFrontloadEvent: jest.fn().mockResolvedValue(undefined), postCompassContext: jest.fn().mockResolvedValue(undefined),
  reportCompassViewed: jest.fn().mockResolvedValue(undefined), fetchCompassSettings: jest.fn().mockResolvedValue({ data: null, error: null }),
  fetchCompassPreferences: jest.fn().mockResolvedValue({ data: null, error: null }),
  getCachedFeed: async () => null, setCachedFeed: async () => {}, clearCachedFeed: async () => {},
  fetchCompassSection: async () => {
    const items = await mockRead('Compass', [{ id: 'place:1', type: 'place', category: 'food', title: 'Compass says noodles' }]);
    return items ? { ok: true, data: { sections: [{ name: 'for_you', total: 1, items }], nextCursor: null, fallback: false, compassEnabled: true } }
      : { ok: false, error: 'network_error' };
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
// NOTE: a signed-in viewer; the real provider opens the login.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, userId: 'viewer' }) }));
let mockOnePipeline = true;
// NOTE: the server's switches, set by each case.
jest.mock('../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'discovery_output_kinds_enabled' || (key === 'discovery_for_you_pde_enabled' && mockOnePipeline) }),
}));

const Null = () => null;
const mockLine = (text: string) => { const { Text } = jest.requireActual('react-native'); return <Text key={text}>{text}</Text>; };
// NOTE: cards that show their one line; their own controls are not under test.
jest.mock('../PlaceCard', () => ({ __esModule: true, default: ({ place }: { place: { name: string } }) => mockLine(place.name) }));
// NOTE: a card that shows its one line.
jest.mock('../DiscoveryEventPostCard', () => ({ DiscoveryEventPostCard: ({ post }: { post: { name: string } }) => mockLine(post.name) }));
// NOTE: the gems of the city, one line for each.
jest.mock('../city/CityGems', () => ({ CityGems: ({ gems }: { gems: { name: string }[] }) => gems.map((gem) => mockLine(gem.name)) }));
// NOTE: the two community sections, one line for each card.
jest.mock('../../DiscoveryWall', () => ({
  TravelerPicksSection: ({ picks }: { picks: { place: string }[] }) => picks.map((pick) => mockLine(pick.place)),
  prefillSavedPlaceIds: jest.fn(),
}));
// NOTE: the full map, one line for each pin.
jest.mock('../DiscoveryMapView', () => ({ DiscoveryMapView: ({ places }: { places: { id: string; name: string }[] }) => places.map((place) => mockLine(`pin ${place.name}`)) }));
// NOTE: intentional stubs — sheets, menus and sections that load for themselves; not under test.
jest.mock('../PlaceDetailSheet', () => ({ PlaceDetailSheet: Null }));
// NOTE: intentional stub — not under test.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: intentional stub — not under test.
jest.mock('../../DiscoveryShareSheet', () => ({ DiscoveryShareSheet: Null }));
// NOTE: intentional stub — not under test.
jest.mock('../../compass/CompassFeedbackMenu', () => ({ CompassFeedbackMenu: Null }));
// NOTE: intentional stub — not under test.
jest.mock('../../compass/CompassWhySheet', () => ({ CompassWhySheet: Null }));
// NOTE: intentional stub — it leaves the page while the app is away.
jest.mock('../../compass/CompassTravelerRow', () => ({ CompassTravelerRow: Null }));
// NOTE: intentional stub — its return has its own test.
jest.mock('../../compass/CompassPicksSection', () => ({ CompassPicksSection: Null }));
// NOTE: intentional stub — not under test.
jest.mock('../../compass/CompassOnboardingCard', () => ({ CompassOnboardingCard: Null }));
// NOTE: intentional stub — pulls the SVG native module.
jest.mock('../../icons/TelegraphSendIcon', () => ({ TelegraphSendIcon: Null }));

import { answerPermissionWith } from '../../../hooks/positionHeld.ts';
import { ForYouTab } from '../ForYouTab.tsx';

const LISTS = ['community', 'emerging_discoveries', 'event posts', 'places', 'shared_moments', 'trails'];
const linesOf = (who: RegExp) => screen.queryAllByText(who).length;
/** What was asked since the last look. */
const asked = () => mockServer.reads.splice(0).sort();

const listeners = { app: [] as ((state: string) => void)[], focus: [] as (() => void)[] };
let front = true;
const page = {
  isFocused: () => front,
  addListener: (type: string, listener: () => void) => {
    if (type === 'focus') listeners.focus.push(listener);
    return () => { listeners.focus = listeners.focus.filter((other) => other !== listener); };
  },
};
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const app = (...states: string[]) => act(async () => { for (const state of states) for (const tell of [...listeners.app]) tell(state); });
const focus = () => act(async () => { for (const tell of [...listeners.focus]) tell(); });
let clock = 0;

async function openTab(more: object = {}) {
  await render(<NavigationContext.Provider value={page as never}><ForYouTab destination="Da Nang" onAddToPlan={jest.fn()} {...more} /></NavigationContext.Provider>);
  await settle();
}

beforeEach(() => {
  Object.assign(mockServer, { gone: new Set(), down: false, reads: [], answer: null, places: mockPlaces });
  Object.assign(listeners, { app: [], focus: [] });
  front = true; clock = 0; mockOnePipeline = true;
  const now = Date.now;
  jest.spyOn(Date, 'now').mockImplementation(() => now() + clock);
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, listener: (state: string) => void) => {
    if (type === 'change') listeners.app.push(listener);
    return { remove: () => { listeners.app = listeners.app.filter((other) => other !== listener); } };
  }) as never);
  seedObservedOwnerSession('viewer', 'one');
  setDiscoveryViewerFromSession('viewer');
});
afterEach(() => {
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
});

it('asks every list once on return, and whoever was blocked meanwhile is gone', async () => {
  await openTab();
  expect(asked()).toEqual(LISTS);
  // A place, a post, a trail, a shared moment, an emerging place, a gem and a pick.
  expect(linesOf(/mai/i)).toBe(7);

  await app('inactive', 'background');
  mockServer.gone.add('mai');
  clock += 61_000;
  let answer!: () => void;
  mockServer.answer = new Promise((resolve) => { answer = resolve; });
  await app('active');
  // The page comes to the front as well: still one read for each list.
  await focus();
  expect(asked()).toEqual(LISTS);
  // Nothing jumps while the answers are on their way.
  expect(linesOf(/mai/i)).toBe(7);

  await act(async () => { answer(); });
  await settle();
  expect(linesOf(/mai/i)).toBe(0);
  expect(linesOf(/tom/i)).toBe(7);
  expect(screen.getByText('Dragon Bridge')).toBeTruthy();
});

it('shows nobody from before when the lists cannot be read on return', async () => {
  await openTab();
  mockServer.gone.add('mai');
  mockServer.down = true;
  clock += 61_000;
  await app('background', 'active');
  await settle();
  // Nobody can tell now who was blocked, so everything somebody gave goes, and the page says so.
  expect(linesOf(/mai|tom/i)).toBe(0);
  expect(screen.getByTestId('for-you-partial')).toBeTruthy();
  expect(screen.getByTestId('for-you-community-refused')).toBeTruthy();
  expect(screen.getByTestId('discovery-event-posts-rail-unavailable')).toBeTruthy();
  // What nobody gave stays: the places of the catalogue and of the map.
  expect(screen.getByText('Dragon Bridge')).toBeTruthy();
  expect(screen.getByText('Corner kiosk')).toBeTruthy();
});

it('does not call an unreadable place page a short one when nothing of it may stay', async () => {
  mockServer.places = mockPlaces.filter((place) => place.by);
  await openTab();
  mockServer.down = true;
  clock += 61_000;
  await app('background', 'active');
  await settle();
  expect(linesOf(/mai|tom/i)).toBe(0);
  expect(screen.queryByTestId('for-you-partial')).toBeNull();
  expect(screen.getByText(/Couldn't load recommendations for Da Nang/)).toBeTruthy();
});

it('asks nothing while the page is not in front, and once when it is again', async () => {
  await openTab();
  asked();
  front = false;
  mockServer.gone.add('mai');
  clock += 61_000;
  await app('background', 'active');
  await settle();
  expect(asked()).toEqual([]);
  front = true;
  await focus();
  await settle();
  expect(asked()).toEqual(LISTS);
  expect(linesOf(/mai/i)).toBe(0);
});

it.each(['granted', 'denied'])('reads the places again with the position of the traveler only while it stands (%s)', async (permission) => {
  const at = { lat: 16.054407, lng: 108.202167, userLat: 16.054407, userLng: 108.202167 };
  const tab = (where: object) => (
    <NavigationContext.Provider value={page as never}><ForYouTab destination="Da Nang" sortBy="nearest" onAddToPlan={jest.fn()} {...where} /></NavigationContext.Provider>
  );
  const view = await render(tab(at));
  await settle();
  mockSentAt.length = 0;
  answerPermissionWith(async () => permission);
  clock += 61_000;
  await app('background', 'active');
  await settle();
  const here = [at.lat, at.lng, at.userLat, at.userLng];
  expect(mockSentAt).toEqual(permission === 'granted' ? [here] : []);
  if (permission === 'granted') return;
  await view.rerender(tab({ lat: null, lng: null, userLat: null, userLng: null })); // LocationContext takes it away
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 1_300); }); });
  expect(mockSentAt.length).toBeGreaterThan(0);
  expect(mockSentAt.flat().every((value) => value === null)).toBe(true);
});

it('asks for the numbers of the tabs again when they are old, also when it comes back from another screen', async () => {
  const again = jest.fn();
  await openTab({ cityPages: { radiusKm: 15, options: {}, again } });
  clock += 30_000;
  await focus();
  expect(again).not.toHaveBeenCalled();
  clock += 61_000;
  await focus();
  expect(again.mock.calls).toEqual([[true]]); // the screen knows how old they are
});

it('asks nothing after a short absence or a system dialog', async () => {
  await openTab();
  asked();
  await app('background', 'active');
  clock += 61_000;
  await app('inactive', 'active');
  await settle();
  expect(asked()).toEqual([]);
});

describe('while Compass’s own list is on the screen (the switch is off)', () => {
  beforeEach(() => { mockOnePipeline = false; });
  const REST = ['Compass', ...LISTS.filter((list) => list !== 'places')];

  it('reads the page behind it on the return while the map draws it', async () => {
    await openTab({ viewMode: 'map' });
    expect(asked()).toEqual(['Compass', 'community', 'places']);
    expect(screen.getByText('pin Mai’s rooftop')).toBeTruthy();
    clock += 61_000;
    mockServer.gone.add('mai');
    await app('background', 'active');
    await settle();
    expect(asked()).toEqual(['Compass', 'community', 'places']);
    expect(linesOf(/mai/i)).toBe(0);
    expect(screen.getByText('pin Tom’s pier')).toBeTruthy();
  });

  it('does not read the page behind it, and reads it once it takes the list’s place', async () => {
    await openTab();
    expect(asked()).toEqual(['Compass', ...LISTS]);
    expect(screen.getByText('Compass says noodles')).toBeTruthy();
    expect(screen.queryByText('Mai’s rooftop')).toBeNull();

    clock += 61_000;
    await app('background', 'active');
    await settle();
    expect(asked()).toEqual(REST);
    expect(screen.getByText('Compass says noodles')).toBeTruthy();

    clock += 61_000;
    mockServer.gone.add('mai');
    mockServer.down = true;
    await app('background', 'active');
    await settle();
    expect(asked()).toEqual(['Compass', ...LISTS]);
    expect(screen.queryByText('Compass says noodles')).toBeNull();
    expect(linesOf(/mai|tom/i)).toBe(0);
    expect(screen.getByText('Dragon Bridge')).toBeTruthy();
  });
});
