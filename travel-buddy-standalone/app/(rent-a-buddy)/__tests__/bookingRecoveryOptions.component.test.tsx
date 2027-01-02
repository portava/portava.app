import React from 'react';
import { render, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { BookingRecoveryOptions } from '../../../src/components/rentabuddy/BookingRecoveryOptions';
import { getRecoveryOptions, type BuddyBooking } from '../../../src/services/rentABuddy';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), replace: jest.fn() },
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getRecoveryOptions: jest.fn(),
  bookingErrorCopy: (s: string) => s,
}));
const request = jest.mocked(getRecoveryOptions);
const booking = {
  id: 'offer',
  startsAt: '2099-01-01T10:00:00Z',
  quoteVersion: 2,
  generation: 1,
  status: 'scheduled',
  viewerIsTraveler: true,
  totalMinor: 6000,
  durationH: 2,
} as BuddyBooking;
const data = {
  currentOfferId: 'offer',
  termsDigest: 'digest',
  quoteVersion: 2,
  generation: 1,
  options: [{ buddyId: 'next', name: 'Maria', totalMinor: 5000, scoreBp: 8700 }],
};
beforeEach(() => jest.clearAllMocks());

it('shows a price comparison without offering checkout for a confirmed assignment', async () => {
  request.mockResolvedValue({ ok: true, data: { ...data, mode: 'preview' } });
  await render(<BookingRecoveryOptions booking={booking} reload={jest.fn()} />);
  await fireEvent.press(screen.getByText('Compare replacement Buddies'));
  await screen.findByText('Maria · USD 50.00 · USD 10.00 less');
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(router.push).not.toHaveBeenCalled();
});
it('opens fresh checkout for a released assignment with the same request terms', async () => {
  request.mockResolvedValue({ ok: true, data: { ...data, mode: 'review' } });
  await render(
    <BookingRecoveryOptions booking={{ ...booking, status: 'cancelled_by_buddy' }} reload={jest.fn()} />,
  );
  await fireEvent.press(screen.getByText('Review available offers'));
  await fireEvent.press(await screen.findByText(/Maria.*Review offer/));
  expect(router.push).toHaveBeenCalledWith({
    pathname: '/(rent-a-buddy)/checkout',
    params: {
      buddyId: 'next',
      replacesId: 'offer',
      exactDigest: 'digest',
      expectedQuote: '2',
      expectedGeneration: '1',
    },
  });
});
it.each([
  ['scheduled', 'preview', 'Compare replacement Buddies', 'No other Buddy fits this booking right now.'],
  ['declined', 'review', 'Review available offers', 'No Buddy fits this booking right now.'],
  ['requested', 'review', 'Review available offers', 'No other Buddy fits this booking right now. Your request stays as it is.'], // the one who was asked can still accept
] as const)('says in plain words that there is nobody else for a %s booking', async (status, mode, button, words) => {
  request.mockResolvedValue({ ok: true, data: { ...data, mode, options: [] } });
  await render(<BookingRecoveryOptions booking={{ ...booking, status }} reload={jest.fn()} />);
  await fireEvent.press(screen.getByText(button));
  expect(await screen.findByText(words)).toBeTruthy();
  const confirmed = screen.queryByText(/Your current Buddy is still confirmed\. The 2 hours you booked end .*Jan 1, 12:00/);
  expect(!!confirmed).toBe(status === 'scheduled');
});
it('says what could not be checked, and never that there is no Buddy', async () => {
  await render(<BookingRecoveryOptions booking={booking} reload={jest.fn()} />);
  request.mockResolvedValueOnce({ ok: false, error: 'inventory_refresh_required' } as Awaited<ReturnType<typeof getRecoveryOptions>>);
  await fireEvent.press(screen.getByText('Compare replacement Buddies'));
  expect(await screen.findByText('We could not check who is available right now. Please try again in a moment.')).toBeTruthy();
  request.mockResolvedValueOnce({ ok: true, data: { currentOfferId: 'offer', options: [] } });
  await fireEvent.press(screen.getByText('Compare replacement Buddies'));
  expect(await screen.findByText('We could not check the details of this booking. Please try again.')).toBeTruthy();
  request.mockRejectedValueOnce(new Error('Failed to fetch'));
  await fireEvent.press(screen.getByText('Compare replacement Buddies'));
  expect(await screen.findByText('The offers could not be loaded. Please try again.')).toBeTruthy();
  expect(screen.queryByText(/No other Buddy/)).toBeNull();
});
it('refreshes the booking if the assignment generation changed while browsing', async () => {
  request.mockResolvedValue({ ok: true, data: { ...data, mode: 'review', generation: 2 } });
  const reload = jest.fn();
  await render(<BookingRecoveryOptions booking={booking} reload={reload} />);
  await fireEvent.press(screen.getByText('Compare replacement Buddies'));
  await waitFor(() => expect(reload).toHaveBeenCalled());
  expect(screen.queryByText(/Maria/)).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
});
