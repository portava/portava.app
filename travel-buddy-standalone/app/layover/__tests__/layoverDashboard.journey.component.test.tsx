/**
 * Layover dashboard and the trip around it: the journey card is mounted, below the return card in both postures, and the
 * dashboard neither waits for it nor falls with it.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import LayoverDashboardScreen from '../[id].tsx';
import { getLayoverOverview } from '../../../src/services/layover';

const mockDismissTo = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'sess-1' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  router: { dismissTo: (...a: unknown[]) => mockDismissTo(...a) },
}));
const mockJourney = jest.fn(), mockTie = jest.fn();
jest.mock('../../../src/features/trips/layover/tripLayoverConnections.ts', () => ({
  ...jest.requireActual('../../../src/features/trips/layover/tripLayoverConnections.ts'),
  fetchLayoverJourney: (...a: unknown[]) => mockJourney(...a), tieLayoverToFlights: (...a: unknown[]) => mockTie(...a),
}));

// NOTE: intentional stub: requireActual pulls native-module internals.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));
// NOTE: intentional stub: expo-notifications needs a native runtime.
jest.mock('../../../src/lib/safeNotifications', () => ({
  scheduleLocalNotificationAt: jest.fn(async () => null),
  cancelScheduledNotification: jest.fn(async () => undefined),
  notificationPromptWouldAppear: jest.fn(async () => false),
}));

function mockMark(id: string) {
  const { View } = jest.requireActual('react-native');
  return () => <View testID={id} />;
}
// NOTE: intentional stubs: markers, so that the order on the page can be read. Each card has its own suite.
jest.mock('../../../src/components/layover/LayoverHero', () => ({ LayoverHero: mockMark('hero') }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverSafeReturnCard', () => ({ LayoverSafeReturnCard: mockMark('return-card') }));
// NOTE: see above.
jest.mock('../../../src/components/layover/CanILeaveCard', () => ({ CanILeaveCard: mockMark('can-i-leave') }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverPlanSection', () => ({ LayoverPlanSection: mockMark('plan') }));
// NOTE: intentional stubs: nothing of these is read here.
jest.mock('../../../src/components/layover/LayoverConstraintsCard', () => ({ LayoverConstraintsCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/AirportEssentialsCard', () => ({ AirportEssentialsCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/AirportConditionsCard', () => ({ AirportConditionsCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverRecsSection', () => ({ LayoverRecsSection: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverMapCard', () => ({ LayoverMapCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverPeopleSection', () => ({ LayoverPeopleSection: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverCompassCard', () => ({ LayoverCompassCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverFlightChangeCard', () => ({ LayoverFlightChangeCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverCrewSection', () => ({ LayoverCrewSection: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverCrewLocationCard', () => ({ LayoverCrewLocationCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverDiscoveryCard', () => ({ LayoverDiscoveryCard: () => null }));
// NOTE: intentional stub: the wire of these calls has its own suites; here the screen only needs data to draw.
jest.mock('../../../src/services/layover', () => ({
  getLayoverOverview: jest.fn(async () => ({ ok: true, overview: (global as any).__overview })),
  getRecommendations: jest.fn(async () => ({ ok: true, recommendations: [] })),
  getLayoverBuddies: jest.fn(async () => null),
  getLayoverPresence: jest.fn(async () => ({ sharing: false, count: 0, travelers: [] })),
  getLayoverCrew: jest.fn(async () => null),
  returnToAirportNow: jest.fn(async () => ({ kind: 'offline' })),
}));

const HARD = '2026-09-08T13:40:00.000Z', CERTIFIED = '2026-09-08T10:00:00.000Z';
function overview({ returnFirst = false, status = 'active' } = {}) {
  const certification = { engineVersion: 'v', feasibilityVersion: 'v', inputHash: 'h', computedAt: CERTIFIED, verdict: 'tight', confidence: 'LOW', bufferPercentile: 'p90' };
  const returnState = returnFirst ? 'RETURN_NOW' : 'NORMAL';
  return {
    session: { id: 'sess-1', userId: 'u-1', airportId: 'ap-1', tripId: 't1', arrivalTime: '2026-09-08T08:00:00.000Z', departureTime: '2026-09-08T16:00:00.000Z', boardingTime: null, layoverMinutes: 480, flightType: 'international', wantsToLeave: true, vibeChips: [], manualCity: null, returnReminderAt: null, status, createdAt: CERTIFIED },
    airport: { id: 'ap-1', iataCode: 'BKK', name: 'Suvarnabhumi', city: 'Bangkok', country: 'Thailand', countryCode: 'TH', timezone: 'Asia/Bangkok', lat: 13.68, lng: 100.74, verified: false },
    window: { totalMinutes: 480, usableMinutes: 345, hardReturnTime: HARD, earliestOutTime: CERTIFIED, breakdown: {}, tier: 'half_day', tierLabel: 'Half day', tierBlurb: '', overnight: false, returnState, engineVersion: 'v' },
    advice: { verdict: 'tight', reasons: [], unknowns: [], reasonCodes: [], disclaimer: '', engineVersion: 'v' },
    stops: [], planFit: { neededMin: 0, usableMinutes: 345, fit: 'fits', backByTime: HARD }, share: { enabled: false, othersInCity: 0 }, certification, airportIntelligence: null,
    safeReturn: { safeReturnVersion: 'v', returnState, explorationCollapsed: returnFirst, returnRoutePrimary: returnFirst, primaryAction: 'explore', abortAvailable: true, minutesToHardReturn: 200 },
    offlineBundle: { bundleVersion: 'v', sessionId: 'sess-1', certifiedAt: CERTIFIED, staleAfter: '2026-09-08T10:15:00.000Z', certification, returnDeadline: { hardReturnTime: HARD, hardReturnLocal: '20:40', returnState, bufferMinutes: 95, returnReminderAt: null }, airport: { iataCode: 'BKK' }, stops: [] },
    safeEnvelope: null, returnReminderAt: null, localTimes: { timezone: 'Asia/Bangkok', arrivalLocal: '15:00', departureLocal: '23:00', departureDay: '2026-09-08', hardReturnLocal: '20:40' },
  };
}
const flight = (id: string, designator: string) => ({ id, designator, departureAirport: 'LHR', arrivalAirport: 'BKK', status: 'unknown', bestKnownDeparture: { at: null, basis: 'unknown' }, bestKnownArrival: { at: null, basis: 'unknown' } });
const JOURNEY = {
  trip: { id: 't1', title: 'Islands' }, placement: { status: 'no_leg', arrivalLeg: null, departureLeg: null, stageId: null }, arrivalFlight: flight('in', 'TG911'), departureFlight: flight('out', 'TG203'), candidates: [],
  agreement: { inSync: false, arrival: { flight: '2026-09-08T08:30:00.000Z', layover: '2026-09-08T08:00:00.000Z' }, departure: null },
};

beforeEach(() => {
  (global as any).__overview = overview();
  (getLayoverOverview as jest.Mock).mockClear();
  mockDismissTo.mockClear(); mockTie.mockReset(); mockJourney.mockReset().mockResolvedValue({ state: 'ok', data: JOURNEY });
  (global as any).fetch = jest.fn(async () => { throw new Error('test: no network'); });
});
const open = async () => { await render(<LayoverDashboardScreen />); await waitFor(() => screen.getByTestId('hero')); };
/** The testIDs of the page from top to bottom, the ones this file asks about. */
const order = () => {
  const ids: string[] = [];
  const walk = (n: any): void => { if (Array.isArray(n)) n.forEach(walk); else if (n?.props) { if (n.props.testID) ids.push(n.props.testID); (n.children ?? []).forEach(walk); } };
  walk(screen.toJSON());
  return ids.filter((id) => ['hero', 'return-card', 'can-i-leave', 'plan', 'layover-journey-card'].includes(id));
};

it.each([
  ['with time left', false, ['hero', 'can-i-leave', 'return-card', 'layover-journey-card', 'plan']],
  ['when it is time to go back', true, ['return-card', 'hero', 'can-i-leave', 'layover-journey-card', 'plan']],
])('the trip is below the return card %s', async (_, returnFirst, expected) => {
  (global as any).__overview = overview({ returnFirst: returnFirst as boolean });
  await open();
  await screen.findByText('Part of your trip: Islands');
  expect(mockJourney.mock.calls).toEqual([['sess-1']]);
  expect(order()).toEqual(expected);
});

it('the dashboard does not wait for the trip', async () => {
  mockJourney.mockReturnValue(new Promise(() => {}));
  await open();
  expect(order()).toEqual(['hero', 'can-i-leave', 'return-card', 'plan']);
});

it.each([
  ['fails', () => Promise.reject(new Error('offline'))],
  ['is not known to an older server', () => Promise.resolve({ state: 'unavailable', detail: 'HTTP 404', status: 404 })],
  ['is switched off', () => Promise.resolve({ state: 'off' })],
])('the dashboard stands when the trip %s', async (_, answer) => {
  mockJourney.mockImplementation(answer);
  await open();
  await act(async () => {});
  expect(order().filter((id) => id !== 'layover-journey-card')).toEqual(['hero', 'can-i-leave', 'return-card', 'plan']);
  expect(screen.queryByText(/Part of your trip/)).toBeNull();
});

it('taking the flight\'s times reads the whole dashboard again, on the airport\'s clocks before that', async () => {
  await open();
  await screen.findByText('TG911 lands Tue 8 Sep 2026, 3:30 PM (Bangkok time)');
  expect(getLayoverOverview).toHaveBeenCalledTimes(1);
  mockTie.mockResolvedValue({ state: 'done', status: 200, data: { ...JOURNEY, agreement: { inSync: true, arrival: null, departure: null } } });
  mockJourney.mockResolvedValue({ state: 'ok', data: { ...JOURNEY, agreement: { inSync: true, arrival: null, departure: null } } });
  await fireEvent.press(screen.getByText('Use the flight’s times'));
  await waitFor(() => expect(getLayoverOverview).toHaveBeenCalledTimes(2));
  expect(mockTie.mock.calls).toEqual([['sess-1', { tripId: 't1', arrivalSegmentId: 'in', departureSegmentId: 'out' }]]);
  await waitFor(() => expect(mockJourney).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Use the flight’s times')).toBeNull();
});

it('an ended layover keeps the way back to the trip and offers no change', async () => {
  (global as any).__overview = overview({ status: 'completed' });
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Back to trip Islands' }));
  expect(mockDismissTo).toHaveBeenCalledWith('/trip/t1');
  expect(screen.queryByText('Use the flight’s times')).toBeNull();
});
