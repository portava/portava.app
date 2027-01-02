/**
 * ForYouTab — a CACHED partial page is replayed as partial (census-discovery
 * §126, wave W; DV-83, §98.1 finding 2; ported from PR #530 round 3).
 *
 * `getDiscoveryPlaces` caches a `coverage: "partial"` body on purpose — its
 * rows are real — with the refusal intact (services/discovery.ts, the
 * `!refusedEverything` cache write). ForYouTab's SWR hydration painted that
 * page with `source 'none'` and `osmPartial false`, and the incomplete notice
 * requires `source === 'osm'`. So while the refetch was in flight, a page the
 * server had said was incomplete was shown as whole: the cards, no notice. The
 * same page fresh from the network showed the notice.
 *
 *   H1  a cached partial page with places: `for-you-partial` while the refetch is pending
 *   H2  a cached partial page with no places: the partial-empty state, never "No recommendations yet"
 *   H3  the notice follows the refetch: a complete answer clears it
 *   H0  the first frame, before the hydration effect runs, already states it
 *   C1  CONTROL: the same partial page fresh from the network shows the notice
 *   C2  CONTROL: a cached COMPLETE page shows no notice while the refetch is pending
 *   C3  CONTROL: no cache — the skeleton, then the network decides (no notice from nothing)
 *   C4  CONTROL: the first frame of a cached COMPLETE page states no notice
 *
 * Run with: npx jest src/components/discovery/__tests__/ForYouTab.cachedPartial.component.test.tsx
 */

import React from 'react';
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react-native';

// ── React: effects can be held off for one render (H0 reads the first frame) ──

const mockHoldEffects = { current: false };
// NOTE: requireActual is safe here — React has no native or network import. Only
// `useEffect` is wrapped, and it delegates unless H0 holds effects off.
jest.mock('react', () => {
  const actual = jest.requireActual('react');
  return { ...actual, useEffect: (fn: () => void, deps?: unknown[]) => (mockHoldEffects.current ? undefined : actual.useEffect(fn, deps)) };
});

// ── Services ──────────────────────────────────────────────────────────────────

const mockGetDiscoveryPlaces       = jest.fn();
const mockGetCachedDiscoveryPlaces = jest.fn();
const mockGetSavedPlaceIds         = jest.fn();

// NOTE: intentionally exhaustive — the real module imports Supabase; spreading
// requireActual would load the client and OOM the Jest runner.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces:       (...args: unknown[]) => mockGetDiscoveryPlaces(...args),
  getSavedPlaceIds:         (...args: unknown[]) => mockGetSavedPlaceIds(...args),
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

// NOTE: intentionally exhaustive — the real hook opens Compass WebSocket.
jest.mock('../../../hooks/compass/useCompassFeed', () => ({
  useCompassFeed: () => ({ data: null, compassEnabled: false, refresh: jest.fn() }),
}));

// NOTE: intentionally exhaustive — the real hook fetches community posts.
// The lane's state is set per test: the hook ALREADY computes a `refused` flag
// (useCommunityDiscovery.ts), and property (3) below is about whether this
// screen reads it. The default below is the quiet, healthy, empty city, which
// is what every pre-existing case in this file assumes.
const mockCommunityState: { current: Record<string, unknown> } = {
  current: { gems: [], picks: [], places: [], loading: false, refused: false },
};
// `jest.requireActual` is NOT the fix here — the real module reaches Supabase at
// import time, which is why this component test mocks it at all. It exports one
// symbol today, so the stand-in is complete.
// NOTE: intentionally exhaustive; see the block above for what it stands in for.
jest.mock('../../../hooks/useCommunityDiscovery', () => ({
  useCommunityDiscovery: () => mockCommunityState.current,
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

// `prefillSavedPlaceIds` is THE probe for property (1): it is the one call that
// writes the bookmark state DiscoveryWall's cards read. Every assertion about
// bookmarks surviving is an assertion about whether, and with what, it was
// called.
const mockPrefillSavedPlaceIds = jest.fn();
// NOTE: the gems of the city, drawn as one block for the same positive controls.
jest.mock('../city/CityGems', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { CityGems: () => React.createElement(View, { testID: 'hidden-gems-section' }) };
});
// NOTE: intentional stub — not under test; pulls Supabase + community data.
jest.mock('../../DiscoveryWall', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    // Rendered rather than nulled so the POSITIVE CONTROLS in property (3) can
    // show that a lane which DID answer still puts its sections on screen.
    TravelerPicksSection: () => React.createElement(View, { testID: 'traveler-picks-section' }),
    prefillSavedPlaceIds: (...args: unknown[]) => mockPrefillSavedPlaceIds(...args),
  };
});
// NOTE: intentional stub — not under test; pulls reanimated animations.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));

// ── Imports after mocks ───────────────────────────────────────────────────────

import { ForYouTab } from '../ForYouTab.tsx'; import { noteShareSheet } from '../../../hooks/useUnderShareSheet.ts';

const PARTIAL_REFUSAL = {
  class: 'upstream_unavailable', code: 'overpass_unavailable', route: 'GET /discovery',
  coverage: 'partial' as const, failedSources: ['overpass'],
};
const PLACE = { id: 'p1', name: 'Cafe A', category: 'food', type: null, description: null,
  distanceKm: null, lat: null, lng: null, tags: [], address: null, website: null,
  phone: null, openingHours: null, rating: null, isOpenNow: null };
const PARTIAL_PAGE = { places: [PLACE], total: 1, destination: 'Lisbon', cached: false, refusal: PARTIAL_REFUSAL };
const PARTIAL_EMPTY_PAGE = { places: [], total: 0, destination: 'Lisbon', cached: false, refusal: PARTIAL_REFUSAL };
const COMPLETE_PAGE = { places: [PLACE], total: 1, destination: 'Lisbon', cached: false };

/** RNTL v14's `render` is async in this project — every call site awaits it. */
async function renderTab() {
  return render(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} />);
}

/** A refetch that has not answered yet: the window the cached page is on screen alone. */
function pendingRefetch(): (value: unknown) => void {
  let resolve: (value: unknown) => void = () => undefined;
  mockGetDiscoveryPlaces.mockReturnValue(new Promise((r) => { resolve = r; }));
  return (value) => resolve(value);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCommunityState.current = { gems: [], picks: [], places: [], loading: false, refused: false };
  mockGetCachedDiscoveryPlaces.mockReturnValue(null);
  mockGetSavedPlaceIds.mockResolvedValue({ ok: true, ids: [] });
});

afterEach(async () => { await act(async () => {}); });

describe('ForYouTab — the SWR replay keeps a partial page partial (§126)', () => {
  it('H1 a cached partial page with places states the incomplete notice while the refetch is pending', async () => {
    mockGetCachedDiscoveryPlaces.mockReturnValue(PARTIAL_PAGE);
    pendingRefetch();
    await renderTab();
    await act(async () => {});
    expect(mockGetDiscoveryPlaces).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('for-you-partial')).toBeTruthy();
    expect(screen.queryByTestId('for-you-partial-empty')).toBeNull();
  });

  it('H2 a cached partial page with no places is the partial-empty state, never "No recommendations yet"', async () => {
    mockGetCachedDiscoveryPlaces.mockReturnValue(PARTIAL_EMPTY_PAGE);
    pendingRefetch();
    await renderTab();
    await act(async () => {});
    expect(screen.getByTestId('for-you-partial-empty')).toBeTruthy();
    expect(screen.queryByText('No recommendations yet')).toBeNull();
  });

  it('H3 the notice follows the refetch: a complete answer clears it', async () => {
    mockGetCachedDiscoveryPlaces.mockReturnValue(PARTIAL_PAGE);
    const answer = pendingRefetch();
    await renderTab();
    await act(async () => {});
    expect(screen.getByTestId('for-you-partial')).toBeTruthy();
    await act(async () => { answer({ ok: true, data: COMPLETE_PAGE }); });
    await waitFor(() => expect(screen.queryByTestId('for-you-partial')).toBeNull());
  });

  it('H0 the FIRST frame, before any effect has run, already states the notice', async () => {
    // The tab seeds its cards from the cache during its first render (the
    // `useState` initialiser), so the frame painted before the hydration effect
    // runs must already carry the page's coverage. Effects are held off for this
    // one render so that frame is what the assertion reads.
    mockGetCachedDiscoveryPlaces.mockReturnValue(PARTIAL_PAGE);
    pendingRefetch();
    mockHoldEffects.current = true;
    try {
      await renderTab();
      expect(mockGetDiscoveryPlaces).not.toHaveBeenCalled();
      expect(screen.getByTestId('for-you-partial')).toBeTruthy();
    } finally { mockHoldEffects.current = false; }
  });

  it('C4 CONTROL: the first frame of a cached COMPLETE page states no notice', async () => {
    mockGetCachedDiscoveryPlaces.mockReturnValue(COMPLETE_PAGE);
    pendingRefetch();
    mockHoldEffects.current = true;
    try {
      await renderTab();
      expect(screen.queryByTestId('for-you-partial')).toBeNull();
      expect(screen.queryByTestId('for-you-partial-empty')).toBeNull();
    } finally { mockHoldEffects.current = false; }
  });

  it('C1 CONTROL: the same partial page fresh from the network states the notice', async () => {
    mockGetDiscoveryPlaces.mockResolvedValue({ ok: true, data: PARTIAL_PAGE });
    await renderTab();
    expect(await screen.findByTestId('for-you-partial')).toBeTruthy();
  });

  it('C2 CONTROL: a cached COMPLETE page states no notice while the refetch is pending', async () => {
    mockGetCachedDiscoveryPlaces.mockReturnValue(COMPLETE_PAGE);
    pendingRefetch();
    await renderTab();
    await act(async () => {});
    expect(mockGetDiscoveryPlaces).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('for-you-partial')).toBeNull();
    expect(screen.queryByTestId('for-you-partial-empty')).toBeNull();
  });

  // The viewer of a highlight hangs on the card it was opened from, and an iPhone freezes when that goes under the share sheet.
  it('the traveler places stay while the share sheet of the phone lies above, also when they are asked for anew', async () => {
    mockGetDiscoveryPlaces.mockResolvedValue({ ok: true, data: COMPLETE_PAGE });
    mockCommunityState.current = { gems: [{ id: 'g1' }], picks: [], places: [], loading: false, refused: false };
    const view = await renderTab();
    await act(async () => { noteShareSheet(true); });
    mockCommunityState.current = { gems: [], picks: [], places: [], loading: true, refused: false };
    await view.rerender(<ForYouTab destination="Lisbon" onAddToPlan={jest.fn()} />);
    expect(screen.queryByTestId('hidden-gems-section')).not.toBeNull();
    await act(async () => { noteShareSheet(false); });
    expect(screen.queryByTestId('hidden-gems-section')).toBeNull();
  });

  it('C3 CONTROL: with no cache and the refetch pending, no notice is invented', async () => {
    pendingRefetch();
    await renderTab();
    await act(async () => {});
    expect(screen.queryByTestId('for-you-partial')).toBeNull();
    expect(screen.queryByTestId('for-you-partial-empty')).toBeNull();
  });
});

// The neighborhoods and the dots of the map are built from the pages behind the numbers of the tabs, next to the list's own page.
describe('ForYouTab — the sections of the city say when a page behind them was incomplete (DV-83)', () => {
  const at = (id: string, name: string) => ({ ...PLACE, id, name, neighborhood: 'Alfama', lat: 38.71 + Number(id) / 100, lng: -9.13 - Number(id) / 100 });
  const ALFAMA = [at('1', 'Cafe A'), at('2', 'Cafe B')];
  const again = jest.fn();
  const OPTIONS = { minRating: 4, lat: 38.72, lng: -9.14 };
  /** What the cache holds for each category. Like the real one it answers the whole question only: a page that was counted with other filters is another page. An old one is handed out only to who takes any age. */
  const cached = (pages: Record<string, object | null>, old = false) => mockGetCachedDiscoveryPlaces.mockImplementation((city: string, category: string, radiusKm: number, page: number, mode: unknown, options: unknown, anyAge: unknown) => (
    city === 'Lisbon' && radiusKm === 15 && page === 1 && mode === 'food' && (!old || anyAge === true) && JSON.stringify(options) === JSON.stringify(OPTIONS) ? pages[category] ?? null : null));
  const tab = (short: string[] = [], counting = false) => (
    <ForYouTab destination="Lisbon" intentMode={'food' as never} onAddToPlan={jest.fn()} cityPages={{ radiusKm: 15, options: OPTIONS, short, counting, again }} />
  );
  const said = () => [screen.queryByTestId('city-neighborhoods-partial') !== null, screen.queryByTestId('city-map-partial') !== null];
  beforeEach(() => { mockGetDiscoveryPlaces.mockResolvedValue({ ok: true, data: { ...COMPLETE_PAGE, places: [] } }); });

  it('N1 a partial page of one category is said at the neighborhoods and at the dots, with the places kept', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: ALFAMA, refusal: PARTIAL_REFUSAL } });
    await render(tab());
    await act(async () => {});
    expect(screen.getByLabelText('Alfama, 2 places')).toBeTruthy();
    expect(said()).toEqual([true, true]);
  });

  it('N2 CONTROL: whole pages say nothing, and neither does a round that still goes on', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: ALFAMA } });
    const view = await render(tab());
    await act(async () => {});
    expect(screen.getByLabelText('Alfama, 2 places')).toBeTruthy();
    expect(said()).toEqual([false, false]);
    await view.rerender(tab([], true));
    expect(said()).toEqual([false, false]);
  });

  it('N3 a category that the round could not read whole is missing here too', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: ALFAMA } });
    await render(tab(['beaches']));
    await act(async () => {});
    expect(said()).toEqual([true, true]);
  });

  it('N9 a category that is refused when it is opened takes its page with it, and that is said', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: [...ALFAMA, at('3', 'Cafe C')] }, places: { ...COMPLETE_PAGE, places: ALFAMA } });
    const view = await render(tab());
    await act(async () => {});
    expect(screen.getByLabelText('Alfama, 3 places')).toBeTruthy();
    expect(said()).toEqual([false, false]);
    await view.unmount(); // its tab was opened, and the list got a refusal
    cached({ places: { ...COMPLETE_PAGE, places: ALFAMA } });
    await render(tab(['food']));
    await act(async () => {});
    expect(screen.getByLabelText('Alfama, 2 places')).toBeTruthy();
    expect(said()).toEqual([true, true]);
  });

  it('N4 events tell nothing about the parts of the city, so a short answer there changes nothing', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: ALFAMA } });
    await render(tab(['events']));
    await act(async () => {});
    expect(said()).toEqual([false, false]);
  });

  it.each([
    ['the list answered in part', { ok: true, data: { ...PARTIAL_EMPTY_PAGE } }, {}],
    ['the list was refused', { ok: true, data: { ...PARTIAL_EMPTY_PAGE, refusal: { ...PARTIAL_REFUSAL, coverage: 'nothing' } } }, {}],
    ['the list did not arrive', { ok: false, error: 'offline' }, {}],
    ['the traveler places answered in part', null, { incomplete: true }],
    ['the traveler places were refused', null, { refused: true }],
  ])('N5 the same when %s', async (_how, answer, community) => {
    cached({ food: { ...COMPLETE_PAGE, places: ALFAMA } });
    if (answer) mockGetDiscoveryPlaces.mockResolvedValue(answer);
    mockCommunityState.current = { ...mockCommunityState.current, ...community };
    await render(tab());
    await act(async () => {});
    expect(said()).toEqual([true, true]);
  });

  it('N6 half an answer without a neighborhood offers to ask again, and that asks for the pages too', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: [], refusal: PARTIAL_REFUSAL } });
    await render(tab());
    await act(async () => {});
    const asked = mockGetDiscoveryPlaces.mock.calls.length;
    await fireEvent.press(within(screen.getByTestId('city-neighborhoods-partial')).getByText('Try again'));
    expect(again.mock.calls).toEqual([[false]]); // now, whatever the age of the round
    expect(mockGetDiscoveryPlaces.mock.calls.length).toBeGreaterThan(asked);
  });

  it('N8 while categories are still on their way, a missing neighborhood is no news', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: [], refusal: PARTIAL_REFUSAL } });
    const view = await render(tab([], true));
    await act(async () => {});
    expect(said()).toEqual([false, false]);
    await view.rerender(tab());
    expect(said()).toEqual([true, false]);
  });

  it.each(['the list', 'the traveler places'])('N10 the same while %s is on its way', async (which) => {
    cached({ food: { ...COMPLETE_PAGE, places: [], refusal: PARTIAL_REFUSAL } });
    const list = which === 'the list' ? pendingRefetch() : undefined;
    if (!list) mockCommunityState.current = { ...mockCommunityState.current, loading: true };
    const view = await render(tab());
    await act(async () => {});
    expect(said()).toEqual([false, false]);
    mockCommunityState.current = { ...mockCommunityState.current, loading: false };
    await act(async () => { list?.({ ok: true, data: { ...COMPLETE_PAGE, places: [] } }); });
    await view.rerender(tab());
    expect(said()).toEqual([true, false]);
  });

  it('N7 CONTROL: a refresh of whole pages counts every category again only when the round is old', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: ALFAMA } });
    await render(tab());
    await act(async () => {});
    await act(async () => { screen.getByTestId('main-scroll').props.refreshControl.props.onRefresh(); });
    expect(again.mock.calls).toEqual([[true]]);
  });

  it('N11 a category that was short and has been read whole since is not missing any more', async () => {
    cached({ food: { ...COMPLETE_PAGE, places: ALFAMA } });
    await render(tab(['food']));
    await act(async () => {});
    expect(screen.getByLabelText('Alfama, 2 places')).toBeTruthy();
    expect(said()).toEqual([false, false]);
  });

  it('N12 a page past its four minutes keeps the places that nobody gave; whoever gave one may be blocked by now', async () => {
    const spot = (id: string) => ({ ...at('1', id), id });
    const page = { ...COMPLETE_PAGE, places: [spot('node/1'), spot('way/2'), spot('db/3')] };
    cached({ food: page }, true);
    const view = await render(tab());
    await act(async () => {});
    expect(screen.getByLabelText('Alfama, 2 places')).toBeTruthy();
    expect(said()).toEqual([false, false]); // nothing failed: a guest's round reads no page, and would never end the notice
    expect(again.mock.calls).toEqual([[true]]); // whose round does read them gets the third place back by itself
    await view.rerender(tab([], true));
    await view.rerender(tab());
    expect(again).toHaveBeenCalledTimes(1); // one question, not one for each answer
    await view.rerender(tab(['food'])); // that round could not read the page
    expect(said()).toEqual([true, true]);
    cached({ food: page });
    await view.rerender(tab([], true));
    expect(screen.getByLabelText('Alfama, 3 places')).toBeTruthy();
  });
});
