import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import HostTripsScreen from '../host-trips';
import { loadHostTrips, requestHostTrip, shareHostTrip, type HostTrip } from '../../../src/features/rent-a-buddy/trips/hostTrips';
import { cancelJoinRequest } from '../../../src/features/trips/joinRequests/tripJoinRequests';
import { getDashboardPackages } from '../../../src/services/rentABuddy';

let mockBuddy: string | undefined;
// NOTE: The route parameters and focus lifecycle are controlled by each scenario.
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({ buddyId: mockBuddy }),
  useFocusEffect: (effect: React.EffectCallback) => require('react').useEffect(effect, [effect]),
}));
// NOTE: Use one signed-in test viewer without starting device authentication.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'viewer' }) }));
// NOTE: These action tests do not mount native safe-area providers.
jest.mock('../../../src/hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: Header navigation is outside the trip actions under test.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
jest.mock('../../../src/features/rent-a-buddy/trips/hostTrips', () => ({
  ...jest.requireActual('../../../src/features/rent-a-buddy/trips/hostTrips'),
  loadHostTrips: jest.fn(), requestHostTrip: jest.fn(), shareHostTrip: jest.fn(),
}));
// NOTE: Simulate the server response when a traveler withdraws a request.
jest.mock('../../../src/features/trips/joinRequests/tripJoinRequests', () => ({ cancelJoinRequest: jest.fn() }));
// NOTE: Provide specific published and unpublished packages without starting a network request.
jest.mock('../../../src/services/rentABuddy', () => ({ getDashboardPackages: jest.fn() }));

const base: HostTrip = { tripId: 't1', title: 'Market walk', period: 'upcoming', shareMode: 'shared', city: 'Lisbon', country: null, startDate: null, endDate: null };
const read = (trips: HostTrip[], nextCursor: string | null = null) => ({ state: 'ok' as const, data: { trips, nextCursor } });
beforeEach(() => { mockBuddy = undefined; jest.resetAllMocks(); });

it('keeps private trips off the profile and sends the owner to trip privacy for changes', async () => {
  jest.mocked(loadHostTrips).mockResolvedValue(read([{ ...base, visibility: 'private', shareMode: 'private' }]));
  await render(<HostTripsScreen />);
  expect(await screen.findByText('Private trip · Off host profile')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Requests open' })).toBeNull();
  await fireEvent.press(screen.getByText('Edit trip & privacy'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/trip/edit', params: { id: 't1' } });
});

it('only offers an approved active package and lets the host link it to the trip', async () => {
  jest.mocked(loadHostTrips).mockResolvedValue(read([{ ...base, visibility: 'public', showOnProfile: true, allowJoinRequests: true }]));
  jest.mocked(getDashboardPackages).mockResolvedValue({ ok: true, data: { packages: [
    { id: 'yes', title: 'Food tour', priceUsd: 40, isActive: true, adminReviewStatus: 'approved' },
    { id: 'no', title: 'Draft tour', priceUsd: 10, isActive: true, adminReviewStatus: 'pending' },
  ] as any } });
  jest.mocked(shareHostTrip).mockResolvedValue({ state: 'done', status: 200, data: {} });
  await render(<HostTripsScreen />);
  await fireEvent.press(await screen.findByText('Link a paid package'));
  await fireEvent.press(await screen.findByText('Food tour · $40'));
  expect(screen.queryByText('Draft tour · $10')).toBeNull();
  await waitFor(() => expect(shareHostTrip).toHaveBeenCalledWith('t1', 'shared', 'yes'));
});

it('keeps guest join requests and paid checkout separate, and allows a pending request to be withdrawn', async () => {
  mockBuddy = 'host-77';
  const joinable: HostTrip = { ...base, shareMode: 'request_to_join', packageId: 'pkg' };
  jest.mocked(loadHostTrips).mockResolvedValueOnce(read([joinable]))
    .mockResolvedValueOnce(read([{ ...joinable, requestStatus: 'pending', requestId: 'r1' }])).mockResolvedValue(read([joinable]));
  jest.mocked(requestHostTrip).mockResolvedValue({ state: 'done', status: 201, data: {} });
  jest.mocked(cancelJoinRequest).mockResolvedValue({ state: 'done', status: 200, data: {} });
  await render(<HostTripsScreen />);
  await fireEvent.press(await screen.findByText('Request to join'));
  expect(await screen.findByText('Awaiting the host’s decision.')).toBeTruthy();
  expect(requestHostTrip).toHaveBeenCalledWith('host-77', 't1');
  expect(router.push).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Withdraw request'));
  await waitFor(() => expect(cancelJoinRequest).toHaveBeenCalledWith('t1', 'r1'));
  await fireEvent.press(await screen.findByText('Book the host’s package'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/checkout', params: { buddyId: 'host-77', packageId: 'pkg' } });
});

it('loads subsequent pages even when the first page contains no visible trip, and keeps past trips read-only', async () => {
  mockBuddy = 'host';
  jest.mocked(loadHostTrips).mockResolvedValueOnce(read([], 'cursor'))
    .mockResolvedValueOnce(read([{ ...base, period: 'past', shareMode: 'shared' }]));
  await render(<HostTripsScreen />);
  await fireEvent.press(await screen.findByText('Load more trips'));
  expect(await screen.findByText('Previous trips')).toBeTruthy();
  expect(loadHostTrips).toHaveBeenCalledWith('host', 'cursor');
  expect(screen.queryByText('Request to join')).toBeNull();
});
