/**
 * Whose layover the open page shows. It stays open when somebody signs out, and
 * after the next sign-in the same page is there again: nothing of the earlier
 * person may be on it, neither what was read nor what was typed or answered, nor
 * the copies that the phone keeps for a traveller without a connection.
 *
 * It is also the page that brings somebody back to a plane. So for one and the
 * same person nothing may start it again: a token that cannot be renewed or is
 * renewed, a block, a while in the background, or no connection at all.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import LayoverDashboardScreen from '../[id].tsx';
import { cachedDeadlineKey } from '../../../src/components/layover/layoverDeadlineCache';
import { clearLayoverOfflineStorage } from '../../../src/lib/layoverOfflineStorage';
import { invalidateDiscoveryCaches, openDiscoveryLease, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn() };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'sess-1' }),
  useRouter: () => mockRouter,
}));
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentional stub — requireActual pulls native-module internals that are not safe under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));
// NOTE: intentional stub — expo-notifications needs a native runtime. The return alerts have their own suite.
jest.mock('../../../src/lib/safeNotifications', () => ({
  scheduleLocalNotificationAt: jest.fn(async () => null),
  cancelScheduledNotification: jest.fn(async () => undefined),
  notificationPromptWouldAppear: jest.fn(async () => false),
  getPermissionsAsync: jest.fn(async () => ({})), setNotificationChannelAsync: jest.fn(async () => true), iosTimeSensitiveAvailable: jest.fn(() => false),
}));
// NOTE: intentional stub — the phone's location: the return assistance gets one position and is on.
jest.mock('../../../src/lib/location/locationRequestDoor.ts', () => ({
  ...jest.requireActual('../../../src/lib/location/locationRequestDoor.ts'),
  requestLocationForUserAction: jest.fn(async () => ({ granted: true, lat: 25.04, lng: 121.56 })),
}));
// NOTE: intentional stubs — each pulls maps, discovery or presence chains that say nothing about whose layover is open.
jest.mock('../../../src/components/layover/LayoverHero', () => ({ LayoverHero: () => null }));
jest.mock('../../../src/components/layover/CanILeaveCard', () => ({ CanILeaveCard: () => null }));
jest.mock('../../../src/components/layover/LayoverConstraintsCard', () => ({ LayoverConstraintsCard: () => null }));
jest.mock('../../../src/components/layover/AirportEssentialsCard', () => ({ AirportEssentialsCard: () => null }));
jest.mock('../../../src/components/layover/AirportConditionsCard', () => ({ ...jest.requireActual('../../../src/components/layover/AirportConditionsCard'), AirportConditionsCard: () => null }));
jest.mock('../../../src/components/layover/LayoverPlanSection', () => ({ ...jest.requireActual('../../../src/components/layover/LayoverPlanSection'), LayoverPlanSection: () => null }));
jest.mock('../../../src/components/layover/LayoverRecsSection', () => ({ ...jest.requireActual('../../../src/components/layover/LayoverRecsSection'), LayoverRecsSection: () => null }));
jest.mock('../../../src/components/layover/LayoverMapCard', () => ({ ...jest.requireActual('../../../src/components/layover/LayoverMapCard'), LayoverMapCard: () => null }));
jest.mock('../../../src/components/layover/LayoverPeopleSection', () => ({ ...jest.requireActual('../../../src/components/layover/LayoverPeopleSection'), LayoverPeopleSection: () => null }));
jest.mock('../../../src/components/layover/LayoverCrewSection', () => ({ ...jest.requireActual('../../../src/components/layover/LayoverCrewSection'), LayoverCrewSection: () => null }));
jest.mock('../../../src/components/layover/LayoverDiscoveryCard', () => ({ ...jest.requireActual('../../../src/components/layover/LayoverDiscoveryCard'), LayoverDiscoveryCard: () => null }));
jest.mock('../../../src/services/layover', () => ({
  ...jest.requireActual('../../../src/services/layover'),
  getLayoverOverview: jest.fn(),
  getRecommendations: jest.fn(async () => ({ ok: true, recommendations: [] })),
  getLayoverBuddies: jest.fn(async () => null),
  getLayoverPresence: jest.fn(async () => null),
  endLayoverSession: jest.fn(),
  sendLayoverTelegraph: jest.fn(),
  askCompass: jest.fn(),
}));

const layoverService = require('../../../src/services/layover');
const HOUR = 3_600_000;
const NOW = Date.now();
const iso = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
const airport = { id: 'ap-1', iataCode: 'TPE', name: 'Taoyuan', city: 'Taipei', country: 'Taiwan', countryCode: 'TW', timezone: 'Asia/Taipei', lat: 25.07, lng: 121.23, verified: true };
const certification = { engineVersion: 'v', feasibilityVersion: 'v', inputHash: 'h', computedAt: iso(0), verdict: 'yes', confidence: 'LOW', bufferPercentile: 'p90' };
const none = (reason: string) => ({ available: false, reason });
const OVERVIEW = {
  session: {
    id: 'sess-1', userId: 'ann', airportId: 'ap-1', tripId: null, arrivalTime: iso(-1), departureTime: iso(6), boardingTime: null,
    layoverMinutes: 420, flightType: 'international', immigrationRequired: true, checkedBags: false, loungeAccess: false, wantsToLeave: true,
    comfortLevel: 'moderate', vibeChips: [], manualAirportName: null, manualCity: null, manualCountry: null, manualIata: null,
    canonicalCityId: null, shareCityStatus: false, returnReminderAt: null, status: 'active', createdAt: iso(-1),
  },
  airport, certification, estimates: {}, airportIntelligence: null, stops: [],
  window: { totalMinutes: 420, exitDelayMin: 60, returnBufferMin: 120, usableMinutes: 240, earliestOutTime: iso(0), hardReturnTime: iso(4), returnState: 'NORMAL', tier: 'long', tierLabel: 'Long layover' },
  advice: { verdict: 'yes', reasons: [], unknowns: [], reasonCodes: [], disclaimer: '', engineVersion: 'v' },
  planFit: { fits: 'fits', neededMin: 0, usableMinutes: 240, overflowMin: 0, unstatedTravelStops: 0, neededMinIsLowerBound: false },
  share: { enabled: false, othersInCity: 0 },
  safeReturn: { returnState: 'NORMAL', hardReturnTime: iso(4), notification: null },
  safeEnvelope: null, returnReminderAt: null,
  offlineBundle: {
    bundleVersion: 'v1', sessionId: 'sess-1', certifiedAt: iso(0), staleAfter: iso(1), certification, stops: [], airport: { ...airport, terminalInfo: null },
    returnDeadline: { hardReturnTime: iso(4), hardReturnLocal: '00:00', returnState: 'NORMAL', bufferMinutes: 120, returnReminderAt: null },
    mapGeometry: none('no_envelope_geometry'), route: none('no_routing_provider'), flightStatus: none('no_flight_feed'),
    crewMeetingPoint: none('no_crew'), translationPhrases: none('no_phrase_catalogue'),
  },
  localTimes: { timezone: 'Asia/Taipei', airportNow: '20:00', airportToday: '2026-09-14', arrivalLocal: '19:00', arrivalDay: '2026-09-14', departureLocal: '02:00', departureDay: '2026-09-15' },
};
const OFFLINE = { ok: false, reason: 'unreachable', message: 'No connection', retryable: true };
const ANSWER = { answer: 'Go to the night market first, Ann.', safetyNote: null, clarifyingQuestion: null, boundaryViolations: [], certification: null };

/** In SessionContext's order: the observed login, then Discovery's viewer, then the phone's copies, which nobody waits for. */
function login(uid: string | null) {
  emitObservedAuthEvent(uid ? 'SIGNED_IN' : 'SIGNED_OUT', uid ? observedOwnerSession(uid, `s-${uid}`) : null);
  setDiscoveryViewerFromSession(uid);
  void clearLayoverOfflineStorage();
}

async function openForAnn() {
  layoverService.getLayoverOverview.mockResolvedValue({ ok: true, overview: OVERVIEW });
  layoverService.askCompass.mockResolvedValue(ANSWER);
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('compass-toggle')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('compass-toggle'));
  await fireEvent.changeText(screen.getByTestId('compass-input'), 'Where first?');
  await fireEvent.press(screen.getByTestId('compass-ask-btn'));
  await waitFor(() => expect(screen.getByText(ANSWER.answer)).toBeTruthy());
  await fireEvent.changeText(screen.getByTestId('compass-input'), 'And after that');
  await fireEvent.press(screen.getByTestId('layover-live-return-enable'));
  await waitFor(() => expect(screen.getByTestId('layover-live-return-distance')).toBeTruthy());
}

function expectNothingOfAnn() {
  expect(screen.queryByText(ANSWER.answer)).toBeNull();
  expect(screen.queryByDisplayValue('And after that')).toBeNull();
  expect(screen.queryByTestId('layover-live-return-distance')).toBeNull();
  expect(screen.queryByTestId('layover-cached-deadline')).toBeNull();
}
function expectAllOfAnn() {
  expect(screen.getByText(ANSWER.answer)).toBeTruthy();
  expect(screen.getByDisplayValue('And after that')).toBeTruthy();
  expect(screen.getByTestId('layover-live-return-distance')).toBeTruthy();
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockRouter.push.mockClear(); mockRouter.back.mockClear(); mockRouter.replace.mockClear();
  jest.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
  setDiscoveryViewerFromSession('ann');
  seedObservedOwnerSession('ann', 's-ann');
});
afterEach(() => { jest.restoreAllMocks(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

describe('the open layover of somebody who is no longer signed in', () => {
  it.each([0, 60])('signing out takes everything off the page, and no kept copy comes in its place (storage answers after %i ms)', async (ms) => {
    await openForAnn();
    await waitFor(async () => expect(await AsyncStorage.getItem(cachedDeadlineKey('sess-1'))).not.toBeNull());
    const allKeys = (AsyncStorage.getAllKeys as jest.Mock).getMockImplementation()!; // a mock already: called by its name it would call itself
    (AsyncStorage.getAllKeys as jest.Mock).mockImplementationOnce(async () => { if (ms) await new Promise((done) => setTimeout(done, ms)); return allKeys(); });
    layoverService.getLayoverOverview.mockResolvedValue(OFFLINE);
    await act(async () => { login(null); });
    expect(screen.queryByText(ANSWER.answer)).toBeNull();
    await waitFor(() => expect(screen.getByTestId('layover-load-error')).toBeTruthy());
    await act(async () => { await new Promise((done) => setTimeout(done, 2 * ms + 30)); });
    expectNothingOfAnn();
  });

  it('another account on the same page starts with its own answers', async () => {
    await openForAnn();
    layoverService.getLayoverOverview.mockResolvedValue({ ok: false, reason: 'gone', message: 'Not found', retryable: false });
    await act(async () => { login('ben'); });
    expect(screen.queryByText(ANSWER.answer)).toBeNull();
    await waitFor(() => expect(screen.getByText('This layover is no longer here')).toBeTruthy());
    expectNothingOfAnn();
  });

  it.each<[string, string[], string, unknown]>([
    ['asking the locals', ['layover-footer-ask-locals'], 'sendLayoverTelegraph', { posted: false, threadId: null }], // it would carry Ann's words to the next person's Compass
    ['ending the layover', ['layover-end-open', 'layover-end-cancelled'], 'endLayoverSession', { ok: true, outcome: 'cancelled', passportStamp: null }],
  ])('an answer to the earlier person opens nothing for the next one: %s', async (_what, presses, service, reply) => {
    await openForAnn();
    layoverService[service].mockImplementationOnce(async () => { login('ben'); return reply; }); // the account changes while it is on its way
    for (const press of presses) await fireEvent.press(screen.getByTestId(press));
    expect(layoverService[service]).toHaveBeenCalled();
    for (const go of [mockRouter.push, mockRouter.back, mockRouter.replace]) expect(go).not.toHaveBeenCalled();
  });
});

describe('the open layover of one and the same person', () => {
  it.each<[string, () => void, () => void]>([
    ['a token that cannot be renewed, and later can', () => { openDiscoveryLease(null); }, () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('ann', 's-ann')); setDiscoveryViewerFromSession('ann'); }],
    ['a new login of the same person', () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('ann', 's-new')); setDiscoveryViewerFromSession('ann'); }, () => {}],
    ['a block', () => { invalidateDiscoveryCaches(); }, () => {}],
  ])('stays as it is after %s', async (_what, lose, regain) => {
    await openForAnn();
    const reads = layoverService.getLayoverOverview.mock.calls.length;
    await act(async () => { lose(); });
    expectAllOfAnn();
    await act(async () => { regain(); });
    expectAllOfAnn();
    expect(layoverService.getLayoverOverview).toHaveBeenCalledTimes(reads);
  });

  it('stays as it is after a while in the background and without a connection', async () => {
    const heard = new Set<(state: string) => void>();
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, cb: (state: string) => void) => { heard.add(cb); return { remove: () => { heard.delete(cb); } }; }) as never);
    await openForAnn();
    const say = (state: string) => act(async () => { for (const cb of [...heard]) cb(state); });
    layoverService.getLayoverOverview.mockResolvedValue(OFFLINE);
    const reads = layoverService.getLayoverOverview.mock.calls.length;
    await say('background');
    await say('active');
    await waitFor(() => expect(layoverService.getLayoverOverview.mock.calls.length).toBeGreaterThan(reads)); // it asked again and got no answer
    expectAllOfAnn();
  });
});
