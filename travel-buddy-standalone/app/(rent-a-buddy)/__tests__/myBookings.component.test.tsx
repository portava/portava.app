/** "My bookings": the traveller finds a booking, and the offers on an open request, again after closing the app. */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/usePrivateSurfaceKey', () => ({ ...jest.requireActual('../../../src/hooks/usePrivateSurfaceKey'), usePrivateSurfaceKey: () => 'me' }));
jest.mock('../../../src/services/rentABuddy', () => ({ ...jest.requireActual('../../../src/services/rentABuddy'), listMyBookings: jest.fn(), listMySentRequests: jest.fn(), getMyWaitlist: jest.fn(), leaveWaitlist: jest.fn() }));

import * as service from '../../../src/services/rentABuddy';
import MyBookings from '../my-bookings';
import { showClock } from '../../../src/lib/meetupTime.ts';

const booking = (id: string, over: object = {}) => ({ id, bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'food', status: 'scheduled', ...over });
const request = (id: string, over: object = {}) => ({ id, city: 'Porto', category: 'culture', desiredDate: '2099-04-01', desiredTime: null, groupSize: 2, status: 'open', expiresAt: '2099-03-30T00:00:00Z', ...over });
const answer = (bookings: unknown, requests: unknown) => {
  jest.mocked(service.listMyBookings).mockResolvedValue((Array.isArray(bookings) ? { ok: true, data: { bookings } } : bookings) as never);
  jest.mocked(service.listMySentRequests).mockResolvedValue((Array.isArray(requests) ? { ok: true, data: { requests } } : requests) as never);
};
const failure = { ok: false, error: 'internal', status: 500 };
const waiting = (...waitlist: object[]) => jest.mocked(service.getMyWaitlist).mockResolvedValue({ ok: true, data: { waitlist } } as never);
beforeEach(() => { mockPush.mockClear(); jest.mocked(service.leaveWaitlist).mockReset(); waiting(); });

it('lists what is going on by date, the past latest first, and opens each', async () => {
  answer([booking('late', { bookingDate: '2099-03-05' }), booking('soon', { status: 'requested' }), booking('old', { status: 'completed', bookingDate: '2020-01-01' }), booking('older', { status: 'declined', bookingDate: '2019-01-01' })], []);
  await render(<MyBookings />);
  await screen.findByText('Current');
  // The day stands in a block of its own, so the whole of a row is what its button is called.
  expect(screen.getAllByRole('button', { name: / · 10:00.AM, / }).map((x) => x.props.accessibilityLabel.split(', Food')[0])).toEqual([`Sun, Mar 1 · ${showClock('10:00', 'numeric')}`, `Thu, Mar 5 · ${showClock('10:00', 'numeric')}`, `Wed, Jan 1 · ${showClock('10:00', 'numeric')}`, `Tue, Jan 1 · ${showClock('10:00', 'numeric')}`]);
  expect(screen.getAllByRole('button', { name: /, Food · Lisbon · 2h · 1 person, / })).toHaveLength(4);
  await fireEvent.press(screen.getByRole('button', { name: new RegExp(`^Sun, Mar 1 · ${showClock('10:00', 'numeric')},`) }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'soon' } });
});

it('leads from an open request to its offers, and leaves out one that ended', async () => {
  answer([], [request('r1'), request('r2', { status: 'cancelled', city: 'Faro' }), request('r3', { expiresAt: '2020-01-01T00:00:00Z', city: 'Braga' })]);
  await render(<MyBookings />);
  await fireEvent.press(await screen.findByRole('button', { name: /Culture · Porto · 2 people/ }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/offers', params: { requestId: 'r1' } });
  expect(screen.queryByText(/Faro|Braga/)).toBeNull();
});

it('says that there is nothing yet, and shows the way to a Buddy', async () => {
  answer([], []);
  await render(<MyBookings />);
  await screen.findByText('No bookings yet');
  await fireEvent.press(screen.getByText('Find a Buddy'));
  expect(mockPush).toHaveBeenCalledWith('/(rent-a-buddy)/search');
});

it('does not say "nothing yet" when the lists could not be read, and asks again', async () => {
  answer(failure, []);
  await render(<MyBookings />);
  await screen.findByText(/^Couldn't load your bookings/);
  expect(screen.queryByText('No bookings yet')).toBeNull();
  answer([booking('one')], failure);
  await fireEvent.press(screen.getByRole('button', { name: /try again|retry/i }));
  await screen.findByText('Your open requests could not be loaded.');
  expect(screen.getByRole('button', { name: new RegExp(`^Sun, Mar 1 · ${showClock('10:00', 'numeric')},`) })).toBeTruthy();
  answer([booking('one')], [request('r1')]);
  await fireEvent.press(screen.getByText('Try again'));
  await waitFor(() => expect(screen.getByText('Open requests')).toBeTruthy());
});

it('shows the waitlists, and lets a person leave one', async () => {
  answer([], []);
  waiting({ id: 'w1', city: 'Lisbon', category: 'nightlife', createdAt: '' }, { id: 'w2', city: 'Porto', category: null, createdAt: '' });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<MyBookings />);
  await screen.findByText('Waitlists');
  expect([screen.getByText('Nightlife Guide'), screen.getByText('Any kind of Buddy')]).toHaveLength(2);
  jest.mocked(service.leaveWaitlist).mockResolvedValueOnce(failure as never);
  await fireEvent.press(screen.getByLabelText('Leave the waitlist for Lisbon'));
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  expect(screen.getByText('Lisbon')).toBeTruthy(); // it did not work: still on it, and said so
  jest.mocked(service.leaveWaitlist).mockResolvedValueOnce({ ok: true, data: { ok: true } } as never);
  await fireEvent.press(screen.getByLabelText('Leave the waitlist for Lisbon'));
  await waitFor(() => expect(screen.queryByText('Lisbon')).toBeNull());
  expect(service.leaveWaitlist).toHaveBeenLastCalledWith('Lisbon');
  expect(screen.getByText('Porto')).toBeTruthy();
  alert.mockRestore();
});

it('says when the waitlists could not be read', async () => {
  answer([booking('one')], failure);
  jest.mocked(service.getMyWaitlist).mockResolvedValue(failure as never);
  await render(<MyBookings />);
  await screen.findByText('Your open requests and waitlists could not be loaded.');
});
