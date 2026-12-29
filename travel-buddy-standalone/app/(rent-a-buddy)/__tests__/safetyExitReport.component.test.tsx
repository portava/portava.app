/**
 * The safety exit when the session ends but the person's report is not stored.
 *
 * The server answers 500 `report_not_stored`, or 409 with `reportStored: false` when the session was over before.
 * The app tries once more by itself. If that fails too, the person reads that the session IS over and the report is
 * missing, and can send it again; never "Could not end". With the report stored, a 409 is a success.
 *
 * The service is the real one; only `fetch` is replaced.
 *
 * Run: pnpm --dir travel-buddy-standalone test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, render, fireEvent, screen } from '@testing-library/react-native';

const mockReplace = jest.fn();
let mockBookingId: string | undefined = 'bk-1';
// NOTE: intentional stub — only replace/push/back and the booking id param are read.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: (...a: unknown[]) => mockReplace(...a), canGoBack: () => true },
  useLocalSearchParams: () => ({ bookingId: mockBookingId }), useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'),
  useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }),
}));
jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'),
  getActiveSession: jest.fn().mockResolvedValue({ session: null }),
}));
jest.mock('../../../src/services/adminApi.ts', () => ({
  ...jest.requireActual('../../../src/services/adminApi.ts'),
  freshToken: async () => 'synthetic',
}));

const mockCurrent = jest.fn(() => true);
jest.mock('../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({isCurrent: mockCurrent}),
}));
import { feelUnsafe, triggerEmergencyPhrase, endBookingEarly } from '../../../src/services/rentABuddy';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope';
import RentABuddyActive from '../active';
import BuddySafetyTools from '../buddy-dashboard/safety';

const BOOKING = {
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2026-10-10', startTime: '10:00', durationH: 2,
  groupSize: 1, city: 'Testville', category: 'city', notes: null, totalUsd: 60, status: 'in_progress', cancelledAt: null, confirmedAt: null,
  completedAt: null, startedAt: '2026-10-10T10:00:00.000Z', travelerName: 'Tess', createdAt: '', updatedAt: '', routePlan: [], telegraphThreadId: null,
  viewerIsTraveler: true, safeReturnCheckIn: false,
};
type Answer = [number, object];
const LOST: Answer = [500, { error: 'report_not_stored', status: 'completed' }];
const STORED: Answer = [200, { ok: true, status: 'completed' }];
let exits: Answer[];
let reasons: string[];
const originalFetch = global.fetch;
const alerts = () => (Alert.alert as jest.Mock).mock.calls as Array<[string, string, Array<{ text: string; onPress?: () => void }>]>;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(BOOKING.startedAt).getTime() + 3_600_000 }); // the session is running
  mockReplace.mockReset(); mockBookingId = 'bk-1';
  mockCurrent.mockReturnValue(true);
  exits = []; reasons = [];
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = (async (url: string, init?: RequestInit) => {
    let [status, body]: Answer = [200, { booking: BOOKING, requests: [BOOKING], prompt: 'Are you okay?', options: [{ id: 'end_booking', label: 'End the session' }] }];
    if (url.endsWith('/safety/end-early')) { reasons.push(JSON.parse(String(init!.body)).reason); [status, body] = exits.shift()!; }
    return { ok: status < 300, status, json: async () => body };
  }) as any;
});
afterEach(() => { global.fetch = originalFetch; jest.useRealTimers(); jest.restoreAllMocks(); });
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

it.each<[string, Answer[], object]>([
  ['stored at once', [STORED], { ok: true }],
  ['stored by the second try', [LOST, STORED], { ok: true }],
  ['stored, the session was over before', [[409, { error: 'invalid_transition', reportStored: true }]], { ok: true }],
  ['stored by the second try, the session was over before', [[409, { error: 'invalid_transition', reportStored: false }], [409, { error: 'invalid_transition', reportStored: true }]], { ok: true }],
  ['not stored twice', [LOST, LOST], { ok: false, error: 'report_not_stored' }],
  ['not stored twice, the session was over before', [[409, { error: 'invalid_transition', reportStored: false }], [409, { error: 'invalid_transition', reportStored: false }]], { ok: false, error: 'report_not_stored' }],
  ['any other refusal is not repeated', [[409, { error: 'invalid_transition' }]], { ok: false, error: 'invalid_transition' }],
])('the report is %s', async (_name, answers, expected) => {
  exits = [...answers];
  const result = endBookingEarly('bk-1', 'he followed me');
  await pass(1500);
  expect(await result).toMatchObject(expected);
  expect(reasons).toEqual(answers.map(() => 'he followed me'));
});

it('the traveller reads that the session is over and can send the report again', async () => {
  exits = [LOST, LOST, STORED];
  await render(<RentABuddyActive />);
  await pass(0);
  await act(async () => { fireEvent.press(screen.getByTestId('active-emergency-phrase')); await jest.advanceTimersByTimeAsync(0); });
  await act(async () => { fireEvent.press(screen.getByTestId('phrase-option-end_booking')); await jest.advanceTimersByTimeAsync(1500); });
  const [title, text, buttons] = alerts().at(-1)!;
  expect(title).toBe('Session ended, report not sent');
  expect(text).toMatch(/has not reached our safety team/);
  expect(mockReplace).not.toHaveBeenCalled();
  await act(async () => { buttons.find((b) => b.text === 'Send it again')!.onPress!(); await jest.advanceTimersByTimeAsync(0); });
  expect(alerts().at(-1)![0]).toBe('Session ended');
  expect(reasons).toEqual(Array(3).fill('emergency_phrase'));
  expect(mockReplace).toHaveBeenCalledTimes(1);
});

const UNCLEAR: Answer = [503, { error: 'degraded_unavailable' }];
it('a report whose second try has no clear answer: both pages say that the session is over', async () => {
  exits = [LOST, UNCLEAR];
  await render(<RentABuddyActive />);
  await pass(0);
  await act(async () => { fireEvent.press(screen.getByTestId('active-emergency-phrase')); await jest.advanceTimersByTimeAsync(0); });
  await act(async () => { fireEvent.press(screen.getByTestId('phrase-option-end_booking')); await jest.advanceTimersByTimeAsync(1500); });
  expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Session ended, report unconfirmed', expect.stringMatching(/session is over\. We could not confirm whether/)]);
  expect(alerts().at(-1)![2].map((b) => b.text)).toEqual(['Not now', 'Call emergency services', 'Send it again']);
  await screen.unmount();

  exits = [LOST, UNCLEAR];
  await render(<BuddySafetyTools />);
  await pass(0);
  await fireEvent.press(screen.getByLabelText('End booking early'));
  await fireEvent.press(screen.getByText('I feel unsafe'));
  await act(async () => { fireEvent.press(screen.getByText('End booking now')); await jest.advanceTimersByTimeAsync(1500); });
  expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Booking ended, report unconfirmed', expect.stringMatching(/session is over\. We could not confirm whether/)]);
  expect(alerts().at(-1)![2].map((b) => b.text)).toEqual(['Not now', 'Send it again']);
});

it('the Buddy reads the same, and the second try carries the same words', async () => {
  exits = [LOST, LOST, STORED];
  await render(<BuddySafetyTools />);
  await pass(0);
  await fireEvent.press(screen.getByLabelText('End booking early'));
  await fireEvent.press(screen.getByText('I feel unsafe'));
  await fireEvent.changeText(screen.getAllByPlaceholderText(/Add any additional details/).at(-1)!, 'he followed me');
  await act(async () => { fireEvent.press(screen.getByText('End booking now')); await jest.advanceTimersByTimeAsync(1500); });
  const [title, , buttons] = alerts().at(-1)!;
  expect(title).toBe('Booking ended, report not sent');
  await act(async () => { buttons.find((b) => b.text === 'Send it again')!.onPress!(); await jest.advanceTimersByTimeAsync(0); });
  expect(alerts().at(-1)![0]).toBe('Booking ended early');
  expect(new Set(reasons).size).toBe(1);
  expect(reasons[2]).toMatch(/he followed me$/);
});

it('what the Buddy stopped writing is not in the form the next time', async () => {
  await render(<BuddySafetyTools />);
  await pass(0);
  const details = () => screen.getByLabelText('Additional details (optional)');
  await fireEvent.press(screen.getByLabelText('End booking early'));
  await fireEvent.press(screen.getByText('I feel unsafe'));
  await fireEvent.changeText(details(), 'he followed me');
  await fireEvent.press(screen.getByLabelText('Close'));
  expect(alerts().map(([title]) => title)).toEqual(['Stop writing?']);
  await act(async () => { alerts()[0]![2].find((b) => b.text === 'Stop')!.onPress!(); });
  await fireEvent.press(screen.getByLabelText('End booking early'));
  expect(details().props.value).toBe('');
  await act(async () => { fireEvent.press(screen.getByText('End booking now')); await jest.advanceTimersByTimeAsync(0); }); // no reason is chosen any more
  expect(reasons).toEqual([]);
});

it('a report that was sent is not in the next one, and one that was refused stays to be sent again', async () => {
  const answered = global.fetch;
  let refused = true;
  global.fetch = (async (url: string, init?: RequestInit) => (refused && String(url).endsWith('/report')
    ? { ok: false, status: 429, json: async () => ({ error: 'rate_limited' }) } : answered(url as never, init))) as never;
  await render(<BuddySafetyTools />);
  await pass(0);
  const details = () => screen.getByLabelText('Additional details (optional)');
  const send = () => act(async () => { fireEvent.press(screen.getByText('Submit report')); await jest.advanceTimersByTimeAsync(1500); });
  await fireEvent.press(screen.getByLabelText('Report traveller'));
  await fireEvent.press(screen.getAllByRole('radio')[0]!);
  await fireEvent.changeText(details(), 'He shouted at me');
  await send();
  expect(alerts().map(([title]) => title)).not.toContain('Report submitted');
  await fireEvent.press(screen.getByLabelText('Report traveller'));
  expect(details().props.value).toBe('He shouted at me');
  refused = false;
  await send();
  expect(alerts().at(-1)![0]).toBe('Report submitted');
  await fireEvent.press(screen.getByLabelText('Report traveller'));
  expect(details().props.value).toBe('');
});

const unchecked: Answer = [503, { error:'degraded_unavailable', reason:'sign_in_unchecked', retryable:true }];

it.each([
  ['alert', () => feelUnsafe('bk-1')],
  ['phrase', () => triggerEmergencyPhrase('bk-1')],
  ['exit', () => endBookingEarly('bk-1', 'unsafe_behavior')],
] as const)('retries the %s once with the same request only after a pre-action sign-in failure', async (_, send) => {
  const sendMock = jest.fn().mockResolvedValue({ok:false, status:503, json:async () => unchecked[1]});
  global.fetch = sendMock;
  const pending = send();
  await pass(2000);
  expect(await pending).toMatchObject({ok:false});
  expect(sendMock).toHaveBeenCalledTimes(2);
  expect(sendMock.mock.calls[0]).toEqual(sendMock.mock.calls[1]);
});

it('recovers when the second sign-in succeeds', async () => {
  exits = [unchecked, STORED];
  const pending = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(500);
  expect(await pending).toMatchObject({ok:true});
  expect(reasons).toHaveLength(2);
});

it('does not repeat an ambiguous 503', async () => {
  exits = [[503, {error:'degraded_unavailable', retryable:true}], STORED];
  const pending = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(2000);
  expect(await pending).toMatchObject({ok:false});
  expect(reasons).toHaveLength(1);
});

it('cancels the retry after sign-out', async () => {
  exits = [unchecked, STORED];
  const pending = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(100);
  mockCurrent.mockReturnValue(false);
  await pass(500);
  expect(await pending).toMatchObject({ok:false});
  expect(reasons).toHaveLength(1);
});

it('keeps a confirmed exit when the report retry has no clear answer', async () => {
  exits = [LOST, [503, {error:'degraded_unavailable'}]];
  const result = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(1500);
  expect(await result).toEqual({ok:false, error:'exit_report_unconfirmed'});
  expect(reasons).toHaveLength(2);
});

it('sends nothing when the login changed before the request could go out', async () => {
  const [sent, answered] = [jest.fn(), global.fetch];
  global.fetch = ((...a: Parameters<typeof fetch>) => { sent(a[0]); return answered(...a); }) as never;
  for (const send of [() => feelUnsafe('bk-1'), () => triggerEmergencyPhrase('bk-1'), () => endBookingEarly('bk-1', 'unsafe_behavior')]) {
    mockCurrent.mockReturnValue(true);
    const result = send();
    mockCurrent.mockReturnValue(false); // the token is still being fetched
    await pass(2000);
    expect(await result).toMatchObject({ ok: false, error: 'unauthenticated' });
  }
  expect(sent).not.toHaveBeenCalled();
});

it('the end of a session is answered for after fifteen seconds, half the time of another change, and is not said to have failed', async () => {
  global.fetch = (() => new Promise(() => {})) as never;
  const settled = jest.fn();
  void endBookingEarly('bk-1', 'unsafe_behavior').then(settled);
  await pass(14_900);
  expect(settled).not.toHaveBeenCalled();
  await pass(100);
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: 'no_answer' }));
});

it('does not send a report from a replacement account', async () => {
  exits = [LOST, STORED];
  const result = endBookingEarly('bk-1', 'unsafe_behavior');
  await pass(100);
  mockCurrent.mockReturnValue(false);
  await pass(1500);
  expect(await result).toMatchObject({ok:false, error:'report_not_stored'});
  expect(reasons).toHaveLength(1);
});

it('the alert to the safety team is answered for within ten seconds, and does not wait for the end of the session', async () => {
  const answered = global.fetch;
  const asked: string[] = [];
  global.fetch = ((url: string, init?: RequestInit) => { if (init?.method === 'POST') { asked.push(url); return new Promise(() => {}); } return answered(url, init); }) as never;
  await render(<RentABuddyActive />);
  await pass(1);
  await fireEvent.press(screen.getByText(/unsafe/i));
  await act(async () => { alerts().at(-1)![2].find((b) => /safety team/i.test(b.text))!.onPress!(); });
  await pass(9_000);
  const before = alerts().length;
  await pass(1_000);
  expect(alerts().length).toBe(before + 1);
  expect(alerts().at(-1)!.slice(0, 2).join(': ')).toMatch(/call local emergency services now/i);
  expect(asked.filter((u) => u.endsWith('/safety/alert'))).toHaveLength(1);
});

describe('the emergency phrase and "I feel unsafe" of the traveller', () => {
  /** Presses one of them; `answer` is what the server says to it. */
  const start = async (what: 'phrase' | 'unsafe', answer: () => Promise<unknown>) => {
    const answered = global.fetch;
    global.fetch = ((url: string, init?: RequestInit) => (/emergency-phrase$|safety\/alert$/.test(url) ? answer() : answered(url, init))) as never;
    exits = [STORED];
    await render(<RentABuddyActive />);
    await pass(1);
    if (what === 'phrase') await act(async () => { fireEvent.press(screen.getByTestId('active-emergency-phrase')); await jest.advanceTimersByTimeAsync(0); });
    else {
      await fireEvent.press(screen.getByText(/unsafe/i));
      await act(async () => { alerts().at(-1)![2].find((b) => /safety team/i.test(b.text))!.onPress!(); });
    }
    await pass(1);
  };
  const reply = (status: number, body: object) => ({ ok: status < 300, status, json: async () => body });
  beforeEach(() => setDiscoveryViewerFromSession('me'));
  afterEach(() => setDiscoveryViewerFromSession(null));

  it.each([
    ['met an error of the server', 500, 'db_error', 'Safety check may not be recorded', /may or may not have been recorded.*emergency services/],
    ['was refused', 403, 'forbidden', 'Safety check not recorded', /emergency services/],
  ])('a phrase that %s: what is known is said, with the call', async (_, status, error, title, text) => {
    await start('phrase', async () => reply(status, { error }));
    expect(alerts().at(-1)!.slice(0, 2)).toEqual([title, expect.stringMatching(text)]);
    expect(alerts().at(-1)![2].map((b) => b.text)).toContain('Call emergency services');
  });

  it.each([['phrase', 200], ['phrase', 401], ['unsafe', 200], ['unsafe', 401]] as const)('%s, %i after the login changed: another account is told nothing, a person who is signed out how to get help', async (what, status) => {
    for (const next of ['somebody-else', null]) {
      setDiscoveryViewerFromSession('me');
      let yes!: (r: unknown) => void;
      await start(what, () => new Promise((done) => { yes = done; }));
      const told = alerts().length;
      await act(async () => { setDiscoveryViewerFromSession(next); });
      await act(async () => { yes(reply(status, status === 200 ? { ok: true, prompt: 'Are you okay?', options: [] } : { error: 'unauthenticated' })); });
      await pass(1);
      expect(screen.queryByText('Are you okay?')).toBeNull();
      expect(alerts().slice(told).map((a) => a.slice(0, 2))).toEqual(next ? [] : [['You are signed out', 'If you are in danger, call local emergency services now.']]);
      if (!next) expect(alerts().at(-1)![2].map((b) => b.text)).toContain('Call emergency services');
      await screen.unmount();
    }
  });

  it.each([['end_booking', 200], ['end_booking', 409], ['end_booking', 500], ['contact_support', 200], ['contact_support', 500]] as const)('the choice %s, answered with %i after the login changed: another account reads nothing of it and stays where it is', async (option, status) => {
    const server = global.fetch;
    for (const next of ['somebody-else', null]) {
      global.fetch = server;
      setDiscoveryViewerFromSession('me');
      await start('phrase', async () => reply(200, { prompt: 'Are you okay?', options: [{ id: option, label: 'Choose' }] }));
      let done!: (r: unknown) => void;
      global.fetch = (() => new Promise((resolve) => { done = resolve; })) as never;
      await act(async () => { fireEvent.press(screen.getByTestId(`phrase-option-${option}`)); await jest.advanceTimersByTimeAsync(1); });
      const told = alerts().length;
      await act(async () => { setDiscoveryViewerFromSession(next); });
      await act(async () => { done(reply(status, status === 200 ? { ok: true } : { error: status === 409 ? 'invalid_transition' : 'db_error' })); });
      await pass(1);
      expect(alerts().slice(told).map((a) => a[0])).toEqual(next ? [] : ['You are signed out']);
      expect(mockReplace).not.toHaveBeenCalled();
      await screen.unmount();
    }
  });

  it.each([['did not answer', () => Promise.reject(new Error('offline')), 'No reply yet', /may or may not have arrived/], ['refused', async () => reply(500, { error: 'db_error' }), 'Could not reach support', /^Please call/]] as const)('contact support: the server %s', async (_, answer, title, text) => {
    await start('phrase', async () => reply(200, { prompt: 'Are you okay?', options: [{ id: 'contact_support', label: 'Contact support' }] }));
    global.fetch = (() => answer()) as never;
    await act(async () => { fireEvent.press(screen.getByTestId('phrase-option-contact_support')); await jest.advanceTimersByTimeAsync(1); });
    expect(alerts().at(-1)!.slice(0, 2)).toEqual([title, expect.stringMatching(text)]);
    expect(alerts().at(-1)![2].map((b) => b.text)).toContain('Call emergency services');
  });

  it.each([[201, true], [500, false]])('Safe Return from the phrase is shown as on only when it was stored (%i)', async (status, on) => {
    await start('phrase', async () => reply(200, { prompt: 'Are you okay?', options: [{ id: 'safe_return', label: 'Start Safe Return' }] }));
    global.fetch = (async (_url: string, init?: RequestInit) => (/POST|PUT/.test(init?.method ?? '') ? reply(status, status === 201 ? { checkin: { id: 'c1' } } : { error: 'db_error' }) : reply(200, { booking: BOOKING }))) as never; // the page is read again after an error
    await act(async () => { fireEvent.press(screen.getByTestId('phrase-option-safe_return')); await jest.advanceTimersByTimeAsync(1); });
    expect(screen.getAllByRole('switch')[0]!.props.value).toBe(on);
  });
});

describe('an answer that comes after the login changed', () => {
  const reply = (status: number, body: object) => ({ ok: status < 300, status, json: async () => body });
  beforeEach(() => setDiscoveryViewerFromSession('me'));
  afterEach(() => setDiscoveryViewerFromSession(null));
  const press = (find: () => Parameters<typeof fireEvent.press>[0]) => async () => { await act(async () => { void fireEvent.press(find()); }); };
  /** Presses what a dialog offers. */
  const choose = (label: string) => act(async () => { void alerts().at(-1)![2].find((b) => b.text === label)!.onPress!(); });

  it.each<[string, () => Promise<unknown>, string]>([
    ['"I\'ve arrived"', press(() => screen.getByTestId('active-checkin-arrival')), 'Check-in recorded'],
    ['"All good"', press(() => screen.getByTestId('active-checkin-ok')), 'Check-in recorded'],
    ['the Safe Return switch', () => act(async () => { void fireEvent(screen.getByRole('switch'), 'valueChange', true); }), ''],
    ['"Report an issue"', async () => { await press(() => screen.getByText('Report an issue'))(); await choose('Report'); }, 'Report submitted'],
    ['"Add time"', async () => { await press(() => screen.getByText('Add time'))(); await press(() => screen.getByText('Add 1h'))(); }, ''],
    ['"End session"', async () => { await press(() => screen.getByText('End session'))(); await press(() => screen.getAllByText('End session').at(-1)!)(); }, ''],
  ])('%s: another account reads nothing of it, a person who is signed out how to get help', async (_what, start, said) => {
    const server = global.fetch;
    for (const next of ['me', 'somebody-else', null]) {
      for (const status of [200, 403, 500]) {
        global.fetch = server;
        mockReplace.mockClear();
        setDiscoveryViewerFromSession('me');
        await render(<RentABuddyActive />);
        await pass(1);
        const answers: Array<(r: unknown) => void> = [];
        global.fetch = ((url: string, init?: RequestInit) => (['POST', 'PUT'].includes(init?.method ?? '') ? new Promise((resolve) => { answers.push(resolve); }) : (server as any)(url, init))) as never;
        await start();
        await pass(1);
        expect(answers).toHaveLength(1);
        const told = alerts().length;
        await act(async () => { setDiscoveryViewerFromSession(next); });
        await act(async () => { answers[0]!(reply(status, status === 200 ? { ok: true, booking: BOOKING } : { error: status === 403 ? 'forbidden' : 'db_error' })); });
        await pass(1);
        const now = alerts().slice(told).map((a) => a[0]);
        if (next === 'me') expect([status, now]).toEqual([status, status === 200 ? (said ? [said] : []) : [expect.any(String)]]);
        else {
          expect([status, now]).toEqual([status, next ? [] : ['You are signed out']]);
          expect(mockReplace).not.toHaveBeenCalled();
        }
        await screen.unmount();
      }
    }
  });
});

it('"End session" got no reply, and the login changes while the booking is read again: another account reads nothing of it and stays where it is', async () => {
  setDiscoveryViewerFromSession('me');
  await render(<RentABuddyActive />);
  await pass(1);
  let read: ((r: unknown) => void) | undefined;
  global.fetch = ((_url: string, init?: RequestInit) => (init?.method === 'POST' ? Promise.reject(new Error('offline')) : new Promise((resolve) => { read = resolve; }))) as never;
  await fireEvent.press(screen.getByText('End session'));
  await act(async () => { void fireEvent.press(screen.getAllByText('End session').at(-1)!); });
  await pass(1);
  expect(read).toBeDefined();
  const told = alerts().length;
  await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
  await act(async () => { read!({ ok: true, status: 200, json: async () => ({ booking: { ...BOOKING, status: 'completed' } }) }); });
  await pass(1);
  expect(alerts().slice(told)).toEqual([]);
  expect(mockReplace).not.toHaveBeenCalled();
  setDiscoveryViewerFromSession(null);
});

describe('the alert of the traveller, whatever the screen shows', () => {
  const reply = (status: number, body: object) => ({ ok: status < 300, status, json: async () => body });
  let posts: Array<[string, any]>;
  /** `booking`: the answer to the read of the session. `posted`: the answers to everything that is sent. */
  const start = async (booking: () => Promise<unknown>, posted: (path: string) => unknown = () => reply(200, { ok: true })) => {
    posts = [];
    global.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return booking();
      const path = url.replace(/^.*\/rent-a-buddy/, '');
      posts.push([path, init.body ? JSON.parse(String(init.body)) : null]);
      return posted(path);
    }) as never;
    await render(<RentABuddyActive />);
    await pass(1);
  };
  const press = async () => {
    await fireEvent.press(screen.getByText('I feel unsafe'));
    const asked = alerts().at(-1)!;
    await act(async () => { asked[2].find((b) => b.text === 'Notify safety team')!.onPress!(); });
    await pass(1);
    return asked;
  };
  const CAREFUL = /We cannot say when they will read it\. If you are in danger, call local emergency services now\./;
  beforeEach(() => setDiscoveryViewerFromSession('me'));
  afterEach(async () => { await screen.unmount(); setDiscoveryViewerFromSession(null); });

  it.each<[string, () => Promise<unknown>]>([
    ['is loading', () => new Promise(() => {})],
    ['is refused', async () => reply(403, { error: 'forbidden' })],
    ['could not be loaded', async () => reply(500, { error: 'db_error' })],
    ['is switched off', async () => reply(503, { error: 'feature_disabled', gate: 'rent_buddy_enabled' })],
  ])('the session %s: the alert and the call are there', async (_, booking) => {
    await start(booking);
    expect(screen.getByTestId('emergency-call')).toBeTruthy();
    const asked = await press();
    expect(asked[1]).toMatch(CAREFUL);
    expect(posts[0]).toEqual(['/safety/alert', expect.objectContaining({ bookingId: 'bk-1', guessed: false })]);
    expect(alerts().some((a) => a[0] === 'Safety team notified' && CAREFUL.test(a[1]))).toBe(true);
  });

  it('opened without a booking: the alert goes out without one, and nothing is ended', async () => {
    mockBookingId = undefined;
    await start(async () => reply(200, { booking: BOOKING }), () => reply(200, { ok: true, about: { bookingId: null, certain: false, others: [] } }));
    await press();
    expect(posts).toEqual([['/safety/alert', expect.objectContaining({ bookingId: null })]]);
    expect(alerts().at(-1)![1]).toMatch(/It names you, but no booking, because we found no session\./);
  });

  const NAMES = { bookingId: 'bk-1', kind: 'running', status: 'in_progress', date: '2026-10-10', startTime: '10:00:00', endedAt: null, person: 'Bo', certain: true, others: [] };
  it('the text is what the server answered, and another plausible booking can be chosen from the answer alone', async () => {
    const other = (id: string, person: string) => ({ ...NAMES, bookingId: id, person, kind: 'near', status: 'scheduled', startTime: '13:00:00' });
    await start(async () => reply(500, {}), () => reply(200, { ok: true, about: posts.length === 1 ? { ...NAMES, certain: false, others: [other('bk-2', 'Eve'), other('bk-3', 'Flo')] } : { ...other('bk-3', 'Flo'), certain: true, others: [] } }));
    await press();
    expect(alerts().at(-1)![1]).toMatch(/It names your session with Bo on .*, which is running now\. We are not sure that this is the right one\. It may also be about your booking with Eve .*; or your booking with Flo .* at 1:00.PM, which nobody has started yet\. We cannot/);
    for (const [text, asked] of [['It is about another one', /names your booking with Eve/], ['Another one', /names your booking with Flo/]] as const) {
      await act(async () => { alerts().at(-1)![2].find((b) => b.text === text)!.onPress!(); });
      expect(alerts().at(-1)![1]).toMatch(asked);
    }
    expect(alerts().at(-1)![2].map((b) => b.text)).toEqual(['Cancel', 'Send it']);
    expect(posts).toHaveLength(1);
    await act(async () => { alerts().at(-1)![2].find((b) => b.text === 'Send it')!.onPress!(); });
    await pass(1);
    expect(posts.at(-1)).toEqual(['/safety/alert', expect.objectContaining({ bookingId: 'bk-3', guessed: false })]);
    expect(alerts().at(-1)![1]).toMatch(/It names your booking with Flo/);
    expect(alerts().at(-1)![2].map((b) => b.text)).toEqual(['OK', 'Call emergency services']); // certain now: nothing to choose
  });

  it('only a session that was read as running is ended with the alert, and only then it is offered', async () => {
    for (const [status, ends] of [['in_progress', true], ['scheduled', false], ['completed', false], ['disputed', false], [null, false]] as const) {
      await start(async () => (status ? reply(200, { booking: { ...BOOKING, status } }) : reply(500, {})), () => reply(200, { ok: true, about: NAMES }));
      const asked = await press();
      expect([status, /and end the session/.test(asked[1]), posts.map(([p]) => p)]).toEqual([status, ends, ['/safety/alert', ...(ends ? ['/bookings/bk-1/safety/end-early'] : [])]]);
      await screen.unmount();
    }
  });

  it.each([
    ['completed', 'The session has ended already', null], ['scheduled', 'Nothing to end yet', 'Open the booking'], ['disputed', 'Not ended here', null],
    ['no_show_pending', 'Not ended here', null], ['cancelled_by_buddy', 'Nothing to end', null], ['in_progress', 'The session is still open', null], [null, 'The session may still be open', null],
  ])('an end that the server refused is read again, and what is true is said (%s)', async (status, title, button) => {
    let now: string | null = 'in_progress';
    await start(async () => (now ? reply(200, { booking: { ...BOOKING, status: now } }) : reply(500, {})), (p) => {
      if (!p.endsWith('end-early')) return reply(200, { ok: true, about: NAMES });
      now = status; return reply(409, { error: 'invalid_transition' });
    });
    await press(); await pass(1);
    const [said, text, buttons] = alerts().at(-1)!;
    expect(said).toBe(title);
    expect(text).toMatch(/^Our safety team has your alert\. .* If you are in danger, call local emergency services now\.$/); // on Android this dialog closes the first one
    expect(buttons.map((b) => b.text)).toEqual(['OK', ...(button ? [button] : []), 'Call emergency services']);
    expect(alerts().map((a) => a[0])).toContain('Safety team notified');
  });

  const EVE = { ...NAMES, bookingId: 'bk-2', person: 'Eve', certain: undefined, others: undefined };
  it('what became of the alert is said again with the end of the session, whatever it was', async () => {
    for (const [status, said] of [[200, /^Our safety team has your alert\. We could not make sure that it ended/], [500, /^Something went wrong at Rumazi, so your alert may or may not have arrived\. We could not/], [403, /^Our safety team did not get your alert\. We could not/]] as const) {
      await start(async () => reply(200, { booking: BOOKING }), (p) => (p.endsWith('end-early') ? reply(403, { error: 'forbidden' }) : reply(status, status === 200 ? { ok: true, about: NAMES } : { error: 'x' })));
      await press(); await pass(1);
      expect(alerts().at(-1)!.slice(0, 2)).toEqual(['The session may still be open', expect.stringMatching(said)]);
      expect(alerts().at(-1)![2].map((b) => b.text)).toEqual(['OK', 'Call emergency services']);
      await screen.unmount();
    }
  });

  it('another meeting of now is said beside the chosen booking, and can be named instead, also from the dialog that follows', async () => {
    await start(async () => reply(200, { booking: BOOKING }), (p) => (p.endsWith('end-early') ? reply(403, { error: 'forbidden' }) : reply(200, { ok: true, about: { ...NAMES, others: [EVE] } })));
    await press(); await pass(1);
    const [first, second] = alerts().slice(-2);
    for (const dialog of [first!, second!]) {
      expect(dialog[1]).toMatch(/Our safety team has your alert\. It names your session with Bo on .*, which is running now\. There is also your session with Eve on .*, which is running now\./);
      expect(dialog[2].map((b) => b.text)).toEqual(['OK', 'It is about another one', 'Call emergency services']);
    }
    await act(async () => { second![2][1]!.onPress!(); });
    await act(async () => { alerts().at(-1)![2].find((b) => b.text === 'Send it')!.onPress!(); });
    await pass(1);
    expect(posts.at(-1)).toEqual(['/safety/alert', expect.objectContaining({ bookingId: 'bk-2', guessed: false })]);
  });

  it('another meeting can still be named after the session was ended, whether its report is with the safety team or not', async () => {
    for (const ends of [[reply(200, { ok: true })], [reply(500, { error: 'report_not_stored' }), reply(500, { error: 'report_not_stored' })], [reply(500, { error: 'report_not_stored' }), reply(503, { error: 'degraded_unavailable' })]]) {
      const queue = [...ends];
      await start(async () => reply(200, { booking: BOOKING }), (p) => (p.endsWith('end-early') ? queue.shift() : reply(200, { ok: true, about: { ...NAMES, others: [EVE] } })));
      await press(); await pass(1_500);
      expect(queue).toEqual([]);
      expect(alerts().at(-1)!.slice(0, 2)).toEqual(['The session has ended', expect.stringMatching(/^Our safety team has your alert\. It names your session with Bo on .* If you are in danger, call local emergency services now\.$/)]);
      expect(alerts().at(-1)![2].map((b) => b.text)).toEqual(['OK', 'It is about another one', 'Call emergency services']);
      await screen.unmount();
    }
  });

  it.each([200, 403, 409])('the end after an alert, answered with %i after the login changed: another account reads nothing of it, a person who is signed out how to get help', async (status) => {
    for (const next of ['somebody-else', null]) {
      setDiscoveryViewerFromSession('me');
      let done!: (r: unknown) => void;
      await start(async () => reply(200, { booking: BOOKING }), (p) => (p.endsWith('end-early') ? new Promise((resolve) => { done = resolve; }) : reply(200, { ok: true, about: NAMES })));
      await press();
      const told = alerts().length;
      await act(async () => { setDiscoveryViewerFromSession(next); });
      await act(async () => { done(reply(status, status === 200 ? { ok: true } : { error: status === 409 ? 'invalid_transition' : 'forbidden' })); });
      await pass(1);
      expect(alerts().slice(told).map((a) => a[0])).toEqual(next ? [] : ['You are signed out']);
      await screen.unmount();
    }
  });

  it('the login changes while an end that was refused is read again: another account reads nothing of it', async () => {
    let again: ((r: unknown) => void) | undefined, refused = false;
    await start(() => (refused ? new Promise((resolve) => { again = resolve; }) : Promise.resolve(reply(200, { booking: BOOKING }))), (p) => {
      if (!p.endsWith('end-early')) return reply(200, { ok: true, about: NAMES });
      refused = true; return reply(409, { error: 'invalid_transition' });
    });
    await press(); await pass(1);
    expect(again).toBeDefined();
    const told = alerts().length;
    await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
    await act(async () => { again!(reply(200, { booking: { ...BOOKING, status: 'completed' } })); });
    await pass(1);
    expect(alerts().slice(told)).toEqual([]);
  });

  it('a session that was started after the screen read it can be ended from the answer to the alert', async () => {
    for (const [others, ended] of [[[], 200], [[], 403], [[EVE], 200]] as const) {
      await start(async () => reply(200, { booking: { ...BOOKING, status: 'scheduled' } }), (p) => (p.endsWith('end-early') ? reply(ended, ended === 200 ? { ok: true } : { error: 'forbidden' }) : reply(200, { ok: true, about: { ...NAMES, others } })));
      const asked = await press();
      expect(asked[1]).not.toMatch(/end the session/);
      expect(posts.map(([p]) => p)).toEqual(['/safety/alert']); // nothing is ended without being asked
      const [, text, buttons] = alerts().at(-1)!;
      // Three buttons at most: an Android phone shows no more.
      expect(buttons.map((b) => b.text)).toEqual(['OK', others.length ? 'It is about another one' : 'End the session', 'Call emergency services']);
      expect(/You can end it with "End session"\./.test(text)).toBe(others.length > 0);
      if (!others.length) {
        await act(async () => { buttons[1]!.onPress!(); }); await pass(1);
        expect(posts.at(-1)).toEqual(['/bookings/bk-1/safety/end-early', { reason: 'unsafe_behavior' }]);
        expect(alerts().at(-1)![0]).toBe(ended === 200 ? 'The session has ended' : 'The session may still be open');
      }
      await screen.unmount();
    }
    // Not when the server names another booking, or one that is not running.
    for (const about of [{ ...NAMES, bookingId: 'bk-9' }, { ...NAMES, status: 'scheduled', kind: 'now' }]) {
      await start(async () => reply(200, { booking: { ...BOOKING, status: 'scheduled' } }), () => reply(200, { ok: true, about }));
      await press();
      expect(alerts().at(-1)![2].map((b) => b.text)).toEqual(['OK', 'Call emergency services']);
      await screen.unmount();
    }
  });

  it.each([
    ['got no answer', () => Promise.reject(new Error('offline')), 'No reply yet', 'Rumazi did not answer'],
    ['met an error of the server', async () => reply(500, { error: 'db_error' }), 'Safety check may not be recorded', 'Something went wrong at Rumazi'],
  ] as const)('a phrase that %s: an alert goes out as well, once, and only what is known is said', async (_, phrase, title, why) => {
    for (const [status, said] of [
      [200, /Our safety team has an alert too\. It names your session with Bo on .*, which is running now\. We cannot say when they will read it\. If you are in danger/],
      [403, /We also tried to send an alert to our safety team, and we do not know that it arrived\. If you are in danger/], [500, /and we do not know that it arrived\. If you are in danger/],
    ] as const) {
      await start(async () => reply(200, { booking: BOOKING }), (p) => (p.includes('/bookings/') ? phrase() : reply(status, status === 200 ? { ok: true, about: NAMES } : { error: 'x' })));
      await act(async () => { fireEvent.press(screen.getByTestId('active-emergency-phrase')); await jest.advanceTimersByTimeAsync(1); });
      expect(posts).toEqual([['/bookings/bk-1/safety/emergency-phrase', expect.anything()], ['/safety/alert', expect.objectContaining({ bookingId: 'bk-1', guessed: false, details: expect.stringMatching(/^Emergency phrase\. The app could not tell whether it was recorded/) })]]);
      const [heading, text, buttons] = alerts().at(-1)!;
      expect([heading, text.startsWith(`${why}, so your safety check may or may not have been recorded. `)]).toEqual([title, true]);
      expect(text).toMatch(said);
      if (status !== 200) expect(text).not.toMatch(/has (an|your) alert/);
      expect(buttons.map((b) => b.text)).toContain('Call emergency services');
      await screen.unmount();
    }
  });

  it('a phrase that is refused offers the other meeting of now too', async () => {
    await start(async () => reply(200, { booking: BOOKING }), (p) => (p.includes('/bookings/') ? reply(403, { error: 'forbidden' }) : reply(200, { ok: true, about: { ...NAMES, others: [EVE] } })));
    await act(async () => { fireEvent.press(screen.getByTestId('active-emergency-phrase')); await jest.advanceTimersByTimeAsync(1); });
    expect(alerts().at(-1)![1]).toMatch(/There is also your session with Eve/);
    expect(alerts().at(-1)![2].map((b) => b.text)).toEqual(['OK', 'It is about another one', 'Call emergency services']);
  });

  it('a phrase that is refused sends the alert about this booking, and says which one it names', async () => {
    await start(async () => reply(200, { booking: BOOKING }), (p) => (p.includes('/bookings/') ? reply(403, { error: 'forbidden' }) : reply(200, { ok: true, about: NAMES })));
    await act(async () => { fireEvent.press(screen.getByTestId('active-emergency-phrase')); await jest.advanceTimersByTimeAsync(1); });
    expect(posts.at(-1)).toEqual(['/safety/alert', expect.objectContaining({ bookingId: 'bk-1', guessed: false })]);
    expect(alerts().at(-1)!.slice(0, 2)).toEqual(['Safety check not recorded', expect.stringMatching(/Our safety team has an alert instead\. It names your session with Bo on .*, which is running now\. We cannot say when they will read it\./)]);
  });

  it('the end of the session comes after the alert, and its failure does not touch what is said of the alert', async () => {
    await start(async () => reply(200, { booking: BOOKING }), (p) => (p.endsWith('end-early') ? reply(403, { error: 'forbidden' }) : reply(200, { ok: true })));
    await press();
    expect(posts.map(([p]) => p)).toEqual(['/safety/alert', '/bookings/bk-1/safety/end-early']);
    expect(alerts().slice(-2).map((a) => a[0])).toEqual(['Safety team notified', 'The session may still be open']);
    expect(alerts().map((a) => a[1]).join()).not.toMatch(/immediately|has been alerted/);
  });
});

describe('words that could not be sent', () => {
  const details = () => screen.getByLabelText('Additional details (optional)');
  const titles = () => alerts().map(([title]) => title);
  const refusedAll = async (url: string, init?: RequestInit, list: object[] = [BOOKING]) => (init?.method === 'POST'
    ? { ok: false, status: 429, json: async () => ({ error: 'rate_limited' }) } : { ok: true, status: 200, json: async () => ({ requests: list }) });
  const sheets = [['Report traveller', 'Submit report'], ['End booking early', 'End booking now']] as const;
  const fail = async (label: string, confirm: string) => {
    await fireEvent.press(screen.getByLabelText(label));
    await fireEvent.press(screen.getAllByRole('radio')[0]!);
    await fireEvent.changeText(details(), 'He shouted at me');
    await act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(1500); });
    (Alert.alert as jest.Mock).mockClear();
  };

  it.each(sheets)('%s: closing the form that has them again asks first, and "Stop" drops them', async (label, confirm) => {
    global.fetch = refusedAll as never;
    await render(<BuddySafetyTools />);
    await pass(0);
    await fail(label, confirm);
    await fireEvent.press(screen.getByLabelText(label));
    expect(details().props.value).toBe('He shouted at me');
    await fireEvent.press(screen.getByLabelText('Close'));
    expect(titles()).toEqual(['Stop writing?']);
    expect(details().props.value).toBe('He shouted at me');
    await act(async () => { alerts()[0]![2].find((b) => b.text === 'Stop')!.onPress!(); });
    await fireEvent.press(screen.getByLabelText(label));
    expect(details().props.value).toBe('');
    await fireEvent.press(screen.getByLabelText('Close'));
    expect(titles()).toEqual(['Stop writing?']); // nothing is kept any more, so nothing is asked
  });

  it.each(sheets)('%s: they are never in the form about another traveller, and stay while the booking is not known', async (label, confirm) => {
    let list: object[] | null = [BOOKING];
    global.fetch = ((url: string, init?: RequestInit) => (list || init?.method === 'POST' ? refusedAll(url, init, list!) : Promise.reject(new TypeError('Network request failed')))) as never;
    await render(<BuddySafetyTools />);
    await pass(0);
    await fail(label, confirm);
    list = null;
    await pass(30 * 60_000); // what was read is too old by now
    await fireEvent.press(screen.getByLabelText(label));
    expect(screen.getByText(/We look up which booking it is about/)).toBeTruthy();
    expect(details().props.value).toBe('He shouted at me');
    await fireEvent.press(screen.getByLabelText('Close'));
    await act(async () => { alerts().at(-1)![2].find((b) => b.text === 'Keep writing')!.onPress!(); });
    await act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(20_000); });
    list = [{ ...BOOKING, id: 'bk-2', travelerId: 't-2', travelerName: 'Ben', startedAt: new Date(Date.now() - 600_000).toISOString() }];
    await pass(2 * 60_000);
    await fireEvent.press(screen.getByLabelText(label));
    expect(screen.getByText(/It is about your session with Ben/)).toBeTruthy();
    expect(details().props.value).toBe('');
    expect(screen.getAllByRole('radio').some((r) => r.props.accessibilityState?.checked || r.props['aria-checked'])).toBe(false);
  });

  const running = (id: string, name: string, minutes: number) => ({ ...BOOKING, id, travelerId: `t-${id}`, travelerName: name, startedAt: new Date(Date.now() - minutes * 60_000).toISOString() });
  const answer = (text: string) => act(async () => { alerts().at(-1)![2].find((b) => b.text === text)!.onPress!(); await jest.advanceTimersByTimeAsync(1500); });
  const write = async (label: string, confirm: string, words: string) => {
    await fireEvent.press(screen.getByLabelText(label));
    await fireEvent.press(screen.getAllByRole('radio')[0]!);
    await fireEvent.changeText(details(), words);
    await act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(1500); });
  };
  /** The bookings, or null while they cannot be read; and the bookings that something was sent about. */
  const server = (first: object[] | null) => {
    const api = { list: first, posts: [] as string[] };
    global.fetch = ((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') api.posts.push(/bookings\/([^/]+)\//.exec(url)![1]!);
      return api.list || init?.method === 'POST' ? refusedAll(url, init, api.list ?? []) : Promise.reject(new TypeError('Network request failed'));
    }) as never;
    return api;
  };
  const opened = async (label: string, name: string) => {
    await fireEvent.press(screen.getByLabelText(label));
    expect(screen.getByText(new RegExp(`It is about your session with ${name}`))).toBeTruthy();
    return [details().props.value, screen.getAllByRole('radio').some((r) => r.props.accessibilityState?.checked || r.props['aria-checked'])];
  };
  const yes = { 'Report traveller': 'Yes, send it', 'End booking early': 'Yes, end it' };

  it.each(sheets.flatMap(([label, confirm]) => [[label, confirm, 'Tess', 'Tess shouted at me'], [label, confirm, 'Ben', '']] as const))('%s: written before the booking was known, "%s" was refused; then the form about %s holds "%s"', async (label, confirm, next, words) => {
    const api = server(null);
    await render(<BuddySafetyTools />);
    await pass(0);
    await fireEvent.press(screen.getByLabelText(label));
    expect(screen.getByText(/We look up which booking it is about/)).toBeTruthy();
    api.list = [running('tess', 'Tess', 60)];
    await write(label, confirm, 'Tess shouted at me');
    await answer(yes[label]);
    expect(api.posts).toEqual(['tess']);
    if (next === 'Ben') api.list = [running('ben', 'Ben', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, next)).toEqual([words, words !== '']);
  });

  it.each(sheets)('%s: sent about another session than the one the form named, they belong to that one', async (label, confirm) => {
    const api = server([running('tess', 'Tess', 20), running('ben', 'Ben', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await write(label, confirm, 'Ben shouted at me');
    await answer('Choose another one');
    await fireEvent.press(screen.getByText(/^Your session with Ben/));
    await act(async () => { fireEvent.press(screen.getByText(yes[label])); await jest.advanceTimersByTimeAsync(1500); });
    expect(api.posts).toEqual(['ben']);
    expect(await opened(label, 'Tess')).toEqual(['', false]);
  });

  it.each(sheets)('%s: not sent and written while nobody was known, they stay, whoever the form was about before', async (label, confirm) => {
    const api = server([running('tess', 'Tess', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await opened(label, 'Tess');
    await fireEvent.press(screen.getByLabelText('Close'));
    api.list = null;
    await pass(30 * 60_000);
    await write(label, confirm, 'Ben shouted at me');
    await pass(20_000);
    expect([api.posts, alerts().at(-1)![0]]).toEqual([[], 'Could not load your booking']);
    api.list = [running('ben', 'Ben', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Ben')).toEqual(['Ben shouted at me', true]);
  });

  const tessAndBen = () => [running('tess', 'Tess', 20), running('ben', 'Ben', 60)];
  /** Written in the form that names Tess, sent about Ben, and refused. */
  const refusedAboutBen = async (label: string, confirm: string, words = 'Ben hit me') => {
    await write(label, confirm, words);
    await answer('Choose another one');
    await fireEvent.press(screen.getByText(/^Your session with Ben/));
    await act(async () => { fireEvent.press(screen.getByText(yes[label as keyof typeof yes])); await jest.advanceTimersByTimeAsync(1500); });
  };
  /** Keeps what is sent, besides what the server above does. */
  const listen = () => {
    const before = global.fetch, sent: string[] = [];
    global.fetch = ((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { const body = JSON.parse(String(init.body)); sent.push(`${/bookings\/([^/]+)\//.exec(url)![1]}: ${body.details ?? body.reason}`); }
      return before(url as never, init);
    }) as never;
    return sent;
  };
  const buttons = () => alerts().at(-1)![2].map((b) => b.text);

  it.each(sheets)('%s: "Send it again" sends the same words about the same booking, as often as it is refused', async (label, confirm) => {
    server(tessAndBen());
    const sent = listen();
    await render(<BuddySafetyTools />);
    await pass(0);
    await refusedAboutBen(label, confirm);
    expect(buttons()).toEqual(['Not now', 'Send it again']);
    await answer('Send it again');
    expect(buttons()).toEqual(['Not now', 'Send it again']);
    const refusing = global.fetch;
    global.fetch = ((url: string, init?: RequestInit) => { void refusing(url as never, init); return Promise.resolve({ ok: true, status: 200, json: async () => (init?.method === 'POST' ? { ok: true } : { requests: tessAndBen() }) }); }) as never;
    await answer('Send it again');
    expect(alerts().at(-1)![0]).toBe(label === 'Report traveller' ? 'Report submitted' : 'Booking ended early');
    expect(sent).toEqual(Array(3).fill(expect.stringMatching(/^ben: .*Ben hit me$/)));
    expect(await opened(label, 'Tess')).toEqual(['', false]);
    expect(screen.queryByText(/is still here/)).toBeNull(); // they were sent
  });

  it.each(sheets)('%s: "Send it again" sends nothing for another account, which does not find the words either', async (label, confirm) => {
    setDiscoveryViewerFromSession('me');
    try {
      const api = server(tessAndBen());
      await render(<BuddySafetyTools />);
      await pass(0);
      await refusedAboutBen(label, confirm);
      await opened(label, 'Tess');
      expect(screen.getByText(/is still here/)).toBeTruthy();
      await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
      await answer('Send it again');
      expect(api.posts).toEqual(['ben']);
      await pass(2 * 60_000);
      await fireEvent.press(screen.getByLabelText(label));
      expect([details().props.value, screen.queryByText(/is still here/)]).toEqual(['', null]);
    } finally { setDiscoveryViewerFromSession(null); }
  });

  it.each(sheets)('%s: after "Not now" the form about another traveller leads to the words, and they go out about their own booking without a question', async (label, confirm) => {
    server(tessAndBen());
    const sent = listen();
    await render(<BuddySafetyTools />);
    await pass(0);
    await refusedAboutBen(label, confirm);
    expect(await opened(label, 'Tess')).toEqual(['', false]);
    await fireEvent.changeText(details(), 'Tess was late');
    await fireEvent.press(screen.getByText(/^What you wrote about the booking with Ben on .* is still here/));
    expect(screen.getByText(/It is about your session with Ben/)).toBeTruthy();
    expect(details().props.value).toBe('Ben hit me');
    const told = alerts().length;
    await act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(1500); });
    expect(alerts().slice(told).map(([title]) => title)).not.toContain('Is this the right booking?');
    expect(sent).toEqual(Array(2).fill(expect.stringMatching(/^ben: .*Ben hit me$/)));
    expect((await opened(label, 'Tess'))[0]).toBe('Tess was late'); // what was begun about Tess is not lost by looking
  });

  it.each(sheets)('%s: they come back when their traveller is named again after another one', async (label, confirm) => {
    const api = server([running('tess', 'Tess', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await write(label, confirm, 'Tess shouted at me');
    api.list = [running('ben', 'Ben', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Ben')).toEqual(['', false]);
    const told = alerts().length;
    await fireEvent.press(screen.getByLabelText('Close'));
    expect(alerts().slice(told)).toEqual([]);
    api.list = [running('tess', 'Tess', 60)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Tess')).toEqual(['Tess shouted at me', true]);
  });

  it.each(sheets.flatMap(([label, confirm]) => [[label, confirm, 'emptied first', ['', 'Ben hit me']], [label, confirm, 'written over', ['B', 'Ben hit me']]] as const))('%s, "%s": old words %s while nobody is named are about nobody', async (label, confirm, _how, typed) => {
    const api = server([running('tess', 'Tess', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await write(label, confirm, 'Tess shouted at me');
    api.list = null;
    await pass(30 * 60_000);
    await fireEvent.press(screen.getByLabelText(label));
    expect(details().props.value).toBe('Tess shouted at me');
    for (const words of typed) await fireEvent.changeText(details(), words);
    expect(checked()).toEqual([]); // the reason was about Tess too
    await fireEvent.press(screen.getAllByRole('radio')[1]!);
    await act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(20_000); });
    expect([api.posts, alerts().at(-1)![0]]).toEqual([['tess'], 'Could not load your booking']);
    api.list = [running('ben', 'Ben', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Ben')).toEqual(['Ben hit me', true]);
  });

  it.each(sheets)('%s: two texts about one traveller that were not sent are both there', async (label, confirm) => {
    server(tessAndBen());
    await render(<BuddySafetyTools />);
    await pass(0);
    await refusedAboutBen(label, confirm, 'Ben hit me');
    await refusedAboutBen(label, confirm, 'Ben took my phone');
    await opened(label, 'Tess');
    await fireEvent.press(screen.getAllByText(/^What you wrote about the booking with Ben/)[0]!);
    expect(details().props.value).toBe('Ben hit me\nBen took my phone');
    expect(screen.queryByText(/is still here/)).toBeNull();
  });

  it.each(sheets)('%s: with two bookings of one traveller they stay with the booking they were sent about', async (label, confirm) => {
    const of = (id: string, minutes: number) => ({ ...running(id, 'Tess', minutes), travelerId: 't' });
    const api = server([of('first', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await write(label, confirm, 'Tess shouted at me');
    api.list = [of('second', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Tess')).toEqual(['', false]);
    await fireEvent.press(screen.getByText(/^What you wrote about the booking with Tess/));
    expect(details().props.value).toBe('Tess shouted at me');
    await act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(1500); });
    expect(api.posts).toEqual(['first', 'first']);
  });

  /** Which reasons are chosen, by their place in the list. */
  const checked = () => screen.getAllByRole('radio').flatMap((r, i) => (r.props.accessibilityState?.checked || r.props['aria-checked'] ? [i] : []));
  const submit = (confirm: string, ms = 20_000) => act(async () => { fireEvent.press(screen.getByText(confirm)); await jest.advanceTimersByTimeAsync(ms); });

  it.each(sheets)('%s: words added to a refused report that held only a reason are about the same traveller', async (label, confirm) => {
    const api = server([running('tess', 'Tess', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await fireEvent.press(screen.getByLabelText(label));
    await fireEvent.press(screen.getAllByRole('radio')[2]!);
    await submit(confirm, 1500);
    api.list = null;
    await pass(30 * 60_000);
    await fireEvent.press(screen.getByLabelText(label));
    expect(checked()).toEqual([2]);
    for (const words of ['T', 'Tess', 'Tess grabbed my arm']) await fireEvent.changeText(details(), words);
    await submit(confirm);
    expect([api.posts, alerts().at(-1)![0]]).toEqual([['tess'], 'Could not load your booking']);
    api.list = [running('ben', 'Ben', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Ben')).toEqual(['', false]);
    await fireEvent.press(screen.getByText(/^What you wrote about the booking with Tess on .* is still here/));
    expect([details().props.value, checked()]).toEqual(['Tess grabbed my arm', [2]]);
    await submit(confirm, 1500);
    expect(api.posts).toEqual(['tess', 'tess']);
  });

  it.each(sheets.flatMap(([label, confirm]) => [
    [label, confirm, 'a wrong letter is removed', ['R', '', 'T', 'Tess grabbed my arm']],
    [label, confirm, 'the phone corrects the first word', ['s', 'sj', 'sje', 'She ', 'Tess grabbed my arm']],
    [label, confirm, 'everything is typed once more', ['He took it', 'T', 'Tess grabbed my arm']],
  ] as const))('%s, "%s": a refused report that held only a reason keeps it and its traveller when %s', async (label, confirm, _how, typed) => {
    const api = server([running('tess', 'Tess', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await fireEvent.press(screen.getByLabelText(label));
    await fireEvent.press(screen.getAllByRole('radio')[2]!);
    await submit(confirm, 1500);
    api.list = null;
    await pass(30 * 60_000);
    for (let time = 0; time < 2; time += 1) { // the second time the words are there that could not be sent the first time
      await fireEvent.press(screen.getByLabelText(label));
      for (const words of typed) {
        await fireEvent.changeText(details(), words);
        expect([words, checked()]).toEqual([words, [2]]);
      }
      await submit(confirm);
      expect([api.posts, alerts().at(-1)![0]]).toEqual([['tess'], 'Could not load your booking']);
    }
    api.list = [running('ben', 'Ben', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Ben')).toEqual(['', false]);
    await fireEvent.press(screen.getByText(/^What you wrote about the booking with Tess on .* is still here/));
    expect([details().props.value, checked()]).toEqual(['Tess grabbed my arm', [2]]);
    await submit(confirm, 1500);
    expect(api.posts).toEqual(['tess', 'tess']);
  });

  it.each(sheets)('%s: words that were not sent because the person said no are about nobody once they are replaced', async (label, confirm) => {
    const api = server(tessAndBen());
    await render(<BuddySafetyTools />);
    await pass(0);
    await write(label, confirm, 'Tess shouted at me');
    expect(buttons()).toContain(label === 'Report traveller' ? 'No, send nothing' : 'No, do not end it'); // it only closes the question
    api.list = null;
    await pass(30 * 60_000);
    await fireEvent.press(screen.getByLabelText(label));
    expect([details().props.value, checked()]).toEqual(['Tess shouted at me', [0]]);
    for (const words of ['B', 'Ben hit me']) await fireEvent.changeText(details(), words);
    expect([api.posts, checked()]).toEqual([[], []]);
  });

  it.each(sheets.flatMap(([label, confirm]) => [[label, confirm, 'He stole my phone', ['H', 'He', 'He stole my phone']], [label, confirm, 'Everything was taken', ['E', 'Everything was taken']]] as const))('%s, "%s": "%s" typed over the old words is about nobody yet, also when it begins or ends with the same letter', async (label, confirm, words, typed) => {
    const api = server([running('tess', 'Tess', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await write(label, confirm, 'He shouted at me');
    api.list = null;
    await pass(30 * 60_000);
    await fireEvent.press(screen.getByLabelText(label));
    await fireEvent.press(screen.getAllByRole('radio')[3]!);
    for (const text of typed) await fireEvent.changeText(details(), text);
    expect(checked()).toEqual([3]); // chosen just now, so it goes with the new words
    await submit(confirm);
    expect(alerts().at(-1)![0]).toBe('Could not load your booking');
    api.list = [running('ben', 'Ben', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Ben')).toEqual([words, true]);
    expect([checked(), screen.queryAllByText(/is still here/).length]).toEqual([[3], 0]);
  });

  it.each(sheets)('%s: old words that are only shortened stay about their traveller', async (label, confirm) => {
    const api = server([running('tess', 'Tess', 60)]);
    await render(<BuddySafetyTools />);
    await pass(0);
    await write(label, confirm, 'He hit');
    api.list = null;
    await pass(30 * 60_000);
    await fireEvent.press(screen.getByLabelText(label));
    for (const text of ['He ', 'He', 'H', 'He', 'He ran']) await fireEvent.changeText(details(), text);
    await submit(confirm);
    api.list = [running('ben', 'Ben', 5)];
    await pass(2 * 60_000);
    expect(await opened(label, 'Ben')).toEqual(['', false]);
    expect(screen.getByText(/^What you wrote about the booking with Tess/)).toBeTruthy();
  });

  it.each(sheets.flatMap(([label, confirm]) => [[label, confirm, ''], [label, confirm, 'first']] as const))('%s, "%s": of two unsent reports about one traveller with different reasons, the first with "%s", both reasons are kept and sent', async (label, confirm, first) => {
    server(tessAndBen());
    const before = global.fetch, sent: string[] = [];
    global.fetch = ((url: string, init?: RequestInit) => { if (init?.method === 'POST') sent.push(String(init.body)); return before(url as never, init); }) as never;
    await render(<BuddySafetyTools />);
    await pass(0);
    const names: string[] = [];
    for (const [place, words] of [[2, first], [1, 'second']] as const) {
      await fireEvent.press(screen.getByLabelText(label));
      const radio = screen.getAllByRole('radio')[place]!;
      names.push(place === 2 ? (label === 'Report traveller' ? 'Brought unapproved extra guests' : 'Traveller requested inappropriate services') : (label === 'Report traveller' ? 'Requested adult or romantic services' : 'Traveller is being disrespectful'));
      await fireEvent.press(radio);
      if (words) await fireEvent.changeText(details(), words);
      await submit(confirm, 1500);
      await answer('Choose another one');
      await fireEvent.press(screen.getByText(/^Your session with Ben/));
      await submit(yes[label], 1500);
    }
    await opened(label, 'Tess');
    await fireEvent.press(screen.getAllByText(/^What you wrote about the booking with Ben/)[0]!);
    expect([details().props.value, checked()]).toEqual([`${names[0]}${first && `: ${first}`}\nsecond`, [1]]);
    expect(screen.queryByText(/is still here/)).toBeNull();
    await submit(confirm, 1500);
    for (const said of [...names, first, 'second']) expect(sent.at(-1)).toContain(said);
  });

  describe('when another account signs in while the page stays open', () => {
    beforeEach(() => setDiscoveryViewerFromSession('me'));
    afterEach(() => setDiscoveryViewerFromSession(null));

    it.each(sheets)('%s: it does not read whom the first one wrote about, and its own reason stays in its own form', async (label, confirm) => {
      const api = server([running('ben', 'Ben', 60)]);
      await render(<BuddySafetyTools />);
      await pass(0);
      await write(label, confirm, 'Ben hit me');
      api.list = null;
      await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
      await fireEvent.press(screen.getByLabelText(label));
      expect([details().props.value, checked()]).toEqual(['', []]);
      await fireEvent.press(screen.getAllByRole('radio')[1]!);
      await submit(confirm);
      expect(alerts().at(-1)![0]).toBe('Could not load your booking');
      api.list = [running('zoe', 'Zoe', 5)];
      await pass(2 * 60_000);
      await opened(label, 'Zoe');
      expect([details().props.value, checked(), screen.queryAllByText(/Ben/).length]).toEqual(['', [1], 0]);
    });

    it.each(sheets)('%s: a form that was open is closed', async (label) => {
      server([running('ben', 'Ben', 60)]);
      await render(<BuddySafetyTools />);
      await pass(0);
      await opened(label, 'Ben');
      await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
      await pass(2 * 60_000);
      expect(screen.queryByText(/It is about your session with Ben/)).toBeNull();
    });

    it.each(sheets)('%s: a question about the booking that the first one left open sends nothing', async (label, confirm) => {
      const api = server(null);
      await render(<BuddySafetyTools />);
      await pass(0);
      await fireEvent.press(screen.getByLabelText(label));
      api.list = [running('ben', 'Ben', 60)];
      await write(label, confirm, 'Ben hit me');
      expect(alerts().at(-1)![2].map((b) => b.text)).toContain(yes[label]);
      api.list = [running('zoe', 'Zoe', 5)];
      await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
      await answer(yes[label]);
      expect(api.posts).toEqual([]);
      await pass(2 * 60_000);
      expect(await opened(label, 'Zoe')).toEqual(['', false]);
      expect(screen.queryByText(/Ben/)).toBeNull();
    });
  });
});
