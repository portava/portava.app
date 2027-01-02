/**
 * Choosing the area to protect on the full map.
 *
 * The point under the dot is what gets saved, so it has to be seen: no card may lie over it and the panel may not grow
 * up to it. The zoom buttons have to be there, because a point can only be saved from close by. And the answer to a save
 * has to be told, also when the map was touched meanwhile. The real screen, map view and panel run here. Stand-ins: the
 * native map, the place of the traveler, the save itself.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, Dimensions, StyleSheet } from 'react-native';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { mapObjectsToEntities } from '../../../src/types/mapTypes.ts';
import { point, type MapObject } from '../../../src/types/mapObjects.ts';
import FullScreenMapScreen from '../index.tsx';

const HOME = { lat: 14.6, lng: 120.98 };
const THERE = { lat: 14.52, lng: 121.04 };

let mockFocused = true;
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => mockFocused }));
const mockCamera = { easeTo: jest.fn(), fitBounds: jest.fn(), zoomTo: jest.fn(), setStop: jest.fn() };
const mockMap: { settled?: (e: unknown) => void; leaves?: (e: unknown) => void } = {};
// NOTE: intentionally exhaustive — MapLibre's native modules are unavailable under jest.
jest.mock('@maplibre/maplibre-react-native', () => {
  const RN = jest.requireActual('react-native');
  const R = jest.requireActual('react');
  const Pass = ({ children }: { children?: React.ReactNode }) => <RN.View>{children}</RN.View>;
  return {
    Map: (props: { children?: React.ReactNode; onRegionDidChange?: (e: unknown) => void; onRegionWillChange?: (e: unknown) => void }) => {
      mockMap.settled = props.onRegionDidChange;
      mockMap.leaves = props.onRegionWillChange;
      return <RN.View testID="map">{props.children}</RN.View>;
    },
    Camera: ({ ref }: { ref?: React.Ref<unknown> }) => { R.useImperativeHandle(ref, () => mockCamera, []); return null; },
    Marker: Pass, GeoJSONSource: Pass, Layer: () => null,
  };
});

let mockArea: string | undefined;
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), dismiss: jest.fn(), canGoBack: () => true },
    useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({ protectArea: mockArea }),
    usePathname: () => '/',
    useSegments: () => [],
    useFocusEffect: (cb: () => (() => void) | void) => {
      React.useEffect(() => {
        const cleanup = cb();
        return typeof cleanup === 'function' ? cleanup : undefined;
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
    },
    useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(), addListener: () => () => {} }),
    Link: ({ children }: { children: React.ReactNode }) => children as any,
    Redirect: () => null,
    Stack: { Screen: () => null },
    Tabs: { Screen: () => null },
  };
});
const mockInsets = { top: 44, bottom: 34, left: 0, right: 0 };
// NOTE: intentional stub — not under test here.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => mockInsets,
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ userId: 'u1', isAuthed: true, loading: false }),
}));
jest.mock('../../../src/services/auth', () => ({
  ...jest.requireActual('../../../src/services/auth'),
  onAuthChange: (listener: (userId: string | null) => void) => { listener('u1'); return () => {}; },
}));
const mockSave = jest.fn();
jest.mock('../../../src/services/mapPrivacy.ts', () => ({
  ...jest.requireActual('../../../src/services/mapPrivacy.ts'),
  saveProtectedPlace: (...args: unknown[]) => mockSave(...args),
}));
// NOTE: intentional stub — network service, not under test here.
jest.mock('../../../src/services/passportStamps', () => ({ getPassportMap: jest.fn().mockResolvedValue({ ok: false }), _setTestAuthToken: jest.fn() }));
// NOTE: intentional stub — network service, not under test here.
jest.mock('../../../src/services/discovery', () => ({ getDiscoveryPlaces: jest.fn().mockResolvedValue({ ok: false }) }));
// NOTE: intentional stub — something happens nearby, so its card wants to be shown.
jest.mock('../../../src/hooks/useLivePulse', () => ({ useLivePulse: () => ({ items: [{ id: 'p1' }], dismiss: () => {} }) }));
// NOTE: intentional stub — only its being there counts here.
jest.mock('../../../src/components/map/LivePulseCard', () => {
  const { View } = require('react-native');
  return { LivePulseCard: () => <View testID="live-pulse" /> };
});
// NOTE: intentional stub — the traveler's place is known.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: { coords: { lat: 14.6, lng: 120.98 }, place: null, permissionStatus: 'granted', source: 'gps' },
    resolvedLocation: { place: { city: 'Manila' }, coords: { lat: 14.6, lng: 120.98 }, source: 'gps', freshness: 'live' },
    requireLocation: async () => {}, requestLocation: async () => {}, refreshLocation: async () => {},
  }),
}));
// NOTE: intentional stub — sheet reads AsyncStorage at import; not under test.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({ MapFilterSheet: () => null, loadEnabledLayers: jest.fn().mockResolvedValue(['events', 'gems']) }));
// NOTE: intentional stub — sheet reads AsyncStorage at import; not under test.
jest.mock('../../../src/components/map/LayersSheet', () => ({ LayersSheet: () => null, loadLayerPreferences: async () => ({}) }));
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  ...jest.requireActual('../../../src/context/FeatureFlagsContext'),
  useFeatureFlags: () => ({ isEnabled: (flag: string) => flag === 'map_search_enabled', flags: { map_search_enabled: true }, loading: false, error: null, refresh: () => {} }),
}));
// NOTE: intentional stub — only its being there counts here.
jest.mock('../../../src/components/map/LivePlaceSheet', () => {
  const { View } = require('react-native');
  return { LivePlaceSheet: () => <View testID="place-sheet" /> };
});
// NOTE: intentional stub — sheet not under test here.
jest.mock('../../../src/components/map/MapContributionSheet', () => ({ MapContributionSheet: () => null }));
// NOTE: intentional stub — sheet not under test here.
jest.mock('../../../src/components/ReportSheet', () => ({ ReportSheet: () => null }));
// NOTE: intentional stub — a static data table; not under test here.
jest.mock('../../../src/lib/countryCentroids', () => ({ COUNTRY_CENTROIDS: {} }));
// NOTE: intentional stub — picker not under test here.
jest.mock('../../../src/components/discovery/TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));
// NOTE: intentional stub — picker not under test here.
jest.mock('../../../src/components/map/MapCityPicker', () => ({ MapCityPicker: () => null }));
// NOTE: intentionally exhaustive — both pull Supabase, and nobody else is on this map.
jest.mock('../../../src/hooks/useMapTravelers', () => ({ useMapTravelers: () => ({ travelers: [], loading: false }) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/TravelerPreviewCard', () => ({ TravelerPreviewCard: () => null }));
jest.mock('../../../src/components/map/MapSearchSheet', () => ({
  ...jest.requireActual('../../../src/components/map/MapSearchSheet'),
  MapSearchSheet: () => null,
}));
const mockPins: { entities: unknown[]; objects: unknown[]; unreadLayers: string[] } = { entities: [], objects: [], unreadLayers: [] };
// NOTE: exhaustive — the hook is the source of the pins; requireActual would fetch.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({ ...mockPins, liveEnrichment: null, loading: false, error: null, refresh: () => {}, source: 'gateway', stage: 'canonical', staleness: null }),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

const EVENT: MapObject = {
  id: 'event:e1', kind: 'event', geometry: point(14.5, 120.9), title: 'Rooftop set', privacyClass: 'place_level', renderingPriority: 60,
  interaction: { actions: ['view'], detailRoute: '/event/e1', opensSheet: true },
};
const back = () => jest.requireMock('expo-router').router.back as jest.Mock;
let alert: jest.SpyInstance;
const told = (title: string) => alert.mock.calls.filter(([said]) => said === title);
const leaves = (userInteraction = true) => act(async () => { mockMap.leaves!({ nativeEvent: { userInteraction } }); });
/** The map came to rest here. */
const settle = async (at = HOME, zoom = 14) => {
  await leaves(false);
  await act(async () => { mockMap.settled!({ nativeEvent: { center: [at.lng, at.lat], zoom, bearing: 0, userInteraction: false } }); });
};
const tapPin = async () => { await fireEvent.press(screen.getByLabelText(/^Event: Rooftop set/)); };
const button = () =>screen.getByLabelText('Protect this area');
/** Presses the button of the panel; what comes back answers the question with "Protect". */
const ask = async () => {
  await fireEvent.press(button());
  const yes = told('Protect this area?').pop()?.[2].find((b: { text: string }) => b.text === 'Protect').onPress as () => void;
  expect(yes).toBeDefined();
  return () => act(async () => { yes(); });
};
/** A save that is answered when the test says so. */
const saving = () => {
  let done!: () => void, fails!: (e: Error) => void;
  mockSave.mockReturnValueOnce(new Promise<void>((resolve, reject) => { done = resolve; fails = reject; }));
  return { done: () => act(async () => { done(); }), fails: () => act(async () => { fails(new Error('offline')); }) };
};
type Node = ReturnType<typeof screen.getByText>;
const styleOf = (node: Node) => (StyleSheet.flatten(node.props.style as never) ?? {}) as Record<string, unknown>;
/** Everything around a node, up to the first box that is laid over the page. */
const around = (from: Node) => {
  const boxes = [from];
  while (styleOf(boxes[boxes.length - 1]!).position !== 'absolute') boxes.push(boxes[boxes.length - 1]!.parent!);
  return boxes;
};
const phone = (height: number, bottom: number) => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 375, height, scale: 2, fontScale: 1 });
  mockInsets.bottom = bottom;
};

beforeEach(() => {
  mockArea = 'home'; mockFocused = true;
  Object.assign(mockPins, { entities: [], objects: [], unreadLayers: [] });
  mockSave.mockReset().mockResolvedValue(undefined);
  mockCamera.easeTo.mockClear(); mockCamera.zoomTo.mockClear();
  back().mockClear();
  setDiscoveryViewerFromSession('u1');
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => { jest.restoreAllMocks(); await act(async () => { setDiscoveryViewerFromSession(null); }); });

// ── Tests ─────────────────────────────────────────────────────────────────────

describe.each([['667 points high', 667, 0], ['852 points high', 852, 34]])('on a phone %s', (_, height, bottom) => {
  beforeEach(() => phone(height, bottom));

  it('the zoom buttons are there, and bring the map close enough', async () => {
    await render(<FullScreenMapScreen />);
    await settle(HOME, 9);
    expect(screen.getByText('Zoom in closer')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Zoom in'));
    expect(mockCamera.zoomTo).toHaveBeenCalledWith(10, expect.anything());
    await settle(HOME, 10);
    expect(button()).toBeEnabled();
  });

  it('no card, shelf, notice or sheet lies over the dot', async () => {
    Object.assign(mockPins, { objects: [EVENT], entities: mapObjectsToEntities([EVENT]), unreadLayers: ['gems'] });
    await render(<FullScreenMapScreen />);
    await settle();
    expect(screen.queryByTestId('live-pulse')).toBeNull();
    expect(screen.queryByTestId('map-unread-notice')).toBeNull();
    expect(screen.queryByLabelText('Map legend')).toBeNull(); // its panel would hang over the dot
    expect(screen.queryByText(/^\d+ places?$/)).toBeNull(); // the numbers showed through the panel
    expect(screen.getByLabelText('About this map')).toBeTruthy(); // the makers stay named
    await tapPin();
    expect(screen.queryByTestId('live-pulse')).toBeNull();
    expect(screen.queryByTestId('place-sheet')).toBeNull();
  });

  it('the buttons and the panel stay below the dot, however large the text is: that scrolls, and the button is always there', async () => {
    await render(<FullScreenMapScreen />);
    await settle();
    const text = around(screen.getByText(/^Move the map under the dot/)), zoom = around(screen.getByLabelText('Zoom in')), action = around(button());
    const box = text[text.length - 1]!;
    expect(zoom[zoom.length - 1] === box).toBe(true); // one column: none of the three can lie on another
    expect(action[action.length - 1] === box).toBe(true);
    expect(styleOf(box)).toMatchObject({ top: '50%', bottom: expect.any(Number) });
    expect(Number(styleOf(box).marginTop)).toBeGreaterThanOrEqual(8 + 4); // the dot reaches 8 below the middle
    expect(Number(styleOf(box).bottom)).toBeGreaterThanOrEqual(bottom);
    const scroll = text.findIndex((n) => n.type === 'RCTScrollView');
    expect(scroll).toBeGreaterThan(0);
    for (const n of text.slice(scroll, -1)) expect(styleOf(n).flexShrink).toBe(1);
    expect(action.some((n) => n.type === 'RCTScrollView')).toBe(false);
    expect(styleOf(button()).flexShrink ?? 0).toBe(0);
  });
});

it('gives the card and the shelf back once no area is chosen any more', async () => {
  phone(852, 34);
  mockArea = undefined;
  Object.assign(mockPins, { objects: [EVENT], entities: mapObjectsToEntities([EVENT]), unreadLayers: ['gems'] });
  await render(<FullScreenMapScreen />);
  await settle();
  expect(screen.getByTestId('live-pulse')).toBeTruthy();
  expect(screen.getByTestId('map-unread-notice')).toBeTruthy();
  await tapPin();
  expect(screen.getByTestId('place-sheet')).toBeTruthy();
});

describe('the answer to a save', () => {
  beforeEach(() => phone(852, 34));

  it('that failed is told, also when the map was moved meanwhile', async () => {
    await render(<FullScreenMapScreen />);
    await settle();
    const save = saving();
    await (await ask())();
    await leaves();
    await save.fails();
    expect(told('Protection not confirmed')).toHaveLength(1);
    expect(back()).not.toHaveBeenCalled();
    await settle(THERE);
    expect(button()).toBeEnabled();
  });

  it('that was good leads back, also when the map was moved meanwhile', async () => {
    await render(<FullScreenMapScreen />);
    await settle();
    const save = saving();
    await (await ask())();
    await settle(THERE);
    await save.done();
    expect(mockSave.mock.calls).toEqual([['home', HOME]]);
    expect(back()).toHaveBeenCalledTimes(1);
  });

  it('that was good is told, and does not close another page that lies in front by then', async () => {
    const view = await render(<FullScreenMapScreen />);
    await settle();
    const save = saving();
    await (await ask())();
    mockFocused = false;
    await view.rerender(<FullScreenMapScreen />);
    await save.done();
    expect(back()).not.toHaveBeenCalled();
    expect(told('Area protected')).toHaveLength(1);
  });

  it.each([
    ['another account', async () => { setDiscoveryViewerFromSession('someone-else'); }],
    ['another category', async (view: Awaited<ReturnType<typeof render>>) => { mockArea = 'work'; await view.rerender(<FullScreenMapScreen />); }],
    ['a page that is gone', async (view: Awaited<ReturnType<typeof render>>) => { await view.unmount(); }],
  ])('is not told to %s', async (_, change) => {
    for (const end of ['done', 'fails'] as const) {
      mockArea = 'home';
      setDiscoveryViewerFromSession('u1');
      const view = await render(<FullScreenMapScreen />);
      await settle();
      const save = saving();
      await (await ask())();
      alert.mockClear();
      await act(async () => { await change(view); });
      await save[end]();
      expect(alert).not.toHaveBeenCalled();
      expect(back()).not.toHaveBeenCalled();
      await view.unmount();
    }
  });
});

describe('the point that is saved', () => {
  beforeEach(() => phone(852, 34));

  it('is never where the page only expects the map to open', async () => {
    await render(<FullScreenMapScreen />);
    expect(button()).toBeDisabled();
    expect(screen.getByText('Waiting for map…')).toBeTruthy();
    await settle(THERE);
    await (await ask())();
    expect(mockSave.mock.calls).toEqual([['home', THERE]]);
  });

  it('is asked for again when the map moved while the question was open', async () => {
    await render(<FullScreenMapScreen />);
    await settle();
    const yes = await ask();
    await settle(THERE);
    await yes();
    expect(mockSave).not.toHaveBeenCalled();
    expect(told('The map has moved')).toHaveLength(1);
    await (await ask())();
    expect(mockSave.mock.calls).toEqual([['home', THERE]]);
  });

  it('does not change by itself: pins that arrive do not move the map', async () => {
    const view = await render(<FullScreenMapScreen />);
    await settle();
    Object.assign(mockPins, { objects: [EVENT], entities: mapObjectsToEntities([EVENT]) });
    await view.rerender(<FullScreenMapScreen />);
    expect(mockCamera.easeTo).not.toHaveBeenCalled();
  });
});
