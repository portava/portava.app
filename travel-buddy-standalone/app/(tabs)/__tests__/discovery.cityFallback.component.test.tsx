/**
 * DiscoveryHub — what city the screen claims you are in.
 *
 * ## The defect
 *
 * `destination` and `debouncedDestination` were both seeded with
 * `locationState.place.city ?? 'Paris'`. The fallback applied to the city NAME
 * only: `destinationLat`/`destinationLng` immediately below resolve from
 * `locationState.coords` and fall back to null, never to Paris coordinates.
 *
 * So when GPS produced a fix whose reverse geocode returned no city name —
 * a real state the location layer models deliberately (buildGpsState discards
 * the previous place wholesale, activeLocation.state.ts:48, and :52 carries the
 * user message "We found your location, but couldn't name the city yet") — the
 * screen fetched content for the user's real coordinates and labelled it
 * "Paris". The owner saw exactly that while sitting in Asia.
 *
 * ## What these assertions hold
 *
 * The invariant the bug violated: **the city name and the coordinates come from
 * the same source, or neither is shown.** That is why every test below reads
 * the name and the coordinates together rather than checking the name alone —
 * a name-only assertion is what the original code would have passed.
 *
 * Assertions read the rendered tree. `destination` reaching ForYouTab and
 * DestinationBar is the whole observable behaviour; the state variable holding
 * a different value would change nothing on screen and is not what was wrong.
 */

import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { saveSortForCategory } from '../../../src/components/discovery/discoveryFilterStorage.ts';
import DiscoveryHub from '../discovery.tsx';

/** Every (destination, lat, lng) triple the tab has been rendered with. */
const mockOpenPlan = jest.fn();
let mockCity: unknown;
let mockCategory: string | undefined;
let mockCompassPlace: string | undefined;
let mockForYouAdd: (card: object) => void;
/** The filters of the open list, as it was drawn: another object makes it read its places again. */
const mockListFilters: object[] = [];
jest.mock('../../../src/services/ownedApiRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/ownedApiRequest.ts'),
  fetchOwnedApi: jest.fn(),
}));
const tabProps: Array<{ destination?: string; lat?: number | null; lng?: number | null }> = [];
let mockCityPages: { short: string[]; counting: boolean; again: (onlyIfOld?: boolean) => void };
let mockOldPages = false;
let mockListShort: (category: string) => void; // what the list of a category calls when it was refused // what the For You tab was last told about the round of counting

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { setParams: jest.fn(), push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
  useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({city: mockCity, category: mockCategory, compassPlaceId: mockCompassPlace}),
  usePathname:          () => '/',
  useSegments:          () => [],
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, [cb]);
  },
  useNavigation: () => ({
    navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(),
    addListener: (_e: unknown, _cb: unknown) => () => {},
  }),
  Link:     ({ children }: { children: React.ReactNode }) => children,
  Redirect: () => null,
  Stack:    { Screen: () => null },
  Tabs:     { Screen: () => null },
}));

// ── react-native-safe-area-context ────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── Services ──────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/hashtag', () => ({
  getTrendingHashtags: jest.fn().mockResolvedValue({ ok: true, data: { trending: [] } }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/discovery', () => ({
  getDiscoveryCategoryCounts:      jest.fn().mockResolvedValue({}),
  getDiscoveryCategoryCountsBatch: jest.fn().mockResolvedValue({}),
}));

// NOTE: intentional stub — the trip-destination upgrade at discovery.tsx:527 is
// a SEPARATE fallback path; an empty list keeps it out of these assertions.
jest.mock('../../../src/services/trips', () => ({
  listMyTrips: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/rentABuddy', () => ({
  getAvailableNow: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/featured', () => ({
  getFeaturedHub: jest.fn().mockResolvedValue({ ok: false }),
}));

// ── Hooks ─────────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  navBarProgress:         { value: 0 },
  NAV_BAR_FILLER_HEIGHT:  96,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  usePlainBottomInset: () => 130,
  PlainBottomFiller: () => null,
  BOTTOM_BREATHING_ROOM: 24,
  useStickyBarInset: () => ({ inset: 130, onBarLayout: () => {} }),
  useKeyboardVisible: () => false,
  useBottomInset: () => 130,
  useLayoverAwareBottomInset: () => 130,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useFollowingHighlights', () => ({
  useFollowingHighlights: () => ({
    users: [], sessionViewedIds: new Set<string>(), markSessionViewed: jest.fn(),
  }),
}));

// ── useRecentPlaces — the last-known-city source under test ──────────────────
// Mutable so each test controls what the user's last known city is. The real
// hook fetches /api/me/recent-places, so the network is not what is being
// exercised here — which recent place the screen picks, and whether it takes
// that place's coordinates with it, is.
let mockRecents: any[] = [];
// NOTE: intentionally exhaustive — the whole hook is replaced so `recents` can
// be driven per test. A requireActual spread would restore the real hook's
// mount fetch to /api/me/recent-places and make the fallback depend on network
// timing rather than on the value under test.
jest.mock('../../../src/hooks/useRecentPlaces', () => ({
  useRecentPlaces: () => ({
    recents: mockRecents, loading: false, saveRecent: jest.fn(), reload: jest.fn(),
  }),
}));

// ── Contexts ──────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'user-test-1', isAuthed: true }),
}));

let mockLocationState: {
  place: { city: string | null; country: string | null };
  coords: { lat: number; lng: number } | null;
} = { place: { city: null, country: null }, coords: null };

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    setSessionLocation: jest.fn(),
    clearSessionLocation: jest.fn(),
    locationState: mockLocationState,
    resolvedLocation: {
      place:  mockLocationState.place,
      coords: mockLocationState.coords,
      source: 'gps_fresh',
      freshness: 'live',
    },
    showCityPicker: false,
    openCityPicker: jest.fn(),
    closeCityPicker: jest.fn(),
    setManualCity: jest.fn().mockResolvedValue(undefined),
    isLoading: false,
  }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PlanPickerController', () => ({
  usePlanPicker: () => ({ open: mockOpenPlan }),
}));

// ── Heavy sub-components ──────────────────────────────────────────────────────
const Null = () => null;

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: Null }));
// NOTE: intentional stub — must stay exhaustive; the screen imports FilterStrip
// + SORT_LABELS from this module too (missing exports crash the filters panel).
jest.mock('../../../src/components/discovery/DiscoveryCategoryTab', () => ({
  DiscoveryCategoryTab: ({ filters, onShort }: { filters: object; onShort: typeof mockListShort }) => { mockListFilters.push(filters); mockListShort = onShort; return null; }, FilterStrip: Null, SORT_LABELS: {},
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/PlaceDetailSheet', () => ({
  ...jest.requireActual('../../../src/components/discovery/PlaceDetailSheet'),
  PlaceDetailSheet: ({place, visible, city, rankSurface, onAddToPlan}: any) => {
    const Text = require('react-native').Text;
    return visible ? <Text testID="detail" onPress={() => onAddToPlan(place)}>{JSON.stringify({place,city,rankSurface})}</Text> : null;
  },
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/compass/CompassBuddyRow', () => ({ CompassBuddyRow: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ManualCityPicker', () => ({ ManualCityPicker: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/FollowingHighlightsStrip', () => ({ FollowingHighlightsStrip: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/RouteBuilderSheet', () => ({ RouteBuilderSheet: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/SubmitPlaceSheet', () => ({ SubmitPlaceSheet: Null }));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/SectionErrorBoundary', () => ({
  SectionErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

// ── Capture stubs: these render what the screen computed ─────────────────────
// Not spies. Each writes the value it received into the tree, so the assertions
// below read rendered output. The real DestinationBar pulls GlobalPlacePicker
// (and MapLibre through it), which is why it is stubbed rather than rendered.
jest.mock('../../../src/components/discovery/DestinationBar', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    DestinationBar: ({ destination }: { destination: string }) => (
      <Text testID="dest-bar">{destination === '' ? '(empty)' : destination}</Text>
    ),
  };
});

jest.mock('../../../src/components/discovery/ForYouTab', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    ForYouTab: (props: { destination?: string; lat?: number | null; lng?: number | null; cityPages: typeof mockCityPages; onAddToPlan: (card: object) => void }) => {
      React.useEffect(() => { if (mockOldPages) props.cityPages.again(true); }, []); // the tab asks by itself when it opens with old pages
      mockForYouAdd = props.onAddToPlan; mockCityPages = props.cityPages;
      tabProps.push({ destination: props.destination, lat: props.lat, lng: props.lng });
      return (
        <Text testID="tab-coords">{`${props.destination ?? ''}|${props.lat ?? 'null'}|${props.lng ?? 'null'}`}</Text>
      );
    },
  };
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function place(id: string, city: string | null, lat: number | null, lng: number | null) {
  return {
    id, type: 'city', name: city ?? id, displayName: city ?? id,
    country: null, countryCode: null, region: null, city, district: null,
    lat, lng, timezone: null, source: 'manual',
  };
}

/** What DestinationBar was last given. */
const shownCity = () => screen.getByTestId('dest-bar').props.children as string;
/** The last (destination, lat, lng) triple the tab received. */
const lastTriple = () => tabProps[tabProps.length - 1];

async function renderHub() {
  const view = await render(<DiscoveryHub />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  tabProps.length = 0;
  mockCompassPlace = undefined;
  mockCity = undefined;
  mockCategory = undefined;
  mockRecents = [];
  mockLocationState = { place: { city: null, country: null }, coords: null };
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('DiscoveryHub — no city is ever invented', () => {
  it('shows no city when nothing is known', async () => {
    // Pre-fix this rendered "Paris" with null coordinates.
    await renderHub();

    expect(shownCity()).toBe('(empty)');
    expect(lastTriple().destination).toBe('');
  });

  it('never falls back to Paris when GPS has coords but no city name', async () => {
    // The owner's exact sighting: a working fix in Asia whose reverse geocode
    // returned no city. Content was locally correct; the label said Paris.
    mockLocationState = {
      place: { city: null, country: 'Philippines' },
      coords: { lat: 14.5995, lng: 120.9842 },
    };

    await renderHub();

    expect(shownCity()).not.toBe('Paris');
    expect(shownCity()).toBe('(empty)');
  });

  it('loads the category counts once when a deep link restores the same sort', async () => {
    mockCity = 'Porto';
    mockCategory = 'food';
    const { getDiscoveryCategoryCounts } = require('../../../src/services/discovery');
    await renderHub();
    expect(getDiscoveryCategoryCounts).toHaveBeenCalledTimes(1);
    expect(getDiscoveryCategoryCounts.mock.calls[0][0]).toBe('Porto');
  });

  it('never requests category counts for a city it invented', async () => {
    // `debouncedDestination` carried the same `?? 'Paris'` seed and is the value
    // the quota-limited counts request is built from. Unlike `destination` it
    // never reaches the tree, so its only observable effect is this outbound
    // call — which is why this one assertion reads a service mock rather than
    // rendered output. Pre-fix, mounting in Asia spent a Foursquare-backed
    // request on Paris.
    const { getDiscoveryCategoryCounts } = require('../../../src/services/discovery');
    mockLocationState = {
      place: { city: null, country: 'Philippines' },
      coords: { lat: 14.5995, lng: 120.9842 },
    };

    await renderHub();

    for (const call of (getDiscoveryCategoryCounts as jest.Mock).mock.calls) {
      expect(call[0]).not.toBe('Paris');
    }
  });

  it('uses the known city, with the coordinates that go with it', async () => {
    mockLocationState = {
      place: { city: 'Manila', country: 'Philippines' },
      coords: { lat: 14.5995, lng: 120.9842 },
    };

    await renderHub();

    expect(shownCity()).toBe('Manila');
    const { lat, lng } = lastTriple();
    expect(lat).toBeCloseTo(14.5995, 4);
    expect(lng).toBeCloseTo(120.9842, 4);
  });
});

describe('DiscoveryHub — the fallback is the last known city', () => {
  it('falls back to the most recent place that has a city', async () => {
    mockRecents = [place('r1', 'Cebu City', 10.316, 123.891)];

    await renderHub();

    expect(shownCity()).toBe('Cebu City');
  });

  it('brings that place own coordinates with the name', async () => {
    // The invariant the original bug broke. A name-only assertion here would
    // pass against a version that took the name from a recent place and left
    // the coordinates null — which is the same class of defect as 'Paris'.
    mockRecents = [place('r1', 'Cebu City', 10.316, 123.891)];

    await renderHub();

    const { destination, lat, lng } = lastTriple();
    expect(destination).toBe('Cebu City');
    expect(lat).toBeCloseTo(10.316, 3);
    expect(lng).toBeCloseTo(123.891, 3);
  });

  it('skips recent entries that carry no city name', async () => {
    // A recent place can be a venue or a region with a null city; falling back
    // to one would put an empty label back on screen while claiming success.
    mockRecents = [
      place('r0', null, 1.1, 2.2),
      place('r1', 'Bangkok', 13.756, 100.502),
    ];

    await renderHub();

    expect(shownCity()).toBe('Bangkok');
    const { lat } = lastTriple();
    expect(lat).toBeCloseTo(13.756, 3);
  });

  it('prefers a known city over the last known one', async () => {
    // The fallback must never outrank a real answer.
    mockLocationState = {
      place: { city: 'Manila', country: 'Philippines' },
      coords: { lat: 14.5995, lng: 120.9842 },
    };
    mockRecents = [place('r1', 'Cebu City', 10.316, 123.891)];

    await renderHub();

    expect(shownCity()).toBe('Manila');
    const { lat } = lastTriple();
    expect(lat).toBeCloseTo(14.5995, 4);
  });

  it('stays empty when there is no last known city either', async () => {
    // The directive's floor: with nothing to fall back to, prompt rather than
    // name any city at all.
    mockRecents = [place('r0', null, 1.1, 2.2)];

    await renderHub();

    expect(shownCity()).toBe('(empty)');
    expect(lastTriple().destination).toBe('');
  });
});

describe('Category link', () => {
  const counts = () => (require('../../../src/services/discovery').getDiscoveryCategoryCounts as jest.Mock).mock.calls;
  const every = { places: 9, food: 12, nightlife: 7, activities: 3, events: 0, beaches: 4, transport: 5 };
  const answer = () => require('../../../src/services/discovery').getDiscoveryCategoryCounts as jest.Mock;
  const open = (tab: RegExp) => act(async () => { await fireEvent.press(screen.getByText(tab)); });
  beforeEach(() => {
    mockLocationState = { place: { city: 'Tokyo', country: 'Japan' }, coords: { lat: 35.68, lng: 139.69 } };
    answer().mockResolvedValue(every); // a whole round: no tab is left without its count
  });
  afterEach(() => { answer().mockReset().mockResolvedValue({}); });

  it('counts from the same destination as the selected tab', async () => {
    await renderHub();
    expect(counts()[0].slice(6)).toEqual([35.68, 139.69, expect.any(AbortSignal), expect.any(Function), expect.any(Function)]);
  });

  it('counts nothing again when another tab with the same sort is opened', async () => {
    await renderHub();
    expect(counts()).toHaveLength(1);
    await open(/^Nightlife/);
    expect(screen.queryByTestId('tab-coords')).toBeNull(); // the tab did change
    expect(counts()).toHaveLength(1);
  });

  it.each([
    ['the whole round failed', () => Promise.resolve({})],
    ['one category failed', () => Promise.resolve({ ...every, food: undefined })],
    ['the round broke off', () => Promise.reject(new Error('offline'))],
  ])('asks again at the next change of tab when %s, and then no more', async (_how, failed) => {
    answer().mockImplementationOnce(failed);
    await renderHub();
    expect(counts()).toHaveLength(1);
    expect(screen.queryByText('Food · 12')).toBeNull();
    await open(/^Nightlife/);
    expect(counts()).toHaveLength(2);
    const question = (call: any[]) => [call[0], { ...call[1], sortBy: call[1].sortBy ?? null }, ...call.slice(2, 8)];
    expect(question(counts()[1])).toEqual(question(counts()[0])); // the same question
    expect(screen.getByText('Food · 12')).toBeTruthy();
    await open(/^Food/);
    expect(counts()).toHaveLength(2);
  });

  it('leaves the open list and the counts alone when its own tab is tapped, also without a count', async () => {
    answer().mockResolvedValue({ ...every, beaches: undefined });
    await renderHub();
    await open(/^Food/);
    const asked = counts().length, list = mockListFilters.at(-1);
    await open(/^Food/);
    expect(mockListFilters.at(-1)).toBe(list);
    expect(counts()).toHaveLength(asked);
    expect(screen.getByText('Food · 12')).toBeTruthy();
  });

  it('asks again as well when a link opens the other tab', async () => {
    answer().mockResolvedValueOnce({});
    mockCategory = 'food';
    const view = await renderHub();
    mockCategory = 'events';
    await view.rerender(<DiscoveryHub />);
    await act(async () => {});
    expect(counts()).toHaveLength(2);
    expect(screen.getByText('Food · 12')).toBeTruthy();
  });

  it('shows each count as it arrives, and never one of a city that was left', async () => {
    let finish!: (counts: object) => void;
    answer().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = await renderHub();
    const arrived = counts()[0][9] as (some: object) => void;
    await act(async () => { arrived({ food: 12, events: 0 }); });
    expect(screen.getByText('Food · 12')).toBeTruthy();
    expect(screen.getByText('Events · 0')).toBeTruthy();
    expect(screen.getByText('Nightlife')).toBeTruthy(); // not counted yet: no number, and no zero
    mockLocationState = { place: { city: 'Osaka', country: 'Japan' }, coords: { lat: 34.69, lng: 135.5 } };
    await view.rerender(<DiscoveryHub />);
    expect(screen.getByText('Food')).toBeTruthy();
    await act(async () => { arrived({ food: 12, nightlife: 7 }); finish(every); });
    expect(screen.getByText('Food')).toBeTruthy();
    expect(screen.getByText('Nightlife')).toBeTruthy();
  });

  it('tells the For You tab which categories came back short, keeps that while tabs change, and counts again when that tab asks', async () => {
    let finish!: (counts: object) => void;
    answer().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await renderHub();
    const told = () => [mockCityPages.short, mockCityPages.counting];
    expect(told()).toEqual([[], true]);
    await act(async () => { counts()[0][10]('food'); });
    expect(told()).toEqual([['food'], true]); // said at once, not at the end of the round
    await act(async () => { counts()[0][10]('events'); finish(every); });
    expect(told()).toEqual([['food', 'events'], false]);
    await open(/^Food/); await open(/^For You/);
    expect(counts()).toHaveLength(1);
    expect(told()).toEqual([['food', 'events'], false]);
    answer().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => { mockCityPages.again(); });
    expect(counts()).toHaveLength(2);
    expect(told()).toEqual([[], true]); // a new round starts from nothing
    await act(async () => { counts()[0][10]('beaches'); });
    expect(told()).toEqual([[], true]); // the round before has nothing more to say
    await act(async () => { finish(every); });
    expect(told()).toEqual([[], false]);
  });

  it('tells the For You tab about a category that was refused when it was opened', async () => {
    await renderHub();
    expect(mockCityPages.short).toEqual([]);
    await open(/^Food/);
    await act(async () => { mockListShort('food'); });
    await open(/^For You/);
    expect(counts()).toHaveLength(1);
    expect(mockCityPages.short).toEqual(['food']);
  });

  it('counts an old round again on the way back to For You and on a pull, and keeps the numbers meanwhile', async () => {
    let now = Date.now(); const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const view = await renderHub();
      await act(async () => { mockCityPages.again(true); });
      await open(/^Food/); await open(/^For You/);
      expect(counts()).toHaveLength(1); // not old yet
      now += 4 * 60_000 + 1;
      await open(/^Food/);
      expect(counts()).toHaveLength(1); // the pages are wanted on For You only
      let finish!: (counts: object) => void;
      answer().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      await open(/^For You/);
      expect(counts()).toHaveLength(2);
      expect(mockCityPages.counting).toBe(true);
      expect(screen.getByText('Food · 12')).toBeTruthy(); // the same question: its last answer stands until the next one
      await act(async () => { counts()[1][9]({ nightlife: 8 }); });
      expect(screen.getByText('Nightlife · 8')).toBeTruthy();
      expect(screen.getByText('Food · 12')).toBeTruthy();
      await act(async () => { finish({ ...every, food: undefined, nightlife: 8 }); });
      expect(screen.getByText('Food · 12')).toBeTruthy(); // not read this time: the last answer to the same question stays
      await act(async () => { mockCityPages.again(true); });
      expect(counts()).toHaveLength(3); // and a pull asks for it, however young that round is
      await act(async () => { mockCityPages.again(true); });
      expect(counts()).toHaveLength(3); // nothing is missing now
      now += 4 * 60_000 + 1;
      await act(async () => { mockCityPages.again(true); });
      expect(counts()).toHaveLength(4);
      now += 4 * 60_000 + 1;
      await open(/^Food/);
      mockCategory = 'for_you'; // a link leads back
      await view.rerender(<DiscoveryHub />);
      expect(counts()).toHaveLength(5);
      now += 4 * 60_000 + 1;
      await open(/^Food/);
      mockOldPages = true;
      await open(/^For You/); // the change of the tab and the tab itself both ask: one round
      expect(counts()).toHaveLength(6);
    } finally { clock.mockRestore(); mockOldPages = false; }
  });

  it('says that every category is short when a round breaks off, and nothing for a number that a guest did not get', async () => {
    answer().mockRejectedValueOnce(new Error('offline'));
    await renderHub();
    expect(mockCityPages.short).toEqual(expect.arrayContaining(['places', 'food', 'nightlife', 'activities', 'beaches', 'transport']));
    expect(mockCityPages.counting).toBe(false); // broken off is over too, or the sections would wait for ever
    answer().mockResolvedValueOnce({ ...every, beaches: undefined }); // the numbers of a guest come without any page
    await act(async () => { mockCityPages.again(); });
    expect(screen.getByText('Food · 12')).toBeTruthy();
    expect(mockCityPages.short).toEqual([]);
    expect(mockCityPages.counting).toBe(false);
    answer().mockRejectedValueOnce(new Error('offline'));
    await act(async () => { mockCityPages.again(); });
    expect(screen.getByText('Food · 12')).toBeTruthy(); // the same question, and nothing newer is known
  });

  it('shows no number of the city before when the round of the new one breaks off', async () => {
    const view = await renderHub();
    expect(screen.getByText('Food · 12')).toBeTruthy();
    answer().mockRejectedValueOnce(new Error('offline'));
    mockLocationState = { place: { city: 'Osaka', country: 'Japan' }, coords: { lat: 34.69, lng: 135.5 } };
    await view.rerender(<DiscoveryHub />);
    await act(async () => { await new Promise((done) => setTimeout(done, 600)); }); // longer than the pause before the counts
    expect(counts()).toHaveLength(2);
    expect(screen.getByText('Food')).toBeTruthy();
  });

  it('stops counting a city as soon as another one is chosen, and counts that one once it has settled', async () => {
    const view = await renderHub();
    const [tokyo] = counts();
    expect(tokyo[8].aborted).toBe(false);
    mockLocationState = { place: { city: 'Osaka', country: 'Japan' }, coords: { lat: 34.69, lng: 135.5 } };
    await view.rerender(<DiscoveryHub />);
    expect(shownCity()).toBe('Osaka');
    expect(tokyo[8].aborted).toBe(true);
    expect(counts()).toHaveLength(1);
    await act(async () => { await new Promise((done) => setTimeout(done, 600)); }); // longer than the pause before the counts
    expect(counts().slice(1).map((call: unknown[]) => [call[0], call[6], call[7]])).toEqual([['Osaka', 34.69, 135.5]]);
  });

  it('asks once more only when a later link brings a saved sort', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
    await saveSortForCategory(AsyncStorage, 'nightlife', 'rating');
    mockCategory = 'food';
    const view = await renderHub();
    mockCategory = 'events';
    await view.rerender(<DiscoveryHub />);
    await act(async () => {});
    expect(counts()).toHaveLength(1);
    mockCategory = 'nightlife';
    await view.rerender(<DiscoveryHub />);
    await act(async () => {});
    expect(counts()).toHaveLength(2);
    expect(counts()[1][1]).toMatchObject({ sortBy: 'rating' });
  });
});

describe('Trip destination link', () => {
  it('opens only the requested city without borrowing GPS coordinates and handles another trip on the mounted tab', async () => {
    mockCity = '  Kyoto  ';
    mockLocationState = { place: { city: 'Manila', country: null }, coords: {lat: 14, lng: 121} };
    const view = await renderHub();
    expect(shownCity()).toBe('Kyoto');
    expect(tabProps.every(p => p.destination === 'Kyoto' && p.lat === null && p.lng === null)).toBe(true);
    expect(require('expo-router').router.setParams).toHaveBeenCalledWith({city: undefined});
    mockCity = undefined;
    mockLocationState = { place: { city: 'Osaka', country: null }, coords: {lat: 35, lng: 135} };
    await view.rerender(<DiscoveryHub />);
    expect(lastTriple()).toEqual({destination: 'Kyoto', lat: null, lng: null});
    mockCity = 'Lyon';
    await view.rerender(<DiscoveryHub />);
    expect(lastTriple()).toEqual({destination: 'Lyon', lat: null, lng: null});
  });

  it('discards a delayed geocode from the previous trip', async () => {
    const original = global.fetch;
    const key = process.env.EXPO_PUBLIC_MAPTILER_KEY;
    process.env.EXPO_PUBLIC_MAPTILER_KEY = 'fake';
    const requests = new Map<string, (center: number[]) => void>();
    global.fetch = jest.fn((url: any) => new Promise(resolve => {
      const city = String(url).match(/geocoding\/(\w+)/)?.[1];
      if (city) requests.set(city, center => resolve({ json: async () => ({features:[{center}]}) } as Response));
    })) as any;
    try {
      mockCity = 'Kyoto';
      const view = await renderHub();
      mockCity = 'Lyon';
      await view.rerender(<DiscoveryHub />);
      expect(requests.has('Kyoto')).toBe(true);
      expect(requests.has('Lyon')).toBe(true);
      await act(async () => { requests.get('Kyoto')!([135,35]); });
      expect(lastTriple()).toEqual({destination:'Lyon', lat:null, lng:null});
      await act(async () => { requests.get('Lyon')!([4.8,45.7]); });
      expect(lastTriple()).toEqual({destination:'Lyon', lat:45.7, lng:4.8});
    } finally {
      global.fetch = original;
      if (key === undefined) delete process.env.EXPO_PUBLIC_MAPTILER_KEY;
      else process.env.EXPO_PUBLIC_MAPTILER_KEY = key;
    }
  });

  it('ignores ambiguous input and keeps the actual location', async () => {
    mockCity = ['Kyoto','Rome'];
    mockLocationState = { place: { city: 'Manila', country: null }, coords: {lat:14,lng:121} };
    await renderHub();
    expect(lastTriple()).toEqual({destination:'Manila', lat:14, lng:121});
  });
});

describe('Compass place opened inside Discovery', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const second = '22222222-2222-4333-8444-555555555555';
  const read = require('../../../src/services/ownedApiRequest.ts').fetchOwnedApi as jest.Mock;
  const reply = (key: string, name: string) => ({ok:true, json:async () => ({
    place:{id:'db/'+key, name, city:'Porto', category:'parks', description:'Walk by river', lat:41.1, lng:-8.6},
  })});

  it('loads the selected place by ID and ignores the earlier response after switching', async () => {
    let finish!: () => void;
    mockCompassPlace = id;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(reply(id,'Old place')); }));
    const view = await renderHub();
    expect(read).toHaveBeenCalledWith('/api/compass/places/'+id, expect.objectContaining({isCurrent:expect.any(Function)}));
    expect(screen.queryByTestId('detail')).toBeNull();
    read.mockResolvedValueOnce(reply(second,'New park'));
    mockCompassPlace = second;
    await view.rerender(<DiscoveryHub />);
    await act(async () => { finish(); });
    const detail = screen.getByTestId('detail').props.children;
    expect(JSON.parse(detail)).toMatchObject({place:{id:'db/'+second,name:'New park',lat:41.1},city:'Porto'});
    expect(read).toHaveBeenCalledTimes(2);
    expect(JSON.parse(detail).rankSurface).toBeNull();
    await act(async () => screen.getByTestId('detail').props.onPress());
    expect(mockOpenPlan).toHaveBeenCalledWith(expect.objectContaining({id:'db/'+second, rankSurface:null}));
    expect(screen.queryByTestId('detail')).toBeNull();
  });

  it('withholds a different source and never synthesizes a place from a failed read', async () => {
    mockCompassPlace = id;
    read.mockResolvedValueOnce(reply(second, 'Wrong place'));
    await renderHub();
    expect(screen.queryByTestId('detail')).toBeNull();
    expect(screen.getByText(/Place unavailable/)).toBeTruthy();
  });
});

describe('a For You card handed to the trip picker', () => {
  const card = { id: 'noodles', name: 'Noodles', category: 'food' };
  beforeEach(() => { mockCompassPlace = undefined; mockOpenPlan.mockClear(); });

  it('keeps a Compass card out of Discovery attribution', async () => {
    await renderHub();
    await act(async () => mockForYouAdd({ ...card, rankSurface: null, recommendationId: null }));
    expect(mockOpenPlan).toHaveBeenCalledWith(expect.objectContaining({ id: 'noodles', rankSurface: null, rankRecommendationId: null }));
  });

  it('control: a Discovery card keeps its surface and exposure', async () => {
    await renderHub();
    await act(async () => mockForYouAdd({ ...card, rankSurface: 'discovery', recommendationId: 'served-exposure' }));
    expect(mockOpenPlan).toHaveBeenCalledWith(expect.objectContaining({ rankSurface: 'discovery', rankRecommendationId: 'served-exposure' }));
  });
});

describe('DiscoveryHub — a withdrawn position is gone at once', () => {
  const lisbon = { place: { city: 'Lisbon', country: 'Portugal' }, coords: { lat: 38.7167, lng: -9.1333 } };
  const counts = () => (require('../../../src/services/discovery').getDiscoveryCategoryCounts as jest.Mock).mock;

  /** Withdraws it, and answers with every centre that was handed down or asked with from then on. */
  async function withdraw(view: Awaited<ReturnType<typeof renderHub>>, place = lisbon.place) {
    const seen = tabProps.length, asked = counts().calls.length;
    mockLocationState = { place, coords: null };
    await view.rerender(<DiscoveryHub />);
    await act(async () => { await new Promise((done) => setTimeout(done, 600)); }); // longer than the pause before the counts
    return [...tabProps.slice(seen).map((p) => p.lat), ...counts().calls.slice(asked).map((call: unknown[]) => call[6])];
  }

  it('from the lists and the counts, in the very first drawing after it', async () => {
    mockLocationState = lisbon;
    const view = await renderHub();
    expect(lastTriple().lat).toBe(38.7167);
    const after = await withdraw(view);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((lat) => lat != null)).toEqual([]);
    expect(shownCity()).toBe('Lisbon');
  });

  it('also when the places were sorted by the nearest', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default ?? require('@react-native-async-storage/async-storage');
    saveSortForCategory(AsyncStorage, 'nightlife', 'nearest');
    mockCategory = 'food';
    mockLocationState = lisbon;
    const view = await renderHub();
    mockCategory = 'nightlife';
    await view.rerender(<DiscoveryHub />);
    await act(async () => {});
    expect(counts().calls.at(-1)).toMatchObject({ 1: { sortBy: 'nearest' }, 6: 38.7167 });
    const asked = counts().calls.length;
    const after = await withdraw(view);
    saveSortForCategory(AsyncStorage, 'nightlife', null);
    expect(counts().calls.length).toBeGreaterThan(asked); // the sort goes as well, so the counts are asked anew
    expect(after.filter((lat) => lat != null)).toEqual([]);
  });

  it('also when a later position had no name and the first one was kept', async () => {
    mockLocationState = lisbon;
    const view = await renderHub();
    mockLocationState = { place: { city: null, country: 'Portugal' }, coords: { lat: 38.8, lng: -9.3 } };
    await view.rerender(<DiscoveryHub />);
    expect(lastTriple().lat).toBe(38.7167);
    expect((await withdraw(view, { city: null, country: 'Portugal' } as never)).filter((lat) => lat != null)).toEqual([]);
  });

  it('but the centre of a place that was not the phone\'s stays', async () => {
    mockRecents = [place('Porto', 'Porto', 41.1579, -8.6291)];
    mockLocationState = { place: { city: null, country: 'Portugal' }, coords: { lat: 38.8, lng: -9.3 } };
    const view = await renderHub();
    expect(lastTriple()).toEqual({ destination: 'Porto', lat: 41.1579, lng: -8.6291 });
    await withdraw(view, { city: null, country: 'Portugal' } as never);
    expect(lastTriple()).toEqual({ destination: 'Porto', lat: 41.1579, lng: -8.6291 });
  });
});
