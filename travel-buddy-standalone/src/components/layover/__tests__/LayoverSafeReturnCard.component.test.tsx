/**
 * LayoverSafeReturnCard — §15.1 one-tap abort, end to end from the press.
 *
 * ── WHAT WOULD TURN THIS RED ─────────────────────────────────────────────────
 * "The button exists" is not "the button calls the endpoint", so nothing here
 * mocks `services/layover`. The real service module runs; only `fetch` and the
 * two auth modules underneath it are replaced. The URL, the method and the
 * number of requests are asserted directly on the fetch spy — a handler wired
 * to the wrong route, or to nothing, fails.
 *
 * The response bodies are transcribed from the server that produces them
 * (artifacts/api-server/src/routes/airport.ts and
 *  services/airport/LayoverSafeReturnService.ts): the 200 is a whole
 * `AbortResult` + `statusCapability`, and the 500 is the real failure body,
 * which carries `ok:false` AND `returnContract` AND `posture`. A UI that
 * rendered a generic error on that path fails the partial-abort test.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { LayoverSafeReturnCard } from '../LayoverSafeReturnCard.tsx';
import { useSafeReturnAbort } from '../useSafeReturnAbort.ts';
import type { LayoverOverview } from '../../../services/layover.ts';

/**
 * The card no longer owns the abort: `useSafeReturnAbort` does, because the
 * footer CTA and the map's airport element fire the SAME one (census L42,
 * L123). This harness is the screen's half of that arrangement, and it is
 * deliberately the real hook rather than a stub — every claim below is still
 * "the press reaches `/return-now`", not "the press calls a spy".
 */
function CardUnderTest(props: {
  overview: LayoverOverview; nowMs: number; canAbort: boolean; onAborted?: () => void; onDirections?: () => void;
}) {
  const abort = useSafeReturnAbort(props.overview.session.id, props.onAborted);
  return (
    <LayoverSafeReturnCard
      overview={props.overview}
      nowMs={props.nowMs}
      canAbort={props.canAbort}
      abort={abort} onDirections={props.onDirections}
    />
  );
}

// NOTE: intentionally exhaustive — requireActual on lib/supabase.ts constructs a
// real Supabase client through SecureStoreAdapter, which needs native modules.
// The consent form and its request helper observe the same SDK session.
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let mockToken = 'test-token';

// NOTE: intentionally exhaustive — apiToken.ts imports lib/supabase.ts at module
// scope; a requireActual spread would defeat the mock above.
jest.mock('../../../services/apiToken.ts', () => ({
  freshToken: jest.fn(async () => mockToken),
}));

jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top:0,right:0,bottom:0,left:0 }) }));

// ── Fixtures, transcribed from the server ─────────────────────────────────────

const CERTIFIED_AT = '2026-09-08T10:00:00.000Z';
const CERTIFIED_MS = Date.parse(CERTIFIED_AT);
const HARD_RETURN = '2026-09-08T13:40:00.000Z';

test('a server-offered Safe Return opens the existing consent setup with the certified clock locked', async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://layover.test';
  mockToken = observedOwnerAccessToken('traveler', 'session');
  setDiscoveryViewerFromSession('traveler');
  seedObservedOwnerSession('traveler', 'session');
  fetchSpy.mockImplementation(async (url:string) => {
    if (String(url).endsWith('/sessions')) return jsonResponse(201,{ok:true,session:{id:'timer',status:'pending'}});
    if (String(url).endsWith('/timer/start')) return jsonResponse(200,{ok:true,session:{id:'timer',status:'active'}});
    return jsonResponse(200, String(url).includes('/sessions/active') ? {session:null} : {contacts:[]});
  });
  const overview=overviewFixture(); overview.safeReturnProduct={available:true,reason:null,certifiedDeadline:HARD_RETURN,session:null};
  await render(<CardUnderTest overview={overview} nowMs={CERTIFIED_MS} canAbort />);
  await fireEvent.press(screen.getByTestId('layover-product-setup'));
  await waitFor(() => expect(screen.getByTestId('layover-certified-timer')).toBeTruthy());
  expect(screen.getByTestId('layover-certified-timer')).toHaveTextContent(/^Airport return deadline: 8:40\sPM\. /); // Bangkok's clock, as on the page
  expect(screen.queryByText('30 minutes')).toBeNull();
  await fireEvent.press(screen.getByText('Start Safe Return'));
  await waitFor(() => expect(fetchSpy.mock.calls.some(([url,options]) => String(url).endsWith('/me/safe-return/sessions') && options?.method==='POST')).toBe(true));
  const request=fetchSpy.mock.calls.find(([url,options]) => String(url).endsWith('/me/safe-return/sessions') && options?.method==='POST')!;
  const body:unknown=JSON.parse(String(request[1].body));
  expect(body).toEqual(expect.objectContaining({layoverSessionId:overview.session.id,trustedCircleEnabled:false,contacts:[]}));
  expect(body).not.toHaveProperty('timerMinutes'); expect(body).not.toHaveProperty('certifiedDeadline');
});

test('a return timer that was never started gives its end on the airport\'s clock, as the page does', async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://layover.test';
  mockToken = observedOwnerAccessToken('traveler', 'session');
  setDiscoveryViewerFromSession('traveler');
  seedObservedOwnerSession('traveler', 'session');
  const timer={id:'timer',userId:'traveler',status:'pending',tripId:null,planItemId:null,timerStartAt:null,timerEndAt:HARD_RETURN,liveShareEnabled:false,trustedCircleEnabled:false,layover:null};
  const overview=overviewFixture(); overview.safeReturnProduct={available:true,reason:null,certifiedDeadline:HARD_RETURN,session:timer as never};
  fetchSpy.mockImplementation(async (url:string) => jsonResponse(200, String(url).includes('/contacts') ? {ok:true,contacts:[]} : {session:timer}));
  await render(<CardUnderTest overview={overview} nowMs={CERTIFIED_MS} canAbort />);
  await waitFor(() => expect(screen.getByText(/^(Ends|End time passed): /)).toHaveTextContent(/Tue 8:40\sPM$/)); // Bangkok, not this phone
});

test('emergency help from the return timer has the numbers of the airport\'s country', async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://layover.test';
  mockToken = observedOwnerAccessToken('traveler', 'session');
  setDiscoveryViewerFromSession('traveler');
  seedObservedOwnerSession('traveler', 'session');
  const overview=overviewFixture();
  overview.safeReturnProduct={available:true,reason:null,certifiedDeadline:HARD_RETURN,session:{id:'timer',userId:'traveler',status:'active',tripId:null,timerStartAt:new Date().toISOString(),timerEndAt:new Date(Date.now()+3_600_000).toISOString(),liveShareEnabled:false} as never};
  fetchSpy.mockImplementation(async (url:string) => String(url).endsWith('/api/countries/TH/essentials')
    ? jsonResponse(200,{enabled:true,essentials:{code:'TH',emergency:{police:'191',ambulance:'1669'},disclaimer:'Numbers can change.'}}) : jsonResponse(200,{session:null}));
  await render(<CardUnderTest overview={overview} nowMs={CERTIFIED_MS} canAbort />);
  await fireEvent.press(screen.getByTestId('safe-return-emergency'));
  await waitFor(() => expect(screen.getByText('Thailand')).toBeTruthy());
  expect(screen.getByText('Call 191')).toBeTruthy(); expect(screen.getByText('Call 1669')).toBeTruthy();
});

test('an arrival the server has confirmed shows the timer as ended at once, and is never called unconfirmed while the next read hangs', async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://layover.test';
  mockToken = observedOwnerAccessToken('traveler', 'session');
  setDiscoveryViewerFromSession('traveler');
  seedObservedOwnerSession('traveler', 'session');
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const overview=overviewFixture(), reads:string[]=[];
  overview.safeReturnProduct={available:true,reason:null,certifiedDeadline:HARD_RETURN,session:{id:'timer',userId:'traveler',status:'active',timerStartAt:new Date().toISOString(),timerEndAt:new Date(Date.now()+3_600_000).toISOString(),liveShareEnabled:false} as never};
  fetchSpy.mockImplementation(async (url:string) => {
    if (String(url).endsWith('/checkpoints')) return jsonResponse(200,{ok:true,safeReturn:{ok:true,closed:true}});
    if (String(url).endsWith('/safe-return')) { reads.push(String(url)); return new Promise(() => {}); }
    return jsonResponse(200,{session:null});
  });
  await render(<CardUnderTest overview={overview} nowMs={CERTIFIED_MS} canAbort />);
  jest.useFakeTimers();
  try {
    await fireEvent.press(screen.getByLabelText("I'm back at the airport"));
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Safe Return has ended.')).toBeTruthy(); expect(screen.queryByLabelText("I'm back at the airport")).toBeNull();
    expect(reads.length).toBeGreaterThan(0);
    await act(async () => { await jest.advanceTimersByTimeAsync(25_000); });
    expect(alert).not.toHaveBeenCalled();
  } finally { jest.useRealTimers(); alert.mockRestore(); }
});

test('a return response for the previous session cannot replace the new session or retain its crew choice', async () => {
  let finish!: (value: Response) => void;
  fetchSpy.mockReturnValue(new Promise<Response>(resolve => {finish=resolve;}));
  const first={...overviewFixture(),crewAbortNotice:{available:true,reason:null}};
  const view=await render(<CardUnderTest overview={first} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => {fireEvent.press(screen.getByTestId('return-to-airport-btn'));});
  await waitFor(() => expect(returnNowCalls()).toHaveLength(1));
  const next={...first,session:{...first.session,id:'next-layover'}};
  await view.rerender(<CardUnderTest overview={next} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => {finish(jsonResponse(200,ABORT_OK_BODY));});
  expect(screen.queryByTestId('return-contract')).toBeNull();
});

const CERTIFICATION = {
  engineVersion: '2026.09.02-3',
  feasibilityVersion: '2026.09.05-1',
  inputHash: 'a1b2c3d4e5f60718',
  computedAt: CERTIFIED_AT,
  verdict: 'tight',
  confidence: 'LOW',
  bufferPercentile: 'p90',
} as const;

const POSTURE = {
  safeReturnVersion: '2026.09.08-1',
  returnState: 'RETURN_SOON',
  explorationCollapsed: false,
  returnRoutePrimary: false,
  pinTerminalContext: false,
  notifyCrew: true,
  offerRecoveryHelp: false,
  primaryAction: 'plan_return',
  abortAvailable: true,
  minutesToHardReturn: 42,
} as const;

const RETURN_CONTRACT = {
  safeReturnVersion: '2026.09.08-1',
  hardReturnTime: HARD_RETURN,
  returnState: 'RETURN_SOON',
  minutesToHardReturn: 42,
  bufferMinutes: 95,
  breakdown: {
    baseBuffer: 60, immigrationExtra: 20, bagsExtra: 15, trafficExtra: 0,
    timeOfDayExtra: 0, totalBuffer: 95, exitDelay: 40,
  },
  airport: {
    id: 'ap-1', iataCode: 'BKK', name: 'Suvarnabhumi', city: 'Bangkok',
    country: 'Thailand', timezone: 'Asia/Bangkok', lat: 13.68, lng: 100.74,
    terminalInfo: null,
  },
  route: null,
  routeUnavailableReason: 'no_routing_provider',
  certification: CERTIFICATION,
} as const;

function overviewFixture(opts: { certifiedAt?: string; staleAfter?: string } = {}): LayoverOverview {
  const certifiedAt = opts.certifiedAt ?? CERTIFIED_AT;
  const staleAfter = opts.staleAfter ?? '2026-09-08T10:15:00.000Z';
  return {
    session: {
      id: 'sess-1', userId: 'u-1', airportId: 'ap-1', tripId: null,
      arrivalTime: '2026-09-08T08:00:00.000Z', departureTime: '2026-09-08T16:00:00.000Z',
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
      breakdown: {
        baseBuffer: 60, immigrationExtra: 20, bagsExtra: 15, trafficExtra: 0,
        timeOfDayExtra: 0, totalBuffer: 95, exitDelay: 40,
      },
      tier: 'half_day', tierLabel: 'Half day', tierBlurb: 'Plenty of time.',
      overnight: false, returnState: 'RETURN_SOON', engineVersion: '2026.09.02-3',
      // §7. Added when LayoverSafetyEngine began publishing the Temporal
      // Freedom Engine's window on the wire. Not invented: the values are the
      // ones this fixture's own numbers force. `beginsAt` is earliestOutTime
      // (landing + the 40-minute exit delay), `endsAt` is HARD_RETURN, the span
      // between them is usableMinutes, and `reservedMinutes` is the 95-minute
      // return buffer the breakdown above totals. `certified` is false because
      // no routed travel-time provider is configured anywhere — the engine's
      // own comment says it can never be true here. `shortfallMinutes` is null
      // exactly when a window exists, which is the producer's rule:
      // `freedom.window ? null : (freedom.conflict?.shortfallMinutes ?? null)`.
      freedomWindow: {
        beginsAt: '2026-09-08T08:40:00.000Z',
        endsAt: HARD_RETURN,
        durationMinutes: 345,
        reservedMinutes: 95,
        certified: false,
      },
      shortfallMinutes: null,
    },
    advice: {
      verdict: 'tight', reasons: ['Tight but doable'], unknowns: ['No measured route'],
      reasonCodes: ['NO_MEASURED_ROUTE'], disclaimer: 'Estimates only.',
      engineVersion: '2026.09.02-3',
    },
    stops: [],
    planFit: {
      totalPlannedMin: 0, returnTravelMin: 0, neededMin: 0, usableMinutes: 345,
      fitsWindow: true, overflowMin: 0, backByTime: HARD_RETURN,
      // L47 made the plan-level answer three-valued: a total that omits a leg
      // nobody stated is not a total. This fixture has no stops at all, so
      // nothing is unstated and `neededMin` is exact rather than a lower bound.
      fit: 'fits', unstatedTravelStops: 0, unstatedDurationStops: 0,
      neededMinIsLowerBound: false,
    },
    share: { enabled: false, othersInCity: 0 },
    certification: { ...CERTIFICATION },
    // §2.1/§22 (census L9, L250): which rung of the fallback ladder these
    // minutes came off. Transcribed from the server's `airportIntelligence()`
    // rather than invented: AIRPORT_RECORD is an `airport_profiles` row that
    // nobody has verified, which is what `airport.verified: false` above
    // means and what all 3,206 production rows are.
    airportIntelligence: {
      tier: 'AIRPORT_RECORD', airportAddressable: true, airportVerified: false,
      liveObserved: false, bufferSourceClass: 'AIRPORT_PROFILE', bufferFallbackLevel: 2,
      confidence: 'LOW', sourceRefs: ['airport_profiles.international_buffer_min'],
    },
    safeReturn: { ...POSTURE },
    offlineBundle: {
      bundleVersion: '2026.09.08-1',
      sessionId: 'sess-1',
      certifiedAt,
      staleAfter,
      certification: { ...CERTIFICATION },
      returnDeadline: {
        hardReturnTime: HARD_RETURN, hardReturnLocal: '20:40',
        returnState: 'RETURN_SOON', bufferMinutes: 95, returnReminderAt: null,
      },
      airport: {
        iataCode: 'BKK', name: 'Suvarnabhumi', city: 'Bangkok', country: 'Thailand',
        timezone: 'Asia/Bangkok', lat: 13.68, lng: 100.74, terminalInfo: null,
      },
      mapGeometry: { available: false, value: null, reason: 'no_envelope_geometry' },
      route: { available: false, value: null, reason: 'no_routing_provider' },
      flightStatus: { available: false, value: null, reason: 'no_flight_feed' },
      crewMeetingPoint: { available: false, value: null, reason: 'no_crew_storage' },
      translationPhrases: { available: false, value: null, reason: 'no_phrase_catalogue' },
      stops: [],
    },
    // §8/§13 — this card draws no map, so the certified envelope is absent for
    // it. Present and NULL rather than omitted: `LayoverOverview.safeEnvelope`
    // is a required field the server always sends (null only for an airport with
    // no usable coordinate), and a fixture that omits it describes a response
    // shape production never emits.
    safeEnvelope: null,
    returnReminderAt: null,
    localTimes: {
      timezone: 'Asia/Bangkok', airportNow: '17:00', airportToday: '2026-09-08',
      arrivalLocal: '15:00', arrivalDay: '2026-09-08',
      departureLocal: '23:00', departureDay: '2026-09-08',
      boardingLocal: null, hardReturnLocal: '20:40',
    },
  };
}

/** The real 200 body: AbortResult spread + statusCapability. */
const ABORT_OK_BODY = {
  ok: true,
  safeReturnVersion: '2026.09.08-1',
  abortedAt: '2026-09-08T10:05:00.000Z',
  returnContract: RETURN_CONTRACT,
  posture: { ...POSTURE, returnState: 'RETURN_NOW', primaryAction: 'return_now' },
  cancelledStopIds: ['stop-a', 'stop-b'],
  effects: ['itinerary_cancelled', 'status_unchanged_flag_off', 'ledger_recorded', 'crew_notify_unavailable'],
  crewNotified: [],
  crewNotifyUnavailableReason: 'no_crew_storage',
  statusApplied: false,
  statusCapability: 'flag_off',
};

/** The real 500 body: ok:false, and the contract still on board. */
const ABORT_PARTIAL_BODY = {
  ok: false,
  error: 'db_error',
  message: 'Your plan could not be fully cleared. Head to the airport now.',
  returnContract: RETURN_CONTRACT,
  posture: { ...POSTURE, returnState: 'RETURN_NOW', primaryAction: 'return_now' },
  effects: ['itinerary_cancelled', 'status_unchanged_flag_off', 'ledger_write_failed', 'crew_notify_unavailable'],
};

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as any;
}

let fetchSpy: jest.Mock;

beforeEach(() => {
  fetchSpy = jest.fn();
  (global as any).fetch = fetchSpy;
});

afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  mockToken = 'test-token';
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
  jest.clearAllMocks();
});

function returnNowCalls() {
  return fetchSpy.mock.calls.filter(([url]) => String(url).includes('/return-now'));
}

// ── The press reaches the endpoint ────────────────────────────────────────────

test('the RETURN TO AIRPORT press POSTs to /return-now for this session', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, ABORT_OK_BODY));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);

  fireEvent.press(screen.getByTestId('return-to-airport-btn'));

  await waitFor(() => expect(returnNowCalls()).toHaveLength(1));
  const [url, init] = returnNowCalls()[0];
  expect(String(url)).toContain('/api/airport/sessions/sess-1/return-now');
  expect(init.method).toBe('POST');
  expect(init.headers.Authorization).toBe('Bearer test-token');
});

test('a double tap fires exactly one request', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, ABORT_OK_BODY));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);

  // Two presses in the SAME frame — invoked straight off the element so both
  // land before React can commit `busy`, which is the situation a state-only
  // guard loses. The guard is a ref written synchronously by the first press,
  // so the second returns before it reaches fetch.
  //
  // (Both presses go inside ONE outer act. RNTL wraps each press in its own
  // act(), and two of those as siblings corrupt actScopeDepth for the rest of
  // the file under React 19 — see src/jest.setup.ts.)
  const btn = screen.getByTestId('return-to-airport-btn');
  await act(async () => {
    fireEvent.press(btn);
    fireEvent.press(btn);
  });

  await waitFor(() => expect(screen.getByTestId('return-contract')).toBeTruthy());
  expect(returnNowCalls()).toHaveLength(1);
});

// ── Success renders the contract ──────────────────────────────────────────────

test('a successful abort renders the hard return time, the time left and what was cancelled', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, ABORT_OK_BODY));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);

  fireEvent.press(screen.getByTestId('return-to-airport-btn'));

  await waitFor(() => expect(screen.getByTestId('return-contract')).toBeTruthy());
  expect(screen.getByTestId('contract-hard-time').props.children.join('')).toMatch(/3h 40m left/); // from 10:00 to 13:40: counted by the clock, as the hour above it
  expect(screen.getByTestId('contract-cancelled-count')).toBeTruthy();
  // No routing provider exists — the absence is stated, not silently omitted.
  expect(screen.getByTestId('contract-route-unavailable')).toBeTruthy();
});

// ── THE failure path ──────────────────────────────────────────────────────────

test('a 500 partial abort still shows the return contract, not a generic error', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(500, ABORT_PARTIAL_BODY));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);

  fireEvent.press(screen.getByTestId('return-to-airport-btn'));

  await waitFor(() => expect(screen.getByTestId('abort-partial-notice')).toBeTruthy());
  // The contract survived the failure — this is the whole point of the path.
  expect(screen.getByTestId('return-contract')).toBeTruthy();
  expect(screen.getByTestId('contract-hard-time')).toBeTruthy();
  expect(screen.getByText(/Head to the airport now/)).toBeTruthy();
  expect(screen.getByText(/Head to BKK now/)).toBeTruthy();
  // The failed effect is reported, not swallowed.
  expect(screen.getByText(/could not be written into the history of this layover/)).toBeTruthy();
});

test('an already-ended session (400) is reported as ended, not as a retryable error', async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(400, { error: 'invalid_payload', message: 'This layover is already completed.' }),
  );
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);

  fireEvent.press(screen.getByTestId('return-to-airport-btn'));

  await waitFor(() => expect(screen.getByTestId('abort-already-ended')).toBeTruthy());
  expect(screen.getByText('This layover is already completed.')).toBeTruthy();
  expect(screen.queryByTestId('return-contract')).toBeNull();
});

test('offline keeps the last certified deadline on screen instead of blanking it', async () => {
  fetchSpy.mockRejectedValue(new TypeError('Network request failed'));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);

  fireEvent.press(screen.getByTestId('return-to-airport-btn'));

  await waitFor(() => expect(screen.getByTestId('abort-offline')).toBeTruthy());
  expect(screen.getByTestId('safe-return-hard-time')).toBeTruthy();
});

// ── §16 staleness is a label, and it actually fires ──────────────────────────

test('a fresh bundle shows the deadline as live, with no staleness caption', async () => {
  await render(
    <CardUnderTest
      overview={overviewFixture()}
      nowMs={CERTIFIED_MS + 5 * 60_000}
      canAbort
    />,
  );
  expect(screen.queryByTestId('safe-return-stale-notice')).toBeNull();
  expect(screen.getByText('Be back by')).toBeTruthy();
});

test('past staleAfter the deadline is relabelled and captioned with its age', async () => {
  await render(
    <CardUnderTest
      overview={overviewFixture()}
      nowMs={CERTIFIED_MS + 40 * 60_000}
      canAbort
    />,
  );
  expect(screen.getByTestId('safe-return-stale-notice')).toBeTruthy();
  expect(screen.getByText(/Last confirmed 40 min ago/)).toBeTruthy();
  expect(screen.getByText('Last confirmed return time')).toBeTruthy();
  // Stale never means hidden: the deadline itself is still on screen.
  expect(screen.getByTestId('safe-return-hard-time')).toBeTruthy();
});

// ── §2.1 certification is on screen ──────────────────────────────────────────

test('the certification line names when the answer was computed and by which rules', async () => {
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  const line = screen.getByTestId('safe-return-certification');
  const text = (line.props.children as unknown[]).join('');
  expect(text).toContain('engine 2026.09.02-3');
  expect(text).toContain('feasibility 2026.09.05-1');
  expect(text).toContain('confidence low');
  expect(text).toContain('inputs a1b2c3d4');
});

// ── §15 posture drives the headline ──────────────────────────────────────────

test('the certified return state, not the local clock, drives the headline', async () => {
  const ov = overviewFixture();
  const escalated: LayoverOverview = {
    ...ov,
    safeReturn: { ...ov.safeReturn, returnState: 'CONNECTION_AT_RISK', primaryAction: 'recover_connection' },
  };
  await render(<CardUnderTest overview={escalated} nowMs={CERTIFIED_MS} canAbort />);
  expect(screen.getByTestId('safe-return-title').props.children).toBe('Your connection is at risk');
  expect(screen.getByTestId('safe-return-state').props.children).toBe('Connection at risk');
});

test('a non-active session offers no abort control at all', async () => {
  const ov = overviewFixture();
  const ended: LayoverOverview = { ...ov, session: { ...ov.session, status: 'completed' } };
  await render(<CardUnderTest overview={ended} nowMs={CERTIFIED_MS} canAbort={false} />);
  expect(screen.queryByTestId('return-to-airport-btn')).toBeNull();
  expect(screen.getByTestId('safe-return-inactive')).toBeTruthy();
});

// ── §16 L154 — the crew meeting point the bundle cached ──────────────────────
//
// WHAT WOULD TURN THIS RED. Before the widening, `crewMeetingPoint` was
// `OfflineCapability<never>`, so `value` was typed `null` and the first test
// below did not COMPILE — there was no shape on this side of the wire for a
// meeting point to arrive in, which is why L154 could never have been closed
// from the server alone.
//
// The second test is the one that stops the fix becoming a different lie: an
// unavailable capability must render a NAMED absence, not a blank line and not
// a claim that the crew has no meeting point.

test('a cached crew meeting point is on screen, verbatim', async () => {
  const ov = overviewFixture();
  const withPoint: LayoverOverview = {
    ...ov,
    offlineBundle: {
      ...ov.offlineBundle,
      crewMeetingPoint: { available: true, value: 'Gate D4 Starbucks', reason: null },
    },
  };
  await render(<CardUnderTest overview={withPoint} nowMs={CERTIFIED_MS} canAbort />);
  const line = screen.getByTestId('safe-return-crew-meeting-point');
  expect(String(line.props.children)).toContain('Gate D4 Starbucks');
});

test('an unavailable crew meeting point is named rather than left blank', async () => {
  // The fixture's own value: `{available:false, value:null, reason:'no_crew_storage'}`,
  // which is what `buildOfflineBundle` still sends unconditionally today.
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  const line = screen.getByTestId('safe-return-crew-meeting-point');
  const text = String(line.props.children);
  expect(text.trim().length).toBeGreaterThan(0);
  expect(text).toMatch(/No crew meeting point/i);
});

// ── §15.1 L144 — the traveller is told what was told about them ──────────────
//
// WHAT WOULD TURN THIS RED. `crewNotifyUnavailableReason` was
// `'no_crew_storage' | null`; the second test's body carries `not_in_a_crew`,
// which did not COMPILE against that union. `no_crew_storage` has been false
// since crew storage landed on 2026-09-16, so the only value the old type could
// hold was one the server should stop sending.
//
// THE BOUNDARY. These assert only that the ABORTING TRAVELLER can read back
// what the server says happened about their own abort. Nothing here — and
// nothing in the card — initiates a notification or offers a control that
// would; whether a crew should be told at all is the owner's decision.

test('when the server reports it told the crew, the traveller is told that too', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, {
    ...ABORT_OK_BODY,
    crewNotified: ['u-2', 'u-3'],
    crewNotifyUnavailableReason: null,
  }));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(screen.getByTestId('return-contract')).toBeTruthy());

  const notice = screen.getByTestId('abort-crew-notice');
  const text = String(notice.props.children);
  expect(text).toContain('2');
  expect(text).toMatch(/crewmates were told/i);
});

test('a reason the old closed union could not hold is reported as "not told"', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, {
    ...ABORT_OK_BODY,
    crewNotified: [],
    crewNotifyUnavailableReason: 'not_in_a_crew',
  }));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(screen.getByTestId('return-contract')).toBeTruthy());

  const text = String(screen.getByTestId('abort-crew-notice').props.children);
  expect(text).toMatch(/not told/i);
  // A reason this client has not been taught is never shown as a raw code.
  expect(text).not.toContain('not_in_a_crew');
});

test('a partial abort carries no crew answer, so the card makes no crew claim', async () => {
  // The 500 body has neither field — `AbortResult` is not what a partial
  // failure returns. Absence must produce silence, not "your crew was not told",
  // which would be this card answering a question the server did not.
  fetchSpy.mockResolvedValue(jsonResponse(500, ABORT_PARTIAL_BODY));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(screen.getByTestId('abort-partial-notice')).toBeTruthy());

  expect(screen.queryByTestId('abort-crew-notice')).toBeNull();
});

// ── census L30 / L173 — the traveller's "left / back" check-ins ───────────────
//
// The control is rendered ONLY when the overview says 2992's store is on
// (`persisted` not `persistence_disabled`), so every case above — whose fixture
// carries no `persisted` — renders exactly what it did before. The cases below
// route `fetch` by URL: `/checkpoints` is the control's, `/return-now` the card's.

function checkpointCalls(method?: string) {
  return fetchSpy.mock.calls.filter(([url, init]) =>
    String(url).includes('/checkpoints') && (method ? (init?.method ?? 'GET') === method : true));
}

const GATE_ON = { state: 'stored', unwritten: [] as string[] };
const GATE_OFF = { state: 'not_stored', reason: 'persistence_disabled' };

test('L30 — with 2992\'s gate OFF the card offers no check-in and asks the server nothing', async () => {
  await render(<CardUnderTest overview={{ ...overviewFixture(), persisted: GATE_OFF }} nowMs={CERTIFIED_MS} canAbort />);
  expect(screen.queryByTestId('layover-checkpoints')).toBeNull();
  expect(screen.queryByTestId('layover-checkpoints-loading')).toBeNull();
  expect(checkpointCalls()).toHaveLength(0);
});

test('L30 — an overview without `persisted` (an older server) is treated as unknown: hidden', async () => {
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  expect(screen.queryByTestId('layover-checkpoints')).toBeNull();
  expect(checkpointCalls()).toHaveLength(0);
});

test('L173 — gate ON: read, report "I\'ve left the airport", re-read, and offer "I\'m back"', async () => {
  const left = { id: 'cp-1', type: 'LANDSIDE_EXIT', observedAt: '2026-09-08T11:05:00.000Z' };
  let reported = false;
  fetchSpy.mockImplementation(async (url: string, init?: any) => {
    if (String(url).includes('/checkpoints') && init?.method === 'POST') {
      reported = true;
      return jsonResponse(201, { ok: true, checkpoint: left, duplicate: false, airportPresence: 'landside' });
    }
    if (String(url).includes('/checkpoints')) {
      return jsonResponse(200, reported
        ? { ok: true, available: true, checkpoints: [left], airportPresence: 'landside' }
        : { ok: true, available: true, checkpoints: [], airportPresence: 'unreported' });
    }
    return jsonResponse(404, {});
  });
  await render(<CardUnderTest overview={{ ...overviewFixture(), persisted: GATE_ON }} nowMs={CERTIFIED_MS} canAbort />);
  await waitFor(() => expect(screen.getByTestId('layover-checkpoint-left')).toBeTruthy());
  expect(screen.getByText('This does not change your return time.')).toBeTruthy();

  await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-left')); });
  await waitFor(() => expect(screen.getByTestId('layover-checkpoint-back')).toBeTruthy());
  const post = checkpointCalls('POST');
  expect(post).toHaveLength(1);
  const body = JSON.parse(post[0][1].body);
  expect(body.type).toBe('LANDSIDE_EXIT');
  expect(typeof body.operationId).toBe('string');
  expect(String(screen.getByTestId('layover-checkpoints-status').props.children)).toMatch(/You told us you left the airport at/);
});

test('L173 — a failed report says so, and the retry carries the SAME operation id', async () => {
  let posts = 0;
  fetchSpy.mockImplementation(async (url: string, init?: any) => {
    if (String(url).includes('/checkpoints') && init?.method === 'POST') {
      posts += 1;
      return posts === 1
        ? jsonResponse(503, { error: 'degraded_unavailable', message: 'Your checkpoint was not saved. Please try again.' })
        : jsonResponse(201, { ok: true, checkpoint: { id: 'cp-1', type: 'LANDSIDE_EXIT', observedAt: '2026-09-08T11:05:00.000Z' }, duplicate: false, airportPresence: 'landside' });
    }
    if (String(url).includes('/checkpoints')) return jsonResponse(200, { ok: true, available: true, checkpoints: [], airportPresence: 'unreported' });
    return jsonResponse(404, {});
  });
  await render(<CardUnderTest overview={{ ...overviewFixture(), persisted: GATE_ON }} nowMs={CERTIFIED_MS} canAbort />);
  await waitFor(() => expect(screen.getByTestId('layover-checkpoint-left')).toBeTruthy());
  await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-left')); });
  await waitFor(() => expect(screen.getByTestId('layover-checkpoint-notice')).toBeTruthy());
  expect(String(screen.getByTestId('layover-checkpoint-notice').props.children)).toMatch(/not saved/);
  await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-left')); });
  await waitFor(() => expect(checkpointCalls('POST')).toHaveLength(2));
  const [a, b] = checkpointCalls('POST').map(([, init]) => JSON.parse(init.body).operationId);
  expect(b).toBe(a);
});

test('L30 — a failed read is a failure with a retry, never "you have reported nothing"', async () => {
  fetchSpy.mockImplementation(async (url: string) =>
    String(url).includes('/checkpoints')
      ? jsonResponse(503, { error: 'degraded_unavailable', message: 'Your checkpoints could not be loaded. Please try again.' })
      : jsonResponse(404, {}));
  await render(<CardUnderTest overview={{ ...overviewFixture(), persisted: GATE_ON }} nowMs={CERTIFIED_MS} canAbort />);
  await waitFor(() => expect(screen.getByTestId('layover-checkpoints-unavailable')).toBeTruthy());
  expect(screen.queryByTestId('layover-checkpoints-status')).toBeNull();
  expect(screen.getByText('Your checkpoints could not be loaded. Please try again.')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoints-retry')); });
  await waitFor(() => expect(checkpointCalls('GET').length).toBeGreaterThanOrEqual(2));
});

test('L30 — the server\'s own "store off" renders nothing, even with the overview saying on', async () => {
  fetchSpy.mockImplementation(async (url: string) =>
    String(url).includes('/checkpoints')
      ? jsonResponse(200, { ok: true, available: false, reason: 'persistence_disabled', checkpoints: null, airportPresence: null })
      : jsonResponse(404, {}));
  await render(<CardUnderTest overview={{ ...overviewFixture(), persisted: GATE_ON }} nowMs={CERTIFIED_MS} canAbort />);
  await waitFor(() => expect(checkpointCalls()).toHaveLength(1));
  await waitFor(() => expect(screen.queryByTestId('layover-checkpoints-loading')).toBeNull());
  expect(screen.queryByTestId('layover-checkpoints')).toBeNull();
  expect(screen.queryByTestId('layover-checkpoints-unavailable')).toBeNull();
});

test('L173 — an ended layover shows its check-ins but offers no report', async () => {
  fetchSpy.mockImplementation(async (url: string) =>
    String(url).includes('/checkpoints')
      ? jsonResponse(200, { ok: true, available: true, checkpoints: [], airportPresence: 'unreported' })
      : jsonResponse(404, {}));
  const ov = overviewFixture();
  await render(<CardUnderTest overview={{ ...ov, session: { ...ov.session, status: 'completed' }, persisted: GATE_ON }} nowMs={CERTIFIED_MS} canAbort={false} />);
  await waitFor(() => expect(screen.getByTestId('layover-checkpoints')).toBeTruthy());
  expect(screen.queryByTestId('layover-checkpoint-left')).toBeNull();
  expect(screen.queryByTestId('layover-checkpoint-back')).toBeNull();
});

// ── §15.1 L144 — the traveller's own per-abort "tell my crew" choice ─────────
//
// WHAT WOULD TURN THIS RED. On main (9af376fa4) the card had no control at all
// and `returnToAirportNow` always POSTed with no body, so every case that finds
// the toggle, reads `tellCrew` off the request, or renders the server's COUNT is
// red there. The server half (flag OFF by default, crew card gates both ways,
// minimal text, count only) is pinned in the api-server suites
// layoverCrewAbortNotice.test.ts and layoverCrewAbortNoticeRoute.test.ts.

const OFFERED = { available: true, reason: null };

function tellCrewToggle() {
  return screen.queryByTestId('abort-tell-crew-toggle');
}

function bodyOf(call: unknown[]): unknown {
  const init = call[1] as { body?: string } | undefined;
  return init?.body === undefined ? undefined : JSON.parse(init.body);
}

test('L144 — not offered when the overview does not say the server would honour it', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, ABORT_OK_BODY));
  // A pre-L144 server sends no field at all.
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  expect(tellCrewToggle()).toBeNull();
  // The flag OFF (its seed), or no crew: the server says no, and nothing is offered.
  for (const crewAbortNotice of [
    { available: false, reason: 'crew_notify_not_enabled' },
    { available: false, reason: 'not_in_a_crew' },
  ]) {
    await render(<CardUnderTest overview={{ ...overviewFixture(), crewAbortNotice }} nowMs={CERTIFIED_MS} canAbort />);
    expect(tellCrewToggle()).toBeNull();
  }
  // A probe proving the renders above committed (an empty tree would also have no toggle).
  expect(screen.getByTestId('return-to-airport-btn')).toBeTruthy();
});

test('L144 — not offered on a session that cannot be aborted', async () => {
  const ov = overviewFixture();
  await render(<CardUnderTest overview={{ ...ov, session: { ...ov.session, status: 'completed' }, crewAbortNotice: OFFERED }} nowMs={CERTIFIED_MS} canAbort={false} />);
  expect(screen.getByTestId('safe-return-inactive')).toBeTruthy();
  expect(tellCrewToggle()).toBeNull();
});

test('L144 — offered UNTICKED, states the whole disclosure, and an unticked press sends exactly the old request', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, { ...ABORT_OK_BODY, crewNotifyUnavailableReason: 'not_requested', crewNotifiedCount: 0 }));
  await render(<CardUnderTest overview={{ ...overviewFixture(), crewAbortNotice: OFFERED }} nowMs={CERTIFIED_MS} canAbort />);
  const toggle = tellCrewToggle();
  expect(toggle).toBeTruthy();
  expect(toggle!.props.accessibilityState.checked).toBe(false);
  expect(toggle!.props.accessibilityRole).toBe('checkbox');
  expect(screen.getByTestId('abort-tell-crew-disclosure').props.children).toMatch(/only that you are heading back to the airport: no place, time or reason/);

  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(returnNowCalls()).toHaveLength(1));
  expect(bodyOf(returnNowCalls()[0])).toBeUndefined();
  await waitFor(() => expect(screen.getByTestId('abort-crew-notice')).toBeTruthy());
  expect(screen.getByTestId('abort-crew-notice').props.children).toBe('Your crew was not told you are heading back: you did not ask us to.');
});

test('L144 — ticked, the press sends { tellCrew: true } ONCE, and the choice resets for the next press', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, { ...ABORT_OK_BODY, effects: ['itinerary_cancelled', 'ledger_recorded', 'crew_notified'], crewNotifiedCount: 2, crewNotifyUnavailableReason: null }));
  await render(<CardUnderTest overview={{ ...overviewFixture(), crewAbortNotice: OFFERED }} nowMs={CERTIFIED_MS} canAbort />);

  await act(async () => { fireEvent.press(tellCrewToggle()!); });
  expect(tellCrewToggle()!.props.accessibilityState.checked).toBe(true);

  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(returnNowCalls()).toHaveLength(1));
  expect(bodyOf(returnNowCalls()[0])).toEqual({ tellCrew: true });
  await waitFor(() => expect(screen.getByTestId('abort-crew-notice')).toBeTruthy());
  // The server's COUNT, said to the traveller; nobody is named.
  expect(screen.getByTestId('abort-crew-notice').props.children).toBe('2 crewmates were told you are heading back.');
  // Reset: the next abort is a new choice, unticked.
  expect(tellCrewToggle()!.props.accessibilityState.checked).toBe(false);

  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(returnNowCalls()).toHaveLength(2));
  expect(bodyOf(returnNowCalls()[1])).toBeUndefined();
});

test('L144 — ticking and unticking again sends nothing', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, ABORT_OK_BODY));
  await render(<CardUnderTest overview={{ ...overviewFixture(), crewAbortNotice: OFFERED }} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => { fireEvent.press(tellCrewToggle()!); });
  await act(async () => { fireEvent.press(tellCrewToggle()!); });
  expect(tellCrewToggle()!.props.accessibilityState.checked).toBe(false);
  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(returnNowCalls()).toHaveLength(1));
  expect(bodyOf(returnNowCalls()[0])).toBeUndefined();
});

test('L144 — a PARTIAL abort still tells the traveller whether their crew was told', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(500, { ...ABORT_PARTIAL_BODY, crewNotifiedCount: 1, crewNotifyUnavailableReason: null }));
  await render(<CardUnderTest overview={{ ...overviewFixture(), crewAbortNotice: OFFERED }} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => { fireEvent.press(tellCrewToggle()!); });
  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(screen.getByTestId('abort-partial-notice')).toBeTruthy());
  expect(screen.getByTestId('abort-crew-notice').props.children).toBe('One crewmate was told you are heading back.');
});

test('L144 — a pre-L144 server\'s partial body (no crew fields) says nothing about the crew', async () => {
  fetchSpy.mockResolvedValue(jsonResponse(500, ABORT_PARTIAL_BODY));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(screen.getByTestId('abort-partial-notice')).toBeTruthy());
  expect(screen.queryByTestId('abort-crew-notice')).toBeNull();
});

// NOTE: intentionally exhaustive — the location door loads native Expo modules. This fixture is a user-pressed fix, not a simulated permission result from production.
jest.mock('../../../lib/location/locationRequestDoor.ts', () => ({
  USER_PRESS_LIVE_RETURN: { trigger: 'user_press', purpose: 'live_return_assistance' },
  requestLocationForUserAction: jest.fn(),
}));
import { requestLocationForUserAction } from '../../../lib/location/locationRequestDoor.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';

test('L221 — an explicit location-route press sends the measured timestamp and shows the returned route, with no mount-time location request', async () => {
  jest.mocked(requestLocationForUserAction).mockReset().mockResolvedValue({ granted: true, lat: 1.31, lng: 103.89, accuracyMeters: 15, observedAtMs: CERTIFIED_MS });
  const route = { mode: 'drive', departAt: CERTIFIED_AT, minutes: 20, conservativeMinutes: 38, hardReturnBy: RETURN_CONTRACT.hardReturnTime, leaveBy: CERTIFIED_AT, expectedAirportReturnAt: RETURN_CONTRACT.hardReturnTime, canMeetDeadline: true, confidence: 'LOW', expiresAt: new Date(CERTIFIED_MS + 300000).toISOString(), independentRoutes: 1, conveyances: [{ mode: 'drive', minutes: 20, interruptibility: 'interruptible', endsAt: null }] };
  fetchSpy.mockResolvedValue(jsonResponse(200, { ...ABORT_OK_BODY, returnContract: { ...RETURN_CONTRACT, route, routeUnavailableReason: null } }));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  expect(requestLocationForUserAction).not.toHaveBeenCalled();
  await act(async () => { fireEvent.press(screen.getByTestId('return-with-location')); });
  await waitFor(() => expect(returnNowCalls()).toHaveLength(1));
  expect(bodyOf(returnNowCalls()[0])).toEqual({ origin:{ lat: 1.31, lng: 103.89, accuracyMeters: 15, observedAt: CERTIFIED_AT, mode: 'drive' } });
  expect(screen.getByTestId('contract-measured-route')).toBeTruthy();
  expect(screen.queryByTestId('contract-route-unavailable')).toBeNull();
  await waitFor(() => {const saved=jest.mocked(AsyncStorage.setItem).mock.calls.filter(([key])=>key===`layover.return-route.v1.${overviewFixture().session.id}`).at(-1);expect(saved).toBeDefined();expect(JSON.parse(saved![1])).toEqual({sessionId:overviewFixture().session.id,route});});
});

test('L221 — an expired route stays visible with an expired warning and never claims a live return estimate', async () => {
  const route = { mode: 'drive', departAt: CERTIFIED_AT, minutes: 20, conservativeMinutes: 38, hardReturnBy: RETURN_CONTRACT.hardReturnTime, leaveBy: CERTIFIED_AT, expectedAirportReturnAt: RETURN_CONTRACT.hardReturnTime, canMeetDeadline: false, confidence: 'LOW', expiresAt: new Date(CERTIFIED_MS - 1000).toISOString(), independentRoutes: 1, conveyances: [] };
  fetchSpy.mockResolvedValue(jsonResponse(200, { ...ABORT_OK_BODY, returnContract: { ...RETURN_CONTRACT, route, routeUnavailableReason: null } }));
  await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
  await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
  await waitFor(() => expect(screen.getByTestId('contract-route-expired')).toBeTruthy());
  expect(screen.getByTestId('contract-route-late')).toBeTruthy();
});

// L144 booked Buddy: separate consent, the real hook and wire service.
test('booked Buddy choice is absent unless the server offers it and defaults unticked',async()=>{
 fetchSpy.mockResolvedValue(jsonResponse(200,ABORT_OK_BODY));
 const view=await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);expect(screen.queryByTestId('abort-tell-buddy-toggle')).toBeNull();
 await view.rerender(<CardUnderTest overview={{...overviewFixture(),buddyAbortNotice:OFFERED}} nowMs={CERTIFIED_MS} canAbort />);
 expect(screen.getByTestId('abort-tell-buddy-toggle').props.accessibilityState.checked).toBe(false);
 await act(async()=>fireEvent.press(screen.getByTestId('return-to-airport-btn')));await waitFor(()=>expect(returnNowCalls()).toHaveLength(1));expect(bodyOf(returnNowCalls()[0])).toBeUndefined();
});
test('booked Buddy consent travels once, resets and reports only the server count',async()=>{
 fetchSpy.mockResolvedValue(jsonResponse(200,{...ABORT_OK_BODY,buddyNotifiedCount:1,buddyNotifyUnavailableReason:null}));
 await render(<CardUnderTest overview={{...overviewFixture(),buddyAbortNotice:OFFERED}} nowMs={CERTIFIED_MS} canAbort />);
 await act(async()=>fireEvent.press(screen.getByTestId('abort-tell-buddy-toggle')));
 await act(async()=>{fireEvent.press(screen.getByTestId('return-to-airport-btn'));fireEvent.press(screen.getByTestId('return-to-airport-btn'));});
 await waitFor(()=>expect(returnNowCalls()).toHaveLength(1));expect(bodyOf(returnNowCalls()[0])).toEqual({tellBuddy:true});expect(screen.getByTestId('abort-tell-buddy-toggle').props.accessibilityState.checked).toBe(false);
 await waitFor(()=>expect(screen.getByTestId('abort-buddy-notice').props.children).toBe('Your booked Buddy was told in the app that you are heading back.'));
 await act(async()=>fireEvent.press(screen.getByTestId('return-to-airport-btn')));await waitFor(()=>expect(returnNowCalls()).toHaveLength(2));expect(bodyOf(returnNowCalls()[1])).toBeUndefined();
});
test('booked Buddy choice resets on session change and partial timeout remains unconfirmed',async()=>{
 fetchSpy.mockResolvedValue(jsonResponse(500,{ok:false,message:'Head to the airport now.',returnContract:ABORT_OK_BODY.returnContract,posture:ABORT_OK_BODY.posture,effects:[],buddyNotifiedCount:0,buddyNotifyUnavailableReason:'notify_timed_out'}));
 const overview={...overviewFixture(),buddyAbortNotice:OFFERED},view=await render(<CardUnderTest overview={overview} nowMs={CERTIFIED_MS} canAbort />);
 await act(async()=>fireEvent.press(screen.getByTestId('abort-tell-buddy-toggle')));await view.rerender(<CardUnderTest overview={{...overview,session:{...overview.session,id:'other-session'}}} nowMs={CERTIFIED_MS} canAbort />);
 expect(screen.getByTestId('abort-tell-buddy-toggle').props.accessibilityState.checked).toBe(false);
 await act(async()=>fireEvent.press(screen.getByTestId('abort-tell-buddy-toggle')));await act(async()=>fireEvent.press(screen.getByTestId('return-to-airport-btn')));
 await waitFor(()=>expect(screen.getByTestId('abort-buddy-notice').props.children).toBe('We could not confirm in time whether your booked Buddy was told.'));expect(screen.getByTestId('contract-hard-time')).toBeTruthy();
});

describe('a report of being back has an id of its own', () => {
  const ids = () => checkpointCalls('POST').map(([, init]: any) => JSON.parse(init.body).operationId);
  const later = (ms: number) => jest.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);
  afterEach(() => { jest.mocked(Date.now).mockRestore?.(); });

  test('one that got no answer keeps it for two minutes, and is a new report after that', async () => {
    fetchSpy.mockImplementation(async (url: string, init?: any) => String(url).includes('/checkpoints') && init?.method !== 'POST'
      ? jsonResponse(200, { ok: true, available: true, checkpoints: [], airportPresence: 'unreported' })
      : jsonResponse(503, { error: 'degraded_unavailable', message: 'Your checkpoint was not saved. Please try again.' }));
    await render(<CardUnderTest overview={{ ...overviewFixture(), persisted: GATE_ON }} nowMs={CERTIFIED_MS} canAbort />);
    await waitFor(() => expect(screen.getByTestId('layover-checkpoint-left')).toBeTruthy());
    const press = async (count: number) => {
      await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-left')); });
      await waitFor(() => expect(ids()).toHaveLength(count));
    };
    await press(1);
    later(110_000);
    await press(2);
    later(20_000);
    await press(3);
    const [first, second, third] = ids();
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  test('on the Safe Return card: a stored one does not lend it to the next press, though the timer could not be closed', async () => {
    mockToken = observedOwnerAccessToken('traveler', 'session');
    setDiscoveryViewerFromSession('traveler');
    seedObservedOwnerSession('traveler', 'session');
    let answer: () => Response = () => jsonResponse(503, { error: 'degraded_unavailable', message: 'Not saved.' });
    fetchSpy.mockImplementation(async (url: string, init?: any) => String(url).includes('/checkpoints') && init?.method === 'POST' ? answer() : jsonResponse(404, {}));
    const overview = overviewFixture();
    overview.safeReturnProduct = { available: true, reason: null, certifiedDeadline: HARD_RETURN, session: { id: 'timer', status: 'active', timerEndAt: HARD_RETURN } as any };
    await render(<CardUnderTest overview={overview} nowMs={CERTIFIED_MS} canAbort />);
    const press = async (count: number) => {
      await act(async () => { fireEvent.press(screen.getByLabelText("I'm back at the airport")); });
      await waitFor(() => expect(ids()).toHaveLength(count));
      await waitFor(() => expect(screen.getByText('Your return timer could not be closed. Please retry the airport check-in.')).toBeTruthy());
    };
    await press(1);
    answer = () => jsonResponse(201, { ok: true, checkpoint: { id: 'cp-1', type: 'AIRPORT_REENTRY', observedAt: CERTIFIED_AT }, duplicate: false, airportPresence: 'airside', safeReturn: { ok: false, reason: 'unavailable' } });
    await press(2);
    await press(3);
    const [first, second, third] = ids();
    expect(second).toBe(first);
    expect(third).not.toBe(second);
  });
});

describe('when each leg of the measured way back ends', () => {
  /** Presses the real button; the server answers with a route of these legs. The airport is Bangkok: 10:00Z is 5:00 PM there. */
  async function legLines(ends: Array<string | null>, departAt = CERTIFIED_AT, modes: string[] = []): Promise<string[]> {
    const route = { mode: 'drive', departAt, minutes: 20, conservativeMinutes: 38, hardReturnBy: HARD_RETURN, leaveBy: CERTIFIED_AT, expectedAirportReturnAt: HARD_RETURN, canMeetDeadline: true, confidence: 'LOW', expiresAt: new Date(CERTIFIED_MS + 300000).toISOString(), independentRoutes: 1,
      conveyances: ends.map((endsAt, i) => ({ mode: modes[i] ?? 'drive', minutes: 10, interruptibility: 'interruptible', endsAt })) };
    fetchSpy.mockResolvedValue(jsonResponse(200, { ...ABORT_OK_BODY, returnContract: { ...RETURN_CONTRACT, route, routeUnavailableReason: null } }));
    await render(<CardUnderTest overview={overviewFixture()} nowMs={CERTIFIED_MS} canAbort />);
    await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
    await waitFor(() => expect(screen.getByTestId('contract-measured-route')).toBeTruthy());
    return screen.getAllByText(/^\d+\. /).map((line) => [line.props.children].flat(Infinity).join('').replace(/\s/g, ' '));
  }

  test('a known time is shown as an estimate, with the departure it counts from', async () => {
    expect(await legLines([null, '2026-09-08T10:20:00.000Z'])).toEqual([
      '1. Drive: 10 min without traffic',
      '2. Drive: 10 min without traffic · there at about 5:20 PM if you leave at 5:00 PM',
    ]);
  });

  test('a stop\'s name from an older server shows no "there at", also when JavaScript would read it as a date', async () => {
    expect(Number.isFinite(Date.parse('Airport Terminal 1'))).toBe(true); // 1 January 2001: why "is it a date?" is not the question
    expect(await legLines(['Taoyuan HSR Station', 'Airport Terminal 1', '2026-09-08', ''])).toEqual([
      '1. Drive: 10 min without traffic', '2. Drive: 10 min without traffic', '3. Drive: 10 min without traffic', '4. Drive: 10 min without traffic',
    ]);
    expect(screen.queryByText(/there at/)).toBeNull();
  });

  test('a time whose departure cannot be read is not shown: it is only true for that departure', async () => {
    expect(await legLines(['2026-09-08T10:20:00.000Z'], 'soon')).toEqual(['1. Drive: 10 min without traffic']);
  });

  test('the minutes of a drive say that they are without traffic, whatever the case of the mode; those of a walk or a train do not', async () => {
    expect(await legLines([null, null, null, null], CERTIFIED_AT, ['walk', 'drive', 'DRIVE', 'transit'])).toEqual([
      '1. Walk: 10 min', '2. Drive: 10 min without traffic', '3. Drive: 10 min without traffic', '4. Public transport: 10 min',
    ]);
  });
});

test('after a timer has ended another one can be set up for the next trip into the city', async () => {
  const overview=overviewFixture();
  overview.safeReturnProduct={available:true,reason:null,certifiedDeadline:HARD_RETURN,session:{id:'timer',userId:'traveler',status:'cancelled',timerStartAt:null,timerEndAt:HARD_RETURN,liveShareEnabled:false} as never};
  await render(<CardUnderTest overview={overview} nowMs={CERTIFIED_MS} canAbort />);
  expect(screen.getByText('Safe Return has ended.')).toBeTruthy();
  expect(screen.getByTestId('layover-product-setup')).toBeTruthy();
});

// ── What the card says once nobody is out any more ───────────────────────────

describe('back at the airport, a departure time that has passed, a layover that is over', () => {
  const AT_RISK = { ...POSTURE, returnState: 'CONNECTION_AT_RISK', returnRoutePrimary: true, primaryAction: 'return_now', minutesToHardReturn: -20 } as const;
  const LATE = Date.parse(HARD_RETURN) + 20 * 60_000, GONE = Date.parse('2026-09-08T16:05:00.000Z'); // 9:00 PM and 11:05 PM in Bangkok
  const back = { state: 'reentered', reportedAt: '2026-09-08T13:55:00.000Z', refreshedAt: '2026-09-08T14:00:00.000Z', flight: { state: 'not_linked' }, security: { state: 'no_live_reading' } };
  const stop = (id: string, insideAirport = false) => ({ id, insideAirport });
  const DELAYED = { status: 'known', state: 'DELAYED', source: 'ledger', reportedBy: 'traveller', recordedAt: CERTIFIED_AT, recovery: null };
  const at = (more: Record<string, unknown> = {}, status = 'active', departureTime = '2026-09-08T16:00:00.000Z') => {
    const ov = overviewFixture({ staleAfter: '2026-09-09T00:00:00.000Z' });
    return { ...ov, session: { ...ov.session, status, departureTime }, safeReturn: AT_RISK, ...more } as unknown as LayoverOverview;
  };
  const alarm = () => screen.queryByText(/at risk|Head back|Go to the airport now and talk/);
  const text = (id: string) => screen.getByTestId(id);

  test('reported back: the report and its time, the flight, and the return time as a quiet line', async () => {
    await render(<CardUnderTest overview={at({ reentry: back })} nowMs={LATE} canAbort />);
    expect(text('safe-return-state')).toHaveTextContent('Back at the airport');
    expect(text('safe-return-title')).toHaveTextContent(/^You reported being back at 8:55\sPM$/);
    expect(text('safe-return-flight')).toHaveTextContent(/^Your flight leaves at/);
    expect(text('safe-return-flight-time')).toHaveTextContent(/^11:00\sPM$/);
    expect(text('safe-return-until-flight')).toHaveTextContent('2h until departure');
    expect(text('safe-return-gate-0')).toHaveTextContent(/no gate for it/);
    expect(text('safe-return-hour-aside')).toHaveTextContent(/^The time to be back was 8:40\sPM\.$/);
    expect(alarm()).toBeNull();
    expect(screen.queryByTestId('safe-return-hard-time')).toBeNull();
    expect(screen.queryByTestId('return-with-location')).toBeNull(); // no route to where somebody is
  });

  test('a gate that Trips knows is on the card, with its status', async () => {
    const flight = { state: 'observed', flight: { segmentId: 's', designator: 'TG 640', gate: 'D4', terminal: null, status: 'delayed', estimatedDepartureAt: '2026-09-08T16:30:00.000Z', scheduledDepartureAt: '2026-09-08T16:00:00.000Z', source: 'traveller', observedAt: '2026-09-08T13:58:00.000Z', staleAfter: '2026-09-08T14:13:00.000Z' } };
    await render(<CardUnderTest overview={at({ reentry: { ...back, flight } })} nowMs={LATE} canAbort />);
    expect(text('safe-return-gate-0')).toHaveTextContent(/TG 640.*D4/);
    expect(text('safe-return-gate-1')).toHaveTextContent(/delayed/i);
  });

  test('still active: the plan can be closed there, by its own name, and the press is the same request', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, ABORT_OK_BODY));
    await render(<CardUnderTest overview={at({ reentry: back, stops: [stop('a'), stop('b'), stop('c', true)] })} nowMs={LATE} canAbort />);
    expect(screen.queryByText('Return to airport')).toBeNull();
    expect(text('safe-return-close-note')).toHaveTextContent('Your plan still has 2 stops outside the airport. Closing it removes them.');
    await act(async () => { fireEvent.press(screen.getByText('Close my plan')); });
    await waitFor(() => expect(returnNowCalls()).toHaveLength(1));
  });

  test('a report that was not stored calms nothing, and the card says that it was not', async () => {
    fetchSpy.mockImplementation(async (url: string, init?: any) => {
      if (String(url).includes('/checkpoints') && init?.method === 'POST') return jsonResponse(503, { error: 'degraded_unavailable', message: 'Your checkpoint was not saved. Please try again.' });
      if (String(url).includes('/checkpoints')) return jsonResponse(200, { ok: true, available: true, checkpoints: [{ id: 'cp-1', type: 'LANDSIDE_EXIT', observedAt: CERTIFIED_AT }], airportPresence: 'landside' });
      return jsonResponse(404, {});
    });
    await render(<CardUnderTest overview={at({ persisted: GATE_ON })} nowMs={LATE} canAbort />);
    await waitFor(() => expect(screen.getByTestId('layover-checkpoint-back')).toBeTruthy());
    expect(screen.queryByTestId('safe-return-not-saved')).toBeNull();
    await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-back')); });
    await waitFor(() => expect(text('safe-return-not-saved')).toHaveTextContent(/was not saved\. Rumazi still counts you as away/));
    expect(text('safe-return-title')).toHaveTextContent('Your connection is at risk');
    expect(text('safe-return-hard-time')).toHaveTextContent(/8:40/);
    expect(screen.queryByText(/You reported being back/)).toBeNull();
  });

  test('open, and the departure time has passed: in the past, without an alarm, and still with the way there', async () => {
    await render(<CardUnderTest overview={at()} nowMs={GONE} canAbort />);
    expect(text('safe-return-title')).toHaveTextContent('Your flight may have left');
    expect(text('safe-return-body')).toHaveTextContent(/If the plane is still there, go to the airport now/);
    expect(text('safe-return-flight')).toHaveTextContent(/^Your flight was due to leave at/);
    expect(screen.queryByText(/at risk/)).toBeNull();
    expect(screen.getByText('Return to airport')).toBeTruthy();
  });

  test('a delay is recorded: the same hour ends no alarm, because the plane can still be there', async () => {
    await render(<CardUnderTest overview={at({ disruption: DELAYED })} nowMs={GONE} canAbort />);
    expect(text('safe-return-title')).toHaveTextContent('Your connection is at risk');
    expect(screen.queryByText(/may have left/)).toBeNull();
  });

  test.each([['completed', 'You told us you made your flight'], ['cancelled', 'You ended this layover early'], ['expired', 'This layover closed when its departure time had passed']])(
    '%s, and the flight has gone: it speaks of the past', async (status, title) => {
      await render(<CardUnderTest overview={at({}, status)} nowMs={GONE} canAbort={false} />);
      expect(text('safe-return-state')).toHaveTextContent('This layover is over');
      expect(text('safe-return-title')).toHaveTextContent(title);
      expect(text('safe-return-inactive')).toHaveTextContent('There is nothing left to cancel.');
      expect(alarm()).toBeNull();
      expect(screen.queryByText(new RegExp(`is ${status}`))).toBeNull();
    });

  test('ended early while the flight can still be caught: the warning stands', async () => {
    await render(<CardUnderTest overview={at({}, 'cancelled')} nowMs={LATE} canAbort={false} />);
    expect(text('safe-return-title')).toHaveTextContent('Your connection is at risk');
    expect(text('safe-return-hard-time')).toHaveTextContent(/8:40/);
    expect(text('safe-return-inactive')).toHaveTextContent(/^You ended this layover early\. .*still counts for your flight\.$/);
  });

  test('on the way back the warning stands too, and the plan is said to be closed in plain words', async () => {
    await render(<CardUnderTest overview={at({}, 'returning')} nowMs={LATE} canAbort={false} />);
    expect(text('safe-return-title')).toHaveTextContent('Your connection is at risk');
    expect(screen.getByText('You had to be back by')).toBeTruthy();
    expect(text('safe-return-inactive')).toHaveTextContent('You are on your way back, and your plan is closed. There is nothing left to cancel.');
  });

  test('closed by the server while a delay is recorded: the plane can still be there, and the alarm says why it goes on', async () => {
    await render(<CardUnderTest overview={at({ disruption: DELAYED }, 'expired')} nowMs={GONE} canAbort={false} />);
    expect(text('safe-return-title')).toHaveTextContent('Your connection is at risk');
    expect(text('safe-return-body')).toHaveTextContent(/A delay is recorded, so your plane may still be there\.$/);
    expect(screen.queryByText('This layover is over')).toBeNull();
    expect(text('safe-return-inactive')).toHaveTextContent(/nothing left to cancel/);
  });

  test('and it shows the way there, because no dock is left on that page', async () => {
    const go = jest.fn();
    const view = await render(<CardUnderTest overview={at({ disruption: DELAYED }, 'expired')} nowMs={GONE} canAbort={false} onDirections={go} />);
    expect(screen.getByTestId('safe-return-directions').props.accessibilityLabel).toBe('Directions to BKK');
    expect(screen.queryByTestId('return-to-airport-btn')).toBeNull(); // the server would refuse that one now
    await act(async () => { fireEvent.press(screen.getByText('Directions to the airport')); });
    expect(go).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls.filter(([, init]: any) => init?.method === 'POST')).toHaveLength(0);
    await view.rerender(<CardUnderTest overview={at({ disruption: DELAYED }, 'expired')} nowMs={GONE} canAbort={false} />);
    expect(screen.queryByTestId('safe-return-directions')).toBeNull();
  });

  test('a cancelled flight is said to somebody who is out too, beside the way back and not instead of it', async () => {
    const calm = { ...POSTURE, returnState: 'NORMAL', minutesToHardReturn: 220 }, CANCELLED = { ...DELAYED, state: 'CANCELLED' };
    const view = await render(<CardUnderTest overview={at({ safeReturn: calm, disruption: CANCELLED })} nowMs={CERTIFIED_MS} canAbort />);
    expect(text('safe-return-body')).toHaveTextContent(/ Your flight is recorded as cancelled: talk to your airline\.$/);
    expect(text('safe-return-title')).toHaveTextContent('You have time');
    // At the end of the time the alarm stays, and says "talk to your airline" once.
    await view.rerender(<CardUnderTest overview={at({ disruption: CANCELLED })} nowMs={LATE} canAbort />);
    expect(text('safe-return-title')).toHaveTextContent('Your connection is at risk');
    const said = [text('safe-return-body').props.children].flat(Infinity).join('');
    expect(said).toMatch(/recorded as cancelled/);
    expect(said.match(/talk to your airline/g)).toHaveLength(1);
  });

  test('once they are back, nobody reads that others were not told that they are on their way', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { ...ABORT_OK_BODY, crewNotifiedCount: 0, crewNotifyUnavailableReason: 'notify_failed', buddyNotifiedCount: 0, buddyNotifyUnavailableReason: 'notify_failed' }));
    const view = await render(<CardUnderTest overview={at({ buddyAbortNotice: OFFERED })} nowMs={LATE} canAbort />);
    await act(async () => { fireEvent.press(screen.getByTestId('abort-tell-buddy-toggle')); });
    await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
    await waitFor(() => expect(text('abort-crew-notice')).toHaveTextContent(/^Your crew was not told you are heading back/));
    expect(text('abort-buddy-notice')).toHaveTextContent('Your booked Buddy could not be told.');
    await view.rerender(<CardUnderTest overview={at({ buddyAbortNotice: OFFERED, reentry: back })} nowMs={LATE} canAbort />);
    expect(text('abort-crew-notice')).toHaveTextContent('Your crew was not told that you were heading back. Let them know yourself that you are at the airport.');
    expect(text('abort-buddy-notice')).toHaveTextContent('Your booked Buddy was not told that you were heading back. Let them know yourself that you are at the airport.');
    expect(screen.queryByText(/are heading back/)).toBeNull();
  });

  test('somebody in no crew, and with no booked Buddy, is not asked to write to them', async () => {
    const alone = (more: object = {}) => { const o = at({ buddyAbortNotice: OFFERED, ...more }) as any; return { ...o, offlineBundle: { ...o.offlineBundle, crewMeetingPoint: { available: false, value: null, reason: 'not_in_crew' } } }; };
    // The server's answer while it messages no crew at all: it does not look whether there is one.
    fetchSpy.mockResolvedValue(jsonResponse(200, { ...ABORT_OK_BODY, crewNotifiedCount: 0, crewNotifyUnavailableReason: 'crew_notify_not_enabled', buddyNotifiedCount: 0, buddyNotifyUnavailableReason: 'no_buddy_to_tell' }));
    const view = await render(<CardUnderTest overview={alone()} nowMs={CERTIFIED_MS} canAbort />);
    await act(async () => { fireEvent.press(screen.getByTestId('abort-tell-buddy-toggle')); });
    await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
    await waitFor(() => expect(text('abort-buddy-notice')).toHaveTextContent('We found no booked Buddy to tell.'));
    expect(screen.queryByTestId('abort-crew-notice')).toBeNull();
    await view.rerender(<CardUnderTest overview={alone({ reentry: back })} nowMs={CERTIFIED_MS} canAbort />);
    expect(screen.queryByText(/Let them know yourself/)).toBeNull();
    // In a crew, or with a page too old to tell, it is still said.
    await view.rerender(<CardUnderTest overview={at({ buddyAbortNotice: OFFERED, reentry: back })} nowMs={CERTIFIED_MS} canAbort />);
    expect(text('abort-crew-notice')).toHaveTextContent(/^Your crew was not told/);
    const old = alone({ reentry: back });
    await view.rerender(<CardUnderTest overview={{ ...old, offlineBundle: { ...old.offlineBundle, staleAfter: CERTIFIED_AT } }} nowMs={LATE} canAbort />);
    expect(text('abort-crew-notice')).toHaveTextContent(/^Your crew was not told/);
  });

  test('back, and the departure time has passed with a delay recorded: the board is what helps, not "your flight is next"', async () => {
    await render(<CardUnderTest overview={at({ reentry: back, disruption: { ...DELAYED, baselineDepartureTime: '2026-09-08T16:00:00.000Z' } })} nowMs={GONE} canAbort />);
    expect(text('safe-return-body')).toHaveTextContent('The departure time has passed, but a delay is recorded. Check the departure board.');
    expect(text('safe-return-flight')).toHaveTextContent(/^The departure time we have was/);
    expect(alarm()).toBeNull();
  });

  test('closed by the server while the reports could not be read: it is not called over', async () => {
    await render(<CardUnderTest overview={at({ disruption: { status: 'unknown', reason: 'ledger_unreadable' } }, 'expired')} nowMs={GONE} canAbort={false} />);
    expect(text('safe-return-title')).toHaveTextContent('Your flight may have left');
    expect(text('safe-return-body')).toHaveTextContent(/still there, go to the airport now/);
  });

  test('the answer to a press does not stay once the page knows more, and its minutes run on', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, ABORT_OK_BODY));
    const early = overviewFixture({ staleAfter: '2026-09-09T00:00:00.000Z' });
    const view = await render(<CardUnderTest overview={early} nowMs={CERTIFIED_MS} canAbort />);
    await act(async () => { fireEvent.press(screen.getByTestId('return-to-airport-btn')); });
    await waitFor(() => expect(screen.getByTestId('return-contract')).toBeTruthy());
    expect(text('safe-return-minutes-left')).toHaveTextContent('3h 40m left');
    const later = at({ certification: { ...early.certification, computedAt: new Date(LATE).toISOString() } }, 'returning');
    await view.rerender(<CardUnderTest overview={later} nowMs={LATE} canAbort={false} />);
    expect(text('safe-return-title')).toHaveTextContent('Your connection is at risk');
    expect(text('safe-return-minutes-left')).toHaveTextContent('20m past your return time');
    expect(text('contract-hard-time')).toHaveTextContent(/You had to be back by.*20m past/);
  });

  test('without a new answer from the server the card does not say that there is time once the hour has come', async () => {
    const calm = { ...POSTURE, returnState: 'NORMAL', minutesToHardReturn: 220 };
    const view = await render(<CardUnderTest overview={at({ safeReturn: calm })} nowMs={CERTIFIED_MS} canAbort />);
    expect(text('safe-return-title')).toHaveTextContent('You have time');
    await view.rerender(<CardUnderTest overview={at({ safeReturn: calm })} nowMs={LATE} canAbort />);
    expect(text('safe-return-title')).toHaveTextContent('Head back to the airport now');
    expect(text('safe-return-minutes-left')).toHaveTextContent('20m past your return time');
  });

  test('back by the return timer or on another phone: the check-ins below are read again and say the same', async () => {
    let presence = 'landside';
    fetchSpy.mockImplementation(async (url: string) => String(url).includes('/checkpoints')
      ? jsonResponse(200, { ok: true, available: true, checkpoints: [{ id: 'cp', type: presence === 'landside' ? 'LANDSIDE_EXIT' : 'AIRPORT_REENTRY', observedAt: presence === 'landside' ? CERTIFIED_AT : back.reportedAt }], airportPresence: presence })
      : jsonResponse(404, {}));
    const view = await render(<CardUnderTest overview={at({ persisted: GATE_ON })} nowMs={LATE} canAbort />);
    await waitFor(() => expect(screen.getByTestId('layover-checkpoint-back')).toBeTruthy());
    presence = 'airside';
    await view.rerender(<CardUnderTest overview={at({ persisted: GATE_ON, reentry: back })} nowMs={LATE} canAbort />);
    await waitFor(() => expect(text('layover-checkpoints-status')).toHaveTextContent(/You told us you were back at the airport at 8:55/));
    expect(screen.queryByTestId('layover-checkpoint-back')).toBeNull();
  });

  test('a report that seemed lost and is there after all is no longer called unsaved, also later', async () => {
    fetchSpy.mockImplementation(async (url: string, init?: any) => {
      if (String(url).includes('/checkpoints') && init?.method === 'POST') throw new Error('Network request failed');
      return String(url).includes('/checkpoints') ? jsonResponse(200, { ok: true, available: true, checkpoints: [{ id: 'cp-1', type: 'LANDSIDE_EXIT', observedAt: CERTIFIED_AT }], airportPresence: 'landside' }) : jsonResponse(404, {});
    });
    const view = await render(<CardUnderTest overview={at({ persisted: GATE_ON })} nowMs={LATE} canAbort />);
    await waitFor(() => expect(screen.getByTestId('layover-checkpoint-back')).toBeTruthy());
    await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-back')); });
    await waitFor(() => expect(text('safe-return-not-saved')).toHaveTextContent(/could not confirm your report that you are back/));
    await view.rerender(<CardUnderTest overview={at({ persisted: GATE_ON, reentry: back })} nowMs={LATE} canAbort />);
    expect(screen.queryByTestId('safe-return-not-saved')).toBeNull();
    // Out once more, by another report: nothing was lost this time.
    await view.rerender(<CardUnderTest overview={at({ persisted: GATE_ON })} nowMs={LATE} canAbort />);
    expect(screen.queryByTestId('safe-return-not-saved')).toBeNull();
  });

  test('stored, but the page cannot be read again: the alarm stands, and the card says that it is from before the report', async () => {
    fetchSpy.mockImplementation(async (url: string, init?: any) => String(url).includes('/checkpoints')
      ? jsonResponse(200, init?.method === 'POST' ? { ok: true, duplicate: false, airportPresence: 'airside' } : { ok: true, available: true, checkpoints: [{ id: 'cp-1', type: 'LANDSIDE_EXIT', observedAt: CERTIFIED_AT }], airportPresence: 'landside' })
      : jsonResponse(404, {}));
    const view = await render(<CardUnderTest overview={at({ persisted: GATE_ON })} nowMs={LATE} canAbort />);
    await waitFor(() => expect(screen.getByTestId('layover-checkpoint-back')).toBeTruthy());
    await act(async () => { fireEvent.press(screen.getByTestId('layover-checkpoint-back')); });
    expect(screen.queryByTestId('safe-return-saved')).toBeNull(); // the next reading usually comes at once
    await waitFor(() => expect(text('safe-return-saved')).toHaveTextContent('Your report that you are back is saved. This page does not show it yet.'), { timeout: 5000 });
    expect(text('safe-return-title')).toHaveTextContent('Your connection is at risk');
    await view.rerender(<CardUnderTest overview={at({ persisted: GATE_ON, reentry: back })} nowMs={LATE} canAbort />);
    expect(screen.queryByTestId('safe-return-saved')).toBeNull();
  }, 15_000);

  test('closing the plan fails for somebody who is back: nobody tells them to head back', async () => {
    fetchSpy.mockRejectedValue(new Error('Network request failed'));
    await render(<CardUnderTest overview={at({ reentry: back, stops: [stop('a')] })} nowMs={LATE} canAbort />);
    await act(async () => { fireEvent.press(screen.getByText('Close my plan')); });
    await waitFor(() => expect(text('abort-offline')).toHaveTextContent(/your plan may still be open\. You do not need to close it for your flight/));
    expect(alarm()).toBeNull();
    expect(screen.getByText('Close my plan')).toBeTruthy(); // and it can be tried again
  });

  test('a new flight on record: the hour here is named as the one we have, and not as when it leaves', async () => {
    const RENEWED = { ...DELAYED, state: 'RECOVERY', baselineDepartureTime: '2026-09-08T16:00:00.000Z' };
    const view = await render(<CardUnderTest overview={at({ reentry: back, disruption: RENEWED })} nowMs={LATE} canAbort />);
    expect(text('safe-return-flight')).toHaveTextContent(/^The departure time we have is/);
    expect(text('safe-return-until-flight')).toHaveTextContent('2h until then');
    expect(text('safe-return-body')).toHaveTextContent('A new flight is recorded, but not when it leaves. Under Your flight you can enter its departure time.');
    await view.rerender(<CardUnderTest overview={at({ disruption: RENEWED })} nowMs={GONE} canAbort />);
    expect(text('safe-return-title')).toHaveTextContent('The time of your old flight has passed');
  });

  test('a cancelled flight does not leave, and nobody is sent to its gate', async () => {
    await render(<CardUnderTest overview={at({ reentry: back, disruption: { ...DELAYED, state: 'CANCELLED' } })} nowMs={LATE} canAbort />);
    expect(text('safe-return-flight')).toHaveTextContent(/^Your cancelled flight was planned for/);
    expect(text('safe-return-body')).toHaveTextContent('Your flight is recorded as cancelled. Talk to your airline.');
    expect(screen.queryByTestId('safe-return-until-flight')).toBeNull();
  });
});
