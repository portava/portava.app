/** A booking that waits for its confirmation can be decided later, and a confirmed one can be taken off the trip. Neither could. */
import React from 'react';
import { Alert, type AlertButton } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn() },
  useFocusEffect: (effect: () => void) => { const R = require('react'); R.useEffect(effect, [effect]); },
}));
jest.mock('../../services/tripIntel.ts', () => ({
  ...jest.requireActual('../../services/tripIntel.ts'),
  listReservations: jest.fn(), importReservations: jest.fn(), confirmReservation: jest.fn(), dismissReservation: jest.fn(), removeReservation: jest.fn(),
}));
// NOTE: intentional exhaustive stubs — the links and the calendar of a booking have their own suites.
jest.mock('../trip/ReservationLinks.tsx', () => ({ ReservationLinks: () => null }));
// NOTE: intentional exhaustive stub — see above.
jest.mock('../trip/ReservationCalendar.tsx', () => ({ ReservationCalendar: () => null }));

import { confirmReservation, dismissReservation, listReservations, removeReservation } from '../../services/tripIntel.ts';
import { TripReservationsSection } from '../trip/TripReservationsSection.tsx';

const booking = (id: string, status: string, more: object = {}) => ({
  id, status, type: 'stay', title: `Hotel ${id}`, startsAt: '2027-03-01T15:00:00Z', endsAt: null, locationName: null, confirmationRef: null,
  cancellationDeadlineAt: null, extractionConfidence: null, version: 3, created_from: 'manual', ...more,
});
const lists = (...bookings: unknown[]) => jest.mocked(listReservations).mockResolvedValue(Object.assign(bookings, { notShown: null }) as never);

let alert: jest.SpyInstance;
beforeEach(() => { jest.clearAllMocks(); alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => alert.mockRestore());
const press = async (text: string) => {
  const choice = (alert.mock.calls.at(-1)![2] as AlertButton[]).find((one) => one.text === text)!;
  await act(async () => { choice.onPress?.(); });
};

it('offers the waiting ones for a decision, with what was read of them', async () => {
  lists(booking('a', 'pending_confirm'), booking('b', 'pending_confirm'));
  jest.mocked(confirmReservation).mockResolvedValue(true);
  jest.mocked(dismissReservation).mockResolvedValue(true);
  await render(<TripReservationsSection tripId="trip-1" zone="UTC" />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Check and confirm these 2' }));
  expect(screen.getByText('Bookings to confirm')).toBeTruthy();
  expect(screen.queryByTestId('confirmation-text-input')).toBeNull();
  expect(screen.getByDisplayValue('Hotel a')).toBeTruthy();
  // Each time has a row of its own: beside each other the hour could not be read.
  expect(screen.getAllByLabelText('Starts')[0].props.value).toBe('2027-03-01 15:00');
  expect(screen.getAllByLabelText('Ends')).toHaveLength(2);
  await fireEvent.press(screen.getAllByText('Confirm')[0]!);
  await waitFor(() => expect(confirmReservation).toHaveBeenCalledWith('trip-1', 'a', false, expect.objectContaining({ version: 3, title: 'Hotel a' })));
  expect(screen.getByText('Added')).toBeTruthy();
  await fireEvent.press(screen.getByText('Dismiss'));
  expect(dismissReservation).toHaveBeenCalledWith('trip-1', 'b');
  expect(await screen.findByText(/All done/)).toBeTruthy();
});

it('takes a confirmed one off the trip after a question, and says when it could not', async () => {
  lists(booking('c', 'confirmed', { canReviewCalendar: true }));
  jest.mocked(removeReservation).mockResolvedValueOnce('Review the latest reservation before cancelling.').mockResolvedValueOnce(true);
  await render(<TripReservationsSection tripId="trip-1" zone="UTC" />);
  const remove = await screen.findByRole('button', { name: 'Remove Hotel c from the trip' });
  await fireEvent.press(remove);
  await press('Keep it');
  expect(removeReservation).not.toHaveBeenCalled();
  await fireEvent.press(remove);
  await press('Remove');
  expect(removeReservation).toHaveBeenCalledWith('trip-1', expect.objectContaining({ id: 'c', version: 3 }));
  expect(alert.mock.calls.at(-1)!.slice(0, 2)).toEqual(['Could not remove this booking', 'Review the latest reservation before cancelling.']);
  lists();
  await fireEvent.press(remove);
  await press('Remove');
  await waitFor(() => expect(screen.queryByText('Hotel c')).toBeNull());
});

it('offers the removal only to who added it and to the owner of the trip', async () => {
  lists(booking('d', 'confirmed', { canReviewCalendar: false }));
  const view = await render(<TripReservationsSection tripId="trip-1" zone="UTC" />);
  await screen.findByText('Hotel d');
  expect(screen.queryByText('Remove')).toBeNull();
  await view.rerender(<TripReservationsSection tripId="trip-1" zone="UTC" isOwner />);
  expect(screen.getByText('Remove')).toBeTruthy();
});

it('says why a booking could not be dismissed, and shows it again', async () => {
  const words = 'This booking was changed meanwhile, so it was not dismissed. Look at it again before you decide.';
  lists(booking('a', 'pending_confirm'));
  jest.mocked(dismissReservation).mockResolvedValueOnce(words).mockResolvedValueOnce(false);
  await render(<TripReservationsSection tripId="trip-1" zone="UTC" />);
  await fireEvent.press(await screen.findByRole('button', { name: /^Check and confirm/ }));
  await fireEvent.press(screen.getByText('Dismiss'));
  expect(await screen.findByText(words)).toBeTruthy();
  await fireEvent.press(screen.getByText('Dismiss'));
  expect(await screen.findByText('Failed to dismiss — try again')).toBeTruthy();
});

it('asks before a corrected kind of booking is dropped, and not once that booking is decided', async () => {
  lists(booking('a', 'pending_confirm'), booking('b', 'pending_confirm'));
  jest.mocked(confirmReservation).mockResolvedValue(true);
  await render(<TripReservationsSection tripId="trip-1" zone="UTC" />);
  const open = async () => { await fireEvent.press(await screen.findByRole('button', { name: /^Check and confirm/ })); };
  await open();
  await fireEvent.press(screen.getByLabelText('Close reservation import'));
  expect(alert).not.toHaveBeenCalled();
  await open();
  await fireEvent.press(screen.getAllByText(/^flight$/i)[0]!);
  await fireEvent.press(screen.getByLabelText('Close reservation import'));
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Discard your changes?']);
  await press('Keep editing');
  await fireEvent.press(screen.getAllByLabelText('Confirm')[0]!);
  await fireEvent.press(screen.getByLabelText('Close reservation import'));
  expect(alert).toHaveBeenCalledTimes(1);
});
