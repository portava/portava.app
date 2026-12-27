/**
 * The Buddy's availability settings: a save sends the fields of this page and no others (a vacation
 * that was changed elsewhere in the meantime stays), and an emptied field is sent as empty.
 */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getAvailabilitySettings: jest.fn(),
  updateAvailabilitySettings: jest.fn(),
  getMyBuddyProfile: jest.fn(),
}));
import { getAvailabilitySettings, getMyBuddyProfile, updateAvailabilitySettings } from '../../../src/services/rentABuddy';
import AvailabilityCalendar from '../buddy-dashboard/availability-calendar';

const shown = {
  minNoticeHours: 4, bufferMinutes: 60, maxBookingsPerDay: 2,
  nightlifeAvailable: false, arrivalAvailable: true, groupAvailable: false, customAvailable: true,
};

it('saves its own fields, with an emptied one as empty', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.mocked(getMyBuddyProfile).mockResolvedValue({ ok: true, data: { profile: { availableNow: false } } } as never);
  jest.mocked(updateAvailabilitySettings).mockResolvedValue({ ok: true, data: { ok: true } } as never);
  jest.mocked(getAvailabilitySettings).mockResolvedValue({
    ok: true, data: { settings: { ...shown, weeklyBlocks: [], oneTimeBlocks: [], vacationDates: [{ from: '2027-02-01', to: '2027-02-08' }] } },
  } as never);
  await render(<AvailabilityCalendar />);
  const buffer = await screen.findByLabelText('Buffer between bookings (minutes)');
  expect(screen.getByLabelText('Minimum notice (hours)').props.value).toBe('4');
  await fireEvent.changeText(buffer, '');
  await fireEvent(screen.getByLabelText('Nightlife'), 'valueChange', true);
  await fireEvent.press(screen.getByLabelText('Save Settings'));
  expect(jest.mocked(updateAvailabilitySettings).mock.calls).toEqual([[{ ...shown, bufferMinutes: null, nightlifeAvailable: true }]]);
  expect(alert).toHaveBeenCalledWith('Saved', 'Availability settings updated.');
});
