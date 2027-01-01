/**
 * DiscoveryHub — in MAP view nothing floats over the map but the tab row.
 *
 * On the owner's iPhone (2026-10-22, release 9d3dc5d0) the Discover map was covered: the "Featured by Portava" banner,
 * the following-highlights strip, the Trails/Trending links and the trending hashtags all sit in the absolutely
 * positioned floating chrome above the map (~290pt on a signed-in phone with real data), and nothing pads a map the
 * way `listTopInset` pads the list. They now render in list view only; switching back to List brings them back.
 *
 * Mocks are those of discovery.featuredBanner.component.test.tsx, except that the For You tab is a stub that records
 * its props. (`ForYouTab.mapTopInset.component.test.tsx` covers the map half: the inset reaches DiscoveryMapView.)
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import DiscoveryHub from '../discovery.tsx';

// ── react-native Proxy mock ───────────────────────────────────────────────────
// DiscoveryHub mounts a raw <Modal> (age filter). Modal's animation lifecycle
// leaves a floating async act() scope inside RNTL's render() promise; the next
// act() collides with it, corrupting the act-scope depth so every later render
// in this file commits an EMPTY tree.  Stubbing Modal as a plain conditional
// View keeps the lifecycle synchronous.  ActivityIndicator must be stubbed too:
// through the Proxy its getter re-enters with `this === Proxy` and can hit
// uninitialised native-module stubs.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: { children?: React.ReactNode; visible?: boolean }) =>
    visible ? R.createElement(actual.View, null, children) : null;
  const MockActivityIndicator = () => null;
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') return MockModal;
      if (prop === 'ActivityIndicator') return MockActivityIndicator;
      return Reflect.get(target, prop, receiver);
    },
  });
});

// ── expo-router ───────────────────────────────────────────────────────────────
// IMPORTANT: jest.mock factories are hoisted to the top of the file by Babel,
// BEFORE any const/let/var declarations run.  Any module-level variable
// referenced inside the factory is `undefined` at hoist time (temporal dead
// zone for const/let).  Use jest.fn() directly inside the factory and access
// the mock reference via require('expo-router').router inside the test body.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: {
    push:     jest.fn(),
    replace:  jest.fn(),
    back:     jest.fn(),
    navigate: jest.fn(),
    dismiss:  jest.fn(),
  },
  useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  usePathname:          () => '/',
  useSegments:          () => [],
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
  useNavigation: () => ({
    navigate:    jest.fn(),
    goBack:      jest.fn(),
    setOptions:  jest.fn(),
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

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/trips', () => ({
  listMyTrips: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/rentABuddy', () => ({
  getAvailableNow: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/apiToken', () => ({
  freshToken: jest.fn().mockResolvedValue(null),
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
  usePlainBottomInset:        () => 130,
  PlainBottomFiller:          () => null,
  BOTTOM_BREATHING_ROOM:      24,
  useStickyBarInset:          () => ({ inset: 130, onBarLayout: () => {} }),
  useKeyboardVisible:         () => false,
  useBottomInset:             () => 130,
  useLayoverAwareBottomInset: () => 130,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useCollapsingHeader', () => ({
  useCollapsingHeader: () => ({
    largeHeaderStyle:      {},
    compactBarStyle:       {},
    compactBarInteractive: true,
  }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useFollowingHighlights', () => ({
  useFollowingHighlights: () => ({
    users:             [],
    sessionViewedIds:  new Set<string>(),
    markSessionViewed: jest.fn(),
  }),
}));

// ── Contexts ──────────────────────────────────────────────────────────────────
// Mutable — flipped between the two render scenarios below.
let mockIsAuthed = false;

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockIsAuthed ? 'user-1' : null, isAuthed: mockIsAuthed }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: {
      place:  { city: 'Paris', country: 'France' },
      coords: { lat: 48.86, lng: 2.35 },
    },
    resolvedLocation: {
      place:     { city: 'Paris', country: 'France' },
      coords:    { lat: 48.86, lng: 2.35 },
      source:    'gps',
      freshness: 'fresh',
    },
    showCityPicker:       false,
    openCityPicker:       jest.fn(),
    closeCityPicker:      jest.fn(),
    setManualCity:        jest.fn().mockResolvedValue(undefined),
    setSessionLocation:   jest.fn(),
    clearSessionLocation: jest.fn(),
    isLoading:            false,
  }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false }),
}));

// ── PlanPickerController ──────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PlanPickerController', () => ({
  usePlanPicker: () => ({ open: jest.fn() }),
}));

// ── Heavy sub-components ──────────────────────────────────────────────────────
const Null = () => null;

// The tabs receive the rows above their list as `strips` and draw them inside it.
// Drawing them from the stub keeps the Featured banner reachable without pulling
// in the tabs' native deps (the real tabs: *.belowTheRows and ForYouTab.pullToRefresh).
const HeaderOnly = ({ strips }: { strips?: React.ReactNode }) => strips || null;

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet',         () => ({ LayoverModeSheet:         Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/DiscoveryCategoryTab',   () => ({ DiscoveryCategoryTab:     HeaderOnly }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/PlaceDetailSheet',       () => ({ PlaceDetailSheet:         Null }));
// NOTE: intentional stub — not under test here.
// The For You stub records the props it is given, so the test can see the view mode and the inset it was handed.
const mockForYouProps: Array<Record<string, unknown>> = [];
jest.mock('../../../src/components/discovery/ForYouTab', () => ({
  ForYouTab: (props: Record<string, unknown>) => { mockForYouProps.push(props); return props.strips || null; },
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/DestinationBar',         () => ({ DestinationBar:           Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/compass/CompassBuddyRow',          () => ({ CompassBuddyRow:          Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/compass/CityConfidenceBadge',      () => ({ CityConfidenceBadge:      Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ManualCityPicker',                 () => ({ ManualCityPicker:         Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/FollowingHighlightsStrip',         () => ({ FollowingHighlightsStrip: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/RouteBuilderSheet',                () => ({ RouteBuilderSheet:        Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/SubmitPlaceSheet',       () => ({ SubmitPlaceSheet:         Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/DiscoveryEventPostCard', () => ({ DiscoveryEventPostCard:   Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/BuddyCard',                        () => ({ BuddyCardSkeleton:        Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/loading/PlaceCardSkeleton',        () => ({ PlaceCardSkeleton:        Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/loading/EventCardSkeleton',        () => ({ EventCardSkeleton:        Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ui/AppHeader',                     () => ({ AppHeader:                Null }));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/SectionErrorBoundary', () => ({
  SectionErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/discoveryLocalCache', () => ({
  loadCachedCounts: jest.fn().mockResolvedValue(null),
  saveCachedCounts: jest.fn().mockResolvedValue(undefined),
}));

// ── Constant ──────────────────────────────────────────────────────────────────
const BANNER_A11Y_LABEL = "Featured by Rumazi: see this week's top picks";

describe('DiscoveryHub — map view is not covered by the Featured banner', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockForYouProps.length = 0;
    mockIsAuthed = true;
  });

  it('hides the banner in map view, keeps it in list view, and hands the map the measured tab-row inset', async () => {
    await render(<DiscoveryHub />);
    await act(async () => {});
    expect(screen.getByLabelText(BANNER_A11Y_LABEL)).toBeTruthy();
    expect(mockForYouProps.at(-1)?.viewMode).toBe('list');

    await fireEvent.press(screen.getByText('Map'));
    await act(async () => {});
    expect(mockForYouProps.at(-1)?.viewMode).toBe('map');
    expect(screen.queryByLabelText(BANNER_A11Y_LABEL)).toBeNull();
    expect(screen.queryByText('Featured by Rumazi')).toBeNull();
    expect(typeof mockForYouProps.at(-1)?.listTopInset).toBe('number');

    await fireEvent.press(screen.getByText('List'));
    await act(async () => {});
    expect(mockForYouProps.at(-1)?.viewMode).toBe('list');
    expect(screen.getByLabelText(BANNER_A11Y_LABEL)).toBeTruthy();
  });

  // Seen in the running app: the banner and the links lay on the cards that scrolled under them and hid their titles.
  // They stand in the list now and leave with it. What still floats is the headline, and that goes up with the list.
  it('hands the banner and the links to the list, and takes the headline up with it and back', async () => {
    await render(<DiscoveryHub />);
    await act(async () => {});
    const chrome = () => screen.getByTestId('discovery-chrome');
    const risen = () => StyleSheet.flatten(chrome().props.style).transform[0].translateY;
    expect(within(chrome()).queryByTestId('discovery-list-strips')).toBeNull();
    expect(within(chrome()).getByText('All of')).toBeTruthy();
    expect(screen.getByTestId('discovery-list-strips')).toBeTruthy();

    await fireEvent(screen.getByTestId('discovery-hero'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 375, height: 334 } } });
    const inset = mockForYouProps.at(-1)?.listTopInset;
    const scrollTo = async (y: number) => act(async () => { (mockForYouProps.at(-1)!.onListScroll as (y: number) => void)(y); });
    expect(risen()).toBeCloseTo(0);
    await scrollTo(60);
    expect(risen()).toBe(-60);
    await scrollTo(4000);
    expect(risen()).toBeLessThan(-60);
    expect(risen()).toBeGreaterThan(-334); // the search field stays
    expect(mockForYouProps.at(-1)?.listTopInset).toBe(inset); // the list does not jump
    expect(screen.getByLabelText(BANNER_A11Y_LABEL)).toBeTruthy(); // and nothing takes the rows away from a screen reader
    await scrollTo(0);
    await waitFor(() => expect(risen()).toBeCloseTo(0)); // it glides back
  });
});
