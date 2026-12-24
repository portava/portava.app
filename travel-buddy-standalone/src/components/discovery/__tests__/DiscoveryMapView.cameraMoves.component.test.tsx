/**
 * DiscoveryMapView — the taps that move the camera reach a method the installed map library has.
 *
 * "Centre on me", a tap on a group of pins and a tap on a group of travelers all called
 * `setCamera({ centerCoordinate, zoomLevel, animationDuration })`. Version 11 of the library has no
 * such method, so each tap threw. The type check was silent because the ref was typed `any`, and the
 * component tests were silent because their stand-in for `Camera` never filled the ref and no test
 * pressed any of the three.
 *
 * The stand-in here fills the ref with exactly the methods of the library's own `CameraRef` type. The
 * type check of the tests refuses one that the library does not have, and one that is left out.
 *
 * Run: pnpm test:component  (matches --testPathPattern='\.component\.test\.')
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { CameraRef } from '@maplibre/maplibre-react-native';

// ── Module mocks (declared before any import that pulls the real module) ──────

const mockCamera: { [K in keyof CameraRef]: jest.Mock } = {
  jumpTo: jest.fn(),
  easeTo: jest.fn(),
  flyTo: jest.fn(),
  fitBounds: jest.fn(),
  zoomTo: jest.fn(),
  setStop: jest.fn(),
};
let mockRegionDidChange: ((e: unknown) => void) | undefined;

// NOTE: intentionally exhaustive — MapLibre's native modules are unavailable under jest. Marker keeps
// its children so that the real group bubbles stay in the tree and can be pressed.
jest.mock('@maplibre/maplibre-react-native', () => {
  const RN = jest.requireActual('react-native');
  const R = jest.requireActual('react');
  const Map = (props: { children?: React.ReactNode; onRegionDidChange?: (e: unknown) => void }) => {
    mockRegionDidChange = props.onRegionDidChange;
    return <RN.View testID="map-container">{props.children}</RN.View>;
  };
  const Camera = ({ ref }: { ref?: React.Ref<unknown> }) => {
    R.useImperativeHandle(ref, () => mockCamera, []);
    return <RN.View testID="map-camera" />;
  };
  const Marker = ({ children }: { children?: React.ReactNode }) => <RN.View testID="map-marker">{children}</RN.View>;
  return { Map, Camera, Marker };
});

// NOTE: intentionally exhaustive — the real hook pulls Supabase and geolocation native modules that
// are unavailable under jest.
let mockTravelers: MapTraveler[] = [];
jest.mock('../../../hooks/useMapTravelers', () => ({
  useMapTravelers: () => ({ travelers: mockTravelers, loading: false }),
}));

// NOTE: intentionally exhaustive — TravelerPreviewCard imports native components that are not safe
// under jest, and no test here opens it.
jest.mock('../TravelerPreviewCard', () => ({ TravelerPreviewCard: () => null }));

// ── Import under test (after mocks) ──────────────────────────────────────────

import { DiscoveryMapView } from '../DiscoveryMapView';
import { MapStoreProvider, useMapStore } from '../../../stores/mapStore.tsx';
import type { MapEntity } from '../../../types/mapTypes.ts';
import type { MapTraveler } from '../../../services/mapTravelers.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

const noop = () => {};

/** Lisbon, where the map opens. The person and the groups stand elsewhere, so no centre can pass by accident. */
const OPENS_AT = { fallbackLat: 38.72, fallbackLng: -9.14, fallbackZoom: 12 };
const ME = { userLat: 38.7, userLng: -9.2 };
const GROUP = { lat: 38.75, lng: -9.1 };

const events: MapEntity[] = ['e1', 'e2', 'e3', 'e4'].map((id) => ({ id, type: 'events', ...GROUP, payload: {} as never }));

const traveler = (id: string): MapTraveler => ({
  id, handle: id, displayName: id, avatarUrl: null, verified: false, openToMeet: false, city: null,
  country: null, freshness: 'live', precision: 'city', ...GROUP,
});

type Props = Partial<React.ComponentProps<typeof DiscoveryMapView>>;
const renderMap = (props: Props = {}) =>
  render(<DiscoveryMapView places={[]} onSelectPlace={noop} {...OPENS_AT} {...props} />);

const withEvents: Props = { entities: events, enabledEntityLayers: ['events'], onSelectEntity: noop };

/** The map reports that it came to rest at another zoom, as after a pinch. */
const settleAt = (zoom: number) =>
  act(async () => { mockRegionDidChange!({ nativeEvent: { zoom, center: [GROUP.lng, GROUP.lat] } }); });

/** The one move that the camera was told to make. Any second call, of any method, fails. */
function onlyMove() {
  const calls = Object.entries(mockCamera).flatMap(([method, fn]) => fn.mock.calls.map((args) => [method, ...args]));
  expect(calls).toHaveLength(1);
  return calls[0];
}

beforeEach(() => {
  mockTravelers = [];
  mockRegionDidChange = undefined;
  for (const fn of Object.values(mockCamera)) fn.mockClear();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('DiscoveryMapView — centre on me', () => {
  it('moves the camera to the person, longitude first', async () => {
    await renderMap(ME);
    await fireEvent.press(screen.getByTestId('discovery-map-recenter'));

    expect(onlyMove()).toEqual(['easeTo', { center: [ME.userLng, ME.userLat], zoom: 14, duration: 600 }]);
  });

  it('moves the camera of a parent screen that hands in its own ref', async () => {
    const externalCameraRef = React.createRef<CameraRef>();
    await renderMap({ ...ME, externalCameraRef });
    expect(externalCameraRef.current).toBe(mockCamera);
    await fireEvent.press(screen.getByTestId('discovery-map-recenter'));

    expect(onlyMove()).toEqual(['easeTo', { center: [ME.userLng, ME.userLat], zoom: 14, duration: 600 }]);
  });

  it('tells the full-screen map after a pan that the camera is on the person again', async () => {
    // Only the camera moved before: the map's own state stayed on "the person looks around".
    let store!: ReturnType<typeof useMapStore>;
    const Probe = () => { store = useMapStore(); return null; };
    await render(
      <MapStoreProvider>
        <Probe />
        <DiscoveryMapView places={[]} onSelectPlace={noop} {...OPENS_AT} {...ME} />
      </MapStoreProvider>,
    );
    await act(async () => { store.dispatchMapEvent({ type: 'USER_PANNED' }); });
    expect(store.machine.camera).toBe('FREE_EXPLORE');
    await fireEvent.press(screen.getByTestId('discovery-map-recenter'));

    expect(store.machine.camera).toBe('FOLLOW_USER');
    expect(onlyMove()).toEqual(['easeTo', { center: [ME.userLng, ME.userLat], zoom: 14, duration: 600 }]);
  });
});

describe('DiscoveryMapView — a tap on a group of pins', () => {
  it('moves the camera to the group and closer in', async () => {
    await renderMap(withEvents);
    await fireEvent.press(screen.getByText('4'));

    expect(onlyMove()).toEqual(['easeTo', {
      center: [expect.closeTo(GROUP.lng, 6), expect.closeTo(GROUP.lat, 6)],
      zoom: expect.closeTo(OPENS_AT.fallbackZoom + 1.8, 6),
      duration: 450,
    }]);
  });

  it('counts from the zoom the map is at now, and stops at 17', async () => {
    await renderMap(withEvents);
    await settleAt(16.5);
    await fireEvent.press(screen.getByText('4'));

    expect(onlyMove()).toEqual(['easeTo', expect.objectContaining({ zoom: 17 })]);
  });
});

describe('DiscoveryMapView — a tap on a group of travelers', () => {
  beforeEach(() => { mockTravelers = ['t1', 't2', 't3', 't4', 't5'].map(traveler); });

  it('moves the camera to the group and closer in', async () => {
    await renderMap();
    await fireEvent.press(screen.getByText('5'));

    expect(onlyMove()).toEqual(['easeTo', {
      center: [expect.closeTo(GROUP.lng, 6), expect.closeTo(GROUP.lat, 6)],
      zoom: expect.closeTo(OPENS_AT.fallbackZoom + 1.8, 6),
      duration: 450,
    }]);
  });

  it('counts from the zoom the map is at now', async () => {
    await renderMap();
    await settleAt(9);
    await fireEvent.press(screen.getByText('5'));

    expect(onlyMove()).toEqual(['easeTo', expect.objectContaining({ zoom: expect.closeTo(10.8, 6) })]);
  });
});
