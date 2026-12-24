/**
 * DiscoveryMapView — the three taps that move the camera really move it.
 *
 * ## The defect
 *
 * "Center map on my location", the count of an entity cluster and the count of
 * a traveler cluster all called `setCamera({ centerCoordinate, zoomLevel,
 * animationDuration })`. That was the camera of an older map SDK. The installed
 * one (v11) has `easeTo({ center, zoom, duration })` and no `setCamera`, so each
 * of the three taps threw instead of moving the map.
 *
 * Two nets let it through. The camera ref was typed `any`, so the call compiled.
 * And every stand-in for the SDK's `Camera` threw its ref away, so no test had a
 * camera to call, and no test pressed any of the three.
 *
 * ## Why the camera here is the SDK's own
 *
 * A stand-in written by hand offers whatever its author believes the SDK offers,
 * which is the belief that was wrong. So `Camera` below is the component of the
 * INSTALLED package, and only what lies under it is replaced: the native view
 * and the native module that receives the order. A method the package does not
 * have is therefore missing here as well, and an option it does not know arrives
 * under the wrong name. What is asserted is the order that reaches the phone's
 * side, not that some function of ours was called.
 *
 * Run: npx jest src/components/discovery/__tests__/DiscoveryMapView.cameraMoves.component.test.tsx
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

// ── Module mocks (declared before any import that pulls the real module) ──────

/** The number the phone knows this camera by. */
const mockCameraHandle = 7;
/** Every order the native side received, with the camera it was meant for. */
const mockOrders: { camera: number; stop: Record<string, unknown> }[] = [];

// NOTE: intentionally exhaustive — the real file asks for a native module that
// jest does not have. setStop is the one method the SDK's Camera calls on it.
jest.mock('../../../../node_modules/@maplibre/maplibre-react-native/lib/commonjs/components/camera/NativeCameraModule', () => ({
  __esModule: true,
  default: {
    setStop: async (camera: number, stop: Record<string, unknown>) => {
      mockOrders.push({ camera, stop });
    },
  },
}));

jest.mock('../../../../node_modules/@maplibre/maplibre-react-native/lib/commonjs/components/camera/CameraNativeComponent', () => {
  const { View } = jest.requireActual('react-native');
  return { __esModule: true, default: View };
});

// `Camera` is the installed SDK's. `Map` and `Marker` only have to draw what is
// inside them; `Map` also hands out its region handler, so a pinch can be told.
jest.mock('@maplibre/maplibre-react-native', () => {
  const { View } = jest.requireActual('react-native');
  const { Camera } = jest.requireActual(
    '../../../../node_modules/@maplibre/maplibre-react-native/lib/commonjs/components/camera/Camera',
  );
  const holder: { onRegionDidChange?: (e: unknown) => void } = {};
  const Map = (props: { children?: React.ReactNode } & typeof holder) => {
    holder.onRegionDidChange = props.onRegionDidChange;
    return <View testID="map-container">{props.children}</View>;
  };
  const Marker = ({ children }: { children?: React.ReactNode }) => <View>{children}</View>;
  return { Map, Camera, Marker, UserLocation: () => null, __holder: holder };
});

let mockTravelers: MapTraveler[] = [];
// NOTE: intentionally exhaustive — the real hook asks the server for travelers.
jest.mock('../../../hooks/useMapTravelers', () => ({
  useMapTravelers: () => ({ travelers: mockTravelers, loading: false }),
}));

// NOTE: intentionally exhaustive — the card is not opened here, and the real one
// pulls the messaging services in.
jest.mock('../TravelerPreviewCard', () => ({
  TravelerPreviewCard: () => null,
}));

// ── Import under test (after mocks) ──────────────────────────────────────────

import type { CameraRef } from '@maplibre/maplibre-react-native';
import { DiscoveryMapView, type DiscoveryMapViewProps } from '../DiscoveryMapView';
import type { MapEntity } from '../../../types/mapTypes.ts';
import type { MapTraveler } from '../../../services/mapTravelers.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

const noop = () => {};

/** The city the map opens on, and where the person is: apart, so neither can pass for the other. */
const CITY = { lat: 14.49, lng: 120.99 };
const ME = { lat: 14.25, lng: 120.5 };

function renderMap(props: Partial<DiscoveryMapViewProps> = {}) {
  return render(
    <DiscoveryMapView
      places={[]}
      onSelectPlace={noop}
      fallbackLat={CITY.lat}
      fallbackLng={CITY.lng}
      fallbackZoom={11}
      {...props}
    />,
  );
}

/** Three gems close enough for one bubble. Their middle is 14.493 / 120.985: not a gem, and not the city's middle. */
const GEMS: MapEntity[] = [
  { lat: 14.492, lng: 120.984 },
  { lat: 14.492, lng: 120.987 },
  { lat: 14.495, lng: 120.984 },
].map((at, i) => ({ id: `gem-${i}`, type: 'gems', ...at, payload: {} as never }));

function traveler(id: string, lat: number, lng: number): MapTraveler {
  return {
    id, lat, lng, handle: id, displayName: id, avatarUrl: null, verified: false, openToMeet: true,
    city: null, country: null, freshness: 'live', precision: 'area',
  };
}

/** The person has pinched the map: it now rests at another zoom than it opened with. */
async function pinchTo(zoom: number) {
  const { __holder } = jest.requireMock('@maplibre/maplibre-react-native') as {
    __holder: { onRegionDidChange: (e: unknown) => void };
  };
  await act(async () => {
    __holder.onRegionDidChange({ nativeEvent: { zoom, center: [CITY.lng, CITY.lat], userInteraction: true } });
  });
}

/** The one order the phone got. Fails on none and on more than one. */
function onlyOrder() {
  expect(mockOrders).toHaveLength(1);
  expect(mockOrders[0].camera).toBe(mockCameraHandle);
  return mockOrders[0].stop;
}

beforeEach(() => {
  mockOrders.length = 0;
  mockTravelers = [];
  // The test renderer gives out no native numbers. A camera that is not mounted
  // still has none, and the SDK still refuses to move it.
  // A getter in react-native, not a method, hence `unknown` and 'get'.
  const rn: { findNodeHandle: unknown } = jest.requireActual('react-native');
  jest.spyOn(rn, 'findNodeHandle', 'get').mockReturnValue((view: unknown) => (view ? mockCameraHandle : null));
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('DiscoveryMapView — taps that move the camera', () => {
  it('moves nothing by itself', async () => {
    mockTravelers = [traveler('a', 14.486, 120.992), traveler('b', 14.488, 120.996)];
    await renderMap({ userLat: ME.lat, userLng: ME.lng, entities: GEMS, enabledEntityLayers: ['gems'], onSelectEntity: noop });
    await pinchTo(13);

    expect(mockOrders).toEqual([]);
  });

  it('centers on the person, close enough to see the streets', async () => {
    await renderMap({ userLat: ME.lat, userLng: ME.lng });

    await fireEvent.press(screen.getByLabelText('Center map on my location'));

    expect(onlyOrder()).toEqual({ center: [ME.lng, ME.lat], zoom: 14, duration: 600, easing: 'ease' });
  });

  it('centers on the person through the camera ref of the full-screen map too', async () => {
    const externalCameraRef = React.createRef<CameraRef>();
    await renderMap({ userLat: ME.lat, userLng: ME.lng, externalCameraRef });

    await fireEvent.press(screen.getByLabelText('Center map on my location'));

    expect(externalCameraRef.current).not.toBeNull();
    expect(onlyOrder()).toEqual({ center: [ME.lng, ME.lat], zoom: 14, duration: 600, easing: 'ease' });
  });

  it('zooms in on the middle of an entity cluster', async () => {
    await renderMap({ entities: GEMS, enabledEntityLayers: ['gems'], onSelectEntity: noop });

    await fireEvent.press(screen.getByText('3'));

    const { center, zoom, ...rest } = onlyOrder();
    expect(center).toEqual([expect.closeTo(120.985, 6), expect.closeTo(14.493, 6)]);
    expect(zoom).toBeCloseTo(12.8, 6);
    expect(rest).toEqual({ duration: 450, easing: 'ease' });
  });

  it('starts an entity cluster from the zoom the map rests at, and stops at 17', async () => {
    const together = GEMS.map((gem) => ({ ...gem, ...CITY }));
    await renderMap({ entities: together, enabledEntityLayers: ['gems'], onSelectEntity: noop });
    await pinchTo(16);

    await fireEvent.press(screen.getByText('3'));

    expect(onlyOrder()).toEqual({ center: [CITY.lng, CITY.lat], zoom: 17, duration: 450, easing: 'ease' });
  });

  it('zooms in on the middle of a traveler cluster', async () => {
    mockTravelers = [traveler('a', 14.486, 120.992), traveler('b', 14.488, 120.996)];
    await renderMap();

    await fireEvent.press(screen.getByText('2'));

    const { center, zoom, ...rest } = onlyOrder();
    expect(center).toEqual([expect.closeTo(120.994, 6), expect.closeTo(14.487, 6)]);
    expect(zoom).toBeCloseTo(12.8, 6);
    expect(rest).toEqual({ duration: 450, easing: 'ease' });
  });

  it('starts a traveler cluster from the zoom the map rests at', async () => {
    mockTravelers = [traveler('a', 14.486, 120.992), traveler('b', 14.486, 120.992)];
    await renderMap();
    await pinchTo(13);

    await fireEvent.press(screen.getByText('2'));

    const { center, zoom, ...rest } = onlyOrder();
    expect(center).toEqual([120.992, 14.486]);
    expect(zoom).toBeCloseTo(14.8, 6);
    expect(rest).toEqual({ duration: 450, easing: 'ease' });
  });
});
