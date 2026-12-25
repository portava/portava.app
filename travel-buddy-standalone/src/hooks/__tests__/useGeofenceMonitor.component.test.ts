/** A post that waits until its place is left: the server must hear of it, also when its first answer is an error. */
import { AppState } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useGeofenceMonitor } from '../useGeofenceMonitor.ts';

const mockPending = jest.fn(), mockExit = jest.fn(), mockRegions = jest.fn();
let mockBackground = 'denied';
jest.mock('../../services/posts.ts', () => ({ ...jest.requireActual('../../services/posts.ts'), getPendingPosts: () => mockPending(), exitGeofence: (given: unknown) => mockExit(given) }));
// NOTE: the real file registers its background task with the phone as soon as it is loaded.
jest.mock('../../tasks/geofenceExitTask.ts', () => ({ GEOFENCE_EXIT_TASK: 'geofence-exit-task' }));
// The person allowed the location only while the app is used, and is about a kilometre away from the place by now.
jest.mock('expo-location', () => ({
  ...jest.requireActual('expo-location'),
  Accuracy: { Balanced: 3 },
  requestBackgroundPermissionsAsync: async () => ({ status: mockBackground }),
  startGeofencingAsync: (_task: string, regions: unknown[]) => { mockRegions(regions.length); return Promise.resolve(); },
  getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getCurrentPositionAsync: async () => ({ coords: { latitude: 16.06, longitude: 108.22 } }),
  hasStartedGeofencingAsync: async () => false,
}));

const waiting = (id: string) => ({ id, postStatus: 'pending_location_exit', locationLat: 16.05, locationLng: 108.22, geofenceRadiusMeters: 200 });
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

beforeEach(() => { jest.useFakeTimers(); mockExit.mockReset(); (AppState as { currentState: string }).currentState = 'active'; });
afterEach(() => { mockBackground = 'denied'; jest.useRealTimers(); });

it.each(['db_error', 'unauthenticated', 'network_unreachable'])('tells the server again half a minute after "%s", until it has been heard', async (errorKind) => {
  mockPending.mockResolvedValue({ ok: true, data: [waiting(`after-${errorKind}`)] });
  mockExit.mockResolvedValueOnce({ ok: false, data: null, errorKind }).mockResolvedValue({ ok: true, data: { eligibleAt: null } });
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(0);
  expect(mockExit).toHaveBeenCalledTimes(1);
  await pass(30_000);
  expect(mockExit).toHaveBeenCalledTimes(2);
  expect(mockExit).toHaveBeenLastCalledWith({ postId: `after-${errorKind}`, lat: 16.06, lng: 108.22 });
  await pass(120_000);
  expect(mockExit).toHaveBeenCalledTimes(2);
  await unmount();
});

it.each(['forbidden', 'not_found', 'invalid_payload'])('asks no more after "%s", which stays the answer', async (errorKind) => {
  mockPending.mockResolvedValue({ ok: true, data: [waiting(`after-${errorKind}`)] });
  mockExit.mockResolvedValue({ ok: false, data: null, errorKind });
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(150_000);
  expect(mockExit).toHaveBeenCalledTimes(1);
  await unmount();
});

it.each([[20, 0], [21, 21]])('of %i posts the phone watches twenty in the background; with more, all are looked at while the app is open', async (count, reported) => {
  mockBackground = 'granted';
  mockPending.mockResolvedValue({ ok: true, data: Array.from({ length: count }, (_, i) => waiting(`many-${count}-${i}`)) });
  mockExit.mockResolvedValue({ ok: true, data: { eligibleAt: null } });
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(0);
  expect(mockRegions).toHaveBeenLastCalledWith(20);
  expect(mockExit).toHaveBeenCalledTimes(reported);
  await unmount();
});
