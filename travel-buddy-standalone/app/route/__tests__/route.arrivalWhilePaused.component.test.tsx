/**
 * A started route marks a stop by itself when the person is near it, and the crew sees that. While sharing is paused it
 * does not: the screen says why, and Arrived still marks it. The real screen, over a route and a position made up here.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import ActiveRouteScreen from '../[id].tsx';
import { getMyLocationPrivacy } from '../../../src/services/map.ts';

const mockArrived = jest.fn(async (_stop: string) => {});
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ id: 'route-1' }), useRouter: () => ({ push: jest.fn(), back: jest.fn() }), Stack: { Screen: () => null },
}));
jest.mock('../../../src/hooks/useRoutePlan', () => {
  const stop = { id: 'stop-1', title: 'IT Park', checkpointStatus: 'pending', sourceType: 'custom', structuredLocation: { lat: 10.33, lng: 123.9 } };
  const plan = { plan: { id: 'route-1', title: 'Cebu', status: 'draft', tripId: 'trip-1', ownerUserId: 'alice', startLocation: null, endLocation: null }, stops: [stop], legs: [] };
  return {
    ...jest.requireActual('../../../src/hooks/useRoutePlan'),
    useRoutePlan: () => ({
      plan, loading: false, error: null, refreshFailed: false, markArrived: mockArrived, skipStop: jest.fn(), completedCount: 0, totalCount: 1,
      progressFraction: 0, nextStop: stop, memberProgress: null, refreshMembers: jest.fn(),
    }),
  };
});
jest.mock('../../../src/services/routePlan', () => ({ ...jest.requireActual('../../../src/services/routePlan'), acceptRoutePlan: jest.fn(async () => ({})) }));
jest.mock('../../../src/services/map.ts', () => ({ ...jest.requireActual('../../../src/services/map.ts'), getMyLocationPrivacy: jest.fn() }));
jest.mock('../../../src/context/LocationContext', () => ({
  ...jest.requireActual('../../../src/context/LocationContext'),
  useLocationContext: () => ({ locationState: { permissionStatus: 'granted' }, requestLocation: async () => {}, resolvedLocation: { coords: { lat: 10.33, lng: 123.9 } } }),
}));
jest.mock('../../../src/context/SessionContext', () => ({ ...jest.requireActual('../../../src/context/SessionContext'), useSession: () => ({ userId: 'alice', isAuthed: true, configured: true }) }));
// NOTE: intentional stubs. The maps are native, and the Safe Return form reads the API by itself.
jest.mock('../../../src/components/RouteMinimapView', () => ({ RouteMinimapView: () => null }));
// NOTE: intentional stub, as above.
jest.mock('../../../src/components/RouteFullMapModal', () => ({ RouteFullMapModal: () => null }));
// NOTE: intentional stub, as above.
jest.mock('../../../src/components/safeReturn/SafeReturnSetupSheet', () => ({ SafeReturnSetupSheet: () => null }));
// NOTE: intentionally exhaustive. Native inset hooks are not there in jest; these are all that the screen uses.
jest.mock('../../../src/hooks/useBottomInset', () => ({ useStickyBarInset: () => ({ inset: 0, onBarLayout: () => {} }), useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0 }));

const HELD = /^Not marked by itself: your location sharing is paused or off, or could not be checked\./;
const settings = getMyLocationPrivacy as jest.Mock;
beforeEach(() => { mockArrived.mockClear(); });
afterEach(() => cleanup());
const startRoute = async () => { await render(<ActiveRouteScreen />); await act(async () => { fireEvent.press(screen.getByText(/Start route/i)); }); };

it('paused: the stop is not marked by itself, the screen says why, and Arrived marks it', async () => {
  settings.mockResolvedValue({ locationMode: 'nearby', sharingPaused: true });
  await startRoute();
  expect(mockArrived).not.toHaveBeenCalled();
  expect(screen.getByText(HELD)).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByText('Arrived')); });
  expect(mockArrived.mock.calls).toEqual([['stop-1']]);
});

it('not paused: it is marked by itself as before', async () => {
  settings.mockResolvedValue({ locationMode: 'nearby', sharingPaused: false });
  await startRoute();
  expect(mockArrived.mock.calls).toEqual([['stop-1']]);
  expect(screen.queryByText(HELD)).toBeNull();
});
