// NOTE: this screen fixture is mounted without a navigator; focus is stable here.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
/**
 * FullScreenMapScreen — the map's notices hang BELOW the floating header stack, not behind the status bar.
 *
 * The "Using city location" banner was `position: 'absolute', top: 0` (a full-width strip), the partial-results
 * notice `top: 26` under it, and the passport / circle pill `top: 52`. On the owner's iPhone 17 Pro Max (insets.top
 * 62, Dynamic Island) all three sat inside the status-bar band or under MapHeader (62–114pt, zIndex 30): the strip's
 * centred text was behind the Dynamic Island and the mode pill behind the header, so the traveller read neither.
 *
 * The stack is MapHeader (insets.top + 52, then an 8 gap: mapHeaderStackOffset) and the filter chips
 * (MAP_FILTER_CHIPS_HEIGHT). Under it, at the left, the map's row All / Picks / Venues (44pt, a space.sm below) and, at the
 * right, the column of round buttons: Recenter beside that row, then the legend and travelers. The notices start a space.sm
 * under the row, beside the column, on a ladder of 56pt: two lines of words.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, Dimensions, Linking, StyleSheet, type AppStateStatus } from 'react-native';
import { router } from 'expo-router';
import FullScreenMapScreen from '../index.tsx';
import { mapHeaderStackOffset } from '../../../src/components/map/MapHeader.tsx';
import { MAP_FILTER_CHIPS_HEIGHT } from '../../../src/components/map/MapFilterChips.tsx';
import { avatar, space } from '../../../src/theme/tokens.ts';

const mockQuery: Record<string, string> = {};
const mockRefreshLocation = jest.fn(async () => {});
let mockFix: { lat: number; lng: number } | null = null;
let mockSource = 'home';
let mockPermission = 'denied';
const mockSaved: { error: string | null; staleness: { label: string } | null } = { error: null, staleness: null };
const mockMapRead = jest.fn();
const mockMapRender = jest.fn();

// Passport mode (the mode pill) with the legacy places layer armed (the partial notice) — Discovery's arming.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn(), canGoBack: () => true },
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ mode: 'passport', entityTypes: 'places', title: 'Da Nang', ...mockQuery }),
  usePathname: () => '/',
  useSegments: () => [],
  useFocusEffect: (cb: () => (() => void) | void) => {
    const R = require('react');
    R.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(), addListener: () => () => {} }),
  Link: ({ children }: { children: React.ReactNode }) => children,
  Redirect: () => null,
  Stack: { Screen: () => null },
  Tabs: { Screen: () => null },
}));

// The owner's iPhone 17 Pro Max.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentional stub — location permission DENIED with a resolved city: the map renders, with the city banner.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    setSessionLocation: jest.fn(),
    clearSessionLocation: jest.fn(),
    locationState: { coords: mockFix, place: null, permissionStatus: mockPermission, source: mockSource },
    refreshLocation: mockRefreshLocation,
    resolvedLocation: {
      place: { city: 'Da Nang', country: 'Vietnam' },
      coords: mockSource === 'home' ? { lat: 16.0544, lng: 108.2022 } : mockFix,
      source: mockSource,
      freshness: 'live',
    },
    requireLocation: jest.fn(),
  }),
}));

// NOTE: intentionally exhaustive — the legacy source, settled: the legacy places fetch runs.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: (params: unknown) => (mockMapRead(params), {
    entities: [], objects: [], liveEnrichment: null, loading: false, error: mockSaved.error, refresh: () => {},
    source: 'legacy', stage: 'canonical', staleness: mockSaved.staleness, unreadLayers: [],
  }),
}));

// NOTE: intentionally exhaustive — the real sheet pulls AsyncStorage.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({
  MapFilterSheet: () => null,
  loadEnabledLayers: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentional stub — the stamps themselves are not under test; the fetch stays pending.
jest.mock('../../../src/services/passportStamps', () => ({
  getPassportMap: jest.fn(() => new Promise(() => {})),
  _setTestAuthToken: jest.fn(),
}));

// NOTE: intentional stub — a PARTIAL answer with one place: drawn, and the partial notice shown.
jest.mock('../../../src/services/discovery', () => ({
  getDiscoveryPlaces: jest.fn().mockResolvedValue({
    ok: true,
    data: {
      places: [{
        id: 'db/legacy-1', canonicalPlaceId: 'legacy-1', name: 'Legacy Market', category: 'food', type: null,
        description: null, distanceKm: 1, lat: 16.05, lng: 108.2, tags: [], address: null, website: null, phone: null,
        openingHours: null, rating: null, isOpenNow: null,
      }],
      refusal: { coverage: 'partial', failedSources: ['discovery_places'] },
    },
  }),
}));

// NOTE: intentionally exhaustive — MapLibre native modules are not available under Jest.
jest.mock('../../../src/components/discovery/DiscoveryMapView', () => {
  const { View } = require('react-native');
  return { DiscoveryMapView: (props: { filterRowOffset?: number; topInset?: number }) => {
    mockMapRender(props);
    const { filterRowOffset, topInset } = props;
    return <View testID="map-view" {...{ filterRowOffset, topInset }} />;
  } };
});
// NOTE: intentionally exhaustive — UI chrome that imports Reanimated / native camera internals.
jest.mock('../../../src/components/map/MapTopControls', () => ({ MapTopControls: () => null }));
// NOTE: intentionally exhaustive — depends on AI completion and native keyboard.
jest.mock('../../../src/components/map/AskCompassBar', () => ({ AskCompassBar: () => null }));
// NOTE: intentional stub — no stamp is drawn here.
jest.mock('../../../src/lib/countryCentroids', () => ({ COUNTRY_CENTROIDS: {} }));
// NOTE: intentionally exhaustive — the carousel's states are not under test (it imports Reanimated).
jest.mock('../../../src/components/map/MapCarousel', () => {
  const React = require('react');
  const MapCarousel = React.forwardRef((_p: unknown, _ref: unknown) => null);
  MapCarousel.displayName = 'MapCarousel';
  return { MapCarousel };
});

const INSETS_TOP = 62;
const topOf = (n: any) => StyleSheet.flatten(n.props.style).top as number;
/** A notice is the absolutely positioned View holding its line of text. */
const noticeHolding = (text: string) => {
  let n: any = screen.getByText(text);
  while (n && StyleSheet.flatten(n.props?.style)?.position !== 'absolute') n = n.parent;
  return n;
};

/** The phone's text size: 1 is the usual one, and the library's test phone has 2. */
const textSize = (fontScale: number) => {
  const { width, height, scale } = Dimensions.get('window');
  Dimensions.set({ window: { width, height, scale, fontScale }, screen: Dimensions.get('screen') });
};
afterEach(() => textSize(2));

// Two lines of 13pt, or two that have grown to 1.6 times; larger text grows no further, so the ladder stays short.
it.each([[1, 56], [2, 78], [3.1, 78]])('at text size %s city banner, partial notice and mode pill all start under the header stack, on a ladder of %spt', async (size, rung) => {
  textSize(size);
  await render(<FullScreenMapScreen />);
  await waitFor(() => expect(screen.getByTestId('map-view')).toBeTruthy());
  expect(await screen.findByTestId('map-places-partial', {}, { timeout: 5000 })).toBeTruthy();

  const headerOffset = mapHeaderStackOffset(INSETS_TOP); // 122: MapHeader's bottom + its gap
  const stackBottom = headerOffset + MAP_FILTER_CHIPS_HEIGHT; // 166: the end of the row of filter chips
  const city = topOf(noticeHolding('Using city location. Turn on location for better results'));
  const partial = topOf(screen.getByTestId('map-places-partial'));
  const mode = topOf(noticeHolding('Passport map · your travel stamps'));

  for (const top of [city, partial, mode]) {
    expect(top).toBeGreaterThanOrEqual(headerOffset);
    expect(top).toBeGreaterThanOrEqual(stackBottom);
  }
  expect(screen.getByTestId('map-view').props.filterRowOffset).toBe(stackBottom); expect(screen.getByTestId('map-view').props.topInset).toBe(stackBottom + space.sm + avatar.s44); expect(city).toBe(stackBottom + space.sm + avatar.s44 + space.sm); // the row All / Picks / Venues hangs under the filter chips with Recenter beside it, the legend and travelers under Recenter, and the notices under that row, beside those two
  expect(partial).toBe(city + rung);
  expect(mode).toBe(city + 2 * rung);
  // What stands on a rung is no higher than the rung.
  const { style, numberOfLines, maxFontSizeMultiplier } = screen.getByText('Using city location. Turn on location for better results').props;
  expect(14 + 2 + numberOfLines * StyleSheet.flatten(style).lineHeight * Math.min(size, maxFontSizeMultiplier)).toBeLessThanOrEqual(rung);
});

// Without a connection the map shows what it kept, and says how old that is: the line lay behind the controls' card.
it.each([[null, 3], ['offline', 4]])('what is shown from the phone says so on the last rung of the ladder (map read: %s)', async (error, rungs) => {
  textSize(1);
  Object.assign(mockSaved, { error, staleness: { label: 'Last updated 10m ago' } });
  try {
    await render(<FullScreenMapScreen />);
    expect(await screen.findByTestId('map-places-partial', {}, { timeout: 5000 })).toBeTruthy();
    const city = topOf(noticeHolding('Using city location. Turn on location for better results'));
    expect(topOf(noticeHolding('Last updated 10m ago · showing saved data'))).toBe(city + rungs * 56);
  } finally { Object.assign(mockSaved, { error: null, staleness: null }); }
});

describe('return from location settings', () => {
  let listeners: Set<(state: AppStateStatus) => void>;
  const transition = (state: AppStateStatus) => act(async () => {
    for (const callback of [...listeners]) callback(state);
  });
  const settings = () => screen.getByRole('button', { name: 'Open location settings' });
  const browse = () => screen.getByRole('button', { name: 'Browse without location' });
  beforeEach(() => {
    jest.clearAllMocks();
    mockSource = 'none';
    listeners = new Set();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((event, change) => {
      const callback = change as (state: AppStateStatus) => void;
      if (event === 'change') listeners.add(callback);
      return { remove: () => { listeners.delete(callback); } };
    });
    jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    mockSource = 'home';
    mockFix = null;
    mockPermission = 'denied';
    Object.keys(mockQuery).forEach(key => { delete mockQuery[key]; });
  });

  it('can be left without answering the question', async () => {
    await render(<FullScreenMapScreen />);
    expect(browse()).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('map-view')).toBeNull();
  });

  it('opens Settings on request, checks once on return and uses the granted device fix', async () => {
    const view = await render(<FullScreenMapScreen />);
    await transition('background');
    await transition('active');
    expect(mockRefreshLocation).not.toHaveBeenCalled();
    await fireEvent.press(settings());
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
    await transition('active');
    expect(mockRefreshLocation).not.toHaveBeenCalled();
    await transition('background');
    await transition('active');
    await transition('active');
    expect(mockRefreshLocation).toHaveBeenCalledTimes(1);
    mockSource = 'gps_fresh';
    mockPermission = 'granted';
    mockFix = { lat: 14, lng: 121 };
    await view.rerender(<FullScreenMapScreen />);
    expect(mockMapRender).toHaveBeenLastCalledWith(expect.objectContaining({
      userLat: 14, userLng: 121, fallbackLat: 14, fallbackLng: 121,
    }));
  });

  it('keeps settings available after denial and checks only once per trip away', async () => {
    await render(<FullScreenMapScreen />);
    await fireEvent.press(settings());
    await fireEvent.press(settings());
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
    await transition('background');
    await transition('active');
    expect(mockRefreshLocation).toHaveBeenCalledTimes(1);
    mockRefreshLocation.mockRejectedValueOnce(new Error('private gps failure'));
    await fireEvent.press(settings());
    await transition('background');
    await transition('active');
    expect(await screen.findByText(/could not refresh/i)).toBeTruthy();
    expect(screen.queryByText(/private gps failure/)).toBeNull();
    expect(browse()).toBeTruthy();
  });

  it('keeps retry and browsing available when Settings fails and drops pending work on dismissal', async () => {
    jest.mocked(Linking.openSettings).mockRejectedValueOnce(new Error('internal settings error'));
    await render(<FullScreenMapScreen />);
    await fireEvent.press(settings());
    expect(await screen.findByText(/could not open settings/i)).toBeTruthy();
    expect(screen.queryByText(/internal settings error/)).toBeNull();
    await fireEvent.press(settings());
    await fireEvent.press(browse());
    expect(screen.getByTestId('map-view')).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
    expect(mockMapRender).toHaveBeenLastCalledWith(expect.objectContaining({
      allowWorldView: true, userLat: null, userLng: null, fallbackLat: null, fallbackLng: null,
    }));
    await transition('background');
    await transition('active');
    expect(mockRefreshLocation).not.toHaveBeenCalled();
  });

  it.each(['manual_city', 'home', 'last_known'])('uses %s for browsing only even with permission', async source => {
    mockSource = source;
    mockPermission = 'granted';
    mockFix = { lat: 24, lng: 118 };
    await render(<FullScreenMapScreen />);
    expect(mockMapRender).toHaveBeenLastCalledWith(expect.objectContaining({
      fallbackLat: source === 'home' ? 16.0544 : 24, userLat: null, userLng: null,
    }));
  });

  it.each(['gps_fresh', 'gps_cached', 'last_known', 'gps'])('denied %s cannot seed a map, request or blue dot', async source => {
    mockSource = source;
    mockFix = { lat: 24, lng: 118 };
    await render(<FullScreenMapScreen />);
    expect(screen.queryByTestId('map-view')).toBeNull();
    expect(browse()).toBeTruthy();
    expect(mockMapRead).toHaveBeenCalled();
    for (const [params] of mockMapRead.mock.calls) expect(params).toMatchObject({ lat: null, lng: null });
  });

  it.each([{ lat: '2' }, { lng: '12' }, { lat: '7junk', lng: '1' }, { lat: '91', lng: '4' }, { lat: '0', lng: '-181' }])(
    'ignores an incomplete or invalid destination as a pair %j', async query => {
      Object.assign(mockQuery, query);
      mockSource = 'home';
      await render(<FullScreenMapScreen />);
      expect(mockMapRender).toHaveBeenLastCalledWith(expect.objectContaining({
        fallbackLat: 16.0544, fallbackLng: 108.2022, userLat: null, userLng: null,
      }));
    },
  );

  it('opens an explicit destination without using a previous GPS fix for proximity', async () => {
    mockSource = 'last_known';
    mockFix = { lat: 47, lng: -88 };
    Object.assign(mockQuery, { lat: '0', lng: '12.5' });
    await render(<FullScreenMapScreen />);
    expect(mockMapRender).toHaveBeenLastCalledWith(expect.objectContaining({
      fallbackLat: 0, fallbackLng: 12.5, userLat: null, userLng: null,
    }));
    expect(Linking.openSettings).not.toHaveBeenCalled();
  });
});
