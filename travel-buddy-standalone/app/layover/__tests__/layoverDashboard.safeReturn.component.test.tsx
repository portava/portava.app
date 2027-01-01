/**
 * Layover dashboard (app/layover/[id].tsx) — the Safe Return card is MOUNTED.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────────
 * A component that renders correctly in its own test but is imported by no
 * screen reaches no traveller — which is exactly what happened to
 * LayoverReturnPanel, 240 lines that nothing ever mounted. So this test renders
 * the real dashboard screen and asserts that the abort control and the
 * Ask-Compass panel are actually in the tree, and that the §15
 * `returnRoutePrimary` posture moves the card above the hero.
 *
 * The heavy sibling sections are stubbed; LayoverSafeReturnCard and
 * LayoverCompassCard are NOT — they are what is under test here.
 *
 * WIDENED 2026-09-13 (second pass): the §13 exploration collapse. See the block
 * of cases at the end of this file — and note that the sibling sections it
 * collapses are the STUBS above, so what those cases assert is the screen's own
 * decision to mount them or not, which is precisely the claim.
 *
 * WIDENED 2026-09-13: LayoverFlightChangeCard joins them, for the same reason
 * and with a sharper edge. It is the ONLY thing on this tree that produces a
 * §11 event, so the whole eight-step replanner is reachable by exactly one
 * component being in exactly one tree. A card that stopped being mounted would
 * take the pipeline back to having no caller outside `src/test/`, and every
 * other test in the repository would stay green.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import LayoverDashboardScreen from '../[id].tsx';

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'sess-1', ...((global as any).__routeParams ?? {}) }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
}));

// NOTE: intentional stub — requireActual pulls native-module internals that are
// not safe under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));

// NOTE: intentional stub — expo-notifications needs a native runtime; the
// dashboard's reminder path is not under test here.
jest.mock('../../../src/lib/safeNotifications', () => ({
  scheduleLocalNotificationAt: jest.fn(async () => null),
  cancelScheduledNotification: jest.fn(async () => undefined),
  // §17.1 L165 — whether an OS dialog is about to appear. Driven per test.
  notificationPromptWouldAppear: jest.fn(async () => false),
}));

// ── Heavy sibling sections, stubbed to null ───────────────────────────────────
// NOTE: intentional stubs — each pulls maps, discovery or presence chains that
// are irrelevant to whether the Safe Return card is mounted.
jest.mock('../../../src/components/layover/LayoverHero', () => {
  const { View } = require('react-native');
  return { LayoverHero: (props: any) => <View testID="layover-hero-stub">{props.flightNews}</View> };
});
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/CanILeaveCard', () => ({ CanILeaveCard: (props: any) => { (global as any).__leaveCardProps = props; return null; } })); jest.mock('../../../src/components/layover/LayoverConstraintsCard', () => { const { View } = require('react-native'); return { LayoverConstraintsCard: (props: any) => { (global as any).__constraintsCardProps = props; return <View testID="layover-constraints-card-stub" />; } }; }); // NOTE: intentional recording stub — the card has its own suite (LayoverConstraintsCard.component.test.tsx); here it proves the MOUNT and its props
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/AirportEssentialsCard', () => ({ AirportEssentialsCard: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverPlanSection', () => ({ LayoverPlanSection: () => null }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverRecsSection', () => ({ LayoverRecsSection: () => null }));
// NOTE: intentional stub — see above.
// NOT a null stub: the map card's own test proves it can BE a return CTA
// anchor, and this one proves the screen actually hands it one. A component
// that could anchor the CTA but is passed no return facts anchors nothing —
// the same reachability argument this whole file exists for (census L123).
jest.mock('../../../src/components/layover/LayoverMapCard', () => {
  const { View } = require('react-native');
  return {
    LayoverMapCard: (props: any) => {
      (global as any).__mapCardProps = props;
      return <View testID="layover-map-card-stub" />;
    },
  };
});
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/layover/LayoverPeopleSection', () => ({ LayoverPeopleSection: () => null }));

// ── The service the screen loads from ─────────────────────────────────────────
const CERTIFIED_AT = '2026-09-08T10:00:00.000Z';
const HARD_RETURN = '2026-09-08T13:40:00.000Z';

const CERTIFICATION = {
  engineVersion: '2026.09.02-3',
  feasibilityVersion: '2026.09.05-1',
  inputHash: 'a1b2c3d4e5f60718',
  computedAt: CERTIFIED_AT,
  verdict: 'tight',
  confidence: 'LOW',
  bufferPercentile: 'p90',
};

function overview(returnRoutePrimary: boolean) {
  return {
    session: {
      id: 'sess-1', userId: 'u-1', airportId: 'ap-1', tripId: null,
      arrivalTime: '2026-09-08T08:00:00.000Z', departureTime: new Date(Date.now() + 6 * 3_600_000).toISOString(), // ahead: once it has passed the page speaks of the past
      boardingTime: null, layoverMinutes: 480, flightType: 'international',
      immigrationRequired: true, checkedBags: false, loungeAccess: false,
      wantsToLeave: true, comfortLevel: 'moderate', vibeChips: [],
      manualAirportName: null, manualCity: null, manualCountry: null, manualIata: null,
      canonicalCityId: null, shareCityStatus: false, returnReminderAt: null,
      status: 'active', createdAt: '2026-09-08T07:00:00.000Z',
    },
    airport: {
      id: 'ap-1', iataCode: 'BKK', name: 'Suvarnabhumi', city: 'Bangkok',
      country: 'Thailand', countryCode: 'TH', timezone: 'Asia/Bangkok',
      lat: 13.68, lng: 100.74, verified: false,
    },
    window: {
      totalMinutes: 480, exitDelayMin: 40, returnBufferMin: 95, usableMinutes: 345,
      hardReturnTime: HARD_RETURN, earliestOutTime: '2026-09-08T08:40:00.000Z',
      breakdown: { baseBuffer: 60, immigrationExtra: 20, bagsExtra: 15, trafficExtra: 0, timeOfDayExtra: 0, totalBuffer: 95, exitDelay: 40 },
      tier: 'half_day', tierLabel: 'Half day', tierBlurb: 'Plenty of time.',
      overnight: false,
      returnState: returnRoutePrimary ? 'RETURN_NOW' : 'NORMAL',
      engineVersion: '2026.09.02-3',
    },
    advice: {
      verdict: 'tight', reasons: [], unknowns: [], reasonCodes: [],
      disclaimer: 'Estimates only.', engineVersion: '2026.09.02-3',
    },
    stops: [],
    planFit: { totalPlannedMin: 0, returnTravelMin: 0, neededMin: 0, usableMinutes: 345, fitsWindow: true, overflowMin: 0, backByTime: HARD_RETURN },
    share: { enabled: false, othersInCity: 0 },
    certification: CERTIFICATION,
    safeReturn: {
      safeReturnVersion: '2026.09.08-1',
      returnState: returnRoutePrimary ? 'RETURN_NOW' : 'NORMAL',
      explorationCollapsed: returnRoutePrimary,
      returnRoutePrimary,
      pinTerminalContext: returnRoutePrimary,
      notifyCrew: returnRoutePrimary,
      offerRecoveryHelp: false,
      primaryAction: returnRoutePrimary ? 'return_now' : 'explore',
      abortAvailable: true,
      minutesToHardReturn: returnRoutePrimary ? -3 : 220,
    },
    offlineBundle: {
      bundleVersion: '2026.09.08-1', sessionId: 'sess-1',
      certifiedAt: CERTIFIED_AT, staleAfter: '2026-09-08T10:15:00.000Z',
      certification: CERTIFICATION,
      returnDeadline: { hardReturnTime: HARD_RETURN, hardReturnLocal: '20:40', returnState: 'NORMAL', bufferMinutes: 95, returnReminderAt: null },
      airport: { iataCode: 'BKK', name: 'Suvarnabhumi', city: 'Bangkok', country: 'Thailand', timezone: 'Asia/Bangkok', lat: 13.68, lng: 100.74, terminalInfo: null },
      mapGeometry: { available: false, value: null, reason: 'no_envelope_geometry' },
      route: { available: false, value: null, reason: 'no_routing_provider' },
      flightStatus: { available: false, value: null, reason: 'no_flight_feed' },
      crewMeetingPoint: { available: false, value: null, reason: 'no_crew_storage' },
      translationPhrases: { available: false, value: null, reason: 'no_phrase_catalogue' },
      stops: [],
    },
    returnReminderAt: null,
    localTimes: {
      timezone: 'Asia/Bangkok', airportNow: '17:00', airportToday: '2026-09-08',
      arrivalLocal: '15:00', arrivalDay: '2026-09-08',
      departureLocal: '23:00', departureDay: '2026-09-08',
      boardingLocal: null, hardReturnLocal: '20:40',
    },
  };
}

let routePrimary = false;

// NOTE: intentional stub — the wire-level behaviour of these calls is covered by
// src/components/layover/__tests__/LayoverSafeReturnCard.component.test.tsx,
// which runs the real service against a fetch spy. Here the screen only needs
// data to render.
jest.mock('../../../src/services/layover', () => ({
  getLayoverOverview: jest.fn(async () => ({ ok: true, overview: (global as any).__overview })),
  getRecommendations: jest.fn(async () => ({ ok: true, recommendations: [] })),
  getLayoverBuddies: jest.fn(async () => ({ ok: true, city: 'Bangkok', buddies: [], refusal: null, safetyGate: null, trustRequirement: null, degraded: false, degradedReasons: [] })),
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
  leaveLayoverCrew: jest.fn(async () => ({ ok: false, message: 'stub' })),
  updateLayoverSession: jest.fn(async () => ({
    session: (global as any).__overview.session,
    replan: { ran: false, reason: 'window_unchanged', detail: 'no feasibility input moved' },
  })),
}));

beforeEach(() => {
  (global as any).__overview = overview(routePrimary);
});

/** Depth-first testIDs in render order. JSON.stringify cannot be used on the
 *  rendered tree — its props carry circular fiber references. */
function testIdOrder(): string[] {
  const ids: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const id = node.props?.testID;
    if (typeof id === 'string') ids.push(id);
    (node.children ?? []).forEach(walk);
  };
  walk(screen.toJSON());
  return ids;
}

test('the dashboard mounts the Safe Return card with a working abort control', async () => {
  routePrimary = false;
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-safe-return-card')).toBeTruthy());
  // §15.1 — the control is present on an active landside plan.
  expect(screen.getByTestId('return-to-airport-btn')).toBeTruthy();
  // §2.1 — the traveller can see when the answer was computed.
  expect(screen.getByTestId('safe-return-certification')).toBeTruthy();
  // The Compass panel — the only client caller of POST …/compass.
  expect(screen.getByTestId('layover-compass-card')).toBeTruthy();
});

test('a RETURN_NOW posture hoists the card above the hero', async () => {
  const o = overview(true), passed = new Date(Date.now() - 3 * 60_000).toISOString();
  (global as any).__overview = { ...o, window: { ...o.window, hardReturnTime: passed }, offlineBundle: { ...o.offlineBundle, returnDeadline: { ...o.offlineBundle.returnDeadline, hardReturnTime: passed } } };
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-safe-return-card')).toBeTruthy());
  expect(screen.getByText('Head back to the airport now')).toBeTruthy();
  // Past the deadline the card counts UP, rather than showing a negative.
  expect(screen.getByText(/3m past your return time/)).toBeTruthy();

  // The hoist itself: the card is emitted BEFORE the hero in the tree.
  const order = testIdOrder();
  expect(order.indexOf('layover-safe-return-card')).toBeLessThan(order.indexOf('layover-hero-stub'));
});

test('a NORMAL posture leaves the card below the hero, with the plan it aborts', async () => {
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-safe-return-card')).toBeTruthy());
  const order = testIdOrder();
  expect(order.indexOf('layover-safe-return-card')).toBeGreaterThan(order.indexOf('layover-hero-stub'));
});

test('the dashboard mounts the flight-change card — the §11 ingest reaches a traveller', async () => {
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-flight-change-card')).toBeTruthy());
  // The producer control itself, not just the card frame.
  expect(screen.getByTestId('flight-shift-60')).toBeTruthy();
  expect(screen.getByTestId('flight-shift--15')).toBeTruthy();
});

// ── §13 L120 / L141 — the exploration block collapses on the certified posture ─
//
// WIDENED 2026-09-13 (second pass). `explorationCollapsed` had been derived,
// published, tested server-side and read by NOTHING for two censuses, while
// `returnRoutePrimary` — the field beside it in the same object — was read.
// That is the failure mode this file was written for, one field over.
//
// Every case below drives `explorationCollapsed` INDEPENDENTLY of
// `returnRoutePrimary`, because the two are equal in production
// (`safeReturnPosture` sets both to `escalated`) and a test that moved them
// together would pass just as happily against a screen that read the wrong one.
//
// MUTATIONS RUN AGAINST `app/layover/[id].tsx`, each reverted and `cmp`-verified
// byte-identical afterwards. 9 pass / 0 fail unmutated:
//   1. the derivation keyed off `returnRoutePrimary` instead of
//      `explorationCollapsed` ............................... 4 failed
//   2. the derivation forced to `false` (never collapse) ..... 3 failed
//   3. "Show them anyway" wired to a no-op `onPress` ......... 1 failed
//   4. `&& !showExploration` dropped, so the override cannot win
//      ..................................................... 1 failed
//
// Mutation 1 is the one worth reading. It fails FOUR cases and not one, because
// three of the four collapse cases carry `returnRoutePrimary: false` — if the
// fixture had moved the two fields together the way production does, a screen
// reading the wrong field would have been green.

function postureOverview(patch: Record<string, unknown>) {
  const base = overview(false);
  return { ...base, safeReturn: { ...base.safeReturn, ...patch } };
}

test('a collapsed posture replaces the exploration block with a notice', async () => {
  (global as any).__overview = postureOverview({
    explorationCollapsed: true,
    returnState: 'RETURN_NOW',
    primaryAction: 'return_now',
  });
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-exploration-collapsed')).toBeTruthy());
  expect(screen.queryByTestId('layover-exploration')).toBeNull();
  expect(screen.getByTestId('layover-exploration-collapsed-title')).toHaveTextContent(
    "It's time to head back",
  );
  // The explainer is NOT an exploration affordance and stays mounted.
  expect(screen.getByTestId('layover-compass-card')).toBeTruthy();
  // §15.1 — so does the abort.
  expect(screen.getByTestId('return-to-airport-btn')).toBeTruthy();
});

test('CONNECTION_AT_RISK names the reason it collapsed', async () => {
  (global as any).__overview = postureOverview({
    explorationCollapsed: true,
    returnState: 'CONNECTION_AT_RISK',
    primaryAction: 'recover_connection',
  });
  await render(<LayoverDashboardScreen />);

  // Scoped to the notice's own node: the Safe Return card says the same
  // sentence in the same posture, and an unscoped getByText finds both.
  await waitFor(() =>
    expect(screen.getByTestId('layover-exploration-collapsed-title')).toHaveTextContent(
      'Your connection is at risk',
    ),
  );
});

test('collapsed is not hidden — one press restores the whole block', async () => {
  (global as any).__overview = postureOverview({
    explorationCollapsed: true,
    returnState: 'RETURN_NOW',
    primaryAction: 'return_now',
  });
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-exploration-show-anyway')).toBeTruthy());
  fireEvent.press(screen.getByTestId('layover-exploration-show-anyway'));
  await waitFor(() => expect(screen.getByTestId('layover-exploration')).toBeTruthy());
  expect(screen.queryByTestId('layover-exploration-collapsed')).toBeNull();
});

test('the collapse is keyed on explorationCollapsed, not on the hoist beside it', async () => {
  // returnRoutePrimary TRUE, explorationCollapsed FALSE: the card hoists and
  // the city stays. A screen that keyed the collapse off the hoist fails here.
  (global as any).__overview = postureOverview({
    explorationCollapsed: false,
    returnRoutePrimary: true,
    returnState: 'RETURN_NOW',
    primaryAction: 'return_now',
  });
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-exploration')).toBeTruthy());
  expect(screen.queryByTestId('layover-exploration-collapsed')).toBeNull();
  const order = testIdOrder();
  expect(order.indexOf('layover-safe-return-card')).toBeLessThan(order.indexOf('layover-hero-stub'));
});

test('a NORMAL posture leaves the exploration block standing', async () => {
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-exploration')).toBeTruthy());
  expect(screen.queryByTestId('layover-exploration-collapsed')).toBeNull();
});

// ── §17.1 L165 — the permission is explained BEFORE the OS asks ──────────────
//
// The request was already contextual — it fires inside the "Remind me" tap and
// nowhere else — and that half was never the gap. The gap was that nothing said
// WHY, and the OS dialog cannot: the sentence it shows is the app's name and
// the word "notifications".
//
// MUTATIONS, each against the screen, reverted and `cmp`-verified. 13 pass / 0
// fail unmutated:
//   1. `handleReminder` calling `scheduleReminder` directly (no sheet) 3 failed
//   2. the probe replaced by `true` — the sheet shown unconditionally   1 failed
//   3. "Not now" wired to `scheduleReminder` instead of dismissing      1 failed

const notifications = require('../../../src/lib/safeNotifications');
const layoverService = require('../../../src/services/layover');

test('a traveller whose phone is about to ask is told why first', async () => {
  notifications.notificationPromptWouldAppear.mockResolvedValueOnce(true);
  layoverService.setReturnDeadline.mockClear();
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-remind-me')).toBeTruthy());
  fireEvent.press(screen.getByTestId('layover-remind-me'));

  await waitFor(() => expect(screen.getByText('Let us warn you when to head back')).toBeTruthy());
  // The reason is SPECIFIC to this permission, not a generic "enable alerts".
  expect(screen.getByText(/safe return time can move/)).toBeTruthy();
  // Nothing has been scheduled or written yet — the explanation precedes the ask.
  expect(layoverService.setReturnDeadline).not.toHaveBeenCalled();
  expect(notifications.scheduleLocalNotificationAt).not.toHaveBeenCalled();
});

test('continuing from the rationale proceeds to the real reminder', async () => {
  notifications.notificationPromptWouldAppear.mockResolvedValueOnce(true);
  layoverService.setReturnDeadline.mockClear();
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-remind-me')).toBeTruthy());
  fireEvent.press(screen.getByTestId('layover-remind-me'));
  await waitFor(() => expect(screen.getByText('Continue')).toBeTruthy());
  fireEvent.press(screen.getByText('Continue'));

  await waitFor(() => expect(layoverService.setReturnDeadline).toHaveBeenCalledWith('sess-1', 30));
});

test('a traveller who already granted permission is not shown an explanation', async () => {
  // The probe answers false, which is the production case for anyone who has
  // used the reminder once. An explanation on every tap is how people learn to
  // dismiss the one that matters.
  layoverService.setReturnDeadline.mockClear();
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-remind-me')).toBeTruthy());
  fireEvent.press(screen.getByTestId('layover-remind-me'));

  await waitFor(() => expect(layoverService.setReturnDeadline).toHaveBeenCalledWith('sess-1', 30));
  expect(screen.queryByText('Let us warn you when to head back')).toBeNull();
});

test('"Not now" dismisses the explanation and asks the OS for nothing', async () => {
  notifications.notificationPromptWouldAppear.mockResolvedValueOnce(true);
  layoverService.setReturnDeadline.mockClear();
  notifications.scheduleLocalNotificationAt.mockClear();
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-remind-me')).toBeTruthy());
  fireEvent.press(screen.getByTestId('layover-remind-me'));
  await waitFor(() => expect(screen.getByText('Not now')).toBeTruthy());
  fireEvent.press(screen.getByText('Not now'));

  await waitFor(() => expect(screen.queryByText('Let us warn you when to head back')).toBeNull());
  expect(layoverService.setReturnDeadline).not.toHaveBeenCalled();
  expect(notifications.scheduleLocalNotificationAt).not.toHaveBeenCalled();
});

// ══════════════════════════════════════════════════════════════════════════
// §5 L42 — "RETURN_SOON → RETURN_NOW: switch primary CTA to Return to Airport"
//
// The footer held "Remind me / Ask locals / End" in every posture, which §5's
// row recorded as "No CTA ever switches" and §13.4 declined to fix because
// doing it honestly meant lifting the abort out of the card. It is lifted
// (`useSafeReturnAbort`), so the footer's primary slot can fire the SAME
// abort the card does, and the contract it returns still lands in one place.
//
// The switch is keyed on the server's `returnRoutePrimary`. That matters: a
// footer that re-derived RETURN_NOW from a local clock would be a second
// opinion about the one number a traveller acts on.
// ══════════════════════════════════════════════════════════════════════════

test('L42 — at RETURN_NOW the primary footer control IS Return to airport', async () => {
  (global as any).__overview = overview(true);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-footer-return-now')).toBeTruthy());
  // And the control it replaced is gone: a reminder is a promise about a
  // future that has arrived.
  expect(screen.queryByTestId('layover-remind-me')).toBeNull();
});

test('L42 — in a NORMAL posture the footer is unchanged', async () => {
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-remind-me')).toBeTruthy());
  expect(screen.queryByTestId('layover-footer-return-now')).toBeNull();
});

test('L42 — the footer CTA fires the SAME abort, not a second one', async () => {
  layoverService.returnToAirportNow.mockClear();
  (global as any).__overview = overview(true);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-footer-return-now')).toBeTruthy());
  fireEvent.press(screen.getByTestId('layover-footer-return-now'));

  await waitFor(() => expect(layoverService.returnToAirportNow).toHaveBeenCalledTimes(1));
  expect(layoverService.returnToAirportNow).toHaveBeenCalledWith('sess-1');
});

test('L42 — the card and the footer share one controller, so two taps are one POST', async () => {
  // The double-press guard lives in the hook, not in either control. If each
  // control owned its own abort this would be 2.
  layoverService.returnToAirportNow.mockClear();
  // A DEFERRED, not a timer: the abort must still be in flight when the second
  // control is pressed, and the test must not leave a pending promise behind
  // for the next one.
  let release: (v: unknown) => void = () => {};
  layoverService.returnToAirportNow.mockImplementation(
    () => new Promise((resolve) => { release = resolve; }),
  );
  (global as any).__overview = overview(true);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-footer-return-now')).toBeTruthy());
  // AWAITED, both of them. RNTL v14's `fireEvent` is async: it opens an act()
  // scope and closes it when its promise settles. Two un-awaited presses leave
  // two act() scopes open, React 19's act queue is never drained, and from
  // here on in this file `render()` commits NOTHING — a later test sees an
  // empty tree and reads as "the component is not mounted". Awaiting does not
  // weaken the claim: `returnToAirportNow` is still the unresolved deferred
  // above, so the abort is genuinely in flight when the second control is
  // pressed, which is the whole point of the case.
  await fireEvent.press(screen.getByTestId('layover-footer-return-now'));
  await fireEvent.press(screen.getByTestId('return-to-airport-btn'));

  await waitFor(() => expect(layoverService.returnToAirportNow).toHaveBeenCalledTimes(1));
  await act(async () => { release({ kind: 'offline' }); });
  layoverService.returnToAirportNow.mockImplementation(async () => ({ kind: 'offline' }));
});

// ══════════════════════════════════════════════════════════════════════════
// §13 L123 — the map's airport element is HANDED the return facts
// ══════════════════════════════════════════════════════════════════════════

test('L123 — the screen passes the certified return anchor to the map card', async () => {
  (global as any).__mapCardProps = null;
  const o = overview(false), certified = new Date(Date.now() + 220 * 60_000).toISOString();
  (global as any).__overview = { ...o, window: { ...o.window, hardReturnTime: certified }, safeReturn: { ...o.safeReturn, minutesToHardReturn: 260 } }; // read 40 minutes ago
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect((global as any).__mapCardProps).toBeTruthy());
  const anchor = (global as any).__mapCardProps.airportReturn;
  expect(anchor).toBeTruthy();
  // The SERVER's hour and state, not a local re-derivation. The minutes until that hour run on, as in the clock at the top.
  expect(anchor.hardReturnTime).toBe(certified);
  expect(anchor.minutesToHardReturn).toBe(220);
  expect(anchor.returnState).toBe('NORMAL');
  expect(anchor.canReturn).toBe(true);

  // And the action is the screen's ONE abort, not a second POST of its own.
  layoverService.returnToAirportNow.mockClear();
  await act(async () => { anchor.onReturnNow(); });
  await waitFor(() => expect(layoverService.returnToAirportNow).toHaveBeenCalledTimes(1));
  expect(layoverService.returnToAirportNow).toHaveBeenCalledWith('sess-1');
});

// ── §4 / §5 / §12.1 (census L22, L35, L49) — the constraints card is REACHABLE ─
//
// A card with its own green suite and no mount is a helper with no caller. This
// is the one assertion in the repository that fails when
// `<LayoverConstraintsCard>` is removed from the dashboard, and it pins the two
// things the screen owes the card: THIS session, and a re-read of the screen
// after a declaration — the verdict and the deadline may both have moved.
test('the dashboard mounts the constraints card for this session, directly under the verdict', async () => {
  (global as any).__constraintsCardProps = null;
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-constraints-card-stub')).toBeTruthy());
  const props = (global as any).__constraintsCardProps;
  expect(props.sessionId).toBe('sess-1');
  expect(props.canEdit).toBe(true);

  const order = testIdOrder();
  expect(order.indexOf('layover-constraints-card-stub')).toBeGreaterThan(order.indexOf('layover-hero-stub'));
  expect(order.indexOf('layover-constraints-card-stub')).toBeLessThan(order.indexOf('layover-flight-change-card'));

  // A declaration re-reads the dashboard rather than leaving the old verdict up.
  const before = layoverService.getLayoverOverview.mock.calls.length;
  await act(async () => { props.onChanged(); });
  await waitFor(() => expect(layoverService.getLayoverOverview.mock.calls.length).toBeGreaterThan(before));
  // Opened the ordinary way, the start sheet reported nothing to pass on.
  expect(props.creationNotice).toBeNull();
});

test('what the start sheet could not store reaches the constraints card — it is not dropped at the route', async () => {
  // `LayoverModeSheet` opens `/layover/<id>?constraints=not_stored` when the
  // create answered that the bag answer was not kept. The screen owes the card
  // that one fact; before LAY-FIX the create's answer was discarded outright.
  (global as any).__routeParams = { constraints: 'not_stored' };
  (global as any).__constraintsCardProps = null;
  (global as any).__overview = overview(false);
  try {
    await render(<LayoverDashboardScreen />);
    await waitFor(() => expect(screen.getByTestId('layover-constraints-card-stub')).toBeTruthy());
    expect((global as any).__constraintsCardProps.creationNotice).toBe('not_stored');
  } finally {
    (global as any).__routeParams = undefined;
  }
});

// ══════════════════════════════════════════════════════════════════════════
// §15 L42 — the SAME-TICK double tap. At the foot of the file, away from the
// other L42 cases, because line 546 above is cited by census-layover and an
// insertion before it would move the citation.
// ══════════════════════════════════════════════════════════════════════════

test('L42 — SAME TICK: the footer and the card pressed in one frame are still one POST', async () => {
  // THE CASE "L42 — the card and the footer share one controller" STOPPED
  // EXERCISING. It used to fire both presses without awaiting either; commit
  // 27b85202 awaited them (correctly — two sibling un-awaited RNTL v14 presses
  // leave two act() scopes open and kill every later render in this file). But
  // an awaited first press lets React COMMIT `busy` before the second press is
  // dispatched, so that case now proves only what a state-only guard would
  // also pass: "a second press after the first has rendered is ignored".
  //
  // The claim the shared controller exists for is the other one: two presses
  // that land BEFORE any commit. Both go inside ONE outer act() — the pattern
  // `LayoverSafeReturnCard.component.test.tsx` ("a double tap fires exactly one
  // request") established as valid under RNTL v14 and React 19: the outer
  // scope restores actScopeDepth when it closes, so the two inner scopes the
  // presses open cannot leak into the next test. Nothing is awaited between
  // the two dispatches, so the second handler runs against the state the first
  // one saw — and only a guard written SYNCHRONOUSLY (the ref in
  // `useSafeReturnAbort`) stops it.
  layoverService.returnToAirportNow.mockClear();
  let release: (v: unknown) => void = () => {};
  layoverService.returnToAirportNow.mockImplementation(
    () => new Promise((resolve) => { release = resolve; }),
  );
  (global as any).__overview = overview(true);
  await render(<LayoverDashboardScreen />);

  await waitFor(() => expect(screen.getByTestId('layover-footer-return-now')).toBeTruthy());
  const footer = screen.getByTestId('layover-footer-return-now');
  const card = screen.getByTestId('return-to-airport-btn');
  await act(async () => {
    fireEvent.press(footer);
    fireEvent.press(card);
  });

  await waitFor(() => expect(layoverService.returnToAirportNow).toHaveBeenCalledTimes(1));
  expect(layoverService.returnToAirportNow).toHaveBeenCalledWith('sess-1');
  // Still exactly one once the abort settles: the second press was not queued
  // behind the first, it was refused.
  await act(async () => { release({ kind: 'offline' }); });
  expect(layoverService.returnToAirportNow).toHaveBeenCalledTimes(1);
  layoverService.returnToAirportNow.mockImplementation(async () => ({ kind: 'offline' }));
});

// census-layover L120 — "at RETURN_NOW … prioritise airport route". The footer
// gives the exploration slot to directions to THIS airport, routed by the OS
// maps app (Portava has no routing provider and reads no location for it).
test('L120 — at RETURN_NOW the footer offers directions to the airport, in place of asking locals', async () => {
  const { Linking } = require('react-native');
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
  (global as any).__overview = overview(true);
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-directions')).toBeTruthy());
  expect(screen.queryByTestId('layover-footer-ask-locals')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId('layover-footer-directions')); });
  expect(open).toHaveBeenCalledTimes(1);
  expect(String(open.mock.calls[0]![0])).toMatch(/13\.68,100\.74/);
  open.mockRestore();
});

test('L120 — in a NORMAL posture the footer keeps "Ask locals" and offers no directions', async () => {
  (global as any).__overview = overview(false);
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-ask-locals')).toBeTruthy());
  expect(screen.queryByTestId('layover-footer-directions')).toBeNull();
});

test('L120 — an airport with no coordinate (0,0 is the column default) gets no guessed directions', async () => {
  const o = overview(true);
  (global as any).__overview = { ...o, airport: { ...o.airport, lat: 0, lng: 0 } };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-return-now')).toBeTruthy());
  expect(screen.queryByTestId('layover-footer-directions')).toBeNull();
  expect(screen.getByTestId('layover-footer-ask-locals')).toBeTruthy();
});

test('on the way back the hour stays at the foot of the page, without the buttons of an open plan', async () => {
  const o = overview(false);
  (global as any).__overview = { ...o, session: { ...o.session, status: 'returning', departureTime: new Date(Date.now() + 5 * 3_600_000).toISOString() } };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByText('You have started your way back to the airport. The plan is closed.')).toBeTruthy());
  expect(screen.getByTestId('layover-dock-hour')).toHaveTextContent(/8:40/);
  expect(screen.queryByText(/You can still read this page/)).toBeNull(); // the words of a layover that ended
  expect(screen.queryByTestId('layover-footer-ask-locals')).toBeNull();
  expect(screen.queryByLabelText('End this layover')).toBeNull();
});

test('a finished layover whose flight has gone does not open with an alarm', async () => {
  const o = overview(true);
  const gone = new Date(Date.now() - 3_600_000).toISOString();
  (global as any).__overview = { ...o, session: { ...o.session, status: 'completed', departureTime: gone } };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-safe-return-card')).toBeTruthy());
  const order = testIdOrder();
  expect(order.indexOf('layover-safe-return-card')).toBeGreaterThan(order.indexOf('layover-hero-stub'));
  expect(screen.queryByText(/time to head back/i)).toBeNull();
});

test('back at the airport the page says so, and its foot names the flight once the return hour has passed', async () => {
  const o = overview(true);
  (global as any).__overview = {
    ...o, session: { ...o.session, status: 'returning', departureTime: new Date(Date.now() + 5 * 3_600_000).toISOString() },
    reentry: { state: 'reentered', reportedAt: new Date(Date.now() - 600_000).toISOString(), refreshedAt: new Date().toISOString(), flight: { state: 'not_linked' }, security: { state: 'no_live_reading' } },
  };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByText('You are back at the airport. The plan is closed.')).toBeTruthy());
  expect(screen.queryByText(/started your way back/)).toBeNull();
  expect(screen.getByTestId('layover-dock-hour')).toHaveTextContent(/^Your flight leaves at/);
});

// ── One rule for where somebody stands: the card, the foot, the map, the answer ──

const BACK = { state: 'reentered', reportedAt: new Date(Date.now() - 600_000).toISOString(), refreshedAt: new Date().toISOString(), flight: { state: 'not_linked' }, security: { state: 'no_live_reading' } };

test('back at the airport with the plan still open: nobody is sent there, and the plan can still be closed', async () => {
  (global as any).__mapCardProps = null;
  (global as any).__overview = { ...overview(true), reentry: BACK };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByText(/^You reported being back at/)).toBeTruthy());
  expect(screen.getByTestId('layover-dock-hour')).toHaveTextContent(/^Your flight leaves at/); // the hour of the card, not "Be back by"
  expect(screen.queryByTestId('layover-footer-return-now')).toBeNull();
  expect(screen.queryByTestId('layover-footer-directions')).toBeNull();
  expect(screen.queryByText('Return to airport')).toBeNull();
  expect(screen.getByLabelText('End this layover')).toBeTruthy();
  expect(screen.getByText('You are back at the airport')).toBeTruthy(); // the notice of what is put away
  expect((global as any).__leaveCardProps.closed).toBe('back');

  layoverService.returnToAirportNow.mockClear();
  await act(async () => { fireEvent.press(screen.getByText('Close my plan')); });
  await waitFor(() => expect(layoverService.returnToAirportNow).toHaveBeenCalledTimes(1));
});

test('on a server that keeps the layover open, a plan closed by somebody who is back is not offered for closing again', async () => {
  (global as any).__mapCardProps = null;
  (global as any).__overview = { ...overview(false), reentry: BACK };
  layoverService.returnToAirportNow.mockResolvedValueOnce({ kind: 'ok', result: { returnContract: { hardReturnTime: HARD_RETURN, minutesToHardReturn: 220, bufferMinutes: 95, airport: { iataCode: 'BKK', timezone: 'Asia/Bangkok' }, route: null, certification: CERTIFICATION }, posture: null, cancelledStopIds: [], effects: [], statusCapability: 'flag_off', statusApplied: false } });
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByText('Close my plan')).toBeTruthy());
  await act(async () => { fireEvent.press(screen.getByText('Close my plan')); });
  await waitFor(() => expect(screen.getByText('Your plan is closed')).toBeTruthy());
  expect(screen.queryByText('Close my plan')).toBeNull();
  expect(screen.queryByText(/You can close your plan now/)).toBeNull();
  await waitFor(() => expect((global as any).__mapCardProps.airportReturn.closedNote).toBe('You are back at the airport, and your plan is closed.'));
});

test('a press in the dock that fails is answered there, and still sends back', async () => {
  (global as any).__overview = overview(true);
  layoverService.returnToAirportNow.mockResolvedValueOnce({ kind: 'offline' });
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-return-now')).toBeTruthy());
  await act(async () => { fireEvent.press(screen.getByTestId('layover-footer-return-now')); });
  await waitFor(() => expect(screen.getByText('We could not reach Rumazi. Your plan may still be open. Head back all the same.')).toBeTruthy());
  expect(screen.getByTestId('layover-footer-return-now')).toBeTruthy();
});

test('back with hours in hand the dock offers no reminder to go back, and on the way back it has the directions', async () => {
  (global as any).__overview = { ...overview(false), reentry: BACK };
  const back = await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-ask-locals')).toBeTruthy());
  expect(screen.queryByTestId('layover-remind-me')).toBeNull();
  await back.unmount();
  const o = overview(false);
  (global as any).__overview = { ...o, session: { ...o.session, status: 'returning' } };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-directions')).toBeTruthy());
  expect(screen.queryByTestId('layover-remind-me')).toBeNull();
  expect(screen.queryByTestId('layover-footer-return-now')).toBeNull(); // the plan is closed already
  expect(screen.queryByTestId('layover-footer-ask-locals')).toBeNull();
});

const REPORT = (state: string) => ({ status: 'known', state, source: 'ledger', reportedBy: 'traveller', recordedAt: '2026-09-08T10:00:00.000Z', baselineDepartureTime: null, recovery: null });

test('the flight is recorded as cancelled: the dock shows the way to the airport, and the reminder is there again with a new flight', async () => {
  const { Linking } = require('react-native');
  const go = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
  (global as any).__overview = { ...overview(false), disruption: REPORT('CANCELLED') };
  const off = await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-directions')).toBeTruthy());
  expect(screen.queryByTestId('layover-remind-me')).toBeNull(); // for the hour of a flight that does not leave
  expect(screen.getByTestId('layover-footer-ask-locals')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByTestId('layover-footer-directions')); });
  expect(String(go.mock.calls[0]![0])).toMatch(/13\.68,100\.74/);
  go.mockRestore();
  await off.unmount();
  (global as any).__overview = { ...overview(false), disruption: REPORT('RECOVERY') };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-remind-me')).toBeTruthy());
  expect(screen.queryByTestId('layover-footer-directions')).toBeNull();
});

test('a new flight whose time is not entered: nobody is offered a reminder for the hour of the old one', async () => {
  const o = overview(false), rebooked = (before: string) => ({ ...o, disruption: { ...REPORT('RECOVERY'), baselineDepartureTime: before } });
  (global as any).__overview = rebooked(o.session.departureTime);
  const old = await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-footer-directions')).toBeTruthy());
  expect(screen.queryByTestId('layover-remind-me')).toBeNull();
  await old.unmount();
  (global as any).__overview = rebooked(new Date(Date.parse(o.session.departureTime) - 3_600_000).toISOString()); // entered: the page has another hour
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-remind-me')).toBeTruthy());
});

test('an hour to be back by that is not today says so in the dock', async () => {
  const o = overview(false), at = new Date(Date.now() + 26 * 3_600_000).toISOString(), leaves = new Date(Date.now() + 29 * 3_600_000).toISOString();
  (global as any).__overview = { ...o, session: { ...o.session, departureTime: leaves }, window: { ...o.window, hardReturnTime: at }, offlineBundle: { ...o.offlineBundle, returnDeadline: { ...o.offlineBundle.returnDeadline, hardReturnTime: at } } };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-dock-hour')).toHaveTextContent(/^(Be back|Last confirmed return time,) (tomorrow|on \w+, \w+ \d+)/));
});

test('closed by the server while a delay is recorded: no dock, and the card that sends people back has the directions', async () => {
  const { Linking } = require('react-native');
  const go = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
  const o = overview(true), gone = { ...o, session: { ...o.session, status: 'expired', departureTime: new Date(Date.now() - 3_600_000).toISOString() } };
  (global as any).__overview = { ...gone, disruption: REPORT('DELAYED') };
  const late = await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('safe-return-directions')).toBeTruthy());
  expect(screen.queryByTestId('layover-footer-directions')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId('safe-return-directions')); });
  expect(String(go.mock.calls[0]![0])).toMatch(/13\.68,100\.74/);
  go.mockRestore();
  await late.unmount();
  // Nothing recorded: the flight has gone, and nobody is sent anywhere.
  (global as any).__overview = { ...gone, disruption: { ...REPORT('CONNECTION'), source: 'default', recordedAt: null } };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-safe-return-card')).toBeTruthy());
  expect(screen.queryByTestId('safe-return-directions')).toBeNull();
});

test('back at the airport the map offers no way there either', async () => {
  (global as any).__mapCardProps = null;
  (global as any).__overview = { ...overview(false), reentry: BACK };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect((global as any).__mapCardProps).toBeTruthy());
  expect((global as any).__mapCardProps.airportReturn).toMatchObject({ canReturn: false, minutesToHardReturn: null, stateWords: 'Back at the airport', hourWords: expect.stringMatching(/^The time to be back was 8:40\sPM\.$/) });
});

test('the answer to "Can I leave?" is open only while the plan is', async () => {
  (global as any).__overview = overview(false);
  const open = await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByTestId('layover-hero-stub')).toBeTruthy());
  expect((global as any).__leaveCardProps.closed).toBeNull();
  await open.unmount();
  const o = overview(false);
  (global as any).__overview = { ...o, session: { ...o.session, status: 'returning' } };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByText(/started your way back/)).toBeTruthy());
  expect((global as any).__leaveCardProps.closed).toBe('returning');
});

test('stops that could not be cleared can still be cleared on the way back', async () => {
  const o = overview(true);
  const left = { id: 'stop-1', title: 'Night market', description: null, stopOrder: 1, durationMin: 60, travelMin: 20, placeId: null, recommendationId: null, lat: null, lng: null, locationLabel: null, insideAirport: false, source: 'user' };
  (global as any).__overview = { ...o, session: { ...o.session, status: 'returning' }, stops: [left] };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByText('Close my plan')).toBeTruthy());
  expect(screen.getByTestId('safe-return-close-note')).toHaveTextContent('Your plan still has a stop outside the airport. Closing it removes it.');
});

test.each([['under the flight times', false, 'layover-hero-stub'], ['in the return card, while that stands above the clock', true, 'layover-safe-return-card']])(
  'the short way to a changed flight stands once, %s', async (_where, due, holder) => {
    (global as any).__overview = overview(due as boolean);
    await render(<LayoverDashboardScreen />);
    await waitFor(() => expect(screen.getByTestId('layover-flight-news')).toBeTruthy());
    const order = testIdOrder();
    expect(order.filter((id) => id === 'layover-flight-news')).toHaveLength(1);
    expect(order.indexOf('layover-flight-news')).toBeGreaterThan(order.indexOf(holder as string));
    expect(order.indexOf('layover-flight-news')).toBeLessThan(order.indexOf('layover-flight-change-card'));
  });

test('a layover that takes no reports offers no way to them', async () => {
  const o = overview(false);
  (global as any).__overview = { ...o, session: { ...o.session, status: 'completed' } };
  await render(<LayoverDashboardScreen />);
  await waitFor(() => expect(screen.getByText('You told us you made your flight. You can still read this page, but the plan can no longer be changed.')).toBeTruthy());
  expect(screen.queryByTestId('layover-flight-news')).toBeNull();
});
