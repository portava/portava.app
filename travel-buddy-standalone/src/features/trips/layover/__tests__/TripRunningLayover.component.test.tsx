/**
 * The person's own layover at the top of the trip: which one, where in the journey, until when, and the way in.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { TripRunningLayover } from '../TripRunningLayover.tsx';
import type { TripLayovers } from '../useTripLayovers.ts';
import * as page from './pageFocus.ts';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: (...a: unknown[]) => mockPush(...a) },
  useFocusEffect: (effect: () => void) => jest.requireActual('./pageFocus.ts').useFocusEffect(effect),
}));
beforeEach(() => { mockPush.mockClear(); });

const leg = (id: string, fromLabel: string, toLabel: string) => ({ id, legType: 'flight', fromStageId: null, toStageId: null, fromLabel, toLabel, startsAt: null, endsAt: null });
const none = { status: 'no_leg', arrivalLeg: null, departureLeg: null, stageId: null };
const running = (over: Record<string, unknown> = {}) => ({
  sessionId: 's1', status: 'active', state: 'DETECTED', iata: 'LHR', city: 'London', arrivalTime: '2027-06-02T10:05:00Z', departureTime: '2027-06-02T16:20:00Z',
  timezone: 'Europe/London', connectionKey: 'in:out', placement: none, handedOver: false, ...over,
});
const connection = { key: 'in:out', arrivalSegment: { id: 'in', designator: 'BA286' }, departureSegment: { id: 'out', designator: 'BA1442' } };
const layovers = (read: unknown, stale = false): TripLayovers => ({ read: read as TripLayovers['read'], stale, refresh: jest.fn(), retry: jest.fn() });
const ok = (list: unknown[] | undefined, stale = false) => layovers({ state: 'ok', data: { connections: [connection], degraded: false, degradedReasons: [], running: list } }, stale);
const drawn = () => screen.toJSON();

it.each([
  ['nothing has been read yet', layovers(undefined)],
  ['the feature is off', layovers({ state: 'off' })],
  ['the read failed: the connections card says so, once', layovers({ state: 'unavailable', detail: 'HTTP 503' })],
  ['no layover is running', ok([])],
  ['an older server says nothing about it', ok(undefined)],
])('draws nothing when %s', async (_, state) => {
  await render(<><TripRunningLayover layovers={state} part="now" /><TripRunningLayover layovers={state} part="ahead" /></>);
  expect(drawn()).toBeNull();
});

it('before landing: which layover, between which flights, when it starts and ends on the airport\'s clocks, and the way in', async () => {
  await render(<TripRunningLayover layovers={ok([running()])} />);
  expect(screen.getByText('Layover in London (LHR), between BA286 and BA1442')).toBeTruthy();
  expect(screen.getByText('Starts Wed 2 Jun 2027, 11:05 (London time)')).toBeTruthy();
  expect(screen.getByText('Ends Wed 2 Jun 2027, 17:20 (London time)')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Open layover: Layover in London (LHR), between BA286 and BA1442' }));
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
});

it('once the person has landed only its end is left to say; that they are in it now is the Today card\'s to say', async () => {
  await render(<TripRunningLayover layovers={ok([running({ handedOver: true })])} />);
  expect(screen.getByText('Ends Wed 2 Jun 2027, 17:20 (London time)')).toBeTruthy();
  expect(screen.queryByText(/^Starts/)).toBeNull();
  expect(screen.queryByText(/You are in this layover/)).toBeNull();
  expect(screen.getByText('Open layover')).toBeTruthy();
});

it('names the leg, or the two legs it lies between, and nothing when it has none', async () => {
  const [a, b] = [leg('l1', 'San Francisco', 'London'), leg('l2', 'London', 'Rome')];
  const view = await render(<TripRunningLayover layovers={ok([running({ placement: { status: 'within_leg', arrivalLeg: a, departureLeg: a, stageId: null } })])} />);
  expect(screen.getByText('Part of this leg: San Francisco → London.')).toBeTruthy();
  await view.rerender(<TripRunningLayover layovers={ok([running({ placement: { status: 'between_legs', arrivalLeg: a, departureLeg: b, stageId: 'x' } })])} />);
  expect(screen.getByText('Between two legs: San Francisco → London and London → Rome.')).toBeTruthy();
  for (const status of ['no_leg', 'unknown', 'not_linked', 'flight_removed']) {
    await view.rerender(<TripRunningLayover layovers={ok([running({ placement: { ...none, status } })])} />);
    expect(screen.queryByTestId('trip-running-layover-leg-s1')).toBeNull();
  }
});

it('one typed by hand is there too, without flights and with UTC said when the airport\'s zone is not known', async () => {
  await render(<TripRunningLayover layovers={ok([running({ connectionKey: null, city: null, timezone: null, placement: { ...none, status: 'not_linked' } })])} />);
  expect(screen.getByText('Layover at LHR')).toBeTruthy();
  expect(screen.getByText('Ends Wed 2 Jun 2027, 16:20 UTC')).toBeTruthy();
});

it('several: the one the person is in comes first, the others in the order they begin', async () => {
  const at = (sessionId: string, iata: string, day: string, over = {}) => running({ sessionId, iata, city: null, connectionKey: null, arrivalTime: `2027-06-${day}T10:00:00Z`, ...over });
  await render(<TripRunningLayover layovers={ok([at('c', 'CDG', '20'), at('b', 'FRA', '10'), at('a', 'LHR', '15', { handedOver: true })])} />);
  expect(screen.getAllByText(/^Layover at/).map((x) => x.props.children)).toEqual(['Layover at LHR', 'Layover at FRA', 'Layover at CDG']);
});

it('two quick taps open it once, and it opens again after coming back', async () => {
  await render(<TripRunningLayover layovers={ok([running()])} />);
  const button = screen.getByTestId('trip-running-layover-open-s1');
  await act(async () => { fireEvent.press(button); fireEvent.press(button); });
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
  await act(async () => { page.leave(); });
  await act(async () => { page.comeBack(); });
  await fireEvent.press(button);
  expect(mockPush).toHaveBeenCalledTimes(2);
});

it('an answer from before a failed read still leads into the layover, which works offline', async () => {
  await render(<TripRunningLayover layovers={ok([running({ handedOver: true })], true)} />);
  expect(screen.getByTestId('trip-running-layover-open-s1')).toBeTruthy();
});
