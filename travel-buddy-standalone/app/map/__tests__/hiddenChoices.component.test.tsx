/**
 * The map screen and what was hidden from suggestions: what the person asks for here is named to the server (a link, a
 * search result, the category they came with, the Gems chip), and a card of a Compass answer goes when it is hidden.
 */
// NOTE: this screen fixture is mounted without a navigator; focus is stable here.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
import React from 'react';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react-native';
import FullScreenMapScreen from '../index.tsx';
import { _resetHiddenChoices, hideChoice } from '../../../src/services/hiddenChoices.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { gemObject } from '../../../src/__fixtures__/mapEntities.ts';
import { mapObjectsToEntities } from '../../../src/types/mapTypes.ts';

let mockParams: Record<string, string> = {}, mockAsked: any = {}, mockCards: string[] = [], mockPick: (result: unknown, frame: unknown) => void = () => {};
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
  loadEnabledLayers: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapTopControls', () => ({
  MapTopControls: () => null,
}));

// NOTE: hands over what the bar would find.
jest.mock('../../../src/components/map/AskCompassBar', () => {
  const React = require('react');
  const { View } = require('react-native');
  const holder: { onResults?: (entities: unknown[], query: string) => void } = {};
  return {
    __holder: holder,
    AskCompassBar: (props: { onResults?: (entities: unknown[], query: string) => void }) => {
      holder.onResults = props.onResults;
      return <View testID="ask-compass-bar" />;
    },
  };
});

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
  return { DiscoveryMapView: () => <View testID="map-view" /> };
});

// NOTE: only the ids of the cards count here.
jest.mock('../../../src/components/map/MapCarousel', () => {
  const React = require('react');
  const MapCarousel = React.forwardRef((p: any, ref: React.Ref<unknown>) => { React.useImperativeHandle(ref, () => ({ scrollToIndex: jest.fn() })); mockCards = p.entities.map((one: any) => one.id); return null; });
  MapCarousel.displayName = 'MapCarousel';
  return { MapCarousel };
});
// NOTE: hands over a result as the real sheet does.
jest.mock('../../../src/components/map/MapSearchSheet', () => ({ MapSearchSheet: (p: any) => { mockPick = p.onSelect; return null; } }));
// NOTE: what the screen asks for is under test, not the answer.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: (asked: any) => { mockAsked = asked; return { entities: mockNone, objects: mockNone, liveEnrichment: null, loading: false, error: null, refresh: () => {}, source: 'legacy' }; },
}));
const mockNone: never[] = [];
jest.mock('../../../src/services/compass', () => ({ ...jest.requireActual('../../../src/services/compass'), patchCompassPreferences: async () => ({ ok: true }) }));
jest.mock('../../../src/services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }),
}));

const realFetch = globalThis.fetch;
beforeAll(() => { globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] }) as unknown as typeof fetch; });
afterAll(() => { globalThis.fetch = realFetch; });
beforeEach(() => { setDiscoveryViewerFromSession('me'); _resetHiddenChoices(); mockParams = { zoom: '17' }; });

const open = async () => { await render(<FullScreenMapScreen />); await waitFor(() => expect(screen.getByTestId('map-view')).toBeTruthy()); };

it('names nothing by itself; a link, the category it came with, a found place and the Gems chip are named', async () => {
  await open();
  expect(mockAsked).toMatchObject({ askedIds: [], askedCategories: [] });
  await screen.unmount();
  mockParams = { zoom: '17', focusId: 'gem-1', category: 'nightlife' };
  await open();
  expect(mockAsked).toMatchObject({ askedIds: ['gem-1'], askedCategories: ['nightlife'] });
  await act(async () => { mockPick({ id: 'bar-1', type: 'place' }, { kind: 'center', center: { lat: 1, lng: 1 }, zoom: 15 }); });
  expect(mockAsked.askedIds).toEqual(['gem-1', 'bar-1']);
  await act(async () => { mockPick({ id: 'ana', type: 'user' }, { kind: 'center', center: { lat: 1, lng: 1 }, zoom: 15 }); });
  expect(mockAsked.askedIds).toEqual(['gem-1', 'bar-1']);
  await fireEvent.press(screen.getByRole('button', { name: /^Gems/ }));
  expect(mockAsked.askedCategories).toEqual(['nightlife', 'hidden_gem']);
});

it('an answer of Compass shows what was hidden before it was asked, and loses what is hidden after that', async () => {
  await open();
  const found = mapObjectsToEntities([gemObject({ id: 'a', category: 'nightlife' as never }), gemObject({ id: 'b', category: 'viewpoint' })]);
  await act(async () => { await hideChoice('category', 'nightlife'); });
  const { __holder } = jest.requireMock('../../../src/components/map/AskCompassBar') as any;
  await act(async () => { __holder.onResults(found, 'bars'); });
  expect(mockCards).toEqual(['gem:a', 'gem:b']);
  await act(async () => { await hideChoice('category', 'viewpoint'); });
  expect(mockCards).toEqual(['gem:a']);
});
