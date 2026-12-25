/**
 * The emergency buttons of a Buddy session dial the numbers of the country the session is in. They all dialled 112, which
 * is not the police of Vietnam. Where one number reaches everything it is dialled at once; where there are more the person
 * chooses, and no other notice takes the choice away; where nothing is known 112 stays, and no press waits for an answer.
 */
import React from 'react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Alert, AppState, Linking, Platform } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

let mockFocus: Array<() => void | (() => void)> = [];
// NOTE: intentional stub — navigation is not under test, but for the way out after a session ended, and coming back to a page.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ bookingId: 'bk-1' }),
  useFocusEffect: (fn: () => void | (() => void)) => require('react').useEffect(() => { mockFocus.push(fn); return fn(); }, [fn]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'), useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }),
}));
jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'), getActiveSession: async () => ({ session: null }),
}));
// NOTE: intentional stub — what the server answers about a country: null when it has nothing, undefined when no answer came.
const mockEssentials = jest.fn();
jest.mock('../../../src/services/countryEssentials.ts', () => ({ readCountryEssentials: async (country: string) => { const essentials = await mockEssentials(country); return essentials === undefined ? null : { essentials }; } }));
const mockServer: Record<string, jest.Mock> = {
  getBooking: jest.fn(), getMyRequests: jest.fn(), triggerEmergencyPhrase: jest.fn(), endBookingEarly: jest.fn(), reportBooking: jest.fn(), feelUnsafe: jest.fn(),
};
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBooking: (...a: unknown[]) => mockServer.getBooking!(...a),
  getMyRequests: (...a: unknown[]) => mockServer.getMyRequests!(...a),
  triggerEmergencyPhrase: (...a: unknown[]) => mockServer.triggerEmergencyPhrase!(...a),
  endBookingEarly: (...a: unknown[]) => mockServer.endBookingEarly!(...a),
  reportBooking: (...a: unknown[]) => mockServer.reportBooking!(...a),
  feelUnsafe: (...a: unknown[]) => mockServer.feelUnsafe!(...a),
}));

import { router } from 'expo-router';
import Session from '../active';
import SafetyTools from '../buddy-dashboard/safety';
import { SafetyAlertPanel } from '../../../src/components/rentabuddy/SafetyAlertPanel';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope';

type Button = { text: string; style?: string; onPress?: () => void };
const NOTE = 'Numbers can change.';
const NUMBERS: Record<string, Record<string, string>> = {
  Vietnam: { police: '113', ambulance: '115', fire: '114' }, Japan: { police: '110', ambulance: '119', fire: '119' },
  'United States': { all: '911' }, Germany: { all: '112', police: '110' }, Switzerland: { all: '112', police: '117', ambulance: '144', fire: '118' }, Malaysia: { all: '999' }, Ghana: { police: 'ask at the desk' },
};
// The app keeps what it has read of a country. A case about the reading has a country of its own, with the numbers of Vietnam.
for (const one of ['Slow', 'Late', ...'ABCDEFGH'].map((name) => (name.length > 1 ? name : `Weak ${name}`))) NUMBERS[one] = NUMBERS.Vietnam!;
const NOW = new Date('2026-10-10T10:30:00.000Z');
const booking = (country?: string | null, more: object = {}) => ({
  id: 'bk-1', buddyId: 'bp', travelerId: 't-1', travelerName: 'Tess', packageId: null, tripId: null, bookingDate: '2026-10-10', startTime: '10:00:00', durationH: 8,
  groupSize: 1, city: 'Da Nang', category: 'city', notes: null, totalUsd: 60, status: 'in_progress', startedAt: '2026-10-10T10:00:00.000Z', cancelledAt: null,
  confirmedAt: null, completedAt: null, createdAt: '', updatedAt: '2026-10-10T10:00:00.000Z', routePlan: [], telegraphThreadId: null, ...(country === undefined ? {} : { country }), ...more,
});
const alerts = () => (Alert.alert as jest.Mock).mock.calls as Array<[string, string, Button[], { cancelable?: boolean; onDismiss?: () => void } | undefined]>;
const texts = () => alerts().at(-1)![2].map((b) => b.text);
const dialled = () => (Linking.openURL as jest.Mock).mock.calls.map(([url]) => url);
const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(0); });
const choose = async (text: string) => { await act(async () => { alerts().at(-1)![2].find((b) => b.text === text)!.onPress!(); await jest.advanceTimersByTimeAsync(0); }); };
const open = async (country?: string | null) => { mockServer.getBooking!.mockResolvedValue({ ok: true, data: { booking: booking(country) } }); await render(<Session />); await settle(); };
const tools = async (...bookings: object[]) => { mockServer.getMyRequests!.mockResolvedValue({ ok: true, data: { requests: bookings } }); await render(<SafetyTools />); await settle(); };
const sos = () => fireEvent.press(screen.getByText('SOS'));
const VIETNAM = ['Call 113 — police', 'Call 115 — ambulance', 'Call 114 — fire'], CALL = 'Call emergency services';

const phone = Platform.OS;
let person = 0;
beforeEach(() => {
  jest.useFakeTimers({ now: NOW }); mockFocus = [];
  setDiscoveryViewerFromSession(`person-${person += 1}`); // another account knows nothing of the session before
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Linking, 'openURL').mockClear().mockResolvedValue(true);
  mockEssentials.mockReset(); mockEssentials.mockImplementation(async (country: string) => (NUMBERS[country] ? { code: 'XX', emergency: NUMBERS[country], disclaimer: NOTE } : null));
  Object.values(mockServer).forEach((m) => m.mockReset().mockResolvedValue({ ok: true, data: {} }));
  (router.replace as jest.Mock).mockClear();
});
afterEach(async () => {
  await act(async () => { await jest.advanceTimersByTimeAsync(60_000); }); // a choice that is still open is over, and no read is repeated in the next case
  Platform.OS = phone; setDiscoveryViewerFromSession(null); jest.restoreAllMocks(); jest.useRealTimers();
});

describe('SOS in a session', () => {
  it('in Vietnam offers police, ambulance and fire, names the country, and dials what is chosen', async () => {
    await open('Vietnam');
    await sos();
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.slice(0, 2)).toEqual(['Emergency Services (Vietnam)', NOTE]);
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
    expect(dialled()).toEqual([]);
    await choose('Call 115 — ambulance');
    expect(dialled()).toEqual(['tel:115']);
  });

  it.each([['United States', '911'], ['Germany', '112']])('in %s, where one number reaches everything, asks once and names it', async (country, number) => {
    await open(country);
    await sos();
    expect(alerts()[0]!.slice(0, 2)).toEqual(['Emergency Services', `Open your phone dialer to call emergency services (${number})? ${NOTE}`]);
    expect(texts()).toEqual(['Cancel', CALL]);
    await choose(CALL);
    expect(dialled()).toEqual([`tel:${number}`]);
  });

  it.each([['a country the server has nothing for', 'Atlantis'], ['a country without a number that can be dialled', 'Ghana'], ['a booking without a country', null], ['an older server, which does not say it', undefined]])('names and dials 112 for %s', async (_what, country) => {
    await open(country);
    await sos();
    expect(alerts()[0]![1]).toBe('Open your phone dialer to call emergency services (112)?');
    await choose(CALL);
    expect(dialled()).toEqual(['tel:112']);
  });

  it('in Switzerland, where an ambulance has a number of its own beside the one for everything, offers both', async () => {
    await open('Switzerland');
    await sos();
    expect(texts()).toEqual(['Cancel', 'Call 112 — emergency', 'Call 144 — ambulance', 'Call 118 — fire']);
  });

  it('dials 112 at once while the numbers are not here yet, and the local ones as soon as they are', async () => {
    let answer!: (e: unknown) => void;
    mockEssentials.mockImplementation(() => new Promise((yes) => { answer = yes; }));
    await open('Slow');
    await sos(); await choose(CALL);
    expect(dialled()).toEqual(['tel:112']);
    await act(async () => { answer({ code: 'VN', emergency: NUMBERS.Vietnam, disclaimer: NOTE }); });
    await sos();
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
  });
});

describe('a read of the numbers that brings no answer', () => {
  const failing = (times: number) => mockEssentials.mockImplementation(async (country: string) => (mockEssentials.mock.calls.length <= times ? undefined : { code: 'VN', emergency: NUMBERS[country], disclaimer: NOTE }));
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const isLocal = async () => { (Alert.alert as jest.Mock).mockClear(); await sos(); expect(texts()).toEqual(['Cancel', ...VIETNAM]); };
  const isAnywhere = async () => { await sos(); expect(alerts().at(-1)![1]).toContain('(112)'); await choose(CALL); expect(dialled().at(-1)).toBe('tel:112'); };

  it('is repeated soon, and then every minute for as long as the session is on screen', async () => {
    failing(5);
    await open('Weak A');
    await wait(5_000); expect(mockEssentials).toHaveBeenCalledTimes(2);
    await wait(20_000); expect(mockEssentials).toHaveBeenCalledTimes(3);
    await wait(35_000); expect(mockEssentials).toHaveBeenCalledTimes(4);
    await wait(25_000); expect(mockEssentials).toHaveBeenCalledTimes(6);
    await isLocal();
    await wait(3_600_000); expect(mockEssentials).toHaveBeenCalledTimes(6);
  });
  it('and also when it never comes', async () => {
    mockEssentials.mockImplementationOnce(() => new Promise(() => {}));
    await open('Weak B');
    await wait(21_000);
    await isLocal();
  });
  it('an answer that comes very late counts all the same', async () => {
    mockEssentials.mockImplementation((country: string) => new Promise((yes) => { setTimeout(() => yes({ code: 'VN', emergency: NUMBERS[country], disclaimer: NOTE }), 16_000); }));
    await open('Weak C');
    await wait(16_000);
    await isLocal();
  });
  it.each([
    ['SOS', 'Weak D', isAnywhere],
    ['the emergency choice of the phrase', 'Weak E', async () => { await phrase('emergency'); expect(dialled()).toEqual(['tel:112']); }],
    ['the app coming to the front', 'Weak F', async (front: (s: string) => void) => { await act(async () => { front('background'); front('active'); }); }],
  ] as const)('%s asks again between two tries, and does not wait for it', async (_what, country, again) => {
    const fronts: Array<(s: string) => void> = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, fn: (s: string) => void) => { fronts.push(fn); return { remove: () => {} }; }) as never);
    failing(3);
    await open(country);
    await wait(30_000); expect(mockEssentials).toHaveBeenCalledTimes(3);
    await again((state) => fronts.forEach((f) => f(state)));
    await isLocal();
    expect(mockEssentials).toHaveBeenCalledTimes(4);
  });
  it('a page that was left asks no more', async () => {
    failing(100);
    await open('Weak G'); await screen.unmount();
    await wait(10 * 60_000);
    expect(mockEssentials).toHaveBeenCalledTimes(3);
  });
  it('that there is nothing for a country is an answer: it is asked once', async () => {
    await open('Nowhere');
    await wait(30 * 60_000);
    await isAnywhere();
    expect(mockEssentials).toHaveBeenCalledTimes(1);
  });
});

describe('while somebody chooses a number', () => {
  /** An alert that is on its way when the numbers are opened, and its answer. */
  async function alertUnderWay() {
    let answer!: (r: unknown) => void;
    mockServer.feelUnsafe!.mockImplementation(() => new Promise((yes) => { answer = yes; }));
    await open('Vietnam');
    await fireEvent.press(screen.getByText('I feel unsafe')); await choose('Notify safety team');
    await fireEvent.press(screen.getByTestId('emergency-call')); await settle();
    expect(alerts().at(-1)![0]).toBe('Emergency Services (Vietnam)');
    const before = alerts().length;
    await act(async () => { answer({ ok: true, data: { ok: true } }); await jest.advanceTimersByTimeAsync(0); });
    expect(alerts()).toHaveLength(before); // the news waits
    return () => alerts().slice(before).map(([title]) => title);
  }
  it.each([
    ['a number is dialled', async () => { await choose('Call 113 — police'); await act(async () => { await jest.advanceTimersByTimeAsync(1_000); }); }, ['tel:113']],
    ['the choice is cancelled', () => choose('Cancel'), []],
    ['it is closed by a tap beside it', async () => { await act(async () => { alerts().at(-1)![3]!.onDismiss!(); await jest.advanceTimersByTimeAsync(0); }); }, []],
    ['a minute has passed', async () => { await act(async () => { await jest.advanceTimersByTimeAsync(60_000); }); }, []],
  ] as const)('the news of the alert waits until %s, and is not lost', async (_when, end, calls) => {
    const news = await alertUnderWay();
    await end();
    expect(news()[0]).toBe('Safety team notified');
    expect(dialled()).toEqual(calls);
  });
  it.each([['Vietnam', async () => { await sos(); await choose('Call 113 — police'); }], ['United States', () => phrase('emergency')]] as const)('in %s it waits until the person is back from the call, because Android loses a dialog that is opened meanwhile', async (country, call) => {
    let answer!: (r: unknown) => void;
    mockServer.feelUnsafe!.mockImplementation(() => new Promise((yes) => { answer = yes; }));
    const was = AppState.currentState, fronts: Array<(s: string) => void> = [];
    const now = (state: unknown) => { Object.defineProperty(AppState, 'currentState', { value: state, configurable: true, writable: true }); };
    await open(country);
    await fireEvent.press(screen.getByText('I feel unsafe')); await choose('Notify safety team');
    await call();
    const said = () => alerts().map(([title]) => title);
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, fn: (s: string) => void) => { fronts.push(fn); return { remove: () => {} }; }) as never);
    now('background');
    await act(async () => { answer({ ok: true, data: { ok: true } }); await jest.advanceTimersByTimeAsync(10 * 60_000); });
    expect(said()).not.toContain('Safety team notified');
    now('active');
    await act(async () => { fronts.forEach((f) => f('active')); });
    expect(said().filter((title) => title === 'Safety team notified')).toHaveLength(1);
    now(was);
  });
  it('a second press opens it again, and the end of the first one lets nothing through', async () => {
    const news = await alertUnderWay(), first = alerts().at(-1)!;
    await sos();
    await act(async () => { first[3]!.onDismiss!(); });
    expect(news()).toEqual(['Emergency Services (Vietnam)']);
    await choose('Cancel');
    expect(news()[1]).toBe('Safety team notified');
  });
  it.each([
    ['in the session', async () => { await open('Vietnam'); await sos(); }, () => screen.getByText('I feel unsafe'), 'Are you feeling unsafe?'],
    ['in Safety Tools', async () => { await tools(booking('Vietnam')); await fireEvent.press(screen.getByLabelText('Emergency button')); await choose(CALL); }, () => screen.getByLabelText('Emergency button'), '🆘 Emergency'],
  ] as const)('a press on the emergency button %s never waits, should the phone have lost the choice', async (_where, numbers, button, title) => {
    await numbers();
    expect(alerts().at(-1)![0]).toBe('Emergency Services (Vietnam)');
    await fireEvent.press(button());
    expect(alerts().at(-1)![0]).toBe(title);
    await choose('Notify safety team');
    expect(alerts().map(([said]) => said)).toContain('Safety team notified');
  });
  it('another account is told nothing of it', async () => {
    const news = await alertUnderWay();
    await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
    await choose('Cancel');
    expect(news()).toEqual([]);
  });
});

it('a device that cannot call shows the number', async () => {
  (Linking.openURL as jest.Mock).mockRejectedValue(new Error('no app'));
  await open('Vietnam');
  await sos(); await choose('Call 113 — police');
  expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Emergency Services', '113']);
});

describe('on Android, whose dialog has room for three buttons', () => {
  beforeEach(() => { Platform.OS = 'android'; });
  it('all three numbers are there, the police where the main button is, and a tap beside the dialog closes it', async () => {
    await open('Vietnam');
    await sos();
    expect(texts()).toEqual([...VIETNAM].reverse());
    expect(alerts()[0]![3]).toMatchObject({ cancelable: true, first: true }); // `first`: in a browser too it comes before what waits
  });
  it('two numbers leave room for Cancel', async () => {
    await open('Japan');
    await sos();
    expect(texts()).toEqual(['Cancel', 'Call 119 — ambulance, fire', 'Call 110 — police']);
  });
});

/** Opens the private prompt of the emergency phrase and chooses there. */
async function phrase(id: string) {
  mockServer.triggerEmergencyPhrase!.mockResolvedValue({ ok: true, data: { prompt: 'Are you okay?', options: [{ id, label: id }] } });
  await fireEvent.press(screen.getByTestId('active-emergency-phrase')); await settle();
  await fireEvent.press(screen.getByTestId(`phrase-option-${id}`)); await settle();
}
const refused = (error: string) => ({ ok: false, error });

describe('every other button of a session', () => {
  it('the emergency choice of the phrase dials at once where one number reaches everything, and asks which where not', async () => {
    await open('United States');
    await phrase('emergency');
    expect(alerts()).toEqual([]);
    expect(dialled()).toEqual(['tel:911']);
    await screen.unmount();
    await open('Vietnam');
    await phrase('emergency');
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
  });

  it.each([
    ['the phrase itself is refused', async () => { mockServer.triggerEmergencyPhrase!.mockResolvedValue(refused('unauthenticated')); await fireEvent.press(screen.getByTestId('active-emergency-phrase')); await settle(); }],
    ['the session cannot be ended', async () => { mockServer.endBookingEarly!.mockResolvedValue(refused('db_error')); await phrase('end_booking'); }],
    ['support cannot be reached', async () => { mockServer.reportBooking!.mockResolvedValue(refused('db_error')); await phrase('contact_support'); }],
  ])('%s', async (_when, cause) => {
    await open('Vietnam');
    await cause();
    expect(texts()).toContain(CALL);
    await choose(CALL);
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
    await choose('Call 113 — police');
    expect(dialled()).toEqual(['tel:113']);
  });

  it('the session ended without its report: calls, and leaves the session', async () => {
    mockServer.endBookingEarly!.mockResolvedValue(refused('report_not_stored'));
    await open('United States');
    await phrase('end_booking');
    await choose(CALL);
    expect(dialled()).toEqual(['tel:911']);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });
});

describe('Safety Tools of the Buddy', () => {
  const emergency = () => fireEvent.press(screen.getByLabelText('Emergency button'));
  it('the emergency button and what is said of the alert offer the local numbers', async () => {
    await tools(booking('Vietnam'));
    await emergency(); await choose(CALL);
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
    await emergency(); await choose('Notify safety team');
    expect(alerts().at(-1)![0]).toBe('Safety team notified');
    await choose(CALL);
    await choose('Call 114 — fire');
    expect(dialled()).toEqual(['tel:114']);
  });

  it('a Buddy who has met nobody yet has them too', async () => {
    await tools(booking('Vietnam', { status: 'confirmed', startedAt: null, bookingDate: '2026-10-20' }));
    await emergency(); await choose(CALL);
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
  });

  it('a meeting of later says nothing against the session of now', async () => {
    await open('United States');
    await screen.unmount();
    await tools(booking('Vietnam', { id: 'bk-2', status: 'confirmed', startedAt: null, bookingDate: '2026-10-20' }));
    await emergency(); await choose(CALL);
    expect(dialled()).toEqual(['tel:911']);
  });
});

describe('a screen that knows no booking (Rent a Buddy could not be read or is off)', () => {
  const panel = async () => { await screen.unmount(); await render(<SafetyAlertPanel />); };
  const call = async () => { await fireEvent.press(screen.getByTestId('emergency-call')); await settle(); };
  it('still knows the country of the session that was on screen', async () => {
    await open('Vietnam'); await panel(); await call();
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
  });
  it('and still when the login ended, because the same person holds the phone', async () => {
    await open('Vietnam'); await panel();
    await act(async () => { setDiscoveryViewerFromSession(null); });
    await call();
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
  });
  it('but not for another account', async () => {
    await open('Vietnam'); await panel();
    await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
    await call();
    expect(dialled()).toEqual(['tel:112']);
  });
  it('also not when the login had ended a while before, with the session on screen', async () => {
    await open('Vietnam');
    await act(async () => { setDiscoveryViewerFromSession(null); await jest.advanceTimersByTimeAsync(61_000); });
    await sos();
    expect(texts()).toEqual(['Cancel', ...VIETNAM]); // the same person
    await choose('Cancel');
    await panel();
    await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
    await call();
    expect(dialled()).toEqual(['tel:112']);
  });
  it.each([[23, []], [25, ['tel:112']]])('is remembered for a day, because the next session may be in another country (%i hours later)', async (hours, calls) => {
    await open('Vietnam'); await panel();
    jest.setSystemTime(NOW.getTime() + hours * 3_600_000);
    await call();
    expect(dialled()).toEqual(calls);
  });
});

describe('a page above the session is about a booking in another country', () => {
  const back = async (page: number) => { await act(async () => { mockFocus[page]!(); }); };
  it('back in the session its own country counts again', async () => {
    await open('Vietnam');
    const session = mockFocus.length - 1;
    await open('Malaysia');
    await phrase('emergency');
    expect(dialled()).toEqual(['tel:999']);
    await back(session);
    await sos();
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
  });
  it('Safety Tools with a session of yesterday say nothing against the one of now', async () => {
    await open('Vietnam'); await screen.unmount();
    await tools(booking('United States', { id: 'bk-2', status: 'completed', startedAt: '2026-10-09T18:00:00.000Z', completedAt: '2026-10-09T22:00:00.000Z', bookingDate: '2026-10-09' }));
    await fireEvent.press(screen.getByLabelText('Emergency button')); await choose(CALL);
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
  });
  it('an answer that comes after Safety Tools were left changes nothing', async () => {
    let answer!: (r: unknown) => void;
    mockServer.getMyRequests!.mockImplementation(() => new Promise((yes) => { answer = yes; }));
    await render(<SafetyTools />); await settle(); await screen.unmount();
    await open('Vietnam');
    await act(async () => { answer({ ok: true, data: { requests: [booking('United States', { id: 'bk-2' })] } }); await jest.advanceTimersByTimeAsync(0); });
    await sos();
    expect(texts()).toEqual(['Cancel', ...VIETNAM]);
  });
});

it('the next session is in another country: a late answer about the first changes nothing', async () => {
  let late!: (e: unknown) => void;
  mockEssentials.mockImplementation((country: string) => (country === 'Late' ? new Promise((yes) => { late = yes; }) : Promise.resolve({ code: 'US', emergency: NUMBERS[country], disclaimer: NOTE })));
  await open('Late'); await screen.unmount();
  await open('United States');
  await act(async () => { late({ code: 'VN', emergency: NUMBERS.Vietnam, disclaimer: NOTE }); });
  await phrase('emergency');
  expect(dialled()).toEqual(['tel:911']);
});

it('the next session does not say its country: the numbers of the one before are not dialled there', async () => {
  await open('Vietnam'); await screen.unmount();
  await open(null);
  await phrase('emergency');
  expect(dialled()).toEqual(['tel:112']);
});

it('no screen dials a number that is written into the code', () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    (e.isDirectory() ? (['__tests__', 'node_modules'].includes(e.name) ? [] : files(join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
  const root = join(__dirname, '../../..'), all = [...files(join(root, 'app')), ...files(join(root, 'src'))];
  expect(all.length).toBeGreaterThan(500);
  expect(all.filter((f) => /openURL\(\s*['"`]tel:\+?\d/.test(readFileSync(f, 'utf8')))).toEqual([]);
});
