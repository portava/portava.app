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
import { Dimensions } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { CameraRef } from '@maplibre/maplibre-react-native';
import FullScreenMapScreen from '../index.tsx';
import { WISH_LASTS_MS } from '../../../src/features/map/live/mapLivePosition.ts';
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

const mockGps: { send?: (fix: unknown) => void; fail?: (reason: string) => void } = {};
// NOTE: intentionally exhaustive — the phone's GPS.
jest.mock('expo-location', () => ({
  Accuracy: { High: 4 },
  getForegroundPermissionsAsync: async () => ({ granted: true }),
  watchPositionAsync: async (_: unknown, send: (fix: unknown) => void, fail: (reason: string) => void) => { mockGps.send = send; mockGps.fail = fail; return { remove: () => {} }; },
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

const mockPosition: { known: boolean; source: string; permission: string; asked: jest.Mock } = {
  known: true, source: 'last_known', permission: 'granted', asked: jest.fn(),
};
const ME = { lat: 14.6, lng: 120.98 };
// NOTE: intentional stub — the position of this device: a precise one, or only the one saved before.
jest.mock('../../../src/context/LocationContext', () => {
  const R = require('react');
  const coords = { lat: 14.6, lng: 120.98 };
  return { useLocationContext: () => {
    const source = mockPosition.known ? 'gps' : mockPosition.source;
    return R.useMemo(() => ({
      locationState: { coords, place: null, permissionStatus: mockPosition.permission, source },
      resolvedLocation: { place: null, coords, source, freshness: 'live' },
      requireLocation: async () => {}, refreshLocation: () => mockPosition.asked(),
    }), [source, mockPosition.permission]);
  } };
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
  const bar: { found?: (results: unknown, query: string) => void; clear?: () => void } = {};
  return { __bar: bar, AskCompassBar: ({ onResults, onClear }: { onResults: typeof bar.found; onClear: () => void }) => { bar.found = onResults; bar.clear = onClear; return null; } };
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
  Object.assign(mockPosition, { known: true, source: 'last_known', permission: 'granted' });
  mockPosition.asked.mockReset().mockResolvedValue(undefined);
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

describe('leaving a search, searching on an empty map, and the zoom buttons', () => {
  const bar = () => (jest.requireMock('../../../src/components/map/AskCompassBar') as { __bar: { found: (results: unknown, query: string) => void; clear: () => void } }).__bar;
  const FOUND = [{ id: 'r1', type: 'event', title: 'Found', lat: 14.7, lng: 121.05 }];
  const search = async () => {
    await act(async () => { bar().found(FOUND, 'ramen'); });
    await act(async () => { jest.advanceTimersByTime(1000); });
  };

  it('closing a search does not take the map from where a hand put it', async () => {
    await open();
    await search();
    expect(sentTo().at(-1)).toEqual([121.05, 14.7]);
    await settle(14.8, 121.2, true);
    mockCamera.easeTo.mockClear();
    await act(async () => { bar().clear(); });
    expect(sentTo()).toEqual([]);
  });

  it('closing a search nobody touched leaves the map with what was found', async () => {
    await open();
    await settle(14.8, 121.2, true);
    await search();
    mockCamera.easeTo.mockClear();
    await act(async () => { bar().clear(); });
    expect(sentTo()).toEqual([]);
  });

  it('closing a search does not take the map from the person', async () => {
    await open();
    await search();
    await fireEvent.press(screen.getByLabelText('Recenter map'));
    await settle(ME.lat, ME.lng, false);
    mockCamera.easeTo.mockClear();
    await act(async () => { bar().clear(); });
    await act(async () => { mockGps.send!({ coords: { latitude: 14.605, longitude: 120.985, accuracy: 5, speed: 1.4, heading: 45 } }); });
    expect(sentTo()).toEqual([[120.985, 14.605]]);
  });

  it('a search goes to its first result also after a drag on a map that opened without pins', async () => {
    pins();
    await open();
    await settle(14.8, 121.2, true);
    mockCamera.easeTo.mockClear();
    await search();
    expect(sentTo()).toEqual([[121.05, 14.7]]);
  });

  it.each(['Zoom out', 'Reset orientation to north'])('other pins do not undo "%s"', async (label) => {
    await open();
    mockCamera.easeTo.mockClear();
    await fireEvent.press(screen.getByLabelText(label));
    pins(event('nearer', 14.601, 120.981));
    await act(async () => { mockSource.draw!(); });
    expect(sentTo()).toEqual([]);
  });
});

describe('Recenter after a relaunch, when the app has only the position it saved', () => {
  const fix = (lat: number, lng: number, accuracy = 5) => act(async () => {
    mockGps.send!({ coords: { latitude: lat, longitude: lng, accuracy, speed: 1.4, heading: 45 } });
  });
  const relaunched = async (state: Partial<typeof mockPosition> = {}) => {
    Object.assign(mockPosition, { known: false }, state);
    mockGps.send = undefined;
    await open();
    mockCamera.easeTo.mockClear();
  };
  const recenter = async () => {
    await fireEvent.press(screen.getByLabelText('Recenter map'));
    await act(async () => { jest.advanceTimersByTime(600); });
    mockCamera.easeTo.mockClear();
  };
  const dot = () => screen.queryByTestId('user-position-marker');

  it('takes no position by itself', async () => {
    await relaunched();
    expect(mockGps.send).toBeUndefined();
    expect(dot()).toBeNull();
  });

  it('starts live GPS for this map, draws the person, goes there and keeps to them', async () => {
    await relaunched();
    await recenter();
    await fix(14.605, 120.985);
    expect(dot()).toBeTruthy();
    expect(mockCamera.easeTo.mock.calls).toEqual([[{ center: [120.985, 14.605], zoom: 14, duration: 500 }]]);
    await act(async () => { jest.advanceTimersByTime(500); });
    await fix(14.606, 120.986);
    expect(mockCamera.easeTo.mock.calls.at(-1)).toEqual([{ center: [120.986, 14.606], duration: 500 }]);
  });

  it('changes nothing of the app, also when no position comes: only the map asks, and the map stays', async () => {
    await relaunched();
    await recenter();
    await act(async () => { mockGps.fail!('no position'); });
    expect(mockPosition.asked).not.toHaveBeenCalled(); // the request of the whole app
    expect(screen.getByLabelText('Recenter map')).toBeTruthy();
    expect(sentTo()).toEqual([]);
    await act(async () => { jest.advanceTimersByTime(5000); }); // it tries again by itself
    await fix(14.605, 120.985);
    expect(sentTo()).toEqual([[120.985, 14.605]]);
  });

  it('keeps the zoom that somebody chose while waiting', async () => {
    await relaunched();
    await recenter();
    await fireEvent.press(screen.getByLabelText('Zoom out'));
    await act(async () => { jest.advanceTimersByTime(600); });
    await fix(14.605, 120.985);
    expect(mockCamera.easeTo.mock.calls).toEqual([[{ center: [120.985, 14.605], duration: 500 }]]);
  });

  it('does not cut off the way there when the next position comes at once', async () => {
    await relaunched();
    await recenter();
    await fix(14.605, 120.985);
    await fix(14.606, 120.986);
    expect(sentTo()).toEqual([[120.985, 14.605]]);
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(sentTo()).toEqual([[120.985, 14.605], [120.986, 14.606]]);
  });

  it.each([[false], [true]])('draws the person and leaves the map when the first position comes too late (zoomed meanwhile: %s)', async (zoomed) => {
    await relaunched();
    await recenter();
    if (zoomed) await fireEvent.press(screen.getByLabelText('Zoom out'));
    await act(async () => { jest.advanceTimersByTime(WISH_LASTS_MS); });
    await fix(14.605, 120.985);
    expect(dot()).toBeTruthy();
    expect(sentTo()).toEqual([]);
  });

  it('waits for a position that is precise enough', async () => {
    await relaunched();
    await recenter();
    await fix(14.9, 121.3, 4000);
    expect(sentTo()).toEqual([]);
    expect(dot()).toBeNull();
  });

  it('does not go there when a hand moved the map meanwhile, and does on the next tap', async () => {
    await relaunched();
    await recenter();
    await settle(14.8, 121.2, true);
    mockCamera.easeTo.mockClear();
    await fix(14.605, 120.985);
    expect(sentTo()).toEqual([]);
    await fireEvent.press(screen.getByLabelText('Recenter map'));
    expect(mockCamera.easeTo.mock.calls).toEqual([[{ center: [120.985, 14.605], zoom: 14, duration: 600 }]]);
  });

  it('leaves a city that somebody chose by hand', async () => {
    await relaunched({ source: 'manual_city' });
    await recenter();
    expect(mockGps.send).toBeUndefined();
  });

  it('starts nothing on a named place without permission', async () => {
    mockParams.current = { lat: '14.6', lng: '120.98' };
    await relaunched({ permission: 'undetermined' });
    await recenter();
    expect(mockGps.send).toBeUndefined();
  });
});

describe('a chosen pin stands where it can be seen', () => {
  // A phone: the card of nearby places and the buttons for a chosen pin take 384 of its height, more than half.
  const height = 760, whole = Dimensions.get('window');
  beforeEach(() => { Dimensions.set({ window: { ...whole, width: 390, height } }); });
  afterEach(() => { Dimensions.set({ window: whole }); });
  const free = { top: 270, bottom: height - 384 };
  const strip = (): { onIndexChange: (index: number) => void } => jest.requireMock('../../../src/components/map/MapCarousel').__strip;
  const heightOnScreen = (pin: { lat: number; lng: number }, [lng, lat]: number[], zoom: number, turn = 0) => {
    const { toScreen } = jest.requireActual('../../../src/features/map/render/collision') as typeof import('../../../src/features/map/render/collision');
    const at = toScreen(pin.lat, pin.lng, { center: { lat, lng }, zoom, width: 0, height: 0 }), t = (turn * Math.PI) / 180;
    return height / 2 - at.x * Math.sin(t) + at.y * Math.cos(t);
  };
  const FAR = { lat: 14.9, lng: 121.3 };
  const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });

  it.each([0, 90, 200])('not behind the buttons that come up when its card is swiped to, on a map turned by %s degrees', async (turn) => {
    await open();
    await act(async () => { mockMap.settled!({ nativeEvent: { center: [120.99, 14.62], zoom: 13, bearing: turn, userInteraction: true } }); });
    mockCamera.easeTo.mockClear();
    await act(async () => { strip().onIndexChange(1); });
    expect(mockCamera.easeTo).toHaveBeenCalledTimes(1);
    const [{ center, zoom }] = mockCamera.easeTo.mock.calls[0];
    const y = heightOnScreen(FAR, center, zoom, turn);
    expect(y).toBeGreaterThan(free.top);
    expect(y).toBeLessThan(free.bottom - 24);
  });

  it('a pin that is tapped where the buttons will be is brought up, at the same zoom', async () => {
    await open();
    await settle(14.93, 121.3, true); // the pin is well below the middle
    expect(heightOnScreen(FAR, [121.3, 14.93], 13)).toBeGreaterThan(free.bottom);
    mockCamera.easeTo.mockClear();
    await press('Event: far');
    expect(mockCamera.easeTo).toHaveBeenCalledTimes(1);
    const [{ center, zoom }] = mockCamera.easeTo.mock.calls[0];
    expect(zoom).toBeUndefined();
    expect(heightOnScreen(FAR, center, 13)).toBeLessThan(free.bottom - 24);
  });

  it('and one that is in the free part does not move the map', async () => {
    await open();
    await settle(14.8965, 121.3, true);
    const y = heightOnScreen(FAR, [121.3, 14.8965], 13);
    expect(y > free.top && y < free.bottom - 24).toBe(true);
    mockCamera.easeTo.mockClear();
    await press('Event: far');
    expect(mockCamera.easeTo).not.toHaveBeenCalled();
  });
});
