/**
 * The open route screen, with the real useRoutePlan: a poll that fails for the
 * moment must not take away the route, Safe Return, End or an open Safe Return
 * setup. A definite answer still does.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockFetchPlan = jest.fn();
let mockMembers: { userId: string; displayName: string; isOwner: boolean }[] = [];
// NOTE: exhaustive by design — the network boundary of the screen and of the real hook.
jest.mock('../../src/services/routePlan', () => ({
  fetchRoutePlan: () => mockFetchPlan(),
  fetchRoutePlanMembers: async () => ({ members: mockMembers, totalStops: 0, arrivedCount: 0 }),
  patchRoutePlanStop: jest.fn(),
  requestRoundTripFare: jest.fn(),
  acceptRoutePlan: async (id: string) => ({ id, status: 'active' }),
  completeRoutePlan: async (id: string) => ({ id, status: 'completed' }),
  joinRoutePlan: async () => ({}),
  leaveRoutePlan: async () => ({}),
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: exhaustive by design — map rendering needs native GL modules.
jest.mock('../../src/components/RouteMinimapView', () => ({ RouteMinimapView: () => null }));
// NOTE: exhaustive by design — modal pulls in the full map stack.
jest.mock('../../src/components/RouteFullMapModal', () => ({ RouteFullMapModal: () => null }));
// NOTE: exhaustive by design — sheet pulls in the safe-return service chain.
let mockTimerProps: { visible:boolean; planEndsAt:string|null; onCheckingChange:(checking:boolean)=>void; onClose:()=>void };
jest.mock('../../src/components/safeReturn/SafeReturnSetupSheet', () => ({
  SafeReturnSetupSheet: (props:typeof mockTimerProps) => { mockTimerProps=props; return null; },
}));
// NOTE: exhaustive by design — network call unrelated to the acceptance boundary.
jest.mock('../../src/services/compass', () => ({ postCompassAsk: async () => ({}) }));
// NOTE: exhaustive by design — auth state is a precondition, not the subject.
jest.mock('../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'u1', isAuthed: true, loading: false, configured: true }),
}));
// NOTE: exhaustive by design — a real provider needs device geolocation.
jest.mock('../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: { permissionStatus: 'granted', place: { city: null } },
    resolvedLocation: { place: { city: null } },
    requestLocation: async () => {},
  }),
}));
// NOTE: exhaustive by design — scroll/inset hooks need a native host view.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => ({ onScroll: () => {} }),
  navBarProgress: { value: 0 },
}));
// NOTE: exhaustive by design — same reason.
jest.mock('../../src/hooks/useBottomInset', () => ({ useStickyBarInset: () => 0 }));

jest.mock('expo-router', () => {
  const React2 = require('react');
  const { View } = require('react-native');
  const Stack: any = ({ children }: any) => React2.createElement(View, null, children);
  Stack.Screen = () => null;
  return {
    Stack,
    useLocalSearchParams: () => ({ id: 'plan-1' }),
    useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
    router: { back: jest.fn(), push: jest.fn() },
  };
});

import RouteScreen from '../route/[id].tsx';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';

const STALE = 'Could not refresh. This is the last version that loaded.';
const route = { plan: { id: 'plan-1', title: 'Test Route', status: 'draft', ownerUserId: 'u1', tripId: null, isApproximated: true, compassExplanation: null },
  stops: [{ id: 's1', title: 'Stop One', sourceType: 'place', checkpointStatus: 'pending', orderIndex: 0 }], legs: [] };
const failure = (status: number, message: string) => Object.assign(new Error(message), { status });
const poll = () => act(async () => { await jest.advanceTimersByTimeAsync(10_000); });

async function onTheWay() {
  await render(<RouteScreen />);
  await act(async () => {});
  await fireEvent.press(screen.getByText('Start Route'));
  await act(async () => {});
  await fireEvent.press(screen.getByText('Safe Return'));
  expect(mockTimerProps.visible).toBe(true);
}

beforeEach(() => {
  jest.useFakeTimers();
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('u1');
  mockFetchPlan.mockReset().mockResolvedValue(route);
});
afterEach(() => { jest.useRealTimers(); });

it('one failed poll: the route, Safe Return, End and the open setup stay, and it says so', async () => {
  await onTheWay();
  const end = mockTimerProps.planEndsAt;
  expect(screen.queryByText(STALE)).toBeNull();
  mockFetchPlan.mockRejectedValueOnce(failure(503, 'Could not check your sign-in. Please try again.'));
  await poll();
  expect(screen.getByText('Stop One')).toBeTruthy();
  expect(screen.getByText('End')).toBeTruthy();
  expect(screen.getByLabelText('Safe Return')).toBeTruthy();
  expect(mockTimerProps).toMatchObject({ visible: true, planEndsAt: end });
  expect(screen.getByText(STALE)).toBeTruthy();
  await poll();
  expect(screen.queryByText(STALE)).toBeNull();
  expect(screen.getByText('End')).toBeTruthy();
});

it('the circle of a member who shows no name has the first letter of the handle, not "@"', async () => {
  mockMembers = [{ userId: 'u1', displayName: '@lab_ana', isOwner: true }];
  mockFetchPlan.mockResolvedValue({ ...route, plan: { ...route.plan, tripId: 'trip-1' } });
  try {
    await render(<RouteScreen />);
    await act(async () => {});
    await fireEvent.press(screen.getByText('1 trip member'));
    expect(screen.getByText('@lab_ana')).toBeTruthy();
    expect(screen.getByText('L')).toBeTruthy();
    expect(screen.queryByText('@')).toBeNull();
  } finally { mockMembers = []; }
});

it('a route that is gone, or no longer theirs to see, is taken away', async () => {
  await onTheWay();
  mockFetchPlan.mockRejectedValue(failure(403, 'Not a trip member'));
  await poll();
  expect(screen.getByText('Not a trip member')).toBeTruthy();
  expect(screen.queryByText('Stop One')).toBeNull();
  expect(screen.queryByText('End')).toBeNull();
});

it('another account starts afresh: no route, and nothing started or open carries over', async () => {
  await onTheWay();
  mockFetchPlan.mockReturnValueOnce(new Promise(() => {}));
  await act(async () => { setDiscoveryViewerFromSession('u2'); });
  expect(screen.queryByText('Stop One')).toBeNull();
  await poll();
  expect(screen.getByText('Start Route')).toBeTruthy();
  expect(mockTimerProps.visible).toBe(false);
});
