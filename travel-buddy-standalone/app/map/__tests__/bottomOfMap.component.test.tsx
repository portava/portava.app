/**
 * The bottom of the full map. On a real iPhone the card of nearby places lay on the "Ask Compass" bar, so nobody could
 * ask, and it covered most of what else the map shows there. Here the page, its card and its bar are the real ones.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import FullScreenMapScreen from '../index';
import { fetchCompassRecommendations } from '../../../src/services/compass';

// ── expo-router ───────────────────────────────────────────────────────────────
// zoom=17 puts the render band at 'venue' so §17 does not filter a `place` out
// before it can reach prepareForRender at all.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router:               { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
  useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ zoom: '17' }),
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

const mockRead: { loading: boolean; layers: string[] } = { loading: false, layers: [] };
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({
  MapFilterSheet:    () => null,
  loadEnabledLayers: jest.fn(async () => mockRead.layers),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapTopControls', () => ({
  MapTopControls: () => null,
}));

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

// NOTE: intentional stub — the places below come from the Compass answer.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({
    entities: [], objects: [], liveEnrichment: null,
    loading: mockRead.loading, error: null, refresh: () => {}, source: 'legacy',
  }),
}));

// NOTE: only the request behind the bar is replaced.
jest.mock('../../../src/services/compass', () => ({
  ...jest.requireActual('../../../src/services/compass'),
  fetchCompassRecommendations: jest.fn(),
}));

const realFetch = globalThis.fetch;
beforeAll(() => { globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] }) as unknown as typeof fetch; });
afterAll(() => { globalThis.fetch = realFetch; });

const styleOf = (node: { props: { style?: unknown } }) => StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;
type Node = ReturnType<typeof screen.getByText>;
const around = (from: Node, is: (style: Record<string, unknown>) => boolean) => {
  let at: Node | null = from;
  while (at && !is(styleOf(at) ?? {})) at = at.parent;
  return at!;
};
const bar = () => around(screen.getByPlaceholderText('Ask Compass…'), (s) => s.position === 'absolute');
const card = () => around(screen.getByText('Nearby', { includeHiddenElements: true }), (s) => s.maxHeight !== undefined);
const measured = (height: number) => fireEvent(bar(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } });
async function open() {
  await render(<FullScreenMapScreen />);
  await waitFor(() => expect(screen.getByTestId('map-view')).toBeTruthy());
}

it('before the first answer the card says that it is looking, and not that nothing is there', async () => {
  mockRead.loading = true; mockRead.layers = ['places'];
  try {
    await open();
    expect(screen.getByText('Loading places…')).toBeTruthy();
    expect(screen.queryByText('No results nearby')).toBeNull();
  } finally { mockRead.loading = false; mockRead.layers = []; }
});

it('the card begins above the bar, as tall as the bar really is', async () => {
  await open();
  await measured(90);
  expect(styleOf(card()).bottom).toBe(98);
  await measured(180);
  expect(styleOf(card()).bottom).toBe(188);
});

it('below the open cards the bar is only its field; with the cards pulled down everything is there', async () => {
  await open();
  expect(screen.queryByText('What do you want right now?')).toBeNull();
  expect(screen.queryByText('Somewhere to eat')).toBeNull();
  await fireEvent.press(screen.getByText('Nearby'));
  expect(screen.getByText('What do you want right now?')).toBeTruthy();
  expect(screen.getByText('Somewhere to eat')).toBeTruthy();
});

it('while somebody asks, the card is out of the way and the keyboard does not count as the bar', async () => {
  await open();
  await measured(90);
  await fireEvent(screen.getByPlaceholderText('Ask Compass…'), 'focus');
  expect(styleOf(card())).toMatchObject({ opacity: 0, pointerEvents: 'none' });
  expect(screen.getByText('Somewhere to eat')).toBeTruthy();
  await measured(480);
  await fireEvent(screen.getByPlaceholderText('Ask Compass…'), 'blur');
  expect(styleOf(card()).bottom).toBe(98);
  expect(styleOf(card()).opacity).not.toBe(0);
});

it('an answer opens the cards it stands on', async () => {
  (fetchCompassRecommendations as jest.Mock).mockResolvedValue({ ok: true, data: { recommendations: [] } });
  await open();
  await fireEvent.press(screen.getByText('Nearby'));
  expect(screen.getByText('What do you want right now?')).toBeTruthy(); // closed
  await fireEvent.press(screen.getByText('Somewhere to eat'));
  await waitFor(() => expect(screen.getByText(/Nothing found:/)).toBeTruthy());
  expect(screen.queryByText('What do you want right now?')).toBeNull(); // open
  expect(screen.getByText('Nothing found')).toBeTruthy();
  expect(screen.queryByText('No results nearby')).toBeNull(); // no filter is to blame
  await fireEvent.press(screen.getByText('Back to the map'));
  expect(screen.queryByText(/Nothing found/)).toBeNull();
});

it('VoiceOver can close the cards too', async () => {
  await open();
  await fireEvent(screen.getByTestId('peek-detent-btn'), 'accessibilityAction', { nativeEvent: { actionName: 'close' } });
  expect(screen.getByText('What do you want right now?')).toBeTruthy();
  expect(screen.getByTestId('peek-detent-btn').props.accessibilityActions).toBeUndefined();
});
