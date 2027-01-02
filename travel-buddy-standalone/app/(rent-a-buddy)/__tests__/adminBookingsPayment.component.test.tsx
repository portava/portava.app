/**
 * An administrator picks how a booking is paid. The page asked them to type "cash" or
 * "online", and no booking has one of these words, so the list was always empty.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../../src/hooks/useRequireAdmin'), useRequireAdmin: () => false }));
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ ...jest.requireActual('../../../src/hooks/useRentABuddyFlag'), useRentABuddyFlag: () => ({ enabled: true, loading: false }) }));
jest.mock('../../../src/services/rentABuddyAdmin', () => ({ ...jest.requireActual('../../../src/services/rentABuddyAdmin'), listAdminBookings: jest.fn() }));

import { listAdminBookings } from '../../../src/services/rentABuddyAdmin';
import AdminBookings from '../admin/bookings';

const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const asked = () => jest.mocked(listAdminBookings).mock.lastCall![0]!.paymentMode;

it('the payment is chosen from the words that a booking has', async () => {
  jest.mocked(listAdminBookings).mockResolvedValue({ bookings: [], total: 0 });
  await render(<AdminBookings />);
  await settle();
  expect(asked()).toBeUndefined();
  expect(screen.queryByPlaceholderText(/cash\/online/)).toBeNull();

  for (const [label, word] of [['Full in-app', 'full_in_app'], ['Deposit + cash', 'deposit_plus_cash'], ['Any payment', undefined]] as const) {
    await fireEvent.press(screen.getByRole('button', { name: label }));
    await settle();
    expect(asked()).toBe(word);
    expect(screen.getByRole('button', { name: label, selected: true })).toBeTruthy();
  }
});

it('the row says how the booking is paid in the same words', async () => {
  jest.mocked(listAdminBookings).mockResolvedValue({
    bookings: [{ id: 'booking-1', bookingDate: '2099-03-01', city: 'Lisbon', category: 'city_tour', totalUsd: 60, cashBalanceUsd: 0, status: 'requested', safetyStatus: 'normal', paymentMode: 'deposit_plus_cash' } as never],
    total: 1,
  });
  await render(<AdminBookings />);
  await settle();
  expect(screen.getAllByText('Deposit + cash').length).toBe(2);
  expect(screen.queryByText('deposit_plus_cash')).toBeNull();
});
