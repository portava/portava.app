/**
 * The layover dashboard in each language, with its real cards and the real services. Only the network, the map and the
 * phone's notifications are replaced. It is the screen that tells somebody when to be back at the airport, so its
 * return warnings are checked word for word, and what it sends has to be the same in every language.
 */
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';
import { shownText } from '../../../src/i18n/testing/shownText.ts';

const mockPush = jest.fn();
// NOTE: intentional stub — the screen needs an id and somewhere to go.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'sess-1' }),
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
}));
// NOTE: intentional stub — requireActual pulls native-module internals.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));
const mockSchedule: jest.Mock<Promise<string>, [Date, { title: string; body: string }]> = jest.fn(async (_at, _content) => `alert-${mockSchedule.mock.calls.length}`);
// NOTE: intentional stub — expo-notifications needs a native runtime. The phone has allowed notifications.
jest.mock('../../../src/lib/safeNotifications', () => ({
  scheduleLocalNotificationAt: (at: Date, content: { title: string; body: string }) => mockSchedule(at, content),
  cancelScheduledNotification: jest.fn(async () => undefined),
  notificationPromptWouldAppear: jest.fn(async () => false),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  setNotificationChannelAsync: jest.fn(async () => true),
  getScheduledNotificationIds: jest.fn(async () => null),
  iosTimeSensitiveAvailable: jest.fn(() => false),
}));
// NOTE: intentional stubs — the native map draws no text of ours, and a tapped place opens a sheet of another area.
jest.mock('../../../src/components/discovery/DiscoveryMapView', () => ({ DiscoveryMapView: () => null }));
jest.mock('../../../src/components/discovery/PlaceDetailSheet', () => ({ PlaceDetailSheet: () => null }));
// NOTE: intentionally exhaustive — the real client needs SecureStore.
jest.mock('../../../src/lib/supabase.ts', () => ({
  supabase: { auth: { getSession: jest.fn(async () => ({ data: { session: null } })), onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })) } },
  isSupabaseConfigured: true,
}));
// NOTE: intentionally exhaustive — it imports the client replaced above.
jest.mock('../../../src/services/apiToken.ts', () => ({ freshToken: jest.fn(async () => 'test-token') }));

// Noon in Taipei; the next flight leaves at 21:00 and the traveller must be back at 18:30.
const NOW = '2026-10-04T04:00:00.000Z';
const HARD_RETURN = '2026-10-04T10:30:00.000Z';
const DEPARTURE = '2026-10-04T13:00:00.000Z';
const CERTIFICATION = {
  engineVersion: '2026.09.02-3', feasibilityVersion: '2026.09.05-1', inputHash: 'a1b2c3d4e5f60718', computedAt: NOW,
  verdict: 'yes', confidence: 'LOW', bufferPercentile: 'p90',
};
const AIRPORT = {
  id: 'ap-1', iataCode: 'TPE', name: 'Taoyuan', city: 'Taipei', country: 'Taiwan', countryCode: 'SG',
  timezone: 'Asia/Taipei', lat: 25.07, lng: 121.23, verified: true,
  terminalInfo: { terminals: [{ id: 'T1', name: 'T1', serves: ['international', 'domestic'] }, { id: 'T2', name: 'T2' }], checkpoints: [{ terminalId: 'T1', kind: 'security' }], walkingLinks: [{ fromTerminalId: 'T1', toTerminalId: 'T2', mode: 'train', minutes: 5 }] },
};
const unavailable = (reason: string) => ({ available: false, value: null, reason });
const overview = {
  ok: true,
  session: {
    id: 'sess-1', userId: 'u-1', airportId: 'ap-1', tripId: 'trip-1',
    arrivalTime: '2026-10-04T03:00:00.000Z', departureTime: DEPARTURE, boardingTime: null, layoverMinutes: 600,
    flightType: 'international', immigrationRequired: true, checkedBags: false, loungeAccess: false, wantsToLeave: true,
    comfortLevel: 'moderate', vibeChips: [], manualAirportName: null, manualCity: null, manualCountry: null, manualIata: null,
    canonicalCityId: null, shareCityStatus: true, returnReminderAt: null, status: 'active', createdAt: NOW,
  },
  airport: AIRPORT,
  window: {
    totalMinutes: 600, exitDelayMin: 60, returnBufferMin: 150, usableMinutes: 240, hardReturnTime: HARD_RETURN,
    earliestOutTime: NOW, breakdown: { baseBuffer: 90, immigrationExtra: 30, bagsExtra: 0, trafficExtra: 0, timeOfDayExtra: 30, totalBuffer: 150, exitDelay: 60 },
    tier: 'half_day', tierLabel: '…', tierBlurb: '…', overnight: false, returnState: 'NORMAL', engineVersion: '2026.09.02-3', freedomWindow: null, shortfallMinutes: null,
  },
  advice: { verdict: 'yes', reasons: ['…'], unknowns: ['…'], reasonCodes: ['AIRPORT_MATURITY_LIMITED'], disclaimer: '…', engineVersion: '2026.09.02-3' },
  certification: CERTIFICATION,
  estimates: {},
  airportIntelligence: { tier: 'GENERIC', liveObserved: false },
  stops: [{
    id: 'stop-1', title: '士林夜市', description: null, stopOrder: 0, durationMin: 60, travelMin: 45, placeId: null, recommendationId: null,
    lat: 25.08, lng: 121.52, locationLabel: null, insideAirport: false, source: 'user',
    mapBand: { band: 'TIGHT', reason: '…', neededMin: 150, usableMinutes: 240, spareMin: 20 },
  }],
  planFit: { totalPlannedMin: 105, returnTravelMin: 45, neededMin: 150, usableMinutes: 240, fitsWindow: true, fit: 'fits', hasLandsideStop: true, landside: { status: 'caution', closedBy: [], cautions: ['entry_unconfirmed'] }, unstatedTravelStops: 0, unstatedDurationStops: 0, neededMinIsLowerBound: false, overflowMin: 0, backByTime: HARD_RETURN },
  share: { enabled: true, othersInCity: 6, intentsEnabled: true },
  safeReturn: { safeReturnVersion: 'v', returnState: 'NORMAL', explorationCollapsed: false, returnRoutePrimary: false, pinTerminalContext: false, notifyCrew: false, offerRecoveryHelp: false, primaryAction: 'explore', abortAvailable: true, minutesToHardReturn: 390 },
  safeEnvelope: { radiusMetres: 42000, plannedRadiusMetres: 31000, usableMinutes: 240, plannedUsableMinutes: 180, maxOneWayMinutes: 120, uncertaintyBudgetMinutes: 60, confidence: 'LOW' },
  offlineBundle: {
    bundleVersion: 'v', sessionId: 'sess-1', certifiedAt: NOW, staleAfter: '2026-10-04T04:15:00.000Z', certification: CERTIFICATION,
    returnDeadline: { hardReturnTime: HARD_RETURN, hardReturnLocal: '18:30', returnState: 'NORMAL', bufferMinutes: 150, returnReminderAt: null },
    airport: AIRPORT, mapGeometry: unavailable('no_envelope_geometry'), route: unavailable('no_routing_provider'), flightStatus: unavailable('no_flight_feed'),
    crewMeetingPoint: unavailable('not_in_crew'), translationPhrases: unavailable('plan_stays_airside'), stops: [],
  },
  returnReminderAt: null,
  disruption: { status: 'known', state: 'DELAYED', source: 'ledger', reportedBy: 'traveller', recordedAt: NOW, recovery: null },
  localTimes: { timezone: 'Asia/Taipei', airportNow: '12:00', airportToday: '2026-10-04', arrivalLocal: '11:00', arrivalDay: '2026-10-04', departureLocal: '21:00', departureDay: '2026-10-04', boardingLocal: null, hardReturnLocal: '18:30' },
};
const share = { userId: 'u-2', handle: 'mai', name: 'Mai', label: '101', precision: 'venue', sharedAt: NOW, endsAt: '2026-10-04T05:00:00.000Z', secondsRemaining: 3600, position: null, ring: { center: { lat: 25, lng: 121.5 }, radiusMeters: 150 }, proximity: 'close' };
/** What the server answers, by the end of the address. Everything else is a route that this server does not have. */
const ANSWERS: Array<[RegExp, unknown]> = [
  [/\/overview$/, overview],
  [/\/recommendations$/, { ok: true, recommendations: [], snapshotId: null }],
  [/\/buddies$/, { ok: true, city: 'Taipei', buddies: [], reason: null }],
  [/\/presence$/, { sharing: true, city: 'Taipei', count: 6, travelers: [] }],
  [/\/presence\/intents$/, { ok: true, available: true, sharing: true, own: null, counts: { food: 6, nightlife: null, shopping: null, culture: null, meetups: null }, countsWithheld: null }],
  [/\/observations$/, { airportRef: 'TPE', submittableFactTypes: [], rateLimit: { maxPerWindow: 3, windowMinutes: 15 }, facts: [{ factType: 'queue_report_minutes', truth: { value: 30, observedAt: NOW, confidence: 'MEDIUM', conflict: false }, corroboration: { community: 2 } }] }],
  [/\/crew\/location$/, { ok: true, available: true, inCrew: true, crewId: 'crew-1', maxShareMinutes: 120, shareEndsBy: DEPARTURE, shareEndsWith: 'departure', endsOnAirportReturn: true, preciseControl: { enabled: false }, mine: null, crewmates: [share], crewmatesWithheld: null, acceptsMinutes: true, lateWriteSeconds: 15 }],
  [/\/constraints$/, {
    ok: true, storage: 'versioned', declarable: ['baggageMode', 'recheckRequired'], constraints: { version: 1, baggageMode: 'UNKNOWN', recheckRequired: null, airportChangeRequired: null }, baggageCharged: true,
    landsideGate: { open: true, closedBy: [], needsInfo: null, status: 'open', cautions: [] }, layoverState: 'LANDSIDE_AVAILABLE', question: null, verdict: 'yes', confidence: 'LOW', reasonCodes: [], snapshotId: 'snap-1',
  }],
  [/\/telegraph$/, { intent: 'local', city: 'Taipei', threadId: 'thread-1', posted: true, postFailure: null }],
  [/\/sessions\/sess-1$/, { ok: true, session: overview.session }],
];

const MARKS = /[\u200e\u200f\u2066-\u2069]/;
/** The words that stay in English for a reason: the hint names the exact form in which this field is read. */
const FORM_HINTS = ['YYYY-MM-DD HH:MM'];
const WORDS = {
  en: {
    alerts: (soon: string, now: string) => `Return alerts on: ${soon} (head back soon) and ${now} (head back now).`,
    now: ['Head back to TPE now', (at: string) => `It is your return time (${at}). Go to the airport now to make your flight.`],
    message: 'On a layover in Taipei with about 4h to spare — any quick tips?',
    shift: '+15m', state: 'NORMAL', delayed: 'Delayed', band: 'TIGHT',
    crew: (at: string) => `Mai: 101 · Venue · until ${at}`,
  },
  vi: {
    alerts: (soon: string, now: string) => `Đã bật cảnh báo quay lại: ${soon} (cần sớm quay lại) và ${now} (quay lại ngay).`,
    now: ['Quay lại TPE ngay', (at: string) => `Đã đến giờ quay lại (${at}). Hãy đến sân bay ngay để kịp chuyến bay của bạn.`],
    message: 'Mình đang quá cảnh tại Taipei và có khoảng 4 giờ rảnh — có gợi ý nhanh nào không?',
    shift: '+15 phút', state: 'Đúng kế hoạch', delayed: 'Bị chậm', band: 'SÁT GIỜ',
    crew: (at: string) => `Mai: 101 · Địa điểm · đến ${at}`,
  },
  ar: {
    alerts: (soon: string, now: string) => `تنبيهات العودة مفعّلة: ${soon} (العودة قريبًا) و${now} (العودة الآن).`,
    now: ['يجب العودة إلى TPE الآن', (at: string) => `حان وقت عودتك (${at}). يجب التوجه إلى المطار الآن للحاق برحلتك الجوية.`],
    message: 'أنا في ترانزيت في Taipei ولديّ نحو 4 ساعات — هل من نصائح سريعة؟',
    shift: '+15 د', state: 'ضمن الخطة', delayed: 'متأخرة', band: 'ضيق',
    crew: (at: string) => `Mai: 101 · المكان · حتى ${at}`,
  },
} as const;

describe.each(['en', 'vi', 'ar'] as const)('the layover dashboard in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../[id].tsx') as typeof import('../[id].tsx'),
    ...require('../../../src/components/layover/layoverFormat.ts') as typeof import('../../../src/components/layover/layoverFormat.ts'), ...require('../../../src/components/layover/layoverWords.ts') as typeof import('../../../src/components/layover/layoverWords.ts'),
    ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'),
  }));
  const words = WORDS[locale];
  let sent: Array<{ url: string; method: string; body: unknown }>;

  beforeEach(() => {
    // Only the clock is set: the screen's timers and the test library's waiting run as they are.
    jest.useFakeTimers({ now: new Date(NOW), doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    sent = [];
    mockSchedule.mockClear(); mockPush.mockClear();
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method !== 'GET') sent.push({ url: url.replace(/^.*\/api\//, ''), method, body: JSON.parse(String(init?.body ?? 'null')) });
      const body = ANSWERS.find(([path]) => path.test(url))?.[1];
      return { ok: body !== undefined, status: body === undefined ? 404 : 200, json: async () => body ?? {} } as unknown as Response;
    });
  });
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it('warns, names and shows everything in one language, and sends the same as in English', async () => {
    const { default: Dashboard, render, screen, fireEvent, waitFor, englishOnScreen, fmtClock, bandWord, withoutMarks } = app();
    const at = (iso: string) => withoutMarks(fmtClock(iso, 'Asia/Taipei'));
    const textOf = (testID: string) => withoutMarks(shownText(screen.getByTestId(testID)));
    await render(<Dashboard />);

    // The return warnings: on the screen, and as the phone will show them with the app closed.
    await waitFor(() => expect(screen.getByTestId('layover-return-alerts-text')).toBeTruthy());
    expect(textOf('layover-return-alerts-text')).toBe(words.alerts(at('2026-10-04T10:00:00.000Z'), at(HARD_RETURN)));
    expect(mockSchedule).toHaveBeenCalledTimes(2);
    const [when, content] = mockSchedule.mock.calls[1];
    expect([when.toISOString(), withoutMarks(content.title), withoutMarks(content.body)]).toEqual([HARD_RETURN, words.now[0], words.now[1](locale === 'en' ? '18:30' : at(HARD_RETURN))]); // in English as the server writes the airport's clock

    // Codes of the server are words of the reader; the test ids still carry the codes.
    await waitFor(() => expect(screen.getByTestId('layover-crew-location-mate-u-2')).toBeTruthy());
    expect(textOf('safe-return-state')).toBe(words.state);
    expect(textOf('layover-disruption-state-DELAYED')).toBe(words.delayed);
    expect(bandWord('TIGHT')).toBe(words.band); // the map shows it only once the routed map has been read, which is not here
    expect(textOf('layover-crew-location-mate-u-2')).toContain(words.crew(at(share.endsAt)));

    // The chip reads differently, the request is the same.
    const chip = screen.getByTestId('flight-shift-15');
    expect(textOf('flight-shift-15')).toBe(words.shift);
    await fireEvent.press(chip);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ url: 'airport/sessions/sess-1', method: 'PATCH', body: { departureTime: '2026-10-04T13:15:00.000Z' } });

    // Other people get this message: in the writer's words, and without the invisible marks of the screen.
    await fireEvent.press(screen.getByTestId('layover-footer-ask-locals'));
    await waitFor(() => expect(sent).toHaveLength(2));
    const { message } = sent[1].body as { message: string };
    expect(message).toBe(words.message);
    expect(message).not.toMatch(MARKS);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/trip/chat?id=trip-1'));

    if (locale !== 'en') expect(englishOnScreen('layover').filter((text) => !FORM_HINTS.includes(text))).toEqual([]);
  });
});
