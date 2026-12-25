// NOTE: this screen fixture is mounted without a navigator; focus is stable here.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
/**
 * The full-screen map leaves the camera where the person put it.
 *
 * The screen moves the map to the nearest pin when its list of pins changes. The list was made anew each
 * time the screen was drawn, so every report of the camera counted as a change: a drag was pulled back
 * to a pin, and "centre on me" stopped following at once.
 *
 * The real screen, store, top controls and map view run here. Stand-ins: the native map, whose camera has
 * the methods of the library's own type, the phone's GPS, and the source of the pins.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { CameraRef } from '@maplibre/maplibre-react-native';
import FullScreenMapScreen from '../index.tsx';
import { point, type MapObject } from '../../../src/types/mapObjects.ts';
import { mapObjectsToEntities } from '../../../src/types/mapTypes.ts';
import { gemObject } from '../../../src/__fixtures__/mapEntities.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { _resetHiddenChoices, hideChoice } from '../../../src/services/hiddenChoices.ts';

const mockParams: { current: Record<string, string> } = { current: {} };
const mockLayers: { current: Record<string, boolean> } = { current: {} };
const mockCamera: { [K in keyof CameraRef]: jest.Mock } = {
  jumpTo: jest.fn(), easeTo: jest.fn(), flyTo: jest.fn(), fitBounds: jest.fn(), zoomTo: jest.fn(), setStop: jest.fn(),
};
const mockMap: { settled?: (e: unknown) => void; starts?: (e: unknown) => void } = {};
// NOTE: intentionally exhaustive — MapLibre's native modules are unavailable under jest.
jest.mock('@maplibre/maplibre-react-native', () => {
  const RN = jest.requireActual('react-native');
  const R = jest.requireActual('react');
  const Pass = ({ children }: { children?: React.ReactNode }) => <RN.View>{children}</RN.View>;
  return {
    Map: (props: { children?: React.ReactNode; onRegionDidChange?: (e: unknown) => void; onRegionWillChange?: (e: unknown) => void }) => {
      mockMap.starts = props.onRegionWillChange;
      mockMap.settled = props.onRegionDidChange;
      return <RN.View testID="map">{props.children}</RN.View>;
    },
    Camera: ({ ref }: { ref?: React.Ref<unknown> }) => { R.useImperativeHandle(ref, () => mockCamera, []); return null; },
    Marker: Pass, GeoJSONSource: Pass, Layer: () => null,
  };
});

const mockGps: { send?: (fix: unknown) => void } = {};
// NOTE: intentionally exhaustive — the phone's GPS.
jest.mock('expo-location', () => ({
  Accuracy: { High: 4 },
  getForegroundPermissionsAsync: async () => ({ granted: true }),
  watchPositionAsync: async (_: unknown, send: (fix: unknown) => void) => { mockGps.send = send; return { remove: () => {} }; },
}));

jest.mock('expo-router', () => {
  const React = require('react');
  return {
    router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
    useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => mockParams.current,
    usePathname: () => '/',
    useSegments: () => [],
    useFocusEffect: (cb: () => (() => void) | void) => {
      React.useEffect(() => {
        const cleanup = cb();
        return typeof cleanup === 'function' ? cleanup : undefined;
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
    },
    useNavigation: () => ({
      navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(),
      addListener: () => () => {},
    }),
    Link: ({ children }: { children: React.ReactNode }) => children as any,
    Redirect: () => null,
    Stack: { Screen: () => null },
    Tabs: { Screen: () => null },
  };
});

// NOTE: intentional stub — not under test here.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentional stub — network service, not under test here.
jest.mock('../../../src/services/passportStamps', () => ({
  getPassportMap: jest.fn().mockResolvedValue({ ok: false }),
  _setTestAuthToken: jest.fn(),
}));
// NOTE: intentional stub — network service, not under test here.
jest.mock('../../../src/services/discovery', () => ({
  getDiscoveryPlaces: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentional stub — network service, not under test here.
jest.mock('../../../src/services/livePulse', () => ({
  getLivePulseItems: jest.fn().mockResolvedValue({ ok: true, items: [] }),
}));

const mockPosition = { known: true };
const ME = { lat: 14.6, lng: 120.98 };
// NOTE: intentional stub — a precise position of this device, which the screen may use.
jest.mock('../../../src/context/LocationContext', () => {
  const coords = { lat: 14.6, lng: 120.98 };
  const value = (source: string) => ({
    locationState: { coords, place: null, permissionStatus: 'granted', source },
    resolvedLocation: { place: null, coords, source: 'gps', freshness: 'live' },
    requireLocation: async () => {},
  });
  const known = value('gps'), old = value('last_known');
  return { useLocationContext: () => (mockPosition.known ? known : old) };
});

// NOTE: intentional stub — sheet reads AsyncStorage at import; not under test.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({
  MapFilterSheet: () => null,
  loadEnabledLayers: jest.fn().mockResolvedValue(['events']),
}));
// NOTE: intentional stub — sheet reads AsyncStorage at import; not under test.
jest.mock('../../../src/components/map/LayersSheet', () => ({
  LayersSheet: () => null,
  loadLayerPreferences: async () => mockLayers.current,
}));
// NOTE: intentional stub — the bar draws nothing here, and hands over what a search found.
jest.mock('../../../src/components/map/AskCompassBar', () => {
  const bar: { found?: (results: unknown, query: string) => void } = {};
  return { __bar: bar, AskCompassBar: ({ onResults }: { onResults: typeof bar.found }) => { bar.found = onResults; return null; } };
});
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  ...jest.requireActual('../../../src/context/FeatureFlagsContext'),
  useFeatureFlags: () => ({ isEnabled: (flag: string) => flag === 'map_search_enabled', flags: { map_search_enabled: true }, loading: false, error: null, refresh: () => {} }),
}));
jest.mock('../../../src/services/compass', () => ({ ...jest.requireActual('../../../src/services/compass'), patchCompassPreferences: async () => ({ ok: true }) }));
jest.mock('../../../src/services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }),
}));
jest.mock('../../../src/services/mapCompassCommands', () => ({ ...jest.requireActual('../../../src/services/mapCompassCommands'), flyToCompassQuery: async () => {} }));
// NOTE: intentional stub — draws nothing and hands over its close button.
jest.mock('../../../src/components/map/LivePlaceSheet', () => {
  const sheet: { close?: () => void } = {};
  return { __sheet: sheet, LivePlaceSheet: ({ onClose }: { onClose: () => void }) => { sheet.close = onClose; return null; } };
});
// NOTE: intentional stub — sheet not under test here.
jest.mock('../../../src/components/map/MapContributionSheet', () => ({ MapContributionSheet: () => null }));
// NOTE: intentional stub — sheet not under test here.
jest.mock('../../../src/components/ReportSheet', () => ({ ReportSheet: () => null }));
// NOTE: intentional stub — a static data table; not under test here.
jest.mock('../../../src/lib/countryCentroids', () => ({ COUNTRY_CENTROIDS: {} }));
// NOTE: intentional stub — picker not under test here.
jest.mock('../../../src/components/discovery/TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));

jest.mock('../../../src/features/map/telemetry/mapTelemetry', () => ({
  ...jest.requireActual('../../../src/features/map/telemetry/mapTelemetry'),
  emitMapEvent: jest.fn(),
}));

// NOTE: intentional stub — the carousel draws nothing here, and says which card it was given and sent to.
jest.mock('../../../src/components/map/MapCarousel', () => {
  const R = require('react');
  const strip: { activeIndex?: number; onIndexChange?: (index: number) => void; sent: unknown[][] } = { sent: [] };
  return { __strip: strip, MapCarousel: R.forwardRef(({ activeIndex, onIndexChange }: { activeIndex: number; onIndexChange: (index: number) => void }, ref: React.Ref<unknown>) => {
    Object.assign(strip, { activeIndex, onIndexChange });
    R.useImperativeHandle(ref, () => ({ scrollToIndex: (...to: unknown[]) => { strip.sent.push(to); } }));
    return null;
  }) };
});
// NOTE: intentionally exhaustive — both pull Supabase, and nobody else is on this map.
jest.mock('../../../src/hooks/useMapTravelers', () => ({ useMapTravelers: () => ({ travelers: [], loading: false }) }));
jest.mock('../../../src/components/discovery/TravelerPreviewCard', () => ({ TravelerPreviewCard: () => null }));

const mockSource: { entities: unknown[]; objects: unknown[]; draw?: () => void } = { entities: [], objects: [] };
// NOTE: exhaustive — the hook is the source of the pins; requireActual would fetch.
jest.mock('../../../src/hooks/useMapEntities', () => {
  const R = require('react');
  return { useMapEntities: () => {
    const [, draw] = R.useState(0);
    mockSource.draw = () => draw((n: number) => n + 1);
    return { entities: mockSource.entities, objects: mockSource.objects, liveEnrichment: null, loading: false, error: null, refresh: () => {}, source: 'gateway', stage: 'canonical', staleness: null };
  } };
});

// ── Helpers ───────────────────────────────────────────────────────────────────

const event = (id: string, lat: number, lng: number): MapObject => ({
  id: `event:${id}`, kind: 'event', geometry: point(lat, lng), title: id, privacyClass: 'place_level', renderingPriority: 60,
  interaction: { actions: ['view'], detailRoute: `/event/${id}`, opensSheet: true },
});
const pins = (...objects: MapObject[]) => { mockSource.objects = objects; mockSource.entities = mapObjectsToEntities(objects); };
/** Where the camera was sent, in order. */
const sentTo = () => mockCamera.easeTo.mock.calls.map(([move]) => move.center);
/** The map came to rest somewhere, by a hand or by its own move. */
const settle = (lat: number, lng: number, userInteraction: boolean) => act(async () => {
  jest.advanceTimersByTime(1000);
  mockMap.starts!({ nativeEvent: { userInteraction } });
  mockMap.settled!({ nativeEvent: { center: [lng, lat], zoom: 13, bearing: 0, userInteraction } });
});

beforeEach(() => {
  mockPosition.known = true;
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  mockLayers.current = {};
  mockParams.current = {};
  mockCamera.easeTo.mockClear();
  pins(event('near', 14.62, 120.99), event('far', 14.9, 121.3));
});
afterEach(() => { jest.useRealTimers(); });

const open = async () => {
  await render(<FullScreenMapScreen />);
  await act(async () => { jest.advanceTimersByTime(1000); });
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('the full-screen map leaves the camera where the person put it', () => {
  it('opens on the nearest pin, and again when other pins arrive', async () => {
    await open();
    expect(sentTo().at(-1)).toEqual([120.99, 14.62]);
    mockCamera.easeTo.mockClear();
    pins(event('nearer', 14.601, 120.981));
    await act(async () => { mockSource.draw!(); });
    expect(sentTo()).toEqual([[120.981, 14.601]]);
  });

  it('does not pull a drag back to a pin', async () => {
    await open();
    mockCamera.easeTo.mockClear();
    await settle(14.7, 121.1, true);
    await settle(14.8, 121.2, true);
    pins(event('nearer', 14.601, 120.981)); // the area that came into view has its own pins
    await act(async () => { mockSource.draw!(); });
    expect(sentTo()).toEqual([]);
  });

  it('stays on the pin that a link names when other pins arrive', async () => {
    mockParams.current = { focusId: 'far' };
    await open();
    expect(sentTo()).toEqual([[121.3, 14.9]]);
    pins(event('nearer', 14.601, 120.981), event('far', 14.9, 121.3));
    await act(async () => { mockSource.draw!(); });
    await settle(14.9, 121.3, false);
    expect(sentTo()).toEqual([[121.3, 14.9]]);
  });

  it('goes to the nearest pin once the position is known, if nobody moved the map', async () => {
    pins(event('far', 14.9, 121.3), event('near', 14.62, 120.99));
    mockPosition.known = false;
    await open();
    expect(sentTo()).toEqual([[121.3, 14.9]]);
    mockPosition.known = true;
    await act(async () => { mockSource.draw!(); });
    expect(sentTo()).toEqual([[121.3, 14.9], [120.99, 14.62]]);
  });

  it('keeps to the person after "centre on me", also when other pins arrive', async () => {
    await open();
    mockCamera.easeTo.mockClear();
    await fireEvent.press(screen.getByLabelText('Recenter map'));
    await settle(ME.lat, ME.lng, false);
    pins(event('nearer', 14.601, 120.981));
    await act(async () => { mockSource.draw!(); });
    await act(async () => { mockGps.send!({ coords: { latitude: 14.605, longitude: 120.985, accuracy: 5, speed: 1.4, heading: 45 } }); });
    expect(sentTo()).toEqual([[ME.lng, ME.lat], [120.985, 14.605]]);
  });

  it('does not pull a drag back while a layer is switched off', async () => {
    mockLayers.current = { hidden_gems: false };
    pins(event('near', 14.62, 120.99), { ...event('gem', 14.601, 120.981), kind: 'hidden_gem' });
    await open();
    expect(sentTo().at(-1)).toEqual([120.99, 14.62]); // not the hidden one, which is nearer
    mockCamera.easeTo.mockClear();
    await settle(14.7, 121.1, true);
    await settle(14.8, 121.2, true);
    expect(sentTo()).toEqual([]);
  });
});

describe('the strip of cards stays on the card the person chose', () => {
  const { __strip: strip } = jest.requireMock('../../../src/components/map/MapCarousel') as { __strip: { activeIndex: number; onIndexChange: (index: number) => void; sent: unknown[][] } };
  const { __sheet: sheet } = jest.requireMock('../../../src/components/map/LivePlaceSheet') as { __sheet: { close?: () => void } };
  const draw = () => act(async () => { mockSource.draw!(); });

  it('after its sheet was closed, also when the pins come again or in another order', async () => {
    await open();
    expect(strip.activeIndex).toBe(0);
    await act(async () => { strip.onIndexChange(1); });
    expect(sheet.close).toBeDefined();
    await act(async () => { sheet.close!(); });
    pins(event('near', 14.62, 120.99), event('far', 14.9, 121.3));
    strip.sent = [];
    await draw();
    expect(strip.activeIndex).toBe(1);
    expect(strip.sent).toEqual([]); // it lies there already

    pins(event('nearer', 14.601, 120.981), event('near', 14.62, 120.99), event('far', 14.9, 121.3));
    await draw();
    expect(strip.activeIndex).toBe(2);
    expect(strip.sent).toEqual([[2, false]]);

    pins(event('near', 14.62, 120.99), event('nearer', 14.601, 120.981)); // it is gone: the nearest again
    await draw();
    expect(strip.activeIndex).toBe(1);
  });

  it('and on the one a link named', async () => {
    mockParams.current = { focusId: 'far' };
    await open();
    expect(strip.activeIndex).toBe(1);
    pins(event('nearer', 14.601, 120.981), event('near', 14.62, 120.99), event('far', 14.9, 121.3));
    await draw();
    expect(strip.activeIndex).toBe(2);
  });

  it('but a search begins at its own first result', async () => {
    await open();
    await act(async () => { strip.onIndexChange(1); });
    await act(async () => { sheet.close!(); });
    const { __bar } = jest.requireMock('../../../src/components/map/AskCompassBar') as { __bar: { found: (results: unknown, query: string) => void } };
    await act(async () => { __bar.found(mapObjectsToEntities([event('near', 14.62, 120.99), event('far', 14.9, 121.3)]), 'bars'); });
    expect(strip.activeIndex).toBe(0);
  });
});

// What is hidden from a card makes a new list of the same search. Only a new search may move the map.
describe('a kind of place is hidden among the results of a search', () => {
  const search = async () => {
    const found = mapObjectsToEntities([
      { ...gemObject({ id: 'near', category: 'nightlife' }), geometry: point(14.62, 120.99) },
      { ...gemObject({ id: 'far', category: 'viewpoint' }), geometry: point(14.9, 121.3) },
    ]);
    const { __bar } = jest.requireMock('../../../src/components/map/AskCompassBar') as { __bar: { found: (results: unknown, query: string) => void } };
    await act(async () => { __bar.found(found, 'bars'); });
    expect(sentTo().at(-1)).toEqual([120.99, 14.62]);
  };
  const hide = async () => { mockCamera.easeTo.mockClear(); await act(async () => { await hideChoice('category', 'viewpoint'); }); };
  beforeEach(() => { setDiscoveryViewerFromSession('me'); _resetHiddenChoices(); });

  it('the map stays where a hand put it, and another search moves it again', async () => {
    await open(); await search();
    await settle(14.7, 121.1, true); await settle(14.8, 121.2, true);
    await hide();
    expect(sentTo()).toEqual([]);
    await search();
  });

  it('after "centre on me" the map stays with the person', async () => {
    await open(); await search();
    await fireEvent.press(screen.getByLabelText('Recenter map'));
    await settle(ME.lat, ME.lng, false);
    await hide();
    expect(sentTo()).toEqual([]);
  });
});
