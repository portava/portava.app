/**
 * The Buddy's own calendar. Saving sends eight weeks and all settings, so a page that could not
 * read them must not offer an empty form: "Save availability" would switch every day off and
 * remove the vacation.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getDashboardAvailability: jest.fn(),
  setDashboardAvailability: jest.fn(),
  setAvailabilitySettings: jest.fn(),
}));
import { getDashboardAvailability, setAvailabilitySettings, setDashboardAvailability } from '../../../src/services/rentABuddy';
import BuddyAvailabilityScreen from '../buddy-dashboard/availability';

const read = jest.mocked(getDashboardAvailability);
const settings = { availableNow: true, minNoticeHours: 4, bufferMinutes: 60, maxBookingsPerDay: 2, blockedFrom: '2027-02-01', blockedTo: '2027-02-08' };

beforeEach(() => {
  read.mockReset();
  jest.mocked(setDashboardAvailability).mockReset().mockResolvedValue({ ok: true, data: { ok: true } } as never);
  jest.mocked(setAvailabilitySettings).mockReset().mockResolvedValue({ ok: true, data: { ok: true } } as never);
});

it('offers no form and no Save for a calendar that could not be read; read again, it saves what is stored', async () => {
  read.mockResolvedValueOnce({ ok: false, error: 'db_error' } as never).mockResolvedValueOnce({ ok: true, data: { availability: [], settings } } as never);
  await render(<BuddyAvailabilityScreen />);
  expect(await screen.findByText("Couldn't load your availability")).toBeTruthy();
  expect(screen.getByText('Availability')).toBeTruthy(); // the head with the way back stays
  expect(screen.queryByText('Save availability')).toBeNull();
  expect(screen.queryByText('Weekly schedule')).toBeNull();

  await fireEvent.press(screen.getByText('Try again'));
  expect(await screen.findByText('Weekly schedule')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  expect(setAvailabilitySettings).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Save availability'));
  expect(jest.mocked(setAvailabilitySettings).mock.calls).toEqual([[settings]]);
});

it.each([
  ['unauthenticated', 'Could not check your sign-in, so nothing was changed. Please try again.'],
  ['feature_disabled', "Rent a Buddy isn't available yet. We'll open bookings once it's ready."],
  ['db_error', 'Please try again.'],
])('says why the calendar could not be read: %s', async (error, words) => {
  read.mockResolvedValueOnce({ ok: false, error } as never);
  await render(<BuddyAvailabilityScreen />);
  expect(await screen.findByText("Couldn't load your availability")).toBeTruthy();
  expect(screen.getByText(words)).toBeTruthy();
});
