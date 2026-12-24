/** The booking page names the agreed meeting place and opens it in Maps. Without one it says so, and promises no map. */
import React from 'react';
import { Linking } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ id: 'bk-1' }),
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'), useSession: () => ({ userId: 't', isAuthed: true, configured: true, loading: false }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({ ...jest.requireActual('../../../src/services/rentABuddy'), getBooking: jest.fn() }));

import * as service from '../../../src/services/rentABuddy';
import Booking from '../booking/[id]';

const booking = {
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city_tour', notes: null,
  totalUsd: 60, cashBalanceUsd: 0, paymentMode: null, safetyStatus: 'normal', status: 'scheduled', cancelledAt: null, confirmedAt: '2099-01-02T00:00:00Z', completedAt: null, createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null, viewerIsTraveler: true,
};
let opened: jest.SpyInstance;
beforeEach(() => { opened = jest.spyOn(Linking, 'openURL').mockResolvedValue(true); });
afterEach(() => { opened.mockRestore(); });
const open = async (over: object) => {
  jest.mocked(service.getBooking).mockResolvedValue({ ok: true, data: { booking: { ...booking, ...over } } } as never);
  await render(<Booking />);
};

it('opens the agreed place in Maps', async () => {
  await open({ meetingPlace: 'Museum gate' });
  await fireEvent.press(await screen.findByText('Agreed public meeting place'));
  expect(opened).toHaveBeenCalledWith(`maps:?q=${encodeURIComponent('Museum gate, Lisbon')}`);
});

it('says that no place is agreed, and is no button then', async () => {
  await open({});
  await fireEvent.press(await screen.findByText('Meeting place not agreed yet'));
  expect(opened).not.toHaveBeenCalled();
  expect(screen.queryByText(/coming soon/i)).toBeNull();
});
