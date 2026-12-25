/**
 * The phone holds "Head back" alerts for a layover. Its own page sets them, and a change of the flight on the trip page can
 * move that layover while its page is not open: then the alerts have to move as well, or the phone says when to head back
 * for a flight that leaves at another time. The card, the list and the alerts are the real ones here; the phone's
 * notifications and the server are not.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { alertName, returnAlertsKey } from '../../../../components/layover/layoverReturnAlerts.ts';
import { TripLayoverConnectionsCard } from '../TripLayoverConnectionsCard.tsx';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
const mockPhone = { schedule: jest.fn(), cancel: jest.fn(), allowed: jest.fn(), ask: jest.fn() };
// NOTE: intentional stub: expo-notifications needs a native runtime.
jest.mock('../../../../lib/safeNotifications.ts', () => ({
  scheduleLocalNotificationAt: (...a: unknown[]) => mockPhone.schedule(...a), cancelScheduledNotification: (...a: unknown[]) => mockPhone.cancel(...a),
  getPermissionsAsync: () => mockPhone.allowed(), requestPermissionsAsync: () => mockPhone.ask(), setNotificationChannelAsync: async () => true,
  iosTimeSensitiveAvailable: () => false, getScheduledNotificationIds: async () => null,
}));
const mockOverview = jest.fn();
// NOTE: intentional stub: the wire of this read has its own suite.
jest.mock('../../../../services/layover.ts', () => ({ getLayoverOverview: (...a: unknown[]) => mockOverview(...a) }));
const mockChange = jest.fn(), mockFlights = jest.fn();
jest.mock('../tripLayoverConnections.ts', () => ({
  ...jest.requireActual('../tripLayoverConnections.ts'), airportZone: async () => 'Europe/London',
  fetchTripFlights: (...a: unknown[]) => mockFlights(...a), changeTripFlightTimes: (...a: unknown[]) => mockChange(...a),
}));

const NOW = Date.parse('2027-06-02T08:00:00Z');
const OLD_BACK = '2027-06-02T14:35:00.000Z', NEW_BACK = '2027-06-02T13:05:00.000Z';
const time = { at: '2027-06-02T16:20:00Z', basis: 'scheduled' };
const flight = (id: string, designator: string) => ({
  id, designator, createdBy: 'me', departureAirport: 'LHR', arrivalAirport: 'FCO', scheduledDepartureAt: time.at, scheduledArrivalAt: '2027-06-02T18:55:00Z', departureTerminal: null,
  arrivalTerminal: null, departureGate: null, arrivalGate: null, status: 'unknown', bestKnownDeparture: time, bestKnownArrival: time,
});
const layover = (sessionId: string) => ({ sessionId, status: 'active', state: null, iata: 'LHR', city: 'London', arrivalTime: null, departureTime: null, timezone: null, connectionKey: null, placement: {}, handedOver: true });
const connection = (sessionId: string) => ({
  key: 'in:out', status: 'detected', unknowns: [], airport: 'LHR', arrivalSegment: flight('in', 'BA286'), departureSegment: flight('out', 'BA1442'), scheduledGapMinutes: 1, gapMinutes: 1,
  connectionType: 'unknown', terminalChange: null, missedConnection: { risk: 'on_track', slackMinutes: 1, processMinutes: 1, reasons: [] }, session: { sessionId, status: 'active', state: null },
});
const overview = (back: string | null, status = 'active') => ({ ok: true, overview: {
  session: { id: 's1', status }, airport: { iataCode: 'LHR' }, localTimes: { hardReturnLocal: '14:05' }, returnAlertPolicy: null,
  offlineBundle: back ? { returnDeadline: { hardReturnTime: back } } : null,
} });
const done = (layovers: unknown, degradedReasons: string[] = []) => ({ state: 'done', status: 200, data: { layovers, degradedReasons } });
const MOVED = done({ updated: 1, notUpdated: 0 }), OPEN_IT = 'Open your layover once, so that your return alerts get the new time.';

/** What the layover's page has set on this phone. */
const alertsFor = (sessionId: string) => AsyncStorage.setItem(returnAlertsKey(sessionId), JSON.stringify({
  version: 1, sessionId, hardReturnTime: OLD_BACK, ids: [`${sessionId}-soon`, `${sessionId}-now`],
  alerts: [{ rung: 'RETURN_SOON', at: '2027-06-02T14:05:00.000Z', loudness: 'actionable' }, { rung: 'RETURN_NOW', at: OLD_BACK, loudness: 'urgent' }],
}));
let clock: jest.SpyInstance;
beforeEach(async () => {
  clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  await AsyncStorage.clear();
  let n = 0;
  mockPhone.schedule.mockReset().mockImplementation(async () => `new-${++n}`);
  mockPhone.cancel.mockReset(); mockPhone.ask.mockReset(); mockPhone.allowed.mockReset().mockResolvedValue({ granted: true });
  mockOverview.mockReset().mockResolvedValue(overview(NEW_BACK));
  mockFlights.mockReset().mockResolvedValue({ state: 'ok', data: { segments: [flight('out', 'BA1442')] } });
  mockChange.mockReset().mockResolvedValue(MOVED);
});
afterEach(() => { clock.mockRestore(); });

async function changeTheFlight({ running = [layover('s1')], connections = [] as unknown[] } = {}) {
  await render(<TripLayoverConnectionsCard tripId="t1" currentUserId="me" load={jest.fn().mockResolvedValue({ state: 'ok', data: { connections, degraded: false, degradedReasons: [], legs: [], running } })} />);
  await fireEvent.press(await screen.findByText('Flights on this trip'));
  await fireEvent.press(await screen.findByTestId('trip-flight-edit-out'));
  await fireEvent.changeText(screen.getByTestId('trip-flight-out-departureLocal'), '2027-06-02 15:50');
  await fireEvent.press(screen.getByTestId('trip-flight-times-save-out'));
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => { setImmediate(r); }); }); // the phone's storage, the layover, and the phone again
  expect(mockChange).toHaveBeenCalledTimes(1);
}
const scheduled = () => mockPhone.schedule.mock.calls.map(([at, content]) => [(at as Date).toISOString(), content.title, content.data.url]);
const cancelled = () => mockPhone.cancel.mock.calls.map((c) => c[0]);

it('the alerts of a layover that moved are set for its new return time, and the old ones are taken back', async () => {
  await alertsFor('s1');
  await changeTheFlight();
  expect(mockOverview.mock.calls).toEqual([['s1']]);
  expect(cancelled()).toEqual(['s1-soon', 's1-now']);
  expect(scheduled()).toEqual([
    ['2027-06-02T12:35:00.000Z', 'Head back to LHR soon', '/layover/s1'], [NEW_BACK, 'Head back to LHR now', '/layover/s1'],
  ]);
  expect(screen.queryByText(OPEN_IT)).toBeNull();
  expect(JSON.parse((await AsyncStorage.getItem(returnAlertsKey('s1')))!).hardReturnTime).toBe(NEW_BACK);
});

it('every layover of the person on this trip that has alerts is looked at, and none that has not', async () => {
  await alertsFor('s2');
  await changeTheFlight({ running: [layover('s1')], connections: [connection('s2')] });
  expect(mockOverview.mock.calls).toEqual([['s2']]);
  expect(scheduled()).toHaveLength(2);
});

it('without alerts nothing is asked, set or said', async () => {
  await changeTheFlight();
  expect([mockOverview, mockPhone.schedule, mockPhone.allowed, mockPhone.ask].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
  expect(screen.queryByText(OPEN_IT)).toBeNull();
});

it('permission is never asked for, also when it was taken back', async () => {
  await alertsFor('s1');
  mockPhone.allowed.mockResolvedValue({ granted: false, status: 'denied' });
  await changeTheFlight();
  expect(mockPhone.ask).not.toHaveBeenCalled();
  expect(mockPhone.schedule).not.toHaveBeenCalled();
});

it('a layover that is over keeps no alerts', async () => {
  await alertsFor('s1');
  mockOverview.mockResolvedValue(overview(NEW_BACK, 'completed'));
  await changeTheFlight();
  expect(cancelled()).toEqual(['s1-soon', 's1-now', alertName('s1', 'RETURN_SOON'), alertName('s1', 'RETURN_NOW')]); // also by the names that alerts have now, because this phone cannot say what it holds
  expect(mockPhone.schedule).not.toHaveBeenCalled();
});

it.each([
  ['no layover of the person moved', done({ updated: 0, notUpdated: 1 })],
  ['the change was refused', { state: 'refused', status: 400, reason: 'invalid_payload', detail: 'No.' }],
  ['the change was never sent', { state: 'unavailable', detail: 'not signed in', sent: false }],
])('nothing is touched when %s', async (_, answer) => {
  await alertsFor('s1');
  mockChange.mockResolvedValue(answer);
  await changeTheFlight();
  expect(mockOverview).not.toHaveBeenCalled();
});

it.each([
  ['the answer was lost', { state: 'unavailable', detail: 'offline' }],
  ['the server could not look at the layovers', done({ updated: 0, notUpdated: 0 }, ['layovers_unreadable'])],
])('when nobody can say whether it moved, because %s, the alerts are set by what the layover has', async (_, answer) => {
  await alertsFor('s1');
  mockChange.mockResolvedValue(answer);
  await changeTheFlight();
  expect(scheduled()).toHaveLength(2);
});

it.each([
  ['the layover cannot be read', () => mockOverview.mockResolvedValue({ ok: false, reason: 'unreachable', message: '', retryable: true })],
  ['the read breaks', () => mockOverview.mockRejectedValue(new Error('offline'))],
  ['it has no return time now', () => mockOverview.mockResolvedValue(overview(null))],
  ['the phone does not take the alert', () => mockPhone.schedule.mockResolvedValue(null)],
])('it is said what to do when %s', async (_, broken) => {
  await alertsFor('s1');
  broken();
  await changeTheFlight();
  expect(screen.getByText('Times saved. Your layover now has the new times.')).toBeTruthy();
  expect(screen.getByText(OPEN_IT)).toBeTruthy();
});
