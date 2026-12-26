/** A post that waits until its place is left: the server must hear of it, also when its first answer is an error. */
import { AppState } from 'react-native';
import { GeofencingEventType, type LocationRegion } from 'expo-location';
import { defineTask } from 'expo-task-manager';
import { act, renderHook } from '@testing-library/react-native';
import { useGeofenceMonitor } from '../useGeofenceMonitor.ts';

const mockPending = jest.fn(), mockExit = jest.fn(), mockRegions = jest.fn();
let mockBackground = 'denied';
const AT_THE_PLACE = 16.05, A_KILOMETRE_AWAY = 16.06;
let mockLatitude = A_KILOMETRE_AWAY;
jest.mock('../../services/posts.ts', () => ({ ...jest.requireActual('../../services/posts.ts'), getPendingPosts: () => mockPending(), exitGeofence: (given: unknown) => mockExit(given) }));
// NOTE: the file of the background task hands it to the phone as soon as it is loaded. Here it is kept, so that a case can be the phone.
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
// The person allowed the location only while the app is used, and is about a kilometre away from the place by now, unless a case says otherwise.
jest.mock('expo-location', () => ({
  ...jest.requireActual('expo-location'),
  Accuracy: { Balanced: 3 },
  requestBackgroundPermissionsAsync: async () => ({ status: mockBackground }),
  startGeofencingAsync: (_task: string, regions: unknown[]) => { mockRegions(regions); return Promise.resolve(); },
  getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getCurrentPositionAsync: async () => ({ coords: { latitude: mockLatitude, longitude: 108.22 } }),
  hasStartedGeofencingAsync: async () => false,
}));

const waiting = (id: string) => ({ id, postStatus: 'pending_location_exit', locationLat: AT_THE_PLACE, locationLng: 108.22, geofenceRadiusMeters: 200 });
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const UNTIL_THE_NEXT_LIST = 5 * 60_000;
const backgroundTask = jest.mocked(defineTask).mock.calls[0]![1];

/** The server with one post: its list says how the post is, and a report lets it go only while it waits for its place to be left. */
function serverWith(id: string) {
  const post = { state: 'pending_location_exit' };
  mockPending.mockImplementation(async () => ({ ok: true, data: post.state.startsWith('pending_') ? [{ ...waiting(id), postStatus: post.state }] : [] }));
  mockExit.mockImplementation(async () => {
    if (post.state !== 'pending_location_exit') return { ok: false, data: null, errorKind: 'invalid_payload' };
    post.state = 'pending_delay';
    return { ok: true, data: { eligibleAt: null } };
  });
  return post;
}

beforeEach(() => { jest.useFakeTimers(); mockPending.mockReset(); mockExit.mockReset(); mockRegions.mockReset(); (AppState as { currentState: string }).currentState = 'active'; });
afterEach(() => { mockBackground = 'denied'; mockLatitude = A_KILOMETRE_AWAY; jest.useRealTimers(); });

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

it.each(['forbidden', 'not_found', 'invalid_payload'])('after "%s" asks only when a new list says that the post waits, not every half minute', async (errorKind) => {
  mockPending.mockResolvedValue({ ok: true, data: [waiting(`after-${errorKind}`)] });
  mockExit.mockResolvedValue({ ok: false, data: null, errorKind });
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(150_000);
  expect(mockExit).toHaveBeenCalledTimes(1);
  mockPending.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' }); // a list that cannot be read says nothing
  await pass(UNTIL_THE_NEXT_LIST);
  expect(mockExit).toHaveBeenCalledTimes(1);
  await pass(4 * UNTIL_THE_NEXT_LIST);
  expect(mockExit).toHaveBeenCalledTimes(5);
  mockPending.mockResolvedValue({ ok: true, data: [] });
  await pass(12 * UNTIL_THE_NEXT_LIST);
  expect(mockExit).toHaveBeenCalledTimes(5);
  await unmount();
});

it.each([
  ['pending_safety_review', 'before the next list', 0], ['pending_safety_review', 'after a list without it', 1],
  ['private', 'before the next list', 0], ['private', 'after a list without it', 1],
])('a post that was "%s" when its author left goes out once it is approved, %s', async (review, _when, listsMeanwhile) => {
  mockLatitude = AT_THE_PLACE;
  const post = serverWith(`${review}-${listsMeanwhile}`);
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(0);
  expect(mockExit).not.toHaveBeenCalled();
  post.state = review; // a moderator looks at it, and its author leaves
  mockLatitude = A_KILOMETRE_AWAY;
  await pass(60_000 + listsMeanwhile * UNTIL_THE_NEXT_LIST);
  expect(mockExit).toHaveBeenCalledTimes(1);
  expect(post.state).toBe(review);
  post.state = 'pending_location_exit'; // approved: it waits again
  await pass(UNTIL_THE_NEXT_LIST);
  expect(post.state).toBe('pending_delay');
  await pass(4 * UNTIL_THE_NEXT_LIST);
  expect(mockExit).toHaveBeenCalledTimes(2);
  await unmount();
});

it('a post that waits again goes on waiting while its author is back at the place', async () => {
  const post = serverWith('back-again');
  mockLatitude = AT_THE_PLACE;
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(0);
  post.state = 'pending_safety_review';
  mockLatitude = A_KILOMETRE_AWAY;
  await pass(30_000);
  expect(mockExit).toHaveBeenCalledTimes(1);
  mockLatitude = AT_THE_PLACE;
  post.state = 'pending_location_exit';
  await pass(3 * UNTIL_THE_NEXT_LIST);
  expect(post.state).toBe('pending_location_exit');
  mockLatitude = A_KILOMETRE_AWAY;
  await pass(30_000);
  expect(post.state).toBe('pending_delay');
  await unmount();
});

it('a list that was asked for before the server had answered does not make the phone report twice', async () => {
  let answer = (_: unknown) => {}, list = (_: unknown) => {};
  const old = { ok: true, data: [waiting('slow')] };
  mockPending.mockResolvedValueOnce(old).mockReturnValueOnce(new Promise((r) => { list = r; })).mockResolvedValue({ ok: true, data: [] });
  mockExit.mockReturnValue(new Promise((r) => { answer = r; }));
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(UNTIL_THE_NEXT_LIST);
  expect(mockPending).toHaveBeenCalledTimes(2);
  answer({ ok: true, data: { eligibleAt: null } });
  await pass(0);
  list(old);
  await pass(60_000);
  expect(mockExit).toHaveBeenCalledTimes(1);
  await unmount();
});

it('in the background, too, a post that waits again after its author has left goes out', async () => {
  // As the phone does it (expo-location, both systems): a new registration knows nothing yet of a place, and says at once when the phone is outside.
  let watched: LocationRegion[] = [];
  const left = () => { for (const region of watched) void backgroundTask({ data: { eventType: GeofencingEventType.Exit, region }, error: null, executionInfo: {} as never }); };
  mockRegions.mockImplementation((regions: LocationRegion[]) => { watched = regions; if (mockLatitude !== AT_THE_PLACE) left(); });
  mockBackground = 'granted';
  mockLatitude = AT_THE_PLACE;
  const post = serverWith('watched');
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(0);
  post.state = 'pending_safety_review';
  mockLatitude = A_KILOMETRE_AWAY;
  left();
  await pass(0);
  expect(mockExit).toHaveBeenCalledTimes(1);
  expect(post.state).toBe('pending_safety_review');
  post.state = 'pending_location_exit';
  await pass(UNTIL_THE_NEXT_LIST);
  expect(post.state).toBe('pending_delay');
  await unmount();
});

it.each([[20, 0], [21, 21]])('of %i posts the phone watches twenty in the background; with more, all are looked at while the app is open', async (count, reported) => {
  mockBackground = 'granted';
  mockPending.mockResolvedValue({ ok: true, data: Array.from({ length: count }, (_, i) => waiting(`many-${count}-${i}`)) });
  mockExit.mockResolvedValue({ ok: true, data: { eligibleAt: null } });
  const { unmount } = await renderHook(() => useGeofenceMonitor());
  await pass(0);
  expect(mockRegions.mock.lastCall![0]).toHaveLength(20);
  expect(mockExit).toHaveBeenCalledTimes(reported);
  await unmount();
});
