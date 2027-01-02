/**
 * Somebody else on the trip has moved or cancelled a flight of a layover that runs. The layover does not move with it, so
 * everything on its page is about the old time. What this file asks of the real page, with its real countdown, return card
 * and answer to "Can I leave?": that the first thing on it says so, that it moves nothing under a person who is reading,
 * and that it goes only when the numbers below really are the new ones.
 */
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import LayoverDashboardScreen from '../[id].tsx';
import { getLayoverOverview, updateLayoverSession } from '../../../src/services/layover';
import * as page from '../../../src/features/trips/layover/__tests__/pageFocus.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'sess-1' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  router: { dismissTo: jest.fn() },
  useFocusEffect: (effect: () => void) => jest.requireActual('../../../src/features/trips/layover/__tests__/pageFocus.ts').useFocusEffect(effect),
}));
const mockJourney = jest.fn(), mockTie = jest.fn(), mockSend = jest.fn();
jest.mock('../../../src/features/trips/shared/tripApi.ts', () => ({ ...jest.requireActual('../../../src/features/trips/shared/tripApi.ts'), sendTripWrite: (...a: unknown[]) => mockSend(...a) }));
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
  scheduleLocalNotificationAt: jest.fn(async () => null), cancelScheduledNotification: jest.fn(async () => undefined), notificationPromptWouldAppear: jest.fn(async () => false),
}));
// NOTE: intentional stubs: the sections below the numbers. Each has its own suite.
jest.mock('../../../src/components/layover/LayoverConstraintsCard', () => ({ LayoverConstraintsCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/AirportEssentialsCard', () => ({ AirportEssentialsCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/AirportConditionsCard', () => ({ AirportConditionsCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverPlanSection', () => ({ LayoverPlanSection: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverRecsSection', () => ({ LayoverRecsSection: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverMapCard', () => ({ LayoverMapCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverPeopleSection', () => ({ LayoverPeopleSection: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverCompassCard', () => ({ LayoverCompassCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverCrewSection', () => ({ LayoverCrewSection: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverCrewLocationCard', () => ({ LayoverCrewLocationCard: () => null }));
// NOTE: see above.
jest.mock('../../../src/components/layover/LayoverDiscoveryCard', () => ({ LayoverDiscoveryCard: () => null }));
// NOTE: intentional stub: the wire of these calls has its own suites; here the screen only needs data to draw.
jest.mock('../../../src/services/layover', () => ({
  getLayoverOverview: jest.fn(),
  getRecommendations: jest.fn(async () => ({ ok: true, recommendations: [] })),
  getLayoverBuddies: jest.fn(async () => null),
  getLayoverPresence: jest.fn(async () => ({ sharing: false, count: 0, travelers: [] })),
  getLayoverCrew: jest.fn(async () => null),
  returnToAirportNow: jest.fn(async () => ({ kind: 'offline' })),
  updateLayoverSession: jest.fn(),
}));

const NOW = '2027-06-02T11:00:00.000Z'; // 12:00 in London
const LANDS = '2027-06-02T10:05:00.000Z';
/** What the server certifies for a next flight: at 17:20 the way back starts at 15:35, at 15:50 already at 14:05. */
const OLD = { ends: '2027-06-02T16:20:00.000Z', endsLocal: '17:20', back: '2027-06-02T14:35:00.000Z', backLocal: '15:35', left: '3h 35m' };
const NEW = { ends: '2027-06-02T14:50:00.000Z', endsLocal: '15:50', back: '2027-06-02T13:05:00.000Z', backLocal: '14:05', left: '2h 5m' };

function overview(times: typeof OLD, { returnFirst = false, status = 'active' } = {}) {
  const certification = { engineVersion: 'v', feasibilityVersion: 'v', inputHash: times.ends, computedAt: NOW, verdict: 'yes', confidence: 'MEDIUM', bufferPercentile: 'p90' };
  const returnState = returnFirst ? 'RETURN_NOW' : 'NORMAL', airport = { iataCode: 'LHR', name: 'Heathrow Airport', city: 'London', country: 'United Kingdom', timezone: 'Europe/London', lat: 51.47, lng: -0.45, terminalInfo: null };
  const none = { available: false, value: null, reason: 'none' };
  return { ok: true, overview: {
    session: { id: 'sess-1', userId: 'u-1', airportId: 'ap-1', tripId: 't1', arrivalTime: LANDS, departureTime: times.ends, boardingTime: null, layoverMinutes: 375, flightType: 'international', immigrationRequired: true, checkedBags: false, loungeAccess: false, wantsToLeave: true, comfortLevel: 'moderate', vibeChips: [], manualAirportName: null, manualCity: null, manualCountry: null, manualIata: null, canonicalCityId: null, shareCityStatus: false, returnReminderAt: null, status, createdAt: NOW },
    airport: { id: 'ap-1', countryCode: 'GB', verified: true, ...airport },
    window: { totalMinutes: 375, exitDelayMin: 40, returnBufferMin: 105, usableMinutes: 195, hardReturnTime: times.back, earliestOutTime: LANDS, breakdown: { baseBuffer: 60, immigrationExtra: 20, bagsExtra: 0, trafficExtra: 0, timeOfDayExtra: 0, totalBuffer: 80, exitDelay: 40 }, tier: 'quick_city', tierLabel: 'Quick bite', tierBlurb: 'Enough for one thing.', overnight: false, returnState, engineVersion: 'v' },
    advice: { verdict: 'yes', reasons: [`Your next flight leaves at ${times.endsLocal}.`], unknowns: [], reasonCodes: [], disclaimer: '', engineVersion: 'v' },
    stops: [], planFit: { totalPlannedMin: 0, returnTravelMin: 0, neededMin: 0, usableMinutes: 195, fitsWindow: true, fit: 'fits', unstatedTravelStops: 0, unstatedDurationStops: 0, neededMinIsLowerBound: false, overflowMin: 0, backByTime: times.back },
    share: { enabled: false, othersInCity: 0 }, certification, airportIntelligence: null,
    safeReturn: { safeReturnVersion: 'v', returnState, explorationCollapsed: returnFirst, returnRoutePrimary: returnFirst, pinTerminalContext: false, notifyCrew: false, offerRecoveryHelp: false, primaryAction: 'explore', abortAvailable: true, minutesToHardReturn: 215 },
    offlineBundle: { bundleVersion: 'v', sessionId: 'sess-1', certifiedAt: NOW, staleAfter: '2027-06-02T11:15:00.000Z', certification, returnDeadline: { hardReturnTime: times.back, hardReturnLocal: times.backLocal, returnState, bufferMinutes: 105, returnReminderAt: null }, airport, stops: [], mapGeometry: none, route: none, flightStatus: none, crewMeetingPoint: none, translationPhrases: none },
    safeEnvelope: null, returnReminderAt: null, localTimes: { timezone: 'Europe/London', arrivalLocal: '11:05', departureLocal: times.endsLocal, departureDay: '2027-06-02', hardReturnLocal: times.backLocal, earliestOutLocal: '11:45', airportNow: NOW },
  } };
}
const at = (iso: string | null) => ({ at: iso, basis: iso ? 'scheduled' : 'unknown' });
/** The journey as the server sees it: `leaves` is what the trip says of the next flight, `ends` what the layover counts with. */
const journey = ({ leaves = OLD.ends, lands = LANDS, status = 'unknown', ends = OLD.ends, candidates = [] as unknown[] } = {}) => ({ state: 'ok', data: {
  trip: { id: 't1', title: 'Rome & Florence' }, placement: { status: 'no_leg', arrivalLeg: null, departureLeg: null, stageId: null }, candidates,
  arrivalFlight: { id: 'in', tripId: 't1', designator: 'BA286', departureAirport: 'SFO', arrivalAirport: 'LHR', status: 'unknown', bestKnownDeparture: at(null), bestKnownArrival: at(lands) },
  departureFlight: { id: 'out', tripId: 't1', designator: 'BA560', departureAirport: 'LHR', arrivalAirport: 'FCO', status, bestKnownDeparture: at(leaves), bestKnownArrival: at(null) },
  agreement: { inSync: leaves === ends && lands === LANDS, arrival: { flight: lands, layover: LANDS }, departure: { flight: leaves, layover: ends } },
} });
const MOVED = journey({ leaves: NEW.ends }), LATER = '2027-06-02T17:05:00.000Z';
const EARLIER = 'BA560 now leaves at 3:50 PM, not at 5:20 PM.';

const reads = getLayoverOverview as jest.Mock;
let spoken: jest.SpyInstance;
beforeEach(async () => {
  jest.useFakeTimers({ now: new Date(NOW) });
  await AsyncStorage.clear();
  reads.mockReset().mockImplementation(async () => overview(OLD));
  mockTie.mockReset(); mockSend.mockReset(); mockJourney.mockReset().mockResolvedValue(MOVED);
  jest.mocked(updateLayoverSession).mockReset();
  spoken = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  (global as any).fetch = jest.fn(async () => { throw new Error('test: no network'); });
});
afterEach(() => { spoken.mockRestore(); jest.useRealTimers(); });

const quiet = () => act(async () => {});
const later = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); await quiet(); };
const open = async () => { const v = await render(<LayoverDashboardScreen />); await quiet(); await quiet(); return v; };
const words = (n: any): string[] => (typeof n === 'string' ? [n] : Array.isArray(n) ? n.flatMap(words) : n ? (n.children ?? []).flatMap(words) : []);
/** What stands on the page under the bar with its name. */
const underTheBar = () => { const all = words(screen.toJSON()); return all.slice(all.indexOf('Layover') + 1); };
const scrollTo = (y: number) => fireEvent.scroll(screen.getByTestId('layover-page'), { nativeEvent: { contentOffset: { x: 0, y } } });
const useNewTime = () => fireEvent.press(screen.getByText('Use the new time'));
const inPlace = () => within(screen.getByTestId('layover-page')).queryByText(EARLIER) !== null;
const overThePage = () => { const box = screen.queryByTestId('layover-over-the-page'); return box !== null && within(box).queryByText(EARLIER) !== null; };

it.each([['with time left', false], ['when it is time to go back, above the return card too', true]])('the next flight leaves earlier: that is the first thing on the page, %s', async (_, returnFirst) => {
  reads.mockImplementation(async () => overview(OLD, { returnFirst: returnFirst as boolean }));
  await open();
  expect(underTheBar().slice(0, 3)).toEqual([EARLIER, 'The countdown below still uses the old time.', 'Use the new time']);
  expect(screen.getByTestId('layover-flight-warning-urgent')).toBeTruthy();
  expect(screen.getByText(OLD.left)).toBeTruthy(); // and this is why
  expect(mockJourney.mock.calls).toEqual([['sess-1']]); // the card further down shares the read
  expect(screen.getByText('The flight and this layover have different times')).toBeTruthy();
  expect(screen.queryByText('Use the flight’s times')).toBeNull(); // offered once on the page
});

it('"Use the new time" takes it over, and the warning stands until the page\'s own numbers are the new ones', async () => {
  await open();
  let readAgain!: (v: unknown) => void;
  reads.mockReturnValue(new Promise((r) => { readAgain = r; }));
  mockTie.mockResolvedValue({ state: 'done', status: 200, data: journey({ leaves: NEW.ends, ends: NEW.ends }).data });
  mockJourney.mockResolvedValue(journey({ leaves: NEW.ends, ends: NEW.ends }));
  const button = screen.getByText('Use the new time');
  await act(async () => { fireEvent.press(button); fireEvent.press(button); });
  await quiet();
  expect(mockTie.mock.calls).toEqual([['sess-1', { tripId: 't1', arrivalSegmentId: 'in', departureSegmentId: 'out' }]]);
  expect(reads).toHaveBeenCalledTimes(2);

  expect(screen.getByText(OLD.left)).toBeTruthy(); // the page still counts with 17:20 ...
  expect(underTheBar().slice(0, 3)).toEqual([EARLIER, 'The countdown below still uses the old time.', 'Saved. Reading the new times for this page.']); // ... and says so

  await act(async () => { readAgain(overview(NEW)); });
  await quiet();
  expect(screen.queryByText(EARLIER)).toBeNull();
  expect(screen.getByText(NEW.left)).toBeTruthy();
  expect(screen.queryByText(OLD.left)).toBeNull();
  expect(words(screen.toJSON()).filter((w) => /17:20|15:35|3:35/.test(w))).toEqual([]);
  expect(screen.getByText('Your next flight leaves at 15:50.', { exact: false })).toBeTruthy();
  const done = 'Done. This layover now runs from 11:05 AM to 3:50 PM.';
  expect(screen.getByText(done)).toBeTruthy();
  expect(spoken.mock.calls.map((c) => c[0])).toEqual([`${EARLIER} The countdown below still uses the old time.`, done]);
});

it.each([
  ['a refusal in the server\'s words', { state: 'refused', status: 400, reason: 'already_departed', detail: 'That flight has already left.' }, 'That flight has already left.', 1],
  ['that it is not certain, and reads what is stored', { state: 'unavailable', detail: 'offline' }, 'We could not confirm this change. Check it before you try again.', 2],
  ['the same when the layover ended meanwhile, and reads the page again at once', { state: 'refused', status: 409, reason: 'session_not_active', detail: 'This layover is over.' }, 'This layover is over.', 2],
])('when saving fails the warning says %s, and stays', async (_, answer, said, pageReads) => {
  await open();
  mockTie.mockResolvedValue(answer);
  await useNewTime();
  await quiet();
  expect(underTheBar().slice(0, 4)).toEqual([EARLIER, 'The countdown below still uses the old time.', 'Use the new time', said]);
  expect(words(screen.toJSON()).filter((w) => w === said)).toHaveLength(1); // not on the card as well
  expect(reads).toHaveBeenCalledTimes(pageReads);
  expect(screen.getByText(OLD.left)).toBeTruthy();
});

it('the next flight is cancelled: said first, with the time the page still counts to, and nothing to take over', async () => {
  mockJourney.mockResolvedValue(journey({ status: 'cancelled' }));
  await open();
  expect(underTheBar().slice(0, 2)).toEqual(['BA560 is cancelled in your trip.', 'The countdown below still runs to 5:20 PM.']);
  expect(screen.getByTestId('layover-flight-warning-urgent')).toBeTruthy();
  expect(screen.queryByText('Use the new time')).toBeNull();
});

it.each([
  ['the trip has a later time for the next flight: only what each of them counts with', { leaves: LATER }, ['In your trip BA560 leaves at 6:05 PM. This layover counts with 5:20 PM.', 'Use 6:05 PM']],
  ['also on another day', { leaves: '2027-06-03T06:10:00.000Z' }, ['In your trip BA560 leaves on Thu 3 Jun at 7:10 AM. This layover counts with Wed 2 Jun at 5:20 PM.', 'Use Thu 3 Jun at 7:10 AM']],
  ['the arriving flight has another time', { lands: '2027-06-02T10:45:00.000Z' }, ['BA286 was due to land at 11:45 AM, not at 11:05 AM.', 'This page still uses the old time.', 'Use the new time']],
  ['both', { leaves: LATER, lands: '2027-06-02T10:45:00.000Z' }, ['In your trip BA560 leaves at 6:05 PM. This layover counts with 5:20 PM. BA286 was due to land at 11:45 AM, not at 11:05 AM.', 'This page still uses the old time.', 'Use the trip’s times']],
])('%s, in the same place, calmer', async (_, change, words) => {
  mockJourney.mockResolvedValue(journey(change));
  await open();
  expect(underTheBar().slice(0, words.length + 1)).toEqual([...words, 'LHR']); // and nothing else before the page itself
  expect(screen.getByTestId('layover-flight-warning-calm')).toBeTruthy();
});

describe('a new flight is confirmed and its time is entered, and the trip still has the old one', () => {
  /** The page counts with 18:05 now, which is the new flight's. 17:20 was there before the first report. */
  const NEXT = { ...OLD, ends: '2027-06-02T17:05:00.000Z', endsLocal: '18:05' };
  const rebooked = (before = OLD.ends, state = 'RECOVERY') => { const o = overview(NEXT); (o.overview as any).disruption = { status: 'known', state, source: 'ledger', reportedBy: 'traveller', recordedAt: NOW, baselineDepartureTime: before, recovery: null }; return o; };
  const trip = (more: object = {}) => mockJourney.mockResolvedValue(journey({ ends: NEXT.ends, ...more }));

  it('the trip\'s old hour is stated, without an alarm and without a button that would bring it back', async () => {
    reads.mockImplementation(async () => rebooked()); trip();
    await open();
    expect(underTheBar().slice(0, 3)).toEqual(['In your trip BA560 leaves at 5:20 PM. This layover counts with 6:05 PM.', 'Your trip still has the time of your old flight.', 'LHR']);
    expect(screen.getByTestId('layover-flight-warning-calm')).toBeTruthy();
    expect(screen.queryByText(/^Use /)).toBeNull(); // on the trip's card neither
  });

  it('a cancellation in the trip is the old flight\'s, and the countdown is said to be the new one\'s', async () => {
    reads.mockImplementation(async () => rebooked()); trip({ status: 'cancelled' });
    await open();
    expect(underTheBar().slice(0, 2)).toEqual(['BA560 is cancelled in your trip.', 'A new flight is recorded here. The countdown below runs to 6:05 PM.']);
    expect(screen.getByTestId('layover-flight-warning-calm')).toBeTruthy();
  });

  it('the connection to the old flight is not called missed again, and what is new about the first flight still is said', async () => {
    reads.mockImplementation(async () => rebooked()); trip({ lands: '2027-06-02T16:25:00.000Z' });
    await open();
    expect(underTheBar()[0]).toBe('BA286 now lands at 5:25 PM, not at 11:05 AM.');
    expect(screen.queryByText(/missed/)).toBeNull();
    expect(screen.queryByText(/^Use /)).toBeNull();
  });

  it.each([
    ['when the trip has yet another time', () => rebooked('2027-06-02T09:00:00.000Z')], // not the hour from before the first report
    ['when only a delay is recorded', () => rebooked(OLD.ends, 'DELAYED')],
  ])('the alarm and the button stay %s', async (_, read) => {
    reads.mockImplementation(async () => read()); trip();
    await open();
    expect(screen.getByTestId('layover-flight-warning-urgent')).toBeTruthy();
    expect(screen.getByText('Use the new time')).toBeTruthy();
  });
});

it.each([
  ['the one it is tied to too', 'BA560', {}],
  ['also when only the first is tied', 'your next flight', { departureFlight: null, agreement: { inSync: false, arrival: { flight: '2027-06-02T16:47:00.000Z', layover: LANDS }, departure: null } }],
])('the first flight lands when the next one has left: the connection is missed, and no time is offered that the server would not take, %s', async (_, next, over) => {
  const j = journey({ lands: '2027-06-02T16:47:00.000Z' });
  mockJourney.mockResolvedValue({ ...j, data: { ...j.data, ...over } });
  await open();
  expect(underTheBar().slice(0, 3)).toEqual([`BA286 now lands at 5:47 PM, after ${next} leaves at 5:20 PM. This connection is missed.`, 'The countdown below still runs to 5:20 PM.', 'LHR']);
  expect(screen.getByTestId('layover-flight-warning-urgent')).toBeTruthy();
  expect(screen.queryByText(/^Use /)).toBeNull(); // on the card further down neither
});

describe('"Flight time changed?" is an answer about the flight', () => {
  /** 15 minutes before what the layover and the trip counted with. */
  const SOONER = { ends: '2027-06-02T16:05:00.000Z', endsLocal: '17:05', back: '2027-06-02T14:20:00.000Z', backLocal: '15:20', left: '3h 20m' };
  const patch = () => jest.mocked(updateLayoverSession).mock;
  const replan = { ran: false, reason: 'window_unchanged', detail: '' };
  const said = 'That would leave your times exactly as they are.'; // the card's answer to the change of the layover
  /** Afterwards the layover and, when it was told, the trip have the new time. */
  const stored = (inTrip: string, now = SOONER) => { reads.mockImplementation(async () => overview(now)); mockJourney.mockResolvedValue(journey({ leaves: inTrip, ends: now.ends })); };
  const none = (id: string) => screen.queryByTestId(id) === null;
  beforeEach(() => { mockJourney.mockResolvedValue(journey()); jest.mocked(updateLayoverSession).mockImplementation(async () => { stored(OLD.ends); return { session: {}, replan } as any; }); });

  it('the layover has it first, then the trip, and nothing on the page contradicts the person at any moment', async () => {
    let answer!: (v: unknown) => void;
    mockSend.mockImplementation(() => new Promise((r) => { answer = (v) => { stored(SOONER.ends); r(v); }; }));
    await open();
    await act(async () => { void fireEvent.press(screen.getByText('15m earlier')); }); // its answer comes later
    await quiet();
    expect(patch().calls).toEqual([['sess-1', { departureTime: SOONER.ends }]]);
    expect(mockSend.mock.calls.map((c) => c.slice(0, 3))).toEqual([['POST', '/api/trips/t1/flight-segments/out/status', { estimatedDepartureLocal: '2027-06-02T17:05' }]]);
    expect(patch().invocationCallOrder[0]).toBeLessThan(mockSend.mock.invocationCallOrder[0]!);
    // The page has the new time and the card its answer while the trip still has the old one.
    for (const shown of [SOONER.left, said]) expect(screen.getByText(shown)).toBeTruthy();
    expect([underTheBar()[0], none('layover-journey-times')]).toEqual(['LHR', true]);
    await act(async () => { answer({ state: 'done', status: 200, data: { ok: true } }); });
    await quiet();
    expect([underTheBar()[0], none('layover-journey-times'), none('flight-change-trip')]).toEqual(['LHR', true, true]);
    expect(screen.getByText(said)).toBeTruthy();
    expect(spoken).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', { state: 'refused', status: 409, reason: 'TRIP_FLIGHT_STATUS_STALE', detail: 'HTTP 409' }, 'This layover has the new time. In your trip BA560 still has the old one.'],
    ['not confirmed', { state: 'unavailable', detail: 'offline' }, 'This layover has the new time. We could not confirm it for your trip, where BA560 may still have the old one.'],
  ])('when the trip could not be told (%s) the card says so, and the later time in the trip is not pressed on the person', async (_, answer, words) => {
    mockSend.mockResolvedValue(answer);
    await open();
    await fireEvent.press(screen.getByText('15m earlier'));
    await quiet(); await quiet();
    expect(screen.getByTestId('flight-change-trip').props.children).toBe(words);
    expect(screen.getByText(said)).toBeTruthy();
    expect(underTheBar().slice(0, 3)).toEqual(['In your trip BA560 leaves at 5:20 PM. This layover counts with 5:05 PM.', 'Use 5:20 PM', 'LHR']);
    expect(screen.getByTestId('layover-flight-warning-calm')).toBeTruthy();
    // The next answer is about the next press.
    mockSend.mockResolvedValue({ state: 'done', status: 200, data: {} });
    await fireEvent.press(screen.getByText('+15m'));
    await quiet();
    expect(screen.queryByTestId('flight-change-trip')).toBeNull();
  });

  it('when the trip has the time and only the Safe Return timer could not be checked, the card says that, and the trip counts as told', async () => {
    const timer = 'This flight is saved. Your Safe Return timer could not be checked against it. Go by the return time of your layover.';
    mockSend.mockImplementation(async () => { stored(SOONER.ends); return { state: 'done', status: 503, data: { ok: false, outcome: { recorded: true } }, warning: timer }; });
    await open();
    await fireEvent.press(screen.getByText('15m earlier'));
    await quiet(); await quiet();
    expect(screen.getByTestId('flight-change-trip').props.children).toBe(timer);
    expect([underTheBar()[0], none('layover-journey-times')]).toEqual(['LHR', true]);
  });

  it('a later time that the trip could not be told is not contradicted either: what the trip has is said to be the trip\'s', async () => {
    const LATER = { ends: '2027-06-02T16:50:00.000Z', endsLocal: '17:50', back: '2027-06-02T15:05:00.000Z', backLocal: '16:05', left: '4h 5m' };
    jest.mocked(updateLayoverSession).mockImplementation(async () => { stored(OLD.ends, LATER); return { session: {}, replan } as any; });
    mockSend.mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503', status: 503 });
    await open();
    await fireEvent.press(screen.getByText('+30m'));
    await quiet(); await quiet();
    expect(underTheBar().slice(0, 3)).toEqual(['In your trip BA560 leaves at 5:20 PM. This layover counts with 5:50 PM.', 'Use 5:20 PM', 'LHR']);
    expect(screen.getByTestId('layover-flight-warning-urgent')).toBeTruthy(); // it is the earlier of the two all the same
  });

  it('says beforehand that the trip gets the new time too, where there is a flight to tell', async () => {
    const promise = /Your trip gets the new time too\./;
    await open();
    expect(screen.getByText(promise)).toBeTruthy();
    await screen.unmount();
    mockJourney.mockResolvedValue(journey({ status: 'cancelled' }));
    await open();
    expect(screen.getByText(/work out again how much time you have, when you must be back/)).toBeTruthy();
    expect(screen.queryByText(promise)).toBeNull();
  });

  it('a layover that was not changed says nothing to the trip', async () => {
    jest.mocked(updateLayoverSession).mockRejectedValue(new Error('HTTP 400'));
    await open();
    await fireEvent.press(screen.getByText('15m earlier'));
    await quiet();
    expect(screen.getByText('That change could not be saved. Please try again.')).toBeTruthy();
    expect(mockSend).not.toHaveBeenCalled();
  });

  const without = (over: Record<string, unknown>) => { const j = journey(); return { ...j, data: { ...j.data, ...over } }; };
  it.each([
    ['no next flight is tied', without({ departureFlight: null })],
    ['the tied one is cancelled, so the person means another', journey({ status: 'cancelled' })],
    ['it is in no trip', without({ trip: null, arrivalFlight: null, departureFlight: null })],
    ['the trip could not be read', { state: 'unavailable', detail: 'HTTP 503', status: 503 }],
  ])('%s: only the layover is changed, as before', async (_, answer) => {
    mockJourney.mockResolvedValue(answer);
    await open();
    await fireEvent.press(screen.getByText('+30m'));
    await quiet();
    expect(patch().calls).toHaveLength(1);
    expect(mockSend).not.toHaveBeenCalled();
    expect(screen.queryByTestId('flight-change-trip')).toBeNull();
  });

  it('a time that comes twice on the clocks of that airport is not sent, because it could be stored as the other one', async () => {
    const night = '2027-10-31T00:45:00.000Z'; // 01:45, and an hour later 01:45 again
    reads.mockImplementation(async () => overview({ ...OLD, ends: night }));
    mockJourney.mockResolvedValue(journey({ leaves: night, ends: night }));
    await open();
    await fireEvent.press(screen.getByText('15m earlier'));
    await quiet();
    expect(mockSend).not.toHaveBeenCalled();
    expect(screen.getByTestId('flight-change-trip').props.children).toBe('This layover has the new time. In your trip BA560 still has the old one.');
  });
});

it('without a network a tap leaves the whole live page as it is, and what became of it is said where it was tapped', async () => {
  const candidates = [{ tripId: 't1', tripTitle: null, arrivalSegment: journey().data.arrivalFlight, departureSegment: { ...journey().data.departureFlight, id: 'az', designator: 'AZ201' } }];
  mockJourney.mockResolvedValue(journey({ candidates }));
  await open();
  const before = words(screen.toJSON());
  expect(before).toContain(OLD.left);
  const offline = { state: 'unavailable', detail: 'offline' }, asked = reads.mock.calls.length;
  reads.mockResolvedValue({ ok: false, reason: 'unreachable', message: 'We couldn\'t reach Rumazi.', retryable: true });
  mockTie.mockResolvedValue(offline); mockJourney.mockResolvedValue(offline);
  await fireEvent.press(screen.getByText('Attach'));
  await quiet(); await quiet();
  expect(reads.mock.calls.length).toBe(asked + 1); // it may be stored: the page looked
  const added = words(screen.toJSON()).filter((w) => !before.includes(w));
  expect(added).toEqual(['We could not confirm this change. Check it before you try again.', "We couldn't check this layover's trip just now.", 'Try again']);
  expect(before.filter((w) => !words(screen.toJSON()).includes(w))).toEqual([]);
  expect(within(screen.getByTestId('layover-journey-offer-in-az')).getByText(/We could not confirm this change/)).toBeTruthy();
});

it.each([
  ['the times agree', journey(), {}],
  ['the layover is over', MOVED, { status: 'completed' }],
  ['the journey cannot be read', { state: 'unavailable', detail: 'HTTP 503', status: 503 }, {}],
  ['the feature is off', { state: 'off' }, {}],
])('nothing stands there when %s', async (_, answer, over) => {
  reads.mockImplementation(async () => overview(OLD, over));
  mockJourney.mockResolvedValue(answer);
  await open();
  expect(underTheBar()[0]).not.toMatch(/BA560|BA286/);
  expect(screen.queryByText('Use the new time')).toBeNull();
  expect(spoken).not.toHaveBeenCalled();
});

it('on the way back to the airport it still warns, and offers nothing the server refuses', async () => {
  reads.mockImplementation(async () => overview(OLD, { status: 'returning' }));
  await open();
  expect(within(screen.getByTestId('layover-page')).getByText(EARLIER)).toBeTruthy();
  expect(screen.getByText('This page still uses the old time.')).toBeTruthy(); // there is no countdown any more
  expect(screen.queryByText('Use the new time')).toBeNull();
});

it('a page that is left open finds out by itself, within a minute, and says it once', async () => {
  mockJourney.mockResolvedValue(journey());
  await open();
  expect(screen.queryByText(EARLIER)).toBeNull();
  mockJourney.mockResolvedValue(MOVED);
  await later(60_000);
  expect(underTheBar()[0]).toBe(EARLIER);
  await later(180_000);
  expect(mockJourney.mock.calls.length).toBeGreaterThan(3);
  expect(spoken).toHaveBeenCalledTimes(1);
  await act(async () => { page.leave(); });
  const asked = mockJourney.mock.calls.length;
  await later(180_000);
  expect(mockJourney).toHaveBeenCalledTimes(asked); // nobody sees the page: nothing is asked
  await act(async () => { page.comeBack(); });
  expect(mockJourney).toHaveBeenCalledTimes(asked + 1);
});

describe('it comes while the page is already being read', () => {
  /** The first words inside what scrolls: whatever is put above them moves everything. */
  const first = () => within(screen.getByTestId('layover-page')).getAllByText(/./)[0]!.props.children;
  async function arrive() {
    expect(first()).toBe('LHR');
    mockJourney.mockResolvedValue(MOVED);
    await later(60_000);
  }

  it('at the top of the page it takes its place', async () => {
    mockJourney.mockResolvedValue(journey());
    await open();
    await arrive();
    expect([inPlace(), overThePage()]).toEqual([true, false]);
  });

  it('on a scrolled page it lies over the top and moves nothing, and takes its place when the page is back at its top', async () => {
    mockJourney.mockResolvedValue(journey());
    await open();
    await scrollTo(900);
    await arrive();
    expect(first()).toBe('LHR');
    expect([inPlace(), overThePage()]).toEqual([false, true]);
    expect(underTheBar()[0]).toBe(EARLIER);
    await scrollTo(400);
    expect([inPlace(), overThePage()]).toEqual([false, true]);
    await scrollTo(0);
    expect([inPlace(), overThePage()]).toEqual([true, false]);
    expect(spoken).toHaveBeenCalledTimes(1);
  });

  it('with a screen reader it moves nothing either, also at the top; when it is there from the start it is simply first', async () => {
    const reader = jest.mocked(AccessibilityInfo.isScreenReaderEnabled);
    reader.mockResolvedValue(true);
    mockJourney.mockResolvedValue(journey());
    const view = await open();
    await arrive();
    expect(first()).toBe('LHR');
    expect([inPlace(), overThePage()]).toEqual([false, true]);
    await view.unmount();
    await open();
    expect([inPlace(), overThePage()]).toEqual([true, false]);
    reader.mockResolvedValue(false);
  });
});

describe('the page cannot be loaded and shows the return time it kept', () => {
  const offline = { ok: false, reason: 'unreachable', message: 'We couldn\'t reach Rumazi.', retryable: true };

  it('says first that it is from before the flight was moved', async () => {
    const view = await open(); // kept on the phone here
    await view.unmount();
    reads.mockResolvedValue(offline);
    await open();
    expect(screen.getByTestId('layover-cached-deadline-time').props.children).toMatch(/^3:35.PM$/);
    expect(words(screen.toJSON()).slice(0, 3)).toEqual([EARLIER, 'The return time below is still from before that.', 'Use the new time']);
  });

  it('also when the new time was saved and only the reading failed', async () => {
    await open();
    reads.mockResolvedValue(offline);
    mockTie.mockResolvedValue({ state: 'done', status: 200, data: journey({ leaves: NEW.ends, ends: NEW.ends }).data });
    mockJourney.mockResolvedValue(journey({ leaves: NEW.ends, ends: NEW.ends }));
    await useNewTime();
    await quiet(); await quiet();
    await waitFor(() => screen.getByTestId('layover-cached-deadline-time'));
    expect(words(screen.toJSON()).slice(0, 2)).toEqual([EARLIER, 'The return time below is still from before that.']);
    expect(screen.queryByText('Use the new time')).toBeNull();
    expect(spoken).toHaveBeenCalledTimes(1); // the same news, only in other words
  });

  it('but not for a layover that is gone', async () => {
    reads.mockResolvedValue({ ok: false, reason: 'gone', message: 'gone', retryable: false });
    await open();
    expect(screen.queryByText(EARLIER)).toBeNull();
  });
});
