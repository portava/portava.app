import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import RequestAppointment from '../request-appointment';
import { appointmentCriteria, requestAppointmentInventory } from '../../../src/services/rentABuddy';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { replace: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ market: 'Fixture', bookingDate: '2030-11-03', party: '2' }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  appointmentCriteria: jest.fn(),
  requestAppointmentInventory: jest.fn(),
}));
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalPlacePicker'),
  GlobalPlacePicker: ({ visible, onSelect }: any) =>
    visible
      ? require('react').createElement(require('react-native').Button, {
          title: 'Use station',
          onPress: () =>
            onSelect({ canonicalId: 'station', name: 'Station', city: 'Fixture', timezone: 'UTC' }),
        })
      : null,
}));
jest.mock('../../../src/components/selectors/GlobalTimePicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalTimePicker'),
  GlobalTimePicker: ({ visible, onChange }: any) =>
    visible
      ? require('react').createElement(require('react-native').Button, {
          title: 'Use 09:00',
          onPress: () => onChange('09:00'),
        })
      : null,
}));
it.each([['2.5', '12.50'], ['2,5', '12,50']])('submits a flexible window with the original constraints (%s km, at most %s) and opens only its returned occurrences', async (km, most) => {
  jest.mocked(requestAppointmentInventory).mockClear();
  jest.mocked(appointmentCriteria).mockResolvedValue({ ok: true, data: { criteria: [] } });
  jest
    .mocked(requestAppointmentInventory)
    .mockResolvedValue({
      ok: true,
      data: { termsDigest: 'first', occurrences: ['first', 'second', 'third'] },
    });
  await render(<RequestAppointment />);
  await fireEvent.press(screen.getByText('Flexible start times'));
  await fireEvent.press(screen.getByText('Select public meeting place'));
  await fireEvent.press(screen.getByText('Use station'));
  await fireEvent.press(screen.getByText('Select local time'));
  await fireEvent.press(screen.getByText('Use 09:00'));
  await fireEvent.changeText(screen.getByLabelText('Latest start, minutes after the first'), '60');
  await fireEvent.changeText(screen.getByLabelText('Minutes between possible starts'), '1');
  await fireEvent.press(screen.getByText('Request matching offers'));
  expect(requestAppointmentInventory).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Minutes between possible starts'), '30');
  // People type kilometers; the server keeps meters.
  expect(screen.getByLabelText('Service radius in km').props.value).toBe('5');
  await fireEvent.changeText(screen.getByLabelText('Service radius in km'), km);
  await fireEvent.changeText(screen.getByLabelText('Maximum party total in USD (optional)'), most);
  await fireEvent.press(screen.getByText('Request matching offers'));
  expect(requestAppointmentInventory).toHaveBeenCalledWith(
    expect.objectContaining({
      flexible: { minutes: 60, stepMinutes: 30 },
      bookingDate: '2030-11-03',
      startTime: '09:00',
      durationSeconds: 7200,
      timeZone: 'UTC',
      appointment: expect.objectContaining({
        party: 2,
        place_id: 'station',
        radius_m: 2500,
        budget_minor: 1250,
        market: 'Fixture',
      }),
    }),
  );
  expect(router.replace).toHaveBeenCalledWith(
    expect.objectContaining({ params: expect.objectContaining({ occurrences: 'first,second,third' }) }),
  );
});

it('a request without an answer is not called unrecorded, and says that pressing again is safe', async () => {
  jest.mocked(appointmentCriteria).mockResolvedValue({ ok: true, data: { criteria: [] } });
  jest.mocked(requestAppointmentInventory).mockReset().mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true } as never);
  jest.mocked(router.replace).mockClear();
  await render(<RequestAppointment />);
  await fireEvent.press(screen.getByText('Select public meeting place'));
  await fireEvent.press(screen.getByText('Use station'));
  await fireEvent.press(screen.getByText('Select local time'));
  await fireEvent.press(screen.getByText('Use 09:00'));
  await fireEvent.press(screen.getByText('Request matching offers'));
  expect(await screen.findByText(/may or may not/)).toBeTruthy();
  expect(screen.queryByText(/could not be recorded/)).toBeNull();
  expect(requestAppointmentInventory).toHaveBeenCalledTimes(1);
  expect(router.replace).not.toHaveBeenCalled();
});
