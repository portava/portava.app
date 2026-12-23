/**
 * the traveller's own running share, its Stop and "may still arrive" stay
 * on the layover screen when the crew is not drawn: at "time to head back", when
 * the page cannot be loaded, while it loads, and after the app was closed.
 *
 * The real card under the real screen. Only `fetch`, the two auth modules beneath
 * the real service and the screen's own reads are replaced.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import LayoverDashboardScreen from '../[id].tsx';
import { _forgetShareMemoryForTests } from '../../../src/components/layover/crewShareMemory.ts';
import { CREW_LOCATION_ANSWER_MS } from '../../../src/services/layoverCrewLocation.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';

// NOTE: intentionally exhaustive — requireActual on lib/supabase.ts constructs a
// real Supabase client through SecureStoreAdapter, which needs native modules.
jest.mock('../../../src/lib/supabase.ts', () => ({
  supabase: { auth: { getSession: jest.fn(async () => ({ data: { session: null } })) } },
  isSupabaseConfigured: true,
}));

// NOTE: intentionally exhaustive — apiToken.ts imports lib/supabase.ts at module
// scope; a requireActual spread would defeat the mock above.
jest.mock('../../../src/services/apiToken.ts', () => ({
  freshToken: jest.fn(async () => 'test-token'),
}));

// NOTE: intentional stub — requireActual pulls native-module internals that are
// not safe under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'sess-1' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
}));

// NOTE: intentional stub — expo-notifications needs a native runtime.
jest.mock('../../../src/lib/safeNotifications', () => ({
  scheduleLocalNotificationAt: jest.fn(async () => null),
  cancelScheduledNotification: jest.fn(async () => undefined),
  notificationPromptWouldAppear: jest.fn(async () => false),
}));

// The map is CAPTURED: what it draws from `crewLocations` is
// `LayoverMapCard.crewMembers.component.test.tsx`'s job.
jest.mock('../../../src/components/layover/LayoverMapCard', () => {
  const { View } = require('react-native');
  return {
    LayoverMapCard: (props: any) => {
      (global as any).__mapProps = props;
      return <View testID="layover-map-card-stub" />;
    },
  };
});

// NOTE: intentional stubs — none of them is under test here, and each one that
// fetches on mount would add its own calls to the spy below.
jest.mock('../../../src/components/layover/LayoverHero', () => {
  const { View } = require('react-native');
  return { LayoverHero: () => <View testID="layover-hero-stub" /> };
});
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/CanILeaveCard', () => ({ CanILeaveCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverConstraintsCard', () => ({ LayoverConstraintsCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/AirportEssentialsCard', () => ({ AirportEssentialsCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/AirportConditionsCard', () => ({ AirportConditionsCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverPlanSection', () => ({ LayoverPlanSection: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverRecsSection', () => ({ LayoverRecsSection: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverCompassCard', () => ({ LayoverCompassCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverPeopleSection', () => ({ LayoverPeopleSection: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverDiscoveryCard', () => ({ LayoverDiscoveryCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverCrewSection', () => ({ LayoverCrewSection: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverFlightChangeCard', () => ({ LayoverFlightChangeCard: () => null }));

// NOTE: intentional stub, and deliberately exhaustive — the screen imports each
// of these by name. The crew location card reads through its OWN service
// (`services/layoverCrewLocation.ts`), which is left real and meets the spy.
jest.mock('../../../src/services/layover', () => ({
  getLayoverOverview: jest.fn(async () => (global as any).__overviewRead()),
  getRecommendations: jest.fn(async () => ({ ok: true, recommendations: [] })),
  getLayoverBuddies: jest.fn(async () => ({ ok: true, city: 'Bangkok', buddies: [], refusal: null, safetyGate: null, trustRequirement: null, degraded: false, degradedReasons: [] })),
  getLayoverPresence: jest.fn(async () => null),
  getLayoverDiscovery: jest.fn(async () => ({ ok: true, gems: [] })),
  getPlanStops: jest.fn(async () => ({ stops: [], planFit: null })),
  addStopFromRecommendation: jest.fn(async () => null),
  endLayoverSession: jest.fn(async () => ({ ok: true, outcome: 'cancelled', passportStamp: null })),
  sendLayoverTelegraph: jest.fn(async () => null),
  setReturnDeadline: jest.fn(async () => null),
  setShareCityStatus: jest.fn(async () => null),
  returnToAirportNow: jest.fn(async () => ({ kind: 'offline' })),
  askCompass: jest.fn(async () => null),
  getAirportObservations: jest.fn(async () => null),
  submitAirportObservation: jest.fn(async () => ({ ok: false, message: 'stub', rateLimited: false })),
  getLayoverCrew: jest.fn(async () => null),
  createLayoverCrew: jest.fn(async () => ({ ok: false, message: 'stub' })),
  joinLayoverCrew: jest.fn(async () => ({ ok: false, message: 'stub' })),
  leaveLayoverCrew: jest.fn(async () => ({ ok: false, message: 'stub' })),
  updateLayoverSession: jest.fn(async () => null),
}));

const HOUR = 3_600_000;
const NOW = Date.now();
const ENDS = new Date(NOW + HOUR).toISOString();

function overviewBody(returnState = 'NORMAL') {
  return {
    session: {
      id: 'sess-1', userId: 'u-1', airportId: 'ap-1', tripId: null,
      arrivalTime: new Date(NOW - HOUR).toISOString(),
      departureTime: new Date(NOW + 6 * HOUR).toISOString(),
      boardingTime: null, layoverMinutes: 420, flightType: 'international',
      immigrationRequired: true, checkedBags: false, loungeAccess: false,
      wantsToLeave: true, comfortLevel: 'moderate', vibeChips: [],
      manualAirportName: null, manualCity: null, manualCountry: null, manualIata: null,
      canonicalCityId: null, shareCityStatus: false,
      returnReminderAt: null,
      status: 'active', createdAt: new Date(NOW - HOUR).toISOString(),
    },
    airport: {
      id: 'ap-1', iataCode: 'BKK', name: 'Suvarnabhumi', city: 'Bangkok', country: 'Thailand',
      countryCode: 'TH', timezone: 'Asia/Bangkok', lat: 13.69, lng: 100.75, verified: true,
    },
    window: {
      totalMinutes: 420, exitDelayMin: 60, returnBufferMin: 120, usableMinutes: 237,
      earliestOutTime: new Date(NOW).toISOString(), hardReturnTime: new Date(NOW + 4 * HOUR).toISOString(),
      returnState, tier: 'long', tierLabel: 'Long layover',
    },
    advice: { verdict: 'yes', reasons: [], unknowns: [], reasonCodes: [], disclaimer: '', engineVersion: 'v' },
    certification: {
      engineVersion: 'v', feasibilityVersion: 'v', inputHash: 'h',
      computedAt: new Date(NOW).toISOString(), verdict: 'yes', confidence: 'LOW', bufferPercentile: 'p90',
    },
    estimates: {}, airportIntelligence: null, stops: [],
    planFit: { fits: 'fits', neededMin: 0, usableMinutes: 237, overflowMin: 0, unstatedTravelStops: 0, neededMinIsLowerBound: false },
    share: { enabled: false, othersInCity: 0 },
    safeReturn: {
      returnState, explorationCollapsed: returnState === 'RETURN_NOW', returnRoutePrimary: returnState === 'RETURN_NOW',
      minutesToHardReturn: 42, abortAvailable: true,
    },
    safeEnvelope: null, offlineBundle: null,
    returnReminderAt: null,
    localTimes: {
      timezone: 'Asia/Bangkok', airportNow: '12:00', airportToday: '2026-01-01',
      arrivalLocal: '11:00', arrivalDay: '2026-01-01',
      departureLocal: '18:00', departureDay: '2026-01-01',
    },
  };
}

const later = async (ms: number) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
const press = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); await later(0); };
const stopShown = () => screen.queryByTestId('layover-crew-location-stop') !== null;
const notice = () => screen.queryByTestId('layover-crew-location-notice')?.props.children;
const mine = () => ({ userId: 'u-1', label: 'Night market', precision: 'venue', sharedAt: new Date(NOW).toISOString(), endsAt: ENDS, secondsRemaining: 3_600, position: null, ring: null, proximity: null });
const STOPPED = /^Sharing was stopped\. Your earlier request to share had no answer and may still arrive/;
const REFUSED = { ok: false, reason: 'unavailable', message: 'Could not load it.', retryable: true };

type Server = { mine: unknown; reads?: 'fail';  };
let deletes = 0;
function serve(server: Server) {
  deletes = 0;
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
    const method = init?.method ?? 'GET', json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;
    if (!String(input).endsWith('/crew/location')) return json(404, { ok: false, reason: 'feature_disabled' });
    if (method === 'DELETE') { deletes += 1; server.mine = null; return json(200, { ok: true }); }
    if (method === 'POST') return new Promise<Response>(() => {});
    if (server.reads === 'fail') return json(503, { error: 'degraded_unavailable', message: 'x' });
    return json(200, { ok: true, available: true, inCrew: true, crewId: 'crew-1', maxShareMinutes: 240, shareEndsBy: ENDS, preciseControl: { enabled: false }, mine: server.mine, crewmates: [], crewmatesWithheld: null, lateWriteSeconds: 30 });
  });
}
const overview = (read: () => unknown) => { (global as any).__overviewRead = read; };
const posture = (returnState: string) => overview(() => ({ ok: true, overview: overviewBody(returnState) }));
const show = async () => { const view = await render(<LayoverDashboardScreen />); await later(0); await later(0); return view; };
const closeApp = async (view: { unmount: () => void }) => { await act(async () => { view.unmount(); }); _forgetShareMemoryForTests(); };

beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  _forgetShareMemoryForTests();
  setDiscoveryViewerFromSession('u-1');
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); _resetDiscoveryViewerScopeForTests(); });

it('1. the screen folds the crew away while I share: my share and its Stop stay, without "Show them anyway"', async () => {
  const server: Server = { mine: mine() };
  serve(server);
  posture('NORMAL');
  await show();
  expect(screen.getByTestId('layover-crew-location')).toBeTruthy();
  posture('RETURN_NOW');
  await later(61_000);
  expect(screen.getByTestId('layover-exploration-collapsed')).toBeTruthy();
  expect(screen.queryByTestId('layover-crew-location')).toBeNull();
  expect(screen.getByText(/You are sharing: Night market/)).toBeTruthy();
  await press('layover-crew-location-stop');
  expect(deletes).toBe(1);
  expect(screen.queryByTestId('layover-own-share')).toBeNull();
});

it('2. "may still arrive" stays when the crew is folded away, and so does the share when it arrives', async () => {
  const server: Server = { mine: null };
  serve(server);
  posture('NORMAL');
  await show();
  await later(40_000); // so that the next read of the page falls into the time that matters
  await press('layover-crew-location-share-open');
  await fireEvent.changeText(screen.getByTestId('layover-crew-location-label'), 'Night market');
  await press('layover-crew-location-send');
  await later(CREW_LOCATION_ANSWER_MS + 100);
  await press('layover-crew-location-stop');
  expect(notice()).toMatch(STOPPED);
  posture('RETURN_NOW');
  await later(10_000);
  expect(screen.getByTestId('layover-exploration-collapsed')).toBeTruthy();
  expect(notice()).toMatch(STOPPED);
  server.mine = mine();
  await later(5_000);
  expect(notice()).toMatch(/^You are sharing, although you pressed Stop\. Your earlier request to share may have arrived after that/);
  expect(stopShown()).toBe(true);
});

it('3. at "time to head back" nothing is said of it to somebody who does not share', async () => {
  serve({ mine: null });
  posture('RETURN_NOW');
  await show();
  expect(screen.getByTestId('layover-exploration-collapsed')).toBeTruthy();
  expect(screen.queryByTestId('layover-own-share')).toBeNull();
});

it.each([
  ['cannot be loaded', async () => REFUSED],
  ['is refused', async () => ({ ...REFUSED, reason: 'refused', accessDenied: true })],
  ['is said to be gone', async () => ({ ...REFUSED, reason: 'gone' })],
  ['goes on loading', () => new Promise(() => {})],
])('4. the app was closed while I shared, the page %s and no crew read is answered: Stop is there and works', async (_what, read) => {
  const server: Server = { mine: mine() };
  serve(server);
  posture('NORMAL');
  await closeApp(await show());
  server.reads = 'fail';
  overview(read);
  await show();
  expect(screen.queryByTestId('layover-hero-stub')).toBeNull();
  expect(screen.getByText('You may still be sharing your location with the crew.')).toBeTruthy();
  await press('layover-crew-location-stop');
  expect(deletes).toBe(1);
  expect(stopShown()).toBe(false);
});

it('5. the page cannot be loaded but the crew read is answered: a share made on another phone has its Stop too', async () => {
  serve({ mine: mine() });
  overview(async () => REFUSED);
  await show();
  expect(screen.getByTestId('layover-load-error')).toBeTruthy();
  expect(screen.getByText(/You are sharing: Night market/)).toBeTruthy();
  expect(stopShown()).toBe(true);
});

it('6. whoever never shared sees nothing of it on the page that failed', async () => {
  serve({ mine: null, reads: 'fail' });
  overview(async () => REFUSED);
  await show();
  expect(screen.getByTestId('layover-load-error')).toBeTruthy();
  expect(screen.queryByTestId('layover-own-share')).toBeNull();
});
