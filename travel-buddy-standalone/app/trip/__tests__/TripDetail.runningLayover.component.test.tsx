/**
 * Trip Detail and the person's own layover: the trip hands over to it at the top of the page, both layover parts of the
 * page live on one read, and coming back from the layover reads it again.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { fetchTripReadiness, loadTripDetail, reloadTrip } from './timing/tripDetailFixture.tsx';
import * as page from '../../../src/features/trips/layover/__tests__/pageFocus.ts';

const mockLayovers = jest.fn(), mockFlights = jest.fn();
jest.mock('../../../src/features/trips/layover/tripLayoverConnections.ts', () => ({
  ...jest.requireActual('../../../src/features/trips/layover/tripLayoverConnections.ts'),
  fetchLayoverConnections: (...a: unknown[]) => mockLayovers(...a), fetchTripFlights: (...a: unknown[]) => mockFlights(...a), airportZone: async () => null,
}));
// NOTE: exhaustive; each is one component, drawn as a word so that the order on the page can be read.
jest.mock('../../../src/features/trips/today/TripTodayCard.tsx', () => ({ TripTodayCard: () => require('react').createElement(require('react-native').Text, null, 'TODAY') }));
// NOTE: exhaustive; see above.
jest.mock('../../../src/features/trips/opportunities/TripFreeTimeCard.tsx', () => ({ TripFreeTimeCard: () => require('react').createElement(require('react-native').Text, null, 'FREE TIME') }));
// NOTE: exhaustive; the press stands for a leg that was added to the trip.
jest.mock('../../../src/features/trips/planning/TripStructureComposer.tsx', () => ({
  TripStructureComposer: ({ onAdded }: { onAdded: (kind: string) => void }) => require('react').createElement(require('react-native').Text, { onPress: () => onAdded('leg') }, 'add a leg'),
}));

const leg = { id: 'l1', legType: 'flight', fromStageId: null, toStageId: null, fromLabel: 'San Francisco', toLabel: 'Rome', startsAt: null, endsAt: null };
const place = (status: string, on: unknown = null) => ({ status, arrivalLeg: on, departureLeg: on, stageId: null });
const flight = (id: string, designator: string) => ({ id, designator, createdBy: 'somebody-else', departureAirport: 'SFO', arrivalAirport: 'LHR', scheduledDepartureAt: null, scheduledArrivalAt: null, status: 'unknown' });
const running = { sessionId: 's1', status: 'active', state: 'DETECTED', iata: 'LHR', city: 'London', arrivalTime: '2027-06-02T10:05:00Z', departureTime: '2027-06-02T16:20:00Z', timezone: 'Europe/London', connectionKey: 'in:out', placement: place('within_leg', leg), handedOver: true };
const ok = (list: unknown[]) => ({ state: 'ok', data: { connections: [{
  key: 'in:out', status: 'detected', unknowns: [], airport: 'LHR', arrivalSegment: flight('in', 'BA286'), departureSegment: flight('out', 'BA1442'), gapMinutes: 375, connectionType: 'unknown', terminalChange: null,
  missedConnection: { risk: 'on_track', slackMinutes: 100, processMinutes: 165, reasons: [] }, session: list.length ? { sessionId: 's1', status: 'active', state: 'DETECTED' } : null, placement: place('within_leg', leg),
}], degraded: false, degradedReasons: [], legs: [leg], running: list } });

let TripDetail: React.ComponentType;
beforeAll(() => {
  TripDetail = loadTripDetail(); // the largest screen of the app
  Object.assign(jest.requireMock('expo-router'), { useFocusEffect: page.useFocusEffect });
}, 120_000);
beforeEach(() => { mockLayovers.mockReset(); mockFlights.mockReset(); fetchTripReadiness.mockResolvedValue({ state: 'off' }); reloadTrip.mockResolvedValue(undefined); });
afterEach(cleanup);
const open = async () => { await render(<TripDetail />); await act(async () => {}); };
const words = (node: any): string[] => (typeof node === 'string' ? [node] : Array.isArray(node) ? node.flatMap(words) : node ? (node.children ?? []).flatMap(words) : []);

it('the layover the person is in stands right under Today, and the whole page asked once', async () => {
  mockLayovers.mockResolvedValue(ok([running]));
  await open();
  const text = words(screen.toJSON());
  const [today, title, freeTime, card] = ['TODAY', 'Layover in London (LHR), between BA286 and BA1442', 'FREE TIME', 'Layovers on this trip'].map((w) => text.indexOf(w));
  expect(title).toBe(today + 1);
  expect(freeTime).toBeGreaterThan(title);
  expect(card).toBeGreaterThan(freeTime);
  expect(mockLayovers.mock.calls).toEqual([['trip-abc']]);
  await fireEvent.press(screen.getByTestId('trip-running-layover-open-s1'));
  expect(jest.requireMock('expo-router').router.push).toHaveBeenCalledWith('/layover/s1');
});

it('after coming back from the layover the page reads it again, and one that was ended is gone from both places', async () => {
  mockLayovers.mockResolvedValueOnce(ok([running])).mockResolvedValue(ok([]));
  await open();
  expect(screen.getByText('Layover: Detected')).toBeTruthy();
  await act(async () => { page.leave(); });
  expect(mockLayovers).toHaveBeenCalledTimes(1);
  await act(async () => { page.comeBack(); });
  expect(mockLayovers).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('trip-running-layover')).toBeNull();
  expect(screen.queryByText('Layover: Detected')).toBeNull();
  expect(screen.getByText('Start this layover')).toBeTruthy();
});

it('a leg that was added is there to choose, after one more read', async () => {
  mockLayovers.mockResolvedValue(ok([]));
  await open();
  await fireEvent.press(screen.getByText('add a leg'));
  expect(mockLayovers).toHaveBeenCalledTimes(2);
});

it('a read that failed is said once on the page, and nothing is said when the feature is off', async () => {
  mockLayovers.mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503', status: 503 });
  await open();
  expect(words(screen.toJSON()).filter((w) => /layover/i.test(w) && /unavailable|couldn/i.test(w))).toEqual(['Layovers unavailable']);
  expect(screen.queryByTestId('trip-running-layover')).toBeNull();
  await cleanup();
  mockLayovers.mockResolvedValue({ state: 'off' });
  await open();
  expect(screen.queryByTestId('trip-running-layover')).toBeNull();
  expect(screen.queryByTestId('trip-layovers-card')).toBeNull();
  expect(screen.queryByTestId('trip-layovers-unavailable')).toBeNull();
});

it('the trip\'s owner may change a flight that somebody else entered', async () => {
  mockLayovers.mockResolvedValue(ok([]));
  mockFlights.mockResolvedValue({ state: 'ok', data: { segments: [flight('in', 'BA286')] } });
  await open();
  await fireEvent.press(screen.getByText('Flights on this trip'));
  await act(async () => {});
  expect(mockFlights.mock.calls).toEqual([['trip-abc']]);
  expect(screen.getByRole('button', { name: 'Remove BA286 from this trip' })).toBeTruthy();
});
