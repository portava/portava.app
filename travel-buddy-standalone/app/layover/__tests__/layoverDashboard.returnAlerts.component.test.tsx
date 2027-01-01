/**
 * The dashboard schedules the certified return alerts — census-layover L41 /
 * L18 / L99 / L272, the lead's 2026-10-06 delivery ruling — and says what the
 * phone actually holds.
 *
 * Driven through the real screen: the overview's offline bundle carries the
 * certified hard return time, and the cases assert what reached
 * `scheduleLocalNotificationAt` (both instants, or nothing) and the sentence
 * on screen. The permission is only ever READ here; a traveller who has not
 * been asked gets a "Turn on" control that goes through the same rationale
 * flow as "Remind me".
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import LayoverDashboardScreen from '../[id].tsx';
import { returnAlertsKey } from '../../../src/components/layover/layoverReturnAlerts'; import { getRegisteredDeviceId } from '../../../src/services/pushTokenService.ts'; /* NOTE: intentional stub — only whether this phone is registered for push; the registration has its own suites */ jest.mock('../../../src/services/pushTokenService.ts', () => ({ ...jest.requireActual('../../../src/services/pushTokenService.ts'), getRegisteredDeviceId: jest.fn(() => null) }));

// NOTE: intentional stub — requireActual pulls native-module internals that are
// not safe under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: { Screen: () => null }, router: { ...jest.requireActual('expo-router').router, canGoBack: () => true },
  useLocalSearchParams: () => ({ id: 'sess-1' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
}));

// NOTE: intentional stub — expo-notifications needs a native runtime. This
// file IS about scheduling, so every entry point the return alerts use is a
// recording mock: the permission READ (never a request), schedule and cancel.
jest.mock('../../../src/lib/safeNotifications', () => ({
  scheduleLocalNotificationAt: jest.fn(async () => null),
  cancelScheduledNotification: jest.fn(async () => undefined),
  notificationPromptWouldAppear: jest.fn(async () => false),
  getPermissionsAsync: jest.fn(async () => ({})), setNotificationChannelAsync: jest.fn(async () => true), iosTimeSensitiveAvailable: jest.fn(() => false), // wave W: the layover_return channel and the iOS entitlement probe
}));

// NOTE: intentional stubs — each pulls maps, discovery or presence chains that
// have nothing to do with the reminder banner.
jest.mock('../../../src/components/layover/LayoverHero', () => {
  const { View } = require('react-native');
  return { LayoverHero: () => <View testID="layover-hero-stub" /> };
});
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/CanILeaveCard', () => ({ CanILeaveCard: () => null })); jest.mock('../../../src/components/layover/LayoverConstraintsCard', () => ({ LayoverConstraintsCard: (p: { onChanged?: () => void }) => { (global as any).__reloadDashboard = p.onChanged; return null; } })); // NOTE: intentional stub — the card has its own suite (LayoverConstraintsCard.component.test.tsx); it hands back the screen's `onChanged` (`load(true)`) so a case can re-read the overview
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/AirportEssentialsCard', () => ({ AirportEssentialsCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverPlanSection', () => ({ LayoverPlanSection: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverRecsSection', () => ({ LayoverRecsSection: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverMapCard', () => ({ LayoverMapCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverPeopleSection', () => ({ LayoverPeopleSection: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverCompassCard', () => ({ LayoverCompassCard: () => null }));

// NOTE: intentional stub — the screen only needs data to render here; the real
// service is exercised against a fetch spy in the card suites.
jest.mock('../../../src/services/layover', () => ({
  getLayoverOverview: jest.fn(async () => ({ ok: true, overview: (global as any).__overview })),
  getRecommendations: jest.fn(async () => ({ ok: true, recommendations: [] })),
  getLayoverBuddies: jest.fn(async () => ({ ok: true, city: 'Taipei', buddies: [], refusal: null, safetyGate: null, trustRequirement: null, degraded: false, degradedReasons: [] })),
  getLayoverPresence: jest.fn(async () => ({ sharing: false, count: 0, travelers: [] })),
  // census L269 — the screen mounts LayoverDiscoveryCard, which reads through
  // this module. Kept in step with the exhaustive list above: an omission here
  // does not fail as a missing card, it throws inside the render.
  getLayoverDiscovery: jest.fn(async () => ({ ok: true, gems: [] })),
  addStopFromRecommendation: jest.fn(async () => null),
  endLayoverSession: jest.fn(async () => ({ ok: true, outcome: 'cancelled', passportStamp: { requested: false, written: false, reason: 'not_elected' } })),
  sendLayoverTelegraph: jest.fn(async () => null),
  setReturnDeadline: jest.fn(async () => null),
  setShareCityStatus: jest.fn(async () => null),
  returnToAirportNow: jest.fn(async () => ({ kind: 'offline' })),
  askCompass: jest.fn(async () => null),
  // §10 L82 and §14 L28/L29 — the observation card and the crew section fetch
  // their own data on mount, so the module mock has to know they exist. Both
  // are stubbed in their SUCCESSFUL-BUT-EMPTY state rather than as failures:
  // a `null` from either is a FAILED READ in the real client and renders a
  // retry, which would put an error affordance into every dashboard test that
  // is not about errors.
  getAirportObservations: jest.fn(async () => ({
    airportRef: 'BKK',
    submittableFactTypes: ['queue_report_minutes', 'checkpoint_timing_minutes', 'closure_reported'],
    rateLimit: { maxPerWindow: 3, windowMinutes: 15 },
    facts: [],
  })),
  submitAirportObservation: jest.fn(async () => ({ ok: false, message: 'stub', rateLimited: false })),
  getLayoverCrew: jest.fn(async () => ({ inCrew: false, city: 'Bangkok', crews: [] })),
  createLayoverCrew: jest.fn(async () => ({ ok: false, message: 'stub' })),
  joinLayoverCrew: jest.fn(async () => ({ ok: false, message: 'stub' })),
  leaveLayoverCrew: jest.fn(async () => ({ ok: false, message: 'stub' })), getLayoverCheckpoints: jest.fn(async () => ({ ok: true, available: true, checkpoints: [], airportPresence: 'landside' })), reportLayoverCheckpoint: jest.fn(async () => ({ ok: true, duplicate: false, airportPresence: 'airside' })),
  updateLayoverSession: jest.fn(async () => ({
    session: (global as any).__overview.session,
    replan: { ran: false, reason: 'window_unchanged', detail: 'no feasibility input moved' },
  })),
}));

const HOUR = 3_600_000;
const NOW = Date.now();
const HARD_RETURN = new Date(NOW + 4 * HOUR).toISOString();

function overviewBody(reminder: Record<string, unknown> | undefined) {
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
      returnReminderAt: new Date(NOW + 2 * HOUR).toISOString(),
      status: 'active', createdAt: new Date(NOW - HOUR).toISOString(),
    },
    airport: {
      id: 'ap-1', iataCode: 'TPE', name: 'Taoyuan', city: 'Taipei', country: 'Taiwan',
      countryCode: 'TW', timezone: 'Asia/Taipei', lat: 25.07, lng: 121.23, verified: true,
    },
    window: {
      totalMinutes: 420, exitDelayMin: 60, returnBufferMin: 120, usableMinutes: 240,
      earliestOutTime: new Date(NOW).toISOString(), hardReturnTime: HARD_RETURN,
      returnState: 'NORMAL', tier: 'long', tierLabel: 'Long layover',
    },
    advice: { verdict: 'yes', reasons: [], unknowns: [], reasonCodes: [], disclaimer: '', engineVersion: 'v' },
    certification: {
      engineVersion: 'v', feasibilityVersion: 'v', inputHash: 'h',
      computedAt: new Date(NOW).toISOString(), verdict: 'yes', confidence: 'LOW', bufferPercentile: 'p90',
    },
    estimates: {}, airportIntelligence: null, stops: [],
    planFit: { fits: 'fits', neededMin: 0, usableMinutes: 240, overflowMin: 0, unstatedTravelStops: 0, neededMinIsLowerBound: false },
    share: { enabled: false, othersInCity: 0 },
    safeReturn: { returnState: 'NORMAL', hardReturnTime: HARD_RETURN, notification: null },
    safeEnvelope: null, offlineBundle: (global as any).__bundle ?? null,
    returnReminderAt: new Date(NOW + 2 * HOUR).toISOString(),
    ...(reminder === undefined ? {} : { reminder }),
    localTimes: {
      timezone: 'Asia/Taipei', airportNow: '20:00', airportToday: '2026-09-14',
      arrivalLocal: '19:00', arrivalDay: '2026-09-14',
      departureLocal: '02:00', departureDay: '2026-09-15',
    },
  };
}


const notifications = require('../../../src/lib/safeNotifications');
const layoverService = require('../../../src/services/layover');

function bundle() {
  return {
    bundleVersion: 'v1', sessionId: 'sess-1',
    certifiedAt: new Date(NOW).toISOString(), staleAfter: new Date(NOW + HOUR).toISOString(),
    certification: { engineVersion: 'v', feasibilityVersion: 'v', inputHash: 'h', computedAt: new Date(NOW).toISOString(), verdict: 'yes', confidence: 'LOW', bufferPercentile: 'p90' },
    returnDeadline: { hardReturnTime: HARD_RETURN, hardReturnLocal: '00:00', returnState: 'NORMAL', bufferMinutes: 120, returnReminderAt: null },
    airport: { iataCode: 'TPE', name: 'Taoyuan', city: 'Taipei', country: 'Taiwan', timezone: 'Asia/Taipei', lat: 25.07, lng: 121.23, terminalInfo: null },
    mapGeometry: { available: false, reason: 'no_envelope_geometry' },
    route: { available: false, reason: 'no_routing_provider' },
    flightStatus: { available: false, reason: 'no_flight_feed' },
    crewMeetingPoint: { available: false, reason: 'no_crew' },
    translationPhrases: { available: false, reason: 'no_phrase_catalogue' },
    stops: [],
  };
}

async function mountWith(perms: Record<string, unknown>) {
  notifications.getPermissionsAsync.mockResolvedValue(perms);
  notifications.scheduleLocalNotificationAt.mockClear();
  notifications.scheduleLocalNotificationAt.mockImplementation(async () => `notif-${notifications.scheduleLocalNotificationAt.mock.calls.length}`);
  await AsyncStorage.clear();
  (global as any).__bundle = bundle();
  (global as any).__overview = overviewBody(undefined);
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-remind-me')).toBeTruthy());
}

describe('return alerts on the dashboard', () => {
  afterEach(() => { (global as any).__bundle = undefined; });

  it('with notifications allowed, RETURN_SOON and RETURN_NOW are scheduled at the certified instants and named', async () => {
    await mountWith({ granted: true, status: 'granted' });
    await waitFor(() => expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(2));
    const at = notifications.scheduleLocalNotificationAt.mock.calls.map((c: [Date]) => c[0].toISOString());
    expect(at).toEqual([new Date(Date.parse(HARD_RETURN) - 30 * 60_000).toISOString(), HARD_RETURN]);
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-text')).toBeTruthy());
    expect(String((screen.getByTestId('layover-return-alerts-text').props as { children: unknown }).children)).toMatch(/^Return alerts on: /);
    expect(screen.queryByTestId('layover-return-alerts-enable')).toBeNull();
  });

  it('a DENIED permission schedules nothing and says notifications are not allowed', async () => {
    await mountWith({ granted: false, status: 'denied' });
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-text')).toBeTruthy());
    expect(String((screen.getByTestId('layover-return-alerts-text').props as { children: unknown }).children)).toMatch(/not allowed/);
    expect(notifications.scheduleLocalNotificationAt).not.toHaveBeenCalled();
    expect(screen.queryByTestId('layover-return-alerts-enable')).toBeNull();
  });

  it.each([
    ['refused', { granted: false, status: 'denied' }], ['never asked', { granted: false, status: 'undetermined' }], ['unreadable', {}],
  ])('a reminder the server keeps is not called "set" on a phone that will not warn: %s', async (_name, perms) => {
    await mountWith(perms);
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-text')).toBeTruthy());
    expect(screen.queryByText('Reminder set')).toBeNull();
    expect(screen.getByText('Remind me')).toBeTruthy();
  });

  it('a refused permission can only be changed in Settings, and one tap opens them', async () => {
    const { Linking } = require('react-native');
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await mountWith({ granted: false, status: 'denied' });
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-settings')).toBeTruthy());
    await act(async () => { fireEvent.press(screen.getByTestId('layover-return-alerts-settings')); });
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('a traveller nobody has asked is offered "Turn on", which goes through the reminder flow', async () => {
    await mountWith({ granted: false, status: 'undetermined' });
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-enable')).toBeTruthy());
    expect(notifications.scheduleLocalNotificationAt).not.toHaveBeenCalled();
    layoverService.setReturnDeadline.mockClear();
    await act(async () => { fireEvent.press(screen.getByTestId('layover-return-alerts-enable')); });
    await waitFor(() => expect(layoverService.setReturnDeadline).toHaveBeenCalledWith('sess-1', 30));
  });

  it('ending the layover cancels the alerts it scheduled', async () => {
    await mountWith({ granted: true, status: 'granted' });
    await waitFor(() => expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(2));
    notifications.cancelScheduledNotification.mockClear();
    await waitFor(() => expect(screen.getByTestId('layover-end-open')).toBeTruthy());
    await act(async () => { fireEvent.press(screen.getByTestId('layover-end-open')); });
    await waitFor(() => expect(screen.getByTestId('layover-end-completed')).toBeTruthy());
    await act(async () => { fireEvent.press(screen.getByTestId('layover-end-completed')); });
    await waitFor(() => expect(layoverService.endLayoverSession).toHaveBeenCalled());
    await waitFor(() => {
      const ids = notifications.cancelScheduledNotification.mock.calls.map((c: [string | null]) => c[0]);
      expect(ids).toEqual(expect.arrayContaining(['notif-1', 'notif-2']));
    });
  });

  it("a RETURNING layover keeps its alerts: both instants are scheduled (wave-2 second verification F5, mutant N14)", async () => {
    // Tapping "Return to airport now" flips the session to `returning` and
    // reloads the overview. That is the moment the traveller most needs
    // RETURN_NOW, so `returning` is a live status for the alerts.
    notifications.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
    notifications.scheduleLocalNotificationAt.mockClear();
    notifications.scheduleLocalNotificationAt.mockImplementation(async () => `notif-${notifications.scheduleLocalNotificationAt.mock.calls.length}`);
    notifications.cancelScheduledNotification.mockClear();
    await AsyncStorage.clear();
    (global as any).__bundle = bundle();
    const body = overviewBody(undefined);
    (global as any).__overview = { ...body, session: { ...body.session, status: 'returning' } };
    await render(<LayoverDashboardScreen />);
    await waitFor(() => expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(2));
    const at = notifications.scheduleLocalNotificationAt.mock.calls.map((c: [Date]) => c[0].toISOString());
    expect(at).toEqual([new Date(Date.parse(HARD_RETURN) - 30 * 60_000).toISOString(), HARD_RETURN]);
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-text')).toBeTruthy());
    expect(String((screen.getByTestId('layover-return-alerts-text').props as { children: unknown }).children)).toMatch(/^Return alerts on: /);
    expect(notifications.cancelScheduledNotification.mock.calls.map((c: [string | null]) => c[0])).not.toEqual(expect.arrayContaining(['notif-1']));
    expect(await AsyncStorage.getItem(returnAlertsKey('sess-1'))).not.toBeNull();
  });

  it("an ACTIVE layover that the server then reports ENDED cancels its alerts AND clears the sentence (wave-2 second verification F5, mutant N12)", async () => {
    await mountWith({ granted: true, status: 'granted' });
    await waitFor(() => expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-text')).toBeTruthy());
    notifications.cancelScheduledNotification.mockClear();
    const body = overviewBody(undefined);
    (global as any).__overview = { ...body, session: { ...body.session, status: 'completed' } };
    expect(typeof (global as any).__reloadDashboard).toBe('function');
    await act(async () => { await (global as any).__reloadDashboard(); });
    await waitFor(() => {
      const ids = notifications.cancelScheduledNotification.mock.calls.map((c: [string | null]) => c[0]);
      expect(ids).toEqual(expect.arrayContaining(['notif-1', 'notif-2']));
    });
    await waitFor(() => expect(screen.queryByTestId('layover-return-alerts-text')).toBeNull());
    expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(2);
  });

  for (const ended of ['completed', 'cancelled', 'expired']) {
    it(`an ENDED layover (${ended}) re-arms nothing and cancels the alerts an earlier mount left (verifier F1)`, async () => {
      notifications.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
      notifications.scheduleLocalNotificationAt.mockClear();
      notifications.cancelScheduledNotification.mockClear();
      await AsyncStorage.clear();
      await AsyncStorage.setItem(returnAlertsKey('sess-1'), JSON.stringify({
        version: 1, sessionId: 'sess-1', hardReturnTime: HARD_RETURN, ids: ['old-1', 'old-2'],
        alerts: [{ rung: 'RETURN_SOON', at: new Date(Date.parse(HARD_RETURN) - 30 * 60_000).toISOString() }, { rung: 'RETURN_NOW', at: HARD_RETURN }],
      }));
      (global as any).__bundle = bundle();
      const body = overviewBody(undefined);
      (global as any).__overview = { ...body, session: { ...body.session, status: ended } };
      await render(<LayoverDashboardScreen />);
      await waitFor(() => {
        const ids = notifications.cancelScheduledNotification.mock.calls.map((c: [string | null]) => c[0]);
        expect(ids).toEqual(expect.arrayContaining(['old-1', 'old-2']));
      });
      expect(notifications.scheduleLocalNotificationAt).not.toHaveBeenCalled();
      expect(await AsyncStorage.getItem(returnAlertsKey('sess-1'))).toBeNull();
      expect(screen.queryByTestId('layover-return-alerts-text')).toBeNull();
    });
  }
});

// wave W (census L18 / L41 / L99, recon cluster A1) — the screen hands the
// overview's `returnAlertPolicy` to the alerts, so the server's ladder decides
// how loud each one is. Before this, both went out with no channel and no
// priority whatever the server published.
describe('return alerts are as loud as the server ladder says', () => {
  afterEach(() => { (global as any).__bundle = undefined; });

  async function mountWithPolicy(policy: Record<string, unknown> | undefined) {
    notifications.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
    notifications.scheduleLocalNotificationAt.mockClear();
    notifications.scheduleLocalNotificationAt.mockImplementation(async () => `notif-${notifications.scheduleLocalNotificationAt.mock.calls.length}`);
    notifications.setNotificationChannelAsync.mockClear();
    await AsyncStorage.clear();
    (global as any).__bundle = bundle();
    (global as any).__overview = { ...overviewBody(undefined), ...(policy ? { returnAlertPolicy: policy } : {}) };
    await render(<LayoverDashboardScreen />);
    await waitFor(() => expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(2));
  }
  const rung = (level: number, priority: string) => ({ level, priority, channels: ['in_app', 'push'], piercesQuietHours: priority === 'urgent', deEmphasiseDiscovery: true, label: 'x', delivery: 'not_sent_here' });

  it('the published ladder: "head back now" goes on the layover_return channel at max priority, "soon" on the same channel at high (OD-1012-LAY-1)', async () => {
    await mountWithPolicy({ materialDriftMinutes: 5, rungs: { RETURN_SOON: rung(1, 'important'), RETURN_NOW: rung(2, 'urgent') } });
    const calls = notifications.scheduleLocalNotificationAt.mock.calls as unknown[][];
    expect(calls[0]![2]).toEqual({ channelId: 'layover_return', priority: 'high' });
    expect(calls[1]![2]).toEqual({ channelId: 'layover_return', priority: 'max' });
    expect(notifications.setNotificationChannelAsync).toHaveBeenCalledWith('layover_return', expect.objectContaining({ importance: 6 }));
    expect(notifications.setNotificationChannelAsync.mock.calls[0][1]).not.toHaveProperty('sound'); // a boolean `sound` is a SILENT channel natively (verifier R1)
  });

  it('the server, not the screen, decides: a ladder that makes neither rung actionable schedules both at the default', async () => {
    await mountWithPolicy({ materialDriftMinutes: 5, rungs: { RETURN_SOON: rung(1, 'normal'), RETURN_NOW: rung(2, 'normal') } });
    const calls = notifications.scheduleLocalNotificationAt.mock.calls as unknown[][];
    expect(calls.map((c) => c.length)).toEqual([2, 2]);
    expect(notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
  });

  // Roadmap line 342 — the server may send the two reminders too.
  it.each([
    ['the server sends them and has this phone\'s address', true, 'device-1', true],
    ['this phone is not registered with the server', true, null, false],
    ['the server does not send them (switched off, or an older server)', undefined, 'device-1', false],
  ])('whether one may be heard twice is said only when it is so: %s', async (_name, serverSends, deviceId, twice) => {
    jest.mocked(getRegisteredDeviceId).mockReturnValue(deviceId);
    await mountWithPolicy({ materialDriftMinutes: 5, rungs: { RETURN_SOON: rung(1, 'important'), RETURN_NOW: rung(2, 'urgent') }, serverSends });
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-text')).toBeTruthy());
    const said = String((screen.getByTestId('layover-return-alerts-text').props as { children: unknown }).children);
    expect(said).toMatch(/^Return alerts on: /);
    expect(said.includes('you may hear one twice')).toBe(twice);
  });
});

it('"Remind me" has one name on the phone, so a tap on a later visit takes back what an earlier visit set', async () => {
  await mountWith({ granted: false, status: 'undetermined' });
  notifications.cancelScheduledNotification.mockClear();
  layoverService.setReturnDeadline.mockResolvedValueOnce({ reminderAt: new Date(NOW + 3 * HOUR).toISOString(), hardReturnTime: HARD_RETURN });
  await waitFor(() => expect(screen.getByTestId('layover-return-alerts-enable')).toBeTruthy());
  await act(async () => { fireEvent.press(screen.getByTestId('layover-return-alerts-enable')); });
  await waitFor(() => expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(1));
  expect(notifications.cancelScheduledNotification).toHaveBeenCalledWith('layover:sess-1:remind_me');
  expect(notifications.scheduleLocalNotificationAt.mock.calls[0][1]).toMatchObject({ identifier: 'layover:sess-1:remind_me' });
});

/* The phone records an alert for whoever is signed in when it is set. One set after its traveler signed out would show their flight to the next person, and no sign-out would find it. */
it.each(['while the server saves the reminder', 'while the phone sets the alert'])('"Remind me" leaves no alert behind for somebody who signs out %s', async (when) => {
  const { clearLayoverOfflineStorage } = require('../../../src/lib/layoverOfflineStorage');
  await mountWith({ granted: false, status: 'undetermined' });
  const saved = { reminderAt: new Date(NOW + 3 * HOUR).toISOString(), hardReturnTime: HARD_RETURN }, waiting = new Set<string>();
  const signOut = () => { void clearLayoverOfflineStorage(); };
  layoverService.setReturnDeadline.mockImplementationOnce(async () => { if (when.includes('server')) signOut(); return saved; });
  notifications.scheduleLocalNotificationAt.mockImplementation(async (_at: Date, a: { identifier: string }) => { if (when.includes('phone')) signOut(); waiting.add(a.identifier); return a.identifier; });
  notifications.cancelScheduledNotification.mockImplementation(async (name: string) => { waiting.delete(name); });
  await waitFor(() => expect(screen.getByTestId('layover-return-alerts-enable')).toBeTruthy());
  await act(async () => { fireEvent.press(screen.getByTestId('layover-return-alerts-enable')); });
  expect(layoverService.setReturnDeadline).toHaveBeenCalled();
  expect([...waiting]).toEqual([]);
});

it('"I\'m back at the airport" takes the alerts back, and leaving once more sets them again', async () => {
  notifications.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
  notifications.scheduleLocalNotificationAt.mockClear();
  notifications.scheduleLocalNotificationAt.mockImplementation(async () => `notif-${notifications.scheduleLocalNotificationAt.mock.calls.length}`);
  await AsyncStorage.clear();
  (global as any).__bundle = bundle();
  const out = { ...overviewBody(undefined), persisted: { state: 'stored' } };
  (global as any).__overview = out;
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByTestId('layover-checkpoint-back')).toBeTruthy());
  notifications.cancelScheduledNotification.mockClear();
  (global as any).__overview = { ...out, reentry: { state: 'reentered', reportedAt: new Date(NOW).toISOString(), refreshedAt: new Date(NOW).toISOString(), flight: { state: 'unavailable', reason: 'no_trip' }, security: { state: 'no_live_reading' } } };
  layoverService.getLayoverCheckpoints.mockResolvedValueOnce({ ok: true, available: true, checkpoints: [], airportPresence: 'airside' });
  await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-back')); });
  await waitFor(() => expect(notifications.cancelScheduledNotification.mock.calls.map((c: [string | null]) => c[0])).toEqual(expect.arrayContaining(['notif-1', 'notif-2'])));
  expect(await AsyncStorage.getItem(returnAlertsKey('sess-1'))).toBeNull();
  await waitFor(() => expect(screen.queryByTestId('layover-return-alerts-text')).toBeNull());
  // The server still keeps the time of the reminder. Neither it nor this phone will warn now.
  expect(screen.queryByText('Reminder set')).toBeNull();
  // And none can be set there: the dock no longer offers one, instead of answering that there is nothing to remind of.
  expect(screen.queryByTestId('layover-remind-me')).toBeNull();
  expect(screen.getByTestId('layover-footer-ask-locals')).toBeTruthy();
  (global as any).__overview = out;
  await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-left')); });
  await waitFor(() => expect(notifications.scheduleLocalNotificationAt).toHaveBeenCalledTimes(4));
  await waitFor(() => expect(screen.getByText('Reminder set')).toBeTruthy());
});

it('a reminder that a moved flight has overtaken is not offered again to a traveler who is back at the airport', async () => {
  notifications.getPermissionsAsync.mockResolvedValue({ granted: true, status: 'granted' });
  await AsyncStorage.clear();
  (global as any).__bundle = bundle();
  (global as any).__overview = {
    ...overviewBody({ action: 'reschedule', reason: 'moved', driftMinutes: 45, materialChange: true, firesAt: HARD_RETURN, staleFiresAt: HARD_RETURN }),
    reentry: { state: 'reentered', reportedAt: new Date(NOW).toISOString(), refreshedAt: new Date(NOW).toISOString(), flight: { state: 'unavailable', reason: 'no_trip' }, security: { state: 'no_live_reading' } },
  };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-ask-locals')).toBeTruthy());
  expect(screen.queryByTestId('layover-remind-me')).toBeNull();
  expect(screen.queryByTestId('reminder-drift')).toBeNull();
  expect(screen.queryByText('Reminder out of date')).toBeNull();
});
