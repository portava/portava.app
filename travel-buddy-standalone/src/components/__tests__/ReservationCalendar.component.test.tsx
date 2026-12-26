/** What the person reads when the calendar cannot take the times of a reservation. */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ReservationCalendar } from '../trip/ReservationCalendar.tsx';
import type { TripReservation } from '../../services/tripIntel.ts';

const mockFetch = jest.fn();
// NOTE: bare factories: the component uses one function of each of these modules.
jest.mock('../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: (...a: unknown[]) => mockFetch(...a) }));
// NOTE: a request that stays current, as for a person who stays signed in.
jest.mock('../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => ({ isCurrent: () => true, invalidate: () => undefined }) }));
// NOTE: only the key of the signed-in person is read.
jest.mock('../../hooks/usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => 'viewer' }));

const place = { id: '11111111-1111-4111-8111-111111111111', name: 'Gate', city: null };
const reservation = { id: 'r1', type: 'flight', startsAt: '2031-05-10T10:00:00+00:00', endsAt: '2031-05-10T12:00:00+00:00' } as TripReservation;
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const pressUseTimes = async (refusal: ReturnType<typeof answer>) => {
  mockFetch.mockReset().mockResolvedValueOnce(answer(200, { version: 1, mode: null, places: [place] })).mockResolvedValue(refusal);
  await render(<ReservationCalendar trip="t1" reservation={reservation} />);
  await fireEvent.press(screen.getByText('Review this reservation for Compass'));
  await waitFor(() => screen.getByText('Start at Gate'));
  await fireEvent.press(screen.getByText('Start at Gate'));
  await fireEvent.press(screen.getByText('End at Gate'));
  await fireEvent.press(screen.getByText('Use these locations and the reservation times'));
};

it('says why the times of a reservation cannot be used', async () => {
  const message = 'We do not know the exact start and end of this reservation, so they cannot be used in the calendar.';
  await pressUseTimes(answer(400, { error: 'invalid_payload', message }));
  await waitFor(() => screen.getByText(message));
});

it('never shows a bare code of the server', async () => {
  await pressUseTimes(answer(400, { error: 'invalid_payload', message: 'invalid_payload' }));
  await waitFor(() => screen.getByText('This review may not be saved. Open it again to see what is stored.'));
  expect(screen.queryByText('invalid_payload')).toBeNull();
});
