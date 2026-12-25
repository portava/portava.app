/** What the booking page says: the agreed meeting place (opened in Maps), the time, whom one meets, and the actions the server allows. */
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

it('says on which day and at what time it starts', async () => {
  await open({});
  expect(await screen.findByText('Sun, Mar 1')).toBeTruthy();
  expect(screen.getByText(/^Starts 10:00.AM$/)).toBeTruthy();
});

it('says so when no time was set', async () => {
  await open({ startTime: null });
  expect(await screen.findByText('No start time')).toBeTruthy();
});

it('speaks to the Buddy as the Buddy', async () => {
  await open({ travelerId: 'somebody', viewerIsTraveler: false, cashBalanceUsd: 60, meetingPlace: 'Museum gate' });
  expect(await screen.findByText('Your traveller')).toBeTruthy();
  expect(screen.getByText('Agreed with your traveller')).toBeTruthy();
  expect(screen.getByText('$60.00 is due in cash to you from your traveller at the end of the meetup.')).toBeTruthy();
  expect(screen.getByText('Message your traveller')).toBeTruthy();
  expect(screen.queryAllByText(/your Buddy/i)).toEqual([]);
});

it.each(['confirmed', 'no_show_pending', 'completed_pending_traveler_confirmation'])('offers the chat while the booking is %s, as the server does', async (status) => {
  await open({ status });
  expect(await screen.findByText('Message your Buddy')).toBeTruthy();
});

it('offers "Book again" to the traveller only: the server refuses it to the Buddy', async () => {
  await open({ status: 'completed' });
  expect(await screen.findByText('Book again')).toBeTruthy();
  await screen.unmount();
  await open({ status: 'completed', travelerId: 'somebody', viewerIsTraveler: false });
  expect(await screen.findByText('Stay connected')).toBeTruthy();
  expect(screen.queryByText('Book again')).toBeNull();
});

it('a booking that has ended promises no meeting place and shows no steps', async () => {
  await open({ status: 'completed' });
  expect(await screen.findByText('No meeting place was agreed in the app')).toBeTruthy();
  expect(screen.queryByText(/will confirm the exact public meeting spot/)).toBeNull();
  expect(screen.queryByText('Check out via app')).toBeNull();
});
