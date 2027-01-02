/**
 * A map that could not be loaded says so once. The notice above the map and the open card below it said the same, each
 * with a button of its own to try again. The card says it now; where the card is closed, holds something else or cannot
 * say all of it, the notice is there as before.
 */
// NOTE: this screen fixture is mounted without a navigator; focus is stable here.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import FullScreenMapScreen from '../index.tsx';
import { gemObject } from '../../../src/__fixtures__/mapEntities.ts';
import { mapObjectsToEntities } from '../../../src/types/mapTypes.ts';

let mockParams: Record<string, string> = {}, mockRead: Record<string, unknown> = {}, mockMap: Record<string, unknown> = {};
const mockAgain = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router:               { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
  useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => mockParams,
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

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/passportStamps', () => ({
  getPassportMap:    jest.fn().mockResolvedValue({ ok: false }),
  _setTestAuthToken: jest.fn(),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/discovery', () => ({
  getDiscoveryPlaces: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: {
      coords:           { lat: 14.5995, lng: 120.9842 },
      place:            { city: 'Manila', country: 'Philippines' },
      permissionStatus: 'granted',
    },
    resolvedLocation: {
      place:     { city: 'Manila', country: 'Philippines' },
      coords:    { lat: 14.5995, lng: 120.9842 },
      source:    'home',
      freshness: 'live',
    },
    requireLocation: jest.fn(),
  }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({
  MapFilterSheet:    () => null,
  loadEnabledLayers: jest.fn().mockResolvedValue(['events', 'gems']),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapTopControls', () => ({
  MapTopControls: () => null,
}));

// NOTE: intentionally exhaustive — depends on AI completion and native keyboard.
jest.mock('../../../src/components/map/AskCompassBar', () => ({ AskCompassBar: () => null }));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/countryCentroids', () => ({
  COUNTRY_CENTROIDS: {},
}));

// map_search_enabled gates whether AskCompassBar renders at all. Without it on,
// the screen never mounts the bar and no Compass answer can arrive.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  ...jest.requireActual('../../../src/context/FeatureFlagsContext'),
  useFeatureFlags: () => ({
    isEnabled: (flag: string) => flag === 'map_search_enabled',
    flags: { map_search_enabled: true },
    loading: false,
    error: null,
    refresh: () => {},
  }),
}));

// NOTE: intentional stub — the real component pulls native MapLibre.
jest.mock('../../../src/components/discovery/DiscoveryMapView', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { DiscoveryMapView: (p: Record<string, unknown>) => { mockMap = p; return <View testID="map-view" />; } };
});

// NOTE: what was read, and what was not, is the case under test. The cards are the real ones.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({ entities: mockNone, objects: mockNone, liveEnrichment: null, loading: false, error: null, unreadLayers: mockNone, refresh: mockAgain, source: 'gateway', stage: 'canonical', staleness: null, ...mockRead }),
}));
const mockNone: never[] = [];

const realFetch = globalThis.fetch;
beforeAll(() => { globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] }) as unknown as typeof fetch; });
afterAll(() => { globalThis.fetch = realFetch; });
beforeEach(() => { mockParams = { zoom: '14' }; mockRead = {}; mockAgain.mockClear(); });

const open = async (read: Record<string, unknown>) => { mockRead = read; await render(<FullScreenMapScreen />); await waitFor(() => expect(screen.getByTestId('map-view')).toBeTruthy()); await act(async () => {}); };
const notice = () => screen.queryByTestId('map-unread-notice');
const card = () => screen.queryByText("Couldn't load the map");
const again = () => screen.getAllByRole('button').filter((b) => /^(Try|Retry) loading the map/.test(b.props.accessibilityLabel ?? ''));

it.each([
  ['nothing answered', { error: 'offline' }],
  ['every layer that is on is missing', { unreadLayers: ['events', 'gems'] }],
])('%s: the open card says it, with the only button to try again', async (_, read) => {
  await open(read);
  expect(card()).toBeTruthy();
  expect(notice()).toBeNull();
  expect(again()).toHaveLength(1);
  await fireEvent.press(again()[0]!);
  expect(mockAgain).toHaveBeenCalledTimes(1);
});

it('with the cards closed the notice says it, and the card again once they are open', async () => {
  await open({ error: 'offline' });
  await fireEvent.press(screen.getByTestId('peek-detent-btn'));
  expect(notice()).toBeTruthy();
  expect(screen.getByText('The map could not be updated.')).toBeTruthy();
  // The closed cards are cut off, not taken out: a screen reader read them out as well, and the keyboard stopped on them.
  expect(card()).toBeNull();
  expect(screen.queryByText("Couldn't load the map", { includeHiddenElements: true })).toBeTruthy();
  expect(again()).toHaveLength(1);
  await fireEvent.press(screen.getByTestId('peek-detent-btn'));
  expect(notice()).toBeNull();
  expect(card()).toBeTruthy();
});

it('what the card does not name stays above: the layer that is missing, and what is shown is old', async () => {
  await open({ unreadLayers: ['gems'] });
  expect(screen.getByText('Not loaded: Hidden Gems.')).toBeTruthy();
  await screen.unmount();
  const [gem] = mapObjectsToEntities([gemObject({ id: 'a', category: 'viewpoint' })]);
  await open({ error: 'offline', entities: [gem], objects: [] });
  expect(card()).toBeNull();
  expect(screen.getByText('The map could not be updated.')).toBeTruthy();
});

it.each([
  ['nothing answered', { error: 'offline' }, [true, false, true]],
  ['every layer that is on is missing', { unreadLayers: ['events', 'gems'] }, [true, false, true]],
  ['still loading', { loading: true, stage: 'cached_geography', source: null }, [true, true, false]],
  ['one other layer is missing', { unreadLayers: ['gems'] }, [true, false, false]],
  ['read, and nothing is there', {}, [true, false, false]],
  ['the older path answered, and nobody asked for places', { source: 'legacy' }, [false, false, false]],
  ['the older path did not answer', { source: 'legacy', stage: 'cached_geography', error: 'offline' }, [true, false, true]],
  ['no answer yet, before the first load says that it runs', { source: 'legacy', stage: 'cached_geography' }, [true, true, false]],
])('%s: the line about places at the bottom of the map says so', async (_, read, [asked, loading, failed]) => {
  await open(read);
  expect([mockMap.placesAsked, mockMap.placesLoading, mockMap.placesError !== null]).toEqual([asked, loading, failed]);
});

it('the passport asks for no places, so its map has no line about them', async () => {
  mockParams = { zoom: '2', mode: 'passport' };
  await open({});
  expect(mockMap.placesAsked).toBe(false);
});

it('the chips count nothing while nothing was read: "0" would say that nothing is here', async () => {
  const zeros = () => screen.queryAllByText('0').length;
  await open({ error: 'offline' });
  expect(zeros()).toBe(0);
  await screen.unmount();
  await open({ loading: true, stage: 'cached_geography', source: null }); // not yet
  expect(zeros()).toBe(0);
  await screen.unmount();
  await open({ unreadLayers: ['gems'] }); // the other layers were read: they are empty
  expect(zeros()).toBeGreaterThan(0);
  await screen.unmount();
  await open({});
  expect(zeros()).toBeGreaterThan(0);
});
