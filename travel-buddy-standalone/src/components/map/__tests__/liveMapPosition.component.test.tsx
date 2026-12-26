/**
 * Live GPS on the full-screen map: the dot goes with the person, an arrow shows the way they move, and
 * after "centre on me" the map keeps to them until a hand or another move takes it elsewhere.
 *
 * The real store, top controls, map view, marker and GPS hook run together, as app/map/index.tsx puts
 * them together. Stand-ins: the native map, whose camera has the methods of the library's own type, and
 * the phone's GPS.
 *
 * Run: pnpm test:component  (matches --testPathPattern='\.component\.test\.')
 */
import React from 'react';
import { AppState, Platform } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { NavigationContext } from '@react-navigation/native';
import type { CameraRef } from '@maplibre/maplibre-react-native';

// ── Module mocks (declared before any import that pulls the real module) ──────

const mockCamera: { [K in keyof CameraRef]: jest.Mock } = {
  jumpTo: jest.fn(), easeTo: jest.fn(), flyTo: jest.fn(), fitBounds: jest.fn(), zoomTo: jest.fn(), setStop: jest.fn(),
};
type RegionHandler = (e: { nativeEvent: Record<string, unknown> }) => void;
const mockMap: { willChange?: RegionHandler; didChange?: RegionHandler; dot?: unknown } = {};

// NOTE: intentionally exhaustive — MapLibre's native modules are unavailable under jest. The only marker
// here is the person's own, so its coordinate is where the dot stands.
jest.mock('@maplibre/maplibre-react-native', () => {
  const RN = jest.requireActual('react-native');
  const R = jest.requireActual('react');
  const Map = (props: { children?: React.ReactNode; onRegionWillChange?: RegionHandler; onRegionDidChange?: RegionHandler }) => {
    mockMap.willChange = props.onRegionWillChange;
    mockMap.didChange = props.onRegionDidChange;
    return <RN.View>{props.children}</RN.View>;
  };
  const Camera = ({ ref }: { ref?: React.Ref<unknown> }) => {
    R.useImperativeHandle(ref, () => mockCamera, []);
    return null;
  };
  const Marker = (props: { lngLat: unknown; children?: React.ReactNode }) => {
    mockMap.dot = props.lngLat;
    return <RN.View>{props.children}</RN.View>;
  };
  return { Map, Camera, Marker };
});

const mockGps: {
  granted: boolean; starts?: Promise<void>; watch: jest.Mock; ask: jest.Mock; remove: jest.Mock;
  fail?: (reason: string) => void;
  send?: (fix: { coords: Record<string, number | null> }) => void;
} = { granted: true, watch: jest.fn(), ask: jest.fn(), remove: jest.fn() };
// NOTE: intentionally exhaustive — the phone's GPS. A call that is not here fails.
jest.mock('expo-location', () => ({
  Accuracy: { High: 4 },
  getForegroundPermissionsAsync: async () => ({ granted: mockGps.granted }),
  requestForegroundPermissionsAsync: () => mockGps.ask(),
  watchPositionAsync: async (options: unknown, send: typeof mockGps.send, fail: typeof mockGps.fail) => {
    mockGps.fail = fail;
    mockGps.watch(options);
    mockGps.send = send;
    await mockGps.starts;
    return { remove: mockGps.remove };
  },
}));

// NOTE: intentionally exhaustive — the real hook pulls Supabase, which is unavailable under jest.
jest.mock('../../../hooks/useMapTravelers', () => ({ useMapTravelers: () => ({ travelers: [], loading: false }) }));
// NOTE: intentionally exhaustive — TravelerPreviewCard is never opened here and is not safe under jest.
jest.mock('../../discovery/TravelerPreviewCard', () => ({ TravelerPreviewCard: () => null }));

// NOTE: intentional stub — the position is not asked for here: the screen has one, or may not ask.
jest.mock('../../../context/LocationContext', () => ({
  useLocationContext: () => ({ locationState: { permissionStatus: 'denied', source: 'none' } }),
}));

// ── Imports under test (after mocks) ─────────────────────────────────────────

import { MapStoreProvider } from '../../../stores/mapStore.tsx';
import { COURSE_LASTS_MS, RETRY_MS } from '../../../features/map/live/useMapLiveSource.ts';
import { DiscoveryMapView } from '../../discovery/DiscoveryMapView';
import { MapTopControls } from '../MapTopControls.tsx';
import { USER_POSITION_ARROW_TEST_ID, USER_POSITION_TEST_ID } from '../UserPositionMarker.tsx';

// ── Helpers ───────────────────────────────────────────────────────────────────

const START = { lat: 38.7, lng: -9.2 };
const cameraRef = React.createRef<CameraRef>();

type Focus = { focused: boolean; changed: (() => void)[] };
function MapScreen({ me = START, focus, pickingArea = false }: { me?: { lat: number; lng: number } | null; focus?: Focus; pickingArea?: boolean }) {
  const navigation = focus && {
    isFocused: () => focus.focused,
    addListener: (_: string, changed: () => void) => { focus.changed.push(changed); return () => {}; },
  };
  return (
    <NavigationContext.Provider value={navigation as never}>
      <MapStoreProvider>
        <DiscoveryMapView
          places={[]} onSelectPlace={() => {}} fallbackLat={38.72} fallbackLng={-9.14} fallbackZoom={12}
          userLat={me?.lat ?? null} userLng={me?.lng ?? null} externalCameraRef={cameraRef}
          onCameraUnsettled={pickingArea ? () => {} : undefined}
        />
        <MapTopControls cameraRef={cameraRef} userLat={me?.lat ?? null} userLng={me?.lng ?? null} fallbackLat={38.72} fallbackLng={-9.14} />
      </MapStoreProvider>
    </NavigationContext.Provider>
  );
}

const pass = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
const fix = (lat: number, lng: number, more: Record<string, number | null> = {}) =>
  act(async () => { mockGps.send!({ coords: { latitude: lat, longitude: lng, accuracy: 8, speed: 1.4, heading: 90, ...more } }); });
const moves = () => Object.entries(mockCamera).flatMap(([method, fn]) => fn.mock.calls.map((args) => [method, ...args]));
const clearMoves = () => { for (const fn of Object.values(mockCamera)) fn.mockClear(); };
const arrowTurn = () => screen.queryByTestId(USER_POSITION_ARROW_TEST_ID)?.props.style[1].transform[0].rotate;
const press = (label: string) => fireEvent.press(screen.getByLabelText(label));

let appState: ((s: string) => void)[] = [];
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  appState = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, cb: (s: string) => void) => {
    appState.push(cb);
    return { remove: () => {} };
  }) as never);
  clearMoves();
  mockMap.dot = undefined;
  Object.assign(mockGps, { granted: true, send: undefined, starts: undefined });
  for (const fn of [mockGps.watch, mockGps.ask, mockGps.remove]) fn.mockClear();
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('the dot and its arrow', () => {
  it('moves the dot with the person, longitude first', async () => {
    await render(<MapScreen />);
    expect(mockMap.dot).toEqual([START.lng, START.lat]);
    await fix(38.71, -9.19);
    expect(mockMap.dot).toEqual([-9.19, 38.71]);
  });

  it('points the arrow the way the person moves, also on a map that is turned', async () => {
    await render(<MapScreen />);
    expect(arrowTurn()).toBeUndefined();
    await fix(38.71, -9.19, { heading: 90 });
    expect(arrowTurn()).toBe('90deg');
    await act(async () => { mockMap.didChange!({ nativeEvent: { bearing: 30, zoom: 12, center: [-9.19, 38.71], userInteraction: false } }); });
    expect(arrowTurn()).toBe('60deg');
  });

  it('takes the arrow away when no new position says that the person still moves', async () => {
    await render(<MapScreen />);
    await fix(38.71, -9.19);
    await pass(COURSE_LASTS_MS - 1);
    expect(arrowTurn()).toBe('90deg');
    await pass(1);
    expect(arrowTurn()).toBeUndefined();
    expect(screen.getByTestId(USER_POSITION_TEST_ID)).toBeTruthy();
    expect(mockMap.dot).toEqual([-9.19, 38.71]);
  });

  it.each([['standing still', { speed: 0.1 }], ['no speed', { speed: null }], ['no direction on iOS', { heading: -1 }], ['no direction', { heading: null }]])(
    'draws no arrow with %s', async (_, coords) => {
      await render(<MapScreen />);
      await fix(38.71, -9.19, coords);
      expect(mockMap.dot).toEqual([-9.19, 38.71]);
      expect(arrowTurn()).toBeUndefined();
    });

  it('takes a direction of exactly 0 for north on iOS and for "not known" on Android', async () => {
    await render(<MapScreen />);
    await fix(38.71, -9.19, { heading: 0 });
    expect(arrowTurn()).toBe('0deg');
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    await fix(38.711, -9.189, { heading: 0 });
    os.restore();
    expect(arrowTurn()).toBeUndefined();
  });

  it('leaves the dot where it is for a position that is only a guess', async () => {
    await render(<MapScreen />);
    await fix(39.5, -8, { accuracy: 1500 });
    expect(mockMap.dot).toEqual([START.lng, START.lat]);
  });
});

describe('when GPS runs', () => {
  it('uses the permission that is there and opens no question or dialog', async () => {
    await render(<MapScreen />);
    expect(mockGps.watch).toHaveBeenCalledTimes(1);
    expect(mockGps.watch.mock.calls[0][0]).toMatchObject({ accuracy: 4, mayShowUserSettingsDialog: false });
    expect(mockGps.ask).not.toHaveBeenCalled();
  });

  it('stays off without permission, and for a screen that has no precise position', async () => {
    mockGps.granted = false;
    await render(<MapScreen />);
    mockGps.granted = true;
    await render(<MapScreen me={null} />);
    expect(mockGps.watch).not.toHaveBeenCalled();
    expect(mockGps.ask).not.toHaveBeenCalled();
  });

  it('stays off on a map that is not the full-screen one', async () => {
    await render(<DiscoveryMapView places={[]} onSelectPlace={() => {}} userLat={START.lat} userLng={START.lng} />);
    expect(mockMap.dot).toEqual([START.lng, START.lat]);
    expect(mockGps.watch).not.toHaveBeenCalled();
  });

  it('stops while another page covers the map, keeps the dot, and starts again', async () => {
    const focus: Focus = { focused: true, changed: [] };
    await render(<MapScreen focus={focus} />);
    await fix(38.71, -9.19);
    focus.focused = false;
    await act(async () => { focus.changed.forEach((f) => f()); });
    expect(mockGps.remove).toHaveBeenCalledTimes(1);
    expect(mockMap.dot).toEqual([-9.19, 38.71]);
    expect(arrowTurn()).toBeUndefined();
    focus.focused = true;
    await act(async () => { focus.changed.forEach((f) => f()); });
    expect(mockGps.watch).toHaveBeenCalledTimes(2);
  });

  it('stops when the app goes to the background and when the map closes', async () => {
    const view = await render(<MapScreen />);
    await act(async () => { appState.forEach((f) => f('background')); });
    expect(mockGps.remove).toHaveBeenCalledTimes(1);
    await act(async () => { appState.forEach((f) => f('active')); });
    expect(mockGps.watch).toHaveBeenCalledTimes(2);
    await view.unmount();
    expect(mockGps.remove).toHaveBeenCalledTimes(2);
  });

  it('starts again after a failure, as in a tunnel, and not once the map is closed', async () => {
    const view = await render(<MapScreen />);
    await fix(38.71, -9.19);
    await act(async () => { mockGps.fail!('no position'); });
    expect(mockMap.dot).toEqual([-9.19, 38.71]);
    await pass(RETRY_MS);
    expect(mockGps.watch).toHaveBeenCalledTimes(2);
    await fix(38.72, -9.18);
    expect(mockMap.dot).toEqual([-9.18, 38.72]);
    await act(async () => { mockGps.fail!('no position'); });
    await view.unmount();
    await pass(RETRY_MS);
    expect(mockGps.watch).toHaveBeenCalledTimes(2);
  });

  it('stops a GPS that only gets going after the map was closed', async () => {
    let started!: () => void;
    mockGps.starts = new Promise((done) => { started = done; });
    const view = await render(<MapScreen />);
    await view.unmount();
    expect(mockGps.remove).not.toHaveBeenCalled();
    await act(async () => { started(); });
    expect(mockGps.remove).toHaveBeenCalledTimes(1);
  });

  it('leaves no GPS running when one fails before it has begun', async () => {
    let started!: () => void;
    mockGps.starts = new Promise((done) => { started = done; });
    const view = await render(<MapScreen />);
    await act(async () => { mockGps.fail!('no position'); });
    await act(async () => { started(); });
    await pass(RETRY_MS);
    await view.unmount();
    expect(mockGps.watch).toHaveBeenCalledTimes(2);
    expect(mockGps.remove).toHaveBeenCalledTimes(2);
  });

  it('forgets the person when the screen may not use the position any more', async () => {
    const view = await render(<MapScreen />);
    await fix(38.71, -9.19);
    await view.rerender(<MapScreen me={null} />);
    expect(mockGps.remove).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId(USER_POSITION_TEST_ID)).toBeNull();
    await fix(38.72, -9.18); // a late answer of the old watch
    await view.rerender(<MapScreen />);
    expect(mockMap.dot).toEqual([START.lng, START.lat]);
  });
});

describe('the map keeps to the person', () => {
  it('not before anybody asked for it', async () => {
    await render(<MapScreen />);
    await fix(38.71, -9.19);
    expect(moves()).toEqual([]);
  });

  it.each(['Center map on my location', 'Recenter map'])('after "%s", which goes to where the person is now', async (label) => {
    await render(<MapScreen />);
    await fix(38.71, -9.19);
    await press(label);
    expect(moves()).toEqual([['easeTo', { center: [-9.19, 38.71], zoom: 14, duration: 600 }]]);
    clearMoves();
    await pass(599);
    await fix(38.712, -9.188); // while the map still travels: a step now would cut that move off
    expect(moves()).toEqual([]);
    await pass(1); // and somebody who then stands still sends no other position
    expect(moves()).toEqual([['easeTo', { center: [-9.188, 38.712], duration: 500 }]]);
    await pass(5000);
    expect(moves()).toHaveLength(1);
  });

  const followed = async (props: React.ComponentProps<typeof MapScreen> = {}) => {
    await render(<MapScreen {...props} />);
    await press('Recenter map');
    await pass(600);
    clearMoves();
  };

  it('until a hand moves the map', async () => {
    await followed();
    await act(async () => { mockMap.willChange!({ nativeEvent: { userInteraction: true } }); });
    await fix(38.71, -9.19);
    expect(moves()).toEqual([]);
  });

  it('through its own moves, which are no hand on the map', async () => {
    await followed();
    await act(async () => { mockMap.willChange!({ nativeEvent: { userInteraction: false } }); });
    await fix(38.71, -9.19);
    expect(moves()).toHaveLength(1);
  });

  it.each<[string, () => void]>([
    ['easeTo', () => cameraRef.current!.easeTo({ center: [2, 48], zoom: 11, duration: 700 })],
    ['flyTo', () => cameraRef.current!.flyTo({ center: [2, 48] })],
    ['jumpTo', () => cameraRef.current!.jumpTo({ center: [2, 48] })],
    ['fitBounds', () => cameraRef.current!.fitBounds([1, 47, 3, 49])],
    ['setStop', () => void cameraRef.current!.setStop({ center: [2, 48] })],
  ])('until the screen sends the map elsewhere with %s', async (method, go) => {
    await followed();
    await act(async () => { go(); });
    await pass(5000);
    await fix(38.71, -9.19);
    expect(moves().map(([name]) => name)).toEqual([method]);
  });

  it('through zooming and turning north, which it does not cut off', async () => {
    await followed();
    await act(async () => { cameraRef.current!.zoomTo(15, { duration: 250 }); });
    await fix(38.71, -9.19);
    expect(moves()).toEqual([['zoomTo', 15, { duration: 250 }]]);
    await pass(250);
    mockCamera.easeTo.mockClear();
    await act(async () => { void cameraRef.current!.setStop({ bearing: 0, duration: 300 }); });
    await pass(300);
    await fix(38.711, -9.189);
    expect(mockCamera.easeTo.mock.calls).toEqual([[{ center: [-9.189, 38.711], duration: 500 }]]);
  });

  it('not while an area is picked by the centre of the map', async () => {
    await followed({ pickingArea: true });
    await fix(38.71, -9.19);
    expect(moves()).toEqual([]);
  });
});
