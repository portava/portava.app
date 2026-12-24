/**
 * TripReservationsSection: a reservation shows the hour its confirmation names, and a review changes only what was edited.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: any) => (visible ? R.createElement(actual.View, null, children) : null);
  return new Proxy(actual, { get(target, prop, receiver) {
    if (prop === 'Modal') return MockModal;
    if (prop === 'ActivityIndicator') return () => null;
    return Reflect.get(target, prop, receiver);
  } });
});
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => (() => void) | void) => { const R = require('react'); R.useEffect(() => cb(), []); },
}));
const mockList = jest.fn();
const mockImport = jest.fn();
const mockConfirm = jest.fn(async (..._args: unknown[]): Promise<boolean | string> => true);
jest.mock('../../services/tripIntel.ts', () => ({
  ...jest.requireActual('../../services/tripIntel.ts'),
  listReservations: (...a: unknown[]) => mockList(...a),
  importReservations: (...a: unknown[]) => mockImport(...a),
  confirmReservation: (...a: unknown[]) => mockConfirm(...a),
}));
// NOTE: intentional stub — travel links are not under test.
jest.mock('../trip/ReservationLinks.tsx', () => ({ ReservationLinks: () => null }));

import { ImportSheet, TripReservationsSection } from '../trip/TripReservationsSection.tsx';

const phone = process.env.TZ ?? 'America/Los_Angeles';
const HANOI = 'Asia/Ho_Chi_Minh';
const reservation = (id: string, startsAt: string, text: string | null, over: object = {}) => ({
  id, version: 3, type: 'flight', title: id, startsAt, endsAt: null, locationName: null, confirmationRef: null, cancellationDeadlineAt: null,
  status: 'pending_confirm', extractionConfidence: 0.9, created_from: 'paste', extraction: text && { startsAt: text }, ...over,
});
beforeEach(() => jest.clearAllMocks());

it('shows a written hour, an instant, a date and an hour whose text is gone', async () => {
  mockList.mockResolvedValue([
    reservation('Written', '2031-05-10T15:00:00+00:00', '2031-05-10T15:00'),
    reservation('Instant', '2031-05-10T01:15:00+00:00', '2031-05-10T08:15:00+07:00'),
    reservation('Date', '2031-05-11T00:00:00+00:00', '2031-05-11'),
    reservation('Lost', '2031-05-10T16:05:00+00:00', null),
  ]);
  await render(<TripReservationsSection tripId="t1" zone={HANOI} />);
  await screen.findByText('Written');
  const shown = screen.getAllByText(/^May 1/).map((n) => [n.props.children].flat(3).filter((c) => typeof c === 'string').join(''));
  expect(shown).toEqual(['May 10, 03:00 PM', `May 10, 08:15 AM${phone === HANOI ? '' : ' · Asia/Ho Chi Minh time'}`, 'May 11', 'May 10, 04:05 PM']);
});

async function review(row: unknown, edit?: (input: ReturnType<typeof screen.getByPlaceholderText>) => void) {
  mockImport.mockResolvedValue({ reservations: [row] });
  await render(<ImportSheet tripId="t1" zone={HANOI} visible onDismiss={() => {}} onImported={() => {}} />);
  await act(async () => { fireEvent.changeText(screen.getByTestId('confirmation-text-input'), 'booking'); });
  await act(async () => { fireEvent.press(screen.getByTestId('extract-button')); });
  const start = screen.getByPlaceholderText(/^Start/);
  if (edit) await act(async () => edit(start));
  await act(async () => { fireEvent.press(screen.getByText('Confirm')); });
  return start;
}

it('confirms an untouched time exactly as it is stored, so the plan still knows it as written', async () => {
  const start = await review(reservation('Flight', '2031-05-10T15:00:00+00:00', '2031-05-10T15:00'));
  expect(start.props.value).toBe('2031-05-10 15:00');
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-10T15:00:00.000Z', endsAt: null });
});

it('reads a changed start in the zone of the trip, not of the phone', async () => {
  await review(reservation('Flight', '2031-05-10T15:00:00+00:00', '2031-05-10T15:00'), (i) => {
    expect(screen.getByText(/A start you change is read in Asia\/Ho Chi Minh\./)).toBeTruthy();
    fireEvent.changeText(i, '2031-05-10 16:00');
  });
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-10T09:00:00.000Z' });
});

it('says in which zone a start is read that is moved into another stage, and reads it there', async () => {
  mockConfirm.mockResolvedValueOnce(false); // the form stays open
  const tripZones = { base: HANOI, stages: [{ zone: 'Asia/Tokyo', from: Date.parse('2031-05-12T00:00:00Z'), to: null }] };
  await review(reservation('Flight', '2031-05-10T15:00:00+00:00', '2031-05-10T15:00', { type: 'activity', timeZone: HANOI, tripZones }), (i) => fireEvent.changeText(i, '2031-05-13 18:00'));
  expect(screen.getByText(/A start you change is read in Asia\/Tokyo\./)).toBeTruthy();
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-13T09:00:00.000Z' });
});

it('keeps both hours of a flight as they are written beside a changed start, and says so', async () => {
  mockConfirm.mockResolvedValueOnce(false); // the form stays open
  const change = Date.parse('2031-05-14T09:00:00Z');
  const tripZones = { base: HANOI, stages: [{ zone: 'Asia/Tokyo', from: Date.parse('2031-05-12T00:00:00Z'), to: change }, { zone: 'Asia/Bangkok', from: change, to: null }] };
  await review(reservation('Flight', '2031-05-14T15:00:00+00:00', '2031-05-14T15:00', {
    endsAt: '2031-05-14T20:00:00+00:00', extraction: { startsAt: '2031-05-14T15:00', endsAt: '2031-05-14T20:00' }, timeZone: 'Asia/Tokyo', tripZones,
  }), (i) => fireEvent.changeText(i, '2031-05-14 15:30'));
  expect(screen.getByText('Times are as the booking has them. An hour you change is kept as you write it.')).toBeTruthy();
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-14T15:30:00.000Z', endsAt: '2031-05-14T20:00:00.000Z', written: ['startsAt'] });
});

it('names the places when a changed start could be on two clocks, and confirms nothing', async () => {
  const tripZones = { base: 'Asia/Tokyo', stages: [{ zone: 'Europe/Paris', from: Date.parse('2031-05-10T10:00:00Z'), to: null }] };
  await review(reservation('Lunch', '2031-05-10T00:00:00+00:00', '2031-05-10', { type: 'activity', timeZone: 'Asia/Tokyo', tripZones }), (i) => fireEvent.changeText(i, '2031-05-10 13:00'));
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(screen.getByText('We cannot tell which time zone this start is in: it could be Paris time or Tokyo time.')).toBeTruthy();
  expect(screen.getByText(/at this start: it could be Paris time or Tokyo time\. Choose another hour\./)).toBeTruthy();
});

it('keeps a changed arrival as it is written beside an exact departure, and says so', async () => {
  mockConfirm.mockResolvedValueOnce(false); // the form stays open
  const change = Date.parse('2031-05-14T09:00:00Z');
  const tripZones = { base: HANOI, stages: [{ zone: 'Asia/Tokyo', from: Date.parse('2031-05-12T00:00:00Z'), to: change }, { zone: 'Asia/Bangkok', from: change, to: null }] };
  await review(reservation('Flight', '2031-05-14T01:00:00+00:00', null, {
    endsAt: '2031-05-14T20:00:00+00:00', extraction: { startsAt: '2031-05-14T10:00+09:00', endsAt: '2031-05-14T20:00' }, timeZone: 'Asia/Tokyo', tripZones,
  }), () => fireEvent.changeText(screen.getByPlaceholderText('End'), '2031-05-14 18:30'));
  expect(screen.getByText('The start is in Asia/Tokyo. The end is kept as it is written.')).toBeTruthy();
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-14T01:00:00.000Z', endsAt: '2031-05-14T18:30:00.000Z', written: ['endsAt'] });
});

it('reads a changed arrival of an exact flight in the zone it is shown in, and confirms it as exact', async () => {
  mockConfirm.mockResolvedValueOnce(false); // the form stays open
  const tripZones = { base: HANOI, stages: [{ zone: 'Asia/Tokyo', from: Date.parse('2031-05-10T09:00:00Z'), to: null }] };
  await review(reservation('Flight', '2031-05-10T03:00:00+00:00', null, {
    endsAt: '2031-05-10T09:00:00+00:00', extraction: { startsAt: '2031-05-10T10:00+07:00', endsAt: '2031-05-10T18:00+09:00' }, timeZone: HANOI, tripZones,
  }), () => { expect(screen.getByPlaceholderText('End').props.value).toBe('2031-05-10 16:00'); fireEvent.changeText(screen.getByPlaceholderText('End'), '2031-05-10 16:30'); });
  expect(screen.getByText('Times are in Asia/Ho Chi Minh.')).toBeTruthy();
  const sent = mockConfirm.mock.calls[0][3];
  expect(sent).toMatchObject({ startsAt: '2031-05-10T03:00:00.000Z', endsAt: '2031-05-10T09:30:00.000Z', exact: ['endsAt'] });
  expect(sent).not.toHaveProperty('written');
});

it('confirms a flight that lands at an earlier hour than it left, and says where the plan keeps the arrival', async () => {
  mockConfirm.mockResolvedValueOnce(false); // the form stays open
  await review(reservation('Flight', '2031-05-10T17:00:00+00:00', null, {
    endsAt: '2031-05-10T11:00:00+00:00', extraction: { startsAt: '2031-05-10T17:00', endsAt: '2031-05-10T11:00' }, timeZone: 'Asia/Tokyo', tripZones: { base: 'Asia/Tokyo', stages: [] },
  }));
  expect(screen.getByText(/its end is written in the notes there, because the plan cannot keep these two hours/)).toBeTruthy();
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-10T17:00:00.000Z', endsAt: '2031-05-10T11:00:00.000Z' });
});

it('keeps a changed hour as it was written where no clock of the trip is known, and says so before', async () => {
  mockConfirm.mockResolvedValueOnce(false); // the form stays open
  await review(reservation('Flight', '2031-05-10T15:00:00+00:00', '2031-05-10T15:00', { timeZone: null, tripZones: { base: null, stages: [] } }), (i) => fireEvent.changeText(i, '2031-05-10 16:00'));
  expect(screen.getByText(/an hour you change is kept as you write it\./i)).toBeTruthy();
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-10T16:00:00.000Z', endsAt: null, written: ['startsAt'] });
});

it('refuses a changed hour beside an exact time where no clock is known, with the reason', async () => {
  await review(reservation('Tour', '2031-05-10T15:00:00+00:00', null, {
    type: 'activity', endsAt: '2031-05-10T10:30:00+00:00', extraction: { startsAt: '2031-05-10T15:00', endsAt: '2031-05-10T17:30+07:00' }, tripZones: null,
  }), (i) => fireEvent.changeText(i, '2031-05-10 16:00'));
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(screen.getByText(/because the end of this booking is an exact time\. Put the times back as they were, or clear the end\./)).toBeTruthy();
});

it('says that a check-out needs its hour when an evening check-in west of UTC is typed', async () => {
  await review(reservation('Hotel', '2031-05-10T00:00:00+00:00', '2031-05-10', {
    type: 'stay', endsAt: '2031-05-11T00:00:00+00:00', extraction: { startsAt: '2031-05-10', endsAt: '2031-05-11' }, timeZone: 'America/Los_Angeles',
  }), (i) => fireEvent.changeText(i, '2031-05-10 18:00'));
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(screen.getByText(/The end is only a date\. Write it with its hour/)).toBeTruthy();
});

it('goes by the zone of the trip when the server could not read that of the booking', async () => {
  await review(reservation('Flight', '2031-05-10T15:00:00+00:00', '2031-05-10T15:00'), (i) => fireEvent.changeText(i, '2031-05-10 18:00'));
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-10T11:00:00.000Z' });
});

it('asks for an hour instead of inventing midnight', async () => {
  await review(reservation('Hotel', '2031-05-11T00:00:00+00:00', '2031-05-11'), (i) => fireEvent.changeText(i, '2031-05-12'));
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(screen.getByText(/write each time as 2026-08-01 10:00/)).toBeTruthy();
});

it('shows and reads a booking in the zone the plan has it in, which need not be the trip\'s own', async () => {
  const booking = reservation('Hotel', '2031-05-10T06:15:00+00:00', '2031-05-10T06:15:00Z', { timeZone: 'Asia/Tokyo', status: 'confirmed' });
  mockList.mockResolvedValue([booking]);
  await render(<TripReservationsSection tripId="t1" zone={null} />);
  await screen.findByText('Hotel');
  expect(screen.getByText(phone === 'Asia/Tokyo' ? /May 10, 03:15 PM/ : /May 10, 03:15 PM.*Asia\/Tokyo time/)).toBeTruthy();
  const start = await review({ ...booking, status: 'pending_confirm' }, (i) => {
    expect(screen.getByText('Times are in Asia/Tokyo.')).toBeTruthy();
    expect(i.props.value).toBe('2031-05-10 15:15');
    fireEvent.changeText(i, '2031-05-10 18:00');
  });
  expect(start).toBeTruthy();
  expect(mockConfirm.mock.calls[0][3]).toMatchObject({ startsAt: '2031-05-10T09:00:00.000Z' });
});

describe('a refused confirmation', () => {
  const flight = reservation('Flight', '2031-05-10T15:00:00+00:00', '2031-05-10T15:00');

  it.each<[string, boolean | string, string]>([
    ['the sentence of the server', 'The reservation changed. Review the latest version.', 'The reservation changed. Review the latest version.'],
    ['the general text without one', false, 'Failed to confirm — try again'],
  ])('shows %s, and does not count as confirmed', async (_name, answer, text) => {
    mockConfirm.mockResolvedValueOnce(answer);
    await review(flight);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText('Confirm')).toBeTruthy();
  });

  it('takes only a sentence that the server wrote for the person', async () => {
    let confirmReservation: typeof import('../../services/tripIntel.ts').confirmReservation;
    jest.isolateModules(() => {
      // NOTE: intentional stub — only that a server is configured counts here.
      jest.doMock('../../lib/supabase.ts', () => ({ supabase: {}, isSupabaseConfigured: true }));
      // NOTE: intentional stub — nobody signs in here.
      jest.doMock('../../services/apiToken.ts', () => ({ freshToken: async () => 'token' }));
      ({ confirmReservation } = jest.requireActual('../../services/tripIntel.ts'));
    });
    const base = process.env.EXPO_PUBLIC_API_BASE_URL;
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://trip.test';
    const fetched = jest.spyOn(globalThis, 'fetch');
    const answer = async (status: number, body: unknown) => {
      fetched.mockResolvedValueOnce({ ok: status < 300, status, json: async () => { if (body === undefined) throw new SyntaxError('no body'); return body; } } as never);
      return confirmReservation!('t1', 'r1');
    };
    expect(await answer(200, {})).toBe(true);
    const end = 'The end is not after the start. Nothing was saved. Check both times.';
    expect(await answer(400, { error: 'invalid_payload', message: end })).toBe(end);
    expect(await answer(409, { error: 'conflict', message: 'The reservation changed. Review the latest version.' })).toBe('The reservation changed. Review the latest version.');
    expect(await answer(503, { error: 'degraded_unavailable', message: 'We could not read this trip right now. Please try again shortly.', retryable: true })).toMatch(/^We could not read/);
    expect(await answer(503, { error: 'degraded_unavailable', message: 'degraded_unavailable' })).toBe(false);
    expect(await answer(500, { error: 'db_error', message: 'A database error occurred. Please try again.' })).toBe(false);
    expect(await answer(503, { error: 'server_not_configured', message: 'Service client not ready' })).toBe(false);
    expect(await answer(400, { error: 'invalid_payload', message: 'end_date must be ≥ start_date', reason: 'TRIP_TEMPORAL_RANGE_INVERTED' })).toBe(false);
    expect(await answer(409, { error: 'conflict', message: 'RESERVATION_VERSION_CONFLICT' })).toBe(false); // a code is no sentence
    expect(await answer(404, undefined)).toBe(false);
    fetched.mockRejectedValueOnce(new TypeError('Network request failed'));
    expect(await confirmReservation!('t1', 'r1')).toBe(false);
    fetched.mockRestore();
    if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  });
});
